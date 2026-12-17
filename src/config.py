"""
Cautio Fleet Command — Configuration & State Store
Thread-safe manager for env vars, client mappings, universal message templates,
app settings, and dry-run outbox history.
"""

import json
import os
import re
import threading
from datetime import datetime
from difflib import SequenceMatcher
import requests
from dotenv import load_dotenv

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
load_dotenv(os.path.join(BASE_DIR, ".env"))

CONFIG_DIR = os.path.join(BASE_DIR, "config")
DATA_DIR = os.path.join(BASE_DIR, "data")
CACHE_DIR = os.path.abspath(os.getenv("CACHE_DIR", os.path.join(BASE_DIR, "cache")))
USER_DATA_DIR = os.path.abspath(os.getenv("USER_DATA_DIR", os.path.join(BASE_DIR, "browser-data")))

os.makedirs(CONFIG_DIR, exist_ok=True)
os.makedirs(DATA_DIR, exist_ok=True)
os.makedirs(CACHE_DIR, exist_ok=True)


def _load_json(path: str, default: dict) -> dict:
    if not os.path.exists(path):
        return dict(default)
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _save_json(path: str, data: dict):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


class SafeFormatDict(dict):
    """Prevents KeyError on unknown placeholders in user-edited templates."""
    def __missing__(self, key):
        return "{" + key + "}"


