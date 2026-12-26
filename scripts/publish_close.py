"""把已验证的收盘分片一次性提交至独立数据分支；失败不移动现有分支。"""
from __future__ import annotations

import argparse
import base64
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from touzi.close_snapshot import validate_close_time, validate_counts, canonical_macro_basis, same_day_macro_migration, validate_macro_basis
from touzi.macro_context import validate_context, validate_v1, project_v1, input_rollback, MAX_CONTEXT_BYTES

REPOSITORY = "qiliu7060-beep/touzi"
BRANCH = "close-data"


def validate_folder(folder):
    root = Path(folder).resolve()
    raw = (root / "close-scores.json").read_bytes()
    if len(raw) > 2 * 1024 * 1024:
        raise ValueError("清单超限")
    manifest = json.loads(raw)
    if manifest.get("schema_version") != 1 or manifest.get("kind") != "touzi-close-v1":
        raise ValueError("清单版本错误")
    from touzi.market_calendar import valid_calendar
    if not valid_calendar(manifest.get("trading_calendar"), manifest["score_date"]):
        raise ValueError("收盘清单日历未核验")
    validate_close_time(manifest["score_date"], manifest["quote_at"], manifest["built_at"])
    validate_counts(manifest["universe"], len(manifest["index"]))
    files, codes = {"close-scores.json": raw}, set()
    by_code = {item["code"]: item for item in manifest["index"]}
    if len(by_code) != len(manifest["index"]):
        raise ValueError("索引代码重复")
    for shard in manifest["shards"]:
        name = shard["path"]
        if not re.fullmatch(r"close-score-parts/\d{4}-\d{2}-\d{2}-[a-f0-9]{16}-\d{3}\.json", name):
            raise ValueError("分片路径非法")
        data = (root / name).read_bytes()
        if len(data) > 4 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != shard["sha256"]:
            raise ValueError("分片大小或哈希不符")
        part = json.loads(data)
        entries = part["entries"]
        if (part.get("schema_version") != 1 or part.get("kind") != "touzi-close-part-v1"
                or part.get("score_date") != manifest["score_date"]
                or len(entries) > 100 or not entries or set(entries) != set(shard["codes"])
                or len(set(shard["codes"])) != len(shard["codes"]) or set(entries) & codes):
            raise ValueError("分片日期或代码覆盖不一致")
        for code, entry in entries.items():
            item = by_code.get(code, {})
            if item.get("shard") != name or entry.get("code") != code or any(entry.get(k) != item.get(k) for k in ("name", "action", "total")):
                raise ValueError("分片与索引不一致")
            if any(key in entry for key in ("holding", "holdings", "owner", "user_id", "cost", "shares")):
                raise ValueError("公开快照不得包含私人台账")
        codes.update(entries)
        files[name] = data
    if codes != set(by_code):
        raise ValueError("索引覆盖不完整")
    if "macro_basis" in manifest:
        basis = validate_macro_basis(manifest["macro_basis"], manifest["score_date"], manifest["built_at"])
        proof_path = f"close-macro-contexts/{manifest['score_date']}-{basis['snapshot_id']}.json"
        for name in ("investment-context.json", "investment-context-v2.json", proof_path):
            with (root / name).open('rb') as source:
                raw_context = source.read(MAX_CONTEXT_BYTES + 1)
            if len(raw_context) > MAX_CONTEXT_BYTES:
                raise ValueError("收盘宏观资产超出大小限制")
            files[name] = raw_context
        context = validate_context(files[proof_path], datetime.fromisoformat(manifest["built_at"]))
        if canonical_macro_basis(context, manifest["score_date"], manifest["built_at"]) != basis or json.loads(files["investment-context-v2.json"]) != context or json.loads(files["investment-context.json"]) != project_v1(context):
            raise ValueError("收盘宏观证据与投影不一致")
        for shard in manifest["shards"]:
            for entry in json.loads(files[shard["path"]])["entries"].values():
                checks = [c for c in entry["buy_checks"] if c.get("key") == "macro"]
                if len(checks) != 1 or checks[0].get("known") is not True or checks[0].get("value") != basis["score"]:
                    raise ValueError("收盘条目宏观分与证据不一致")
                for check in entry.get("sell_checks", []):
                    if check.get("key") in ("sell_macro_score", "sell_macro_reduce_score") and check.get("value") != basis["score"]:
                        raise ValueError("收盘卖出宏观分与证据不一致")
    continuity_path = root / "score-continuity/stock-index-v1.json"
    if continuity_path.exists():
        from scripts.score_continuity_io import STOCK_INDEX, load_stock_assets, validate_accepted_times
        from touzi.score_continuity import public_basis, validate_result_binding
        index_raw = continuity_path.read_bytes()
        if len(index_raw) > 1024 * 1024:
            raise ValueError("续分索引超限")
        index = json.loads(index_raw)
        if index["accepted_close"] != manifest["score_date"]:
            raise ValueError("续分索引与收盘日期不符")
        def get_state_part(path):
            data = (root / path).read_bytes()
            if len(data) > 4 * 1024 * 1024:
                raise ValueError("续分分片超限")
            files[path] = data
            return data
        states = load_stock_assets(index, get_state_part)
        for shard in manifest["shards"]:
            for code, entry in json.loads(files[shard["path"]])["entries"].items():
                if code not in states or public_basis(states[code]) != entry.get("score_basis"):
                    raise ValueError("收盘续分状态与公开basis不符")
                validate_result_binding(states[code], entry)
                validate_accepted_times(states[code], manifest["built_at"])
        files[STOCK_INDEX] = index_raw
    elif any("score_basis" in entry for shard in manifest["shards"] for entry in json.loads(files[shard["path"]])["entries"].values()):
        raise ValueError("收盘续分缺少权威状态资产")
    return manifest, files


