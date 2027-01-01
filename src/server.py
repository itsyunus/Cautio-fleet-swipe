"""
Cautio Fleet Command — Local Web Server & API Router
Serves the Tinder-style Fleet UI, cached images, and REST endpoints for step-by-step testing.
"""

import json
import math
import mimetypes
import os
import posixpath
import threading
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from datetime import datetime
from src.config import ConfigStore, BASE_DIR, CACHE_DIR, ensure_bold_team_mention
from src.bridge_hub import bridge_hub
from src.crm_client import CrmClient
from src.cautio_client import CautioClient, cache_remote_image, extract_video_thumbnail
from src.whatsapp_client import WhatsAppClient
from src.demo_data import build_demo_dataset
from src.logger import log
from src.manager import read_manager_report

WEB_DIR = os.path.join(BASE_DIR, "web")
os.makedirs(WEB_DIR, exist_ok=True)

crm = CrmClient()
cautio = CautioClient()
whatsapp = WhatsAppClient()

# Keep in-memory demo edits during a session so demo CRM saves update the sidebar list immediately
_demo_cache = None
_snapshot_jobs: dict[str, dict] = {}
_snapshot_jobs_lock = threading.Lock()


def _prune_snapshot_jobs():
    cutoff = time.time() - 900.0
    with _snapshot_jobs_lock:
        stale = [jid for jid, j in _snapshot_jobs.items() if j.get("status") != "running" and j.get("updated_at", 0) < cutoff]
        for jid in stale:
            _snapshot_jobs.pop(jid, None)


def _misalign_key_for_channel(channel: str | None) -> str:
    ch = (channel or "").strip().lower()
    if "adas" in ch or "front" in ch or "road" in ch:
        return "camera_misaligned_front"
    if "pass" in ch:
        return "camera_misaligned_passenger"
    if "rear" in ch or "back" in ch:
        return "camera_misaligned_rear"
    return "camera_misalignment"


def _misalign_key_for_alert(alert_type) -> str:
    if alert_type in (0, 1, 2, 3, 11):
        return "camera_misaligned_front"
    return "camera_misalignment"


def _render_alert_captions(al: dict, mention: str) -> dict:
    caption = ConfigStore.render_message("alert_messages", al.get("template_key", "generic"), {
        "mention": mention,
        "vehicle": al.get("vehicle_number", ""),
        "location": al.get("location", ""),
        "speed": al.get("speed", ""),
        "time": al.get("incident_time", ""),
        "alert_label": al.get("alert_label", "Alert"),
    })
    misalign_key = _misalign_key_for_alert(al.get("alert_type"))
    misalign_caption = ConfigStore.render_message("alert_messages", misalign_key, {
        "mention": mention,
        "vehicle": al.get("vehicle_number", ""),
    })
    return {
        **al,
        "default_caption": caption,
        "misalign_caption": misalign_caption,
    }


def _format_snapshot_response(res: dict, mention: str) -> dict:
    enriched = []
    for s in res.get("items", []):
        mkey = _misalign_key_for_channel(s.get("channel"))
        enriched.append({
            **s,
            "misalign_caption": ConfigStore.render_message("alert_messages", mkey, {
                "mention": mention,
                "vehicle": s.get("vehicle_number", ""),
            }),
        })
    return {
        "ok": True,
        "source": res.get("source", "live"),
        "side_panel_image": res.get("side_panel_image", ""),
        "composite": res.get("composite"),
        "counts": (res.get("composite") or {}).get("counts") or res.get("counts"),
        "items": enriched,
    }
_DEMO_ORG_MAP = {
    "BABA travels": "019d6d54-3752-76cd-9671-5fdd23584e1d",
    "EZY FLEET": "demo-org-ezy",
    "Vaishali Travels": "demo-org-vaishali",
    "PSS Transport": "demo-org-pss",
}


def _get_demo():
    global _demo_cache
    if _demo_cache is None:
        _demo_cache = build_demo_dataset()
    return _demo_cache


def _resolve_mapping(client_name: str, is_demo: bool) -> dict | None:
    mapping = ConfigStore.find_client_mapping(client_name)
    if is_demo:
        if mapping and mapping.get("org_id"):
            return mapping
        demo_org_id = _DEMO_ORG_MAP.get(client_name)
        if demo_org_id:
            return {
                **(mapping or {"crm_name": client_name, "monitoring_org_name": client_name, "whatsapp_group": f"{client_name} <> Cautio", "mention": "*@Team*"}),
                "org_id": demo_org_id,
            }
        return mapping
    if mapping and (mapping.get("org_id") or "").startswith("demo-org-"):
        return {**mapping, "org_id": ""}
    return mapping


