"""Complete saved HTTP bytes, never live requests. Known version drift must block."""
import copy
from datetime import datetime, timedelta
from decimal import Decimal
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]
from scripts.validate_deducted_profit_trial import validate_bundle, validate_capture
from financial_fixtures import statement_tables
from test_buy_decision import stock
from touzi.config import load_config
from touzi.data.deducted_profit import (
    annual_deducted_evidence, fetch_deducted_parent_profit, normalize_deducted_reports,
)
from touzi.data.deducted_profit_versions import audited_deducted_as_of
from touzi.data.financial import analyze_financials
from touzi.plans import decide, evaluate_buy, evaluate_sell
from touzi.signals.quality import score_quality
from touzi.util import Cache

BUNDLE = ROOT / "tests/fixtures/deducted_trial_20261106"
MANIFEST = json.loads((BUNDLE / "manifest.json").read_text())
BENCHMARKS = json.loads((BUNDLE / "benchmarks.json").read_text())["rows"]


def capture(code="600519"):
    meta = copy.deepcopy(next(c for c in MANIFEST["attempts"] if c["code"] == code))
    return gzip.decompress((BUNDLE / meta["raw_file"]).read_bytes()), meta


class RealDeductedTrialTests(unittest.TestCase):
    def test_complete_real_captures_detect_all_five_version_differences(self):
        with patch("urllib.request.urlopen", side_effect=AssertionError("offline only")):
            report = validate_bundle(BUNDLE)
        self.assertEqual(len(report["rows"]), 20)
        self.assertEqual(report["matched_inspected_document"], 15)
        self.assertFalse(report["validation_passed"])
        self.assertFalse(report["production_enable_authorized"])
        drift = {(r["code"],r["year"]) for r in report["rows"] if r["validation_status"] == "known_pre_adjustment_version"}
        self.assertEqual(drift, {("600519",2021),("600519",2022),("603195",2021),("603195",2022),("000002",2022)})
        self.assertTrue(all(not r["point_in_time_eligible"] for r in report["rows"]))

    def test_tampered_response_cannot_pass_hash_check(self):
        raw,meta=capture()
        with self.assertRaisesRegex(ValueError,"response_hash_mismatch"):
            validate_capture(raw+b" ",meta,BENCHMARKS)

    def test_duplicate_report_key_not_silently_overwritten(self):
        raw,meta=capture()
        raw=b'{"result":{"data":{"report_list":{"20211231":{},"20211231":{}}}}}'
        meta["sha256"]=hashlib.sha256(raw).hexdigest()
        with self.assertRaisesRegex(ValueError,"duplicate_json_key"):
            validate_capture(raw,meta,BENCHMARKS)

    def test_missing_year_field_change_and_new_version_stay_blocked(self):
        original,meta=capture()
        for change,expected in (("missing","year_missing"),("identity","field_identity_changed"),("value","unrecognized_amount_version")):
            data=json.loads(original)
            reports=data["result"]["data"]["report_list"]
            if change=="missing":
                del reports["20251231"]
            else:
                for item in reports["20251231"]["data"]:
                    if item.get("item_field")=="NPCUT":
                        item["item_title" if change=="identity" else "item_value"] = "changed" if change=="identity" else "1"
            raw=json.dumps(data).encode();meta["sha256"]=hashlib.sha256(raw).hexdigest()
            rows=validate_capture(raw,meta,BENCHMARKS)
            self.assertEqual(next(r for r in rows if r["year"]==2025)["validation_status"],expected)

    def test_bank_unit_and_property_loss_are_not_rescaled(self):
        rows=validate_bundle(BUNDLE)["rows"]
        bank=next(r for r in rows if r["code"]=="600036" and r["year"]==2025)
        loss=next(r for r in rows if r["code"]=="000002" and r["year"]==2025)
        self.assertEqual(Decimal(bank["actual_yuan"]),Decimal("150007")*1000000)
        self.assertEqual(Decimal(loss["actual_yuan"]),Decimal("-85917363120.34"))

    def test_display_replays_all_twenty_values_and_preserves_exact_supplier_evidence(self):
        for meta in MANIFEST["attempts"]:
            raw, meta = capture(meta["code"])
            code = meta["code"]
            reports = json.loads(raw)["result"]["data"]["report_list"]
            frame = normalize_deducted_reports(code, reports, meta["completed_at"], meta["sha256"], meta["url"])
            for item in (b for b in BENCHMARKS if b["code"] == code):
                date = f'{item["year"]}-12-31'
                with self.subTest(code=code, date=date):
                    value, evidence = annual_deducted_evidence(frame, date, "2026-11-06T22:00:00+08:00")
                    self.assertEqual(value, float(item["reference_yuan"]))
                    self.assertEqual(Decimal(evidence["display_version"]["amount_yuan"]), Decimal(item["reference_yuan"]))
                    self.assertEqual(Decimal(evidence["amount_exact"]), Decimal(item.get("known_prior_yuan", item["reference_yuan"])))
                    self.assertEqual(evidence["response_sha256"], meta["sha256"])
                    self.assertEqual(evidence["source_url"], meta["url"])
                    self.assertIsNone(evidence["disclosed_at"])
                    self.assertFalse(evidence["point_in_time_eligible"])
                    if "known_prior_yuan" in item:
                        self.assertEqual(evidence["supplier_version"], "original")
                        self.assertEqual(evidence["display_version"]["version"], "restated")
                        self.assertEqual(len(evidence["verified_versions"]), 2)
                    else:
                        self.assertEqual(evidence["supplier_version"], "matched_document")
                    frame_unknown = frame.copy()
                    frame_unknown.loc[frame_unknown.report_date.eq(date), "amount_exact"] = "1.01"
                    missing, unknown = annual_deducted_evidence(frame_unknown, date, "2026-11-06T22:00:00+08:00")
                    self.assertIsNone(missing)
                    self.assertEqual(unknown["reason"], "unrecognized_amount_version")
                    self.assertEqual(unknown["amount_exact"], "1.01")

    def test_original_and_restated_have_separate_conservative_historical_cutoffs(self):
        cutoffs = {
            ("600519", 2021): ("2022-04-01", "2024-04-04"),
            ("600519", 2022): ("2023-04-01", "2024-04-04"),
            ("603195", 2021): ("2022-04-13", "2024-04-27"),
            ("603195", 2022): ("2023-04-29", "2024-04-27"),
            ("000002", 2022): ("2023-04-01", "2024-03-29"),
        }
        for item in (b for b in BENCHMARKS if "known_prior_yuan" in b):
            code, year = item["code"], item["year"]
            date = f"{year}-12-31"
            original, revised = [datetime.fromisoformat(day + "T00:00:00+08:00") for day in cutoffs[(code, year)]]
            before = timedelta(microseconds=1)
            with self.subTest(code=code, year=year):
                self.assertEqual(audited_deducted_as_of(code, date, original - before), (None, None))
                for signal_at in (original, revised - before):
                    value, evidence = audited_deducted_as_of(code, date, signal_at)
                    self.assertEqual(value, Decimal(item["known_prior_yuan"]))
                    self.assertEqual(evidence["version"], "original")
                value, evidence = audited_deducted_as_of(code, date, revised)
                self.assertEqual(value, Decimal(item["reference_yuan"]))
                self.assertEqual(evidence["available_from"], revised.isoformat())
                self.assertIsNone(evidence["disclosed_at"])
        self.assertEqual(audited_deducted_as_of("600036", "2025-12-31", revised), (None, None))
        with self.assertRaisesRegex(ValueError, "time zone"):
            audited_deducted_as_of("600519", "2021-12-31", datetime(2024, 4, 4))

    def test_expanded_announcements_are_visible_only_from_their_own_cutoffs(self):
        chains = {
            ("601088", "2021-12-31"): (
                ("2022-03-27", "50036000000", 7),
                ("2023-03-26", "49851000000", 7),
                ("2024-03-24", "49875000000", 7),
            ),
            ("601088", "2022-12-31"): (
                ("2023-03-26", "70337000000", 7),
                ("2024-03-24", "70359000000", 7),
            ),
            ("601318", "2022-12-31"): (
                ("2023-03-17", "84163000000", 4),
                ("2024-03-23", "111397000000", 4),
            ),
            ("601766", "2023-12-31"): (
                ("2024-03-30", "9106318000", 7),
                ("2026-03-29", "9106801000", 7),
            ),
            ("601766", "2024-12-31"): (
                ("2025-03-30", "10142815000", 7),
                ("2026-03-29", "10143061000", 7),
            ),
        }
        for (code, report_date), chain in chains.items():
            previous = (None, None)
            for index, (day, amount_yuan, page) in enumerate(chain):
                cutoff = datetime.fromisoformat(f"{day}T00:00:00+08:00")
                with self.subTest(code=code, report_date=report_date, cutoff=day):
                    self.assertEqual(
                        audited_deducted_as_of(code, report_date, cutoff - timedelta(microseconds=1)), previous,
                    )
                    value, evidence = selected = audited_deducted_as_of(code, report_date, cutoff)
                    self.assertEqual(value, Decimal(amount_yuan))
                    self.assertEqual(evidence["version"], "restated" if index else "original")
                    self.assertEqual(evidence["available_from"], cutoff.isoformat())
                    self.assertEqual(evidence["document_date"], (cutoff - timedelta(days=1)).date().isoformat())
                    self.assertEqual(evidence["pdf_page"], page)
                    self.assertRegex(evidence["document_sha256"], r"^[0-9a-f]{64}$")
                    self.assertIsNone(evidence["disclosed_at"])
                    previous = selected
        # A fiscal year present in the expanded sample is still unavailable
        # for historical lookups if it was not added to the evidence table.
        self.assertEqual(audited_deducted_as_of("601318", "2021-12-31", cutoff), (None, None))

    def test_real_response_cache_roundtrip_and_decisions_do_not_change(self):
        cfg=load_config()
        now="2026-11-06T22:00:00+08:00"
        base=statement_tables(fetched=now)
        def decisions(tables):
            analysis=analyze_financials(tables,"制造业",now)
            q=score_quality({"roe":20.,"ocf_to_profit":1.,"profit_growth_std":.1,"industry":"制造业","financial_analysis":analysis},cfg)
            s=stock();s.parts["quality"]=q
            return (q.score,q.detail["sub_scores"],analysis["metrics"],evaluate_buy(s,cfg,50),evaluate_sell(s,cfg,50),decide(s,cfg,50))
        baseline=decisions(base)
        for meta in MANIFEST["attempts"]:
            raw,meta=capture(meta["code"])
            with tempfile.TemporaryDirectory() as d, patch("touzi.data.deducted_profit.urllib.request.urlopen",return_value=io.BytesIO(raw)) as net:
                cache=Cache(d)
                with patch("touzi.data.deducted_profit.datetime", wraps=datetime) as clock:
                    clock.now.return_value = datetime.fromisoformat(meta["completed_at"])
                    frame=fetch_deducted_parent_profit(meta["code"],cache)
                self.assertEqual(net.call_count,1)
                self.assertEqual(frame.iloc[0].response_sha256,meta["sha256"])
                with patch("touzi.data.deducted_profit.urllib.request.urlopen",side_effect=AssertionError("cache must hit")):
                    cached=fetch_deducted_parent_profit(meta["code"],cache)
                self.assertEqual(cached.attrs["deducted_source"]["cache_status"],"hit")
                tables=copy.deepcopy(base);tables["deducted_parent"]=cached
                analysis = analyze_financials(tables, "制造业", now)
                self.assertTrue(any(row["deducted_parent_evidence"].get("display_version")
                                    for row in analysis["years"]))
                self.assertEqual(decisions(tables),baseline)


if __name__ == "__main__":
    unittest.main()
