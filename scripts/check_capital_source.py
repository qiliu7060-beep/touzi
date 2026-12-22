"""固定四只公开证券的只读联网验收，不访问持仓或发布收盘评分。"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from touzi.data.capital_price import PRICE_SOURCE, PRICE_UNIT_VERSION, fetch_capital_prices
from touzi.market_calendar import TZ, adjacent_day, trading_day
from touzi.signals.capital import assess_capital


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default='.capital-source-check/summary.json')
    args = parser.parse_args()
    now = datetime.now(TZ)
    day = now.date() if trading_day(now.date()) is True and now.hour >= 15 else adjacent_day(now.date(), -1)
    def check(code):
        record = {'code': code, 'source': PRICE_SOURCE, 'unit_version': PRICE_UNIT_VERSION,
                  'volume_unit': 'shares', 'amount_unit': 'yuan', 'as_of': day.isoformat() if day else None}
        try:
            if day is None:
                raise ValueError('calendar_unknown')
            bars = fetch_capital_prices(code, day.isoformat(), now=now)
            fetched = datetime.now(TZ)
            assessed = assess_capital({'prices': bars, 'evidence': {'prices': {'source': PRICE_SOURCE,
                'fetched_at': fetched.isoformat(), 'fetch_status': 'network'}}}, day.isoformat(), fetched)
            parts = {k: assessed['parts'][k] for k in ('volume_direction', 'volume_activity')}
            ok = all(p['status'] == 'ok' for p in parts.values())
            record.update(status='ok' if ok else 'unknown', rows=len(bars), first=bars[0]['date'],
                          last=bars[-1]['date'], fetched_at=fetched.isoformat(), parts=parts,
                          capital_score=None, note='仅40%量价子分；股东结构未在此smoke中核验')
        except Exception as error:
            record.update(status='unknown', error_type=type(error).__name__, capital_score=None)
        return record
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(check, ['600479', '000848', '000538', '600989']))
    result = {'checked_at': now.isoformat(), 'read_only': True, 'results': results}
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    return 0 if all(row['status'] == 'ok' for row in results) else 1


if __name__ == '__main__':
    raise SystemExit(main())
