"""
Cautio Fleet Command — Demo / Sandbox Dataset
Mirrors the exact structure of Cautio CRM, Cautio AI Monitoring, and Snapshot View
so the entire workflow can be visually tested safely before connecting live credentials.
"""

import os
from PIL import Image, ImageDraw, ImageFont
from src.config import CACHE_DIR

DEMO_IMG_DIR = os.path.join(CACHE_DIR, "demo")


def _ensure_demo_image(filename: str, title: str, subtitle: str, badge: str, accent=(34, 197, 94)):
    os.makedirs(DEMO_IMG_DIR, exist_ok=True)
    path = os.path.join(DEMO_IMG_DIR, filename)
    if os.path.exists(path):
        return f"/cache/demo/{filename}", path

    w, h = 760, 440
    img = Image.new("RGB", (w, h), (18, 22, 28))
    draw = ImageDraw.Draw(img)

    # Simulated dashcam cabin IR gradient/grid
    for y in range(0, h, 22):
        draw.line([(0, y), (w, y)], fill=(26, 32, 40), width=1)
    for x in range(0, w, 38):
        draw.line([(x, 0), (x, h)], fill=(24, 29, 36), width=1)

    # Cabin silhouette / windshield frame
    draw.rectangle([(36, 56), (w - 36, h - 56)], outline=(52, 63, 76), width=2)
    draw.ellipse([(270, 120), (490, 340)], outline=(75, 90, 108), width=3)
    draw.ellipse([(335, 145), (425, 235)], fill=(45, 55, 68), outline=accent, width=3)
    draw.arc([(295, 240), (465, 390)], start=180, end=360, fill=(65, 78, 94), width=4)

    # Top-left HUD overlay (like dashcam timestamp bar)
    draw.rectangle([(0, 0), (w, 38)], fill=(10, 12, 16))
    draw.rectangle([(16, 8), (150, 30)], fill=accent)
    draw.text((24, 12), badge[:18], fill=(10, 12, 16))
    draw.text((170, 12), "CAM-02 DMS | IR ACTIVE | 2026-11-30 21:30:14", fill=(239, 68, 68))

    # Bottom info bar
    draw.rectangle([(0, h - 48), (w, h)], fill=(10, 12, 16))
    draw.text((18, h - 38), title, fill=(243, 244, 246))
    draw.text((18, h - 18), subtitle, fill=(156, 163, 175))

    img.save(path, format="PNG")
    return f"/cache/demo/{filename}", path


