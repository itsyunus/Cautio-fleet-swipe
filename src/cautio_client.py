"""
Cautio Fleet Command — Cautio AI Fleet Monitoring Client
Communicates with https://ind-1.api.cautio.ai via PlaywrightWorker's DPoP session,
handles vehicle status counts, alert fetching/hydration, image caching, and device snapshots.
"""

import base64
import hashlib
import os
import time
from datetime import datetime
import requests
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
    9: ("Driver Not Detected", "generic", False),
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


def cache_remote_image(url: str, subdir: str = "alerts") -> tuple[str, str]:
    """Downloads an image URL to local cache so UI & WhatsApp Web can access it cleanly."""
    if not url:
        return "", ""
    if url.startswith("/cache/"):
        rel = url.lstrip("/")
        return url, os.path.join(os.path.dirname(CACHE_DIR), rel)

    dest_dir = os.path.join(CACHE_DIR, subdir)
    os.makedirs(dest_dir, exist_ok=True)
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]
    ext = ".png" if ".png" in url.lower() else ".jpg"
    filename = f"{digest}{ext}"
    local_path = os.path.join(dest_dir, filename)
    web_url = f"/cache/{subdir}/{filename}"

    if os.path.exists(local_path) and os.path.getsize(local_path) > 0:
        return web_url, local_path

    try:
        r = requests.get(url, timeout=15)
        if r.ok and r.content:
            with open(local_path, "wb") as f:
                f.write(r.content)
            return web_url, local_path
    except Exception as exc:
        log.warning(f"Failed caching image {url}: {exc}")

    return url, ""


