"""国内资金的纯评分；缺失不归零、不以剩余子项冒充完整资金分。"""
from __future__ import annotations

import math
import pandas as pd
from .macro import RuleResult

WEIGHTS = {"policy_rate": .30, "reserve_ratio": .20, "m1": .25, "m2": .25}
FORMULA = "touzi-macro-v2-liquidity"


def money_momentum(frame, column, as_of):
    """仅比较完整、同口径的连续六个已发布月份。"""
    if frame is None or column not in frame:
        raise ValueError("货币供应序列缺失")
    if not isinstance(frame.index, pd.DatetimeIndex) or frame.index.has_duplicates:
        raise ValueError("货币月份无效或重复")
    end = pd.Timestamp(as_of).to_period("M") - 1
    data = pd.to_numeric(frame.loc[frame.index.to_period("M") <= end, column], errors="coerce").sort_index()
    if len(data) < 6:
        raise ValueError("货币连续六个月不足")
    data = data.iloc[-6:]
    periods = data.index.to_period("M")
    if list(periods) != list(pd.period_range(periods[-1]-5, periods[-1], freq="M")) or not all(math.isfinite(float(x)) for x in data):
        raise ValueError("货币窗口断档或数值缺失")
    # 新口径正式启用后六个月即可独立比较，不跨入待核验的旧口径回溯值。
    if column == "m1_yoy" and periods[0] < pd.Period("2025-01", "M"):
        raise ValueError("M1窗口跨入未经核验的旧口径")
    if (end - periods[-1]).n > 1:
        raise ValueError("货币来源观测月份陈旧")
    old, new = float(data.iloc[:3].mean()), float(data.iloc[3:].mean())
    delta = new-old
    return {"status": "ok", "score": min(100., max(0., 50+25*delta)),
            "value": float(data.iloc[-1]), "previous_mean": old, "current_mean": new,
            "delta_pp": delta, "observation_date": str(data.index[-1].date()),
            "window": [{"period": str(day.to_period("M")), "value": float(value)} for day, value in data.items()],
            "definition_version": "pbc-m1-2025" if column == "m1_yoy" else "source-current",
            "note": "同比增速动能；改善不等于资金已流入股票"}


def continued_money_momentum(frame, column, as_of, *, previous=None, legacy=None, now=None, source_ok=True, config_version="money-momentum-v1"):
    """当前来源及陈旧门槛先查；日历推进不解冻原六个月数值窗口。"""
    from ..score_continuity import resolve_component
    if column not in {"m1_yoy", "m2_yoy"}:
        raise ValueError("未知货币口径")
    money_momentum(frame, column, as_of)
    name = "m1" if column == "m1_yoy" else "m2"
    old = None
    if legacy and frame.index.max().date() <= pd.Timestamp(legacy["as_of"]).date():
        old = {"as_of": legacy["as_of"], "result": {"part": legacy["part"]}}
    config = {"column": column, "definition_version": "pbc-m1-2025" if name == "m1" else "source-current",
              "months": 6, "split": 3, "slope": 25, "config_version": config_version}
    return resolve_component("domestic_"+name, frame[[column]], config, "money-"+name+"-clock-v1", str(pd.Timestamp(as_of).date()),
        lambda day: {"part": money_momentum(frame, column, day)}, previous=previous, legacy=old, now=now, source_ok=source_ok)


def score_domestic(money, policy, reserve, as_of, money_parts=None):
    parts = {}
    for key, getter in (("m1", lambda: money_parts["m1"] if money_parts is not None else money_momentum(money, "m1_yoy", as_of)),
                        ("m2", lambda: money_parts["m2"] if money_parts is not None else money_momentum(money, "m2_yoy", as_of)),
                        ("policy_rate", lambda: policy), ("reserve_ratio", lambda: reserve)):
        try:
            item = getter()
            if not isinstance(item, dict) or item.get("status") != "ok" or not isinstance(item.get("score"), (int, float)) or not math.isfinite(item["score"]):
                raise ValueError((item or {}).get("note", "来源未核验"))
            parts[key] = item
        except (ValueError, TypeError, KeyError) as exc:
            parts[key] = {"status": "missing", "score": None, "value": None, "note": str(exc)}
    missing = [k for k, v in parts.items() if v["status"] != "ok"]
    value = float("nan") if missing else sum(WEIGHTS[k]*parts[k]["score"] for k in WEIGHTS)
    detail = {"sub_scores": {k: p["score"] for k, p in parts.items()}, "weights": WEIGHTS,
              "parts": parts, "missing": missing,
              "reference_note": "北向成交参与度/季度持仓仅参考，未接入的参考数据不作流入判断；M1-M2不重复计分"}
    explain = "；".join(f"{k}：{p.get('score') if p['status']=='ok' else p['note']}" for k, p in parts.items())
    return RuleResult("国内资金环境", value, "待核验" if missing else "资金动能评估", detail=detail, explain=explain)
