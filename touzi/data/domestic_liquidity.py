"""央行操作公告与准备金事件适配；有界请求、保留逐条真实来源。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import re
import time
from urllib.parse import urljoin
import pandas as pd
from bs4 import BeautifulSoup
from ..util import cached_fetch, build_proxies


def policy_raw_records(frame, previous=None):
    """滚动抓取覆盖缩短不算新公告；覆盖内修订/新增仍改变身份。"""
    from ..score_continuity import input_identity
    if frame is None or frame.empty:
        raise ValueError("央行原始公告缺失")
    records = {}
    for row in frame.to_dict("records"):
        day = str(pd.Timestamp(row["date"]).date())
        tenor = "隔夜" if row["tenor"] == "1天" else row["tenor"]
        key = day + "|" + str(tenor)
        digest = input_identity({"date": day, "tenor": tenor, "rate": float(row["rate"]), "source": row.get("source")})
        if key in records and records[key] != digest:
            raise ValueError("央行同日同期限原始值冲突")
        records[key] = digest
    earliest = min(key[:10] for key in records)
    # 仅保留本轮完整覆盖之前的已接受行；本轮覆盖内删除会改变身份。
    return {**{key: value for key, value in (previous or {}).items() if key[:10] < earliest}, **records}

BASE = "https://www.pbc.gov.cn"
LIST = BASE + "/zhengcehuobisi/125207/125213/125431/125475/index.html"


def parse_operation(html, observed, source):
    soup = BeautifulSoup(html, "html.parser")
    rows = []
    for table in soup.find_all("table"):
        # 仅解析无嵌套的业务表，避免整个页面布局表重复匹配。
        if table.find("table"):
            continue
        text = re.sub(r"\s+", "", table.get_text("", strip=True))
        if not any(x in text for x in ("中标利率", "操作利率")):
            continue
        for tr in table.find_all("tr"):
            cells = [re.sub(r"\s+", "", td.get_text("", strip=True)) for td in tr.find_all(["td", "th"])]
            if len(cells) < 2 or not re.fullmatch(r"(?:隔夜|[17]天)", cells[0]):
                continue
            rates = [float(m.group(1)) for c in cells[1:] for m in [re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)%", c)] if m]
            if len(rates) == 1:
                rows.append({"date": str(observed), "tenor": cells[0], "rate": rates[0], "source": source})
    if not rows:
        full_text = re.sub(r"\s+", "", soup.get_text("", strip=True))
        # 同一官方栏目也刊载香港央票发行，不能把它当国内主要政策利率。
        if "央行票据" in full_text and "香港" in full_text and "逆回购" not in full_text:
            return []
        for tr in soup.find_all("tr"):
            cells = [re.sub(r"\s+", "", td.get_text("", strip=True)) for td in tr.find_all(["td", "th"], recursive=False)]
            if len(cells) == 3 and cells[0] in ("7天", "隔夜", "1天") and all(re.fullmatch(r"0(?:\.0+)?亿元", c) for c in cells[1:]):
                return []  # 官方明确零投标、零中标，不据此构造新利率。
        raise ValueError("央行公告没有可核验的操作利率表")
    return rows


def fetch_policy_operations(cache, proxy, as_of, metadata=None, ttl_days=0):
    cutoff = pd.Timestamp(as_of)-pd.DateOffset(months=6)
    deadline = time.monotonic()+150
    def fetch():
        import requests
        def get(url):
            remaining = deadline-time.monotonic()
            if remaining <= 0:
                raise TimeoutError("央行采集总预算耗尽")
            with requests.get(url, proxies=build_proxies(proxy), timeout=min(10, remaining),
                              allow_redirects=False, stream=True) as response:
                response.raise_for_status()
                if response.status_code != 200:
                    raise ValueError("央行公告响应越界或重定向")
                chunks, size = [], 0
                for chunk in response.iter_content(65536):
                    size += len(chunk)
                    if size > 2*1024*1024 or time.monotonic() > deadline:
                        raise ValueError("央行公告响应超出大小或时间预算")
                    chunks.append(chunk)
                return b"".join(chunks).decode("utf-8")
        links = {}
        for page in range(1, 17):
            url = LIST if page == 1 else urljoin(LIST, f"17081-{page}.html")
            soup = BeautifulSoup(get(url), "html.parser")
            dates = []
            for a in soup.find_all("a", href=True):
                href = a["href"]
                if not re.fullmatch(r"/zhengcehuobisi/125207/125213/125431/125475/\d{19}/index.html", href):
                    continue
                nearby = a.find_parent("td")
                match = re.search(r"20\d{2}-\d{2}-\d{2}", nearby.get_text() if nearby else "")
                if match:
                    day = pd.Timestamp(match.group())
                    dates.append(day)
                    if day <= pd.Timestamp(as_of):
                        links[BASE+href] = str(day.date())
            if not dates:
                raise ValueError("央行公告分页为空或格式变化")
            if min(dates) <= cutoff-pd.Timedelta(days=10):
                break
        else:
            raise ValueError("央行公告六个月分页覆盖不足")
        selected = [(url, day) for url, day in links.items() if pd.Timestamp(day) >= cutoff-pd.Timedelta(days=10)]
        if not selected or len(selected) > 260:
            raise ValueError("央行公告覆盖为空或过大")
        def one(pair):
            url, day = pair
            # 历史公告按固定URL缓存；本次来源检查仍依赖当前分页真实响应。
            key = "pbc_omo_"+url.split("/")[-2]
            saved = cache.get(key, ttl_days=3650)
            if saved is not None and len(saved):
                return saved.to_dict("records")
            try:
                rows = parse_operation(get(url), day, url)
            except ValueError as exc:
                raise ValueError(f"{day} {url}: {exc}") from exc
            fetched_at = datetime.now(timezone.utc).isoformat()
            for row in rows:
                row["fetched_at"] = fetched_at
            cache.put(key, pd.DataFrame(rows))
            return rows
        with ThreadPoolExecutor(max_workers=6) as pool:
            rows = [row for result in pool.map(one, selected) for row in result]
        return pd.DataFrame(rows)
    return cached_fetch(cache, "pbc_policy_operations", fetch, ttl_days=ttl_days, retries=0,
                        allow_stale_on_error=False, metadata=metadata)


def policy_change(frame, as_of):
    end = pd.Timestamp(as_of)
    start = end-pd.DateOffset(months=6)
    if frame is None or frame.empty:
        raise ValueError("央行操作序列缺失")
    data = frame.copy()
    data["date"] = pd.to_datetime(data["date"])
    data["tenor"] = data["tenor"].replace({"1天": "隔夜"})
    data = data[data.date <= end].sort_values("date")
    if data.empty or data.date.max() < end-pd.Timedelta(days=7) or data.date.min() > start:
        raise ValueError("央行六个月基期或最新公告覆盖不足")
    # 按主要期限分段；隔夜成为主工具后不把7天利率与隔夜直接相减。
    switch = pd.Timestamp("2026-11-02")
    main = data[((data.tenor == "7天") & (data.date < switch)) |
                ((data.tenor == "隔夜") & (data.date >= switch))]
    if main.empty or main.date.max() < end-pd.Timedelta(days=7):
        raise ValueError("当期主要政策工具公告不足")
    latest = main.iloc[-1]
    changes = 0.
    for tenor, group in data.groupby("tenor"):
        daily = group.groupby("date").rate.agg(["min", "max"])
        if (daily["min"] != daily["max"]).any():
            raise ValueError("同日同期限利率冲突")
        series = daily["min"]
        if tenor == "7天":
            series = series[series.index < switch]
        elif tenor == "隔夜":
            series = series[series.index >= switch]
        else:
            continue
        changes += float(series.diff().loc[series.index > start].sum())*100
    return {"status": "ok", "score": min(100., max(0., 50-changes)), "value": changes,
            "delta_bp": changes, "observation_date": str(latest.date.date()),
            "observations": [{**r, "date": str(r["date"].date())} for r in data.to_dict("records")],
            "note": "六个月同期限操作利率变化；工具换锚不计降息", "source": "pbc:open-market-operations"}


def fetch_reserve(cache, proxy, metadata=None, ttl_days=0):
    import akshare as ak
    return cached_fetch(cache, "eastmoney_reserve_requirement", ak.macro_china_reserve_requirement_ratio,
                        ttl_days=ttl_days, retries=0, allow_stale_on_error=False, metadata=metadata)


def reserve_change(frame, as_of):
    end = pd.Timestamp(as_of)
    start = end-pd.DateOffset(months=6)
    if frame is None or frame.empty:
        raise ValueError("准备金事件表缺失")
    d = frame.copy()
    for target, field in (("effective", "生效时间"), ("announced", "公布时间")):
        dates = d[field].astype(str)
        if not dates.str.fullmatch(r"(?:\d{4}-\d{2}-\d{2}|\d{4}年\d{1,2}月\d{1,2}日)").all():
            raise ValueError("准备金公告或生效日期格式未经核验")
        normalized = dates.str.replace(r"^(\d{4})年(\d{1,2})月(\d{1,2})日$", r"\1-\2-\3", regex=True)
        d[target] = pd.to_datetime(normalized, format="%Y-%m-%d", errors="coerce")
    if d[["effective", "announced"]].isna().any().any():
        raise ValueError("准备金公告或生效日期缺失")
    d = d[(d.effective <= end)&(d.announced <= end)].sort_values("effective")
    if d.empty or d.effective.min() > start:
        raise ValueError("准备金事件表未覆盖基期")
    change = 0.
    for _, row in d[d.effective > start].iterrows():
        remark = str(row.get("备注", ""))
        if any(token in remark for token in ("定向", "外汇")):
            continue
        large = float(row["大型金融机构-调整幅度"])
        small = float(row["中小金融机构-调整幅度"])
        if not all(map(lambda x: pd.notna(x), (large, small))) or abs(large-small) > 1e-8:
            raise ValueError("准备金各机构调整不一致，全面幅度待核验")
        change += large
    return {"status": "ok", "score": min(100., max(0., 50-50*change)), "value": change,
            "delta_pp": change, "observation_date": str(d.iloc[-1].effective.date()),
            "note": "人民币全面调整；定向与外汇调整不折算全国幅度", "source": "eastmoney:reserve-requirement"}