class CautioClient:
    """High-level interface to ind-1.cautio.ai & ind-1.api.cautio.ai."""

    def status(self) -> dict:
        try:
            return worker.submit(lambda w: w.cautio_status(), timeout=20.0)
        except Exception as exc:
            return {"connected": False, "state": "error", "error": str(exc)}

    def open_login(self, username: str = "", password: str = "") -> dict:
        u = username or ConfigStore.MONITORING_USERNAME
        p = password or ConfigStore.MONITORING_PASSWORD
        return worker.submit(lambda w: w.cautio_open_login(u, p), timeout=45.0)

    def list_organisations(self, query: str = "") -> dict:
        params = {"include_descendants": "true", "limit": 1000, "page": 1}
        if query:
            params["query"] = query
        res = worker.submit(lambda w: w.cautio_api("GET", "/v2/organisations", params=params), timeout=25.0)
        if not res.get("ok"):
            return res
        items = (res.get("data") or {}).get("data", {}).get("items") or (res.get("data") or {}).get("items") or []
        return {"ok": True, "items": items}

    def get_org_live_status(self, org_id: str) -> dict:
        """
        Fetches vehicle counts (Running, Idle, Stopped, Offline, Low network)
        via Live Tracking UI / API so counts match the Cautio Live Tracking panel exactly.
        """
        clean_id = _clean_org_id(org_id)
        org_filter = _org_filter_param(org_id)

        # Batch fetch: full vehicle list + India viewport in-bounds (zoom 5) + safe wider viewport fallback
        india_bounds = {
            "viewport": {
                "vertices": [
                    {"latitude": 5.0, "longitude": 65.0},
                    {"latitude": 38.0, "longitude": 65.0},
                    {"latitude": 38.0, "longitude": 99.0},
                    {"latitude": 5.0, "longitude": 99.0},
                    {"latitude": 5.0, "longitude": 65.0},
                ]
            },
            "zoom": 5,
            "organisations": [{"id": clean_id, "is_directly_assigned": org_filter.endswith(":1")}],
        }
        batch = worker.submit(
            lambda w: w.cautio_api_batch([
                {"method": "GET", "path": f"/v2/organisations/{clean_id}/vehicles", "params": {"entity_type": 0, "limit": 1000, "organisations": org_filter}},
                {"method": "POST", "path": f"/v2/organisations/{clean_id}/vehicles/in-bounds", "params": {"entity_type": 0}, "body": india_bounds},
            ]),
            timeout=30.0,
        )
        veh_res, map_res = batch[0], batch[1]

        if not veh_res.get("ok"):
            veh_res = worker.submit(
                lambda w: w.cautio_api("GET", f"/v2/organisations/{clean_id}/vehicles", params={"entity_type": 1, "limit": 1000, "organisations": org_filter}),
                timeout=25.0,
            )

        vehicles_raw = []
        if veh_res.get("ok"):
            vehicles_raw = ((veh_res.get("data") or {}).get("data") or {}).get("items") or []

        def _tally_markers(m_res):
            c = {"running": 0, "idle": 0, "stopped": 0, "offline": 0, "low_network": 0}
            if not m_res.get("ok"):
                return c
            m_data = ((m_res.get("data") or {}).get("data") or {})
            for marker in m_data.get("items") or []:
                if marker.get("type") == "cluster" and marker.get("cluster", {}).get("stats"):
                    st = marker["cluster"]["stats"]
                    c["running"] += st.get("moving", 0)
                    c["idle"] += st.get("idle", 0)
                    c["stopped"] += st.get("stopped", 0)
                    c["offline"] += st.get("offline", 0)
                elif marker.get("type") == "vehicle":
                    state_num = (marker.get("vehicle", {}).get("status") or {}).get("state")
                    if state_num == 0:
                        c["running"] += 1
                    elif state_num == 1:
                        c["idle"] += 1
                    elif state_num == 2:
                        c["stopped"] += 1
                    elif state_num == 3:
                        c["offline"] += 1
                    elif state_num == 4:
                        c["low_network"] += 1
            return c

        counts = _tally_markers(map_res)
        if not map_res.get("ok"):
            log.warning(f"in-bounds failed ({map_res.get('status')}): {map_res.get('data')}")

        # Wider global viewport fallback if vehicles exist outside India bounds
        if len(vehicles_raw) > 0 and sum(counts.values()) == 0:
            global_bounds = {
                "viewport": {
                    "vertices": [
                        {"latitude": -60.0, "longitude": -170.0},
                        {"latitude": 70.0, "longitude": -170.0},
                        {"latitude": 70.0, "longitude": 170.0},
                        {"latitude": -60.0, "longitude": 170.0},
                        {"latitude": -60.0, "longitude": -170.0},
                    ]
                },
                "zoom": 3,
                "organisations": [{"id": clean_id, "is_directly_assigned": org_filter.endswith(":1")}],
            }
            map_res2 = worker.submit(
                lambda w: w.cautio_api("POST", f"/v2/organisations/{clean_id}/vehicles/in-bounds", params={"entity_type": 0}, body=global_bounds),
                timeout=25.0,
            )
            counts = _tally_markers(map_res2)

        log.info(f"org={clean_id} map_counts={counts} veh_count={len(vehicles_raw)}")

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

    def get_org_alerts(self, org_id: str, past_hours: int | None = 2, has_media: bool = True, alert_types: list[int] | None = None, unacknowledged_only: bool = False) -> dict:
        clean_id = _clean_org_id(org_id)
        params = {
            "limit": 100,
            "page": 1,
            "organisations": _org_filter_param(org_id),
            "alert_validity": "true",
        }
        if past_hours is not None and past_hours > 0:
            params["last_n_hours"] = past_hours
        if has_media:
            params["has_media"] = "true"
        wanted_types = [int(x) for x in alert_types] if alert_types else []
        if wanted_types:
            # Cautio API uses repeated query keys (alert_types=4&alert_types=5), NOT comma-joined strings
            params["alert_types"] = wanted_types
        if unacknowledged_only:
            # Cautio AI Web uses acknowledgement_filter=3 for unacknowledged alerts
            params["acknowledgement_filter"] = 3

        res = worker.submit(lambda w: w.cautio_api("GET", f"/v2/organisations/{clean_id}/alerts", params=params), timeout=30.0)
        if not res.get("ok"):
            log.warning(f"alerts fetch failed ({res.get('status')}): {res.get('data')}")
            return res

        items = ((res.get("data") or {}).get("data") or {}).get("items") or []
        if wanted_types:
            allowed = set(wanted_types)
            items = [it for it in items if it.get("type") in allowed]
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
        detail_results = worker.submit(lambda w: w.cautio_api_batch(detail_calls), timeout=40.0) if detail_calls else []

        import urllib.parse
        hydrated = []
        for idx, item in enumerate(items):
            a_id = item.get("id")
            a_type = item.get("type")
            label, tmpl_key, is_fatigue = ALERT_TYPE_LABELS.get(a_type, (f"Alert #{a_type}", "generic", False))
            det = detail_results[idx] if idx < len(detail_results) else {}
            det_data = ((det.get("data") or {}).get("data") or {}) if det.get("ok") else {}
            raw_imgs = det_data.get("image_urls") or []
            proxy_imgs = [
                u if u.startswith("/cache/") else f"/api/image?url={urllib.parse.quote(u, safe='')}"
                for u in raw_imgs if u
            ]

            hydrated.append({
                "id": a_id,
                "device_number": item.get("device_number"),
                "alert_type": a_type,
                "template_key": tmpl_key,
                "alert_label": label,
                "category": f"Category {item.get('category', '')}",
                "vehicle_number": det_data.get("vehicle_number") or item.get("vehicle_number") or "Unknown",
                "location": det_data.get("incident_location") or item.get("location") or "Location unavailable",
                "incident_time": _format_ts(det_data.get("incident_time") or item.get("timestamp")),
                "speed": f"{(det_data.get('metadata') or item.get('metadata') or {}).get('speed', '—')} km/hr",
                "driver_name": (det_data.get("driver_details") or item.get("driver_details") or {}).get("name") or "Unavailable",
                "image_urls": proxy_imgs,
                "video_urls": det_data.get("video_urls") or [],
                "is_fatigue": is_fatigue,
                "acknowledged": bool(item.get("acknowledgement") and item["acknowledgement"].get("at")),
            })

        return {"ok": True, "items": hydrated}

    def capture_vehicle_snapshots(self, org_id: str, vehicles: list[dict], channel: str = "ADAS", max_vehicles: int = 6, mode: str = "live") -> dict:
        """Captures one composite Snapshot View (or offline Vehicle Status) screenshot, falling back to device snapshot API."""
        clean_id = _clean_org_id(org_id)
        snap_dir = os.path.join(CACHE_DIR, "snapshots", clean_id)
        os.makedirs(snap_dir, exist_ok=True)
        clean_mode = (mode or "live").strip().lower()

        # Primary: capture live Cautio Snapshot View / Offline Status screenshot
        live_res = worker.submit(
            lambda w: w.cautio_snapshot_view_capture(clean_id, channel=channel, max_vehicles=max_vehicles, mode=clean_mode),
            timeout=70.0,
        )
        if live_res and live_res.get("ok") and live_res.get("composite"):
            return live_res
        if clean_mode in ("offline", "offline_list") or (live_res and live_res.get("reason") == "cameras_still_connecting"):
            return live_res if isinstance(live_res, dict) else {"ok": False, "error": "Status capture failed."}

        captured = []

        for veh in vehicles[:max_vehicles]:
            plate = veh.get("plate_number", "Vehicle")
            for dev in veh.get("devices") or []:
                dev_id = dev.get("id")
                if not dev_id:
                    continue
                channels = dev.get("channels") or [{"index": 1, "name": "Ch 1"}, {"index": 2, "name": "Ch 2"}]
                for ch in channels:
                    ch_idx = ch.get("index", 1)
                    ch_name = ch.get("name", f"Ch {ch_idx}")
                    res = worker.submit(
                        lambda w: w.cautio_api(
                            "POST",
                            f"/v2/organisations/{clean_id}/devices/{dev_id}/snapshot",
                            params={"channel_id": ch_idx, "num_shots": 1, "resolution": 2, "quality": 1, "purpose": "snapshot"},
                        ),
                        timeout=25.0,
                    )
                    if res.get("ok"):
                        body = res.get("data") or {}
                        payload = body.get("data") if isinstance(body.get("data"), dict) else body
                        img_url = payload.get("image_url") or payload.get("url") or ""
                        b64 = payload.get("image") or payload.get("base64") or ""
                        if img_url:
                            web_u, local_p = cache_remote_image(img_url, subdir=f"snapshots/{clean_id}")
                            captured.append({
                                "vehicle_number": plate,
                                "channel": ch_name,
                                "image_url": web_u,
                                "local_path": local_p,
                                "captured_at": time.strftime("%H:%M:%S"),
                            })
                        elif b64:
                            raw = base64.b64decode(b64.split(",")[-1])
                            fname = f"{plate}_{ch_idx}_{int(time.time())}.jpg"
                            fpath = os.path.join(snap_dir, fname)
                            with open(fpath, "wb") as f:
                                f.write(raw)
                            captured.append({
                                "vehicle_number": plate,
                                "channel": ch_name,
                                "image_url": f"/cache/snapshots/{clean_id}/{fname}",
                                "local_path": fpath,
                                "captured_at": time.strftime("%H:%M:%S"),
                            })

        if captured:
            return {"ok": True, "source": "snapshot_api", "items": captured}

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
