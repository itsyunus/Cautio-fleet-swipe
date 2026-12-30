"""
Cautio Fleet Command — Cautio AI Fleet Monitoring Client
Communicates with https://ind-1.api.cautio.ai via PlaywrightWorker's DPoP session,
handles vehicle status counts, alert fetching/hydration, image caching, and device snapshots.
"""

import base64
import hashlib
import io
import math
import os
import subprocess
import time
import urllib.parse
import uuid
from datetime import datetime
import requests
from PIL import Image
from src.config import ConfigStore, CACHE_DIR
from src.playwright_worker import worker
from src.logger import log

ALERT_TYPE_LABELS = {
    0: ("Forward Collision", "generic", False),
    1: ("Lane Departure", "generic", False),
    2: ("Too Close Distance", "generic", False),
    3: ("Pedestrian Collision", "generic", False),
    4: ("Fatigued Driving", "fatigue", True),
    5: ("Phone Call", "phone_call", False),
    6: ("Smoking", "smoking", False),
    7: ("Distracted Driving", "distracted", False),
    8: ("No Seatbelt", "seatbelt", False),
    9: ("Driver Not Detected", "driver_missing", False),
    10: ("Automatic Capture", "generic", False),
    11: ("Overspeeding", "overspeeding", False),
    12: ("Refuelling Detected", "generic", False),
    13: ("Fuel Theft Suspected", "generic", False),
    14: ("Unusual Fuel Loss", "generic", False),
    15: ("Fuel Sensor Anomaly", "generic", False),
    16: ("SOS", "generic", False),
    35: ("Trip Deviation", "generic", False),
}


def _clean_org_id(org_id: str) -> str:
    return (org_id or "").split(":")[0].strip()


def _org_filter_param(org_id: str) -> str:
    raw = (org_id or "").strip()
    if ":" in raw:
        return raw
    return f"{raw}:0"


def _format_ts(ts_ms) -> str:
    try:
        val = int(ts_ms)
        if val > 10**12:
            val = val / 1000.0
        return datetime.fromtimestamp(val).strftime("%d %b %y, %I:%M %p")
    except Exception:
        return str(ts_ms or "")


def _parse_alert_epoch_ms(src: dict | None) -> float | None:
    if not isinstance(src, dict):
        return None
    for cand in (src.get("incident_time"), src.get("timestamp"), src.get("end_time"), src.get("start_time")):
        if cand is None or cand == "":
            continue
        try:
            n = float(cand)
            if math.isfinite(n) and n > 0:
                return n if n > 10**12 else n * 1000.0
        except (TypeError, ValueError):
            pass
        try:
            dt = datetime.fromisoformat(str(cand).replace("Z", "+00:00"))
            return dt.timestamp() * 1000.0
        except ValueError:
            continue
    return None


