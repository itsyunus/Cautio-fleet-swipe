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


_UNBOLDED_TEAM_RE = re.compile(r"(?<!\*)(@(?:Team|TEAM))\b(?!\*)")


def ensure_bold_team_mention(text: str) -> str:
    """Wrap bare @Team / @TEAM mentions in WhatsApp bold asterisks (*@Team*)."""
    return _UNBOLDED_TEAM_RE.sub(r"*\1*", str(text or ""))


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
    _DEFAULT_ALERT_MESSAGES = {
        "phone_call": "Vehicle no- {vehicle} {mention}  -We noticed some phone activity from the driver’s end. Kindly ask them to avoid during the trip",
        "phone_call_gentle": "Vehicle no- {vehicle} {mention} Gentle reminder: The driver's on a call while driving. Requesting you to address this immediately.",
        "phone_call_activity": "Vehicle no- {vehicle} {mention} We noticed some phone activity from the driver's end. Kindly ask them to avoid calls during the trip.",
        "phone_call_caution": "Vehicle no- {vehicle} {mention} Caution: The driver is using a mobile while driving. Please follow up and take necessary action.",
        "smoking": "Vehicle no- {vehicle} {mention} Smoking detected while driving. Kindly take necessary action.",
        "smoking_inside": "Vehicle no- {vehicle} {mention} The driver was smoking inside the vehicle. Kindly have this addressed.",
        "fatigue": "{mention} Vehicle no- {vehicle} Drowsiness detected - kindly ask the driver to take a short break if needed.",
        "fatigue_hp_drowsy": "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: Drowsiness detected - kindly ask the driver to take a short break if needed.",
        "fatigue_hp_signs": "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: The driver is showing signs of fatigue. Please follow up and take necessary action.",
        "fatigue_hp_sleepy": "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: Looks like the driver might be sleepy. Request you to step in and ensure safe driving continues.",
        "fatigue_hp_fit": "🚨 High Priority Alert: {vehicle} {mention} - Looks like the driver is feeling drowsy. Please check in and ensure they're fit to drive.",
        "fatigue_hp_alertness": "🚨 High Priority Alert: {vehicle} {mention} - Hi, your driver seems to be sleepy. Please reach out and ensure their safety and alertness.",
        "distracted": "Vehicle no- {vehicle} {mention} Distracted driving detected near {location}. Please caution the driver.",
        "distracted_alert": "Vehicle no- {vehicle} {mention} Alert: Driver distraction detected. Kindly address the same.",
        "distracted_not_focused": "Vehicle no- {vehicle} {mention} Alert: Driver not focused on the road.",
        "distracted_appears": "Vehicle no- {vehicle} {mention} The driver appears distracted while driving. Kindly have this addressed.",
        "seatbelt": "Vehicle no- {vehicle} {mention} Seatbelt not detected. Kindly remind the driver to fasten their seatbelt.",
        "seatbelt_safety": "Vehicle no- {vehicle} {mention} Seatbelt alert: The driver is not wearing a seatbelt. Please ensure it's secured for their safety.",
        "seatbelt_fasten": "Vehicle no- {vehicle} {mention} Could you please ask the driver to fasten their seatbelt? It's currently showing as unfastened.",
        "driver_missing": "Vehicle no- {vehicle} {mention} Driver not detected in driver seat at {time}. Kindly check the driver view camera and ensure driver presence.",
        "overspeeding": "Vehicle no- {vehicle} {mention} Alert: Overspeeding detected at {speed} km/hr near {location}. Please alert the driver.",
        "overspeeding_hp_speeding": "🚨 High Priority Alert: {vehicle} {mention} Speeding Alert: Vehicle is overspeeding at {speed}",
        "overspeeding_hp_detected": "🚨 High Priority Alert: {vehicle} {mention} Alert: Overspeeding detected at speed of {speed}",
        "overspeeding_hp_limit": "🚨 High Priority Alert: {vehicle} {mention} Vehicle is overspeeding above permitted limit ({speed})",
        "fog_low_visibility": "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: Low visibility due to Fog. Please call the driver and suggest him to drive slow to ensure safety & alertness.",
        "combo_seatbelt_phone": "Vehicle no- {vehicle} {mention} Safety Reminder: The Driver is not wearing a seatbelt and using the phone while driving. Kindly intervene and ensure both actions are corrected immediately.",
        "combo_distracted_phone": "Vehicle no- {vehicle} {mention} Alert: Driver distraction detected - the driver's on a call while driving. Requesting you to address this immediately.",
        "combo_distracted_seatbelt": "Vehicle no- {vehicle} {mention} Alert: The driver is not focused on the road and is not wearing a seatbelt. Kindly instruct the driver to fasten the seatbelt immediately and stay attentive.",
        "combo_fatigue_phone": "Vehicle no- {vehicle} {mention} Driver fatigue and phone usage detected. Kindly follow up with the driver and take necessary action to ensure safe driving.",
        "camera_misalignment": "Vehicle no- {vehicle} {mention} The driver view camera is misaligned. Kindly adjust the driver-facing view at earliest.",
        "camera_misaligned_driver_angle": "Vehicle no- {vehicle} {mention} Slight issue - the camera facing the driver is off-angle. Please get this corrected at the earliest.",
        "camera_misaligned_driver_check": "Vehicle no- {vehicle} {mention} Looks like the camera angle isn't right. Kindly adjust the driver-facing view as soon as possible.",
        "camera_misaligned_driver_not_set": "Vehicle no- {vehicle} {mention} The driver's camera isn't set correctly. Please check and get the angle adjusted.",
        "camera_misaligned_front": "Vehicle no- {vehicle} {mention} The front road view camera is misaligned. Kindly adjust the road-facing view at earliest.",
        "camera_misaligned_front_alert": "Vehicle no- {vehicle} {mention} Alert: Misaligned front camera. Kindly fix it at the earliest.",
        "camera_misaligned_front_realign": "Vehicle no- {vehicle} {mention} Alert: The front road view camera needs realignment. Please fix it.",
        "camera_misaligned_passenger": "Vehicle no- {vehicle} {mention} The passenger view camera is misaligned. Kindly adjust the passenger-facing view at earliest.",
        "camera_misaligned_passenger_alert": "Vehicle no- {vehicle} {mention} Alert: Misaligned passenger view camera. Kindly fix it at the earliest.",
        "camera_misaligned_rear": "Vehicle no- {vehicle} {mention} Alert: Misaligned rear view camera. Kindly fix it at the earliest.",
        "camera_misaligned_rear_asap": "Vehicle no- {vehicle} {mention} The rear road view camera is misaligned. Please rectify this asap.",
        "camera_misaligned_both_dms_front": "Vehicle no- {vehicle} {mention} Both the front road-view and driver-facing cameras are misaligned. Kindly get them corrected immediately.",
        "camera_misaligned_both_dms_rear": "Vehicle no- {vehicle} {mention} Both the rear-road view and driver-facing cameras are misaligned. Kindly get them corrected immediately.",
        "camera_misaligned_both_dms_passenger": "Vehicle no- {vehicle} {mention} Both the passenger view and driver-facing cameras are misaligned. Kindly get them corrected immediately.",
        "tried_call_misalign_dms": "{mention} Hi team, tried connecting with you. Kindly note that the camera facing the driver is misaligned for {vehicle}, please adjust the same immediately.",
        "tried_call_misalign_front": "{mention} Hi team, tried connecting with you. Please note the front road-view camera is misaligned for {vehicle}, please adjust the same immediately.",
        "tried_call_misalign_adas": "{mention} Hi team, tried connecting with you. Please note the rear-road view camera is misaligned for {vehicle}, please adjust the same immediately.",
        "tried_call_misalign_passenger": "{mention} Hi team, tried connecting with you. Please note the passenger-view camera is misaligned for {vehicle}, please adjust the same immediately.",
        "camera_blurred_driver": "Vehicle no- {vehicle} {mention} Driver view visibility is poor due to a blurred lens. Kindly clean it.",
        "camera_blurred_driver_wipe": "Vehicle no- {vehicle} {mention} Kindly wipe the driver view camera as the visibility is unclear.",
        "camera_blurred_driver_film": "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the driver view camera lens as the visibility is unclear.",
        "camera_blurred_driver_garland": "Vehicle no- {vehicle} {mention} Kindly remove the garland from the driver view camera lens as the visibility is unclear.",
        "camera_blurred_front": "Vehicle no- {vehicle} {mention} Front road view visibility is poor due to a blurred lens. Kindly clean it.",
        "camera_blurred_front_wipe": "Vehicle no- {vehicle} {mention} Kindly wipe the front road camera as the visibility is unclear.",
        "camera_blurred_front_film": "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the front road view camera lens as the visibility is unclear.",
        "camera_blurred_front_garland": "Vehicle no- {vehicle} {mention} Kindly remove the garland from the front road view camera lens as the visibility is unclear.",
        "camera_blurred_passenger": "Vehicle no- {vehicle} {mention} Passenger view visibility is poor due to a blurred lens. Kindly clean it.",
        "camera_blurred_passenger_wipe": "Vehicle no- {vehicle} {mention} Kindly wipe the passenger camera as the visibility is unclear.",
        "camera_blurred_passenger_film": "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the passenger view camera lens as the visibility is unclear.",
        "camera_blurred_passenger_garland": "Vehicle no- {vehicle} {mention} Kindly remove the garland from the passenger view camera lens as the visibility is unclear.",
        "camera_blurred_rear": "Vehicle no- {vehicle} {mention} Rear view visibility is poor due to a blurred lens. Kindly clean it.",
        "camera_blurred_rear_wipe": "Vehicle no- {vehicle} {mention} Kindly wipe the rear camera as the visibility is unclear.",
        "camera_blurred_rear_film": "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the rear view camera lens as the visibility is unclear.",
        "camera_blurred_rear_garland": "Vehicle no- {vehicle} {mention} Kindly remove the garland from the rear view camera lens as the visibility is unclear.",
        "camera_blocked_driver": "Vehicle no- {vehicle} {mention} Alert: Blocked driver camera view. Kindly resolve the same.",
        "camera_blocked_driver_fix": "Vehicle no- {vehicle} {mention} Alert: Driver camera view is blocked. Please fix it.",
        "camera_blocked_driver_phone": "Vehicle no- {vehicle} {mention} Blocked driver camera view and mobile phone usage detected. Kindly follow up and take necessary action.",
        "camera_blocked_front": "Vehicle no- {vehicle} {mention} Alert: Front road view is blocked. Please fix it.",
        "camera_blocked_passenger": "Vehicle no- {vehicle} {mention} Alert: Blocked passenger camera view. Kindly resolve the same.",
        "camera_blocked_rear": "Vehicle no- {vehicle} {mention} Alert: Rear view camera is blocked. Please fix it.",
        "generic": "Vehicle no- {vehicle} {mention} {alert_label} detected at {time} near {location}."
    }
    _DEFAULT_STATUS_MESSAGES = {
        "all_offline": "{mention} Fleet update: All {total} vehicles are currently offline.",
        "all_clear": "*@TEAM* Fleet update: {live} Vehicles are active and the cameras are properly aligned at {time}.",
        "alerts_summary": "*@TEAM* Fleet update: {live} Vehicles are active and the cameras are properly aligned at {time}.",
        "vehicle_active_aligned": "Vehicle no- {vehicle} {mention} Fleet update: Vehicle is active and the camera is functioning correctly.",
        "vehicle_online_position": "Vehicle no- {vehicle} {mention} Update: Vehicle is online and camera is in proper position.",
        "offline_call_not_responding": "{mention} We have *tried calling you multiple times* regarding vehicle *{vehicle}*, as its *device is offline*. *Please acknowledge* and share the vehicle status at the earliest.",
        "customer_query_clarification": "Dear Customer, thank you for reaching out to Cautio Command Centre. We are looking into your footage request. Kindly share the vehicle number/ID, exact incident date and time (with approximate time window), location, and a brief description of the incident to help us retrieve the relevant footage. We will keep you updated on the progress. Thank you for your cooperation.",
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
                "mention": ensure_bold_team_mention((mapping.get("mention") or "*@Team*").strip()),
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
                    "mention": ensure_bold_team_mention(str(v.get("mention") or "*@Team*").strip()),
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
                "default_mention": "*@Team*",
                "alert_messages": dict(cls._DEFAULT_ALERT_MESSAGES),
                "status_messages": dict(cls._DEFAULT_STATUS_MESSAGES),
            })
            base_alerts = {**cls._DEFAULT_ALERT_MESSAGES, **(local.get("alert_messages") or {})}
            base_status = {**cls._DEFAULT_STATUS_MESSAGES, **(local.get("status_messages") or {})}
            added_defaults = (base_alerts != (local.get("alert_messages") or {})) or (base_status != (local.get("status_messages") or {}))
            local["alert_messages"] = base_alerts
            local["status_messages"] = base_status

            if not cls._cloud_templates_synced:
                cls._cloud_templates_synced = True
                remote = cls._cloud_get("templates")
                if isinstance(remote, dict) and remote:
                    merged = {
                        "default_mention": remote.get("default_mention") or local.get("default_mention", "*@Team*"),
                        "alert_messages": {**base_alerts, **(remote.get("alert_messages") or {})},
                        "status_messages": {**base_status, **(remote.get("status_messages") or {})},
                    }
                    local = merged
            norm_mention = ensure_bold_team_mention(local.get("default_mention") or "*@Team*")
            if norm_mention != local.get("default_mention"):
                local["default_mention"] = norm_mention
                cleaned = True
            else:
                cleaned = False
            status_msgs = {**cls._DEFAULT_STATUS_MESSAGES, **(local.get("status_messages") or {})}
            for k in ("all_clear", "alerts_summary"):
                if cls._LEGACY_STATUS_RE.search(str(status_msgs.get(k) or "")):
                    status_msgs[k] = cls._DEFAULT_STATUS_MESSAGES[k]
                    cleaned = True
            local["status_messages"] = status_msgs
            if cleaned or added_defaults or not os.path.exists(cls._messages_path):
                _save_json(cls._messages_path, local)
                if cleaned:
                    cls._cloud_set("templates", local)
            return local

    @classmethod
    def save_messages(cls, payload: dict) -> dict:
        with cls._lock:
            current = cls.get_messages()
            if "default_mention" in payload:
                current["default_mention"] = ensure_bold_team_mention(payload["default_mention"])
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
            "mention": ensure_bold_team_mention(msgs.get("default_mention", "*@Team*")),
            **{k: ("" if v is None else v) for k, v in variables.items()},
        })
        if "vehicle" not in ctx and "vehicle_number" in ctx:
            ctx["vehicle"] = ctx["vehicle_number"]
        if "vehicle_number" not in ctx and "vehicle" in ctx:
            ctx["vehicle_number"] = ctx["vehicle"]
        rendered = ensure_bold_team_mention(template.format_map(ctx).strip())
        rendered = re.sub(r"\b(km/hr?)\s+\1\b", r"\1", rendered, flags=re.IGNORECASE)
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
