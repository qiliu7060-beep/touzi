"""有界获取个股量价及已披露股东结构；实际失败不影响原基本面评分。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import math
import time

from ..market_calendar import TZ, adjacent_day, trading_day
from .stock import plain_code
from .capital_price import PRICE_SOURCE, PRICE_UNIT_VERSION, fetch_capital_prices, validate_price_rows

DATA_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"


def _num(value):
    try:
        number = float(value)
        return number if math.isfinite(number) and not isinstance(value, bool) else None
    except (ValueError, TypeError):
        return None


def _date(value):
    return str(value)[:10] if value else None


def _request(url, params, proxy):
    import requests
    proxies = {"http": proxy, "https": proxy} if proxy else None
    deadline = time.monotonic() + 15
    with requests.get(url, params=params, proxies=proxies, timeout=(3, 8), stream=True) as response:
        response.raise_for_status()
        chunks, size = [], 0
        for chunk in response.iter_content(65536):
            size += len(chunk)
            if size > 2 * 1024 * 1024 or time.monotonic() > deadline:
                raise ValueError("个股资金响应超出2MiB")
            chunks.append(chunk)
        return json.loads(b"".join(chunks))


def _table(report, code, proxy, size=100):
    payload = _request(DATA_URL, {"reportName": report, "columns": "ALL", "filter": f'(SECURITY_CODE="{code}")',
                                 "pageSize": size, "pageNumber": 1, "sortColumns": "END_DATE", "sortTypes": "-1"}, proxy)
    if payload.get("success") is not True:
        raise ValueError("股东源未返回成功结果")
    rows = payload["result"]["data"]
    if not isinstance(rows, list) or any(str(r.get("SECURITY_CODE")) != code for r in rows):
        raise ValueError("股东源代码不符")
    return rows


def normalize_counts(rows, day):
    result = []
    for row in rows:
        report, notice = _date(row.get("END_DATE")), _date(row.get("HOLD_NOTICE_DATE"))
        if not report or not notice or not report <= notice <= day or report[5:] not in ("03-31", "06-30", "09-30", "12-31"):
            continue
        result.append({"report_date": report, "disclosed_at": notice, "count": _num(row.get("HOLDER_NUM")),
                       "scope": "issuer_reported_shareholder_accounts", "comparable": row.get("CHANGE_REASON") in (None, "") and _num(row.get("CHANGE_SHARES")) == 0})
    return sorted({r["report_date"]: r for r in result}.values(), key=lambda r: r["report_date"], reverse=True)[:3]


def _eligibility(row):
    # 只按源明确提供的身份字段排除；其它/投资公司不能猜测控制关系。
    if row.get("IS_LANDSTOCK") == "1" or row.get("IS_SJKZR") == "1" or row.get("IS_DJG") == "1" or row.get("HOLDER_RELATION_LABLE") or row.get("CAMRELATION_GROUP_LABEL"):
        return False
    ratio = _num(row.get("FREE_HOLDNUM_RATIO"))
    if ratio is not None and ratio > 50:
        return False
    nature = row.get("HOLDER_TYPE")
    if nature in ("个人", "自然人", "社保基金", "养老基金", "基本养老保险基金") and row.get("IS_SJKZR") == "0" and row.get("IS_DJG") == "0":
        return True
    if nature in ("保险产品", "私募基金", "集合理财计划", "基金资产管理计划", "信托计划") and row.get("IS_SJKZR") == "0":
        return True
    # 公募未提供主动/被动分类，不按产品名字推断；未知保留原名单。
    return None


def normalize_holders(rows, day):
    groups = {}
    for row in rows:
        report, notice = _date(row.get("END_DATE")), _date(row.get("NOTICE_DATE"))
        if not report or not notice or not report <= notice <= day or report[5:] not in ("03-31", "06-30", "09-30", "12-31"):
            continue
        group = groups.setdefault(report, {"report_date": report, "disclosed_at": notice, "holders": []})
        group["disclosed_at"] = max(group["disclosed_at"], notice)
        group["holders"].append({"name": str(row.get("HOLDER_NAME") or ""), "nature": str(row.get("HOLDER_TYPE") or ""),
                                 "holding_shares": _num(row.get("HOLD_NUM")), "float_ratio": _num(row.get("FREE_HOLDNUM_RATIO")),
                                 "eligible": _eligibility(row), "rank": _num(row.get("HOLDER_RANK"))})
    for group in groups.values():
        holders = group["holders"]
        group["complete"] = len(holders) == 10 and {h["rank"] for h in holders} == set(range(1, 11)) and len({h["name"] for h in holders}) == 10
        bases = [h["holding_shares"] * 100 / h["float_ratio"] for h in holders
                 if h["holding_shares"] is not None and h["holding_shares"] > 0 and h["float_ratio"] is not None and h["float_ratio"] > 0]
        group["float_shares"] = bases[0] if len(bases) == len(holders) and bases and all(abs(b / bases[0] - 1) < 1e-5 for b in bases) else None
    return sorted(groups.values(), key=lambda r: r["report_date"], reverse=True)[:3]


def fetch_capital_inputs(code, cache, proxy=None, as_of=None):
    """最多三类并发，量价为固定双基准各一次请求；按真实抓取时间缓存，不读过期缓存冒充今日。"""
    code = plain_code(code)
    now = datetime.now(TZ)
    evaluation = as_of or now
    evaluation = datetime.fromisoformat(str(evaluation)) if not isinstance(evaluation, datetime) else evaluation
    # 实时筛选器可能只传当天日期；不能把盘后当前评估误当作当天零点。
    if evaluation.date() == now.date() and evaluation.hour == evaluation.minute == evaluation.second == evaluation.microsecond == 0:
        evaluation = now
    day = evaluation.date()
    if trading_day(day) is not True or evaluation.hour < 15:
        day = adjacent_day(day, -1)
    if day is None:
        return {"as_of": now.date().isoformat(), "evidence": {}, "errors": ["交易日历未知"]}
    day = day.isoformat()

    def prices():
        return fetch_capital_prices(code, day, proxy=proxy, now=now)

    getters = {"prices": (prices, PRICE_SOURCE, 1 / 24),
               "households": (lambda: normalize_counts(_table("RPT_HOLDERNUM_DET", code, proxy), day), "eastmoney:RPT_HOLDERNUM_DET", 1),
               "holders": (lambda: normalize_holders(_table("RPT_F10_EH_FREEHOLDERS", code, proxy), day), "eastmoney:RPT_F10_EH_FREEHOLDERS", 1)}

    def fetch(item):
        name, (getter, source, ttl) = item
        key = f"capital_{PRICE_UNIT_VERSION}_{code}_{day}" if name == "prices" else f"capital_v1_{name}_{code}_{day}"
        try:
            cached = cache.get(key, ttl_days=ttl) if cache is not None else None
            if cached is not None and len(cached):
                record = cached.iloc[0].to_dict()
                rows = json.loads(record["payload"])
                fetched = record["fetched_at"]
                if name == "prices":
                    if record.get("source") != PRICE_SOURCE or record.get("unit_version") != PRICE_UNIT_VERSION:
                        raise ValueError("资金量价缓存来源或单位版本不符")
                    validate_price_rows(rows, day)
                    stamp = datetime.fromisoformat(fetched)
                    if stamp.tzinfo is None or not 0 <= (now - stamp).total_seconds() <= 3600:
                        raise ValueError("资金量价缓存原始获取时点无效")
                state = "cache"
            else:
                rows = getter()
                if not rows:
                    raise ValueError("资金源返回空数据")
                fetched = datetime.now(TZ).isoformat()
                state = "network"
                if cache is not None:
                    import pandas as pd
                    cache.put(key, pd.DataFrame([{"payload": json.dumps(rows, ensure_ascii=False), "fetched_at": fetched, **({"source": PRICE_SOURCE, "unit_version": PRICE_UNIT_VERSION} if name == "prices" else {})}]))
            return name, rows, {"source": source, "fetched_at": fetched, "fetch_status": state, "observation_date": day if name == "prices" else rows[0]["report_date"], "rows": rows}
        except Exception as exc:
            return name, [], {"source": source, "fetched_at": None, "fetch_status": "failed", "error": type(exc).__name__}
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(fetch, getters.items()))
    return {"as_of": day, "evidence": {name: ev for name, rows, ev in results}, **{name: rows for name, rows, ev in results}}
