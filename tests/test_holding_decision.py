"""持仓卖出关键数据未知时，不得误判为持有或加仓。"""

from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "vendor"), str(ROOT)]

import numpy as np
import pandas as pd

from touzi.config import load_config
from touzi.plans import decide, evaluate_sell
from touzi.portfolio import Portfolio
from touzi.report import render_track
from touzi.tracker import HOLDING_COLUMNS, Tracker, aggregate_holdings


def stock(total=80.0):
    return SimpleNamespace(
        code="600519", name="测试持仓", price=20.0, pe_ttm=15.0, pb=2.0,
        dividend_yield=3.0, total=total,
        parts={
            "valuation": SimpleNamespace(detail={
                "pe_percentile": .3, "pb_percentile": .3,
                "pe_percentile_source": "个股5年历史", "pb_percentile_source": "个股5年历史",
                "graham_product": 30.0,
            }),
            "quality": SimpleNamespace(score=75.0, detail={"financial_analysis": {"metrics": {
                "debt_equity": {"value": .6, "status": "ok"},
                "capex_to_profit": {"value": .2, "status": "ok"},
            }}}),
        },
    )


def ledger(*prices):
    return pd.DataFrame([{
        "代码": "600519", "名称": "测试持仓", "买入日期": "2026-10-12",
        "买入价": price, "股数": 100, "备注": "",
    } for price in prices], columns=HOLDING_COLUMNS)


