"""�����ϲ��Ʊ����н��ȡ������������Ƚ��ͳһΪ�����Ԫ��"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import math
import time
import urllib.request
from zoneinfo import ZoneInfo

import pandas as pd

from ..util import LOG, cached_fetch
from .stock import plain_code, to_tx_symbol
from ..diagnostics import emit_diagnostic, error_category
from .deducted_profit import fetch_deducted_parent_profit, annual_deducted_evidence

SOURCE = "sina-finance-report"
BASE = "https://quotes.sina.cn/cn/api/openapi.php/CompanyFinanceService.getFinanceReport2022"
AMOUNTS = {
    "lrb": {"revenue": ("BIZINCO",), "operating_profit": ("PERPROFIT", "OPERPROFIT"), "net_profit": ("NETPROFIT",)},
    "llb": {"operating_cash_flow": ("MANANETR",), "capex": ("ACQUASSETCASH",)},
    "fzb": {"total_liabilities": ("TOTLIAB",), "total_equity": ("RIGHAGGR", "TOTSHAREQUI")},
}
FIELDS = tuple(k for fields in AMOUNTS.values() for k in fields) + ("deducted_parent_net_profit",)


def number(value):
    try:
        v = float(value)
        return v if math.isfinite(v) and not isinstance(value, bool) else None
    except (TypeError, ValueError):
        return None


def normalize_reports(code, source, reports, fetched_at):
    """ֻ���ܾ�����ĺϲ�������ֶΣ����ӹ�ĸȨ��򼾶�������ȡ�"""
    rows = []
    for raw_date, report in reports.items():
        date = pd.to_datetime(raw_date, format="%Y%m%d", errors="coerce")
        if pd.isna(date):
            continue
        if report.get("rCurrency") != "CNY" or report.get("rType") != "�ϲ���ĩ":
            raise ValueError(f"{code} {source} �Ʊ����Ǻϲ�����ҿھ�")
        values = {i.get("item_field"): i.get("item_value") for i in report.get("data", [])}
        row = {"code": plain_code(code), "report_date": str(date.date()), "fiscal_year": date.year,
               "source": SOURCE, "statement_scope": "consolidated", "currency": "CNY", "unit": "yuan",
               "fetched_at": fetched_at, "source_updated_at": None}
        updated = number(report.get("update_time"))
        if updated is not None:
            row["source_updated_at"] = datetime.fromtimestamp(updated, ZoneInfo("Asia/Shanghai")).isoformat()
        for field, aliases in AMOUNTS[source].items():
            row[field] = next((number(values[k]) for k in aliases if number(values.get(k)) is not None), None)
        rows.append(row)
    if not rows:
        raise ValueError(f"{code} {source} ����Ч�Ʊ�")
    return pd.DataFrame(rows)


def fetch_financial_statements(code, cache, ttl_days=1, diagnostic=None, include_deducted=False):
    """�ֱ𻺴�������ʧ�ܾɻ��汣����ʵ��ȡʱ�䣬�ɴ�������ȷ������"""
    def fetch(source):
        started = time.monotonic()
        attempts, last_failure = 0, None
        emit_diagnostic(diagnostic, source, "start")
        def read():
            nonlocal attempts, last_failure
            attempts += 1
            url = f"{BASE}?paperCode={to_tx_symbol(code)}&source={source}&type=0&page=1&num=1000"
            phase = "network"
            attempt_started = time.monotonic()
            try:
                with urllib.request.urlopen(url, timeout=8) as response:
                    raw = response.read(4 * 1024 * 1024 + 1)
                    if len(raw) > 4 * 1024 * 1024:
                        phase = "response_limit"
                        raise ValueError("�����Ʊ���Ӧ��������")
                phase = "json"
                payload = json.loads(raw)
                phase = "structure"
                data = payload["result"]["data"]["report_list"]
                phase = "normalization"
                frame = normalize_reports(code, source, data, datetime.now(ZoneInfo("Asia/Shanghai")).isoformat())
                last_failure = None
                return frame
            except Exception as exc:
                last_failure = error_category(exc) if phase == "network" else {"category": phase}
                emit_diagnostic(diagnostic, source, "retry" if attempts == 1 else "failed",
                                attempt_started, **last_failure)
                raise
        try:
            frame = cached_fetch(cache, f"statements_v1_{plain_code(code)}_{source}", read,
                                 ttl_days=ttl_days, retries=1, sleep=.2)
            state = "fresh_cache" if not attempts else "stale_cache" if last_failure else "ok"
            emit_diagnostic(diagnostic, source, state, started,
                            **(last_failure if state == "stale_cache" else {}))
            return source, frame
        except Exception as exc:
            failure = last_failure or {"category": "cache"}
            emit_diagnostic(diagnostic, source, "failed", started, **failure)
            LOG.warning("%s %s �Ʊ���ȡʧ��: category=%s http_status=%s elapsed_ms=%.1f���޿��ý��",
                        plain_code(code), source, failure["category"], failure.get("http_status", "-"),
                        (time.monotonic() - started) * 1000)
            return source, pd.DataFrame()
    with ThreadPoolExecutor(max_workers=3) as pool:
        tables = dict(pool.map(fetch, AMOUNTS))
    # Ĭ�ϲ������������󣻶������桢��Դʱ�估״̬�����ı�������Ϊ��
    if include_deducted:
        tables["deducted_parent"] = fetch_deducted_parent_profit(code, cache, ttl_days=ttl_days)
    return tables


def analyze_financials(tables, industry="", as_of=None, ttl_days=1):
    """�����������Ӧ��¶������ȣ����ڽ�ֹ����ȱ���˻ظ��ɴ��ڡ�"""
    now = pd.Timestamp(as_of or datetime.now(ZoneInfo("Asia/Shanghai")))
    now = now.tz_localize("Asia/Shanghai") if now.tzinfo is None else now.tz_convert("Asia/Shanghai")
    end = now.year - (1 if (now.month, now.day) > (4, 30) else 2)
    window = list(range(end - 4, end + 1))
    frames = {}
    fetched = []
    updated = []
    for source in AMOUNTS:
        frame = (tables or {}).get(source)
        if frame is None or frame.empty:
            frames[source] = {}
            continue
        f = frame.copy()
        f["report_date"] = pd.to_datetime(f["report_date"], errors="coerce")
        f = f[f["report_date"].le(now.tz_localize(None))]
        f = f.sort_values(["report_date", "source_updated_at"], na_position="first").drop_duplicates("report_date", keep="last")
        frames[source] = {str(row["report_date"].date()): row.to_dict() for _, row in f.iterrows()}
        fetched.extend(f["fetched_at"].dropna().tolist())
        updated.extend(f["source_updated_at"].dropna().tolist())
    def actual_fetch(row):
        if not row:
            return None
        try:
            value = row.get("fetched_at")
            if value is None or pd.isna(value):
                return None
            stamp = pd.Timestamp(value)
            return stamp if stamp.tzinfo is not None and stamp <= now + pd.Timedelta(minutes=1) else None
        except (KeyError, TypeError, ValueError):
            return None
    def fresh(row):
        stamp = actual_fetch(row)
        return stamp is not None and now - pd.Timedelta(days=ttl_days) <= stamp
    def dependency_fetch(rows):
        # ÿ�����������п���ʵ�ʻ�ȡʱ�䣻��������δ֪�к�ȡ�����е���Сֵ��
        stamps = [actual_fetch(row) for row in rows]
        return min(stamps).isoformat() if stamps and all(stamp is not None for stamp in stamps) else None
    years = []
    for year in window:
        date = f"{year}-12-31"
        row = {"fiscal_year": year, "report_date": date, **{k: None for k in FIELDS},
               "source_updated_at": None, "net_margin": None, "capex_to_profit": None}
        stamps = []
        for source, mapping in AMOUNTS.items():
            report = frames[source].get(date, {})
            row.update({field: number(report.get(field)) for field in mapping})
            if report.get("source_updated_at"):
                stamps.append(report["source_updated_at"])
        row["source_updated_at"] = max(stamps) if stamps else None
        deducted, evidence = annual_deducted_evidence(
            (tables or {}).get("deducted_parent"), date, now, ttl_days)
        row["deducted_parent_net_profit"] = deducted
        row["deducted_parent_evidence"] = evidence
        if row["net_profit"] is not None and row["revenue"] is not None and row["revenue"] > 0:
            row["net_margin"] = row["net_profit"] / row["revenue"]
        if row["net_profit"] is not None and row["net_profit"] > 0 and row["capex"] is not None and row["capex"] >= 0:
            row["capex_to_profit"] = row["capex"] / row["net_profit"]
        years.append(row)
    latest = frames["fzb"][max(frames["fzb"])] if frames["fzb"] else {}
    equity, liabilities = number(latest.get("total_equity")), number(latest.get("total_liabilities"))
    # ����49���ʹ�á�������ҵ��������ֻƥ������ʽϸ����ҵ����
    financial = any(k in industry for k in ("����", "����", "֤ȯ", "����"))
    debt_exempt = financial or "���ز�" in industry
    debt_status = "missing" if equity is None or liabilities is None else "ok"
    if debt_status == "ok" and (equity <= 0 or liabilities < 0):
        debt_status = "invalid"
    if latest and not fresh(latest):
        debt_status = "stale"
    if latest and str(pd.Timestamp(latest["report_date"]).date()) < f"{end}-12-31":
        debt_status = "stale"
    if debt_exempt:
        debt_status = "not_applicable"
    ratio = liabilities / equity if equity is not None and equity > 0 and liabilities is not None and liabilities >= 0 else None
    complete_profit = all(y["net_profit"] is not None for y in years)
    complete_capex = all(y["capex"] is not None and y["capex"] >= 0 for y in years)
    profit_sum = sum(y["net_profit"] for y in years) if complete_profit else None
    capex_sum = sum(y["capex"] for y in years) if complete_capex else None
    profit_fresh = all(fresh(frames["lrb"].get(f"{year}-12-31")) for year in window)
    capex_fresh = all(fresh(frames["llb"].get(f"{year}-12-31")) for year in window)
    cumulative_status = "missing" if not complete_profit else "ok" if profit_fresh else "stale"
    capex_status = "missing" if not complete_profit or not complete_capex else "invalid" if profit_sum <= 0 else "ok"
    if complete_profit and complete_capex and not (profit_fresh and capex_fresh):
        capex_status = "stale"
    if financial:
        capex_status = "not_applicable"
    if not industry.strip():
        # ȱ����ҵʱ�޷�ȷ��ͨ����ֵ�����ԣ��������ͱ��ʹ��˶ԡ�
        debt_status = "missing"
        capex_status = "missing"
    capex_ratio = capex_sum / profit_sum if capex_sum is not None and profit_sum is not None and profit_sum > 0 else None
    annual = frames["lrb"].get(f"{end}-12-31", {})
    annual_profit = number(annual.get("net_profit"))
    annual_status = "missing" if annual_profit is None else "ok" if fresh(annual) else "stale"
    statuses = [debt_status, capex_status, annual_status, cumulative_status]
    status = "missing" if not any(frames.values()) else "stale" if "stale" in statuses else "ok" if all(s in ("ok", "not_applicable", "invalid") for s in statuses) else "partial"
    notes = ["���ʱ���ֻ֧�ǲ���������������֤�������������ơ�",
             "�۷ǹ�ĸ���������Ѻ��鹫��汾չʾ������������NPCUTԭֵ���汾������ʱ����ȱʧ��",
             "�۷ǹ���汾���鰴�����¼����Ӧ�̹�����δ�������顣"]
    if debt_exempt:
        notes.append("��ҵծ������ã�������Ʒֻ�Ԥ����")
    if financial:
        notes.append("������ҵ�ʱ���֧����ã�������Ʒֻ�Ԥ����")
    if not industry.strip():
        notes.append("��ҵ����ȱʧ��ծ����ʱ���֧ͨ�ñ�׼�����Դ����飬�ݲ�����Ʒֻ�Ԥ�����������˶ԡ�")
    if not complete_profit or not complete_capex:
        notes.append("���꾻������ʱ���֧ȱ���������ۼƱ����޷����飻������ȱ�ꡣ")
    if debt_status == "missing" and industry.strip():
        notes.append("���ºϲ���ծ��Ȩ����ȱʧ��ծ��ָ���޷����顣")
    if status == "stale":
        notes.append("ʵ�ʻ�ȡʱ��򱨸���δͨ�����ʶȺ��飬�����ָ�겻����Ʒֺ�ȷ����Ԥ����")
    return {"status": status, "source": SOURCE, "currency": "CNY", "unit": "yuan", "statement_scope": "consolidated",
            "fetched_at": min(fetched) if fetched else None, "source_updated_at": max(updated) if updated else None,
            "window": {"start_year": window[0], "end_year": end, "years": window}, "years": years,
            "metrics": {"debt_equity": {"value": ratio, "status": debt_status, "excellent": ratio < .8 if debt_status == "ok" else None,
                                        "report_date": str(pd.Timestamp(latest["report_date"]).date()) if latest else None, "total_equity": equity,
                                        "fetched_at": dependency_fetch([latest])},
                        "capex_to_profit": {"value": capex_ratio, "status": capex_status, "excellent": capex_ratio < .25 if capex_status == "ok" else None,
                                            "net_profit_sum": profit_sum, "capex_sum": capex_sum,
                                            "fetched_at": dependency_fetch([frames[source].get(f"{year}-12-31") for source in ("lrb", "llb") for year in window])},
                        "annual_net_profit": {"value": annual_profit, "status": annual_status, "fetched_at": dependency_fetch([annual])},
                        "cumulative_net_profit": {"value": profit_sum, "status": cumulative_status,
                                                  "fetched_at": dependency_fetch([frames["lrb"].get(f"{year}-12-31") for year in window])}},
            "loss_years": [y["fiscal_year"] for y in years if y["net_profit"] is not None and y["net_profit"] < 0], "notes": notes}
