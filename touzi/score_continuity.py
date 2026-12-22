"""仅在真实资料未变且来源有效时沿用评分时钟；状态由发布层持久化。"""
from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from datetime import date, datetime, timezone
import hashlib
import json
import math
import re
from zoneinfo import ZoneInfo

import pandas as pd

POLICY = "unchanged-inputs-v1"
TZ = ZoneInfo("Asia/Shanghai")
COMPONENT_KEYS = {"domestic_policy_rate", "domestic_reserve_ratio", "domestic_m1", "domestic_m2", "policy", "dividend_statistics", "quality_window"}
FIELDS = {"raw_id", "config_id", "formula_version", "scoring_as_of", "accepted_at", "status"}
VOLATILE = {"fetched_at", "checked_at", "cache_saved_at", "computed_at", "built_at", "fetch_status",
            "cache_status", "source_status", "time_status", "age_seconds", "ttl_seconds", "freshness",
            "fetched_at_basis", "error_type"}


def empty_continuity():
    return {"schema_version": 1, "policy": POLICY, "components": {}}


def _day(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("评分基准日期无效")
    return date.fromisoformat(value)


def _stamp(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})", value):
        raise ValueError("评分基准接受时间无效")
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("评分基准接受时间必须带时区")
    return stamp


def _normal(value):
    if isinstance(value, pd.DataFrame):
        columns = sorted(str(c) for c in value.columns if str(c) not in VOLATILE)
        rows = []
        for index, row in value.iterrows():
            record = {key: _normal(row[key]) for key in columns}
            if isinstance(value.index, pd.DatetimeIndex):
                record["$index"] = _normal(index)
            rows.append(record)
        return sorted(rows, key=lambda item: json.dumps(item, sort_keys=True, ensure_ascii=False))
    if isinstance(value, pd.Series):
        return _normal(value.to_frame("value"))
    if isinstance(value, Mapping):
        return {str(k): _normal(v) for k, v in sorted(value.items(), key=lambda pair: str(pair[0])) if str(k) not in VOLATILE}
    if isinstance(value, (list, tuple)):
        return [_normal(v) for v in value]
    if value is None or value is pd.NaT or value is pd.NA:
        return None
    if isinstance(value, (datetime, date, pd.Timestamp)):
        return value.isoformat()
    if hasattr(value, "item"):
        return _normal(value.item())
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, (str, bool, int)):
        return value
    raise ValueError("评分身份包含不支持的类型：" + type(value).__name__)