def publish(folder, token, request=None):
    manifest, files = validate_folder(folder)
    if not token:
        raise ValueError("缺少流水线仓库写入凭据")
    def api(method, path, value=None, missing=False):
        payload = json.dumps(value).encode() if value is not None else None
        req = urllib.request.Request("https://api.github.com/repos/" + REPOSITORY + path,
              data=payload, method=method, headers={"Authorization": "Bearer " + token,
              "Accept": "application/vnd.github+json", "User-Agent": "touzi-close-publisher"})
        try:
            with (request or urllib.request.urlopen)(req, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            if missing and exc.code == 404:
                return None
            # 不输出请求头、token或原始远端报文。
            raise RuntimeError(f"数据分支发布失败：HTTP {exc.code}") from None
    for attempt in range(3):
        old = api("GET", "/git/ref/heads/" + BRANCH, missing=True)
        parent = old["object"]["sha"] if old else None
        base = api("GET", "/git/commits/" + parent)["tree"]["sha"] if parent else None
        assets = dict(files)
        if old:
            previous = api("GET", "/contents/close-scores.json?ref=" + parent, missing=True)
            if previous:
                previous = json.loads(base64.b64decode(previous["content"]))
                if previous.get("score_date", "") >= manifest["score_date"] and not same_day_macro_migration(previous, manifest):
                    return {"published": False, "reason": "该交易日或更新日期已有合格评分"}
            if "macro_basis" in manifest:
                new = json.loads(assets["investment-context-v2.json"])
                previous_v2 = api("GET", "/contents/investment-context-v2.json?ref=" + parent, missing=True)
                preserve = False
                if previous_v2:
                    prior = validate_context(base64.b64decode(previous_v2["content"]), freshness=False)
                    preserve = input_rollback(new, prior) or datetime.fromisoformat(new["built_at"]) < datetime.fromisoformat(prior["built_at"])
                previous_v1 = api("GET", "/contents/investment-context.json?ref=" + parent, missing=True)
                if previous_v1:
                    prior = validate_v1(base64.b64decode(previous_v1["content"]), freshness=False)
                    candidate = project_v1(new)
                    preserve = preserve or any(datetime.fromisoformat(candidate[key]) < datetime.fromisoformat(prior[key]) for key in ("built_at",)) or any(datetime.fromisoformat(candidate["macro"][key]) < datetime.fromisoformat(prior["macro"][key]) for key in ("computed_at",)) or candidate["bond"]["observation_date"] < prior["bond"]["observation_date"] or datetime.fromisoformat(candidate["bond"]["fetched_at"]) < datetime.fromisoformat(prior["bond"]["fetched_at"])
                if preserve:
                    # 日终采用的不可变proof仍同树晋升；当前主页若更晚则不回退其资产。
                    assets.pop("investment-context-v2.json")
                    assets.pop("investment-context.json")
        if "score-continuity/stock-index-v1.json" in assets:
            from scripts.score_continuity_io import STOCK_INDEX, assert_publish_base
            assert_publish_base(api, parent, STOCK_INDEX, json.loads(assets[STOCK_INDEX]))
        elements = []
        for name, data in assets.items():
            blob = api("POST", "/git/blobs", {"content": base64.b64encode(data).decode(), "encoding": "base64"})
            elements.append({"path": name, "mode": "100644", "type": "blob", "sha": blob["sha"]})
        tree_data = {"tree": elements}
        if base:
            tree_data["base_tree"] = base
        tree = api("POST", "/git/trees", tree_data)
        commit = api("POST", "/git/commits", {"message": "Publish close scores " + manifest["score_date"], "tree": tree["sha"], "parents": [parent] if parent else []})
        if parent:
            try:
                api("PATCH", "/git/refs/heads/" + BRANCH, {"sha": commit["sha"], "force": False})
            except RuntimeError as error:
                if attempt < 2 and any(f"HTTP {code}" in str(error) for code in (409, 422)):
                    continue
                raise
        else:
            api("POST", "/git/refs", {"ref": "refs/heads/" + BRANCH, "sha": commit["sha"]})
        if "macro_basis" in manifest:
            proof = f"close-macro-contexts/{manifest['score_date']}-{manifest['macro_basis']['snapshot_id']}.json"
            for name in ("close-scores.json", proof):
                saved = api("GET", "/contents/" + name + "?ref=" + commit["sha"])
                if base64.b64decode(saved["content"]) != assets[name]:
                    raise ValueError("收盘canonical发布固定提交读回不一致")
        return {"published": True, "sha": commit["sha"], "score_date": manifest["score_date"]}
    raise RuntimeError("收盘数据分支并发更新，请重试")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--folder", default=".close-output")
    parser.add_argument("--validate-only", action="store_true")
    options = parser.parse_args()
    if options.validate_only:
        data, _ = validate_folder(options.folder)
        print(json.dumps(data["universe"], ensure_ascii=False))
    else:
        print(json.dumps(publish(options.folder, os.environ.get("GH_TOKEN", "")), ensure_ascii=False))
