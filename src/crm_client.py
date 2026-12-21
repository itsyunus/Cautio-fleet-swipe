"""
Cautio Fleet Command — Cautio CRM REST Client
Connects to https://cautio-crm-workforce.vercel.app using Employee ID + Password.
Respects the CRM's single-session rule by reusing cookies and guarding writes behind dry_run.
"""

import json
import os
import uuid
import requests
from src.config import ConfigStore, DATA_DIR
from src.logger import log

CRM_COOKIE_FILE = os.path.join(DATA_DIR, "crm_cookies.json")


class CrmClient:
    """Thread-safe REST client for Cautio CRM."""

    VALID_STATUSES = [
        "Updated",
        "No New Misalignment",
        "All Vehicles are Offline",
        "No Misalignment",
    ]

    def __init__(self):
        self.base_url = ConfigStore.CRM_URL
        self.session = requests.Session()
        self.session.headers.update({
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
            "Accept": "application/json",
        })
        self.user = None
        self.current_slot = None
        self.save_permits: dict[str, dict] = {}
        self._status_cache = {"checked_at": 0.0, "res": None}
        self._load_cookies()

    def _load_cookies(self):
        if os.path.exists(CRM_COOKIE_FILE):
            try:
                with open(CRM_COOKIE_FILE, "r", encoding="utf-8") as f:
                    cookies = json.load(f)
                self.session.cookies.update(cookies)
            except Exception as exc:
                log.warning(f"Could not restore CRM cookies: {exc}")

    def _save_cookies(self):
        try:
            with open(CRM_COOKIE_FILE, "w", encoding="utf-8") as f:
                json.dump(requests.utils.dict_from_cookiejar(self.session.cookies), f)
        except Exception as exc:
            log.warning(f"Could not persist CRM cookies: {exc}")

    def status(self) -> dict:
        """Checks current session via /api/auth/me without triggering a second login."""
        if not self.session.cookies.get("cautio_token"):
            self.user = None
            return {"connected": False, "user": None, "reason": "no_token"}
        import time as _t
        now = _t.monotonic()
        cached = self._status_cache
        if cached["res"] and (now - cached["checked_at"]) < 20.0:
            return cached["res"]
        try:
            r = self.session.get(f"{self.base_url}/api/auth/me", timeout=4)
            data = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
            if r.ok and data.get("user"):
                self.user = data["user"]
                res = {"connected": True, "user": self.user}
            else:
                res = {"connected": False, "user": None, "reason": data.get("reason") or f"HTTP {r.status_code}"}
            self._status_cache = {"checked_at": now, "res": res}
            return res
        except Exception as exc:
            return {"connected": False, "user": None, "error": str(exc)}

    def login(self, emp_id: str, password: str) -> dict:
        """Logs into CRM with Employee ID + password (note: replaces any other active CRM tab!)."""
        emp_id = (emp_id or ConfigStore.CRM_EMP_ID).strip()
        password = password or ConfigStore.CRM_PASSWORD
        if not emp_id or not password:
            return {"ok": False, "error": "Employee ID and password are required."}

        try:
            r = self.session.post(
                f"{self.base_url}/api/auth/login",
                json={"empId": emp_id, "password": password},
                timeout=15,
            )
            data = r.json() if r.text else {}
            if not r.ok:
                return {"ok": False, "error": data.get("error") or f"Login failed ({r.status_code})"}
            self.user = data.get("user")
            self._status_cache = {"checked_at": 0.0, "res": None}
            self._save_cookies()
            log.info(f"CRM logged in as {self.user}")
            return {"ok": True, "user": self.user}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def logout(self) -> dict:
        try:
            self.session.post(f"{self.base_url}/api/auth/logout", timeout=10)
        except Exception:
            pass
        self.session.cookies.clear()
        if os.path.exists(CRM_COOKIE_FILE):
            os.remove(CRM_COOKIE_FILE)
        self.user = None
        self._status_cache = {"checked_at": 0.0, "res": None}
        return {"ok": True}

    def set_token(self, token: str) -> dict:
        """Attaches an existing `cautio_token` cookie from Chrome without creating a second login."""
        raw = (token or "").strip()
        if raw.lower().startswith("cautio_token="):
            raw = raw.split("=", 1)[1].strip()
        if not raw:
            return {"ok": False, "error": "cautio_token value is required."}
        self.session.cookies.set(
            "cautio_token",
            raw,
            domain="cautio-crm-workforce.vercel.app",
            path="/",
        )
        self._status_cache = {"checked_at": 0.0, "res": None}
        st = self.status()
        if not st.get("connected"):
            return {"ok": False, "error": st.get("reason") or st.get("error") or "Token invalid or expired."}
        self._save_cookies()
        log.info(f"CRM attached shared token for {st.get('user')}")
        return {"ok": True, "user": st.get("user")}

    def normalize_clients_payload(self, data: dict) -> dict:
        """Normalizes /api/clients/current JSON into Fleet Swipe sidebar rows."""
        slot = data.get("hour")
        self.current_slot = slot
        filled = data.get("filled") or {}
        updated_today = data.get("updatedToday") or {}
        raw_clients = data.get("clients") or []

        for item in raw_clients:
            name = item.get("client")
            if name and item.get("savePermit") and slot is not None:
                self.save_permits[f"{slot}|{name}"] = item["savePermit"]

        normalized = []
        for item in raw_clients:
            if item.get("isCustom"):
                continue
            name = item.get("client", "")
            f_data = filled.get(name) or {}
            other = updated_today.get(name) or {}
            normalized.append({
                "client": name,
                "vehicleCount": item.get("vehicleCount", 0),
                "lastSeen": item.get("lastSeen", ""),
                "note": item.get("note", ""),
                "unclaimed": bool(item.get("unclaimed")),
                "status": f_data.get("status", ""),
                "liveVehicles": f_data.get("liveVehicles", ""),
                "misalignVehicles": f_data.get("misalignVehicles", ""),
                "alertCount": f_data.get("alertCount", ""),
                "fatigue": f_data.get("fatigue", "No"),
                "fatigueCount": f_data.get("fatigueCount", ""),
                "notes": f_data.get("notes", ""),
                "updatedAt": f_data.get("updatedAt") or other.get("at") or "",
                "updatedBy": other.get("by", ""),
                "urgency": item.get("urgency", ""),
            })

        return {
            "ok": True,
            "slot": slot,
            "clients": normalized,
            "raw_count": len(normalized),
        }

    def fetch_clients(self) -> dict:
        """Fetches active hour clients + filled state from /api/clients/current."""
        try:
            r = self.session.get(f"{self.base_url}/api/clients/current", timeout=15)
            data = r.json() if r.text else {}
            if data.get("reason") in ("session-replaced", "expired") or r.status_code == 401:
                return {"ok": False, "reason": data.get("reason", "expired"), "error": "CRM session expired or replaced"}
            if not r.ok:
                return {"ok": False, "error": data.get("error") or f"HTTP {r.status_code}"}
            return self.normalize_clients_payload(data)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def update_client(self, client: str, form_data: dict, slot: int | None = None, dry_run: bool = True) -> dict:
        """Submits (or simulates when dry_run=True) a CRM client update."""
        slot_val = slot if slot is not None else self.current_slot
        status_val = (form_data.get("status") or "").strip()
        if status_val not in self.VALID_STATUSES:
            return {"ok": False, "error": f"Invalid CRM status '{status_val}'. Must be one of: {', '.join(self.VALID_STATUSES)}"}

        fatigue_val = "Yes" if str(form_data.get("fatigue", "No")).strip().lower() == "yes" else "No"
        fatigue_count = str(form_data.get("fatigueCount", "")).strip() if fatigue_val == "Yes" else ""

        payload = {
            "client": client,
            "slot": slot_val,
            "liveVehicles": str(form_data.get("liveVehicles", "0")).strip(),
            "status": status_val,
            "misalignVehicles": str(form_data.get("misalignVehicles", "")).strip(),
            "alertCount": str(form_data.get("alertCount", "0")).strip(),
            "fatigue": fatigue_val,
            "fatigueCount": fatigue_count,
            "notes": str(form_data.get("notes", "")).strip(),
        }

        if dry_run:
            record = ConfigStore.append_outbox({
                "kind": "crm_update",
                "dry_run": True,
                "target": client,
                "payload": payload,
                "result": "Simulated (DRY RUN — no live CRM mutation)",
            })
            log.info(f"[DRY RUN] CRM update prepared for {client}: {payload}")
            return {"ok": True, "dry_run": True, "payload": payload, "outbox": record}

        permit = self.save_permits.get(f"{slot_val}|{client}")
        req_body = dict(payload)
        if permit:
            req_body.update({
                "requestId": str(uuid.uuid4()),
                "saveToken": permit.get("token"),
                "recordVersion": permit.get("recordVersion"),
            })

        try:
            r = self.session.post(f"{self.base_url}/api/crm/update", json=req_body, timeout=20)
            data = r.json() if r.text else {}
            if not r.ok or not data.get("success"):
                return {"ok": False, "error": data.get("error") or f"CRM update failed ({r.status_code})", "payload": req_body}
            if data.get("savePermit") and slot_val is not None:
                self.save_permits[f"{slot_val}|{client}"] = data["savePermit"]
            ConfigStore.append_outbox({
                "kind": "crm_update",
                "dry_run": False,
                "target": client,
                "payload": payload,
                "result": f"Saved live at {data.get('updatedAt', 'now')}",
            })
            return {"ok": True, "dry_run": False, "updatedAt": data.get("updatedAt"), "payload": payload}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
