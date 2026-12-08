"""Audited annual NPCUT amounts and conservative historical availability."""
from datetime import date, datetime, time, timedelta
from decimal import Decimal
import json
from pathlib import Path
from zoneinfo import ZoneInfo

_SHANGHAI = ZoneInfo("Asia/Shanghai")
_ROWS = json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
_VERSIONS = {(row["code"], row["report_date"]): row["versions"] for row in _ROWS}


def _available_from(version):
    # The dated publication establishes availability by the following local day.
    # This cutoff is a bound, not a timestamp of the announcement.
    next_day = date.fromisoformat(version["document_date"]) + timedelta(days=1)
    return datetime.combine(next_day, time.min, tzinfo=_SHANGHAI)


def display_version(code, report_date, supplier_value, as_of):
    """Resolve current display from the reviewed document versions."""
    versions = _VERSIONS.get((code, report_date), ())
    available = [version for version in versions if _available_from(version) <= as_of]
    matching = next((v for v in available if Decimal(v["amount_yuan"]) == supplier_value), None)
    if matching is None:
        reason = "unrecognized_amount_version" if available else "version_unverified"
        return None, {"supplier_version": reason, "reason": reason}
    selected = available[-1]
    return Decimal(selected["amount_yuan"]), {
        "supplier_version": matching["version"],
        "display_version": {**selected, "available_from": _available_from(selected).isoformat()},
        "verified_versions": [dict(v) for v in available],
    }


def audited_deducted_as_of(code, report_date, signal_at):
    """Return only an audited original/restated version available by the signal.

    This standalone lookup is for historical audit. Live supplier observations
    and documents with only a single comparison value are excluded.
    """
    if signal_at.utcoffset() is None:
        raise ValueError("Historical signal time must include a time zone")
    versions = _VERSIONS.get((code, report_date), ())
    for version in reversed(versions):
        if version["version"] in ("original", "restated") and _available_from(version) <= signal_at:
            return Decimal(version["amount_yuan"]), {
                **version, "available_from": _available_from(version).isoformat(),
                "disclosed_at": None,
            }
    return None, None