def build_demo_dataset():
    """Creates sample frames on disk and returns CRM clients + org telemetry + alerts."""
    img_call, _ = _ensure_demo_image(
        "demo_phone_call.png",
        "Vehicle: MH31FC3376 | Phone Call Detected",
        "NH548CC, Amdapur, Buldhana, Maharashtra | Speed: 7.1 km/hr",
        "PHONE CALL",
        accent=(245, 158, 11),
    )
    img_smoking, _ = _ensure_demo_image(
        "demo_smoking.png",
        "Vehicle: MH31FC8856 | Smoking Detected",
        "NH53, Jalgaon, Maharashtra | Speed: 54.2 km/hr",
        "SMOKING",
        accent=(239, 68, 68),
    )
    img_fatigue, _ = _ensure_demo_image(
        "demo_fatigue.png",
        "Vehicle: MH31FC9073 | Fatigued Driving (Drowsiness)",
        "NH53, Amravati, Maharashtra | Speed: 62.0 km/hr",
        "FATIGUE",
        accent=(168, 85, 247),
    )
    img_misaligned, _ = _ensure_demo_image(
        "demo_misaligned.png",
        "Vehicle: MH31FC5706 | Driver View Obstructed / Tilted",
        "NH53, Nagpur Highway | Speed: 48.5 km/hr",
        "CHECK ALIGNMENT",
        accent=(59, 130, 246),
    )
    img_snap_dms, _ = _ensure_demo_image(
        "demo_snap_dms.png",
        "Snapshot: MH12AB4411 | Channel 2 (DMS)",
        "Live Camera Snapshot Verified",
        "DMS SNAPSHOT",
        accent=(34, 197, 94),
    )
    img_snap_adas, _ = _ensure_demo_image(
        "demo_snap_adas.png",
        "Snapshot: MH12AB4411 | Channel 1 (ADAS)",
        "Live Road Camera Snapshot Verified",
        "ADAS SNAPSHOT",
        accent=(34, 197, 94),
    )
    img_snap_pass, _ = _ensure_demo_image(
        "demo_snap_pass.png",
        "Snapshot: MH12CD9012 | Channel 3 (Passenger)",
        "Live Passenger Camera Snapshot Verified",
        "PASSENGER SNAP",
        accent=(34, 197, 94),
    )

    clients = [
        {
            "client": "BABA travels",
            "vehicleCount": 20,
            "urgency": "yellow",
            "lastUpdated": "05:21 pm · Naveen",
            "status": "",
            "note": "Check phone call repeaters on Nagpur route",
        },
        {
            "client": "EZY FLEET",
            "vehicleCount": 5,
            "urgency": "orange",
            "lastUpdated": "03:42 pm · Afzal",
            "status": "",
            "note": "",
        },
        {
            "client": "Vaishali Travels",
            "vehicleCount": 6,
            "urgency": "yellow",
            "lastUpdated": "05:18 pm · HARI",
            "status": "",
            "note": "",
        },
        {
            "client": "Krishna Travels Latur",
            "vehicleCount": 2,
            "urgency": "red",
            "lastUpdated": "Yesterday · Afzal",
            "status": "",
            "note": "Demo unmapped client — test the lookup picker!",
        },
        {
            "client": "PSS Transport",
            "vehicleCount": 9,
            "urgency": "green",
            "lastUpdated": "09:10 pm · Yunus",
            "status": "No Misalignment",
            "liveVehicles": "7",
            "alertCount": "2",
            "fatigue": "No",
            "note": "",
        },
    ]

    orgs = [
        {"id": "019d6d54-3752-76cd-9671-5fdd23584e1d", "display_name": "BABA travels", "vehicle_count": 20},
        {"id": "demo-org-ezy", "display_name": "EZY FLEET", "vehicle_count": 5},
        {"id": "demo-org-vaishali", "display_name": "Vaishali Travels", "vehicle_count": 6},
        {"id": "demo-org-krishna-lat", "display_name": "Krishna Travels (Latur)", "vehicle_count": 2},
        {"id": "demo-org-pss", "display_name": "PSS Transport", "vehicle_count": 9},
    ]

    status_by_org = {
        "019d6d54-3752-76cd-9671-5fdd23584e1d": {
            "total": 20, "running": 7, "idle": 10, "stopped": 0, "offline": 3, "low_network": 0,
            "live": 17, "all_offline": False,
            "vehicles": [
                {"id": "v1", "plate_number": "MH31FC3376", "state": "running", "device_id": "d1", "channels": [{"index": 1, "name": "ADAS"}, {"index": 2, "name": "DMS"}, {"index": 3, "name": "Passenger"}]},
                {"id": "v2", "plate_number": "MH31FC8856", "state": "running", "device_id": "d2", "channels": [{"index": 1, "name": "ADAS"}, {"index": 2, "name": "DMS"}]},
                {"id": "v3", "plate_number": "MH31FC9073", "state": "idle", "device_id": "d3", "channels": [{"index": 1, "name": "ADAS"}, {"index": 2, "name": "DMS"}]},
                {"id": "v4", "plate_number": "MH31FC5706", "state": "running", "device_id": "d4", "channels": [{"index": 1, "name": "ADAS"}, {"index": 2, "name": "DMS"}]},
            ],
        },
        "demo-org-ezy": {
            "total": 5, "running": 0, "idle": 0, "stopped": 0, "offline": 5, "low_network": 0,
            "live": 0, "all_offline": True,
            "vehicles": [],
        },
        "demo-org-vaishali": {
            "total": 6, "running": 4, "idle": 1, "stopped": 0, "offline": 1, "low_network": 0,
            "live": 5, "all_offline": False,
            "vehicles": [
                {"id": "vv1", "plate_number": "MH12AB4411", "state": "running", "device_id": "dv1", "channels": [{"index": 1, "name": "ADAS"}, {"index": 2, "name": "DMS"}]},
                {"id": "vv2", "plate_number": "MH12CD9012", "state": "idle", "device_id": "dv2", "channels": [{"index": 1, "name": "ADAS"}, {"index": 2, "name": "DMS"}, {"index": 3, "name": "Passenger"}]},
            ],
        },
        "demo-org-krishna-lat": {
            "total": 2, "running": 2, "idle": 0, "stopped": 0, "offline": 0, "low_network": 0,
            "live": 2, "all_offline": False,
            "vehicles": [
                {"id": "vk1", "plate_number": "MH24KL1100", "state": "running", "device_id": "dk1", "channels": [{"index": 1, "name": "ADAS"}, {"index": 2, "name": "DMS"}]},
            ],
        },
    }

    alerts_by_org = {
        "019d6d54-3752-76cd-9671-5fdd23584e1d": [
            {
                "id": "demo_alt_1",
                "alert_type": 5,
                "template_key": "phone_call",
                "alert_label": "Phone Call",
                "category": "Trip Compliance Alert",
                "vehicle_number": "MH31FC3376",
                "location": "NH548CC, Amdapur, Buldhana, Maharashtra",
                "incident_time": "30 Nov 26, 09:30 PM",
                "speed": "7.1 km/hr",
                "driver_name": "Unavailable",
                "image_urls": [img_call, img_misaligned],
                "video_urls": [],
                "is_fatigue": False,
                "acknowledged": False,
            },
            {
                "id": "demo_alt_2",
                "alert_type": 6,
                "template_key": "smoking",
                "alert_label": "Smoking",
                "category": "Driver Safety Alert",
                "vehicle_number": "MH31FC8856",
                "location": "NH53, Jalgaon, Maharashtra",
                "incident_time": "30 Nov 26, 09:23 PM",
                "speed": "54.2 km/hr",
                "driver_name": "Ramesh Patil",
                "image_urls": [img_smoking],
                "video_urls": [],
                "is_fatigue": False,
                "acknowledged": False,
            },
            {
                "id": "demo_alt_3",
                "alert_type": 4,
                "template_key": "fatigue",
                "alert_label": "Fatigued Driving",
                "category": "Driver Safety Alert",
                "vehicle_number": "MH31FC9073",
                "location": "NH53, Amravati, Maharashtra",
                "incident_time": "30 Nov 26, 09:16 PM",
                "speed": "62.0 km/hr",
                "driver_name": "Suresh Kale",
                "image_urls": [img_fatigue],
                "video_urls": [],
                "is_fatigue": True,
                "acknowledged": False,
            },
            {
                "id": "demo_alt_4",
                "alert_type": 5,
                "template_key": "phone_call",
                "alert_label": "Phone Call",
                "category": "Trip Compliance Alert",
                "vehicle_number": "MH31FC5706",
                "location": "NH53, Wardha Expressway, Maharashtra",
                "incident_time": "30 Nov 26, 09:05 PM",
                "speed": "48.5 km/hr",
                "driver_name": "Unavailable",
                "image_urls": [img_misaligned],
                "video_urls": [],
                "is_fatigue": False,
                "acknowledged": False,
            },
        ],
        "demo-org-ezy": [],
        "demo-org-vaishali": [],
        "demo-org-krishna-lat": [
            {
                "id": "demo_alt_k1",
                "alert_type": 4,
                "template_key": "fatigue",
                "alert_label": "Fatigued Driving",
                "category": "Driver Safety Alert",
                "vehicle_number": "MH24KL1100",
                "location": "NH361, Latur Bypass, Maharashtra",
                "incident_time": "30 Nov 26, 09:12 PM",
                "speed": "58.0 km/hr",
                "driver_name": "Vikram Jadhav",
                "image_urls": [img_fatigue],
                "video_urls": [],
                "is_fatigue": True,
                "acknowledged": False,
            }
        ],
    }

    snapshots_by_org = {
        "demo-org-vaishali": [
            {"vehicle_number": "MH12AB4411", "channel": "ADAS (Ch 1)", "image_url": img_snap_adas, "captured_at": "21:35:02"},
            {"vehicle_number": "MH12AB4411", "channel": "DMS (Ch 2)", "image_url": img_snap_dms, "captured_at": "21:35:04"},
            {"vehicle_number": "MH12CD9012", "channel": "ADAS (Ch 1)", "image_url": img_snap_adas, "captured_at": "21:35:06"},
            {"vehicle_number": "MH12CD9012", "channel": "DMS (Ch 2)", "image_url": img_snap_dms, "captured_at": "21:35:07"},
            {"vehicle_number": "MH12CD9012", "channel": "Passenger (Ch 3)", "image_url": img_snap_pass, "captured_at": "21:35:09"},
            {"vehicle_number": "MH12CD9012", "channel": "Rear (Ch 4)", "image_url": img_snap_adas, "captured_at": "21:35:10"},
        ]
    }

    return {
        "slot": 21,
        "clients": clients,
        "orgs": orgs,
        "status_by_org": status_by_org,
        "alerts_by_org": alerts_by_org,
        "snapshots_by_org": snapshots_by_org,
    }
