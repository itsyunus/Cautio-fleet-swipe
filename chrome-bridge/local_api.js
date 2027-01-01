// Standalone Chrome-storage & Cautio-tab API handler (zero local Python backend required)

const DEFAULT_SETTINGS = {
  dry_run: true,
  data_source: "live",
  post_mode: "instant",
  whatsapp_mode: "auto",
  wa_confirm_mode: true,
  past_hours: 2,
  has_attachments: true,
  unacknowledged_only: false,
  acknowledge_on_post: false,
  default_alert_types: [4, 5, 6],
};

const DEFAULT_MESSAGES = {
  default_mention: "*@Team*",
  alert_messages: {
    phone_call: "Vehicle no- {vehicle} {mention}  -We noticed some phone activity from the driver’s end. Kindly ask them to avoid during the trip",
    phone_call_gentle: "Vehicle no- {vehicle} {mention} Gentle reminder: The driver's on a call while driving. Requesting you to address this immediately.",
    phone_call_activity: "Vehicle no- {vehicle} {mention} We noticed some phone activity from the driver's end. Kindly ask them to avoid calls during the trip.",
    phone_call_caution: "Vehicle no- {vehicle} {mention} Caution: The driver is using a mobile while driving. Please follow up and take necessary action.",
    smoking: "Vehicle no- {vehicle} {mention} Smoking detected while driving. Kindly take necessary action.",
    smoking_inside: "Vehicle no- {vehicle} {mention} The driver was smoking inside the vehicle. Kindly have this addressed.",
    fatigue: "{mention} Vehicle no- {vehicle} Drowsiness detected - kindly ask the driver to take a short break if needed.",
    fatigue_hp_drowsy: "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: Drowsiness detected - kindly ask the driver to take a short break if needed.",
    fatigue_hp_signs: "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: The driver is showing signs of fatigue. Please follow up and take necessary action.",
    fatigue_hp_sleepy: "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: Looks like the driver might be sleepy. Request you to step in and ensure safe driving continues.",
    fatigue_hp_fit: "🚨 High Priority Alert: {vehicle} {mention} - Looks like the driver is feeling drowsy. Please check in and ensure they're fit to drive.",
    fatigue_hp_alertness: "🚨 High Priority Alert: {vehicle} {mention} - Hi, your driver seems to be sleepy. Please reach out and ensure their safety and alertness.",
    distracted: "Vehicle no- {vehicle} {mention} Distracted driving detected near {location}. Please caution the driver.",
    distracted_alert: "Vehicle no- {vehicle} {mention} Alert: Driver distraction detected. Kindly address the same.",
    distracted_not_focused: "Vehicle no- {vehicle} {mention} Alert: Driver not focused on the road.",
    distracted_appears: "Vehicle no- {vehicle} {mention} The driver appears distracted while driving. Kindly have this addressed.",
    seatbelt: "Vehicle no- {vehicle} {mention} Seatbelt not detected. Kindly remind the driver to fasten their seatbelt.",
    seatbelt_safety: "Vehicle no- {vehicle} {mention} Seatbelt alert: The driver is not wearing a seatbelt. Please ensure it's secured for their safety.",
    seatbelt_fasten: "Vehicle no- {vehicle} {mention} Could you please ask the driver to fasten their seatbelt? It's currently showing as unfastened.",
    driver_missing: "Vehicle no- {vehicle} {mention} Driver not detected in driver seat at {time}. Kindly check the driver view camera and ensure driver presence.",
    overspeeding: "Vehicle no- {vehicle} {mention} Alert: Overspeeding detected at {speed} km/hr near {location}. Please alert the driver.",
    overspeeding_hp_speeding: "🚨 High Priority Alert: {vehicle} {mention} Speeding Alert: Vehicle is overspeeding at {speed}",
    overspeeding_hp_detected: "🚨 High Priority Alert: {vehicle} {mention} Alert: Overspeeding detected at speed of {speed}",
    overspeeding_hp_limit: "🚨 High Priority Alert: {vehicle} {mention} Vehicle is overspeeding above permitted limit ({speed})",
    fog_low_visibility: "Vehicle no- {vehicle} {mention} 🚨 High Priority Alert: Low visibility due to Fog. Please call the driver and suggest him to drive slow to ensure safety & alertness.",
    combo_seatbelt_phone: "Vehicle no- {vehicle} {mention} Safety Reminder: The Driver is not wearing a seatbelt and using the phone while driving. Kindly intervene and ensure both actions are corrected immediately.",
    combo_distracted_phone: "Vehicle no- {vehicle} {mention} Alert: Driver distraction detected - the driver's on a call while driving. Requesting you to address this immediately.",
    combo_distracted_seatbelt: "Vehicle no- {vehicle} {mention} Alert: The driver is not focused on the road and is not wearing a seatbelt. Kindly instruct the driver to fasten the seatbelt immediately and stay attentive.",
    combo_fatigue_phone: "Vehicle no- {vehicle} {mention} Driver fatigue and phone usage detected. Kindly follow up with the driver and take necessary action to ensure safe driving.",
    camera_misalignment: "Vehicle no- {vehicle} {mention} The driver view camera is misaligned. Kindly adjust the driver-facing view at earliest.",
    camera_misaligned_driver_angle: "Vehicle no- {vehicle} {mention} Slight issue - the camera facing the driver is off-angle. Please get this corrected at the earliest.",
    camera_misaligned_driver_check: "Vehicle no- {vehicle} {mention} Looks like the camera angle isn't right. Kindly adjust the driver-facing view as soon as possible.",
    camera_misaligned_driver_not_set: "Vehicle no- {vehicle} {mention} The driver's camera isn't set correctly. Please check and get the angle adjusted.",
    camera_misaligned_front: "Vehicle no- {vehicle} {mention} The front road view camera is misaligned. Kindly adjust the road-facing view at earliest.",
    camera_misaligned_front_alert: "Vehicle no- {vehicle} {mention} Alert: Misaligned front camera. Kindly fix it at the earliest.",
    camera_misaligned_front_realign: "Vehicle no- {vehicle} {mention} Alert: The front road view camera needs realignment. Please fix it.",
    camera_misaligned_passenger: "Vehicle no- {vehicle} {mention} The passenger view camera is misaligned. Kindly adjust the passenger-facing view at earliest.",
    camera_misaligned_passenger_alert: "Vehicle no- {vehicle} {mention} Alert: Misaligned passenger view camera. Kindly fix it at the earliest.",
    camera_misaligned_rear: "Vehicle no- {vehicle} {mention} Alert: Misaligned rear view camera. Kindly fix it at the earliest.",
    camera_misaligned_rear_asap: "Vehicle no- {vehicle} {mention} The rear road view camera is misaligned. Please rectify this asap.",
    camera_misaligned_both_dms_front: "Vehicle no- {vehicle} {mention} Both the front road-view and driver-facing cameras are misaligned. Kindly get them corrected immediately.",
    camera_misaligned_both_dms_rear: "Vehicle no- {vehicle} {mention} Both the rear-road view and driver-facing cameras are misaligned. Kindly get them corrected immediately.",
    camera_misaligned_both_dms_passenger: "Vehicle no- {vehicle} {mention} Both the passenger view and driver-facing cameras are misaligned. Kindly get them corrected immediately.",
    tried_call_misalign_dms: "{mention} Hi team, tried connecting with you. Kindly note that the camera facing the driver is misaligned for {vehicle}, please adjust the same immediately.",
    tried_call_misalign_front: "{mention} Hi team, tried connecting with you. Please note the front road-view camera is misaligned for {vehicle}, please adjust the same immediately.",
    tried_call_misalign_adas: "{mention} Hi team, tried connecting with you. Please note the rear-road view camera is misaligned for {vehicle}, please adjust the same immediately.",
    tried_call_misalign_passenger: "{mention} Hi team, tried connecting with you. Please note the passenger-view camera is misaligned for {vehicle}, please adjust the same immediately.",
    camera_blurred_driver: "Vehicle no- {vehicle} {mention} Driver view visibility is poor due to a blurred lens. Kindly clean it.",
    camera_blurred_driver_wipe: "Vehicle no- {vehicle} {mention} Kindly wipe the driver view camera as the visibility is unclear.",
    camera_blurred_driver_film: "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the driver view camera lens as the visibility is unclear.",
    camera_blurred_driver_garland: "Vehicle no- {vehicle} {mention} Kindly remove the garland from the driver view camera lens as the visibility is unclear.",
    camera_blurred_front: "Vehicle no- {vehicle} {mention} Front road view visibility is poor due to a blurred lens. Kindly clean it.",
    camera_blurred_front_wipe: "Vehicle no- {vehicle} {mention} Kindly wipe the front road camera as the visibility is unclear.",
    camera_blurred_front_film: "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the front road view camera lens as the visibility is unclear.",
    camera_blurred_front_garland: "Vehicle no- {vehicle} {mention} Kindly remove the garland from the front road view camera lens as the visibility is unclear.",
    camera_blurred_passenger: "Vehicle no- {vehicle} {mention} Passenger view visibility is poor due to a blurred lens. Kindly clean it.",
    camera_blurred_passenger_wipe: "Vehicle no- {vehicle} {mention} Kindly wipe the passenger camera as the visibility is unclear.",
    camera_blurred_passenger_film: "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the passenger view camera lens as the visibility is unclear.",
    camera_blurred_passenger_garland: "Vehicle no- {vehicle} {mention} Kindly remove the garland from the passenger view camera lens as the visibility is unclear.",
    camera_blurred_rear: "Vehicle no- {vehicle} {mention} Rear view visibility is poor due to a blurred lens. Kindly clean it.",
    camera_blurred_rear_wipe: "Vehicle no- {vehicle} {mention} Kindly wipe the rear camera as the visibility is unclear.",
    camera_blurred_rear_film: "Vehicle no- {vehicle} {mention} Kindly remove the plastic film from the rear view camera lens as the visibility is unclear.",
    camera_blurred_rear_garland: "Vehicle no- {vehicle} {mention} Kindly remove the garland from the rear view camera lens as the visibility is unclear.",
    camera_blocked_driver: "Vehicle no- {vehicle} {mention} Alert: Blocked driver camera view. Kindly resolve the same.",
    camera_blocked_driver_fix: "Vehicle no- {vehicle} {mention} Alert: Driver camera view is blocked. Please fix it.",
    camera_blocked_driver_phone: "Vehicle no- {vehicle} {mention} Blocked driver camera view and mobile phone usage detected. Kindly follow up and take necessary action.",
    camera_blocked_front: "Vehicle no- {vehicle} {mention} Alert: Front road view is blocked. Please fix it.",
    camera_blocked_passenger: "Vehicle no- {vehicle} {mention} Alert: Blocked passenger camera view. Kindly resolve the same.",
    camera_blocked_rear: "Vehicle no- {vehicle} {mention} Alert: Rear view camera is blocked. Please fix it.",
    generic: "Vehicle no- {vehicle} {mention} {alert_label} detected at {time} near {location}.",
  },
  status_messages: {
    all_offline: "{mention} Fleet update: All {total} vehicles are currently offline.",
    all_clear: "*@TEAM* Fleet update: {live} Vehicles are active and the cameras are properly aligned at {time}.",
    alerts_summary: "*@TEAM* Fleet update: {live} Vehicles are active and the cameras are properly aligned at {time}.",
    vehicle_active_aligned: "Vehicle no- {vehicle} {mention} Fleet update: Vehicle is active and the camera is functioning correctly.",
    vehicle_online_position: "Vehicle no- {vehicle} {mention} Update: Vehicle is online and camera is in proper position.",
    offline_call_not_responding: "{mention} We have *tried calling you multiple times* regarding vehicle *{vehicle}*, as its *device is offline*. *Please acknowledge* and share the vehicle status at the earliest.",
    customer_query_clarification: "Dear Customer, thank you for reaching out to Cautio Command Centre. We are looking into your footage request. Kindly share the vehicle number/ID, exact incident date and time (with approximate time window), location, and a brief description of the incident to help us retrieve the relevant footage. We will keep you updated on the progress. Thank you for your cooperation.",
  },
};

