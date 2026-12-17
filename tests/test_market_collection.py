"""独立行情采集的暂时网络失败恢复，测试不访问外网或导入采集依赖。"""
from datetime import datetime, timedelta
import importlib
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError
import ssl

from scripts import build_market_environment as collection
from touzi.market_calendar import TZ


class Clock:
    def __init__(self):
        self.elapsed = 0

    def now(self):
        return self.elapsed

    def sleep(self, seconds):
        self.elapsed += seconds


class RetryTests(unittest.TestCase):
    def run_read(self, operation, clock, deadline=30):
        return collection.retry_network(operation, 'fixture:source', deadline=deadline,
                                        monotonic=clock.now, sleep=clock.sleep)

    def test_transient_connection_and_timeout_eventually_succeed(self):
        clock = Clock()
        operation = Mock(side_effect=[ConnectionResetError(104, 'reset'), TimeoutError(), {'real': 1}])
        self.assertEqual(self.run_read(operation, clock), {'real': 1})
        self.assertEqual(operation.call_count, 3)
        self.assertEqual(clock.elapsed, 6)

    def test_exhausted_failure_propagates_without_result(self):
        clock = Clock()
        error = ConnectionResetError(104, 'reset')
        operation = Mock(side_effect=error)
        with self.assertRaises(ConnectionResetError) as raised:
            self.run_read(operation, clock)
        self.assertIs(raised.exception, error)
        self.assertEqual(operation.call_count, 3)

    def test_validation_failure_is_not_retried(self):
        clock = Clock()
        for error in [ValueError('stale source'), KeyError('code'), FileNotFoundError('fixture')]:
            operation = Mock(side_effect=error)
            with self.assertRaises(type(error)):
                self.run_read(operation, clock)
            self.assertEqual(operation.call_count, 1)
        self.assertEqual(clock.elapsed, 0)

    def test_budget_stops_before_sleep_or_extra_request(self):
        clock = Clock()
        operation = Mock(side_effect=TimeoutError())
        with self.assertRaisesRegex(TimeoutError, '预算'):
            self.run_read(operation, clock, deadline=1)
        self.assertEqual(operation.call_count, 1)
        self.assertEqual(clock.elapsed, 0)
        clock.elapsed = 30
        with self.assertRaisesRegex(TimeoutError, '预算'):
            self.run_read(operation, clock)
        self.assertEqual(operation.call_count, 1)

    def test_result_after_deadline_is_not_accepted(self):
        clock = Clock()
        def slow():
            clock.elapsed = 31
            return 'too late'
        with self.assertRaisesRegex(TimeoutError, '预算'):
            self.run_read(slow, clock)

    def test_optional_requests_connection_error_is_transient(self):
        # CI纯测试不要求安装requests，实际采集进程使用其真实异常类型。
        try:
            requests = importlib.import_module('requests')
        except ImportError:
            self.skipTest('requests is an optional collection dependency')
        clock = Clock()
        operation = Mock(side_effect=[requests.exceptions.ConnectionError('reset'), 1])
        self.assertEqual(self.run_read(operation, clock), 1)
        operation = Mock(side_effect=requests.exceptions.SSLError('certificate invalid'))
        with self.assertRaises(requests.exceptions.SSLError):
            self.run_read(operation, clock)
        self.assertEqual(operation.call_count, 1)

    def test_http_certificate_and_unknown_url_fail_without_retry(self):
        clock = Clock()
        for error in [HTTPError('https://fixture.invalid', 403, 'denied', None, None),
                      URLError(ssl.SSLError('certificate invalid')), URLError('unknown url type')]:
            operation = Mock(side_effect=error)
            with self.assertRaises(type(error)):
                self.run_read(operation, clock)
            self.assertEqual(operation.call_count, 1)
        operation = Mock(side_effect=[URLError(ConnectionResetError()), 1])
        self.assertEqual(self.run_read(operation, clock), 1)


class Rows:
    def __init__(self, rows):
        self.rows = rows

    def tail(self, _):
        return self

    def to_dict(self, _):
        return self.rows


