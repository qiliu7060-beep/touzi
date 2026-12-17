"""ÿ��������ˮ�ߣ�����ȫ�г������޽��̾��㡢�ۺϲ�ԭ�ӷ���������Ƭ��"""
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
    """AkShare����requests����û��timeout��ͳһ��������/��ȡ�߽硣"""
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
            raise ValueError("�ϴ������嵥����")
        return json.loads(data)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise


def scheduled_target(created_at, schedule):
    """ê��ԭʼrun����ʱ�̣����ܲ�Ư�ƣ���ȡ��cron���������ִ���ա�

    GitHub���ṩԭʼscheduled_at�����ܴ�runner���������ƶ�Ŀ���ա�
    cron��UTC��һ�������У��賿����Ҳ������UTC�յı���ʱ�����̡�
    """
    if schedule not in CLOSE_SCHEDULES:
        raise ValueError("δ֪���̵��ȱ���ʽ")
    anchor = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    if anchor.tzinfo is None:
        raise ValueError("���д���ʱ�����ע��ʱ��")
    anchor = anchor.astimezone(timezone.utc)
    minute, hour, *_ = schedule.split()
    nominal = anchor.replace(hour=int(hour), minute=int(minute), second=0, microsecond=0)
    while nominal > anchor or nominal.weekday() >= 5:
        nominal -= timedelta(days=1)
    return nominal.date()


def recovery_window(day, now):
    """ֻ������һ�����տ���ǰ���������ʵ���̱��ۣ���ģ����ʷ���档"""
    next_day = adjacent_day(day, 1)
    if next_day is None:
        raise ValueError("�޷�������һ�����գ�����ȫ����")
    local = now.astimezone(TZ)
    opening = local.replace(year=next_day.year, month=next_day.month, day=next_day.day,
                            hour=9, minute=30, second=0, microsecond=0)
    closing = local.replace(year=day.year, month=day.month, day=day.day,
                            hour=15, minute=0, second=0, microsecond=0)
    if not closing <= now.astimezone(TZ) < opening:
        raise ValueError(f"©�� {day}���ѳ�����ȫ���ָ̻����ڣ���ֹ�ô������鲹��")


def snapshot_covers(previous, day, now):
    """�ѳɹ���ͬ�ջ���¿��տ��ݵ���������ϡ��/���嵥����ð��ɹ���"""
    if not previous or previous.get("score_date", "") < day.isoformat():
        return False
    from touzi.close_snapshot import validate_counts
    if previous.get("kind") != "touzi-close-v1" or previous.get("schema_version") != 1:
        raise ValueError("���������嵥�汾��Ч")
    published_day = validate_close_time(previous["score_date"], previous["quote_at"], previous["built_at"], now)
    if published_day > now.astimezone(TZ).date():
        raise ValueError("���������嵥������δ��")
    index = previous["index"]
    validate_counts(previous["universe"], len(index))
    codes = [row["code"] for row in index]
    shard_codes = [c for shard in previous["shards"] for c in shard["codes"]]
    if (len(set(codes)) != len(codes) or sorted(codes) != sorted(shard_codes)
            or previous["universe"]["scored"] / previous["universe"]["eligible_total"] < .9):
        raise ValueError("���������嵥������Ч")
    return True


def workflow_outcome(needs):
    """�����Ž�����always���У�ֻ���ѷ������ϸ��ݵȻ�ǽ����������ɹ���"""
    prep = needs["prepare"]
    if needs["check"]["result"] != "success" or prep["result"] != "success":
        raise ValueError("����У���׼��ʧ�ܣ�δȷ�Ϸ���")
    status = prep["outputs"].get("status")
    if status in ("already_published", "non_trading_day"):
        return status
    if (status != "ready" or needs["score"]["result"] != "success"
            or needs["publish"]["result"] != "success"):
        raise ValueError("��������δ��ɲ����鷢��")
    return "published"