const ALERT_TYPE_LABELS = {
  0: ["Forward Collision", "generic", false],
  1: ["Lane Departure", "generic", false],
  2: ["Too Close Distance", "generic", false],
  3: ["Pedestrian Collision", "generic", false],
  4: ["Fatigued Driving", "fatigue", true],
  5: ["Phone Call", "phone_call", false],
  6: ["Smoking", "smoking", false],
  7: ["Distracted Driving", "distracted", false],
  8: ["No Seatbelt", "seatbelt", false],
  9: ["Driver Not Detected", "driver_missing", false],
  10: ["Automatic Capture", "generic", false],
  11: ["Overspeeding", "overspeeding", false],
  12: ["Refuelling Detected", "generic", false],
  13: ["Fuel Theft Suspected", "generic", false],
  14: ["Unusual Fuel Loss", "generic", false],
  15: ["Fuel Sensor Anomaly", "generic", false],
  16: ["SOS", "generic", false],
  35: ["Trip Deviation", "generic", false],
};

function ensureStorage() {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
    throw new Error("Extension storage unavailable — reload Cautio Bridge (v1.5.0+) in chrome://extensions.");
  }
  return chrome.storage.local;
}

function storageGet(keys) {
  const store = ensureStorage();
  return new Promise((resolve, reject) => {
    store.get(keys, (res) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(res || {});
    });
  });
}

