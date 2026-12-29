"""Read-only reports for the authenticated local Fleet server."""
import json
import os
from pathlib import Path
import re
from urllib.parse import urljoin

import requests

REPORTS = json.loads((Path(__file__).resolve().parents[1] / "config/manager-reports.json").read_text())
PRIVATE_COLUMN = re.compile(r"password|passwd|secret|token|api.?key|private.?key|session|cookie|authorization|^_", re.I)


def _select_report(key, data):
    if key == "breaks":
        fields = ("empId", "name", "date", "startTime", "endTime", "duration", "status")
        return [{field: row.get(field) for field in fields} for row in data]
    if key == "overview":
        return [{"Sheet": label, "Tab": tab["name"], "Rows": tab["rows"]}
                for label, group in (("CRM", "crmTabs"), ("Issues", "issueTabs")) for tab in data[group]]
    if key == "clients":
        return [{"Client": c["name"], "Status": "Hidden" if c["isHidden"] else "Active",
                 "Hours": c["hoursRaw"], "Notes": len(c["notes"]), "Reassignments": len(c["redistributions"])}
                for c in data["clients"]]
    headers = [h for h in data["headers"] if h and not PRIVATE_COLUMN.search(h)]
    return [{h: row.get(h, "") for h in headers} for row in data["data"]]


def read_manager_report(key):
    url = os.getenv("BREAK_MANAGER_URL", "").strip()
    result = {"ok": True, "configured": url.startswith("https://"), "reports": REPORTS, "records": None}
    if not url.startswith("https://") or not isinstance(key, str) or not any(key in group for group in REPORTS.values()):
        return result
    path = "/api/" + key if key in ("overview", "clients", "breaks") else "/api/tab/" + key
    try:
        response = requests.get(urljoin(url, path), timeout=14, allow_redirects=False)
        if response.status_code == 200:
            result["records"] = _select_report(key, response.json())
    except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
        pass  # Keep the dashboard available if the report is unavailable.
    return result
