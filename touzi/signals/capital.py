"""独立个股资金评估；未知不补零，不改变企业基本面总分。"""
from __future__ import annotations

from datetime import date, datetime, timedelta
import math
from zoneinfo import ZoneInfo

WEIGHTS = {"volume_direction": .30, "volume_activity": .10, "households": .25,
           "holder_change": .25, "holder_continuity": .10}


def number(value):
    return float(value) if type(value) in (int, float) and math.isfinite(value) else None


def clip(value, low=0, high=100):
    return min(high, max(low, value))


def _quarter_previous(value):
    d = date.fromisoformat(value)
    if (d.month, d.day) not in ((3, 31), (6, 30), (9, 30), (12, 31)):
        raise ValueError("不是季度末")
    return (
        date(d.year - 1, 12, 31) if d.month == 3 else
        date(d.year, 3, 31) if d.month == 6 else
        date(d.year, 6, 30) if d.month == 9 else date(d.year, 9, 30))


def assess_capital(raw=None, as_of=None, now=None):
    """只消费标准化公开证据，不发网络请求。"""
    day = str(as_of or date.today())[:10]
    date.fromisoformat(day)
    raw = raw or {}
    parts = {key: {"weight": weight, "status": "missing", "score": None,
                   "value": None, "note": "数据待核验"} for key, weight in WEIGHTS.items()}
    evidence = raw.get("evidence", {})
    checked = now or datetime.now(ZoneInfo("Asia/Shanghai"))

    def set_part(key, score, value, note):
        parts[key].update(status="ok", score=round(float(score), 6), value=value, note=note)

    def valid_source(key):
        source = evidence.get(key) or {}
        try:
            fetched = datetime.fromisoformat(source["fetched_at"])
            if fetched.tzinfo is None or fetched > checked + timedelta(minutes=1):
                return False
            # 披露期可低频，取数检查不能无限沿用旧缓存。
            return source.get("fetch_status") in ("network", "cache") and checked - fetched <= timedelta(days=7)
        except (KeyError, TypeError, ValueError):
            return False

    try:
        bars = raw.get("prices", [])
        if not valid_source("prices") or len(bars) < 26 or bars[-1]["date"] != day:
            raise ValueError("最近完整收盘量价不足26日或来源已过期")
        if len({b["date"] for b in bars}) != len(bars) or any(b["date"] > day for b in bars):
            raise ValueError("量价日期重复或未来")
        if any(number(b.get(k)) is None or b[k] <= 0 for b in bars for k in ("close", "volume", "amount")):
            raise ValueError("量价数值缺失或无成交")
        if bars != sorted(bars, key=lambda b: b["date"]):
            raise ValueError("量价日期未排序")
        from ..market_calendar import trading_day
        if any(trading_day(date.fromisoformat(b["date"])) is not True for b in bars):
            raise ValueError("量价包含未核验交易日")
        last = bars[-20:]
        previous = bars[-21:-1]
        total = sum(b["amount"] for b in last)
        up = sum(b["amount"] for b, p in zip(last, previous) if b["close"] > p["close"])
        flat = sum(b["amount"] for b, p in zip(last, previous) if b["close"] == p["close"])
        set_part("volume_direction", 100 * (up + .5 * flat) / total,
                 {"up_amount_ratio": up / total, "sample_days": 20}, "上涨日成交额分布代理，非主动资金净流入")
        ratio = (sum(b["volume"] for b in bars[-5:]) / 5) / (sum(b["volume"] for b in bars[-25:-5]) / 20)
        ret = bars[-1]["close"] / bars[-6]["close"] - 1
        sign = 1 if ret > 0 else -1 if ret < 0 else 0
        score = clip(50 + 25 * sign * clip((ratio - 1) / .5, -1, 1) - 50 * clip(ratio - 2, 0, 1))
        set_part("volume_activity", score, {"volume_ratio": ratio, "return5": ret}, "5日与此前20日窗口不重叠；极端放量扣分")
    except (KeyError, TypeError, ValueError, ZeroDivisionError) as exc:
        for key in ("volume_direction", "volume_activity"):
            parts[key]["note"] = str(exc)

    def published(rows):
        return sorted((r for r in rows if r.get("disclosed_at") and r["report_date"] <= r["disclosed_at"][:10] <= day),
                      key=lambda r: r["report_date"], reverse=True)

    try:
        counts = published(raw.get("households", []))
        if not valid_source("households") or len(counts) < 2:
            raise ValueError("可比已披露股东户数不足两期")
        a, b = counts[:2]
        if _quarter_previous(a["report_date"]).isoformat() != b["report_date"] or a.get("scope") != b.get("scope") or not a.get("comparable"):
            raise ValueError("股东户数季度或账户口径不可比")
        if any(number(r.get("count")) is None or r["count"] <= 0 for r in (a, b)):
            raise ValueError("股东户数无效")
        change = 100 * (a["count"] / b["count"] - 1)
        set_part("households", clip(50 - 2.5 * change), {"change_pct": change, "report_dates": [a["report_date"], b["report_date"]]}, "户数集中趋势偏好，不等于吸筹")
    except (KeyError, TypeError, ValueError, ZeroDivisionError) as exc:
        parts["households"]["note"] = str(exc)

    try:
        reports = published(raw.get("holders", []))
        if not valid_source("holders") or len(reports) < 3:
            raise ValueError("已披露十大流通股东不足三期")
        reports = reports[:3]
        if any(_quarter_previous(a["report_date"]).isoformat() != b["report_date"] for a, b in zip(reports, reports[1:])):
            raise ValueError("流通股东季度不连续")
        if any(not r.get("complete") or len(r["holders"]) != 10 for r in reports):
            raise ValueError("流通股东名单不完整")
        classification_complete = not any(h.get("eligible") is None for r in reports for h in r["holders"])
        maps = [{h["name"]: h for h in r["holders"] if h["eligible"]} for r in reports]
        if any(len(m) != sum(h["eligible"] is True for h in r["holders"]) for m, r in zip(maps, reports)):
            raise ValueError("股东名称重复")
        common = maps[0].keys() & maps[1].keys()
        bases = [number(r.get("float_shares")) for r in reports[:2]]
        if not common or any(v is None or v <= 0 for v in bases) or abs(bases[0] / bases[1] - 1) > 1e-6:
            raise ValueError("共同股东或同一股本基准缺失；不推算退出股东清仓")
        delta = 100 * sum(maps[0][n]["holding_shares"] - maps[1][n]["holding_shares"] for n in common) / bases[0]
        set_part("holder_change", clip(50 + 25 * delta), {"change_pp": delta, "common_count": len(common)}, "仅共同可比股东持股变化，非二级市场净买入")
        if not classification_complete:
            raise ValueError("部分股东身份/作用域尚未核验，连续持有分待评估")
        if not maps[0]:
            raise ValueError("没有可评估股东")
        fraction = len(maps[0].keys() & maps[1].keys() & maps[2].keys()) / len(maps[0])
        set_part("holder_continuity", 100 * fraction, {"retention_ratio": fraction}, "连续三期前十名单，不代表持股期间没有交易")
    except (KeyError, TypeError, ValueError, ZeroDivisionError) as exc:
        for key in ("holder_change", "holder_continuity"):
            if parts[key]["status"] != "ok":
                parts[key]["note"] = str(exc)
    complete = all(p["status"] == "ok" for p in parts.values())
    score = round(sum(p["score"] * p["weight"] for p in parts.values()), 6) if complete else None
    return {"schema_version": 1, "rule_version": "capital-ranking-v1", "status": "ok" if complete else "partial" if any(p["status"] == "ok" for p in parts.values()) else "unavailable",
            "score": score, "as_of": day, "parts": parts, "evidence": evidence,
            "missing": [p["note"] for p in parts.values() if p["status"] != "ok"]}


def capital_sort_key(entry):
    """资格及评级优先，完整资金在同档内参与排序。"""
    total = number(entry.get("total"))
    grade = entry.get("grade") or ("N/A" if total is None else "A+" if total >= 80 else "A" if total >= 72 else "B" if total >= 62 else "C" if total >= 50 else "D")
    capital = entry.get("capital_analysis") or {}
    value = number(entry.get("capital_score", capital.get("score")))
    status = entry.get("capital_status", capital.get("status"))
    known = status == "ok" and value is not None and 0 <= value <= 100
    return ({"建仓": 0, "接近建仓": 1, "观望": 2, "回避": 3, "候选": 4, "待核验": 5}.get(entry.get("action"), 6),
            {"A+": 0, "A": 1, "B": 2, "C": 3, "D": 4}.get(grade, 5),
            0 if known else 1, -value if known else 0, -(total if total is not None else -1), str(entry.get("code", "")))