function storageSet(obj) {
  const store = ensureStorage();
  return new Promise((resolve, reject) => {
    store.set(obj, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

async function getSettings() {
  const { cautio_settings } = await storageGet(["cautio_settings"]);
  return { ...DEFAULT_SETTINGS, ...(cautio_settings || {}) };
}

async function updateSettings(patch) {
  const cur = await getSettings();
  const next = { ...cur, ...(patch || {}) };
  await storageSet({ cautio_settings: next });
  return next;
}

const CLOUD_STORE_BASE = "https://cautio-fleet-swipe.vercel.app/api/cloud-store";
let _cloudClientsHydrated = false;
let _cloudTemplatesHydrated = false;

async function cloudGet(key) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(`${CLOUD_STORE_BASE}?key=${encodeURIComponent(key)}`, {
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!r.ok) return null;
      const j = await r.json();
      return j && j.ok ? j.data : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function cloudSet(key, data) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      await fetch(`${CLOUD_STORE_BASE}?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {}
}

async function getClientsMap() {
  const { cautio_clients } = await storageGet(["cautio_clients"]);
  const local = cautio_clients || {};
  if (!_cloudClientsHydrated || Object.keys(local).length === 0) {
    const remote = await cloudGet("clients");
    if (remote && typeof remote === "object") {
      _cloudClientsHydrated = true;
      if (Object.keys(remote).length > 0) {
        const merged = { ...remote, ...local };
        await storageSet({ cautio_clients: merged });
        return merged;
      }
    }
  }
  return local;
}

async function upsertClientMap(crmName, mapping) {
  const key = String(crmName || "").trim();
  if (!key) throw new Error("crm_name is required");
  const clients = await getClientsMap();
  const cleanOrgId = String(mapping.org_id || "").split(":")[0].trim();
  let rawGroup = String(mapping.whatsapp_group || "").trim();
  let rawLink = String(mapping.whatsapp_link || "").trim();
  if (!rawLink && (rawGroup.includes("chat.whatsapp.com/") || rawGroup.includes("web.whatsapp.com/accept"))) {
    rawLink = rawGroup;
    rawGroup = "";
  }
  clients[key] = {
    monitoring_org_name: String(mapping.monitoring_org_name || key).trim(),
    org_id: cleanOrgId,
    whatsapp_group: rawGroup,
    whatsapp_link: rawLink,
    mention: ensureBoldTeamMention(String(mapping.mention || "*@Team*").trim()),
  };
  await storageSet({ cautio_clients: clients });
  await cloudSet("clients", clients);
  return clients[key];
}

async function deleteClientMap(crmName) {
  const clients = await getClientsMap();
  delete clients[crmName];
  await storageSet({ cautio_clients: clients });
  await cloudSet("clients", clients);
}

function findClientMapping(clients, crmName) {
  if (clients[crmName]) return { crm_name: crmName, ...clients[crmName] };
  const norm = String(crmName || "").toLowerCase().trim();
  for (const [k, v] of Object.entries(clients)) {
    if (k.toLowerCase().trim() === norm) return { crm_name: k, ...v };
  }
  return null;
}

const LEGACY_STATUS_RE = /(?:Vehicles are active \(\{running\} running|Fleet update:\s*Vehicle is active)/i;

function ensureBoldTeamMention(text) {
  return String(text || "").replace(/(?<!\*)(@(?:Team|TEAM))\b(?!\*)/g, "*$1*");
}

function mergeTemplatesClean(localObj, remoteObj) {
  const loc = localObj && typeof localObj === "object" ? localObj : {};
  const rem = remoteObj && typeof remoteObj === "object" ? remoteObj : {};
  const mergedStatus = {
    ...DEFAULT_MESSAGES.status_messages,
    ...(loc.status_messages || {}),
    ...(rem.status_messages || {}),
  };
  for (const key of ["all_clear", "alerts_summary"]) {
    if (LEGACY_STATUS_RE.test(String(mergedStatus[key] || ""))) {
      mergedStatus[key] = DEFAULT_MESSAGES.status_messages[key];
    }
  }
  return {
    default_mention: ensureBoldTeamMention(rem.default_mention || loc.default_mention || DEFAULT_MESSAGES.default_mention),
    alert_messages: {
      ...DEFAULT_MESSAGES.alert_messages,
      ...(loc.alert_messages || {}),
      ...(rem.alert_messages || {}),
    },
    status_messages: mergedStatus,
  };
}

async function getMessages() {
  const { cautio_messages } = await storageGet(["cautio_messages"]);
  let m = cautio_messages || null;
  if (!_cloudTemplatesHydrated || !m) {
    const remote = await cloudGet("templates");
    if (remote && typeof remote === "object") {
      _cloudTemplatesHydrated = true;
      m = mergeTemplatesClean(m, remote);
      await storageSet({ cautio_messages: m });
      return m;
    }
  }
  const merged = mergeTemplatesClean(m, null);
  if (m && JSON.stringify(m) !== JSON.stringify(merged)) {
    await storageSet({ cautio_messages: merged }).catch(() => {});
  }
  return merged;
}

async function saveMessages(payload) {
  const cur = await getMessages();
  if (payload.default_mention !== undefined) cur.default_mention = payload.default_mention;
  if (payload.alert_messages && typeof payload.alert_messages === "object") {
    cur.alert_messages = { ...cur.alert_messages, ...payload.alert_messages };
  }
  if (payload.status_messages && typeof payload.status_messages === "object") {
    cur.status_messages = { ...cur.status_messages, ...payload.status_messages };
  }
  await storageSet({ cautio_messages: cur });
  await cloudSet("templates", cur);
  return cur;
}

function renderTemplate(msgs, category, key, vars) {
  const pool = msgs[category] || {};
  const tpl = pool[key] || pool.generic || "";
  const ctx = {
    mention: ensureBoldTeamMention(msgs.default_mention || "*@Team*"),
    ...vars,
  };
  if (ctx.vehicle === undefined && ctx.vehicle_number !== undefined) ctx.vehicle = ctx.vehicle_number;
  if (ctx.vehicle_number === undefined && ctx.vehicle !== undefined) ctx.vehicle_number = ctx.vehicle;
  let rendered = ensureBoldTeamMention(
    String(tpl)
      .replace(/\{(\w+)\}/g, (m, k) => (ctx[k] !== undefined && ctx[k] !== null ? String(ctx[k]) : m))
      .replace(/\b(km\/hr?)\s+\1\b/gi, "$1")
      .trim()
  );
  if (category === "status_messages") {
    rendered = rendered.replace(/\b1\s+Vehicles\s+are\s+active\b/g, "1 Vehicle is active");
  }
  return rendered;
}

async function getOutbox() {
  const { cautio_outbox } = await storageGet(["cautio_outbox"]);
  return Array.isArray(cautio_outbox) ? cautio_outbox : [];
}

async function appendOutbox(entry) {
  const items = await getOutbox();
  const now = new Date();
  const rec = {
    id: `out_${Date.now()}_${items.length + 1}`,
    timestamp: now.toISOString().replace("T", " ").slice(0, 19),
    ...(entry || {}),
  };
  items.unshift(rec);
  await storageSet({ cautio_outbox: items.slice(0, 200) });
  return rec;
}

function diceSimilarity(a, b) {
  const s1 = String(a || "").toLowerCase().trim();
  const s2 = String(b || "").toLowerCase().trim();
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.includes(s2) || s2.includes(s1)) return 0.85;
  const bigrams = (s) => {
    const out = new Set();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const b1 = bigrams(s1);
  const b2 = bigrams(s2);
  let inter = 0;
  for (const g of b1) if (b2.has(g)) inter++;
  return (2 * inter) / Math.max(1, b1.size + b2.size);
}

function fuzzySuggestOrg(crmName, orgs) {
  if (!orgs || !orgs.length) return null;
  let best = null;
  let bestScore = 0;
  for (const org of orgs) {
    const sc = diceSimilarity(crmName, org.display_name || org.name || "");
    if (sc > bestScore) {
      bestScore = sc;
      best = org;
    }
  }
  return best ? { ...best, score: Math.round(bestScore * 100) / 100 } : null;
}

function parseAlertEpochMs(src) {
  for (const cand of [src?.incident_time, src?.timestamp, src?.end_time, src?.start_time]) {
    if (cand === undefined || cand === null || cand === "") continue;
    const n = Number(cand);
    if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
    const ms = Date.parse(String(cand));
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function formatTs(ts) {
  try {
    let v = Number(ts);
    if (!v) return String(ts || "");
    if (v > 1e12) v = v / 1000;
    const d = new Date(v * 1000);
    return d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", hour12: true });
  } catch {
    return String(ts || "");
  }
}

function cleanAlertUrls(urls) {
  const out = [];
  const seen = new Set();
  for (const u of urls || []) {
    const s = String(u || "").trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function isBlankLocation(val) {
  const s = String(val || "").trim();
  if (!s) return true;
  if (/^(location unavailable|unavailable|unknown|none|null)$/i.test(s)) return true;
  return s.replace(/\s+/g, "") === "0,0" || s.replace(/\s+/g, "") === "0.0,0.0";
}

function extractAlertLocation(dd, item) {
  for (const cand of [dd?.incident_location, dd?.location, item?.location, item?.incident_location]) {
    if (!isBlankLocation(cand)) return String(cand).trim();
  }
  for (const src of [dd, item]) {
    const c = src?.incident_coordinates;
    if (c && typeof c === "object") {
      const lat = Number(c.latitude);
      const lng = Number(c.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng) && (Math.abs(lat) > 0.0001 || Math.abs(lng) > 0.0001) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      }
    }
  }
  return "Location unavailable";
}

function extractAlertSpeed(dd, item) {
  for (const src of [dd, item]) {
    const meta = src?.metadata;
    if (meta && typeof meta === "object" && meta.speed !== undefined && meta.speed !== null && String(meta.speed).trim() !== "") {
      return `${meta.speed} km/hr`;
    }
  }
  return "— km/hr";
}

function buildVehicleLookup(vehiclesRaw) {
  const byId = new Map();
  const byDevice = new Map();
  for (const v of vehiclesRaw || []) {
    if (!v || typeof v !== "object") continue;
    const plate = String(v.license?.plate_number || v.plate_number || "").trim();
    const drv = String(v.driver_details?.name || v.driver_name || "").trim();
    const info = { plate_number: plate, driver_name: drv };
    if (v.id) byId.set(String(v.id).trim(), info);
    for (const d of v.devices || []) {
      if (d?.device_number) byDevice.set(String(d.device_number).trim(), info);
    }
  }
  return { byId, byDevice };
}

function extractDriverName(dd, item, vehInfo) {
  for (const src of [dd, item]) {
    const nm = String(src?.driver_details?.name || src?.driver_name || "").trim();
    if (nm) return nm;
  }
  return vehInfo?.driver_name || "Unavailable";
}

function hydrateSingleAlert(item, dd, vehLookup, msgs, mention) {
  const aType = item?.type ?? dd?.alert_type;
  const [label, tmplKey, isFatigue] = ALERT_TYPE_LABELS[aType] || [`Alert #${aType}`, "generic", false];
  const vid = String(dd?.vehicle_id || item?.vehicle_id || "").trim();
  const devNum = String(dd?.device_number || item?.device_number || "").trim();
  const vehInfo = vehLookup?.byId?.get(vid) || vehLookup?.byDevice?.get(devNum) || null;
  const veh = String(dd?.vehicle_number || "").trim() || String(item?.vehicle_number || "").trim() || vehInfo?.plate_number || "Unknown";
  const loc = extractAlertLocation(dd, item);
  const rawTs = dd?.incident_time || item?.timestamp || dd?.end_time || item?.end_time || dd?.start_time || item?.start_time;
  const incTime = formatTs(rawTs);
  const speed = extractAlertSpeed(dd, item);
  const vars = { mention, vehicle: veh, location: loc, speed, time: incTime, alert_label: label };
  const imgsDet = cleanAlertUrls(dd?.image_urls);
  const vidsDet = cleanAlertUrls(dd?.video_urls);
  const imgs = imgsDet.length ? imgsDet : cleanAlertUrls(item?.image_urls);
  const vids = vidsDet.length ? vidsDet : cleanAlertUrls(item?.video_urls);
  const ack = dd?.acknowledgement || item?.acknowledgement;
  return {
    id: item?.id || dd?.id,
    device_number: devNum || item?.device_number || "",
    start_time: dd?.start_time || item?.start_time || "",
    end_time: dd?.end_time || item?.end_time || "",
    alert_type: aType,
    template_key: tmplKey,
    alert_label: label,
    vehicle_number: veh,
    location: loc,
    incident_time: incTime,
    speed,
    driver_name: extractDriverName(dd, item, vehInfo),
    image_urls: imgs,
    video_urls: vids,
    is_fatigue: isFatigue,
    acknowledged: Boolean(ack && ack.at),
    default_caption: renderTemplate(msgs, "alert_messages", tmplKey, vars),
    misalign_caption: renderTemplate(msgs, "alert_messages", [0, 1, 2, 3, 11].includes(aType) ? "camera_misaligned_front" : "camera_misalignment", vars),
  };
}

function cleanOrgId(orgId) {
  return String(orgId || "").split(":")[0].trim();
}

function orgFilterParam(orgId) {
  const raw = String(orgId || "").trim();
  return raw.includes(":") ? raw : `${raw}:0`;
}

const VEHICLE_STATE_KEY = {
  0: "offline",
  1: "running",
  2: "idle",
  3: "stopped",
  4: "low_network",
};

function tallyLinkedVehicles(items) {
  const c = { running: 0, idle: 0, stopped: 0, offline: 0, low_network: 0 };
  for (const v of items || []) {
    const rawState = v?.state !== undefined && v?.state !== null
      ? v.state
      : v?.devices?.[0]?.state;
    const key = VEHICLE_STATE_KEY[rawState];
    if (key) c[key] += 1;
  }
  return c;
}

function normalizeClientsPayload(data) {
  const slot = data?.hour ?? null;
  const filled = data?.filled || {};
  const updatedToday = data?.updatedToday || {};
  const rawClients = Array.isArray(data?.clients) ? data.clients : [];
  const normalized = [];
  for (const item of rawClients) {
    if (!item || item.isCustom) continue;
    const name = item.client || "";
    const fData = filled[name] || {};
    const other = updatedToday[name] || {};
    normalized.push({
      client: name,
      vehicleCount: item.vehicleCount ?? 0,
      lastSeen: item.lastSeen || "",
      note: item.note || "",
      unclaimed: Boolean(item.unclaimed),
      status: fData.status || item.status || "",
      liveVehicles: fData.liveVehicles ?? item.liveVehicles ?? "",
      misalignVehicles: fData.misalignVehicles ?? item.misalignVehicles ?? "",
      alertCount: fData.alertCount ?? item.alertCount ?? "",
      fatigue: fData.fatigue || item.fatigue || "No",
      fatigueCount: fData.fatigueCount ?? item.fatigueCount ?? "",
      notes: fData.notes ?? item.notes ?? "",
      updatedAt: fData.updatedAt || other.at || item.updatedAt || "",
      updatedBy: other.by || item.updatedBy || "",
      urgency: item.urgency || "",
      savePermit: item.savePermit || null,
    });
  }
  return { slot, clients: normalized };
}

async function resolveImageDataUrls(images, helpers) {
  const out = [];
  for (const u of images || []) {
    if (!u) continue;
    if (String(u).startsWith("data:")) {
      out.push(u);
    } else if (helpers.fetchImageDataUrl && (String(u).startsWith("http://") || String(u).startsWith("https://"))) {
      out.push(await helpers.fetchImageDataUrl(u));
    }
  }
  return out;
}

async function handleLocalApi(rawPath, method = "GET", body = null, helpers) {
  const url = new URL("https://local.cautio" + rawPath);
  const path = url.pathname;
  const m = String(method || "GET").toUpperCase();

  if (m === "GET" && path === "/api/health") {
    const settings = await getSettings();
    const [crmCaps, cautioSt, waSt] = await Promise.all([
      helpers.probeCrm(),
      helpers.getCautioStatus(),
      helpers.checkWaStatus(),
    ]);
    return {
      ok: true,
      settings,
      connections: {
        crm: crmCaps.has_crm ? { connected: true, user: crmCaps.crm_user, via: "chrome-bridge" } : { connected: false },
        cautio: cautioSt,
        whatsapp: waSt.connected ? { connected: true, state: "connected", via: "chrome-bridge" } : { connected: false, state: waSt.state || "disconnected", via: "chrome-bridge", error: waSt.error },
      },
      chrome_only: true,
    };
  }

  if (m === "POST" && path === "/api/settings") {
    const next = await updateSettings(body || {});
    return { ok: true, settings: next };
  }

  if (m === "GET" && path === "/api/mappings") {
    return { ok: true, clients: await getClientsMap() };
  }
  if (m === "POST" && path === "/api/mappings") {
    const crmName = String(body?.crm_name || "").trim();
    if (!crmName) return { ok: false, error: "crm_name is required" };
    const saved = await upsertClientMap(crmName, body);
    return { ok: true, crm_name: crmName, mapping: saved };
  }
  if (m === "POST" && path === "/api/mappings/import") {
    const incoming = body?.clients && typeof body.clients === "object" ? body.clients : (body && typeof body === "object" ? body : {});
    const clients = await getClientsMap();
    let count = 0;
    for (const [k, v] of Object.entries(incoming)) {
      if (!k || !v || typeof v !== "object") continue;
      const orgId = String(v.org_id || "").split(":")[0].trim();
      if (!orgId) continue;
      clients[k.trim()] = {
        monitoring_org_name: String(v.monitoring_org_name || k).trim(),
        org_id: orgId,
        whatsapp_group: String(v.whatsapp_group || "").trim(),
        whatsapp_link: String(v.whatsapp_link || "").trim(),
        mention: String(v.mention || "@Team").trim(),
      };
      count++;
    }
    await storageSet({ cautio_clients: clients });
    await cloudSet("clients", clients);
    return { ok: true, imported: count, total: Object.keys(clients).length };
  }
  if (m === "DELETE" && path === "/api/mappings") {
    await deleteClientMap(url.searchParams.get("crm_name") || "");
    return { ok: true };
  }

  if (m === "GET" && path === "/api/templates") {
    return { ok: true, templates: await getMessages() };
  }
  if (m === "POST" && path === "/api/templates") {
    return { ok: true, templates: await saveMessages(body || {}) };
  }

  if (m === "GET" && path === "/api/outbox") {
    return { ok: true, items: await getOutbox() };
  }
  if (m === "POST" && path === "/api/outbox/record") {
    return { ok: true, outbox: await appendOutbox(body || {}) };
  }
  if (m === "DELETE" && path === "/api/outbox") {
    await storageSet({ cautio_outbox: [] });
    return { ok: true };
  }

  if (m === "POST" && path === "/api/clients/enrich") {
    const clientsMap = await getClientsMap();
    const norm = normalizeClientsPayload(body || {});
    const enriched = norm.clients.map((c) => {
      const mapping = findClientMapping(clientsMap, c.client);
      return {
        ...c,
        mapped: !!(mapping && mapping.org_id),
        mapping,
      };
    });
    return { ok: true, source: "chrome-bridge", slot: norm.slot, clients: enriched };
  }

  if (m === "GET" && path === "/api/clients") {
    const br = await helpers.crmFetch("/api/clients/current", "GET");
    if (!br.ok || br.data?.reason) {
      return { ok: false, error: br.data?.reason === "expired" ? "CRM session expired — log into CRM tab" : (br.error || `CRM HTTP ${br.status}`) };
    }
    const clientsMap = await getClientsMap();
    const norm = normalizeClientsPayload(br.data || {});
    const enriched = norm.clients.map((c) => {
      const mapping = findClientMapping(clientsMap, c.client);
      return { ...c, mapped: !!(mapping && mapping.org_id), mapping };
    });
    return { ok: true, source: "chrome-bridge", slot: norm.slot, clients: enriched };
  }

  if (m === "POST" && path === "/api/connect/crm/login") {
    return helpers.crmLoginWithCreds ? helpers.crmLoginWithCreds(body?.empId || "", body?.password || "", true) : { ok: false, error: "Reload Chrome Bridge extension" };
  }

  if (m === "POST" && path === "/api/connect/crm/logout") {
    const r = await helpers.crmFetch("/api/auth/logout", "POST", {});
    return { ok: Boolean(r?.ok), ...(r?.data || {}) };
  }

  if (m === "POST" && path === "/api/connect/cautio/login") {
    if ((body?.username && body?.password) && helpers.cautioLoginWithCreds) {
      return helpers.cautioLoginWithCreds(body.username, body.password, true);
    }
    return helpers.openCautioTab();
  }

  if (m === "GET" && path === "/api/client/overview") {
    const clientName = (url.searchParams.get("client") || "").trim();
    if (!clientName) return { ok: false, error: "client parameter required" };
    const settings = await getSettings();
    const clientsMap = await getClientsMap();
    const mapping = findClientMapping(clientsMap, clientName);

    if (!mapping || !mapping.org_id) {
      const orgRes = await helpers.cautioBatch([
        { method: "GET", path: "/v2/organisations", params: { include_descendants: "true", limit: 1000, page: 1 } },
      ]);
      const r0 = orgRes[0] || {};
      if (!r0.ok) return { ok: false, error: r0.error || "Open & log into https://ind-1.cautio.ai in Chrome first." };
      const orgs = r0.data?.data?.items || r0.data?.items || [];
      return {
        ok: true,
        needs_mapping: true,
        client: clientName,
        mapping,
        suggested_org: fuzzySuggestOrg(clientName, orgs),
        orgs,
      };
    }

    const orgId = mapping.org_id;
    const cleanId = cleanOrgId(orgId);
    const orgFilter = orgFilterParam(orgId);
    const msgs = await getMessages();
    const mention = ensureBoldTeamMention(mapping.mention || msgs.default_mention || "*@Team*");

    const atRaw = url.searchParams.get("alert_types");
    const activeAlertTypes = atRaw === null
      ? (settings.default_alert_types || [4, 5, 6])
      : atRaw === "" ? [] : atRaw.split(",").map((x) => parseInt(x, 10)).filter((n) => !Number.isNaN(n));
    const phRaw = url.searchParams.get("past_hours");
    const parsedPh = phRaw !== null ? Number(phRaw) : Number(settings.past_hours ?? 2);
    const pastHours = Number.isFinite(parsedPh) && parsedPh >= 0 ? parsedPh : 2;
    const hmRaw = url.searchParams.get("has_media");
    const hasMedia = hmRaw !== null ? hmRaw === "true" : settings.has_attachments !== false;
    const unackRaw = url.searchParams.get("unacknowledged");
    const unack = unackRaw !== null ? unackRaw === "true" : !!settings.unacknowledged_only;

    const aParams = { limit: 100, page: 1, organisations: orgFilter, alert_validity: "true" };
    if (pastHours > 0) aParams.last_n_hours = Math.max(1, Math.ceil(pastHours));
    if (hasMedia) aParams.has_media = "true";
    if (activeAlertTypes.length) aParams.alert_types = activeAlertTypes;
    if (unack) aParams.acknowledgement_filter = 3;
    const alertsCall = { method: "GET", path: `/v2/organisations/${cleanId}/alerts`, params: aParams };

    const fetchLinkedVehicles = async (entityType, preloadedPage1 = null) => {
      const collected = [];
      let lastRes = preloadedPage1 || null;
      let startPage = 1;
      if (preloadedPage1) {
        if (!preloadedPage1.ok) return { ok: false, items: collected, lastRes };
        const payload = preloadedPage1.data?.data || {};
        const items = payload.items || [];
        collected.push(...items);
        if (!payload.pagination?.has_next || !items.length) {
          return { ok: true, items: collected, lastRes };
        }
        startPage = 2;
      }
      for (let page = startPage; page <= 10; page++) {
        const [vRes] = await helpers.cautioBatch([
          {
            method: "GET",
            path: `/v2/organisations/${cleanId}/vehicles`,
            params: { entity_type: entityType, limit: 1000, page, is_linked: "true", organisations: orgFilter },
          },
        ]);
        lastRes = vRes;
        if (!vRes?.ok) {
          return { ok: !vRes?.signingFailed && collected.length > 0, items: collected, lastRes };
        }
        const payload = vRes.data?.data || {};
        const items = payload.items || [];
        collected.push(...items);
        if (!payload.pagination?.has_next || !items.length) break;
      }
      return { ok: true, items: collected, lastRes };
    };

    const [vehPage1Res, prefetchedAlRes] = await helpers.cautioBatch([
      {
        method: "GET",
        path: `/v2/organisations/${cleanId}/vehicles`,
        params: { entity_type: 0, limit: 1000, page: 1, is_linked: "true", organisations: orgFilter },
      },
      alertsCall,
    ]);

    let vehFetch = await fetchLinkedVehicles(0, vehPage1Res);
    if (!vehFetch.ok && !vehFetch.lastRes?.signingFailed) {
      const vehRetry = await fetchLinkedVehicles(1);
      if (vehRetry.ok) vehFetch = vehRetry;
    }
    if (!vehFetch.ok) {
      return { ok: false, error: vehFetch.lastRes?.error || "Failed querying Cautio AI tab" };
    }

    const vehiclesRaw = vehFetch.items || [];
    let counts = tallyLinkedVehicles(vehiclesRaw);
    let summed = Object.values(counts).reduce((a, b) => a + b, 0);

    if (vehiclesRaw.length > 0 && summed === 0 && helpers.readCautioCounts) {
      const uiCounts = await helpers.readCautioCounts(cleanId).catch(() => null);
      if (uiCounts && (uiCounts.all || 0) > 0) {
        counts = {
          running: uiCounts.running || 0,
          idle: uiCounts.idle || 0,
          stopped: uiCounts.stopped || 0,
          offline: uiCounts.offline || 0,
          low_network: uiCounts.low_network || 0,
        };
        summed = Object.values(counts).reduce((a, b) => a + b, 0);
      }
    }

    const total = vehiclesRaw.length || summed;
    const live = counts.running + counts.idle;
    const allOffline = (summed > 0 && live === 0 && counts.stopped === 0) || (total > 0 && counts.offline === total);

    const status = {
      ok: true,
      org_id: cleanId,
      total,
      ...counts,
      live,
      all_offline: allOffline,
      vehicles: vehiclesRaw.map((v) => ({
        id: v.id,
        plate_number: v.license?.plate_number || v.plate_number || "Unknown",
        state: v.state,
        devices: (v.devices || []).map((d) => ({
          id: d.id,
          device_number: d.device_number,
          state: d.state,
          channels: ((d.details || {}).dashcam?.channels || [])
            .filter((c) => c.enabled !== false)
            .map((c) => ({ index: c.index, name: c.alias_name || `Ch ${c.index}`, enabled: c.enabled !== false })),
        })),
      })),
    };

    let alerts = [];
    if (!allOffline) {
      const alRes = prefetchedAlRes;
      if (!alRes?.ok) return { ok: false, error: alRes?.error || "Failed fetching Cautio alerts" };

      let items = alRes.data?.data?.items || [];
      if (activeAlertTypes.length) {
        const allow = new Set(activeAlertTypes);
        items = items.filter((it) => allow.has(it.type));
      }
      const cutoffMs = (pastHours > 0 && pastHours < Math.ceil(pastHours))
        ? Date.now() - pastHours * 3600 * 1000
        : null;
      if (cutoffMs !== null) {
        items = items.filter((it) => {
          const tsMs = parseAlertEpochMs(it);
          return tsMs === null || tsMs >= cutoffMs;
        });
      }

      const detailCalls = items.map((it) => ({
        method: "GET",
        path: `/v2/organisations/${cleanId}/alerts/${it.id}`,
        params: { device_number: it.device_number, start_time: it.start_time, end_time: it.end_time },
      }));
      const detResults = detailCalls.length ? await helpers.cautioBatch(detailCalls) : [];

      const signingFailure = detResults.find(r => r?.signingFailed);
      if (signingFailure) return {ok:false,error:signingFailure.error};
      const failedIdxs = [];
      for (let i = 0; i < detResults.length; i++) {
        if (!detResults[i]?.ok) failedIdxs.push(i);
      }
      if (failedIdxs.length) {
        await new Promise((r) => setTimeout(r, 400));
        const retryCalls = failedIdxs.map((idx) => (
          detResults[idx]?.status === 404
            ? { method: "GET", path: `/v2/organisations/${cleanId}/alerts/${items[idx].id}`, params: {} }
            : detailCalls[idx]
        ));
        const retryResults = await helpers.cautioBatch(retryCalls);
        const retryFailure = retryResults.find(r => r?.signingFailed);
        if (retryFailure) return {ok:false,error:retryFailure.error};
        failedIdxs.forEach((origIdx, rIdx) => {
          if (retryResults[rIdx]?.ok) detResults[origIdx] = retryResults[rIdx];
        });
      }

      const vehLookup = buildVehicleLookup(vehiclesRaw);
      alerts = [];
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        const det = detResults[idx] || {};
        const dd = det.ok ? (det.data?.data || {}) : {};
        if (cutoffMs !== null) {
          const tsMs = parseAlertEpochMs(dd) ?? parseAlertEpochMs(item);
          if (tsMs !== null && tsMs < cutoffMs) continue;
        }
        alerts.push(hydrateSingleAlert(item, dd, vehLookup, msgs, mention));
      }
    }

    const nowDt = new Date();
    const statusVars = {
      mention,
      running: status.running,
      idle: status.idle,
      stopped: status.stopped,
      offline: status.offline,
      live: status.live,
      total: status.total,
      alert_count: alerts.length,
      time: nowDt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s+/g, " ").trim(),
      date: nowDt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" }),
    };

    return {
      ok: true,
      source: "live",
      needs_mapping: false,
      client: clientName,
      mapping,
      live_status: status,
      alerts,
      alert_templates: msgs.alert_messages,
      status_templates: msgs.status_messages,
      templates_rendered: {
        all_offline: renderTemplate(msgs, "status_messages", "all_offline", statusVars),
        all_clear: renderTemplate(msgs, "status_messages", "all_clear", statusVars),
        alerts_summary: renderTemplate(msgs, "status_messages", "alerts_summary", statusVars),
      },
    };
  }

  if (m === "GET" && path === "/api/client/alert/refresh") {
    const clientName = (url.searchParams.get("client") || "").trim();
    const alertId = (url.searchParams.get("alert_id") || "").trim();
    if (!clientName || !alertId) return { ok: false, error: "client and alert_id are required" };
    const clientsMap = await getClientsMap();
    const mapping = findClientMapping(clientsMap, clientName);
    if (!mapping || !mapping.org_id) return { ok: false, error: "Client mapping missing org_id" };
    const cleanId = cleanOrgId(mapping.org_id);
    const msgs = await getMessages();
    const mention = ensureBoldTeamMention(mapping.mention || msgs.default_mention || "*@Team*");
    const devNum = (url.searchParams.get("device_number") || "").trim();
    const startT = (url.searchParams.get("start_time") || "").trim();
    const endT = (url.searchParams.get("end_time") || "").trim();
    const params = {};
    if (devNum) params.device_number = devNum;
    if (startT) params.start_time = startT;
    if (endT) params.end_time = endT;
    const alertPath = `/v2/organisations/${cleanId}/alerts/${alertId}`;
    let [r] = await helpers.cautioBatch([{ method: "GET", path: alertPath, params }]);
    if (!r?.ok && !r?.signingFailed && Object.keys(params).length) {
      [r] = await helpers.cautioBatch([{ method: "GET", path: alertPath, params: {} }]);
    }
    if (!r?.ok) return { ok: false, error: r?.error || `HTTP ${r?.status || 500}` };
    const dd = r.data?.data || {};
    const stub = { id: alertId, device_number: devNum, start_time: startT, end_time: endT };
    return { ok: true, alert: hydrateSingleAlert(stub, dd, null, msgs, mention) };
  }

  if (m === "POST" && path === "/api/client/snapshots") {
    const clientName = body?.client || "";
    const clientsMap = await getClientsMap();
    const mapping = findClientMapping(clientsMap, clientName);
    if (!mapping || !mapping.org_id) return { ok: false, error: "Client mapping missing org_id" };
    return helpers.captureSnapshot(
      cleanOrgId(mapping.org_id),
      body?.channel || "ADAS",
      body?.max_vehicles ?? "all",
      body?.mode || "live",
      Array.isArray(body?.vehicles) ? body.vehicles : [],
      mapping.monitoring_org_name || clientName,
    );
  }

  if (m === "POST" && path === "/api/client/snapshots/start") {
    const clientName = body?.client || "";
    const clientsMap = await getClientsMap();
    const mapping = findClientMapping(clientsMap, clientName);
    if (!mapping || !mapping.org_id) return { ok: false, error: "Client mapping missing org_id" };
    return helpers.startSnapshotJob(
      cleanOrgId(mapping.org_id),
      body?.channel || "ADAS",
      body?.max_vehicles ?? "all",
      body?.mode || "live",
      Array.isArray(body?.vehicles) ? body.vehicles : [],
      mapping.monitoring_org_name || clientName,
    );
  }

  if (m === "GET" && path === "/api/client/snapshots/status") {
    const jobId = url.searchParams.get("job_id") || "";
    return helpers.getSnapshotJobStatus(jobId);
  }

  if (m === "POST" && path === "/api/client/snapshots/stop") {
    return helpers.stopSnapshotJob(body?.job_id || "", !!body?.cancel);
  }

  if (m === "POST" && path === "/api/crm/save") {
    const settings = await getSettings();
    const dryRun = Boolean(settings.dry_run);
    if (body?.expected_dry_run !== undefined && body.expected_dry_run !== dryRun) {
      return {ok:false,error:"Posting mode changed. Refresh Fleet Swipe before posting."};
    }
    const clientName = String(body?.client || "").trim();
    if (!clientName) return { ok: false, error: "client is required" };
    const form = body?.form || {};
    const crmBody = {
      client: clientName,
      slot: body?.slot ?? null,
      liveVehicles: String(form.liveVehicles ?? "0").trim(),
      status: String(form.status ?? "").trim(),
      misalignVehicles: String(form.misalignVehicles ?? "").trim(),
      alertCount: String(form.alertCount ?? "0").trim(),
      fatigue: String(form.fatigue ?? "No").trim().toLowerCase() === "yes" ? "Yes" : "No",
      fatigueCount: String(form.fatigueCount ?? "").trim(),
      notes: String(form.notes ?? "").trim(),
      ...(body?.requestId ? { requestId: body.requestId } : {}),
      ...(body?.saveToken ? { saveToken: body.saveToken } : {}),
      ...(body?.recordVersion ? { recordVersion: body.recordVersion } : {}),
    };
    if (dryRun) {
      const rec = await appendOutbox({
        kind: "crm_update",
        dry_run: true,
        target: clientName,
        payload: crmBody,
        result: "Dry-Run simulated CRM save (Chrome storage)",
      });
      return { ok: true, dry_run: true, outbox: rec };
    }
    const br = await helpers.crmFetch("/api/crm/update", "POST", crmBody);
    if (!br.ok || !br.data?.success) {
      return { ok: false, error: br.data?.error || br.error || `CRM update failed (${br.status})` };
    }
    const rec = await appendOutbox({
      kind: "crm_update",
      dry_run: false,
      target: clientName,
      payload: crmBody,
      result: `Saved live via Chrome Bridge (${br.data.updatedAt || "now"})`,
    });
    return { ok: true, dry_run: false, updatedAt: br.data.updatedAt, savePermit: br.data.savePermit || null, outbox: rec };
  }

  if (m === "POST" && path === "/api/whatsapp/send") {
    const settings = await getSettings();
    const dryRun = Boolean(settings.dry_run);
    if (body?.expected_dry_run !== undefined && body.expected_dry_run !== dryRun) {
      return {ok:false,error:"Posting mode changed. Refresh Fleet Swipe before posting."};
    }
    const clientName = String(body?.client || "").trim();
    const action = String(body?.action || "send").trim();
    const clientsMap = await getClientsMap();
    const mapping = findClientMapping(clientsMap, clientName) || {};
    const target = body?.whatsapp_group || body?.whatsapp_link ? body : mapping;
    const groupName = String(target.whatsapp_group || "").trim();
    const groupLink = String(target.whatsapp_link || "").trim();
    const targetLabel = groupName || groupLink;

    if (dryRun) {
      if (action === "stage") {
        return {
          ok: true,
          dry_run: true,
          staged: true,
          resolved_title: targetLabel || "(Dry-Run Group)",
          has_media: (body?.images || []).length,
        };
      }
      const rec = await appendOutbox({
        kind: body?.kind || "whatsapp_alert",
        dry_run: true,
        target: targetLabel || clientName,
        client: clientName, alert_id:body?.alert_id, summary_id:body?.summary_id, wa_scope:body?.wa_scope, request_id:body?.request_id,
        message: body?.message,
        images: body?.images || [],
        result: "Dry-Run simulated WhatsApp post (Chrome storage)",
      });
      return { ok: true, dry_run: true, outbox: rec };
    }

    if (action !== "confirm" && !groupName && !groupLink) {
      return { ok: false, error: `No WhatsApp group name or link configured for '${clientName}'.` };
    }

    const dataUrls = action !== "confirm" ? await resolveImageDataUrls(body?.images || [], helpers) : [];
    if (action !== "confirm" && dataUrls.length !== (body?.images || []).length) {
      return {ok:false,error:"Could not prepare every attachment. Nothing was sent."};
    }
    const res = await helpers.sendWaViaTab({
      action,
      group_name: groupName,
      group_link: groupLink,
      expected_title: body?.expected_title || "",
      client: clientName,
      alert_id: body?.alert_id || null,
      vehicle_number: body?.vehicle_number, alert_type: body?.alert_type, kind: body?.kind,
      stage_id: body?.stage_id || "",
      media_sig: body?.media_sig || String((body?.images || [])[0] || ""),
      request_id: body?.request_id || "", retry_of:body?.retry_of || "", summary_id:body?.summary_id || "",
      message: body?.message || "",
      images: dataUrls,
    });
    if (!res?.ok) return res || { ok: false, error: "WhatsApp Chrome Bridge send failed" };
    if (action !== "stage") {
      if ((res.dispatched !== true && res.verified !== true) || res.receipt_skipped) return {ok:false,sendAttempted:true,error:"WhatsApp did not verify the post."};
      await appendOutbox({
        summary_id:body?.summary_id, wa_scope:body?.wa_scope, request_id:body?.request_id,
        kind: body?.kind || "whatsapp_alert",
        dry_run: false,
        target: res.resolved_title || targetLabel,
        client: clientName,
        alert_id: body?.alert_id || null,
        message: body?.message || "",
        images: body?.images || [],
        result: `Submitted to WhatsApp (${res.sent_with_media ?? (body?.images?.length || 0)} image(s))`,
      }).catch(() => { res.outboxWarning = true; });
    }
    return { ...res, dry_run: false };
  }

  if (m === "POST" && path === "/api/whatsapp/flush-queue") {
    const settings = await getSettings();
    const dryRun = Boolean(settings.dry_run);
    if (body?.expected_dry_run !== undefined && body.expected_dry_run !== dryRun) {
      return {ok:false,error:"Posting mode changed. Refresh Fleet Swipe before posting."};
    }
    const items = Array.isArray(body?.items) ? body.items : [];
    const clientsMap = await getClientsMap();
    const results = [];
    for (const item of items) {
      const clientName = String(item?.client || "").trim();
      const mapping = findClientMapping(clientsMap, clientName) || {};
      const groupName = String(item?.whatsapp_group || mapping.whatsapp_group || "").trim();
      const groupLink = String(item?.whatsapp_link || mapping.whatsapp_link || "").trim();
      if (dryRun) {
        const rec = await appendOutbox({
          kind: item?.kind || "whatsapp_alert",
          dry_run: true,
          target: groupName || groupLink || clientName,
          client: clientName,
          message: item?.message || "",
          images: item?.images || [],
          result: "Dry-Run simulated queued WhatsApp post",
        });
        results.push({ id: item?.id, ok: true, dry_run: true, outbox: rec });
      } else {
        const dataUrls = await resolveImageDataUrls(item?.images || [], helpers);
        if (dataUrls.length !== (item?.images || []).length) return {ok:false,results,error:"Could not prepare every attachment."};
        const r = await helpers.sendWaViaTab({
          action: "send",
          group_name: groupName,
          group_link: groupLink,
          client: clientName,
          alert_id: item?.alert_id || null,
          vehicle_number: item?.vehicle_number, alert_type: item?.alert_type, kind: item?.kind,
          media_sig: item?.media_sig || String((item?.images || [])[0] || ""),
          request_id: item?.request_id || item?.id || "", retry_of:item?.retry_of || "", summary_id:item?.summary_id || "",
          message: item?.message || "",
          images: dataUrls,
        });
        if (r?.ok && ((r.dispatched !== true && r.verified !== true) || r.receipt_skipped)) return {ok:false,sendAttempted:true,results,error:"WhatsApp did not verify the post."};
        results.push({ id: item?.id, ...r });
        if (!r?.ok) return { ok: false, error: r?.error || "Queued WA send failed", results };
        await appendOutbox({
          kind: item?.kind || "whatsapp_alert",
          dry_run: false,
          target: r.resolved_title || groupName || groupLink,
          client: clientName,
          alert_id: item?.alert_id || null,
          message: item?.message || "",
          images: item?.images || [],
          result: `Submitted to WhatsApp (${r.sent_with_media ?? (item?.images?.length || 0)} image(s))`,
        });
      }
    }
    return { ok: true, dry_run: dryRun, sent: results.length, results };
  }

  return { ok: false, error: `Unsupported standalone endpoint: ${m} ${path}` };
}