def _clean_urls(urls) -> list[str]:
    out = []
    seen = set()
    for u in urls or []:
        s = str(u or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _is_blank_location(val: str | None) -> bool:
    s = str(val or "").strip()
    if not s:
        return True
    low = s.lower()
    if low in ("location unavailable", "unavailable", "unknown", "none", "null"):
        return True
    return s.replace(" ", "") in ("0,0", "0.0,0.0")


def _extract_location(det_data: dict, item: dict) -> str:
    for cand in (
        det_data.get("incident_location"),
        det_data.get("location"),
        item.get("location"),
        item.get("incident_location"),
    ):
        if not _is_blank_location(cand):
            return str(cand).strip()
    for src in (det_data, item):
        coords = src.get("incident_coordinates") or {}
        if isinstance(coords, dict):
            try:
                lat = float(coords.get("latitude") or 0)
                lng = float(coords.get("longitude") or 0)
                if (abs(lat) > 0.0001 or abs(lng) > 0.0001) and abs(lat) <= 90 and abs(lng) <= 180:
                    return f"{lat:.5f}, {lng:.5f}"
            except (TypeError, ValueError):
                pass
    return "Location unavailable"


def _extract_speed(det_data: dict, item: dict) -> str:
    for src in (det_data, item):
        meta = src.get("metadata")
        if isinstance(meta, dict) and "speed" in meta:
            val = meta.get("speed")
            if val is not None and str(val).strip() != "":
                return f"{val} km/hr"
    return "— km/hr"


def _build_vehicle_lookup(vehicles_raw: list | None) -> tuple[dict, dict]:
    by_id: dict[str, dict] = {}
    by_device: dict[str, dict] = {}
    for v in vehicles_raw or []:
        if not isinstance(v, dict):
            continue
        plate = ((v.get("license") or {}).get("plate_number") or v.get("plate_number") or "").strip()
        drv = (v.get("driver_details") or {}).get("name") or v.get("driver_name") or ""
        info = {"plate_number": plate, "driver_name": str(drv or "").strip()}
        vid = str(v.get("id") or "").strip()
        if vid:
            by_id[vid] = info
        for d in v.get("devices") or []:
            if isinstance(d, dict):
                dev_num = str(d.get("device_number") or "").strip()
                if dev_num:
                    by_device[dev_num] = info
    return by_id, by_device


def _extract_driver_name(det_data: dict, item: dict, veh_info: dict | None = None) -> str:
    for src in (det_data, item):
        dd = src.get("driver_details")
        if isinstance(dd, dict) and str(dd.get("name") or "").strip():
            return str(dd["name"]).strip()
        if str(src.get("driver_name") or "").strip():
            return str(src["driver_name"]).strip()
    if veh_info and veh_info.get("driver_name"):
        return veh_info["driver_name"]
    return "Unavailable"


def cache_remote_image(url: str, subdir: str = "alerts") -> tuple[str, str]:
    """Downloads a remote image or video URL atomically to local cache so UI & WhatsApp Web can access it cleanly."""
    if not url:
        return "", ""
    if url.startswith("/cache/"):
        rel = url.lstrip("/")
        return url, os.path.join(os.path.dirname(CACHE_DIR), rel)

    dest_dir = os.path.join(CACHE_DIR, subdir)
    os.makedirs(dest_dir, exist_ok=True)
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]
    url_path = urllib.parse.urlparse(url).path.lower()
    ext = ".jpg"
    for cand in (".mp4", ".webm", ".mov", ".m4v", ".png", ".webp", ".gif", ".jpeg", ".jpg"):
        if url_path.endswith(cand):
            ext = cand
            break
    local_path = os.path.join(dest_dir, f"{digest}{ext}")
    web_url = f"/cache/{subdir}/{digest}{ext}"

    if os.path.exists(local_path) and os.path.getsize(local_path) > 0:
        return web_url, local_path

    try:
        timeout_sec = 45 if ext in (".mp4", ".webm", ".mov", ".m4v") else 15
        r = requests.get(url, timeout=timeout_sec)
        if r.ok and r.content:
            ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ext == ".jpg" and ctype.startswith("video/"):
                ext = ".webm" if "webm" in ctype else ".mov" if "quicktime" in ctype else ".mp4"
                local_path = os.path.join(dest_dir, f"{digest}{ext}")
                web_url = f"/cache/{subdir}/{digest}{ext}"
            elif ext == ".jpg" and ctype == "image/png":
                ext = ".png"
                local_path = os.path.join(dest_dir, f"{digest}{ext}")
                web_url = f"/cache/{subdir}/{digest}{ext}"
            tmp_path = os.path.join(dest_dir, f".{digest}_{uuid.uuid4().hex[:8]}{ext}")
            with open(tmp_path, "wb") as f:
                f.write(r.content)
            os.replace(tmp_path, local_path)
            return web_url, local_path
    except Exception as exc:
        log.warning(f"Failed caching media {url}: {exc}")

    return url, ""


def extract_video_thumbnail(video_url: str, subdir: str = "alerts") -> tuple[str, str]:
    """Downloads a remote alert video once and extracts a JPEG keyframe via ffmpeg."""
    if not video_url:
        return "", ""
    dest_dir = os.path.join(CACHE_DIR, subdir)
    os.makedirs(dest_dir, exist_ok=True)
    digest = hashlib.sha1(video_url.encode("utf-8")).hexdigest()[:16]
    thumb_name = f"{digest}_thumb.jpg"
    thumb_path = os.path.join(dest_dir, thumb_name)
    thumb_web = f"/cache/{subdir}/{thumb_name}"

    if os.path.exists(thumb_path) and os.path.getsize(thumb_path) > 0:
        return thumb_web, thumb_path

    _, local_vid = cache_remote_image(video_url, subdir=subdir)
    if not local_vid or not os.path.isfile(local_vid):
        return "", ""

    for seek in ("00:00:01", "00:00:00"):
        tmp_thumb = os.path.join(dest_dir, f".{digest}_{uuid.uuid4().hex[:8]}_thumb.jpg")
        try:
            proc = subprocess.run(
                ["ffmpeg", "-y", "-ss", seek, "-i", local_vid, "-frames:v", "1", "-q:v", "2", tmp_thumb],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=20,
                check=False,
            )
            if proc.returncode == 0 and os.path.isfile(tmp_thumb) and os.path.getsize(tmp_thumb) > 0:
                os.replace(tmp_thumb, thumb_path)
                return thumb_web, thumb_path
        except Exception as exc:
            log.warning(f"Video thumbnail extraction failed ({seek}) for {video_url}: {exc}")
        finally:
            if os.path.exists(tmp_thumb):
                try:
                    os.remove(tmp_thumb)
                except OSError:
                    pass
    return "", ""


