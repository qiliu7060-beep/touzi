"""独立资金公式、披露时点和真实生产接缝的确定性回归。"""
from copy import deepcopy
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from touzi.market_calendar import TZ, adjacent_day
from touzi.signals.capital import assess_capital, capital_sort_key
from touzi.data.capital import fetch_capital_inputs, normalize_counts, normalize_holders

DAY = "2026-10-23"
NOW = datetime(2026, 10, 23, 18, tzinfo=TZ)


def inputs():
    dates = [date.fromisoformat(DAY)]
    for _ in range(29):
        dates.append(adjacent_day(dates[-1], -1))
    bars = [{"date": d.isoformat(), "close": float(100 + i), "volume": 100., "amount": 1000.} for i, d in enumerate(reversed(dates))]
    reports = []
    for period, notice, shares in [("2026-09-30", "2026-10-21", 110.), ("2026-06-30", "2026-08-21", 100.), ("2026-03-31", "2026-04-21", 100.)]:
        reports.append({"report_date": period, "disclosed_at": notice, "float_shares": 10000., "complete": True,
                        "holders": [{"name": f"股东{i}", "nature": "保险产品", "holding_shares": shares,
                                     "float_ratio": shares / 100, "eligible": True, "rank": i+1} for i in range(10)]})
    counts = [{"report_date": "2026-09-30", "disclosed_at": "2026-10-21", "count": 900., "scope": "same", "comparable": True},
              {"report_date": "2026-06-30", "disclosed_at": "2026-08-21", "count": 1000., "scope": "same", "comparable": True}]
    return {"as_of": DAY, "prices": bars, "households": counts, "holders": reports,
            "evidence": {k: {"source": "fixture:public", "fetched_at": NOW.isoformat(), "fetch_status": "network"} for k in ("prices", "households", "holders")}}


