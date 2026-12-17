"""受控生产日期请求：不连接网络，也不触发真实生产。"""
from datetime import datetime
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts.production_request import load_request, main
from touzi.market_calendar import TZ

NOW = datetime(2026, 12, 17, 20, 30, tzinfo=TZ)


def request():
    return {"schema_version": 1, "score_date": "2026-12-17", "requested_at": "2026-12-17T20:29:00+08:00"}


class ProductionRequestTests(unittest.TestCase):
    def load(self, value, now=NOW):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/"request.json"
            p.write_text(value if isinstance(value,str) else json.dumps(value),encoding="utf-8")
            return load_request(p,now)

    def test_valid_target_kept_across_midnight(self):
        self.assertEqual(self.load(request())["score_date"],"2026-12-17")
        self.assertEqual(self.load(request(),datetime(2026,12,18,0,30,tzinfo=TZ))["score_date"],"2026-12-17")

    def test_exact_schema_types_and_no_private_fields(self):
        for change in [{"schema_version":True},{"schema_version":2},{"score_date":17},{"requested_at":None},{"owner":"private"}]:
            with self.subTest(change=change),self.assertRaises(ValueError):self.load(dict(request(),**change))
        value=request();del value["requested_at"]
        with self.assertRaises(ValueError):self.load(value)
        for value in [[],None,True]:
            with self.assertRaises(ValueError):self.load(value)

    def test_duplicate_keys_invalid_json_and_size(self):
        for value in ['{"schema_version":1,"score_date":"2026-12-17","requested_at":"2026-12-17T20:29:00+08:00","score_date":"2026-12-16"}', '{', ' '*2049, '\ufeff{}']:
            with self.subTest(value=value[:30]),self.assertRaises(ValueError):self.load(value)

    def test_invalid_future_unknown_and_closed_target(self):
        for day in ['2026-02-30','20261217','2026-1-1','2026-12-18','2026-12-19','2026-12-13','1900-01-01','2030-01-01','2026-10-01','2026-12-17\nwrong=1']:
            with self.subTest(day=day),self.assertRaises(ValueError):self.load(dict(request(),score_date=day))

    def test_stamp_requires_timezone_and_not_future(self):
        for stamp in ['2026-12-17T20:29:00','2026-12-17','2026-12-17T20:31:01+08:00','nan','2026-12-17T20:29:00+08:00\nwrong=1']:
            with self.subTest(stamp=stamp),self.assertRaises(ValueError):self.load(dict(request(),requested_at=stamp))
        self.assertEqual(self.load(dict(request(),requested_at='2026-12-17T12:30:59Z'))['score_date'],'2026-12-17')

    def test_cli_writes_only_validated_date(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'request.json';output=Path(folder)/'output'
            p.write_text(json.dumps(request()),encoding='utf8')
            with patch('sys.argv',['production_request.py','--request',str(p),'--github-output',str(output)]),patch('scripts.production_request.datetime') as clock,patch('sys.stdout',new_callable=io.StringIO) as stream:
                clock.now.return_value=NOW;clock.fromisoformat.side_effect=datetime.fromisoformat
                main()
            self.assertEqual(output.read_text(),'score_date=2026-12-17\n')
            self.assertEqual(json.loads(stream.getvalue()),request())
            p.write_text('{}')
            output.unlink()
            with patch('sys.argv',['production_request.py','--request',str(p),'--github-output',str(output)]),self.assertRaises(ValueError):main()
            self.assertFalse(output.exists())


class CloseWorkflowRequestTests(unittest.TestCase):
    def test_only_authorized_main_push_reads_request(self):
        source=(Path(__file__).resolve().parents[1]/'.github/workflows/close-scores.yml').read_text(encoding='utf8')
        prepare=source.split('  prepare:\n',1)[1].split('  score:\n',1)[0]
        gate=next(line.strip() for line in prepare.splitlines() if line.startswith('    if:'))
        self.assertIn("github.ref == 'refs/heads/main'",gate)
        self.assertIn("github.event_name == 'schedule'",gate)
        self.assertIn("github.event_name == 'workflow_dispatch'",gate)
        self.assertIn("github.event_name == 'push' && contains(github.event.head_commit.message, '[run-close]')",gate)
        self.assertNotIn("github.event_name != 'push'",gate)
        step=prepare.split('        id: request\n',1)[1].split('      - ',1)[0]
        self.assertIn("if: github.event_name == 'push'",step)
        self.assertIn('scripts/production_request.py --request .github/refresh-request.json --github-output "$GITHUB_OUTPUT"',step)
        self.assertIn('CLOSE_REQUEST_DATE: ${{ steps.request.outputs.score_date }}',prepare)
        self.assertIn('args+=(--score-date "$CLOSE_REQUEST_DATE")',prepare)
        self.assertIn('prepare --use-archive "${args[@]}"',prepare)
        self.assertNotIn('${{ github.event.head_commit.message }}',prepare)

    def test_request_paths_check_and_final_gate_remain_connected(self):
        source=(Path(__file__).resolve().parents[1]/'.github/workflows/close-scores.yml').read_text(encoding='utf8')
        paths=source.split('  push:\n',1)[1].split('permissions:',1)[0]
        for name in ['.github/refresh-request.json','scripts/production_request.py','tests/test_production_request.py']:
            self.assertIn("- '"+name+"'",paths)
        self.assertIn('python -m unittest tests.test_production_request ',source)
        outcome=source.split('  outcome:\n',1)[1]
        self.assertIn('if: always()',outcome)
        self.assertIn("github.ref == 'refs/heads/main'",outcome)
        self.assertIn("github.event_name == 'push' && contains(github.event.head_commit.message, '[run-close]')",outcome)
        self.assertIn('python scripts/close_batch.py outcome',outcome)
        self.assertIn('python scripts/close_batch.py verify --score-date',source)


if __name__ == '__main__': unittest.main()