def _parse_past_hours(raw_val) -> int | float | None:
    try:
        val = float(raw_val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val < 0:
        return None
    return int(val) if val.is_integer() else val


class CautioRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        log.debug("HTTP %s - %s", self.address_string(), format % args)

    def _send_cors_headers(self):
        origin = self.headers.get("Origin") or "*"
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Auth-Token")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _is_auth_ok(self) -> bool:
        if not ConfigStore.is_auth_configured():
            return True
        token = self.headers.get("X-Auth-Token") or ""
        return ConfigStore.verify_auth_token(token)

    def _send_json(self, payload: dict, status: int = 200):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_file(self, root_dir: str, rel_path: str):
        clean = posixpath.normpath("/" + rel_path).lstrip("/")
        full_path = os.path.abspath(os.path.join(root_dir, clean))
        if not full_path.startswith(os.path.abspath(root_dir)) or not os.path.isfile(full_path):
            self._send_json({"error": "Not found"}, 404)
            return
        ctype, _ = mimetypes.guess_type(full_path)
        with open(full_path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(data)

    def _dispatch(self, fn):
        try:
            fn()
        except Exception as exc:
            log.exception(f"Request handler failed: {exc}")
            try:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            except Exception:
                pass

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self._dispatch(self._do_GET)

    def do_POST(self):
        self._dispatch(self._do_POST)

    def do_DELETE(self):
        self._dispatch(self._do_DELETE)

    def _do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

        if path == "/" or path == "/index.html":
            return self._serve_file(WEB_DIR, "index.html")
        if path == "/chrome-bridge/snapshot-layout.js":
            return self._serve_file(os.path.join(BASE_DIR, "chrome-bridge"), "snapshot-layout.js")
        if path.startswith("/static/"):
            return self._serve_file(WEB_DIR, path[len("/static/"):])
        if path.startswith("/cache/"):
            return self._serve_file(CACHE_DIR, path[len("/cache/"):])

        if path == "/api/image":
            img_url = (qs.get("url") or [""])[0]
            if not img_url.startswith(("http://", "https://")):
                return self._send_json({"error": "Invalid image URL"}, 400)
            web_u, local_p = cache_remote_image(img_url, subdir="alerts")
            if local_p and os.path.isfile(local_p):
                rel = os.path.relpath(local_p, CACHE_DIR)
                return self._serve_file(CACHE_DIR, rel)
            self.send_response(302)
            self.send_header("Location", img_url)
            self.end_headers()
            return

        if path == "/api/video-thumb":
            vid_url = (qs.get("url") or [""])[0]
            if not vid_url.startswith(("http://", "https://")):
                return self._send_json({"error": "Invalid video URL"}, 400)
            _, thumb_p = extract_video_thumbnail(vid_url, subdir="alerts")
            if thumb_p and os.path.isfile(thumb_p):
                rel = os.path.relpath(thumb_p, CACHE_DIR)
                return self._serve_file(CACHE_DIR, rel)
            return self._send_json({"ok": False, "error": "Could not extract video thumbnail"}, 404)

        if path == "/api/health":
            hub_crm = bridge_hub.peer_status("crm")
            crm_st = hub_crm if hub_crm.get("connected") else crm.status()
            return self._send_json({
                "ok": True,
                "settings": ConfigStore.get_settings(),
                "connections": {
                    "crm": crm_st,
                    "cautio": cautio.status(),
                    "whatsapp": whatsapp.status(),
                },
            })

        if path == "/api/settings":
            return self._send_json({"ok": True, "settings": ConfigStore.get_settings()})

        if path == "/api/auth":
            token = self.headers.get("X-Auth-Token") or (qs.get("token") or [""])[0]
            return self._send_json(ConfigStore.auth_status(token))

        if path == "/api/templates":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            return self._send_json({"ok": True, "templates": ConfigStore.get_messages()})

        if path == "/api/mappings":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            return self._send_json({"ok": True, "clients": ConfigStore.get_clients()})

        if path == "/api/outbox":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            return self._send_json({"ok": True, "items": ConfigStore.get_outbox()})

        if path == "/api/connect/crm/status":
            crm_st = crm.status()
            if not crm_st.get("connected"):
                hub_crm = bridge_hub.peer_status("crm")
                if hub_crm.get("connected"):
                    crm_st = hub_crm
            return self._send_json({"ok": True, **crm_st})

        if path == "/api/connect/cautio/status":
            return self._send_json({"ok": True, **cautio.status()})

        if path == "/api/connect/whatsapp/status":
            return self._send_json({"ok": True, **whatsapp.status()})

        if path == "/api/whatsapp/analyse":
            res = whatsapp.analyse_ui()
            return self._send_json(res, 200 if res.get("ok") else 400)

        if path == "/api/orgs":
            settings = ConfigStore.get_settings()
            q = (qs.get("query") or [""])[0]
            if settings.get("data_source") == "demo":
                orgs = _get_demo()["orgs"]
                if q:
                    orgs = [o for o in orgs if q.lower() in o["display_name"].lower()]
                return self._send_json({"ok": True, "items": orgs, "source": "demo"})
            return self._send_json(cautio.list_organisations(q))

        if path == "/api/clients":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            return self._handle_get_clients()

        if path == "/api/client/overview":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            client_name = (qs.get("client") or [""])[0]
            if "alert_types" in qs:
                tokens = [x.strip() for v in qs["alert_types"] for x in v.split(",") if x.strip()]
                if not tokens or any(t.lower() == "all" for t in tokens):
                    alert_types = []
                else:
                    alert_types = [int(t) for t in tokens if t.isdigit()]
            else:
                alert_types = None
            past_hours_raw = (qs.get("past_hours") or [""])[0]
            past_hours = _parse_past_hours(past_hours_raw) if past_hours_raw != "" else None
            has_media_raw = (qs.get("has_media") or [""])[0].lower()
            has_media = (has_media_raw == "true") if has_media_raw in ("true", "false") else None
            unack_raw = (qs.get("unacknowledged") or [""])[0].lower()
            unack = (unack_raw == "true") if unack_raw in ("true", "false") else None
            return self._handle_client_overview(client_name, alert_types, past_hours=past_hours, has_media=has_media, unacknowledged=unack)

        if path == "/api/client/alert/refresh":
            client_name = (qs.get("client") or [""])[0]
            alert_id = (qs.get("alert_id") or [""])[0]
            device_number = (qs.get("device_number") or [""])[0]
            start_time = (qs.get("start_time") or [""])[0]
            end_time = (qs.get("end_time") or [""])[0]
            return self._handle_alert_refresh(client_name, alert_id, device_number, start_time, end_time)

        if path == "/api/client/snapshots/status":
            job_id = (qs.get("job_id") or [""])[0]
            return self._handle_snapshot_status(job_id)

        self._send_json({"error": "Endpoint not found"}, 404)

    def _do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            body = self._read_json()
        except Exception as exc:
            return self._send_json({"ok": False, "error": f"Invalid JSON: {exc}"}, 400)

        if path == "/api/settings":
            updated = ConfigStore.update_settings(body)
            return self._send_json({"ok": True, "settings": updated})

        if path == "/api/auth":
            action = str(body.get("action") or "status").strip()
            token = self.headers.get("X-Auth-Token") or str(body.get("token") or "")
            if action == "status":
                return self._send_json(ConfigStore.auth_status(token))
            if action == "setup_start":
                status, payload = ConfigStore.auth_setup_start(regenerate=bool(body.get("regenerate")))
                return self._send_json(payload, status)
            if action == "reset_start":
                status, payload = ConfigStore.auth_reset_start(body.get("code", ""), regenerate=bool(body.get("regenerate")))
                return self._send_json(payload, status)
            if action == "setup_verify":
                status, payload = ConfigStore.auth_setup_verify(body.get("code", ""))
                return self._send_json(payload, status)
            if action == "verify":
                status, payload = ConfigStore.auth_verify(body.get("code", ""))
                return self._send_json(payload, status)
            if action in ("break_manager", "credentials_get", "credentials_save", "credentials_resolve"):
                if not ConfigStore.is_auth_configured() or not ConfigStore.verify_auth_token(token):
                    return self._send_json({"ok": False, "auth_required": True, "error": "Sign in with your authenticator app first."}, 401)
                if action == "break_manager":
                    return self._send_json(read_manager_report(body.get("report", "breaks")))
                if action == "credentials_get":
                    return self._send_json(ConfigStore.get_credentials_masked())
                if action == "credentials_resolve":
                    return self._send_json({"ok": True, **ConfigStore.resolve_credentials()})
                return self._send_json(ConfigStore.save_credentials(body))
            return self._send_json({"ok": False, "error": f"Unknown auth action: {action}"}, 400)

        if path == "/api/templates":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required. Unlock with your authenticator app.", "auth_required": True}, 401)
            saved = ConfigStore.save_messages(body)
            return self._send_json({"ok": True, "templates": saved})

        if path == "/api/mappings":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required. Unlock with your authenticator app.", "auth_required": True}, 401)
            crm_name = (body.get("crm_name") or "").strip()
            if not crm_name:
                return self._send_json({"ok": False, "error": "crm_name is required"}, 400)
            saved = ConfigStore.upsert_client(crm_name, body)
            return self._send_json({"ok": True, "crm_name": crm_name, "mapping": saved})

        if path == "/api/mappings/import":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required. Unlock with your authenticator app.", "auth_required": True}, 401)
            incoming = body.get("clients") if isinstance(body.get("clients"), dict) else (body if isinstance(body, dict) else {})
            imported, total = ConfigStore.import_clients(incoming)
            return self._send_json({"ok": True, "imported": imported, "total": total})

        if path == "/api/connect/crm/login":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            res = crm.login(body.get("empId", ""), body.get("password", ""))
            return self._send_json(res, 200 if res.get("ok") else 400)

        if path == "/api/connect/auto-login":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            stored = ConfigStore.resolve_credentials()
            body_crm = body.get("crm") if isinstance(body.get("crm"), dict) else {}
            body_cautio = body.get("cautio") if isinstance(body.get("cautio"), dict) else {}
            crm_id = str(body_crm.get("empId") or stored["crm"]["empId"] or "").strip()
            crm_pw = str(body_crm.get("password") or stored["crm"]["password"] or "")
            cautio_user = str(body_cautio.get("username") or stored["cautio"]["username"] or "").strip()
            cautio_pw = str(body_cautio.get("password") or stored["cautio"]["password"] or "")

            crm_st = crm.status()
            hub_crm = {} if crm_st.get("connected") else bridge_hub.peer_status("crm")
            if crm_st.get("connected") or hub_crm.get("connected"):
                crm_res = {"ok": True, "status": "already_connected", "connected": True, "user": crm_st.get("user") or hub_crm.get("user")}
            elif crm_id and crm_pw:
                lres = crm.login(crm_id, crm_pw)
                crm_res = {"ok": bool(lres.get("ok")), "status": "logged_in" if lres.get("ok") else "failed", "connected": bool(lres.get("ok")), "user": lres.get("user"), "error": lres.get("error")}
            else:
                crm_res = {"ok": False, "status": "missing_credentials", "connected": False, "error": "CRM credentials not saved."}

            cautio_st = cautio.status()
            if cautio_st.get("connected"):
                cautio_res = {"ok": True, "status": "already_connected", "connected": True, **cautio_st}
            else:
                lres = cautio.open_login(cautio_user, cautio_pw, auto=True)
                cautio_res = {
                    "ok": bool(lres.get("connected")),
                    "status": lres.get("status") or ("logged_in" if lres.get("connected") else (lres.get("state") or "failed")),
                    **lres,
                }
            return self._send_json({"ok": True, "crm": crm_res, "cautio": cautio_res})

        if path == "/api/connect/crm/token":
            res = crm.set_token(body.get("token", ""))
            return self._send_json(res, 200 if res.get("ok") else 400)

        if path == "/api/connect/crm/logout":
            return self._send_json(crm.logout())

        if path == "/api/clients/enrich":
            norm = crm.normalize_clients_payload(body)
            return self._send_json({
                "ok": True,
                "source": "chrome-bridge",
                "slot": norm.get("slot"),
                "clients": self._enrich_clients(norm["clients"], is_demo=False),
            })

        if path == "/api/outbox/record":
            rec = ConfigStore.append_outbox(body)
            return self._send_json({"ok": True, "outbox": rec})

        if path == "/api/bridge/poll":
            task = bridge_hub.poll(
                peer_id=str(body.get("peer_id") or "default"),
                has_crm=bool(body.get("has_crm")),
                has_wa=bool(body.get("has_wa")),
                crm_user=body.get("crm_user"),
                wa_state=str(body.get("wa_state") or ""),
                wait_seconds=10.0,
            )
            return self._send_json({"ok": True, "task": task})

        if path == "/api/bridge/reply":
            accepted = bridge_hub.submit_reply(
                str(body.get("id") or ""),
                body.get("result") or {},
                peer_id=str(body.get("peer_id") or ""),
            )
            return self._send_json({"ok": accepted})

        if path == "/api/connect/cautio/login":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required.", "auth_required": True}, 401)
            res = cautio.open_login(body.get("username", ""), body.get("password", ""))
            return self._send_json({"ok": bool(res.get("connected")), **res})

        if path == "/api/connect/whatsapp/open":
            res = whatsapp.open_for_qr()
            return self._send_json({"ok": True, **res})

        if path == "/api/client/snapshots":
            return self._handle_capture_snapshots(body)

        if path == "/api/client/snapshots/start":
            return self._handle_snapshot_start(body)

        if path == "/api/client/snapshots/stop":
            return self._handle_snapshot_stop(body)

        if path == "/api/whatsapp/send":
            return self._handle_wa_send(body)

        if path == "/api/whatsapp/analyse":
            res = whatsapp.analyse_ui()
            return self._send_json(res, 200 if res.get("ok") else 400)

        if path == "/api/whatsapp/ui-report":
            whatsapp._save_ui_analysis(body)
            if body.get("error"):
                log.warning(f"Chrome WA Bridge error logged: {body.get('error')}")
            return self._send_json({"ok": True})

        if path == "/api/whatsapp/trace":
            log.info(
                f"WA_TRACE action={body.get('action')} client={body.get('client')} "
                f"alert_id={body.get('alert_id')} stage_id={body.get('stage_id')} "
                f"ok={body.get('ok')} dup={body.get('duplicateBlocked')} "
                f"attempted={body.get('sendAttempted')} ms={body.get('ms')} "
                f"ver={body.get('wa_ver')} timings={body.get('timings')} err={body.get('error')}"
            )
            return self._send_json({"ok": True})

        if path == "/api/whatsapp/flush-queue":
            return self._handle_wa_flush(body)

        if path == "/api/crm/save":
            return self._handle_crm_save(body)

        if path == "/api/demo/reset":
            global _demo_cache
            _demo_cache = build_demo_dataset()
            return self._send_json({"ok": True})

        self._send_json({"error": "Endpoint not found"}, 404)

    def _do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

        if path == "/api/outbox":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required. Unlock with your authenticator app.", "auth_required": True}, 401)
            ConfigStore.clear_outbox()
            return self._send_json({"ok": True})

        if path == "/api/mappings":
            if not self._is_auth_ok():
                return self._send_json({"ok": False, "error": "Authentication required. Unlock with your authenticator app.", "auth_required": True}, 401)
            crm_name = (qs.get("crm_name") or [""])[0]
            ConfigStore.delete_client(crm_name)
            return self._send_json({"ok": True})

        self._send_json({"error": "Endpoint not found"}, 404)

    # ---- Handlers ----

    def _enrich_clients(self, clients: list[dict], is_demo: bool) -> list[dict]:
        enriched = []
        for c in clients:
            mapping = _resolve_mapping(c["client"], is_demo)
            enriched.append({
                **c,
                "mapped": bool(mapping and mapping.get("org_id")),
                "mapping": mapping,
            })
        return enriched

    def _handle_get_clients(self):
        settings = ConfigStore.get_settings()
        is_demo = settings.get("data_source") == "demo"
        if is_demo:
            demo = _get_demo()
            clients = demo["clients"]
            slot = demo["slot"]
            source = "demo"
        else:
            res = crm.fetch_clients()
            if not res.get("ok") and bridge_hub.peer_status("crm").get("connected"):
                br = bridge_hub.enqueue_and_wait("crm", {"path": "/api/clients/current", "method": "GET"}, timeout=20.0)
                if br.get("ok") and isinstance(br.get("data"), dict):
                    res = crm.normalize_clients_payload(br["data"])
                else:
                    res = {"ok": False, "error": br.get("error") or f"CRM Bridge HTTP {br.get('status')}"}
            if not res.get("ok"):
                return self._send_json(res, 401 if res.get("reason") else 400)
            clients = res["clients"]
            slot = res.get("slot")
            source = "live"

        return self._send_json({
            "ok": True,
            "source": source,
            "slot": slot,
            "clients": self._enrich_clients(clients, is_demo),
        })

    def _handle_client_overview(
        self,
        client_name: str,
        alert_types: list[int] | None,
        past_hours: int | float | None = None,
        has_media: bool | None = None,
        unacknowledged: bool | None = None,
    ):
        if not client_name:
            return self._send_json({"ok": False, "error": "client parameter required"}, 400)

        settings = ConfigStore.get_settings()
        is_demo = settings.get("data_source") == "demo"
        mapping = _resolve_mapping(client_name, is_demo)

        if not mapping or not mapping.get("org_id"):
            orgs = _get_demo()["orgs"] if is_demo else (cautio.list_organisations().get("items") or [])
            suggestion = ConfigStore.fuzzy_suggest_org(client_name, orgs)
            return self._send_json({
                "ok": True,
                "needs_mapping": True,
                "client": client_name,
                "mapping": mapping,
                "suggested_org": suggestion,
                "orgs": orgs,
            })

        org_id = mapping["org_id"]
        mention = ensure_bold_team_mention(mapping.get("mention") or ConfigStore.get_messages().get("default_mention", "*@Team*"))
        active_alert_types = alert_types if alert_types is not None else settings.get("default_alert_types", [4, 5, 6])

        default_ph = _parse_past_hours(settings.get("past_hours", 2))
        active_past_hours = past_hours if past_hours is not None else (default_ph if default_ph is not None else 2)
        active_has_media = has_media if has_media is not None else bool(settings.get("has_attachments", True))
        active_unack = unacknowledged if unacknowledged is not None else bool(settings.get("unacknowledged_only", False))

        if is_demo:
            demo = _get_demo()
            status = demo["status_by_org"].get(org_id, {
                "total": 4, "running": 2, "idle": 1, "stopped": 0, "offline": 1, "low_network": 0,
                "live": 3, "all_offline": False, "vehicles": [],
            })
            raw_alerts = demo["alerts_by_org"].get(org_id, [])
            if active_alert_types:
                alerts = [a for a in raw_alerts if a["alert_type"] in active_alert_types]
            else:
                alerts = raw_alerts
            if active_has_media:
                alerts = [a for a in alerts if (a.get("image_urls") or a.get("video_urls"))]
            if active_unack:
                alerts = [a for a in alerts if not a.get("acknowledged")]
            source = "demo"
        else:
            status, al_res = cautio.get_org_overview_bundle(
                org_id,
                past_hours=active_past_hours,
                has_media=active_has_media,
                alert_types=active_alert_types or None,
                unacknowledged_only=active_unack,
            )
            if not status.get("ok"):
                return self._send_json(status, 400)
            if status.get("all_offline"):
                alerts = []
            else:
                if not al_res.get("ok"):
                    return self._send_json(al_res, 400)
                alerts = al_res["items"]
            source = "live"

        # Pre-render caption for every alert + status messages using universal templates
        rendered_alerts = [_render_alert_captions(al, mention) for al in alerts]

        now_dt = datetime.now()
        status_vars = {
            "mention": mention,
            "running": status.get("running", 0),
            "idle": status.get("idle", 0),
            "stopped": status.get("stopped", 0),
            "offline": status.get("offline", 0),
            "live": status.get("live", 0),
            "total": status.get("total", 0),
            "alert_count": len(rendered_alerts),
            "time": now_dt.strftime("%I:%M %p").lstrip("0") or now_dt.strftime("%I:%M %p"),
            "date": now_dt.strftime("%d %b %y"),
        }

        return self._send_json({
            "ok": True,
            "source": source,
            "needs_mapping": False,
            "client": client_name,
            "mapping": mapping,
            "live_status": status,
            "alerts": rendered_alerts,
            "applied_filters": {
                "past_hours": active_past_hours,
                "has_media": active_has_media,
                "unacknowledged": active_unack,
                "alert_types": active_alert_types,
            },
            "alert_templates": ConfigStore.get_messages().get("alert_messages", {}),
            "status_templates": ConfigStore.get_messages().get("status_messages", {}),
            "templates_rendered": {
                "all_offline": ConfigStore.render_message("status_messages", "all_offline", status_vars),
                "all_clear": ConfigStore.render_message("status_messages", "all_clear", status_vars),
                "alerts_summary": ConfigStore.render_message("status_messages", "alerts_summary", status_vars),
            },
        })

    def _handle_alert_refresh(self, client_name: str, alert_id: str, device_number: str, start_time: str, end_time: str):
        if not client_name or not alert_id:
            return self._send_json({"ok": False, "error": "client and alert_id are required"}, 400)
        settings = ConfigStore.get_settings()
        is_demo = settings.get("data_source") == "demo"
        mapping = _resolve_mapping(client_name, is_demo)
        if not mapping or not mapping.get("org_id"):
            return self._send_json({"ok": False, "error": "Client org_id not mapped"}, 400)
        mention = ensure_bold_team_mention(mapping.get("mention") or ConfigStore.get_messages().get("default_mention", "*@Team*"))

        if is_demo:
            demo = _get_demo()
            found = next((a for a in demo["alerts_by_org"].get(mapping["org_id"], []) if a.get("id") == alert_id), None)
            if not found:
                return self._send_json({"ok": False, "error": "Alert not found"}, 404)
            return self._send_json({"ok": True, "alert": _render_alert_captions(found, mention)})

        res = cautio.refresh_alert(
            mapping["org_id"],
            alert_id,
            device_number=device_number,
            start_time=start_time,
            end_time=end_time,
        )
        if not res.get("ok"):
            return self._send_json(res, 404 if res.get("status") == 404 else 400)
        return self._send_json({"ok": True, "alert": _render_alert_captions(res["alert"], mention)})

    def _handle_capture_snapshots(self, body: dict):
        client_name = body.get("client", "")
        settings = ConfigStore.get_settings()
        is_demo = settings.get("data_source") == "demo"
        mapping = _resolve_mapping(client_name, is_demo)
        if not mapping or not mapping.get("org_id"):
            return self._send_json({"ok": False, "error": "Client org_id not mapped"}, 400)

        org_id = mapping["org_id"]
        mention = ensure_bold_team_mention(mapping.get("mention") or ConfigStore.get_messages().get("default_mention", "*@Team*"))

        mode = (body.get("mode") or "live").strip().lower()
        if settings.get("data_source") == "demo":
            if mode in ("offline", "offline_list"):
                return self._send_json({"ok": True, "source": "demo", "composite": None, "items": []})
            demo = _get_demo()
            snaps = demo["snapshots_by_org"].get(org_id) or demo["snapshots_by_org"]["demo-org-vaishali"]
            enriched = []
            for s in snaps:
                mkey = _misalign_key_for_channel(s.get("channel"))
                enriched.append({
                    **s,
                    "misalign_caption": ConfigStore.render_message("alert_messages", mkey, {
                        "mention": mention,
                        "vehicle": s["vehicle_number"],
                    }),
                })
            return self._send_json({"ok": True, "source": "demo", "items": enriched})

        vehicles = body.get("vehicles") or []
        channel = (body.get("channel") or "ADAS").strip().upper()
        raw_mv = str(body.get("max_vehicles") or "all").strip().lower()
        max_vehicles = 9999 if raw_mv in ("all", "0", "") else int(raw_mv)
        res = cautio.capture_vehicle_snapshots(org_id, vehicles, channel=channel, max_vehicles=max_vehicles, mode=mode)
        if not res.get("ok"):
            return self._send_json(res, 400)
        return self._send_json(_format_snapshot_response(res, mention))

    def _handle_snapshot_start(self, body: dict):
        _prune_snapshot_jobs()
        client_name = body.get("client", "")
        settings = ConfigStore.get_settings()
        is_demo = settings.get("data_source") == "demo"
        mapping = _resolve_mapping(client_name, is_demo)
        if not mapping or not mapping.get("org_id"):
            return self._send_json({"ok": False, "error": "Client org_id not mapped"}, 400)

        org_id = mapping["org_id"]
        mention = ensure_bold_team_mention(mapping.get("mention") or ConfigStore.get_messages().get("default_mention", "*@Team*"))
        mode = (body.get("mode") or "live").strip().lower()
        vehicles = body.get("vehicles") or []
        channel = (body.get("channel") or "ADAS").strip().upper()
        raw_mv = str(body.get("max_vehicles") or "all").strip().lower()
        max_vehicles = 9999 if raw_mv in ("all", "0", "") else int(raw_mv)

        job_id = f"snap_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
        job = {
            "id": job_id,
            "status": "running",
            "cancelled": False,
            "stop_early": False,
            "updated_at": time.time(),
            "progress": {
                "phase": "queued",
                "captured_count": 0,
                "scanned_count": 0,
                "total_targets": 0,
                "message": "Starting headless Cautio backend scan...",
            },
            "result": None,
        }
        with _snapshot_jobs_lock:
            _snapshot_jobs[job_id] = job

        def _worker():
            try:
                if is_demo:
                    if mode in ("offline", "offline_list"):
                        res = {"ok": True, "source": "demo", "composite": None, "items": []}
                    else:
                        demo = _get_demo()
                        snaps = demo["snapshots_by_org"].get(org_id) or demo["snapshots_by_org"]["demo-org-vaishali"]
                        res = _format_snapshot_response({"ok": True, "source": "demo", "items": snaps}, mention)
                else:
                    raw = cautio.capture_vehicle_snapshots(org_id, vehicles, channel=channel, max_vehicles=max_vehicles, mode=mode, job=job)
                    if raw.get("ok"):
                        res = _format_snapshot_response(raw, mention)
                    else:
                        res = raw
                with _snapshot_jobs_lock:
                    if job.get("cancelled") or res.get("cancelled"):
                        job["status"] = "cancelled"
                        job["result"] = {"ok": False, "cancelled": True, "error": "Snapshot scan cancelled."}
                    elif res.get("ok"):
                        job["status"] = "done"
                        job["result"] = res
                    else:
                        job["status"] = "error"
                        job["result"] = res
                    job["updated_at"] = time.time()
            except Exception as exc:
                log.exception(f"Async snapshot job {job_id} crashed: {exc}")
                with _snapshot_jobs_lock:
                    job["status"] = "error"
                    job["result"] = {"ok": False, "error": str(exc)}
                    job["updated_at"] = time.time()

        threading.Thread(target=_worker, name=f"SnapJob-{job_id}", daemon=True).start()
        return self._send_json({"ok": True, "job_id": job_id, "status": "running"})

    def _handle_snapshot_status(self, job_id: str):
        with _snapshot_jobs_lock:
            job = _snapshot_jobs.get(job_id)
            if not job:
                return self._send_json({"ok": False, "status": "error", "error": "Snapshot job expired or missing."}, 404)
            snap = {
                "status": job.get("status", "running"),
                "progress": dict(job.get("progress") or {}),
                "result": job.get("result"),
            }
        if snap["status"] == "running":
            return self._send_json({"ok": True, "job_id": job_id, "status": "running", "progress": snap["progress"]})
        if snap["status"] == "cancelled":
            return self._send_json({"ok": False, "job_id": job_id, "status": "cancelled", "cancelled": True, "error": "Snapshot scan cancelled."})
        if snap["status"] == "done" and snap["result"]:
            return self._send_json({**snap["result"], "job_id": job_id, "status": "done", "progress": snap["progress"]})
        err_res = snap["result"] or {"ok": False, "error": "Snapshot scan failed"}
        return self._send_json({**err_res, "job_id": job_id, "status": "error", "progress": snap["progress"]})

    def _handle_snapshot_stop(self, body: dict):
        job_id = (body.get("job_id") or "").strip()
        cancel = bool(body.get("cancel"))
        with _snapshot_jobs_lock:
            job = _snapshot_jobs.get(job_id)
            if not job:
                return self._send_json({"ok": False, "error": "Snapshot job not found"})
            if cancel:
                job["cancelled"] = True
            else:
                job["stop_early"] = True
            job["updated_at"] = time.time()
        return self._send_json({"ok": True, "job_id": job_id, "cancelled": cancel, "stop_early": not cancel})

    def _handle_wa_send(self, body: dict):
        settings = ConfigStore.get_settings()
        dry_run = bool(settings.get("dry_run", True))
        if "expected_dry_run" in body and body["expected_dry_run"] != dry_run:
            return self._send_json({"ok": False, "error": "Posting mode changed. Refresh before continuing."}, 409)
        client_name = body.get("client", "")
        mapping = ConfigStore.find_client_mapping(client_name) or {}
        has_target_override = bool(body.get("whatsapp_group") or body.get("whatsapp_link"))
        group_name = body.get("whatsapp_group") or ("" if has_target_override else (mapping.get("whatsapp_group") or ""))
        group_link = body.get("whatsapp_link") or ("" if has_target_override else (mapping.get("whatsapp_link") or ""))
        action = (body.get("action") or "send").strip()

        res = whatsapp.send(
            group_name=group_name,
            group_link=group_link,
            text=body.get("message", ""),
            image_urls=body.get("images", []),
            client_name=client_name,
            kind=body.get("kind", "whatsapp_alert"),
            dry_run=dry_run,
            action=action,
            expected_title=body.get("expected_title", ""),
            alert_id=body.get("alert_id"),
            stage_id=body.get("stage_id", ""),
            media_sig=body.get("media_sig", ""),
            request_id=body.get("request_id", ""),
            retry_of=body.get("retry_of", ""),
            summary_id=body.get("summary_id", ""),
            wa_scope=body.get("wa_scope", ""),
            vehicle_number=body.get("vehicle_number", ""),
            alert_type=body.get("alert_type", ""),
        )
        if res.get("ok") and action != "stage" and settings.get("acknowledge_on_post") and body.get("alert_id") and mapping.get("org_id") and settings.get("data_source") == "live":
            cautio.acknowledge_alert(mapping["org_id"], body["alert_id"], dry_run=dry_run)
        return self._send_json(res, 200 if res.get("ok") else 400)

    def _handle_wa_flush(self, body: dict):
        settings = ConfigStore.get_settings()
        dry_run = bool(settings.get("dry_run", True))
        if "expected_dry_run" in body and body["expected_dry_run"] != dry_run:
            return self._send_json({"ok": False, "error": "Posting mode changed. Refresh before continuing."}, 409)
        items = body.get("items") or []
        results = []
        for item in items:
            client_name = item.get("client", "")
            mapping = ConfigStore.find_client_mapping(client_name) or {}
            group_name = item.get("whatsapp_group") or mapping.get("whatsapp_group") or ""
            group_link = item.get("whatsapp_link") or mapping.get("whatsapp_link") or ""
            r = whatsapp.send(
                group_name=group_name,
                group_link=group_link,
                text=item.get("message", ""),
                image_urls=item.get("images", []),
                client_name=client_name,
                kind=item.get("kind", "whatsapp_alert"),
                dry_run=dry_run,
                alert_id=item.get("alert_id"),
                stage_id=item.get("stage_id", ""),
                media_sig=item.get("media_sig", ""),
                request_id=item.get("request_id") or item.get("id") or "",
                retry_of=item.get("retry_of", ""),
                summary_id=item.get("summary_id", ""),
                wa_scope=item.get("wa_scope", ""),
                vehicle_number=item.get("vehicle_number", ""),
                alert_type=item.get("alert_type", ""),
            )
            results.append({"id": item.get("id"), **r})
            if not r.get("ok"):
                return self._send_json({"ok": False, "error": r.get("error"), "results": results}, 400)
        return self._send_json({"ok": True, "dry_run": dry_run, "sent": len(results), "results": results})

    def _handle_crm_save(self, body: dict):
        settings = ConfigStore.get_settings()
        dry_run = bool(settings.get("dry_run", True))
        if "expected_dry_run" in body and body["expected_dry_run"] != dry_run:
            return self._send_json({"ok": False, "error": "Posting mode changed. Refresh before continuing."}, 409)
        client_name = (body.get("client") or "").strip()
        if not client_name:
            return self._send_json({"ok": False, "error": "client is required"}, 400)

        form_data = body.get("form") or {}
        if settings.get("data_source") == "demo":
            res = crm.update_client(client_name, form_data, slot=body.get("slot"), dry_run=True)
            if res.get("ok"):
                demo = _get_demo()
                for c in demo["clients"]:
                    if c["client"] == client_name:
                        c["status"] = form_data.get("status", "Updated")
                        c["liveVehicles"] = form_data.get("liveVehicles", "")
                        c["alertCount"] = form_data.get("alertCount", "0")
                        c["misalignVehicles"] = form_data.get("misalignVehicles", "")
                        c["fatigue"] = form_data.get("fatigue", "No")
                        c["fatigueCount"] = form_data.get("fatigueCount", "")
                        c["lastUpdated"] = "Just now (Demo)"
            return self._send_json({**res, "demo_mode": True})

        if not dry_run and not crm.status().get("connected") and bridge_hub.peer_status("crm").get("connected"):
            import uuid as _uuid
            slot_val = body.get("slot") if body.get("slot") is not None else crm.current_slot
            permit = crm.save_permits.get(f"{slot_val}|{client_name}")
            crm_body = {
                "client": client_name,
                "slot": slot_val,
                "liveVehicles": str(form_data.get("liveVehicles", "0")).strip(),
                "status": str(form_data.get("status", "")).strip(),
                "misalignVehicles": str(form_data.get("misalignVehicles", "")).strip(),
                "alertCount": str(form_data.get("alertCount", "0")).strip(),
                "fatigue": "Yes" if str(form_data.get("fatigue", "No")).strip().lower() == "yes" else "No",
                "fatigueCount": str(form_data.get("fatigueCount", "")).strip(),
                "notes": str(form_data.get("notes", "")).strip(),
            }
            if permit:
                crm_body.update({"requestId": str(_uuid.uuid4()), "saveToken": permit.get("token"), "recordVersion": permit.get("recordVersion")})
            br = bridge_hub.enqueue_and_wait("crm", {"path": "/api/crm/update", "method": "POST", "body": crm_body}, timeout=25.0)
            if not br.get("ok") or not (br.get("data") or {}).get("success"):
                return self._send_json({"ok": False, "error": (br.get("data") or {}).get("error") or br.get("error") or "CRM Bridge update failed"}, 400)
            ConfigStore.append_outbox({
                "kind": "crm_update",
                "dry_run": False,
                "target": client_name,
                "payload": crm_body,
                "result": f"Saved via Chrome CRM Bridge ({(br.get('data') or {}).get('updatedAt', 'now')})",
            })
            return self._send_json({"ok": True, "dry_run": False, "payload": crm_body})

        res = crm.update_client(client_name, form_data, slot=body.get("slot"), dry_run=dry_run)
        return self._send_json(res, 200 if res.get("ok") else 400)


def start_server():
    port = int(os.getenv("PORT") or ConfigStore.APP_PORT)
    host = os.getenv("HOST") or ("0.0.0.0" if (os.getenv("PORT") or os.getenv("RAILWAY_ENVIRONMENT")) else "127.0.0.1")
    server = ThreadingHTTPServer((host, port), CautioRequestHandler)
    log.info(f"Cautio Fleet Command UI running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
