"""验证受控生产请求；目标日期不是报价时间，也不隐式触发生产。"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from touzi.market_calendar import TZ, trading_day

MAX_BYTES = 2048


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('生产请求含重复字段')
        result[key] = value
    return result


def load_request(path, now=None):
    """只接受公开日期与审计时间，真实日终安全窗口仍由生产者验证。"""
    now = now if now is not None else datetime.now(TZ)
    if now.tzinfo is None:
        raise ValueError('当前时间必须带时区')
    with Path(path).open('rb') as stream:
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError('生产请求超出大小限制')
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ValueError('生产请求不是合法UTF-8 JSON') from error
    if not isinstance(value, dict) or set(value) != {'schema_version', 'score_date', 'requested_at'}:
        raise ValueError('生产请求字段不匹配')
    if type(value['schema_version']) is not int or value['schema_version'] != 1:
        raise ValueError('生产请求版本无效')
    text = value['score_date']
    if not isinstance(text, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', text):
        raise ValueError('目标评分日期格式无效')
    day = date.fromisoformat(text)
    if day > now.astimezone(TZ).date() or trading_day(day) is not True:
        raise ValueError('目标评分日期在未来、非交易日或未知日历范围')
    requested = value['requested_at']
    if not isinstance(requested, str) or not re.fullmatch(
        r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})', requested
    ):
        raise ValueError('请求审计时间格式或时区无效')
    stamp = datetime.fromisoformat(requested.replace('Z', '+00:00'))
    if stamp.tzinfo is None or stamp > now + timedelta(minutes=1):
        raise ValueError('请求审计时间在未来或没有时区')
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--request', default='.github/refresh-request.json')
    parser.add_argument('--github-output')
    args = parser.parse_args()
    value = load_request(args.request)
    if args.github_output:
        with Path(args.github_output).open('a', encoding='utf-8', newline='\n') as stream:
            stream.write('score_date=' + value['score_date'] + '\n')
    print(json.dumps(value, ensure_ascii=False))


if __name__ == '__main__':
    main()
