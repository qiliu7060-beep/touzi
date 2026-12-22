"""每日收盘流水线：冻结全市场、有限进程精算、聚合并原子发布公开分片。"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import math
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor"))
sys.path.insert(0, str(ROOT))

from touzi.close_snapshot import (MAX_CODES, clean, close_target, export_snapshot,
                                  json_bytes, public_entry, validate_close_time, write_snapshot)
from touzi.config import load_config
from touzi.market_calendar import TZ, adjacent_day, trading_day
from touzi.diagnostics import DiagnosticRecorder, emit_diagnostic, read_diagnostics
from scripts.score_continuity_io import read_previous

CLOSE_SCHEDULES = {
    "13 7 * * 1-5", "43 8 * * 1-5", "23 9 * * 1-5", "23 10 * * 1-5",
    "43 11 * * 1-5", "53 13 * * 1-5", "23 21 * * 1-5",
    "43 23 * * 1-5", "53 23 * * 1-5",
}
ARCHIVE_WORKFLOWS = {".github/workflows/close-freeze.yml", ".github/workflows/close-scores.yml"}

DATA_ROOT = "https://raw.githubusercontent.com/qiliu7060-beep/touzi/close-data/"


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_bytes(json_bytes(value))
    temp.replace(path)


def bound_http():
    """AkShare部分requests调用没有timeout，统一补上连接/读取边界。"""
    import requests
    import socket
    socket.setdefaulttimeout(20)
    original = requests.sessions.Session.request
    def request(self, *args, **kwargs):
        if kwargs.get("timeout") is None:
            kwargs["timeout"] = (5, 15)
        return original(self, *args, **kwargs)
    requests.sessions.Session.request = request


def config():
    cfg = load_config()
    cfg.setdefault("realtime", {})["enabled"] = True
    return cfg


def prior_manifest():
    headers = {"User-Agent": "touzi-close-publisher", "Cache-Control": "no-cache"}
    if os.environ.get("GH_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["GH_TOKEN"]
    ref = urllib.request.Request("https://api.github.com/repos/qiliu7060-beep/touzi/git/ref/heads/close-data",
                                 headers=headers)
    try:
        with urllib.request.urlopen(ref, timeout=15) as response:
            sha = json.load(response)["object"]["sha"]
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise
    request = urllib.request.Request(DATA_ROOT.replace("/close-data/", "/" + sha + "/") + "close-scores.json",
                                     headers={"User-Agent": "touzi-close-publisher"})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            data = response.read(2 * 1024 * 1024 + 1)
        if len(data) > 2 * 1024 * 1024:
            raise ValueError("上次收盘清单超限")
        return json.loads(data)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise


def scheduled_target(created_at, schedule):
    """锚定原始run创建时刻（重跑不漂移），取该cron最近的名义执行日。

    GitHub不提供原始scheduled_at；不能从runner启动日期推断目标日。
    cron按UTC周一至五运行，凌晨补偿也归属该UTC日的北京时间收盘。
    """
    if schedule not in CLOSE_SCHEDULES:
        raise ValueError("未知收盘调度表达式")
    anchor = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    if anchor.tzinfo is None:
        raise ValueError("运行创建时间必须注明时区")
    anchor = anchor.astimezone(timezone.utc)
    minute, hour, *_ = schedule.split()
    nominal = anchor.replace(hour=int(hour), minute=int(minute), second=0, microsecond=0)
    while nominal > anchor or nominal.weekday() >= 5:
        nominal -= timedelta(days=1)
    return nominal.date()


def recovery_window(day, now):
    """只消费下一交易日开盘前仍留存的真实收盘报价；不模拟历史截面。"""
    next_day = adjacent_day(day, 1)
    if next_day is None:
        raise ValueError("无法核验下一交易日，不安全补算")
    local = now.astimezone(TZ)
    opening = local.replace(year=next_day.year, month=next_day.month, day=next_day.day,
                            hour=9, minute=30, second=0, microsecond=0)
    closing = local.replace(year=day.year, month=day.month, day=day.day,
                            hour=15, minute=0, second=0, microsecond=0)
    if not closing <= now.astimezone(TZ) < opening:
        raise ValueError(f"漏更 {day}：已超出安全收盘恢复窗口，禁止用次日行情补算")


def snapshot_covers(previous, day, now):
    """已成功的同日或更新快照可幂等跳过，但稀疏/损坏清单不能冒充成功。"""
    if not previous or previous.get("score_date", "") < day.isoformat():
        return False
    from touzi.close_snapshot import validate_counts
    if previous.get("kind") != "touzi-close-v1" or previous.get("schema_version") != 1:
        raise ValueError("已有收盘清单版本无效")
    published_day = validate_close_time(previous["score_date"], previous["quote_at"], previous["built_at"], now)
    if published_day > now.astimezone(TZ).date():
        raise ValueError("已有收盘清单日期在未来")
    index = previous["index"]
    validate_counts(previous["universe"], len(index))
    codes = [row["code"] for row in index]
    shard_codes = [c for shard in previous["shards"] for c in shard["codes"]]
    if (len(set(codes)) != len(codes) or sorted(codes) != sorted(shard_codes)
            or previous["universe"]["scored"] / previous["universe"]["eligible_total"] < .9):
        raise ValueError("已有收盘清单覆盖无效")
    if published_day == day:
        from touzi.close_snapshot import validate_macro_basis
        if "macro_basis" not in previous:
            return False
        validate_macro_basis(previous["macro_basis"], previous["score_date"], previous["built_at"])
    return True


def workflow_outcome(needs):
    """最终门禁必须always运行；只有已发布、合格幂等或非交易日允许成功。"""
    prep = needs["prepare"]
    if needs["check"]["result"] != "success" or prep["result"] != "success":
        raise ValueError("收盘校验或准备失败，未确认发布")
    status = prep["outputs"].get("status")
    if status in ("already_published", "non_trading_day"):
        return status
    if (status != "ready" or needs["score"]["result"] != "success"
            or needs["publish"]["result"] != "success"):
        raise ValueError("收盘评分未完成并核验发布")
    return "published"


def frozen_input(folder, day, now):
    """复用前再次核验日期、实际冻结时间和报价覆盖。"""
    folder = Path(folder)
    context = json.loads((folder / "context.json").read_text(encoding="utf-8"))
    batches = json.loads((folder / "batches.json").read_text(encoding="utf-8"))
    score_date = day.isoformat()
    if context["schema_version"] != 1 or context["score_date"] != score_date:
        raise ValueError("冻结输入版本或交易日不符")
    prepared = context["prepared_at"]
    quote_at = context["quote_at"]
    validate_close_time(score_date, quote_at, prepared, now)
    recovery_window(day, datetime.fromisoformat(prepared))
    codes = context["codes"]
    quote_times = context["quote_times"]
    flattened = [code for batch in batches for code in batch["codes"]]
    quoted_rows = {str(row["code"]): row["price"] for row in context["eligible"]}
    if (not 0 < len(codes) <= MAX_CODES or len(set(codes)) != len(codes)
            or context["eligible_total"] != len(codes)
            or len(quoted_rows) != len(context["eligible"]) or set(quoted_rows) != set(quote_times)
            or any(not isinstance(price, (float, int)) or not math.isfinite(price) or price <= 0
                   for price in quoted_rows.values())
            or flattened != codes or [b["batch"] for b in batches] != list(range(len(batches)))
            or not set(quote_times) <= set(codes) or len(quote_times) / len(codes) < .9):
        raise ValueError("冻结输入候选、分批或报价覆盖无效")
    for stamp in quote_times.values():
        validate_close_time(score_date, stamp, prepared, now)
    if max(quote_times.values(), key=datetime.fromisoformat) != quote_at:
        raise ValueError("冻结输入原始收盘时间不一致")
    return {"run": True, "status": "ready", "score_date": score_date,
            "matrix": {"include": [{"batch": b["batch"]} for b in batches]},
            "eligible": len(codes)}


def restore_close_input(folder, day, now):
    """只从本站 main 的两条收盘工作流读取不可变的同日输入。"""
    repo = os.environ["GITHUB_REPOSITORY"]
    endpoint = f"repos/{repo}/actions"
    name = "close-input-" + day.isoformat()

    def api(path, *options):
        return subprocess.check_output(["gh", "api", path, *options], text=True, timeout=45)

    try:
        rows = api(f"{endpoint}/artifacts?name={name}&per_page=100",
                   "--paginate", "--jq", ".artifacts[] | @json")
    except subprocess.SubprocessError:
        print(f"::warning::无法查询 {name}，实时取数仍须通过安全窗口")
        return None
    for row in rows.splitlines():
        artifact = json.loads(row)
        owner = artifact.get("workflow_run") or {}
        if artifact["expired"] or owner.get("head_branch") != "main":
            continue
        run_id = owner["id"]
        try:
            run = json.loads(api(f"{endpoint}/runs/{run_id}"))
            if (run["path"] not in ARCHIVE_WORKFLOWS or run["head_branch"] != "main"
                    or (run.get("head_repository") or {}).get("full_name") != repo):
                continue
            with tempfile.TemporaryDirectory() as download:
                subprocess.run(["gh", "run", "download", str(run_id), "--repo", repo,
                                "--name", name, "--dir", download], check=True, timeout=90)
                result = frozen_input(download, day, now)
                target = Path(folder)
                target.mkdir(parents=True, exist_ok=True)
                for filename in ("context.json", "batches.json"):
                    shutil.copyfile(Path(download) / filename, target / filename)
        except (subprocess.SubprocessError, OSError, KeyError, TypeError, ValueError):
            print(f"::warning::无法使用运行 {run_id} 的 {name}，继续查找同日存档")
            continue
        return dict(result, archived=True, archived_run=run_id)
    return None


def current_macro_context(day, now, parent_sha=None):
    """只复用完整验证的当前公开版本；缺当日版本应重试，不另算一套背景。"""
    from touzi.macro_context import validate_context
    from touzi.close_snapshot import canonical_macro_basis
    root = DATA_ROOT.replace("/close-data/", "/" + parent_sha + "/") if parent_sha else DATA_ROOT
    request = urllib.request.Request(root + "investment-context-v2.json", headers={"Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=15) as response:
        raw = response.read(65537)
    context = validate_context(raw, now)
    canonical_macro_basis(context, day.isoformat(), now.isoformat())
    return context


def bind_frozen_macro(folder, day, now=None):
    """价格归档保持原时刻；正式评分单独绑定真实当前宏观证据。"""
    observed = now if now is not None else datetime.now(TZ)
    frozen = Path(folder) / "continuity-input.json"
    previous = json.loads(frozen.read_text(encoding="utf-8")) if frozen.exists() else read_previous("stock")
    value = current_macro_context(day, observed, parent_sha=previous["parent_sha"])
    atomic_json(frozen, previous)
    bound = now if now is not None else datetime.now(TZ)
    from touzi.close_snapshot import canonical_macro_basis
    canonical_macro_basis(value, day.isoformat(), bound.isoformat())
    path = Path(folder) / "context.json"
    context = json.loads(path.read_text(encoding="utf-8"))
    context.update(macro_context=value, macro_score=value["macro"]["score"], macro_bound_at=bound.isoformat(), continuity_parent_sha=previous["parent_sha"])
    atomic_json(path, context)


def prepare(folder, batch_size=100, now=None, previous=None, target_day=None, restore=None, freeze_only=False):
    import pandas as pd
    from touzi.screener import Screener, _merge_live_quotes
    from touzi.data.stock import fetch_realtime_quote
    from touzi.util import Cache

    # 固定now供确定性测试；真实运行在慢请求返回后重新读取时钟。
    fixed_now = now
    clock = lambda: fixed_now if fixed_now is not None else datetime.now(TZ)
    now = clock().astimezone(TZ)
    day = target_day or now.date()
    state = trading_day(day)
    if state is None:
        raise ValueError(f"目标日期 {day} 不在核验交易日历内")
    if not state:
        return {"run": False, "status": "non_trading_day", "score_date": day.isoformat(),
                "reason": "核验非交易日，无需收盘发布"}
    # 手工盘中触发不得隐式重算昨日；定时任务必须携带固定目标日。
    if target_day is None and (now.hour, now.minute) < (15, 0):
        return {"run": False, "status": "outside_window", "reason": "非核验交易日收盘时段"}
    previous = prior_manifest() if previous is None else previous
    if snapshot_covers(previous, day, now):
        return {"run": False, "status": "already_published", "score_date": day.isoformat(),
                "reason": "目标日或更新日期已有合格收盘评分"}
    if restore is not None:
        archived = restore(folder, day, now)
        if archived is not None:
            if not freeze_only:
                bind_frozen_macro(folder, day, now=fixed_now)
            return archived
    recovery_window(day, now if restore is None else clock().astimezone(TZ))
    bound_http()
    cfg = config()
    cache = Cache(cfg.resolve(cfg.general.get("cache_dir", "data_cache")))
    screener = Screener(cfg, cache=cache, as_of=pd.Timestamp(now.replace(tzinfo=None)))
    screener.capture_live_inputs = False
    universe = screener.load_universe()
    # 清单必须为完整全市场底表，不能传入已经按市值截取的表。
    if universe.empty or len(universe) > MAX_CODES or universe["code"].duplicated().any():
        raise ValueError("全市场股票底表为空、重复或超限")
    eligible, rejected = screener.prefilter(universe)
    if eligible.empty:
        raise ValueError("没有通过粗筛的候选，不覆盖历史合格结果")
    codes = sorted(eligible["code"].astype(str))
    quotes = fetch_realtime_quote(codes, screener.proxy)
    quote_checked_at = clock().astimezone(TZ)
    recovery_window(day, quote_checked_at)
    # 每条都要求同一真实收盘日，失败的代码保留在候选集合并计入失败。
    accepted = {}
    if quotes is not None and len(quotes) and quotes["code"].duplicated().any():
        raise ValueError("收盘报价代码重复，不接受混合截面")
    if quotes is not None and len(quotes):
        for _, quote in quotes.iterrows():
            try:
                stamp = pd.Timestamp(quote["quote_ts"])
                stamp = stamp.tz_localize(TZ) if stamp.tzinfo is None else stamp.tz_convert(TZ)
                validate_close_time(day.isoformat(), stamp.isoformat(), quote_checked_at.isoformat(), quote_checked_at)
                if math.isfinite(float(quote["price"])) and float(quote["price"]) > 0:
                    accepted[str(quote["code"])] = stamp.isoformat()
            except (KeyError, TypeError, ValueError):
                continue
    if len(set(codes) & set(accepted)) / len(codes) < .9:
        raise ValueError("真实收盘日期/时间覆盖不足90%")
    valid_quotes = quotes[quotes["code"].astype(str).isin(accepted)].copy()
    frozen, quote_at, coverage = _merge_live_quotes(eligible, valid_quotes)
    if quote_at is None or coverage < .9:
        raise ValueError("全市场候选完整收盘行情覆盖不足90%")
    timestamps = sorted(accepted[c] for c in codes if c in accepted)
    # 分片各条保留自己的原始时间；manifest使用本批最晚真实收盘时间。
    final_quote = timestamps[-1]
    # 所有批次共用截面底表、宏观、股息概览和债券基准，不按小批次重新排名。
    context = {"schema_version": 1, "score_date": day.isoformat(), "quote_at": final_quote,
               "universe": universe.to_dict("records"),
               "eligible": frozen.to_dict("records"), "codes": codes,
               "quote_times": {c: accepted[c] for c in codes if c in accepted},
               "div_summary": screener._div_summary_map(), "bond": screener._bond_yield(),
               "market_total": len(universe), "eligible_total": len(codes), "excluded": len(rejected)}
    prepared_at = clock().astimezone(TZ)
    recovery_window(day, prepared_at)
    context["prepared_at"] = prepared_at.isoformat()
    folder = Path(folder)
    atomic_json(folder / "context.json", context)
    matrix = [{"batch": i // batch_size, "codes": codes[i:i + batch_size]} for i in range(0, len(codes), batch_size)]
    atomic_json(folder / "batches.json", matrix)
    if not freeze_only:
        bind_frozen_macro(folder, day, now=fixed_now)
    return {"run": True, "status": "ready", "matrix": {"include": [{"batch": row["batch"]} for row in matrix]},
            "score_date": day.isoformat(), "eligible": len(codes)}


def prepare_scheduled(folder, created_at, schedule, now=None, previous=None, restore=None, freeze_only=False):
    """保留名义目标与漏更记录，仅恢复仍处于真实收盘窗口的新目标。"""
    observed = now if now is not None else datetime.now(TZ)
    if observed.tzinfo is None:
        raise ValueError("调度核验时刻必须注明时区")
    original = scheduled_target(created_at, schedule)
    created = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    if created > observed + timedelta(minutes=1):
        raise ValueError("运行创建时间在未来")
    state = trading_day(original)
    if state is None:
        raise ValueError(f"目标日期 {original} 不在核验交易日历内")
    # 公告休市本来无需生成评分，不将休市误记为漏更。
    if not state:
        return prepare(folder, now=now, previous=previous, target_day=original, freeze_only=freeze_only)
    previous = prior_manifest() if previous is None else previous
    original_covered = snapshot_covers(previous, original, observed)
    selected = original
    try:
        recovery_window(original, observed)
    except ValueError:
        if restore is not None and not original_covered:
            archived = restore(folder, original, observed)
            if archived is not None:
                if not freeze_only:
                    bind_frozen_macro(folder, original, now=now)
                return dict(archived, original_score_date=original.isoformat(),
                            recovered_target=False, missed_score_dates=[])
        latest = close_target(observed)
        if latest is None:
            raise
        if latest > original:
            if snapshot_covers(previous, latest, observed):
                selected = latest
            else:
                try:
                    # 盘中不能抓昨日截面；原目标已发布则只做幂等确认。
                    recovery_window(latest, observed)
                except ValueError:
                    if not original_covered:
                        raise
                else:
                    selected = latest
        elif not original_covered:
            raise
    missed = selected != original and not original_covered
    if missed:
        message = f"原目标 {original} 收盘漏更且已过窗；仅尝试恢复 {selected}，不补造原日期评分"
        print("::warning::" + message)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
                summary.write(message + "\n")
    result = prepare(folder, now=now, previous=previous if previous is not None else {},
                     target_day=selected, restore=restore, freeze_only=freeze_only)
    result.update(original_score_date=original.isoformat(), recovered_target=selected != original,
                  missed_score_dates=[original.isoformat()] if missed else [])
    return result


def worker(folder, code, output):
    diagnostic = DiagnosticRecorder(Path(output).with_suffix(".diagnostics.json"))
    started = time.monotonic()
    emit_diagnostic(diagnostic, "worker", "start")
    import pandas as pd
    from touzi.screener import Screener
    from touzi.util import Cache
    bound_http()
    context = json.loads((Path(folder) / "context.json").read_text(encoding="utf-8"))
    cfg = config()
    screener = Screener(cfg, cache=Cache(cfg.resolve(cfg.general.get("cache_dir", "data_cache"))),
                        as_of=pd.Timestamp(context["prepared_at"]).tz_convert(TZ).tz_localize(None))
    screener.capture_live_inputs = False
    # 提前刷新临近24小时的三表缓存，为全池评分与组装留余量；发布仍严格核验24小时。
    screener.statement_cache_ttl_days = 20 / 24
    screener.diagnostic = diagnostic
    screener._universe = pd.DataFrame(context["universe"])
    screener._div_summary = context["div_summary"]
    screener._bond = context["bond"]
    meta = next(row for row in context["eligible"] if row["code"] == code)
    if code not in context["quote_times"]:
        raise ValueError("该股票未返回有效完整收盘行情")
    raw = screener._fetch_one(code)
    statements = raw.get("statements") or {}
    has_statement = any(frame is not None and len(frame) > 0 for frame in statements.values())
    if not has_statement and all(raw.get(key) is None or len(raw[key]) == 0 for key in ("pe_hist", "pb_hist", "div", "fin")):
        raise ValueError("该股票必要明细全部不可用")
    score_started = time.monotonic()
    emit_diagnostic(diagnostic, "score", "start")
    if "continuity_parent_sha" in context:
        from touzi.score_continuity import validate_continuity, public_basis, validate_result_binding
        previous = json.loads((Path(folder) / "continuity-input.json").read_text(encoding="utf-8"))
        if previous["parent_sha"] != context["continuity_parent_sha"]:
            raise ValueError("个股续分基准提交不符")
        prior = previous.get("legacy")
        legacy = {"as_of": prior["as_of"], "entry": prior["entries"][code]} if prior and code in prior["entries"] else None
        score = screener.score_one(meta, raw, previous_continuity=previous["states"].get(code), legacy=legacy)
    else:
        score = screener.score_one(meta, raw)
    emit_diagnostic(diagnostic, "score", "ok", score_started)
    if not math.isfinite(float(score.total)):
        raise ValueError("未得到有效评分")
    export_started = time.monotonic()
    emit_diagnostic(diagnostic, "export", "start")
    entry = public_entry(score, cfg, context["macro_score"], context["quote_times"][code])
    if "continuity_parent_sha" in context:
        state = validate_continuity(score.continuity, as_of=context["score_date"])
        if public_basis(state) != entry.get("score_basis"):
            raise ValueError("个股续分结果与公共basis不符")
        validate_result_binding(state, entry)
        atomic_json(Path(output).with_suffix(".continuity.json"), state)
    atomic_json(output, entry)
    emit_diagnostic(diagnostic, "export", "ok", export_started)
    emit_diagnostic(diagnostic, "worker", "ok", started)


def score_batch(folder, batch, output, workers=6, stock_timeout=90):
    folder, output = Path(folder), Path(output)
    context = json.loads((folder / "context.json").read_text(encoding="utf-8"))
    batches = json.loads((folder / "batches.json").read_text(encoding="utf-8"))
    row = next(row for row in batches if row["batch"] == batch)
    entries, failures, diagnostics, candidate_states = {}, {}, {}, {}
    def one(code):
        # 独立进程预算避免任何上游库永久阻塞线程退出；只终止本脚本创建的子进程。
        result_path = output / f"entry-{code}.json"
        # 先覆盖本轮起点，避免重试在worker启动前失败时误读上轮侧车。
        emit_diagnostic(DiagnosticRecorder(result_path.with_suffix(".diagnostics.json")), "worker", "start")
        try:
            subprocess.run([sys.executable, str(Path(__file__).resolve()), "worker", "--folder", str(folder),
                            "--code", code, "--output", str(result_path)],
                           check=True, timeout=stock_timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return code, json.loads(result_path.read_text(encoding="utf-8")), None
        except subprocess.TimeoutExpired:
            return code, None, "个股取数/评分超过进程预算"
        except (subprocess.CalledProcessError, OSError, ValueError):
            return code, None, "个股必要数据或评分不可用"
    output.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=max(1, min(workers, 8))) as pool:
        for future in as_completed(pool.submit(one, code) for code in row["codes"]):
            code, entry, error = future.result()
            if error:
                failures[code] = error
            else:
                entries[code] = entry
                if "continuity_parent_sha" in context:
                    candidate_states[code] = json.loads((output / f"entry-{code}.continuity.json").read_text(encoding="utf-8"))
            diagnostics[code] = read_diagnostics((output / f"entry-{code}.json").with_suffix(".diagnostics.json"))
            # 每完成一只就持久化，任务终止仍可诊断真实进度。
            atomic_json(output / "batch.json", {"batch": batch, "score_date": context["score_date"],
                        "expected": row["codes"], "entries": entries, "failures": failures,
                        "diagnostics": diagnostics, **({"continuity_parent_sha": context["continuity_parent_sha"], "continuity_states": candidate_states} if "continuity_parent_sha" in context else {})})


def validate_entry_financial_age(entry, now):
    """发布时再次核验已计分的指标；过期则整条失败，不能仅换状态保留旧分。"""
    analysis = entry.get("financial_analysis") or {}
    for name, metric in (analysis.get("metrics") or {}).items():
        if metric.get("status") != "ok":
            continue
        value = metric.get("fetched_at") if "fetched_at" in metric else analysis.get("fetched_at")
        try:
            stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except (AttributeError, TypeError, ValueError) as error:
            raise ValueError("发布时财务指标实际获取时间无效：" + name) from error
        if stamp.tzinfo is None or not now - timedelta(days=1) <= stamp <= now + timedelta(minutes=1):
            raise ValueError("发布时财务指标实际获取时间过期或未来：" + name)


def assemble(folder, results, output, now=None):
    folder = Path(folder)
    context = json.loads((folder / "context.json").read_text(encoding="utf-8"))
    batches = json.loads((folder / "batches.json").read_text(encoding="utf-8"))
    flat = [code for batch in batches for code in batch["codes"]]
    if len(flat) != len(set(flat)) or set(flat) != set(context["codes"]):
        raise ValueError("冻结批次与全市场候选集合不一致")
    found = {}
    for path in Path(results).rglob("batch.json"):
        item = json.loads(path.read_text(encoding="utf-8"))
        if item["batch"] in found:
            raise ValueError("批次结果重复")
        found[item["batch"]] = item
    if set(found) != {b["batch"] for b in batches}:
        raise ValueError("仍有批次没有完成，不覆盖上次收盘评分")
    entries, failed, seen, candidates = {}, {}, set(), {}
    for batch in batches:
        result = found[batch["batch"]]
        actual = set(result["entries"]) | set(result["failures"])
        if (result["score_date"] != context["score_date"] or actual != set(batch["codes"])
                or set(result["entries"]) & set(result["failures"]) or actual & seen):
            raise ValueError("批次日期、代码或完成计数不一致")
        seen |= actual
        if "continuity_parent_sha" in context:
            if result.get("continuity_parent_sha") != context["continuity_parent_sha"] or set(result.get("continuity_states", {})) != set(result["entries"]):
                raise ValueError("批次续分基准提交或代码不一致")
            from touzi.score_continuity import validate_continuity, public_basis, validate_result_binding
            for code, state in result["continuity_states"].items():
                validate_continuity(state, as_of=context["score_date"])
                if public_basis(state) != result["entries"][code].get("score_basis"):
                    raise ValueError("批次续分公共结果不符")
                validate_result_binding(state, result["entries"][code])
            candidates.update(result["continuity_states"])
        entries.update(result["entries"])
        failed.update(result["failures"])
    built_at = now or datetime.now(TZ)
    for code, entry in list(entries.items()):
        try:
            validate_entry_financial_age(entry, built_at)
        except ValueError as error:
            # 保留全池attempted统计及明确失败，仍由原90%覆盖门禁决定能否发布。
            failed[code] = str(error)
            del entries[code]
    # 局部失败必须明确计数，覆盖过低则保持上一合格版。
    if len(entries) / len(context["codes"]) < .9:
        raise ValueError("全市场评分成功覆盖不足90%，保留上次合格版")
    counts = {k: context[k] for k in ("market_total", "eligible_total", "excluded")}
    counts.update(attempted=len(seen), scored=len(entries), failed=len(failed))
    from touzi.close_snapshot import canonical_macro_basis
    basis = canonical_macro_basis(context.get("macro_context"), context["score_date"], built_at.isoformat())
    bound = datetime.fromisoformat(context["macro_bound_at"])
    if bound.tzinfo is None or not datetime.fromisoformat(basis["computed_at"]) <= bound <= built_at:
        raise ValueError("独立宏观绑定时间不可信")
    manifest, files = export_snapshot(entries, config(), context["score_date"], context["quote_at"], counts,
                                      built_at.isoformat(), macro_context=context.get("macro_context"))
    if "continuity_parent_sha" in context:
        from scripts.score_continuity_io import stock_assets
        previous = json.loads((folder / "continuity-input.json").read_text(encoding="utf-8"))
        if previous["parent_sha"] != context["continuity_parent_sha"]:
            raise ValueError("组装续分基准提交不符")
        states = dict(previous["states"])
        states.update({code: candidates[code] for code in entries})
        files.update(stock_assets(states, context["score_date"], previous))
    write_snapshot(Path(output), files)
    atomic_json(Path(output) / "close-failures.json", {"score_date": context["score_date"], "failures": failed})
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("prepare", "worker", "score", "assemble", "outcome", "verify"))
    parser.add_argument("--folder", default=".close-input")
    parser.add_argument("--output", default=".close-output")
    parser.add_argument("--results", default=".close-results")
    parser.add_argument("--batch", type=int, default=0)
    parser.add_argument("--code")
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--stock-timeout", type=int, default=90)
    parser.add_argument("--github-output")
    parser.add_argument("--created-at", default="")
    parser.add_argument("--schedule", default="")
    parser.add_argument("--score-date", type=date.fromisoformat)
    parser.add_argument("--use-archive", action="store_true")
    parser.add_argument("--freeze-only", action="store_true")
    args = parser.parse_args()
    if args.command == "prepare":
        target = scheduled_target(args.created_at, args.schedule) if args.schedule else args.score_date
        archive = {"restore": restore_close_input} if args.use_archive else {}
        archive["freeze_only"] = args.freeze_only
        try:
            if args.schedule:
                value = prepare_scheduled(args.folder, args.created_at, args.schedule, **archive)
            elif args.score_date:
                value = prepare(args.folder, target_day=args.score_date, **archive)
            else:
                value = prepare(args.folder, **archive)
            if value.get("status") == "outside_window":
                raise ValueError(value["reason"])
        except Exception as exc:
            message = f"收盘漏更/准备失败（目标 {target or '当天'}）：{exc}"
            if os.environ.get("GITHUB_STEP_SUMMARY"):
                with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
                    summary.write(message + "\n")
            print("::error::" + message)
            raise
        if args.github_output:
            with open(args.github_output, "a", encoding="utf-8") as stream:
                stream.write("status=" + value["status"] + "\n")
                stream.write("score_date=" + value.get("score_date", "") + "\n")
                stream.write("run=" + str(value["run"]).lower() + "\n")
                stream.write("archived=" + str(value.get("archived", False)).lower() + "\n")
                stream.write("matrix=" + json.dumps(value.get("matrix", {"include": []})) + "\n")
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
                summary.write(json.dumps(value, ensure_ascii=False) + "\n")
        print(json.dumps(value, ensure_ascii=False))
    elif args.command == "outcome":
        result = workflow_outcome(json.loads(os.environ["CLOSE_NEEDS"]))
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            summary.write("收盘流水线结果：" + result + "\n")
        print(result)
    elif args.command == "verify":
        if not snapshot_covers(prior_manifest(), args.score_date, datetime.now(TZ)):
            raise ValueError("发布后未读到目标日合格评分，收盘漏更")
        print("已确认数据分支存在目标日或更新的合格快照")
    elif args.command == "worker":
        worker(args.folder, args.code, args.output)
    elif args.command == "score":
        score_batch(args.folder, args.batch, args.output, args.workers, args.stock_timeout)
    else:
        value = assemble(args.folder, args.results, args.output)
        print(json.dumps(value["universe"], ensure_ascii=False))


if __name__ == "__main__":
    main()
