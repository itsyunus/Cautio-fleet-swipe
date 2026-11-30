"""
Cautio Fleet Command — WhatsApp Web Service
Supports both Automated WhatsApp Web sending (Playwright) and Manual copy/fallback,
strictly guarded by dry_run=True so nothing touches real client groups during testing.
"""

import base64
import mimetypes
import os
import urllib.parse
from src.bridge_hub import bridge_hub
from src.config import ConfigStore, CACHE_DIR
from src.cautio_client import cache_remote_image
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


class WhatsAppClient:
    """High-level WhatsApp Web dispatcher."""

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
    ) -> dict:
        group_name = (group_name or "").strip()
        group_link = (group_link or "").strip()
        if not group_link and ("chat.whatsapp.com/" in group_name or "web.whatsapp.com/accept" in group_name):
            group_link = group_name
            group_name = ""

        target_label = group_name or group_link
        local_paths = _resolve_local_paths(image_urls) if action != "confirm" else []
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
                "message": text,
                "images": image_urls or [],
                "result": "Simulated (DRY RUN — not sent to WhatsApp)",
            })
            log.info(f"[DRY RUN] WhatsApp post to '{target_label}': {text}")
            return {"ok": True, "dry_run": True, "outbox": record}

        if action != "confirm" and not group_name and not group_link:
            return {"ok": False, "error": f"No WhatsApp group name or link configured for '{client_name}'."}

        hub_st = bridge_hub.peer_status("whatsapp")
        if hub_st.get("connected"):
            data_urls = self._encode_data_urls(local_paths) if action != "confirm" else []
            res = bridge_hub.enqueue_and_wait(
                "whatsapp",
                {
                    "action": action,
                    "group_name": group_name,
                    "group_link": group_link,
                    "expected_title": expected_title,
                    "message": text,
                    "images": data_urls,
                },
                timeout=55.0,
            )
            via_label = "Sent via Chrome WA Bridge"
        else:
            if action in ("stage", "confirm"):
                return {"ok": False, "error": "Stage & Confirm requires Chrome Bridge connected to your WhatsApp tab."}
            res = worker.submit(lambda w: w.wa_send(group_name, text, local_paths), timeout=45.0)
            via_label = "Sent live"

        if res.get("ui_report"):
            self._save_ui_analysis(res["ui_report"])

        if res.get("ok") and action != "stage":
            ConfigStore.append_outbox({
                "kind": kind,
                "dry_run": False,
                "target": res.get("resolved_title") or target_label,
                "client": client_name,
                "message": text,
                "images": image_urls or [],
                "result": f"{via_label} ({res.get('sent_with_media', len(image_urls or []))} image(s))",
            })
        elif not res.get("ok"):
            log.warning(f"WhatsApp {action} failed for '{client_name}' ({target_label}): {res.get('error')}")
        return res