def frozen_input(folder, day, now):
    """����ǰ�ٴκ������ڡ�ʵ�ʶ���ʱ��ͱ��۸��ǡ�"""
    folder = Path(folder)
    context = json.loads((folder / "context.json").read_text(encoding="utf-8"))
    batches = json.loads((folder / "batches.json").read_text(encoding="utf-8"))
    score_date = day.isoformat()
    if context["schema_version"] != 1 or context["score_date"] != score_date:
        raise ValueError("��������汾�����ղ���")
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
        raise ValueError("���������ѡ�������򱨼۸�����Ч")
    for stamp in quote_times.values():
        validate_close_time(score_date, stamp, prepared, now)
    if max(quote_times.values(), key=datetime.fromisoformat) != quote_at:
        raise ValueError("��������ԭʼ����ʱ�䲻һ��")
    return {"run": True, "status": "ready", "score_date": score_date,
            "matrix": {"include": [{"batch": b["batch"]} for b in batches]},
            "eligible": len(codes)}


def restore_close_input(folder, day, now):
    """ֻ�ӱ�վ main ���������̹�������ȡ���ɱ��ͬ�����롣"""
    repo = os.environ["GITHUB_REPOSITORY"]
    endpoint = f"repos/{repo}/actions"
    name = "close-input-" + day.isoformat()

    def api(path, *options):
        return subprocess.check_output(["gh", "api", path, *options], text=True, timeout=45)

    try:
        rows = api(f"{endpoint}/artifacts?name={name}&per_page=100",
                   "--paginate", "--jq", ".artifacts[] | @json")
    except subprocess.SubprocessError:
        print(f"::warning::�޷���ѯ {name}��ʵʱȡ������ͨ����ȫ����")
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
            print(f"::warning::�޷�ʹ������ {run_id} �� {name}����������ͬ�մ浵")
            continue
        return dict(result, archived=True, archived_run=run_id)
    return None