class CapitalTests(unittest.TestCase):
    def test_exact_weights_full_score(self):
        result = assess_capital(inputs(), DAY, NOW)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["parts"]["volume_direction"]["score"], 100)
        self.assertEqual(result["parts"]["volume_activity"]["score"], 50)
        self.assertAlmostEqual(result["parts"]["households"]["score"], 75)
        self.assertEqual(result["parts"]["holder_change"]["score"], 75)
        self.assertEqual(result["parts"]["holder_continuity"]["score"], 100)
        self.assertAlmostEqual(result["score"], 82.5)
        json.dumps(result, allow_nan=False)

    def test_missing_not_zero_or_reweighted(self):
        raw = inputs()
        raw["holders"][0]["holders"][0]["eligible"] = None
        result = assess_capital(raw, DAY, NOW)
        self.assertEqual(result["status"], "partial")
        self.assertIsNone(result["score"])
        self.assertEqual(result["parts"]["households"]["status"], "ok")
        self.assertTrue(result["missing"])
        self.assertEqual(result["parts"]["holder_change"]["status"], "ok")

    def test_unpublished_or_scope_change_cannot_score(self):
        for mutation in (lambda r: r["households"][0].update(disclosed_at="2026-11-01"),
                         lambda r: r["households"][0].update(scope="different"),
                         lambda r: r["holders"][0].update(float_shares=20000.)):
            raw = inputs(); mutation(raw)
            self.assertIsNone(assess_capital(raw, DAY, NOW)["score"])

    def test_stale_source_and_missing_latest_bar(self):
        raw = inputs(); raw["evidence"]["prices"]["fetched_at"] = "2026-10-01T15:00:00+08:00"
        self.assertIsNone(assess_capital(raw, DAY, NOW)["parts"]["volume_direction"]["score"])
        raw = inputs(); raw["prices"].pop()
        self.assertIsNone(assess_capital(raw, DAY, NOW)["score"])

    def test_weekend_fetch_can_verify_previous_close(self):
        raw = inputs()
        sunday = datetime(2026, 10, 25, 12, tzinfo=TZ)
        for ev in raw["evidence"].values(): ev["fetched_at"] = sunday.isoformat()
        self.assertEqual(assess_capital(raw, DAY, sunday)["status"], "ok")

    def test_ranking_preserves_eligibility_grade_and_unknowns(self):
        rows = [{"code":"a","action":"建仓","total":78,"capital_status":"ok","capital_score":45},
                {"code":"b","action":"建仓","total":76,"capital_status":"ok","capital_score":70},
                {"code":"c","action":"观望","total":99,"capital_status":"ok","capital_score":95},
                {"code":"d","action":"建仓","total":79,"capital_status":"partial","capital_score":None}]
        self.assertEqual([r["code"] for r in sorted(rows,key=capital_sort_key)], ["b","a","d","c"])

    def test_adapter_preserves_dates_exclusions_and_unknown_classification(self):
        rows = [{"END_DATE":"2026-09-30", "HOLD_NOTICE_DATE":"2026-10-21", "HOLDER_NUM":900,
                 "CHANGE_SHARES":0,"CHANGE_REASON":None}]
        self.assertTrue(normalize_counts(rows,DAY)[0]["comparable"])
        self.assertEqual(normalize_counts(rows,"2026-10-01"),[])
        holders = [{"END_DATE":"2026-09-30","NOTICE_DATE":"2026-10-21","HOLDER_NAME":"名义账户",
                    "HOLD_NUM":10,"FREE_HOLDNUM_RATIO":1,"IS_LANDSTOCK":"1","HOLDER_RANK":1}]
        self.assertFalse(normalize_holders(holders,DAY)[0]["holders"][0]["eligible"])
        holders[0].update(IS_LANDSTOCK="0",HOLDER_TYPE="其它")
        self.assertIsNone(normalize_holders(holders,DAY)[0]["holders"][0]["eligible"])

    def test_real_adapter_is_wired_and_failure_partial(self):
        with patch("touzi.data.capital.fetch_capital_prices", return_value=inputs()["prices"]) as price_fetch, \
             patch("touzi.data.capital._request", side_effect=TimeoutError("fixture unavailable")):
            raw = fetch_capital_inputs("600519",None,as_of=NOW)
        self.assertEqual(price_fetch.call_args.args, ("600519", DAY))
        result = assess_capital(raw,DAY)
        self.assertEqual(len(raw["prices"]),30)
        self.assertEqual(raw["evidence"]["holders"]["fetch_status"],"failed")
        self.assertIsNone(result["score"])

    def test_current_date_only_evaluation_uses_actual_after_close_clock(self):
        class FixedDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return NOW
        with patch("touzi.data.capital.datetime", FixedDatetime), \
             patch("touzi.data.capital._request", side_effect=TimeoutError("fixture")), \
             patch("touzi.data.capital.fetch_capital_prices", side_effect=TimeoutError("fixture")):
            current = fetch_capital_inputs("600519", None, as_of=datetime(2026,10,23))
            historical = fetch_capital_inputs("600519", None, as_of=datetime(2026,10,22))
        self.assertEqual(current["as_of"], DAY)
        self.assertEqual(historical["as_of"], "2026-10-21")

    def test_public_close_carries_independent_score_and_index(self):
        from tests.test_close_snapshot import CloseSnapshotTests, QUOTE, BUILT
        from touzi.close_snapshot import public_entry, export_snapshot
        from touzi.config import load_config
        score = CloseSnapshotTests().sample()
        cfg = load_config()
        before = public_entry(score, cfg, 60, QUOTE)
        score.capital_analysis = assess_capital(inputs(), DAY, NOW)
        after = public_entry(score, cfg, 60, QUOTE)
        self.assertEqual(before["total"], after["total"])
        self.assertEqual(before["buy_checks"], after["buy_checks"])
        self.assertEqual(after["capital_analysis"]["score"],82.5)
        counts=dict(market_total=1,eligible_total=1,attempted=1,scored=1,failed=0,excluded=0)
        manifest,files=export_snapshot({score.code:after},cfg,DAY,QUOTE,counts,BUILT)
        self.assertEqual(manifest["index"][0]["capital_score"],82.5)
        self.assertEqual(manifest["index"][0]["capital_status"],"ok")


if __name__ == "__main__":
    unittest.main()