class ConfigStore:
    """Thread-safe persistent store for configs, templates, and dry-run logs."""

    CRM_URL = os.getenv("CRM_URL", "https://cautio-crm-workforce.vercel.app").rstrip("/")
    MONITORING_URL = os.getenv("MONITORING_URL", "https://ind-1.cautio.ai").rstrip("/")
    API_URL = "https://ind-1.api.cautio.ai"
    WHATSAPP_URL = "https://web.whatsapp.com"

    CRM_EMP_ID = os.getenv("CRM_EMP_ID", "")
    CRM_PASSWORD = os.getenv("CRM_PASSWORD", "")
    MONITORING_USERNAME = os.getenv("MONITORING_USERNAME", "")
    MONITORING_PASSWORD = os.getenv("MONITORING_PASSWORD", "")

    APP_PORT = int(os.getenv("APP_PORT", "8765"))
    HEADLESS = os.getenv("HEADLESS", "true").lower() == "true"
    CLOUD_STORE_URL = os.getenv("CLOUD_STORE_URL", "https://cautio-fleet-swipe.vercel.app/api/cloud-store").rstrip("/")

    _lock = threading.RLock()
    _cloud_clients_synced = False
    _cloud_templates_synced = False
    _clients_path = os.path.join(CONFIG_DIR, "clients.json")
    _messages_path = os.path.join(CONFIG_DIR, "messages.json")
    _settings_path = os.path.join(CONFIG_DIR, "settings.json")
    _outbox_path = os.path.join(DATA_DIR, "outbox_log.json")
    _LEGACY_STATUS_RE = re.compile(r"(?:Vehicles are active \(\{running\} running|Fleet update:\s*Vehicle is active)", re.IGNORECASE)
    _DEFAULT_STATUS_MESSAGES = {
        "all_offline": "{mention} Fleet update: All {total} vehicles are currently offline.",
        "all_clear": "*@TEAM* Fleet update: {live} Vehicles are active and the cameras are properly aligned at {time}.",
        "alerts_summary": "*@TEAM* Fleet update: {live} Vehicles are active and the cameras are properly aligned at {time}.",
    }

    @classmethod
    def _cloud_get(cls, key: str):
        if not cls.CLOUD_STORE_URL:
            return None
        try:
            r = requests.get(cls.CLOUD_STORE_URL, params={"key": key}, timeout=8)
            if r.ok:
                j = r.json()
                if j.get("ok"):
                    return j.get("data")
        except Exception:
            pass
        return None

    @classmethod
    def _cloud_set(cls, key: str, data):
        if not cls.CLOUD_STORE_URL:
            return
        try:
            requests.post(cls.CLOUD_STORE_URL, params={"key": key}, json={"data": data}, timeout=8)
        except Exception:
            pass

    @classmethod
    def get_clients(cls) -> dict:
        with cls._lock:
            data = _load_json(cls._clients_path, {"clients": {}})
            clients = data.get("clients", {})
            if not cls._cloud_clients_synced:
                cls._cloud_clients_synced = True
                remote = cls._cloud_get("clients")
                if isinstance(remote, dict) and remote:
                    merged = dict(remote)
                    for k, v in clients.items():
                        if k not in merged or (v.get("org_id") and not merged[k].get("org_id")):
                            merged[k] = v
                    if merged != clients:
                        data["clients"] = merged
                        _save_json(cls._clients_path, data)
                        clients = merged
            return clients

    @classmethod
    def upsert_client(cls, crm_name: str, mapping: dict) -> dict:
        with cls._lock:
            clients = dict(cls.get_clients())
            data = _load_json(cls._clients_path, {"clients": {}})
            data["clients"] = clients
            clean_org_id = (mapping.get("org_id") or "").split(":")[0].strip()
            raw_group = (mapping.get("whatsapp_group") or "").strip()
            raw_link = (mapping.get("whatsapp_link") or "").strip()
            if not raw_link and ("chat.whatsapp.com/" in raw_group or "web.whatsapp.com/accept" in raw_group):
                raw_link = raw_group
                raw_group = ""
            clients[crm_name] = {
                "monitoring_org_name": (mapping.get("monitoring_org_name") or crm_name).strip(),
                "org_id": clean_org_id,
                "whatsapp_group": raw_group,
                "whatsapp_link": raw_link,
                "mention": (mapping.get("mention") or "@Team").strip(),
            }
            _save_json(cls._clients_path, data)
            cls._cloud_set("clients", clients)
            return clients[crm_name]

    @classmethod
    def import_clients(cls, incoming: dict) -> tuple[int, int]:
        with cls._lock:
            clients = dict(cls.get_clients())
            count = 0
            for k, v in (incoming or {}).items():
                if not k or not isinstance(v, dict):
                    continue
                org_id = (v.get("org_id") or "").split(":")[0].strip()
                if not org_id:
                    continue
                clients[str(k).strip()] = {
                    "monitoring_org_name": str(v.get("monitoring_org_name") or k).strip(),
                    "org_id": org_id,
                    "whatsapp_group": str(v.get("whatsapp_group") or "").strip(),
                    "whatsapp_link": str(v.get("whatsapp_link") or "").strip(),
                    "mention": str(v.get("mention") or "@Team").strip(),
                }
                count += 1
            data = _load_json(cls._clients_path, {"clients": {}})
            data["clients"] = clients
            _save_json(cls._clients_path, data)
            cls._cloud_set("clients", clients)
            return count, len(clients)

    @classmethod
    def delete_client(cls, crm_name: str):
        with cls._lock:
            clients = dict(cls.get_clients())
            clients.pop(crm_name, None)
            data = _load_json(cls._clients_path, {"clients": {}})
            data["clients"] = clients
            _save_json(cls._clients_path, data)
            cls._cloud_set("clients", clients)

    @classmethod
    def find_client_mapping(cls, crm_name: str) -> dict | None:
        clients = cls.get_clients()
        if crm_name in clients:
            return {"crm_name": crm_name, **clients[crm_name]}
        norm = crm_name.lower().strip()
        for name, m in clients.items():
            if name.lower().strip() == norm:
                return {"crm_name": name, **m}
        return None

    @classmethod
    def fuzzy_suggest_org(cls, crm_name: str, orgs: list[dict]) -> dict | None:
        if not orgs:
            return None
        target = crm_name.lower().strip()
        best_score = 0.0
        best_org = None
        for org in orgs:
            name = (org.get("display_name") or "").lower().strip()
            score = SequenceMatcher(None, target, name).ratio()
            if target in name or name in target:
                score = max(score, 0.85)
            if score > best_score:
                best_score = score
                best_org = org
        if best_org:
            return {**best_org, "score": round(best_score, 2)}
        return None

    @classmethod
    def get_messages(cls) -> dict:
        with cls._lock:
            local = _load_json(cls._messages_path, {
                "default_mention": "@Team",
                "alert_messages": {},
                "status_messages": dict(cls._DEFAULT_STATUS_MESSAGES),
            })
            if not cls._cloud_templates_synced:
                cls._cloud_templates_synced = True
                remote = cls._cloud_get("templates")
                if isinstance(remote, dict) and remote:
                    merged = {
                        "default_mention": remote.get("default_mention") or local.get("default_mention", "@Team"),
                        "alert_messages": {**local.get("alert_messages", {}), **remote.get("alert_messages", {})},
                        "status_messages": {**cls._DEFAULT_STATUS_MESSAGES, **local.get("status_messages", {}), **remote.get("status_messages", {})},
                    }
                    local = merged
            status_msgs = {**cls._DEFAULT_STATUS_MESSAGES, **(local.get("status_messages") or {})}
            cleaned = False
            for k in ("all_clear", "alerts_summary"):
                if cls._LEGACY_STATUS_RE.search(str(status_msgs.get(k) or "")):
                    status_msgs[k] = cls._DEFAULT_STATUS_MESSAGES[k]
                    cleaned = True
            local["status_messages"] = status_msgs
            if cleaned or not os.path.exists(cls._messages_path):
                _save_json(cls._messages_path, local)
                if cleaned:
                    cls._cloud_set("templates", local)
            return local

    @classmethod
    def save_messages(cls, payload: dict) -> dict:
        with cls._lock:
            current = cls.get_messages()
            if "default_mention" in payload:
                current["default_mention"] = payload["default_mention"]
            if "alert_messages" in payload and isinstance(payload["alert_messages"], dict):
                current.setdefault("alert_messages", {}).update(payload["alert_messages"])
            if "status_messages" in payload and isinstance(payload["status_messages"], dict):
                current.setdefault("status_messages", {}).update(payload["status_messages"])
            _save_json(cls._messages_path, current)
            cls._cloud_set("templates", current)
            return current

    @classmethod
    def render_message(cls, category: str, key: str, variables: dict) -> str:
        msgs = cls.get_messages()
        pool = msgs.get(category, {})
        template = pool.get(key) or pool.get("generic", "")
        ctx = SafeFormatDict({
            "mention": msgs.get("default_mention", "@Team"),
            **{k: ("" if v is None else v) for k, v in variables.items()},
        })
        if "vehicle" not in ctx and "vehicle_number" in ctx:
            ctx["vehicle"] = ctx["vehicle_number"]
        if "vehicle_number" not in ctx and "vehicle" in ctx:
            ctx["vehicle_number"] = ctx["vehicle"]
        rendered = template.format_map(ctx).strip()
        if category == "status_messages":
            rendered = re.sub(r"\b1\s+Vehicles\s+are\s+active\b", "1 Vehicle is active", rendered)
        return rendered

    @classmethod
    def get_settings(cls) -> dict:
        with cls._lock:
            defaults = {
                "dry_run": True,
                "data_source": "demo",
                "post_mode": "instant",
                "whatsapp_mode": "auto",
                "wa_confirm_mode": True,
                "past_hours": 2,
                "has_attachments": True,
                "unacknowledged_only": False,
                "acknowledge_on_post": False,
                "default_alert_types": [4, 5, 6],
            }
            loaded = _load_json(cls._settings_path, defaults)
            return {**defaults, **loaded}

    @classmethod
    def update_settings(cls, patch: dict) -> dict:
        with cls._lock:
            s = cls.get_settings()
            for k, v in patch.items():
                s[k] = v
            _save_json(cls._settings_path, s)
            return s

    @classmethod
    def get_outbox(cls) -> list[dict]:
        with cls._lock:
            data = _load_json(cls._outbox_path, {"items": []})
            return data.get("items", [])

    @classmethod
    def append_outbox(cls, entry: dict) -> dict:
        with cls._lock:
            data = _load_json(cls._outbox_path, {"items": []})
            items = data.setdefault("items", [])
            record = {
                "id": f"out_{int(datetime.now().timestamp() * 1000)}_{len(items) + 1}",
                "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                **entry,
            }
            items.insert(0, record)
            data["items"] = items[:200]
            _save_json(cls._outbox_path, data)
            return record

    @classmethod
    def clear_outbox(cls):
        with cls._lock:
            _save_json(cls._outbox_path, {"items": []})