def prepare(folder, batch_size=100, now=None, previous=None, target_day=None, restore=None):
    import pandas as pd
    from touzi.screener import Screener, _merge_live_quotes
    from touzi.data.stock import fetch_realtime_quote
    from touzi.regime import build_macro_context
    from touzi.util import Cache

    # �̶�now��ȷ���Բ��ԣ���ʵ�����������󷵻غ����¶�ȡʱ�ӡ�
    fixed_now = now
    clock = lambda: fixed_now if fixed_now is not None else datetime.now(TZ)
    now = clock().astimezone(TZ)
    day = target_day or now.date()
    state = trading_day(day)
    if state is None:
        raise ValueError(f"Ŀ������ {day} ���ں��齻��������")
    if not state:
        return {"run": False, "status": "non_trading_day", "score_date": day.isoformat(),
                "reason": "����ǽ����գ��������̷���"}
    # �ֹ����д���������ʽ�������գ���ʱ�������Я���̶�Ŀ���ա�
    if target_day is None and (now.hour, now.minute) < (15, 0):
        return {"run": False, "status": "outside_window", "reason": "�Ǻ��齻��������ʱ��"}
    previous = prior_manifest() if previous is None else previous
    if snapshot_covers(previous, day, now):
        return {"run": False, "status": "already_published", "score_date": day.isoformat(),
                "reason": "Ŀ���ջ�����������кϸ���������"}
    if restore is not None:
        archived = restore(folder, day, now)
        if archived is not None:
            return archived
    recovery_window(day, now if restore is None else clock().astimezone(TZ))
    bound_http()
    cfg = config()
    cache = Cache(cfg.resolve(cfg.general.get("cache_dir", "data_cache")))
    screener = Screener(cfg, cache=cache, as_of=pd.Timestamp(now.replace(tzinfo=None)))
    screener.capture_live_inputs = False
    universe = screener.load_universe()
    # �嵥����Ϊ����ȫ�г��ױ������ܴ����Ѿ�����ֵ��ȡ�ı���
    if universe.empty or len(universe) > MAX_CODES or universe["code"].duplicated().any():
        raise ValueError("ȫ�г���Ʊ�ױ�Ϊ�ա��ظ�����")
    eligible, rejected = screener.prefilter(universe)
    if eligible.empty:
        raise ValueError("û��ͨ����ɸ�ĺ�ѡ����������ʷ�ϸ���")
    codes = sorted(eligible["code"].astype(str))
    quotes = fetch_realtime_quote(codes, screener.proxy)
    quote_checked_at = clock().astimezone(TZ)
    recovery_window(day, quote_checked_at)
    # ÿ����Ҫ��ͬһ��ʵ�����գ�ʧ�ܵĴ��뱣���ں�ѡ���ϲ�����ʧ�ܡ�
    accepted = {}
    if quotes is not None and len(quotes) and quotes["code"].duplicated().any():
        raise ValueError("���̱��۴����ظ��������ܻ�Ͻ���")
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
        raise ValueError("��ʵ��������/ʱ�串�ǲ���90%")
    valid_quotes = quotes[quotes["code"].astype(str).isin(accepted)].copy()
    frozen, quote_at, coverage = _merge_live_quotes(eligible, valid_quotes)
    if quote_at is None or coverage < .9:
        raise ValueError("ȫ�г���ѡ�����������鸲�ǲ���90%")
    timestamps = sorted(accepted[c] for c in codes if c in accepted)
    # ��Ƭ���������Լ���ԭʼʱ�䣻manifestʹ�ñ���������ʵ����ʱ�䡣
    final_quote = timestamps[-1]
    macro = build_macro_context(cfg, cache=cache, proxy=screener.proxy, as_of=pd.Timestamp(now.replace(tzinfo=None)))
    if not math.isfinite(float(macro.macro_score)):
        raise ValueError("��۱����ֲ����ã�������α�������̽��")
    # �������ι��ý���ױ�����ۡ���Ϣ������ծȯ��׼������С��������������
    context = {"schema_version": 1, "score_date": day.isoformat(), "quote_at": final_quote,
               "universe": universe.to_dict("records"),
               "eligible": frozen.to_dict("records"), "codes": codes,
               "quote_times": {c: accepted[c] for c in codes if c in accepted},
               "macro_score": float(macro.macro_score),
               "div_summary": screener._div_summary_map(), "bond": screener._bond_yield(),
               "market_total": len(universe), "eligible_total": len(codes), "excluded": len(rejected)}
    prepared_at = clock().astimezone(TZ)
    recovery_window(day, prepared_at)
    context["prepared_at"] = prepared_at.isoformat()
    folder = Path(folder)
    atomic_json(folder / "context.json", context)
    matrix = [{"batch": i // batch_size, "codes": codes[i:i + batch_size]} for i in range(0, len(codes), batch_size)]
    atomic_json(folder / "batches.json", matrix)
    return {"run": True, "status": "ready", "matrix": {"include": [{"batch": row["batch"]} for row in matrix]},
            "score_date": day.isoformat(), "eligible": len(codes)}


def prepare_scheduled(folder, created_at, schedule, now=None, previous=None, restore=None):
    """��������Ŀ����©����¼�����ָ��Դ�����ʵ���̴��ڵ���Ŀ�ꡣ"""
    observed = now if now is not None else datetime.now(TZ)
    if observed.tzinfo is None:
        raise ValueError("���Ⱥ���ʱ�̱���ע��ʱ��")
    original = scheduled_target(created_at, schedule)
    created = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    if created > observed + timedelta(minutes=1):
        raise ValueError("���д���ʱ����δ��")
    state = trading_day(original)
    if state is None:
        raise ValueError(f"Ŀ������ {original} ���ں��齻��������")
    # �������б��������������֣������������Ϊ©����
    if not state:
        return prepare(folder, now=now, previous=previous, target_day=original)
    previous = prior_manifest() if previous is None else previous
    original_covered = snapshot_covers(previous, original, observed)
    selected = original
    try:
        recovery_window(original, observed)
    except ValueError:
        if restore is not None and not original_covered:
            archived = restore(folder, original, observed)
            if archived is not None:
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
                    # ���в���ץ���ս��棻ԭĿ���ѷ�����ֻ���ݵ�ȷ�ϡ�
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
        message = f"ԭĿ�� {original} ����©�����ѹ����������Իָ� {selected}��������ԭ��������"
        print("::warning::" + message)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
                summary.write(message + "\n")
    result = prepare(folder, now=now, previous=previous if previous is not None else {},
                     target_day=selected, restore=restore)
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
    screener.diagnostic = diagnostic
    screener._universe = pd.DataFrame(context["universe"])
    screener._div_summary = context["div_summary"]
    screener._bond = context["bond"]
    meta = next(row for row in context["eligible"] if row["code"] == code)
    if code not in context["quote_times"]:
        raise ValueError("�ù�Ʊδ������Ч������������")
    raw = screener._fetch_one(code)
    statements = raw.get("statements") or {}
    has_statement = any(frame is not None and len(frame) > 0 for frame in statements.values())
    if not has_statement and all(raw.get(key) is None or len(raw[key]) == 0 for key in ("pe_hist", "pb_hist", "div", "fin")):
        raise ValueError("�ù�Ʊ��Ҫ��ϸȫ��������")
    score_started = time.monotonic()
    emit_diagnostic(diagnostic, "score", "start")
    score = screener.score_one(meta, raw)
    emit_diagnostic(diagnostic, "score", "ok", score_started)
    if not math.isfinite(float(score.total)):
        raise ValueError("δ�õ���Ч����")
    export_started = time.monotonic()
    emit_diagnostic(diagnostic, "export", "start")
    entry = public_entry(score, cfg, context["macro_score"], context["quote_times"][code])
    atomic_json(output, entry)
    emit_diagnostic(diagnostic, "export", "ok", export_started)
    emit_diagnostic(diagnostic, "worker", "ok", started)


def score_batch(folder, batch, output, workers=6, stock_timeout=90):
    folder, output = Path(folder), Path(output)
    context = json.loads((folder / "context.json").read_text(encoding="utf-8"))
    batches = json.loads((folder / "batches.json").read_text(encoding="utf-8"))
    row = next(row for row in batches if row["batch"] == batch)
    entries, failures, diagnostics = {}, {}, {}
    def one(code):
        # ��������Ԥ������κ����ο����������߳��˳���ֻ��ֹ���ű��������ӽ��̡�
        result_path = output / f"entry-{code}.json"
        # �ȸ��Ǳ�����㣬����������worker����ǰʧ��ʱ������ֲ೵��
        emit_diagnostic(DiagnosticRecorder(result_path.with_suffix(".diagnostics.json")), "worker", "start")
        try:
            subprocess.run([sys.executable, str(Path(__file__).resolve()), "worker", "--folder", str(folder),
                            "--code", code, "--output", str(result_path)],
                           check=True, timeout=stock_timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return code, json.loads(result_path.read_text(encoding="utf-8")), None
        except subprocess.TimeoutExpired:
            return code, None, "����ȡ��/���ֳ�������Ԥ��"
        except (subprocess.CalledProcessError, OSError, ValueError):
            return code, None, "���ɱ�Ҫ���ݻ����ֲ�����"
    output.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=max(1, min(workers, 8))) as pool:
        for future in as_completed(pool.submit(one, code) for code in row["codes"]):
            code, entry, error = future.result()
            if error:
                failures[code] = error
            else:
                entries[code] = entry
            diagnostics[code] = read_diagnostics((output / f"entry-{code}.json").with_suffix(".diagnostics.json"))
            # ÿ���һֻ�ͳ־û���������ֹ�Կ������ʵ���ȡ�
            atomic_json(output / "batch.json", {"batch": batch, "score_date": context["score_date"],
                        "expected": row["codes"], "entries": entries, "failures": failures,
                        "diagnostics": diagnostics})


def validate_entry_financial_age(entry, now):
    """����ʱ�ٴκ����ѼƷֵ�ָ�ꣻ����������ʧ�ܣ����ܽ���״̬�����ɷ֡�"""
    analysis = entry.get("financial_analysis") or {}
    for name, metric in (analysis.get("metrics") or {}).items():
        if metric.get("status") != "ok":
            continue
        value = metric.get("fetched_at") if "fetched_at" in metric else analysis.get("fetched_at")
        try:
            stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except (AttributeError, TypeError, ValueError) as error:
            raise ValueError("����ʱ����ָ��ʵ�ʻ�ȡʱ����Ч��" + name) from error
        if stamp.tzinfo is None or not now - timedelta(days=1) <= stamp <= now + timedelta(minutes=1):
            raise ValueError("����ʱ����ָ��ʵ�ʻ�ȡʱ����ڻ�δ����" + name)


def assemble(folder, results, output, now=None):
    folder = Path(folder)
    context = json.loads((folder / "context.json").read_text(encoding="utf-8"))
    batches = json.loads((folder / "batches.json").read_text(encoding="utf-8"))
    flat = [code for batch in batches for code in batch["codes"]]
    if len(flat) != len(set(flat)) or set(flat) != set(context["codes"]):
        raise ValueError("����������ȫ�г���ѡ���ϲ�һ��")
    found = {}
    for path in Path(results).rglob("batch.json"):
        item = json.loads(path.read_text(encoding="utf-8"))
        if item["batch"] in found:
            raise ValueError("���ν���ظ�")
        found[item["batch"]] = item
    if set(found) != {b["batch"] for b in batches}:
        raise ValueError("��������û����ɣ��������ϴ���������")
    entries, failed, seen = {}, {}, set()
    for batch in batches:
        result = found[batch["batch"]]
        actual = set(result["entries"]) | set(result["failures"])
        if (result["score_date"] != context["score_date"] or actual != set(batch["codes"])
                or set(result["entries"]) & set(result["failures"]) or actual & seen):
            raise ValueError("�������ڡ��������ɼ�����һ��")
        seen |= actual
        entries.update(result["entries"])
        failed.update(result["failures"])
    built_at = now or datetime.now(TZ)
    for code, entry in list(entries.items()):
        try:
            validate_entry_financial_age(entry, built_at)
        except ValueError as error:
            # ����ȫ��attemptedͳ�Ƽ���ȷʧ�ܣ�����ԭ90%�����Ž������ܷ񷢲���
            failed[code] = str(error)
            del entries[code]
    # �ֲ�ʧ�ܱ�����ȷ���������ǹ����򱣳���һ�ϸ�档
    if len(entries) / len(context["codes"]) < .9:
        raise ValueError("ȫ�г����ֳɹ����ǲ���90%�������ϴκϸ��")
    counts = {k: context[k] for k in ("market_total", "eligible_total", "excluded")}
    counts.update(attempted=len(seen), scored=len(entries), failed=len(failed))
    manifest, files = export_snapshot(entries, config(), context["score_date"], context["quote_at"], counts,
                                      built_at.isoformat())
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
    args = parser.parse_args()
    if args.command == "prepare":
        target = scheduled_target(args.created_at, args.schedule) if args.schedule else args.score_date
        archive = {"restore": restore_close_input} if args.use_archive else {}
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
            message = f"����©��/׼��ʧ�ܣ�Ŀ�� {target or '����'}����{exc}"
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
            summary.write("������ˮ�߽����" + result + "\n")
        print(result)
    elif args.command == "verify":
        if not snapshot_covers(prior_manifest(), args.score_date, datetime.now(TZ)):
            raise ValueError("������δ����Ŀ���պϸ����֣�����©��")
        print("��ȷ�����ݷ�֧����Ŀ���ջ���µĺϸ����")
    elif args.command == "worker":
        worker(args.folder, args.code, args.output)
    elif args.command == "score":
        score_batch(args.folder, args.batch, args.output, args.workers, args.stock_timeout)
    else:
        value = assemble(args.folder, args.results, args.output)
        print(json.dumps(value["universe"], ensure_ascii=False))


if __name__ == "__main__":
    main()
