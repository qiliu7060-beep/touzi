"""资金排序贯通本机候选及报告，不能改写基本面资格。"""

from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "vendor"), str(ROOT)]

import pandas as pd

from touzi.config import load_config
from touzi.report import render_overview, render_track
from touzi.tracker import HOLDING_COLUMNS, Tracker


def candidate(code, total, funds=None, *, quality=75):
    return SimpleNamespace(
        code=code, name=f"候选{code}", industry="电子", grade="A", total=total,
        price=20.0, pe_ttm=15.0, pb=2.0, dividend_yield=3.0,
        capital_analysis={"schema_version": 1, "rule_version": "capital-ranking-v1",
                          "status": "ok" if funds is not None else "partial",
                          "score": funds, "as_of": "2026-12-18"},
        parts={
            "valuation": SimpleNamespace(detail={
                "pe_percentile": .3, "pb_percentile": .3,
                "pe_percentile_source": "个股5年历史", "pb_percentile_source": "个股5年历史",
                "graham_product": 30.0,
            }),
            "quality": SimpleNamespace(score=quality, detail={"financial_analysis": {"metrics": {
                "debt_equity": {"value": .6, "status": "ok"},
                "capex_to_profit": {"value": .2, "status": "ok"},
            }}}),
        },
    )


class CapitalIntegrationTests(unittest.TestCase):
    def build(self, values):
        return Tracker(load_config(), macro_score=50,
                       holdings=pd.DataFrame(columns=HOLDING_COLUMNS)).build(values, top=20)

    def test_tracker_uses_capital_within_eligibility_and_keeps_unknown(self):
        values = [candidate("000001", 78, 45), candidate("000002", 76, 70),
                  candidate("000003", 79), candidate("000004", 78, 99, quality=0)]
        track = self.build(values)
        self.assertEqual(track["代码"].tolist(), ["000002", "000001", "000003", "000004"])
        self.assertEqual(track.iloc[0]["总分"], 76)
        self.assertEqual(track.iloc[0]["资金分"], 70)
        pending = track[track["代码"] == "000003"].iloc[0]
        self.assertTrue(pd.isna(pending["资金分"]))
        self.assertEqual(pending["资金状态"], "partial")
        self.assertEqual(track.iloc[-1]["建议动作"], "接近建仓")
        self.assertEqual([item.total for item in values], [78, 76, 79, 78])

    def test_overview_and_tracking_report_preserve_capital_order(self):
        track = self.build([candidate("000001", 78, 45), candidate("000002", 76, 70),
                            candidate("000003", 79)])
        overview = render_overview(track=track)
        self.assertLess(overview.index("候选000002"), overview.index("候选000001"))
        self.assertIn("资金 待评估", overview)
        report = render_track(track)
        self.assertIn("资金分", report)
        self.assertIn("资金数据日", report)
        self.assertIn("2026-12-18", report)


if __name__ == "__main__":
    unittest.main()