class HoldingDecisionTests(unittest.TestCase):
    def setUp(self):
        self.cfg = load_config()
        self.holding = {"买入价": 20.0, "股数": 100}

    def decision(self, score, **kwargs):
        return decide(score, self.cfg, macro_score=50.0,
                      holding=kwargs.pop("holding", self.holding), **kwargs)

    def test_missing_history_blocks_hold_and_add_and_explains_unknown(self):
        for total in (70.0, 80.0):
            with self.subTest(total=total):
                score = stock(total)
                score.parts["valuation"].detail.pop("pe_percentile")
                decision = self.decision(score)
                self.assertEqual(decision.action, "无法评估")
                self.assertIn("卖出数据待核验", "；".join(decision.reasons))
                self.assertIn("PE 回到自身历史分位", decision.explain_text())
                self.assertNotIn("✔ 无触发", decision.explain_text())

    def test_complete_public_and_personal_data_still_allow_hold_and_add(self):
        for total, expected in ((70.0, "持有"), (80.0, "加仓")):
            with self.subTest(total=total):
                decision = self.decision(stock(total))
                self.assertEqual(decision.action, expected)
                self.assertTrue(any(not c.known and c.level == "预警" for c in decision.sell_checks))

    def test_known_exit_or_reduce_survives_unknown_other_condition(self):
        for total, expected in ((60.0, "清仓"), (65.0, "减仓")):
            with self.subTest(total=total):
                score = stock(total)
                score.parts["valuation"].detail.pop("pe_percentile")
                decision = self.decision(score)
                self.assertEqual(decision.action, expected)
                self.assertIn("卖出数据待核验", "；".join(decision.reasons))

    def test_stop_loss_beats_reduce_even_with_missing_public_data(self):
        score = stock(65.0)
        score.parts["valuation"].detail.pop("pe_percentile")
        self.assertEqual(self.decision(score, price=15.0).action, "清仓")
        self.assertEqual(self.decision(stock(), price=50.0).action, "减仓")

    def test_missing_or_invalid_cost_and_price_are_unknown(self):
        for value in (None, float("nan"), float("inf"), -1, 0, "bad"):
            with self.subTest(cost=repr(value)):
                decision = self.decision(stock(), holding={"买入价": value, "股数": 100})
                self.assertEqual(decision.action, "无法评估")
                self.assertIsNone(decision.pnl)
                personal = [c for c in decision.sell_checks if c.key in ("sell_stop_loss", "sell_take_profit")]
                self.assertTrue(all(not c.known and not c.hit for c in personal))
            with self.subTest(price=repr(value)):
                score = stock()
                score.price = value
                decision = self.decision(score)
                self.assertEqual(decision.action, "无法评估")
                self.assertIsNone(decision.pnl)

    def test_nonholding_buy_does_not_require_personal_cost(self):
        self.assertEqual(self.decision(stock(), holding=None).action, "建仓")

    def test_tracker_preserves_missing_cost_holding_and_diagnostics(self):
        holdings = ledger(float("nan"))
        track = Tracker(self.cfg, macro_score=50, holdings=holdings).build([stock()], top=0)
        self.assertEqual(len(track), 1)
        self.assertEqual(track.iloc[0]["建议动作"], "无法评估")
        self.assertIn("止损", track.iloc[0]["预警"])
        self.assertIsNotNone(track.iloc[0]["_decision"].holding)
        self.assertEqual(track.attrs["held_count"], 1)
        self.assertEqual(track.attrs["holdings_missing"], [])

    def test_mixed_missing_cost_lot_cannot_use_partial_cost(self):
        holdings = ledger(20.0, float("nan"))
        agg = aggregate_holdings(holdings)["600519"]
        self.assertEqual(agg["股数"], 200)
        self.assertTrue(np.isnan(agg["买入价"]))
        self.assertTrue(np.isnan(agg["成本金额"]))
        track = Tracker(self.cfg, macro_score=50, holdings=holdings).build([stock()], top=0)
        self.assertEqual(track.iloc[0]["建议动作"], "无法评估")
        portfolio = Portfolio(self.cfg).build(holdings, track)
        self.assertEqual(len(portfolio), 1)
        row = portfolio.iloc[0]
        self.assertIsNone(row["成本金额"])
        self.assertIsNone(row["含费成本"])
        self.assertIsNone(row["浮动盈亏"])
        self.assertEqual(row["市值"], 4000.0)
        self.assertEqual(row["_level"], "na")
        self.assertNotIn("继续持有", row["提醒"])
        summary = portfolio.attrs["summary"]
        self.assertEqual(summary["总市值"], 4000.0)
        self.assertIsNone(summary["总成本(含费)"])
        self.assertIsNone(summary["总浮动盈亏"])
        self.assertEqual(summary["无法评估"], 1)

    def test_summary_does_not_pair_full_market_value_with_partial_cost(self):
        holdings = ledger(float("nan"), 20.0)
        holdings.loc[1, "代码"] = "000651"
        scores = [stock(), stock()]
        scores[1].code = "000651"
        track = Tracker(self.cfg, macro_score=50, holdings=holdings).build(scores, top=0)
        pf = Portfolio(self.cfg)
        portfolio = pf.build(holdings, track)
        summary = portfolio.attrs["summary"]
        self.assertEqual(summary["持仓只数"], 2)
        self.assertEqual(summary["总市值"], 4000.0)
        self.assertIsNone(summary["总成本(含费)"])
        self.assertIsNone(summary["总浮动盈亏"])
        self.assertIsNone(summary["总浮动盈亏%"])
        self.assertEqual(summary["无法评估"], 1)
        updated = pf.requote(portfolio, {"600519": {"price": 21.0}, "000651": {"price": 21.0}})
        self.assertEqual(updated.attrs["summary"]["总市值"], 4200.0)
        self.assertIsNone(updated.attrs["summary"]["总浮动盈亏"])

    def test_valid_lots_keep_weighted_cost(self):
        holdings = ledger(10.0, 30.0)
        agg = aggregate_holdings(holdings)["600519"]
        self.assertEqual(agg["股数"], 200)
        self.assertEqual(agg["买入价"], 20.0)
        self.assertEqual(agg["成本金额"], 4000.0)
        track = Tracker(self.cfg, macro_score=50, holdings=holdings).build([stock()], top=0)
        self.assertEqual(track.iloc[0]["建议动作"], "加仓")
        row = Portfolio(self.cfg).build(holdings, track).iloc[0]
        self.assertEqual(row["成本金额"], 4000.0)
        self.assertEqual(row["浮动盈亏"], 0.0)

    def test_requote_preserves_unknown_amounts_and_diagnostics(self):
        holdings = ledger(float("nan"))
        track = Tracker(self.cfg, macro_score=50, holdings=holdings).build([stock()], top=0)
        pf = Portfolio(self.cfg)
        before = pf.build(holdings, track)
        after = pf.requote(before, {"600519": {"price": 21.0}})
        row = after.iloc[0]
        self.assertEqual(row["建议动作"], "无法评估")
        self.assertEqual(row["_level"], "na")
        self.assertIn("止损", row["提醒"])
        self.assertNotIn("继续持有", row["提醒"])
        self.assertIsNone(row["成本金额"])
        self.assertIsNone(row["浮动盈亏"])
        self.assertIsNone(after.attrs["summary"]["总浮动盈亏"])

    def test_portfolio_known_trigger_retains_unknown_notice(self):
        score = stock(60)
        score.parts["valuation"].detail.pop("pe_percentile")
        holdings = ledger(20)
        track = Tracker(self.cfg, macro_score=50, holdings=holdings).build([score], top=0)
        row = Portfolio(self.cfg).build(holdings, track).iloc[0]
        self.assertEqual(row["建议动作"], "清仓")
        self.assertEqual(row["_level"], "act")
        self.assertIn("卖出数据待核验", row["提醒"])
        self.assertEqual(row["建议卖出股数"], 100)

    def test_portfolio_unknown_is_not_hold_even_with_warning_or_no_shares(self):
        for action in ("无法评估", ""):
            for has_shares in (True, False):
                with self.subTest(action=action, has_shares=has_shares):
                    alert, level = Portfolio._alert(action, 0, 0, float("nan"), float("nan"),
                                                    "", "关键数据缺失", True, has_shares)
                    self.assertEqual(level, "na")
                    self.assertIn("无法评估", alert)
                    self.assertIn("关键数据缺失", alert)
                    self.assertNotIn("继续持有", alert)

    def test_report_keeps_unknown_holding_and_its_reason(self):
        score = stock(70)
        score.parts["valuation"].detail.pop("pe_percentile")
        track = Tracker(self.cfg, macro_score=50, holdings=ledger(20)).build([score], top=0)
        html = render_track(track, plan=self.cfg["plan"])
        self.assertIn("无法评估，关键数据待核验（1 只）", html)
        self.assertIn("600519", html)
        self.assertIn("卖出数据待核验", html)
        self.assertNotIn("说明当前估值下没有明显便宜的好公司", html)


if __name__ == "__main__":
    unittest.main()
