"""
Cautio Fleet Command — WhatsApp Web Service
Supports both Automated WhatsApp Web sending (Playwright) and Manual copy/fallback,
strictly guarded by dry_run=True so nothing touches real client groups during testing.
"""

import base64
import hashlib
import mimetypes
import os
import re
import sqlite3
import threading
import time
import urllib.parse
from src.bridge_hub import bridge_hub
from src.config import ConfigStore, CACHE_DIR, DATA_DIR
from src.cautio_client import cache_remote_image, extract_video_thumbnail
from src.playwright_worker import worker
from src.logger import log


def _resolve_local_paths(image_urls: list[str] | None) -> list[str]:
    paths = []
    cache_root = os.path.dirname(CACHE_DIR)
    for u in image_urls or []:
        if not u:
            continue
        if u.startswith("/api/image?url="):
            raw_url = urllib.parse.unquote(u.split("url=", 1)[1])
            _, local_p = cache_remote_image(raw_url, subdir="alerts")
            if local_p and os.path.exists(local_p):
                paths.append(local_p)
        elif u.startswith("/api/video-thumb?url="):
            raw_url = urllib.parse.unquote(u.split("url=", 1)[1])
            _, thumb_p = extract_video_thumbnail(raw_url, subdir="alerts")
            if thumb_p and os.path.exists(thumb_p):
                paths.append(thumb_p)
        elif u.startswith("http://") or u.startswith("https://"):
            _, local_p = cache_remote_image(u, subdir="alerts")
            if local_p and os.path.exists(local_p):
                paths.append(local_p)
        elif u.startswith("/cache/"):
            p = os.path.join(cache_root, u.lstrip("/"))
            if os.path.exists(p):
                paths.append(p)
        elif os.path.exists(u):
            paths.append(u)
    return paths


def _strip_wa_text(text: str) -> str:
    cleaned = re.sub(r"[*_~`]+", "", str(text or ""))
    return re.sub(r"\s+", " ", cleaned).strip().lower()


def _media_sig_digest(val: str) -> str:
    s = str(val or "").strip()
    if not s:
        return ""
    if not s.startswith("data:") and len(s) <= 160:
        return s
    return "h_" + hashlib.sha256(s.encode("utf-8", errors="ignore")).hexdigest()[:24]


