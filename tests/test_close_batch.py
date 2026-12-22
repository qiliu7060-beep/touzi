"""收盘批次冻结、个股进程预算、原子聚合与发布的确定性回归。"""
from datetime import datetime
import json
from pathlib import Path
from types import SimpleNamespace
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import pandas as pd

from scripts.close_batch import assemble, atomic_json, prepare, score_batch
from scripts.publish_close import validate_folder
import tests.test_close_snapshot as fixtures
from tests.test_close_snapshot import QUOTE, BUILT
from touzi.close_snapshot import public_entry
from touzi.config import load_config
from touzi.market_calendar import TZ
from tests.test_close_schedule import macro_fixture


class CloseBatchTests(unittest.TestCase):
    def setUp(self):
        source = patch('scripts.close_batch.read_previous', return_value={'parent_sha':None,'base_asset_sha256':None,'states':{},'legacy':None})
        source.start()
        self.addCleanup(source.stop)

    def test_financial_age_at_publication_uses_metric_proof_and_fails_closed(self):
        from scripts.close_batch import validate_entry_financial_age
        now = datetime.fromisoformat(BUILT)
        entry = {"financial_analysis":{"fetched_at":"2026-10-20T17:00:00+08:00","metrics":{
            "debt_equity":{"status":"ok","fetched_at":"2026-10-23T17:00:00+08:00"},
            "capex_to_profit":{"status":"stale","fetched_at":"2026-10-20T17:00:00+08:00"}}}}
        validate_entry_financial_age(entry,now)
        for stamp in [None,"bad","2026-10-23T17:00:00","2026-10-23T17:24:01+08:00","2026-10-22T17:22:59+08:00"]:
            entry["financial_analysis"]["metrics"]["debt_equity"]["fetched_at"] = stamp
            with self.assertRaises(ValueError):validate_entry_financial_age(entry,now)
        entry["financial_analysis"]["metrics"]["debt_equity"]["fetched_at"] = "2026-10-23T17:24:00+08:00"
        validate_entry_financial_age(entry,now)
        entry["financial_analysis"]["metrics"]["debt_equity"]["fetched_at"] = "2026-10-22T17:23:00+08:00"
        validate_entry_financial_age(entry,now)
        with self.assertRaises(ValueError):validate_entry_financial_age(entry,datetime(2026,10,23,17,23,1,tzinfo=TZ))

    def test_expired_entry_is_failed_before_original_coverage_gate(self):
        cfg=load_config()
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);codes=[f"{i:06d}" for i in range(1,11)]
            atomic_json(root/'input/context.json',dict(score_date='2026-10-23',quote_at=QUOTE,codes=codes,market_total=12,eligible_total=10,excluded=2,macro_context=macro_fixture('2026-10-23'),macro_bound_at=BUILT))
            atomic_json(root/'input/batches.json',[{'batch':0,'codes':codes}])
            entries={c:public_entry(fixtures.CloseSnapshotTests().sample(c),cfg,50,QUOTE) for c in codes}
            entries[codes[0]]["financial_analysis"]["metrics"]["debt_equity"]["fetched_at"]="2026-10-22T17:22:59+08:00"
            result=dict(batch=0,score_date='2026-10-23',entries=entries,failures={})
            atomic_json(root/'results/0/batch.json',result)
            manifest=assemble(root/'input',root/'results',root/'output',now=datetime.fromisoformat(BUILT))
            self.assertEqual(manifest['universe']['attempted'],10)
            self.assertEqual(manifest['universe']['scored'],9)
            self.assertEqual(manifest['universe']['failed'],1)
            failures=json.loads((root/'output/close-failures.json').read_text(encoding='utf8'))['failures']
            self.assertIn(codes[0],failures)
            entries[codes[1]]["financial_analysis"]["metrics"]["debt_equity"]["fetched_at"]="2026-10-22T17:22:59+08:00"
            atomic_json(root/'results/0/batch.json',result)
            with self.assertRaisesRegex(ValueError,'不足90%'):assemble(root/'input',root/'results',root/'refused',now=datetime.fromisoformat(BUILT))
            self.assertFalse((root/'refused/close-scores.json').exists())

    def test_close_worker_reserves_financial_cache_age_without_changing_default(self):
        from scripts.close_batch import worker
        from touzi.screener import Screener
        fake = SimpleNamespace(_fetch_one=lambda _: {"statements": {"lrb": pd.DataFrame([{"x": 1}])}},
                               score_one=lambda *args: SimpleNamespace(total=80))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            atomic_json(root / "context.json", {"prepared_at": BUILT, "universe": [],
                        "div_summary": {}, "bond": 2, "eligible": [{"code": "000001"}],
                        "quote_times": {"000001": QUOTE}, "macro_score": 50})
            with patch("scripts.close_batch.bound_http"), patch("touzi.screener.Screener", return_value=fake), \
                 patch("scripts.close_batch.public_entry", return_value={"code": "000001"}):
                worker(root, "000001", root / "entry.json")
        self.assertEqual(fake.statement_cache_ttl_days, 20 / 24)
        # 使用实际getter，证明仅正式worker覆写缓存读取策略，其他调用仍是原1天。
        for override, expected in ((None, 1), (fake.statement_cache_ttl_days, 20 / 24)):
            screener = object.__new__(Screener)
            screener.cfg = load_config()
            screener.ttls, screener.cache, screener.proxy = {"history": 1, "fund": 1}, None, None
            if override is not None:
                screener.statement_cache_ttl_days = override
            with patch("touzi.screener.fetch_valuation_history", return_value=pd.DataFrame()), \
                 patch("touzi.screener.fetch_dividend_detail", return_value=pd.DataFrame()), \
                 patch("touzi.screener.fetch_financial_indicators", return_value=pd.DataFrame()), \
                 patch("touzi.screener.fetch_financial_statements", return_value={}) as statements:
                screener._fetch_one("000001")
                self.assertEqual(statements.call_args.kwargs["ttl_days"], expected)

    def test_close_refreshes_near_expiry_statements_and_keeps_actual_source_time(self):
        import io
        from datetime import timedelta
        from touzi.util import Cache
        from touzi.data.financial import fetch_financial_statements, analyze_financials, AMOUNTS
        from scripts.close_batch import validate_entry_financial_age
        now = datetime.fromisoformat(BUILT)
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return now.astimezone(tz) if tz else now.replace(tzinfo=None)
        old = now - timedelta(hours=23, minutes=50)
        with tempfile.TemporaryDirectory() as folder, patch("touzi.util.datetime", Clock), \
             patch("touzi.data.financial.datetime", Clock):
            cache = Cache(folder)
            for source in AMOUNTS:
                key = "statements_v1_000001_" + source
                frame = pd.DataFrame([{"report_date": "2025-12-31", "fetched_at": old.isoformat(),
                                       "source_updated_at": None, "total_equity": 100, "total_liabilities": 20}])
                cache.put(key, frame)
                _, meta = cache._key_path(key)
                value = json.loads(meta.read_text(encoding="utf8"))
                value["saved_at"] = old.isoformat()
                meta.write_text(json.dumps(value), encoding="utf8")
            with patch("touzi.data.financial.urllib.request.urlopen") as network:
                original = fetch_financial_statements("000001", cache)
                network.assert_not_called()
            self.assertEqual(original["fzb"].iloc[0]["fetched_at"], old.isoformat())
            def response(url, **kwargs):
                source = next(k for k in AMOUNTS if "source=" + k in url)
                items = [{"item_field": aliases[0], "item_value": 100} for aliases in AMOUNTS[source].values()]
                return io.BytesIO(json.dumps({"result": {"data": {"report_list": {"20251231": {
                    "rCurrency": "CNY", "rType": "合并期末", "data": items}}}}}).encode())
            with patch("touzi.data.financial.urllib.request.urlopen", side_effect=response) as network:
                refreshed = fetch_financial_statements("000001", cache, ttl_days=20 / 24)
                self.assertEqual(network.call_count, 3)
            fresh = analyze_financials(refreshed, "制造业", as_of=now)
            fresh_time = datetime.fromisoformat(fresh["metrics"]["debt_equity"]["fetched_at"])
            self.assertGreaterEqual(fresh_time, now)
            self.assertEqual(fresh["metrics"]["debt_equity"]["status"], "ok")
            validate_entry_financial_age({"financial_analysis": fresh}, now + timedelta(minutes=30))
            old_entry = {"financial_analysis": {"metrics": {"debt_equity": {
                "status": "ok", "fetched_at": old.isoformat()}}}}
            with self.assertRaises(ValueError):
                validate_entry_financial_age(old_entry, now + timedelta(minutes=30))

    def test_prepare_refuses_intraday_before_touching_sources(self):
        with patch('scripts.close_batch.prior_manifest') as source:
            self.assertFalse(prepare('unused', now=datetime(2026, 10, 26, 14, 59, tzinfo=TZ))["run"])
            source.assert_not_called()

    def test_same_day_valid_snapshot_is_idempotent(self):
        from tests.test_close_schedule import manifest
        previous = manifest()
        with patch('scripts.close_batch.bound_http') as network:
            result = prepare('unused', now=datetime.fromisoformat(BUILT), previous=previous)
            self.assertFalse(result['run'])
            network.assert_not_called()

    def test_prepare_freezes_all_701_eligible_codes_not_top300(self):
        universe = pd.DataFrame([dict(code=f'{i:06d}', name=f'企业{i}', industry='制造业',
                                 price=10., pe_ttm=10., pb=1.) for i in range(1, 703)])
        quotes = universe.iloc[:701].copy()
        quotes['quote_ts'] = pd.Timestamp('2026-10-26 16:15:00')
        fake = SimpleNamespace(load_universe=lambda: universe, prefilter=lambda _: (universe.iloc[:701], universe.iloc[701:]),
                  proxy=None, _div_summary_map=lambda: {}, _bond_yield=lambda: 2.)
        with tempfile.TemporaryDirectory() as folder, patch('scripts.close_batch.bound_http'), \
             patch('touzi.screener.Screener', return_value=fake), \
             patch('touzi.data.stock.fetch_realtime_quote', return_value=quotes), \
             patch('scripts.close_batch.current_macro_context', side_effect=lambda day, now, **_: macro_fixture(day.isoformat())), \
             patch('touzi.util.Cache'):
            result = prepare(folder, previous={}, now=datetime(2026, 10, 26, 17, 23, tzinfo=TZ))
            context = json.loads((Path(folder) / 'context.json').read_text(encoding='utf-8'))
            self.assertTrue(result['run'])
            self.assertEqual(result['eligible'], 701)
            self.assertEqual(len(result['matrix']['include']), 8)
            self.assertEqual(context['market_total'], 702)
            self.assertEqual(len(context['quote_times']), 701)

    def test_stock_timeout_is_failed_code_and_other_work_continues(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            atomic_json(root / 'context.json', {'score_date': '2026-10-23'})
            atomic_json(root / 'batches.json', [{'batch': 0, 'codes': ['000001', '000002']}])
            def run(command, **kwargs):
                code = command[command.index('--code') + 1]
                if code == '000001':
                    raise subprocess.TimeoutExpired(command, 1)
                atomic_json(command[command.index('--output') + 1], {'code': code})
            with patch('scripts.close_batch.subprocess.run', side_effect=run):
                score_batch(root, 0, root / 'result', workers=2, stock_timeout=1)
            result = json.loads((root / 'result/batch.json').read_text(encoding='utf-8'))
            self.assertEqual(set(result['failures']), {'000001'})
            self.assertEqual(set(result['entries']), {'000002'})

    def test_real_clock_advances_after_slow_quote_request_but_fixed_clock_does_not(self):
        start = datetime(2026, 10, 26, 16, 8, 30, tzinfo=TZ)
        returned = datetime(2026, 10, 26, 16, 10, tzinfo=TZ)
        universe = pd.DataFrame([dict(code='000001', name='慢请求样本', industry='制造业',
                                     price=10., pe_ttm=10., pb=1.)])
        quotes = universe.copy()
        quotes['quote_ts'] = pd.Timestamp('2026-10-26 16:09:30')
        fake = SimpleNamespace(load_universe=lambda: universe, prefilter=lambda _: (universe, universe.iloc[:0]),
                               proxy=None, _div_summary_map=lambda: {}, _bond_yield=lambda: 2.)
        with tempfile.TemporaryDirectory() as folder, patch('scripts.close_batch.bound_http'), \
             patch('scripts.close_batch.prior_manifest', return_value={}), \
             patch('scripts.close_batch.datetime') as clock, \
             patch('touzi.screener.Screener', return_value=fake), \
             patch('touzi.data.stock.fetch_realtime_quote', return_value=quotes), \
             patch('scripts.close_batch.current_macro_context', side_effect=lambda day, now, **_: macro_fixture(day.isoformat())), \
             patch('touzi.util.Cache'):
            clock.now.side_effect = [start, returned, returned, returned, returned]
            self.assertTrue(prepare(folder)['run'])
            context = json.loads((Path(folder) / 'context.json').read_text(encoding='utf-8'))
            self.assertEqual(context['quote_times']['000001'], '2026-10-26T16:09:30+08:00')
            self.assertEqual(context['prepared_at'], returned.isoformat())
            # 显式固定时刻下，相同报价确实在未来，仍须拒绝而非放宽验证。
            with self.assertRaisesRegex(ValueError, '真实收盘日期/时间覆盖不足'):
                prepare(folder, previous={}, now=start)

    def test_assemble_counts_partial_failure_and_preserves_previous_on_missing_batch(self):
        cfg = load_config()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            codes = [f'{i:06d}' for i in range(1, 11)]
            context = dict(score_date='2026-10-23', quote_at=QUOTE, codes=codes,
                           market_total=12, eligible_total=10, excluded=2, macro_context=macro_fixture('2026-10-23'), macro_bound_at=BUILT)
            atomic_json(root / 'input/context.json', context)
            atomic_json(root / 'input/batches.json', [{'batch': 0, 'codes': codes[:5]}, {'batch': 1, 'codes': codes[5:]}])
            entries = {c: public_entry(fixtures.CloseSnapshotTests().sample(c), cfg, 50, QUOTE) for c in codes[:-1]}
            for i in range(2):
                part_codes = codes[i * 5:(i + 1) * 5]
                atomic_json(root / f'results/{i}/batch.json', dict(batch=i, score_date='2026-10-23',
                  entries={c: entries[c] for c in part_codes if c in entries}, failures={c: '数据缺失' for c in part_codes if c not in entries},
                  diagnostics={part_codes[0]: [{'stage': 'fin', 'state': 'start', 'offset_ms': 10}]}))
            manifest = assemble(root / 'input', root / 'results', root / 'output', now=datetime.fromisoformat(BUILT))
            self.assertEqual(manifest['universe']['failed'], 1)
            self.assertEqual(manifest['universe']['scored'], 9)
            validate_folder(root / 'output')
            # 批次诊断只能留在作业artifact，不能进入公开manifest或分片。
            self.assertNotIn('diagnostics', manifest)
            for asset in (root / 'output').rglob('*.json'):
                self.assertNotIn('"diagnostics"', asset.read_text(encoding='utf-8'))
                self.assertNotIn('"offset_ms"', asset.read_text(encoding='utf-8'))
            previous = (root / 'output/close-scores.json').read_bytes()
            atomic_json(root / 'input/batches.json', [{'batch': 3, 'codes': codes}])
            with self.assertRaises(ValueError):
                assemble(root / 'input', root / 'results', root / 'output', now=datetime.fromisoformat(BUILT))
            self.assertEqual((root / 'output/close-scores.json').read_bytes(), previous)


if __name__ == '__main__':
    unittest.main()
