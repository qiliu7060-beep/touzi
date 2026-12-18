"""宏观模板标记必须隔离当前宏观、历史报告和私人持仓区域。"""
from copy import deepcopy
from fnmatch import fnmatchcase
from html.parser import HTMLParser
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "vendor"), str(ROOT), str(ROOT / "scripts")]

from touzi.report import render_macro, render_overview
from scripts import webui
from scripts.publish_site import overview_body

KEYS = ("pmi", "ppi", "fed", "cpi", "gdp")


def macro_fixture():
    data = {
        "as_of": "2026-10-12", "macro_score": 48.54, "position": .547,
        "regime": "中性（均衡配置）", "unavailable": [], "staleness": {},
        "weights": {key: .2 for key in KEYS},
        "rules": {key: {"score": 50 + i, "state": "源状态<待核验>",
                        "explain": '<script>alert("fixture")</script>'}
                  for i, key in enumerate(KEYS)},
    }
    return SimpleNamespace(as_dict=lambda: deepcopy(data))


class MarkerParser(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.records = []
        self.stack = []
        self.text_nodes = []
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        self.records.append((tag, values, list(self.stack)))
        if tag not in {"br", "hr", "img", "input", "meta", "link"}:
            self.stack.append((tag, values))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        self.text_nodes.append((data, list(self.stack)))

    def marked(self, key):
        return [item for item in self.records if key in item[1]]


class MacroTemplateTests(unittest.TestCase):
    def test_overview_marks_only_three_macro_cards(self):
        text = render_overview(macro_fixture())
        parser = MarkerParser(text)
        cards = parser.marked("data-macro-card")
        self.assertEqual([attrs["data-macro-card"] for _, attrs, _ in cards],
                         ["score", "position", "computed_at"])
        self.assertEqual([attrs["data-macro-value"] for _, attrs, _ in parser.marked("data-macro-value")],
                         ["score", "position", "computed_at"])
        for _, attrs, ancestors in parser.marked("data-macro-value"):
            self.assertTrue(any(parent.get("data-macro-card") == attrs["data-macro-value"]
                                for _, parent in ancestors))
        self.assertIn('data-macro-value="score">48.5<', text)
        self.assertIn('data-macro-value="position">55%<', text)
        self.assertIn('data-macro-value="computed_at">2026-10-12<', text)
        self.assertIn("宏观快照日期", text)
        self.assertIn("我的持仓浮动盈亏", text)
        self.assertEqual(text.count("data-macro-card="), 3)

    def test_detail_current_container_owns_all_rules_and_escapes_source_text(self):
        text = render_macro(macro_fixture())
        parser = MarkerParser(text)
        self.assertEqual(len(parser.marked("data-macro-current")), 1)
        self.assertEqual({attrs["data-macro-rule"] for _, attrs, _ in parser.marked("data-macro-rule")}, set(KEYS))
        for key in ("data-macro-rule", "data-macro-rule-value", "data-macro-rule-weight",
                    "data-macro-rule-state", "data-macro-rule-explain"):
            self.assertEqual(len(parser.marked(key)), 5)
            self.assertTrue(all(any("data-macro-current" in ancestor for _, ancestor in ancestors)
                                for _, _, ancestors in parser.marked(key)))
        self.assertFalse(any(tag == "script" for tag, _, _ in parser.records))
        self.assertIn("&lt;script&gt;", text)
        self.assertIn("这不是逐条核实的实际披露时间", text)
        self.assertIn("历史报告保留原日期", text)
        self.assertEqual(parser.stack, [])

    def test_missing_macro_position_does_not_render_a_zero_allocation(self):
        text = render_overview()
        self.assertIn('data-macro-value="position">—<', text)
        self.assertNotIn('data-macro-value="position">0%<', text)

    def test_static_and_macro_page_keep_history_sections_separate(self):
        macro = macro_fixture()
        overview = overview_body({"macro": macro})
        self.assertIn('data-macro-card="score"', overview)
        self.assertIn("同一独立数据源", overview)
        sections = [
            {"key": "macro", "title": "宏观", "html": render_macro(macro)},
            {"key": "macro_bt", "title": "历史回测", "html": '<p id="old-backtest">历史原结果</p>'},
            {"key": "policy", "title": "政策", "html": '<p id="old-policy">政策原日期</p>'},
        ]
        with patch.object(webui, "sections_of", return_value=sections):
            current = webui.view_macro({})
            report = webui.view_report({})
        self.assertIn("不随当前宏观刷新", current)
        self.assertIn('id="sec-macro"', current)
        self.assertNotIn('id="sec-macro" data-macro-history', current)
        self.assertIn('id="sec-macro" data-macro-history', report)
        # 验证原快照归属和日期，而不是把可调整的说明文案当成数据合同。
        report_parser = MarkerParser(report)
        history = [attrs for _, attrs, _ in report_parser.records if attrs.get("id") == "sec-macro"]
        self.assertEqual(len(history), 1)
        self.assertIn("data-macro-history", history[0])
        historical_text = "".join(text for text, ancestors in report_parser.text_nodes
                                  if any(parent.get("id") == "sec-macro" for _, parent in ancestors))
        self.assertIn("2026-10-12", historical_text)
        self.assertIn("48.5", historical_text)
        report_values = report_parser.marked("data-macro-rule-value")
        self.assertEqual(len(report_values), 5)
        self.assertTrue(all(any(parent.get("id") == "sec-macro" and "data-macro-history" in parent
                                     for _, parent in ancestors)
                            for _, _, ancestors in report_values))
        parser = MarkerParser(current)
        for _, attrs, ancestors in parser.records:
            if attrs.get("id") in {"old-backtest", "old-policy"}:
                self.assertFalse(any("data-macro-current" in parent for _, parent in ancestors))
        self.assertIn("政策原日期", report)
        self.assertIn("历史原结果", report)


class MacroProductionGateTests(unittest.TestCase):
    def test_ordinary_source_ci_covers_production_macro_gate_and_triggers(self):
        production = (ROOT / ".github/workflows/investment-context.yml").read_text(encoding="utf8")
        ordinary = (ROOT / ".github/workflows/update-site.yml").read_text(encoding="utf8")
        # 使用实际生产命令为权威；未来新增预检模块时，普通CI也必须同步覆盖。
        commands = re.findall(r"run: python -m unittest ([^\n]+)", production)
        self.assertEqual(len(commands), 1)
        modules = set(commands[0].split())
        ordinary_commands = [set(command.split()) for command in
                             re.findall(r"run: python -m unittest ([^\n]+)", ordinary)]
        self.assertIn(modules, ordinary_commands)
        ordinary_paths = re.findall(r"^\s+- '([^']+)'$", ordinary, re.MULTILINE)
        production_paths = re.findall(r"^\s+- '([^']+)'$", production, re.MULTILINE)
        required = set(production_paths) | {module.replace(".", "/") + ".py" for module in modules}
        for path in required:
            with self.subTest(path=path):
                self.assertTrue(any(fnmatchcase(path, pattern) for pattern in ordinary_paths),
                                "普通源码CI未覆盖宏观生产依赖：" + path)


if __name__ == "__main__":
    unittest.main()