class CautioClient:
    """High-level interface to ind-1.cautio.ai & ind-1.api.cautio.ai."""

    def status(self) -> dict:
        try:
            return worker.submit(lambda w: w.cautio_status(), timeout=20.0)
        except Exception as exc:
            return {"connected": False, "state": "error", "error": str(exc)}

    def open_login(self, username: str = "", password: str = "", auto: bool = False) -> dict:
        u = (username or ConfigStore.MONITORING_USERNAME or "").strip()
        p = password or ConfigStore.MONITORING_PASSWORD or ""
        return worker.submit(lambda w: w.cautio_open_login(u, p, auto=auto), timeout=50.0)

    def list_organisations(self, query: str = "") -> dict:
        params = {"include_descendants": "true", "limit": 1000, "page": 1}
        if query:
            params["query"] = query
        res = worker.submit(lambda w: w.cautio_api("GET", "/v2/organisations", params=params), timeout=25.0)
        if not res.get("ok"):
            return res
        items = (res.get("data") or {}).get("data", {}).get("items") or (res.get("data") or {}).get("items") or []
        return {"ok": True, "items": items}

    def _vehicles_request_call(self, clean_id: str, org_filter: str, entity_type: int, page: int = 1) -> dict:
        return {
            "method": "GET",
            "path": f"/v2/organisations/{clean_id}/vehicles",
            "params": {
                "entity_type": entity_type,
                "limit": 1000,
                "page": page,
                "is_linked": "true",
                "organisations": org_filter,
            },
        }

    def _alerts_request_call(
        self,
        clean_id: str,
        org_filter: str,
        past_hours: int | float | None = 2,
        has_media: bool = True,
        alert_types: list[int] | None = None,
        unacknowledged_only: bool = False,
    ) -> tuple[dict, list[int]]:
        params = {
            "limit": 100,
            "page": 1,
            "organisations": org_filter,
            "alert_validity": "true",
        }
        if past_hours is not None and past_hours > 0:
            params["last_n_hours"] = max(1, math.ceil(past_hours))
        if has_media:
            params["has_media"] = "true"
        wanted_types = [int(x) for x in alert_types] if alert_types else []
        if wanted_types:
            # Cautio API uses repeated query keys (alert_types=4&alert_types=5), NOT comma-joined strings
            params["alert_types"] = wanted_types
        if unacknowledged_only:
            # Cautio AI Web uses acknowledgement_filter=3 for unacknowledged alerts
            params["acknowledgement_filter"] = 3
        return (
            {"method": "GET", "path": f"/v2/organisations/{clean_id}/alerts", "params": params},
            wanted_types,
        )

    def _fetch_remaining_vehicle_pages(
        self,
        clean_id: str,
        org_filter: str,
        entity_type: int,
        initial_res: dict | None = None,
    ) -> tuple[bool, list, dict]:
        collected = []
        last_res = initial_res or {}
        start_page = 1
        if initial_res is not None:
            if not initial_res.get("ok"):
                return (False, [], last_res)
            payload = (initial_res.get("data") or {}).get("data") or {}
            items = payload.get("items") or []
            collected.extend(items)
            pag = payload.get("pagination") or {}
            if not pag.get("has_next") or not items:
                return (True, collected, last_res)
            start_page = 2

        for page_num in range(start_page, 11):
            call = self._vehicles_request_call(clean_id, org_filter, entity_type, page_num)
            res = worker.submit(
                lambda w, c=call: w.cautio_api(c["method"], c["path"], params=c["params"]),
                timeout=30.0,
            )
            last_res = res or {}
            if not res.get("ok"):
                return (len(collected) > 0, collected, last_res)
            payload = (res.get("data") or {}).get("data") or {}
            items = payload.get("items") or []
            collected.extend(items)
            pag = payload.get("pagination") or {}
            if not pag.get("has_next") or not items:
                break
        return (True, collected, last_res)

    def _finalize_live_status(self, clean_id: str, vehicles_raw: list) -> dict:
        state_map = {
            0: "offline",
            1: "running",
            2: "idle",
            3: "stopped",
            4: "low_network",
        }
        counts = {"running": 0, "idle": 0, "stopped": 0, "offline": 0, "low_network": 0}
        for v in vehicles_raw:
            state_val = v.get("state")
            if state_val is None and v.get("devices"):
                state_val = (v["devices"][0] or {}).get("state")
            key = state_map.get(state_val)
            if key:
                counts[key] += 1

        log.info(f"org={clean_id} veh_counts={counts} linked_count={len(vehicles_raw)}")

        if len(vehicles_raw) > 0 and sum(counts.values()) == 0:
            log.info(f"Using Live Tracking UI fallback counts for org {clean_id}")
            ui_counts = worker.submit(lambda w: w.cautio_read_live_tracking_counts(clean_id), timeout=25.0)
            if ui_counts and (ui_counts.get("all") or 0) > 0:
                counts["running"] = ui_counts.get("running") or 0
                counts["idle"] = ui_counts.get("idle") or 0
                counts["stopped"] = ui_counts.get("stopped") or 0
                counts["offline"] = ui_counts.get("offline") or 0
                counts["low_network"] = ui_counts.get("low_network") or 0

        total = len(vehicles_raw) or sum(counts.values())
        live = counts["running"] + counts["idle"]

        parsed_vehicles = []
        for v in vehicles_raw:
            plate = (v.get("license") or {}).get("plate_number") or v.get("plate_number") or "Unknown"
            devices = []
            for dev in v.get("devices") or []:
                chans = (dev.get("details") or {}).get("dashcam", {}).get("channels") or []
                devices.append({
                    "id": dev.get("id"),
                    "device_number": dev.get("device_number"),
                    "state": dev.get("state"),
                    "channels": [
                        {"index": c.get("index"), "name": c.get("alias_name", f"Ch {c.get('index')}"), "enabled": c.get("enabled", True)}
                        for c in chans if c.get("enabled", True)
                    ],
                })
            parsed_vehicles.append({
                "id": v.get("id"),
                "plate_number": plate,
                "state": v.get("state"),
                "devices": devices,
            })

        summed_counts = sum(counts.values())
        return {
            "ok": True,
            "org_id": clean_id,
            "total": total,
            "running": counts["running"],
            "idle": counts["idle"],
            "stopped": counts["stopped"],
            "offline": counts["offline"],
            "low_network": counts["low_network"],
            "live": live,
            "all_offline": (summed_counts > 0 and live == 0 and counts["stopped"] == 0) or (total > 0 and counts["offline"] == total),
            "vehicles": parsed_vehicles,
        }

    def _hydrate_single_alert(self, item: dict, det_data: dict, veh_lookup: tuple[dict, dict] | None = None) -> dict:
        a_id = item.get("id") or det_data.get("id")
        a_type = item.get("type")
        if a_type is None:
            a_type = det_data.get("alert_type")
        label, tmpl_key, is_fatigue = ALERT_TYPE_LABELS.get(a_type, (f"Alert #{a_type}", "generic", False))

        by_id, by_device = veh_lookup or ({}, {})
        vid = str(det_data.get("vehicle_id") or item.get("vehicle_id") or "").strip()
        dev_num = str(det_data.get("device_number") or item.get("device_number") or "").strip()
        veh_info = by_id.get(vid) or by_device.get(dev_num) or {}

        raw_imgs = _clean_urls(det_data.get("image_urls")) or _clean_urls(item.get("image_urls"))
        raw_vids = _clean_urls(det_data.get("video_urls")) or _clean_urls(item.get("video_urls"))
        proxy_imgs = [
            u if u.startswith("/cache/") else f"/api/image?url={urllib.parse.quote(u, safe='')}"
            for u in raw_imgs
        ]
        generated_from_video = False
        if not proxy_imgs and raw_vids:
            proxy_imgs = [f"/api/video-thumb?url={urllib.parse.quote(raw_vids[0], safe='')}"]
            generated_from_video = True

        veh_num = (
            str(det_data.get("vehicle_number") or "").strip()
            or str(item.get("vehicle_number") or "").strip()
            or veh_info.get("plate_number")
            or "Unknown"
        )
        raw_ts = (
            det_data.get("incident_time")
            or item.get("timestamp")
            or det_data.get("end_time")
            or item.get("end_time")
            or det_data.get("start_time")
            or item.get("start_time")
        )
        cat_val = det_data.get("category") if det_data.get("category") is not None else item.get("category", "")
        ack_obj = det_data.get("acknowledgement") or item.get("acknowledgement")

        return {
            "id": a_id,
            "device_number": dev_num or item.get("device_number"),
            "start_time": det_data.get("start_time") or item.get("start_time") or "",
            "end_time": det_data.get("end_time") or item.get("end_time") or "",
            "alert_type": a_type,
            "template_key": tmpl_key,
            "alert_label": label,
            "category": f"Category {cat_val}",
            "vehicle_number": veh_num,
            "location": _extract_location(det_data, item),
            "incident_time": _format_ts(raw_ts),
            "speed": _extract_speed(det_data, item),
            "driver_name": _extract_driver_name(det_data, item, veh_info),
            "image_urls": proxy_imgs,
            "video_urls": raw_vids,
            "generated_from_video": generated_from_video,
            "is_fatigue": is_fatigue,
            "acknowledged": bool(ack_obj and ack_obj.get("at")),
        }

    def _hydrate_alerts(
        self,
        clean_id: str,
        res: dict,
        wanted_types: list[int],
        vehicles_raw: list | None = None,
        past_hours: int | float | None = None,
    ) -> dict:
        if not res.get("ok"):
            log.warning(f"alerts fetch failed ({res.get('status')}): {res.get('data')}")
            return res

        items = ((res.get("data") or {}).get("data") or {}).get("items") or []
        if wanted_types:
            allowed = set(wanted_types)
            items = [it for it in items if it.get("type") in allowed]

        cutoff_ms = None
        if past_hours is not None and 0 < past_hours < math.ceil(past_hours):
            cutoff_ms = time.time() * 1000.0 - past_hours * 3600.0 * 1000.0
            items = [
                it for it in items
                if (ts_ms := _parse_alert_epoch_ms(it)) is None or ts_ms >= cutoff_ms
            ]

        detail_calls = [
            {
                "method": "GET",
                "path": f"/v2/organisations/{clean_id}/alerts/{item.get('id')}",
                "params": {
                    "device_number": item.get("device_number"),
                    "start_time": item.get("start_time"),
                    "end_time": item.get("end_time"),
                },
            }
            for item in items
        ]
        detail_results = worker.submit(lambda w: w.cautio_api_batch(detail_calls), timeout=90.0) if detail_calls else []

        failed_indices = [idx for idx, det in enumerate(detail_results) if not (det and det.get("ok"))]
        if failed_indices:
            time.sleep(0.4)
            retry_calls = []
            for idx in failed_indices:
                det = detail_results[idx] or {}
                item = items[idx]
                if det.get("status") == 404:
                    retry_calls.append({
                        "method": "GET",
                        "path": f"/v2/organisations/{clean_id}/alerts/{item.get('id')}",
                        "params": {},
                    })
                else:
                    retry_calls.append(detail_calls[idx])
            retry_results = worker.submit(lambda w: w.cautio_api_batch(retry_calls), timeout=60.0)
            for idx, rdet in zip(failed_indices, retry_results):
                if rdet and rdet.get("ok"):
                    detail_results[idx] = rdet
            still_failed = [
                (items[idx].get("id"), (detail_results[idx] or {}).get("status"), (detail_results[idx] or {}).get("error"))
                for idx in failed_indices
                if not (detail_results[idx] and detail_results[idx].get("ok"))
            ]
            if still_failed:
                log.warning(f"org={clean_id} alert detail hydration failed for {len(still_failed)}/{len(items)} alerts (sample={still_failed[:3]})")

        veh_lookup = _build_vehicle_lookup(vehicles_raw)
        hydrated = []
        for idx, item in enumerate(items):
            det = detail_results[idx] if idx < len(detail_results) else {}
            det_data = ((det.get("data") or {}).get("data") or {}) if det and det.get("ok") else {}
            if cutoff_ms is not None:
                ts_ms = _parse_alert_epoch_ms(det_data)
                if ts_ms is None:
                    ts_ms = _parse_alert_epoch_ms(item)
                if ts_ms is not None and ts_ms < cutoff_ms:
                    continue
            hydrated.append(self._hydrate_single_alert(item, det_data, veh_lookup))

        return {"ok": True, "items": hydrated}

    def refresh_alert(
        self,
        org_id: str,
        alert_id: str,
        device_number: str = "",
        start_time: str = "",
        end_time: str = "",
    ) -> dict:
        """Re-fetches a single alert's details (for delayed media/metadata upload) and returns hydrated dict."""
        clean_id = _clean_org_id(org_id)
        if not clean_id or not alert_id:
            return {"ok": False, "error": "org_id and alert_id are required"}

        params = {}
        if device_number:
            params["device_number"] = device_number
        if start_time:
            params["start_time"] = start_time
        if end_time:
            params["end_time"] = end_time

        path = f"/v2/organisations/{clean_id}/alerts/{alert_id}"
        res = worker.submit(lambda w: w.cautio_api("GET", path, params=params), timeout=25.0)
        if not res.get("ok") and params:
            res = worker.submit(lambda w: w.cautio_api("GET", path, params={}), timeout=25.0)
        if not res.get("ok"):
            return {"ok": False, "error": res.get("error") or f"HTTP {res.get('status')}", "status": res.get("status")}

        det_data = (res.get("data") or {}).get("data") or {}
        if not isinstance(det_data, dict):
            det_data = {}
        stub_item = {
            "id": alert_id,
            "device_number": device_number,
            "start_time": start_time,
            "end_time": end_time,
        }
        return {"ok": True, "alert": self._hydrate_single_alert(stub_item, det_data)}

    def get_org_live_status(self, org_id: str) -> dict:
        """
        Fetches exact linked vehicle counts (Running, Idle, Stopped, Offline, Low network)
        from Cautio's /vehicles?is_linked=true endpoint so counts match Live Tracking UI pills.
        """
        clean_id = _clean_org_id(org_id)
        org_filter = _org_filter_param(org_id)
        ok, vehicles_raw, last_res = self._fetch_remaining_vehicle_pages(clean_id, org_filter, 0)
        if not ok:
            ok1, items1, res1 = self._fetch_remaining_vehicle_pages(clean_id, org_filter, 1)
            if ok1:
                ok, vehicles_raw, last_res = True, items1, res1
        if not ok:
            return {"ok": False, "error": last_res.get("error") or "Failed querying Cautio vehicles"}
        return self._finalize_live_status(clean_id, vehicles_raw)

    def get_org_alerts(self, org_id: str, past_hours: int | float | None = 2, has_media: bool = True, alert_types: list[int] | None = None, unacknowledged_only: bool = False) -> dict:
        clean_id = _clean_org_id(org_id)
        org_filter = _org_filter_param(org_id)
        al_call, wanted_types = self._alerts_request_call(
            clean_id, org_filter, past_hours, has_media, alert_types, unacknowledged_only
        )
        res = worker.submit(lambda w: w.cautio_api(al_call["method"], al_call["path"], params=al_call["params"]), timeout=30.0)
        return self._hydrate_alerts(clean_id, res, wanted_types, past_hours=past_hours)

    def get_org_overview_bundle(
        self,
        org_id: str,
        past_hours: int | float | None = 2,
        has_media: bool = True,
        alert_types: list[int] | None = None,
        unacknowledged_only: bool = False,
    ) -> tuple[dict, dict]:
        """Fetches vehicles and alert summary concurrently in a single browser DPoP batch."""
        clean_id = _clean_org_id(org_id)
        org_filter = _org_filter_param(org_id)
        veh_call = self._vehicles_request_call(clean_id, org_filter, 0, 1)
        al_call, wanted_types = self._alerts_request_call(
            clean_id, org_filter, past_hours, has_media, alert_types, unacknowledged_only
        )
        batch_res = worker.submit(lambda w: w.cautio_api_batch([veh_call, al_call]), timeout=30.0)
        veh0_res = batch_res[0] if len(batch_res) > 0 else {}
        al_res = batch_res[1] if len(batch_res) > 1 else {}

        ok, vehicles_raw, last_res = self._fetch_remaining_vehicle_pages(
            clean_id, org_filter, 0, initial_res=veh0_res
        )
        if not ok:
            ok1, items1, res1 = self._fetch_remaining_vehicle_pages(clean_id, org_filter, 1)
            if ok1:
                ok, vehicles_raw, last_res = True, items1, res1
        if not ok:
            return ({"ok": False, "error": last_res.get("error") or "Failed querying Cautio vehicles"}, {"ok": True, "items": []})

        status = self._finalize_live_status(clean_id, vehicles_raw)
        if status.get("all_offline"):
            return (status, {"ok": True, "items": []})
        return (status, self._hydrate_alerts(clean_id, al_res, wanted_types, vehicles_raw=vehicles_raw, past_hours=past_hours))

    def capture_vehicle_snapshots(self, org_id: str, vehicles: list[dict], channel: str = "ADAS", max_vehicles: int = 9999, mode: str = "live", job: dict | None = None) -> dict:
        """Captures one composite Snapshot View (or offline Vehicle Status) screenshot cleanly in headless backend."""
        clean_id = _clean_org_id(org_id)
        snap_dir = os.path.join(CACHE_DIR, "snapshots", clean_id)
        os.makedirs(snap_dir, exist_ok=True)
        clean_mode = (mode or "live").strip().lower()

        # Scanning all active online vehicles + patient waits can run >150s for large fleets
        live_res = worker.submit(
            lambda w: w.cautio_snapshot_view_capture(clean_id, channel=channel, max_vehicles=max_vehicles, mode=clean_mode, job=job),
            timeout=600.0,
        )
        if live_res and live_res.get("ok") and live_res.get("composite"):
            return live_res
        if live_res and live_res.get("cancelled"):
            return live_res
        if clean_mode in ("offline", "offline_list"):
            return live_res if isinstance(live_res, dict) else {"ok": False, "error": "Status capture failed."}

        if not live_res or live_res.get("reason") not in ("no_live_frames", "cameras_still_connecting"):
            return live_res or {"ok": False, "error": "Snapshot capture failed."}
        if not vehicles:
            status_res = self.get_org_live_status(clean_id)
            if status_res.get("ok"):
                vehicles = status_res.get("vehicles") or []

        def _norm_snap_key(val: str) -> str:
            return "".join(ch for ch in str(val or "").upper() if ch.isalnum())

        def _chan_group(name: str) -> str:
            n = _norm_snap_key(name)
            if any(k in n for k in ("ADAS", "FRONT", "ROAD")):
                return "FRONT"
            if any(k in n for k in ("DMS", "DRIVER")):
                return "DRIVER"
            if any(k in n for k in ("PASSENGER", "CABIN", "INTERNAL", "INTERIOR")):
                return "PASSENGER"
            if any(k in n for k in ("REAR", "BACK", "EXTERNAL", "EXTERIOR")):
                return "REAR"
            return n

        preferred_ch = (channel or "ADAS").strip().upper()
        wanted_group = _chan_group(preferred_ch)
        wanted_norm = _norm_snap_key(preferred_ch)
        captured = []

        limit = str(max_vehicles or "all").strip().lower()
        cap_limit = 9999 if limit in ("all", "0") else max(1, int(limit))

        def is_active(v):
            state = v.get("state")
            if state is None and v.get("devices"):
                state = v["devices"][0].get("state")
            return str(state) in ("1", "2")

        active_vehicles = sorted((v for v in vehicles if is_active(v)), key=lambda v: str(v.get("state")) != "1")
        attempted = 0
        for veh in active_vehicles[:cap_limit]:
            plate = veh.get("plate_number", "Vehicle")
            all_chans = []
            for dev in veh.get("devices") or []:
                dev_id = dev.get("id")
                if not dev_id:
                    continue
                for ch in (dev.get("channels") or []):
                    if ch.get("enabled", True) is False or ch.get("index") is None:
                        continue
                    all_chans.append({
                        "dev_id": dev_id,
                        "index": ch.get("index"),
                        "name": str(ch.get("name") or f"Ch {ch.get('index')}").strip(),
                    })
            if not all_chans:
                continue

            if preferred_ch in ("ALL", "ALL_CAMERAS", "ALL CAMERAS"):
                matched_chans = all_chans
            else:
                exact = [
                    c for c in all_chans
                    if _norm_snap_key(c["name"]) == wanted_norm or _norm_snap_key(f"CH{c['index']}") == wanted_norm
                ]
                if len(exact) == 1:
                    matched_chans = exact
                elif len(exact) > 1:
                    matched_chans = []
                else:
                    by_grp = [c for c in all_chans if _chan_group(c["name"]) == wanted_group]
                    if len(by_grp) == 1:
                        matched_chans = by_grp
                    else:
                        matched_chans = []

            for ch in matched_chans:
                if job and job.get("cancelled"):
                    return {"ok": False, "cancelled": True, "error": "Snapshot scan cancelled."}
                if job and job.get("stop_early"):
                    break
                attempted += 1
                dev_id = ch["dev_id"]
                ch_idx = ch["index"]
                ch_name = ch["name"]
                try:
                    res = worker.submit(
                        lambda w, did=dev_id, cidx=ch_idx: w.cautio_api(
                            "POST",
                            f"/v2/organisations/{clean_id}/devices/{did}/snapshot",
                            params={"channel_id": cidx, "num_shots": 1, "resolution": 2, "quality": 1, "purpose": "snapshot"},
                        ),
                        timeout=45.0,
                    )
                    if not res or not res.get("ok"):
                        continue
                    body = res.get("data") or {}
                    if not isinstance(body, dict):
                        continue
                    payload = body.get("data") if isinstance(body.get("data"), dict) else body
                    images = payload.get("images")
                    first = images[0] if isinstance(images, list) and images else {}
                    if not isinstance(first, dict):
                        first = {"url": first}
                    url = payload.get("image_url") or payload.get("url") or payload.get("snapshot_url") or first.get("image_url") or first.get("url")
                    b64 = payload.get("image") or payload.get("base64") or first.get("image") or first.get("base64")
                    if isinstance(url, str) and url.startswith("https://"):
                        # A device can reuse its URL. Do not return a previous scan's cached image.
                        response = requests.get(url, timeout=15, headers={"Cache-Control": "no-cache"})
                        response.raise_for_status()
                        raw = response.content
                    elif isinstance(b64, str) and b64:
                        raw = base64.b64decode(b64.split(",")[-1])
                    else:
                        continue
                    with Image.open(io.BytesIO(raw)) as image:
                        if image.width < 120 or image.height < 75:
                            continue
                        fname = f"{uuid.uuid4().hex}.jpg"
                        fpath = os.path.join(snap_dir, fname)
                        image.convert("RGB").save(fpath, "JPEG", quality=90)
                except (ValueError, OSError, requests.RequestException):
                    continue
                captured.append({
                    "id": f"feed_{len(captured) + 1}_{plate}_{ch_name}",
                    "vehicle_number": plate,
                    "channel": ch_name,
                    "image_url": f"/cache/snapshots/{clean_id}/{fname}",
                    "local_path": fpath,
                    "captured_at": time.strftime("%H:%M:%S"),
                })
                if job:
                    job["progress"] = {**job.get("progress", {}), "phase": "device_fallback",
                                       "captured_count": len(captured),
                                       "message": f"Captured {len(captured)} device snapshots…"}

        if job and job.get("cancelled"):
            return {"ok": False, "cancelled": True, "error": "Snapshot scan cancelled."}
        if captured:
            from src.playwright_worker import build_cautio_composite_png
            full_file = f"snapshot_view_api_{uuid.uuid4().hex}.png"
            full_path = os.path.join(snap_dir, full_file)
            build_cautio_composite_png(None, captured, None, preferred_ch, full_path)
            return {
                "ok": True,
                "source": "snapshot_api",
                "composite": {
                    "mode": "live",
                    "image_url": f"/cache/snapshots/{clean_id}/{full_file}",
                    "local_path": full_path,
                    "captured_at": time.strftime("%H:%M:%S"),
                    "loaded_count": len(captured),
                    "total_opened": len(captured),
                    "attempted_count": attempted,
                    "has_connecting": False,
                    "channel": preferred_ch,
                },
                "items": captured,
            }

        return live_res if isinstance(live_res, dict) else {"ok": False, "error": "Snapshot capture failed."}

    def acknowledge_alert(self, org_id: str, alert_id: str, dry_run: bool = True) -> dict:
        clean_id = _clean_org_id(org_id)
        if dry_run:
            return {"ok": True, "dry_run": True}
        return worker.submit(
            lambda w: w.cautio_api("POST", f"/v2/organisations/{clean_id}/alerts/acknowledge", body={"alert_ids": [alert_id]}),
            timeout=20.0,
        )

    def invalidate_alert(self, org_id: str, alert_id: str, dry_run: bool = True) -> dict:
        clean_id = _clean_org_id(org_id)
        if dry_run:
            return {"ok": True, "dry_run": True}
        return worker.submit(
            lambda w: w.cautio_api("POST", f"/v2/organisations/{clean_id}/alerts/invalidate", body={"alert_ids": [alert_id]}),
            timeout=20.0,
        )