def input_identity(value):
    content = json.dumps(_normal(value), ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _validate_result(key, item):
    result = item["result"]
    if key == "policy":
        if set(result) != {"score"} or not _finite(result["score"]) or not 0 <= result["score"] <= 100:
            raise ValueError("政策续分结果无效")
    elif key == "dividend_statistics":
        if set(result) != {"dps_ttm", "consecutive_years", "dividend_count_detail"} or not _finite(result["dps_ttm"]) or result["dps_ttm"] < 0 or any(type(result[k]) is not int or result[k] < 0 for k in ("consecutive_years", "dividend_count_detail")):
            raise ValueError("股息统计续分结果无效")
    elif key == "quality_window":
        if set(result) != {"scoring_as_of", "window", "metrics"} or result["scoring_as_of"] != item["scoring_as_of"]:
            raise ValueError("财务续分时钟不一致")
        day = _day(item["scoring_as_of"])
        end = day.year-(1 if (day.month, day.day) > (4, 30) else 2)
        metrics = result["metrics"]
        if result["window"] != {"start_year": end-4, "end_year": end, "years": list(range(end-4,end+1))} or not isinstance(metrics, dict) or set(metrics) != {"debt_equity", "capex_to_profit"} or any(v is not None and not _finite(v) for v in metrics.values()):
            raise ValueError("财务续分窗口或指标无效")
    else:
        fields = {"part", "raw_records"} if key == "domestic_policy_rate" else {"part"}
        if set(result) != fields or not isinstance(result["part"], dict):
            raise ValueError("国内资金续分结果无效")
        part = result["part"]
        if part.get("status") != "ok" or not _finite(part.get("score")) or not _finite(part.get("value")) or _day(part["observation_date"]) > _day(item["scoring_as_of"]):
            raise ValueError("国内资金续分依据无效")
        if key in {"domestic_m1", "domestic_m2"}:
            window = part.get("window")
            if not isinstance(window, list) or len(window) != 6 or any(not isinstance(row, dict) or set(row) != {"period", "value"} or not _finite(row["value"]) for row in window):
                raise ValueError("货币续分窗口缺失")
            try:
                periods = [pd.Period(row["period"], freq="M") for row in window]
            except (TypeError, ValueError) as exc:
                raise ValueError("货币续分月份无效") from exc
            if [str(p) for p in periods] != [row["period"] for row in window] or periods != list(pd.period_range(periods[0], periods=6, freq="M")) or str(periods[-1]) != part["observation_date"][:7] or part["value"] != window[-1]["value"]:
                raise ValueError("货币续分月份不连续")
            if key == "domestic_m1" and (periods[0] < pd.Period("2025-01", freq="M") or part.get("definition_version") != "pbc-m1-2025"):
                raise ValueError("M1续分口径无效")
            if key == "domestic_m2" and part.get("definition_version") != "source-current":
                raise ValueError("M2续分口径无效")
            old_mean = sum(row["value"] for row in window[:3])/3
            new_mean = sum(row["value"] for row in window[3:])/3
            if not _finite(part.get("previous_mean")) or not _finite(part.get("current_mean")) or abs(part["previous_mean"]-old_mean)>1e-8 or abs(part["current_mean"]-new_mean)>1e-8:
                raise ValueError("货币续分均值不一致")
            expected = min(100., max(0., 50+25*(new_mean-old_mean)))
        else:
            expected = min(100., max(0., 50-part["value"]*(1 if key == "domestic_policy_rate" else 50)))
        if abs(expected-part["score"]) > 1e-8:
            raise ValueError("国内资金续分数值不一致")
        if "raw_records" in result and (not isinstance(result["raw_records"], dict) or len(result["raw_records"]) > 5000 or any(not isinstance(k, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}\|(?:7天|隔夜)", k) or not isinstance(v, str) or not re.fullmatch(r"[a-f0-9]{64}", v) for k,v in result["raw_records"].items())):
            raise ValueError("央行原始记录身份无效")


def validate_continuity(state, *, as_of=None, with_results=True):
    if not isinstance(state, dict) or set(state) != {"schema_version", "policy", "components"} or type(state["schema_version"]) is not int or state["schema_version"] != 1 or state["policy"] != POLICY:
        raise ValueError("续分状态版本无效")
    components = state["components"]
    if not isinstance(components, dict) or not set(components) <= COMPONENT_KEYS:
        raise ValueError("续分分项无效")
    ceiling = _day(str(as_of)[:10]) if as_of is not None else None
    for key, item in components.items():
        if not isinstance(item, dict) or set(item) != FIELDS | ({"result"} if with_results else set()):
            raise ValueError("续分元数据字段无效")
        if any(not isinstance(item[key], str) or not re.fullmatch(r"[a-f0-9]{64}", item[key]) for key in ("raw_id", "config_id")):
            raise ValueError("续分原始身份无效")
        if not isinstance(item["formula_version"], str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,100}", item["formula_version"]) or item["status"] not in {"held", "recomputed", "bootstrap", "legacy_reproduced"}:
            raise ValueError("续分策略或状态无效")
        basis = _day(item["scoring_as_of"])
        accepted = _stamp(item["accepted_at"])
        if basis > accepted.astimezone(TZ).date() or ceiling is not None and basis > ceiling:
            raise ValueError("续分评分时点不能是未来")
        if with_results:
            if not isinstance(item["result"], dict) or len(json.dumps(item["result"], ensure_ascii=False, allow_nan=False).encode("utf-8")) > 131072:
                raise ValueError("续分结果缺失或超限")
            _validate_result(key, item)
    return deepcopy(state)


def public_basis(state):
    result = validate_continuity(state)
    for component in result["components"].values():
        component.pop("result")
    return result


def resolve_component(key, raw, config, formula_version, as_of, calculate, *, previous=None, now=None, source_ok=True, legacy=None):
    """先核验本轮来源，再选原评分时钟；不以旧结果补来源失败。"""
    day = str(as_of)[:10]
    _day(day)
    if key not in COMPONENT_KEYS or not source_ok:
        raise ValueError("本轮来源未核验，不能晋升续分")
    clock = now or datetime.now(timezone.utc)
    if clock.tzinfo is None or _day(day) > clock.astimezone(TZ).date():
        raise ValueError("续分真实时间无效")
    prior = validate_continuity(previous, as_of=day)["components"].get(key) if previous is not None else None
    if prior and _stamp(prior["accepted_at"]) > clock:
        raise ValueError("续分基准接受时间不能是未来")
    raw_id, config_id = input_identity(raw), input_identity(config)
    if prior and (prior["raw_id"], prior["config_id"], prior["formula_version"]) == (raw_id, config_id, formula_version):
        result = deepcopy(prior)
        result["status"] = "held"
        return result
    scoring_day, status = day, "recomputed" if prior else "bootstrap"
    result = None
    # 旧版迁移只能声称在原时点可复现；不得伪造旧版已保存的完整原始身份。
    if prior is None and legacy is not None:
        try:
            legacy_day = str(legacy["as_of"])[:10]
            if _day(legacy_day) <= _day(day):
                candidate = calculate(legacy_day)
                if input_identity(candidate) == input_identity(legacy["result"]):
                    result, scoring_day, status = candidate, legacy_day, "legacy_reproduced"
        except (KeyError, TypeError, ValueError):
            pass
    if result is None:
        result = calculate(scoring_day)
    component = {"raw_id": raw_id, "config_id": config_id, "formula_version": formula_version,
                 "scoring_as_of": scoring_day, "accepted_at": clock.isoformat(), "status": status,
                 "result": _normal(result)}
    state = empty_continuity()
    state["components"][key] = component
    validate_continuity(state, as_of=day)
    return component


def validate_result_binding(state, value):
    """校验可直接绑定的数值；统计时钟不是股息/质量最终总分。"""
    checked = validate_continuity(state)
    components = checked["components"]
    if "macro" in value and {"domestic_policy_rate", "domestic_reserve_ratio", "domestic_m1", "domestic_m2"}.intersection(components):
        parts = value["macro"]["rules"]["domestic"]["detail"]["parts"]
        for key, part in (("domestic_policy_rate", "policy_rate"), ("domestic_reserve_ratio", "reserve_ratio"), ("domestic_m1", "m1"), ("domestic_m2", "m2")):
            if key in components and input_identity(components[key]["result"]["part"]) != input_identity(parts[part]):
                raise ValueError("宏观续分结果与公开分项不一致")
    elif "policy" in components and value.get("policy") != components["policy"]["result"].get("score"):
        raise ValueError("个股政策续分结果与公开分数不一致")
    if "dividend_statistics" in components:
        result = components["dividend_statistics"]["result"]
        if input_identity(result) != input_identity(value.get("valuation_detail", {}).get("dividend_statistics")):
            raise ValueError("股息统计续分依据与公开值不一致")
        if not _finite(value.get("price")) or value["price"] <= 0 or not _finite(value.get("dy")) or abs(value["dy"]-result["dps_ttm"]/value["price"]*100) > 1e-8:
            raise ValueError("股息率必须使用保留统计和真实本次价格")
    if "quality_window" in components:
        result = components["quality_window"]["result"]
        quality = value.get("financial_analysis", {}).get("quality", {})
        actual = {"scoring_as_of": quality.get("scoring_as_of"), "window": quality.get("scoring_window"), "metrics": quality.get("scoring_metrics")}
        if input_identity(result) != input_identity(actual):
            raise ValueError("财务评分窗口续分依据与公开值不一致")
        scores, weights = quality.get("sub_scores", {}), quality.get("weights", {})
        if not _finite(value.get("quality")) or any(not _finite(w) or w < 0 for w in weights.values()) or any(score is not None and not _finite(score) for score in scores.values()):
            raise ValueError("质量续分数值无效")
        known = [(weights[k], score) for k, score in scores.items() if _finite(score) and k in weights]
        denominator = sum(weight for weight, _ in known)
        if not denominator or abs(sum(weight*score for weight, score in known)/denominator-value["quality"]) > 1e-8:
            raise ValueError("质量总分与保留基准的子分不一致")
    return True