class WhatsAppClient:
    """High-level WhatsApp Web dispatcher."""

    _ALERT_TTL_SEC = 24 * 60 * 60
    _FP_TTL_SEC = 3 * 60
    _MEDIA_TTL_SEC = 2 * 60
    _REQ_TTL_SEC = 10 * 60

    def __init__(self):
        self._send_lock = threading.Lock()
        self._inflight_requests: set[str] = set()
        self._inflight_content: set[str] = set()
        self._ledger_path = os.path.join(DATA_DIR, "wa_attempts.sqlite3")
        self._sent_ledger: dict[str, float] = {}

    @staticmethod
    def _target_aliases(group_name: str, group_link: str, expected_title: str, client_name: str, extra_title: str = "") -> list[str]:
        aliases = []
        seen = set()
        for raw in (extra_title, expected_title, group_name, group_link, client_name):
            norm = re.sub(r"\s+", " ", str(raw or "").strip().lower())
            if norm and norm not in seen:
                seen.add(norm)
                aliases.append(norm)
        return aliases or ["default"]

    def _build_dedupe_keys(
        self,
        *,
        group_name: str,
        group_link: str,
        expected_title: str,
        client_name: str,
        text: str,
        media_sig: str,
        alert_id,
        stage_id: str,
        request_id: str,
        extra_title: str = "",
    ) -> dict:
        aliases = self._target_aliases(group_name, group_link, expected_title, client_name, extra_title)
        msg_norm = _strip_wa_text(text)
        m_dig = _media_sig_digest(media_sig)
        aid = str(alert_id or "").strip()
        return {
            "request_id": str(request_id or "").strip(),
            "stage_id": str(stage_id or "").strip(),
            "alert_keys": [f"alert:{a}|{aid}" for a in aliases] if aid else [],
            "fp_keys": [f"fp:{a}|{msg_norm}|{m_dig}" for a in aliases],
            "media_keys": [f"media:{a}|{m_dig}" for a in aliases] if m_dig else [],
        }

    def _prune_ledger_locked(self, now: float):
        cutoff = now - self._ALERT_TTL_SEC
        stale = [k for k, ts in self._sent_ledger.items() if ts < cutoff]
        for k in stale:
            del self._sent_ledger[k]

    def _reserve_disk(self, keys: dict) -> bool:
        # Only hashed identifiers and expiration times persist across restarts.
        now = time.time()
        entries = [(k, self._ALERT_TTL_SEC) for k in keys["alert_keys"]]
        entries += [(k, self._FP_TTL_SEC) for k in keys["fp_keys"]]
        entries += [(k, self._MEDIA_TTL_SEC) for k in keys["media_keys"]]
        if keys["request_id"]:
            entries.append(("req:" + keys["request_id"], self._REQ_TTL_SEC))
        if keys["stage_id"]:
            entries.append(("stage:" + keys["stage_id"], self._ALERT_TTL_SEC))
        rows = [(hashlib.sha256(k.encode()).hexdigest(), now + ttl) for k, ttl in entries]
        try:
            with sqlite3.connect(self._ledger_path) as db:
                db.execute("CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, expires REAL)")
                db.execute("DELETE FROM attempts WHERE expires <= ?", (now,))
                db.executemany("INSERT INTO attempts VALUES (?, ?)", rows)
        except sqlite3.IntegrityError:
            return False
        keys["reserved"] = rows
        return True

    def _check_and_reserve_send(self, action: str, keys: dict) -> dict | None:
        now = time.time()
        req_id = keys["request_id"]
        stage_id = keys["stage_id"]
        with self._send_lock:
            self._prune_ledger_locked(now)
            if req_id:
                if req_id in self._inflight_requests:
                    return {"ok": False, "duplicateBlocked": True, "busy": True, "error": "Guardrail: identical request is already in flight."}
                ts = self._sent_ledger.get(f"req:{req_id}")
                if ts and now - ts < self._REQ_TTL_SEC:
                    return {"ok": False, "duplicateBlocked": True, "error": "Guardrail: blocked duplicate WhatsApp request."}
            if action == "confirm" and stage_id:
                ts = self._sent_ledger.get(f"stage:{stage_id}")
                if ts and now - ts < self._ALERT_TTL_SEC:
                    return {"ok": False, "duplicateBlocked": True, "error": "Guardrail: blocked duplicate confirm for already-sent stage."}
            if action in ("send", "confirm", "stage"):
                for ak in keys["alert_keys"]:
                    ts = self._sent_ledger.get(ak)
                    if ts and now - ts < self._ALERT_TTL_SEC:
                        return {"ok": False, "duplicateBlocked": True, "error": "Guardrail: this exact alert was already sent recently."}
                for fk in keys["fp_keys"]:
                    ts = self._sent_ledger.get(fk)
                    if ts and now - ts < self._FP_TTL_SEC:
                        return {"ok": False, "duplicateBlocked": True, "error": "Guardrail: identical message & media was already sent seconds ago."}
                for mk in keys["media_keys"]:
                    ts = self._sent_ledger.get(mk)
                    if ts and now - ts < self._MEDIA_TTL_SEC:
                        return {"ok": False, "duplicateBlocked": True, "error": "Guardrail: identical media attachment was already sent seconds ago."}
            content = set(keys["alert_keys"] + keys["fp_keys"] + keys["media_keys"])
            if content & self._inflight_content:
                return {"ok": False, "busy": True, "error": "Matching WhatsApp post in progress."}
            if action in ("send", "confirm") and not self._reserve_disk(keys):
                return {"ok": False, "duplicateBlocked": True, "error": "Already attempted. Check WhatsApp."}
            self._inflight_content.update(content)
            if req_id:
                self._inflight_requests.add(req_id)
        return None

    def _release_and_record_send(self, action: str, keys: dict, res: dict, resolved_title: str = "", extra_kwargs: dict | None = None):
        now = time.time()
        req_id = keys["request_id"]
        with self._send_lock:
            self._inflight_content.difference_update(keys["alert_keys"] + keys["fp_keys"] + keys["media_keys"])
            if req_id:
                self._inflight_requests.discard(req_id)
            if not res.get("ok") and not res.get("sendAttempted"):
                if keys.get("reserved"):
                    with sqlite3.connect(self._ledger_path) as db:
                        db.executemany("DELETE FROM attempts WHERE id=? AND expires=?", keys["reserved"])
                return
            self._prune_ledger_locked(now)
            if req_id:
                self._sent_ledger[f"req:{req_id}"] = now
            if action == "confirm" and keys["stage_id"]:
                self._sent_ledger[f"stage:{keys['stage_id']}"] = now
            if action != "stage":
                final_keys = self._build_dedupe_keys(extra_title=resolved_title, **(extra_kwargs or {})) if resolved_title and extra_kwargs else keys
                for k in (*final_keys["alert_keys"], *final_keys["fp_keys"], *final_keys["media_keys"]):
                    self._sent_ledger[k] = now

    def status(self) -> dict:
        hub_st = bridge_hub.peer_status("whatsapp")
        if hub_st.get("connected"):
            return hub_st
        try:
            return worker.submit(lambda w: w.wa_status(), timeout=20.0)
        except Exception as exc:
            return {"connected": False, "state": "error", "error": str(exc)}

    def open_for_qr(self) -> dict:
        return worker.submit(lambda w: w.wa_open(), timeout=30.0)

    def _encode_data_urls(self, paths: list[str]) -> list[str]:
        out = []
        for p in paths:
            try:
                mime, _ = mimetypes.guess_type(p)
                with open(p, "rb") as f:
                    b64 = base64.b64encode(f.read()).decode("ascii")
                out.append(f"data:{mime or 'image/jpeg'};base64,{b64}")
            except Exception as exc:
                log.warning(f"Failed encoding image {p}: {exc}")
        return out

    def analyse_ui(self) -> dict:
        hub_st = bridge_hub.peer_status("whatsapp")
        if not hub_st.get("connected"):
            return {"ok": False, "error": "WhatsApp Web Chrome Bridge is not connected yet."}
        res = bridge_hub.enqueue_and_wait("whatsapp", {"action": "analyse_ui"}, timeout=20.0)
        if isinstance(res, dict):
            self._save_ui_analysis(res)
        return res

    @staticmethod
    def _save_ui_analysis(report: dict):
        try:
            import json
            logs_dir = os.path.join(os.path.dirname(CACHE_DIR), "logs")
            os.makedirs(logs_dir, exist_ok=True)
            path = os.path.join(logs_dir, "wa_ui_analysis.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(report, f, indent=2, ensure_ascii=False)
        except Exception as exc:
            log.warning(f"Failed writing wa_ui_analysis.json: {exc}")

    def release_stage(self, body: dict) -> dict:
        if not body.get("stage_id") or body.get("action") not in ("cancel", "manual"):
            return {"ok": False, "error": "Invalid stage release."}
        if not bridge_hub.peer_status("whatsapp").get("connected"):
            return {"ok": False, "error": "WhatsApp bridge unavailable. Check the draft."}
        safe = {k: body.get(k) for k in ("action", "stage_id", "client", "group_name", "group_link", "message", "alert_id", "media_sig")}
        return bridge_hub.enqueue_and_wait("whatsapp", safe, timeout=12)

    def send(
        self,
        group_name: str,
        text: str,
        image_urls: list[str] | None = None,
        client_name: str = "",
        kind: str = "whatsapp_alert",
        dry_run: bool = True,
        group_link: str = "",
        action: str = "send",
        expected_title: str = "",
        alert_id=None,
        stage_id: str = "",
        media_sig: str = "",
        request_id: str = "",
        invite_approval: str | None = None,
    ) -> dict:
        group_name = (group_name or "").strip()
        group_link = (group_link or "").strip()
        if not group_link and ("chat.whatsapp.com/" in group_name or "web.whatsapp.com/accept" in group_name):
            group_link = group_name
            group_name = ""

        target_label = group_name or group_link
        if action not in ("send", "confirm", "stage"):
            return {"ok": False, "error": "Unknown WhatsApp operation."}
        local_paths = _resolve_local_paths([u for u in image_urls or [] if u and not u.startswith("data:")]) if not dry_run and action != "confirm" else []
        if dry_run:
            if action == "stage":
                return {
                    "ok": True,
                    "dry_run": True,
                    "staged": True,
                    "resolved_title": target_label or "(Dry-Run Group)",
                    "has_media": len(local_paths),
                }
            record = ConfigStore.append_outbox({
                "kind": kind,
                "dry_run": True,
                "target": target_label or "(No WhatsApp group mapped)",
                "client": client_name,
                "alert_id": alert_id,
                "message": text,
                "images": image_urls or [],
                "result": "Simulated (DRY RUN — not sent to WhatsApp)",
            })
            log.info(f"[DRY RUN] WhatsApp post to '{target_label}': {text}")
            return {"ok": True, "dry_run": True, "outbox": record}

        if action != "confirm" and not group_name and not group_link:
            return {"ok": False, "error": f"No WhatsApp group name or link configured for '{client_name}'."}

        data_urls = [] if action == "confirm" else self._encode_data_urls(local_paths) + [
            u for u in image_urls or [] if u and u.startswith("data:")]
        if action != "confirm" and len(data_urls) != len(image_urls or []):
            return {"ok": False, "error": "Missing WhatsApp attachment. Send stopped."}
        eff_media_sig = str(media_sig or (image_urls[0] if image_urls else "") or "")
        key_kwargs = {
            "group_name": group_name,
            "group_link": group_link,
            "expected_title": expected_title,
            "client_name": client_name,
            "text": text,
            "media_sig": eff_media_sig,
            "alert_id": alert_id,
            "stage_id": stage_id,
            "request_id": request_id,
        }
        dedupe_keys = self._build_dedupe_keys(**key_kwargs)
        blocked = self._check_and_reserve_send(action, dedupe_keys)
        if blocked:
            log.warning(f"Blocked duplicate WhatsApp {action} for '{client_name}': {blocked.get('error')}")
            return blocked

        res: dict = {"ok": False, "error": "WhatsApp dispatch did not complete"}
        t0 = time.monotonic()
        via_label = ""
        try:
            hub_st = bridge_hub.peer_status("whatsapp")
            if hub_st.get("connected"):
                res = bridge_hub.enqueue_and_wait(
                    "whatsapp",
                    {
                        "action": action,
                        "invite_approval": invite_approval,
                        "group_name": group_name,
                        "group_link": group_link,
                        "expected_title": expected_title,
                        "client": client_name,
                        "alert_id": alert_id,
                        "stage_id": stage_id,
                        "media_sig": eff_media_sig,
                        "request_id": request_id,
                        "message": text,
                        "images": data_urls,
                    },
                    timeout=120.0,
                )
                if not isinstance(res, dict):
                    res = {"ok": False, "sendAttempted": action != "stage", "error": "Invalid response from Chrome Bridge."}
                via_label = "Verified via Chrome WA Bridge"
            else:
                if action in ("stage", "confirm"):
                    return {"ok": False, "error": "Stage & Confirm requires Chrome Bridge connected to your WhatsApp tab."}
                res = worker.submit(lambda w: w.wa_send({
                    "group_name": group_name, "group_link": group_link, "client": client_name,
                    "invite_approval": invite_approval,
                    "alert_id": alert_id, "request_id": request_id, "message": text,
                    "media_sig": eff_media_sig, "images": data_urls, "action": action,
                }), timeout=120.0)
                if not isinstance(res, dict):
                    res = {"ok": False, "sendAttempted": True, "error": "Invalid response from Playwright worker."}
                via_label = "Verified via Playwright"
            if action != "stage" and res.get("ok") and not res.get("verified"):
                res = {"ok": False, "sendAttempted": True, "error": "No verified WhatsApp receipt."}
        except Exception as exc:
            res = {"ok": False, "sendAttempted": action != "stage",
                   "error": f"WhatsApp response uncertain. Check the group before retrying. {exc}"}
        finally:
            self._release_and_record_send(
                action,
                dedupe_keys,
                res,
                resolved_title=str(res.get("resolved_title") or ""),
                extra_kwargs=key_kwargs,
            )
            elapsed_ms = int((time.monotonic() - t0) * 1000)
            log.info(
                f"WA_TRACE action={action} client={client_name} alert_id={alert_id} "
                f"stage_id={res.get('stage_id') or stage_id} ok={bool(res.get('ok'))} "
                f"dup={bool(res.get('duplicateBlocked'))} attempted={bool(res.get('sendAttempted'))} "
                f"ms={elapsed_ms} via={'hub' if via_label == 'Verified via Chrome WA Bridge' else 'pw'} "
                f"title={res.get('resolved_title') or ''} timings={res.get('timings')} err={res.get('error')}"
            )

        if res.get("ui_report"):
            self._save_ui_analysis(res["ui_report"])

        if res.get("ok") and action != "stage":
            ConfigStore.append_outbox({
                "kind": kind,
                "dry_run": False,
                "target": res.get("resolved_title") or target_label,
                "client": client_name,
                "alert_id": alert_id,
                "message": text,
                "images": image_urls or [],
                "result": f"{via_label} ({res.get('sent_with_media', len(image_urls or []))} image(s))",
            })
        elif not res.get("ok"):
            log.warning(f"WhatsApp {action} failed for '{client_name}' ({target_label}): {res.get('error')}")
        return res