class CollectionTests(unittest.TestCase):
    def fixture(self, *, cross_close=False, codes=4000):
        wall = datetime(2026, 12, 15, 18, tzinfo=TZ)
        ticks = iter([wall + timedelta(minutes=i) for i in range(5)]
                     + [datetime(2026, 12, 16, 16, tzinfo=TZ) if cross_close else wall + timedelta(minutes=5)])
        class WallClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return next(ticks)
        quote_stamp = SimpleNamespace(tz_localize=lambda _: wall)
        quotes = Mock(return_value=Rows([{'quote_ts': quote_stamp}]))
        index = Rows([{'date': '2026-12-15', **{k: 100 for k in ('open', 'high', 'low', 'close', 'volume')}}])
        ak = SimpleNamespace(stock_info_a_code_name=Mock(side_effect=[ConnectionResetError(), {'code': [str(i) for i in range(codes)]}]),
                             stock_zh_index_daily=Mock(side_effect=[TimeoutError(), index, index]))
        pd = SimpleNamespace(concat=lambda *_args, **_kw: quotes.return_value,
                             notna=lambda _: True,
                             Timestamp=lambda _: SimpleNamespace(date=lambda: wall.date()))
        modules = {'akshare': ak, 'pandas': pd, 'touzi.data.stock': SimpleNamespace(fetch_realtime_quote=quotes),
                   'scripts.close_batch': SimpleNamespace(bound_http=lambda: None)}
        return wall, WallClock, ak, modules

    def test_collect_retries_same_full_universe_and_records_only_success_times(self):
        wall, clock, ak, modules = self.fixture()
        with patch.dict(sys.modules, modules), patch.object(collection, 'datetime', clock), \
                patch.object(collection.time, 'sleep'), patch.object(collection, 'build_context', return_value={'ok': True}) as build:
            self.assertEqual(collection.collect(), {'ok': True})
        codes, quotes, indices, fetched, end = build.call_args.args
        self.assertEqual(len(codes), 4000)
        self.assertEqual(ak.stock_info_a_code_name.call_count, 2)
        self.assertEqual(ak.stock_zh_index_daily.call_count, 3)
        self.assertEqual(fetched[collection.SOURCES[0]], (wall + timedelta(minutes=1)).isoformat())
        self.assertEqual(fetched[collection.SOURCES[2]], (wall + timedelta(minutes=3)).isoformat())
        self.assertEqual(end, wall + timedelta(minutes=5))

    def test_small_universe_and_cross_close_still_fail_without_build(self):
        for kwargs, message in [({'codes': 3999}, '底表异常'), ({'cross_close': True}, '收盘边界')]:
            wall, clock, ak, modules = self.fixture(**kwargs)
            with patch.dict(sys.modules, modules), patch.object(collection, 'datetime', clock), \
                    patch.object(collection.time, 'sleep'), patch.object(collection, 'build_context') as build:
                with self.assertRaisesRegex(ValueError, message):
                    collection.collect()
                build.assert_not_called()

    def test_next_open_refuses_collection_before_any_source_read(self):
        wall, clock, ak, modules = self.fixture()
        class AtOpen(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime(2026, 12, 16, 9, 30, tzinfo=TZ)
        with patch.dict(sys.modules, modules), patch.object(collection, 'datetime', AtOpen):
            with self.assertRaisesRegex(ValueError, '安全的日终'):
                collection.collect()
        ak.stock_info_a_code_name.assert_not_called()

    def test_main_keeps_hard_process_timeout_and_writes_nothing_on_failure(self):
        with patch.object(sys, 'argv', ['build_market_environment.py']), \
                patch.object(collection.subprocess, 'run', side_effect=collection.subprocess.TimeoutExpired('fixture', 300)) as run, \
                patch.object(collection, 'validate_context') as validate:
            with self.assertRaises(collection.subprocess.TimeoutExpired):
                collection.main()
        self.assertEqual(run.call_args.kwargs['timeout'], 300)
        validate.assert_not_called()


if __name__ == '__main__':
    unittest.main()
