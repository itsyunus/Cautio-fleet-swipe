/* Cautio Fleet Swipe Command — Frontend Controller */

const state = {
  settings: {
    dry_run: true,
    data_source: "demo",
    post_mode: "instant",
    whatsapp_mode: "auto",
    wa_confirm_mode: true,
    default_alert_types: [4, 5, 6],
  },
  connections: { crm: {}, cautio: {}, whatsapp: {} },
  clients: [],
  slot: null,
  shiftDate: null,
  earlierHour: false,
  hourStale: false,
  reviewContext: null,
  boardSource: null,
  clientsSeq: 0,
  clientFilter: "pending",
  clientSearch: "",
  activeClient: null,
  overview: null,
  activeAlertTypes: new Set([4, 5, 6]),
  filterPastHours: 2,
  filterHasMedia: true,
  filterUnack: false,
  filterVehicle: "",
  filterDedupe: false,
  currentTemplateKey: null,
  currentIsFatigue: false,
  currentAlertLabel: null,
  deckIndex: 0,
  postedCount: 0,
  skippedCount: 0,
  fatiguePostedCount: 0,
  misalignedVehicles: new Set(),
  queue: [],
  snapshots: [],
  allCapturedSnapshots: [],
  snapshotSidePanelUrl: "",
  snapshotSidePanelModel: null,
  snapshotRebuilding: false,
  snapshotComposite: null,
  snapshotChannel: "ADAS",
  snapshotMaxVehicles: "all",
  snapshotLoading: false,
  snapshotPreviews: [],
  snapshotMode: "live",
  snapshotProgress: null,
  snapshotJobId: null,
  stoppingSnapshotId: null,
  snapshotError: null,
  offlineSnapshot: null,
  offlineSnapshotLoading: false,
  offlineSnapshotError: null,
  selectedThumbIdx: 0,
  selectedMediaKind: "image",
  selectedVideoIdx: 0,
  misalignPendingItem: null,
  misalignDetails: new Map(),
  pendingWaConfirm: null,
  templatesCache: null,
  templatesFilterCat: "all",
  templatesFilterQuery: "",
  mappingsFilterQuery: "",
  auth: {
    configured: false,
    unlocked: false,
    token: "",
    mode: "unlock",
    pendingAction: null,
    pendingLabel: "",
    inFlight: false,
    resetActive: false,
  },
  promptsModalCat: "all",
  promptsModalQuery: "",
  bridgeAvailable: false,
  chromeOnly: false,
  preferBridgeProxy: false,
  crmSavePermits: {},
  overviewSeq: 0,
  overviewAbort: null,
  snapshotSeq: 0,
  offlineSnapshotSeq: 0,
  imageDataUrlCache: new Map(),
  imageDataUrlInflight: new Map(),
  optimisticSavedClients: new Map(),
  crmSaving: false,
  alertRefreshAttempted: new Set(),
  alertRefreshInflight: new Set(),
  videoThumbAttempted: new Set(),
  postActionInFlight: false,
  waConfirmInFlight: false,
  inFlightActions: new Set(),
};

const $ = (id) => document.getElementById(id);
const breakManager = createBreakManager();
const fleetAdmin = createFleetAdmin();
const messageComposer = typeof FleetMessageComposer !== "undefined" ? FleetMessageComposer.createController() : null;

const PROMPT_CATALOG = [
  // ---- CAMERA MISALIGNED ----
  { key: "camera_misalignment", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "driver", shortLabel: "Driver Standard", label: "Misaligned — Driver View (DMS)" },
  { key: "camera_misaligned_driver_angle", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "driver", shortLabel: "Driver Off-Angle", label: "Misaligned — Driver Off-Angle" },
  { key: "camera_misaligned_driver_check", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "driver", shortLabel: "Angle Not Right", label: "Misaligned — Driver Angle Not Right" },
  { key: "camera_misaligned_driver_not_set", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "driver", shortLabel: "Not Set Correctly", label: "Misaligned — Driver Camera Not Set" },
  { key: "tried_call_misalign_dms", cat: "alert_messages", pcat: "calls", group: "camera_misalignment", misType: "misaligned", cam: "driver", shortLabel: "Tried Call (DMS)", label: "Tried Calling — Driver View Misaligned" },

  { key: "camera_misaligned_front", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "front", shortLabel: "Front Road Standard", label: "Misaligned — Front Road View (ADAS)" },
  { key: "camera_misaligned_front_alert", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "front", shortLabel: "Front Alert", label: "Misaligned — Front Camera Alert" },
  { key: "camera_misaligned_front_realign", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "front", shortLabel: "Needs Realignment", label: "Misaligned — Front Needs Realignment" },
  { key: "tried_call_misalign_front", cat: "alert_messages", pcat: "calls", group: "camera_misalignment", misType: "misaligned", cam: "front", shortLabel: "Tried Call (Front)", label: "Tried Calling — Front Road Misaligned" },

  { key: "camera_misaligned_passenger", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "passenger", shortLabel: "Passenger Standard", label: "Misaligned — Passenger View" },
  { key: "camera_misaligned_passenger_alert", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "passenger", shortLabel: "Passenger Alert", label: "Misaligned — Passenger Alert" },
  { key: "tried_call_misalign_passenger", cat: "alert_messages", pcat: "calls", group: "camera_misalignment", misType: "misaligned", cam: "passenger", shortLabel: "Tried Call (Pass)", label: "Tried Calling — Passenger Misaligned" },

  { key: "camera_misaligned_rear", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "rear", shortLabel: "Rear Standard", label: "Misaligned — Rear View" },
  { key: "camera_misaligned_rear_asap", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "rear", shortLabel: "Rear ASAP", label: "Misaligned — Rear Road ASAP" },
  { key: "tried_call_misalign_adas", cat: "alert_messages", pcat: "calls", group: "camera_misalignment", misType: "misaligned", cam: "rear", shortLabel: "Tried Call (Rear)", label: "Tried Calling — Rear Road Misaligned" },

  { key: "camera_misaligned_both_dms_front", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "combo", shortLabel: "Both DMS + Front", label: "Misaligned — Both DMS & Front Road" },
  { key: "camera_misaligned_both_dms_rear", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "combo", shortLabel: "Both DMS + Rear", label: "Misaligned — Both DMS & Rear Road" },
  { key: "camera_misaligned_both_dms_passenger", cat: "alert_messages", pcat: "misaligned", group: "camera_misalignment", misType: "misaligned", cam: "combo", shortLabel: "Both DMS + Passenger", label: "Misaligned — Both DMS & Passenger" },

  // ---- CAMERA BLURRED ----
  { key: "camera_blurred_driver", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "driver", shortLabel: "Driver Blurred Lens", label: "Blurred — Driver Lens Clean" },
  { key: "camera_blurred_driver_wipe", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "driver", shortLabel: "Wipe Driver Cam", label: "Blurred — Wipe Driver Camera" },
  { key: "camera_blurred_driver_film", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "driver", shortLabel: "Plastic Film (DMS)", label: "Blurred — Remove Plastic Film (Driver)" },
  { key: "camera_blurred_driver_garland", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "driver", shortLabel: "Garland (DMS)", label: "Blurred — Remove Garland (Driver)" },

  { key: "camera_blurred_front", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "front", shortLabel: "Front Blurred Lens", label: "Blurred — Front Road Lens Clean" },
  { key: "camera_blurred_front_wipe", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "front", shortLabel: "Wipe Front Cam", label: "Blurred — Wipe Front Road Camera" },
  { key: "camera_blurred_front_film", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "front", shortLabel: "Plastic Film (Front)", label: "Blurred — Remove Plastic Film (Front)" },
  { key: "camera_blurred_front_garland", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "front", shortLabel: "Garland (Front)", label: "Blurred — Remove Garland (Front)" },

  { key: "camera_blurred_passenger", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "passenger", shortLabel: "Pass Blurred Lens", label: "Blurred — Passenger Lens Clean" },
  { key: "camera_blurred_passenger_wipe", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "passenger", shortLabel: "Wipe Pass Cam", label: "Blurred — Wipe Passenger Camera" },
  { key: "camera_blurred_passenger_film", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "passenger", shortLabel: "Plastic Film (Pass)", label: "Blurred — Remove Plastic Film (Pass)" },
  { key: "camera_blurred_passenger_garland", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "passenger", shortLabel: "Garland (Pass)", label: "Blurred — Remove Garland (Pass)" },

  { key: "camera_blurred_rear", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "rear", shortLabel: "Rear Blurred Lens", label: "Blurred — Rear Lens Clean" },
  { key: "camera_blurred_rear_wipe", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "rear", shortLabel: "Wipe Rear Cam", label: "Blurred — Wipe Rear Camera" },
  { key: "camera_blurred_rear_film", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "rear", shortLabel: "Plastic Film (Rear)", label: "Blurred — Remove Plastic Film (Rear)" },
  { key: "camera_blurred_rear_garland", cat: "alert_messages", pcat: "blurred", group: "camera_blurred_driver", misType: "blurred", cam: "rear", shortLabel: "Garland (Rear)", label: "Blurred — Remove Garland (Rear)" },

  // ---- CAMERA BLOCKED ----
  { key: "camera_blocked_driver", cat: "alert_messages", pcat: "blocked", group: "camera_blocked_driver", misType: "blocked", cam: "driver", shortLabel: "Blocked Driver View", label: "Blocked — Driver Camera View" },
  { key: "camera_blocked_driver_fix", cat: "alert_messages", pcat: "blocked", group: "camera_blocked_driver", misType: "blocked", cam: "driver", shortLabel: "Driver Fix ASAP", label: "Blocked — Driver Camera Fix" },
  { key: "camera_blocked_driver_phone", cat: "alert_messages", pcat: "blocked", group: "camera_blocked_driver", misType: "blocked", cam: "driver", shortLabel: "Blocked + Phone", label: "Blocked — Driver Cam + Mobile Phone" },
  { key: "camera_blocked_front", cat: "alert_messages", pcat: "blocked", group: "camera_blocked_driver", misType: "blocked", cam: "front", shortLabel: "Blocked Front View", label: "Blocked — Front Road View" },
  { key: "camera_blocked_passenger", cat: "alert_messages", pcat: "blocked", group: "camera_blocked_driver", misType: "blocked", cam: "passenger", shortLabel: "Blocked Pass View", label: "Blocked — Passenger View" },
  { key: "camera_blocked_rear", cat: "alert_messages", pcat: "blocked", group: "camera_blocked_driver", misType: "blocked", cam: "rear", shortLabel: "Blocked Rear View", label: "Blocked — Rear View" },

  // ---- DMS ALERTS ----
  { key: "phone_call", cat: "alert_messages", pcat: "dms", group: "phone_call", shortLabel: "Default", label: "Phone Call — Avoid Phone Activity" },
  { key: "phone_call_gentle", cat: "alert_messages", pcat: "dms", group: "phone_call", shortLabel: "Gentle Reminder", label: "Phone Call — Gentle Reminder" },
  { key: "phone_call_activity", cat: "alert_messages", pcat: "dms", group: "phone_call", shortLabel: "Phone Activity", label: "Phone Call — Avoid Calls" },
  { key: "phone_call_caution", cat: "alert_messages", pcat: "dms", group: "phone_call", shortLabel: "Caution Mobile", label: "Phone Call — Caution Mobile Usage" },

  { key: "smoking", cat: "alert_messages", pcat: "dms", group: "smoking", shortLabel: "Default", label: "Smoking — Detected While Driving" },
  { key: "smoking_inside", cat: "alert_messages", pcat: "dms", group: "smoking", shortLabel: "Inside Vehicle", label: "Smoking — Inside Vehicle" },

  { key: "fatigue", cat: "alert_messages", pcat: "dms", group: "fatigue", shortLabel: "Default", label: "Fatigue — Short Break" },
  { key: "fatigue_hp_drowsy", cat: "alert_messages", pcat: "dms", group: "fatigue", shortLabel: "🚨 HP Drowsiness", label: "Fatigue — 🚨 High Priority Drowsiness" },
  { key: "fatigue_hp_signs", cat: "alert_messages", pcat: "dms", group: "fatigue", shortLabel: "🚨 HP Fatigue Signs", label: "Fatigue — 🚨 High Priority Signs" },
  { key: "fatigue_hp_sleepy", cat: "alert_messages", pcat: "dms", group: "fatigue", shortLabel: "🚨 HP Sleepy", label: "Fatigue — 🚨 High Priority Sleepy" },
  { key: "fatigue_hp_fit", cat: "alert_messages", pcat: "dms", group: "fatigue", shortLabel: "🚨 HP Fit to Drive", label: "Fatigue — 🚨 Check Fit to Drive" },
  { key: "fatigue_hp_alertness", cat: "alert_messages", pcat: "dms", group: "fatigue", shortLabel: "🚨 HP Alertness", label: "Fatigue — 🚨 Reach Out Alertness" },

  { key: "distracted", cat: "alert_messages", pcat: "dms", group: "distracted", shortLabel: "Default", label: "Distracted — Near Location" },
  { key: "distracted_alert", cat: "alert_messages", pcat: "dms", group: "distracted", shortLabel: "Alert Distraction", label: "Distracted — Address Same" },
  { key: "distracted_not_focused", cat: "alert_messages", pcat: "dms", group: "distracted", shortLabel: "Not Focused", label: "Distracted — Not Focused on Road" },
  { key: "distracted_appears", cat: "alert_messages", pcat: "dms", group: "distracted", shortLabel: "Appears Distracted", label: "Distracted — Appears Distracted" },

  { key: "seatbelt", cat: "alert_messages", pcat: "dms", group: "seatbelt", shortLabel: "Default", label: "Seatbelt — Remind to Fasten" },
  { key: "seatbelt_safety", cat: "alert_messages", pcat: "dms", group: "seatbelt", shortLabel: "Safety Alert", label: "Seatbelt — Secured for Safety" },
  { key: "seatbelt_fasten", cat: "alert_messages", pcat: "dms", group: "seatbelt", shortLabel: "Ask to Fasten", label: "Seatbelt — Ask Driver to Fasten" },

  { key: "driver_missing", cat: "alert_messages", pcat: "dms", group: "driver_missing", shortLabel: "Default", label: "Driver Not Detected" },

  // ---- ADAS & FOG ----
  { key: "overspeeding", cat: "alert_messages", pcat: "adas", group: "overspeeding", shortLabel: "Default", label: "Overspeeding — Standard" },
  { key: "overspeeding_hp_speeding", cat: "alert_messages", pcat: "adas", group: "overspeeding", shortLabel: "🚨 HP Speeding", label: "Overspeeding — 🚨 High Priority Speeding" },
  { key: "overspeeding_hp_detected", cat: "alert_messages", pcat: "adas", group: "overspeeding", shortLabel: "🚨 HP Detected", label: "Overspeeding — 🚨 Alert Speed Detected" },
  { key: "overspeeding_hp_limit", cat: "alert_messages", pcat: "adas", group: "overspeeding", shortLabel: "🚨 HP Above Limit", label: "Overspeeding — 🚨 Above Limit" },
  { key: "fog_low_visibility", cat: "alert_messages", pcat: "adas", group: "fog_low_visibility", shortLabel: "🌫 Fog Alert", label: "🚨 High Priority — Low Visibility (Fog)" },
  { key: "generic", cat: "alert_messages", pcat: "adas", group: "generic", shortLabel: "Generic", label: "Generic Alert Template" },

  // ---- COMBINATIONS ----
  { key: "combo_seatbelt_phone", cat: "alert_messages", pcat: "combos", group: "combo_seatbelt_phone", shortLabel: "Seatbelt + Call", label: "Combo — Seatbelt & Phone Call" },
  { key: "combo_distracted_phone", cat: "alert_messages", pcat: "combos", group: "combo_distracted_phone", shortLabel: "Distracted + Call", label: "Combo — Distracted & Phone Call" },
  { key: "combo_distracted_seatbelt", cat: "alert_messages", pcat: "combos", group: "combo_distracted_seatbelt", shortLabel: "Distracted + Belt", label: "Combo — Distracted & Seatbelt" },
  { key: "combo_fatigue_phone", cat: "alert_messages", pcat: "combos", group: "combo_fatigue_phone", shortLabel: "Fatigue + Call", label: "Combo — Fatigue & Phone Usage" },

  // ---- CALLS, STATUS & CUSTOMER ----
  { key: "offline_call_not_responding", cat: "status_messages", pcat: "calls", group: "status", label: "📞 Tried Calling — Device Offline (Not Responding)" },
  { key: "customer_query_clarification", cat: "status_messages", pcat: "calls", group: "status", label: "💬 Customer Footage Request Clarification" },
  { key: "vehicle_active_aligned", cat: "status_messages", pcat: "calls", group: "status", label: "✅ Vehicle Active & Camera Functioning" },
  { key: "vehicle_online_position", cat: "status_messages", pcat: "calls", group: "status", label: "✅ Vehicle Online & Proper Position" },
  { key: "all_clear", cat: "status_messages", pcat: "calls", group: "status", label: "✅ Fleet Update — Active & Aligned" },
  { key: "alerts_summary", cat: "status_messages", pcat: "calls", group: "status", label: "✅ Fleet Update — Snapshot Summary" },
  { key: "all_offline", cat: "status_messages", pcat: "calls", group: "status", label: "🔴 Fleet Update — All Offline" },
];

const PROMPT_META_BY_KEY = new Map(PROMPT_CATALOG.map((p) => [p.key, p]));

const MISALIGN_CAM_LABELS = {
  driver: "Driver (DMS)",
  front: "Front Road (ADAS)",
  passenger: "Passenger",
  rear: "Rear",
  combo: "Multi-Cam",
};

const MISALIGN_TYPE_LABELS = {
  misaligned: "Misaligned",
  blurred: "Blurred",
  blocked: "Blocked",
};

function isMisalignTemplateKey(key) {
  if (!key) return false;
  return (
    key === "camera_misalignment" ||
    key.startsWith("camera_misaligned_") ||
    key.startsWith("camera_blurred_") ||
    key.startsWith("camera_blocked_") ||
    key.startsWith("tried_call_misalign_")
  );
}

function misalignMetaFromKey(key) {
  const entry = PROMPT_META_BY_KEY.get(key);
  if (entry && entry.misType) {
    return { type: entry.misType, camera: entry.cam || "driver", templateKey: key };
  }
  if (String(key || "").includes("blurred")) return { type: "blurred", camera: "driver", templateKey: key };
  if (String(key || "").includes("blocked")) return { type: "blocked", camera: "driver", templateKey: key };
  return { type: "misaligned", camera: "driver", templateKey: key || "camera_misalignment" };
}

function inferMisalignCameraFromChannel(channel) {
  const ch = String(channel || "").toLowerCase();
  if (/adas|front|road/.test(ch)) return "front";
  if (/pass/.test(ch)) return "passenger";
  if (/rear|back/.test(ch)) return "rear";
  return "driver";
}

function inferMisalignCameraFromAlert(alertType) {
  return [0, 1, 2, 3, 11].includes(Number(alertType)) ? "front" : "driver";
}

function getTemplatePool() {
  return {
    alert_messages: state.overview?.alert_templates || state.templatesCache?.alert_messages || {},
    status_messages: state.overview?.status_templates || state.templatesCache?.status_messages || {},
  };
}

function ensureBoldTeamMention(text) {
  return String(text || "").replace(/(?<!\*)(@(?:Team|TEAM))\b(?!\*)/g, "*$1*");
}

function renderTemplateEntry(category, key, extraVars = {}) {
  const pools = getTemplatePool();
  const pool = pools[category] || {};
  const tpl = pool[key] || (category === "alert_messages" ? pool.generic : "") || "";
  const st = state.overview?.live_status || {};
  const mention = ensureBoldTeamMention(extraVars.mention !== undefined ? extraVars.mention : (state.overview?.mapping?.mention || "*@Team*"));
  const nowDt = new Date();
  const rawVeh = extraVars.vehicle !== undefined ? extraVars.vehicle : (extraVars.vehicle_number || "");
  const vars = {
    mention,
    vehicle: rawVeh,
    vehicle_number: rawVeh,
    location: extraVars.location ?? "",
    speed: extraVars.speed ?? "",
    time: extraVars.time ?? nowClockTime(),
    alert_label: extraVars.alert_label ?? "Alert",
    running: st.running ?? 0,
    idle: st.idle ?? 0,
    stopped: st.stopped ?? 0,
    offline: st.offline ?? 0,
    live: st.live ?? 0,
    total: st.total ?? 0,
    alert_count: (state.overview?.alerts || []).length,
    date: nowDt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" }),
  };
  let out = String(tpl)
    .replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m))
    .replace(/\b(km\/hr?)\s+\1\b/gi, "$1")
    .trim();
  if (category === "status_messages") {
    out = out.replace(/\b1\s+Vehicles\s+are\s+active\b/g, "1 Vehicle is active");
  }
  return ensureBoldTeamMention(out);
}

function getApiBase() {
  const qsApi = new URLSearchParams(window.location.search).get("api");
  if (qsApi !== null) {
    const clean = qsApi.trim().replace(/\/+$/, "");
    if (clean) localStorage.setItem("cautio_api_base", clean);
    else localStorage.removeItem("cautio_api_base");
    return clean;
  }
  if (["127.0.0.1", "localhost"].includes(window.location.hostname)) return "";
  return (localStorage.getItem("cautio_api_base") || "http://127.0.0.1:8765").replace(/\/+$/, "");
}

function withApiBase(url) {
  if (!url) return url;
  if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:")) return url;
  const base = getApiBase();
  return base ? `${base}${url.startsWith("/") ? "" : "/"}${url}` : url;
}

// ---- CHROME EXTENSION BRIDGE ----
const REQUIRED_BRIDGE_VERSION = "1.8.30";
function compareSemver(a, b) {
  const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
const _bridgePending = new Map();
window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data) return;
  if (event.data.type === "CAUTIO_BRIDGE_READY") {
    state.bridgeAvailable = true;
    if (event.data.version) state.bridgeVersion = String(event.data.version);
    return;
  }
  if (event.data.type === "CAUTIO_BRIDGE_RES" && _bridgePending.has(event.data.id)) {
    const { resolve } = _bridgePending.get(event.data.id);
    _bridgePending.delete(event.data.id);
    resolve(event.data);
  }
});

function detectBridge() {
  return new Promise((resolve) => {
    if (state.bridgeAvailable) return resolve(true);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(state.bridgeAvailable);
    };
    const ping = () => {
      if (state.bridgeAvailable) return finish();
      window.postMessage({ type: "CAUTIO_BRIDGE_PING" }, "*");
    };
    ping();
    setTimeout(ping, 180);
    setTimeout(ping, 420);
    setTimeout(finish, 780);
  });
}

function bridgeCall(type, extra = {}, timeoutMs = 45000, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new DOMException("Aborted", "AbortError"));
    }
    const id = `br_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let onAbort = null;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      _bridgePending.delete(id);
      cleanup();
      reject(new Error("Chrome Bridge timed out"));
    }, timeoutMs);
    if (signal) {
      onAbort = () => {
        _bridgePending.delete(id);
        cleanup();
        reject(new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    _bridgePending.set(id, {
      resolve: (res) => {
        cleanup();
        resolve(res);
      },
    });
    window.postMessage({ type, id, ...extra }, "*");
  });
}

function bridgeFetch(path, method = "GET", body = null, timeoutMs = 30000) {
  return bridgeCall("CAUTIO_BRIDGE_REQ", { path, method, body }, timeoutMs);
}

function isVideoMediaUrl(url) {
  const s = String(url || "").trim().toLowerCase();
  if (!s) return false;
  if (s.includes("/api/video-thumb")) return false;
  if (s.startsWith("data:video/")) return true;
  if (/\.(mp4|webm|mov|m4v|3gp)(\?|#|$)/i.test(s)) return true;
  if (s.includes("/api/image?url=")) {
    try {
      const inner = decodeURIComponent(s.split("url=")[1] || "");
      return /\.(mp4|webm|mov|m4v|3gp)(\?|#|$)/i.test(inner);
    } catch {}
  }
  return false;
}

function inferMimeFromUrl(url) {
  const raw = String(url || "").toLowerCase();
  if (raw.includes("/api/video-thumb")) return "image/jpeg";
  const s = raw.split("?")[0].split("#")[0];
  if (s.endsWith(".webm")) return "video/webm";
  if (s.endsWith(".mov")) return "video/quicktime";
  if (s.endsWith(".mp4") || s.endsWith(".m4v")) return "video/mp4";
  if (s.endsWith(".png")) return "image/png";
  if (s.endsWith(".webp")) return "image/webp";
  return "";
}

function cacheImageDataUrl(key, dataUrl) {
  if (!key || !dataUrl || String(dataUrl).startsWith("data:video/")) return;
  if (state.imageDataUrlCache.has(key)) state.imageDataUrlCache.delete(key);
  state.imageDataUrlCache.set(key, dataUrl);
  while (state.imageDataUrlCache.size > 30) {
    const oldest = state.imageDataUrlCache.keys().next().value;
    state.imageDataUrlCache.delete(oldest);
  }
}

async function fetchImageAsDataUrl(url) {
  if (!url) return "";
  if (url.startsWith("data:")) return url;
  const resolved = withApiBase(url);
  if (state.imageDataUrlCache.has(resolved)) {
    return state.imageDataUrlCache.get(resolved);
  }
  if (state.imageDataUrlInflight.has(resolved)) {
    return state.imageDataUrlInflight.get(resolved);
  }
  const job = (async () => {
    const isVid = isVideoMediaUrl(resolved);
    const fixDataUrlMime = (rawDataUrl) => {
      const s = String(rawDataUrl || "");
      if (s.startsWith("data:application/octet-stream") || s.startsWith("data:binary/octet-stream")) {
        const inferred = inferMimeFromUrl(resolved) || (isVid ? "video/mp4" : "image/jpeg");
        return s.replace(/^data:[^;,]+/, `data:${inferred}`);
      }
      return s;
    };
    try {
      const resp = await fetch(resolved);
      if (!resp.ok) throw new Error(`Failed loading media ${resolved}`);
      const blob = await resp.blob();
      const rawDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("Media encode error"));
        reader.readAsDataURL(blob);
      });
      const dataUrl = fixDataUrlMime(rawDataUrl);
      cacheImageDataUrl(resolved, dataUrl);
      return dataUrl;
    } catch (err) {
      if (state.bridgeAvailable && (resolved.startsWith("http://") || resolved.startsWith("https://"))) {
        const br = await bridgeCall("CAUTIO_BRIDGE_FETCH_IMAGE", { url: resolved }, isVid ? 60000 : 20000);
        if (br && br.ok && br.dataUrl) {
          const dataUrl = fixDataUrlMime(br.dataUrl);
          cacheImageDataUrl(resolved, dataUrl);
          return dataUrl;
        }
      }
      if (isVid && !url.startsWith("/api/image") && (url.startsWith("http://") || url.startsWith("https://"))) {
        const proxied = withApiBase(`/api/image?url=${encodeURIComponent(url)}`);
        const r2 = await fetch(proxied);
        if (r2.ok) {
          const b2 = await r2.blob();
          const d2 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.onerror = () => reject(new Error("Media encode error"));
            reader.readAsDataURL(b2);
          });
          return fixDataUrlMime(d2);
        }
      }
      throw err;
    } finally {
      state.imageDataUrlInflight.delete(resolved);
    }
  })();
  state.imageDataUrlInflight.set(resolved, job);
  return job;
}

function prefetchImageDataUrl(url) {
  if (!url || url.startsWith("data:") || isVideoMediaUrl(url)) return;
  const resolved = withApiBase(url);
  if (state.imageDataUrlCache.has(resolved) || state.imageDataUrlInflight.has(resolved)) return;
  fetchImageAsDataUrl(url).catch(() => {});
}

function reportWaTelemetry(payload) {
  try {
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ac) setTimeout(() => ac.abort(), 3000);
    fetch(withApiBase("/api/whatsapp/ui-report"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
      ...(ac ? { signal: ac.signal } : {}),
    }).catch(() => {});
  } catch {}
}

async function shouldUseChromeWaBridge() {
  if (state.settings.dry_run || !state.bridgeAvailable) return false;
  if (state.connections.whatsapp?.via === "chrome-bridge-hub") return false;
  if (state.chromeOnly || state.connections.whatsapp?.via === "chrome-bridge") return true;
  const waBr = await bridgeCall("CAUTIO_BRIDGE_WA_STATUS", {}, 3500).catch(() => null);
  if (waBr && waBr.connected) {
    state.connections.whatsapp = { connected: true, state: "connected", via: "chrome-bridge" };
    return true;
  }
  return false;
}

function makeWaRequestId(prefix = "wa") {
  return prefix + "_" + crypto.randomUUID();
}

function waBusy() {
  return _waStagingInFlight || state.waConfirmInFlight || state.inFlightActions.has("flush_queue");
}

function wasRecentlySentDuplicate(post) {
  return waGuard.isDuplicate ? waGuard.isDuplicate(post) : waGuard.relevant(post)?.status === "sent";
}

function isQueuedDuplicate(post) {
  const prepared = waGuard.prepare(post);
  const key = prepared.waKey;
  const vKey = waGuard.vehicleKey ? waGuard.vehicleKey(prepared) : "";
  return state.queue.some(q => {
    const qp = waGuard.prepare(q);
    return qp.waKey === key || (vKey && waGuard.vehicleKey && waGuard.vehicleKey(qp) === vKey);
  });
}

function recordManualPost(post, target) {
  if (post.dry_run) return;
  api("/api/outbox/record", {
    method:"POST",
    body:JSON.stringify({kind:post.kind, dry_run:false, target, client:post.client,
      summary_id:post.summary_id,wa_scope:post.waScope,alert_id:post.alert_id,
      message:post.message,images:post.images || [],result:"Operator checked the sent message in WhatsApp"}),
  }).then(() => refreshOutboxCount()).catch(() => toast("Could not update the outbox. Do not resend.", "warn"));
}

function reportWaTrace(payload) {
  try {
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ac) setTimeout(() => ac.abort(), 3000);
    fetch(withApiBase("/api/whatsapp/trace"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
      ...(ac ? { signal: ac.signal } : {}),
    }).catch(() => {});
  } catch {}
}

async function dispatchWhatsAppPost({ client, alert_id = null, vehicle_number = "", alert_type = "", message, images = [], kind = "whatsapp_alert", action = "send", expected_title = "", stage_id = "", media_sig = "", request_id = "", whatsapp_group = "", whatsapp_link = "", retry_of = "", summary_id = "", waScope = "", dry_run = state.settings.dry_run }) {
  const cleanMessage = ensureBoldTeamMention(message);
  const reqId = String(request_id || makeWaRequestId(action));
  const effMediaSig = media_sig || String((images || [])[0] || "");
  const useChromeWa = await shouldUseChromeWaBridge();
  if (dry_run !== state.settings.dry_run) throw Error("Posting mode changed. Review the post and retry.");
  if (useChromeWa) {
    const t0 = Date.now();
    const hasOverrideTarget = Boolean(whatsapp_group || whatsapp_link);
    const groupName = hasOverrideTarget ? String(whatsapp_group || "") : (state.overview?.mapping?.whatsapp_group || "");
    const groupLink = hasOverrideTarget ? String(whatsapp_link || "") : (state.overview?.mapping?.whatsapp_link || "");
    if (!groupName && !groupLink) throw Error("Set a WhatsApp group for this client first.");
    if (state.bridgeVersion && compareSemver(state.bridgeVersion, REQUIRED_BRIDGE_VERSION)<0) {
      throw Error("Load Chrome Bridge " + REQUIRED_BRIDGE_VERSION + " and refresh Fleet Swipe and WhatsApp before posting.");
    }
    const dataUrls = [];
    if (action !== "confirm") {
      for (const u of images || []) {
        const data = await fetchImageAsDataUrl(u);
        if (!data || !/^data:(image|video)\/[^,]+,.+/i.test(data)) throw Error("Attachment unavailable. Nothing was sent.");
        dataUrls.push(data);
      }
    }
    const res = await bridgeCall("CAUTIO_BRIDGE_WA_SEND", {
      payload: {
        action, client, retry_of, summary_id,
        alert_id,
        vehicle_number,
        alert_type,
        stage_id,
        request_id: reqId,
        media_sig: effMediaSig,
        group_name: groupName,
        group_link: groupLink,
        expected_title,
        message: cleanMessage,
        images: dataUrls,
      },
    }, 120000).catch(error => {
      error.sendAttempted = action !== "stage";
      throw error;
    });
    reportWaTrace({
      action,
      client,
      alert_id,
      stage_id: res?.stage_id || stage_id || "",
      ok: !!res?.ok,
      duplicateBlocked: !!res?.duplicateBlocked,
      sendAttempted: !!res?.sendAttempted,
      ms: Date.now() - t0,
      wa_ver: state.connections?.whatsapp?.wa_ver || state.bridgeVersion || "",
      timings: res?.timings || null,
      error: res?.error || null,
    });
    if (res.ui_report || !res.ok) {
      reportWaTelemetry({
        ...(res.ui_report || {}),
        error: res.error || null,
        action,
        client,
      });
    }
    if (!res.ok) {
      const err = new Error(res.error || "WhatsApp Chrome Bridge send failed");
      err.duplicateBlocked = !!res.duplicateBlocked;
      err.request_id = res.request_id;
      err.sendAttempted = !!res.sendAttempted || (action !== "stage" && (res.status === 0 || res.contextInvalidated));
      err.busy = !!res.busy;
      throw err;
    }
    if (action === "stage") {
      return { ok: true, staged: true, ...res };
    }
    if (!waGuard.completed(res, reqId)) throw Object.assign(Error("The bridge did not return a matching Send response."),{sendAttempted:true});
    api("/api/outbox/record", {
      method: "POST",
      body: JSON.stringify({
        kind, summary_id, wa_scope:waScope, request_id:reqId,
        dry_run: false,
        target: res.resolved_title || groupName || groupLink,
        client,
        alert_id,
        message: cleanMessage,
        images,
        result: `Submitted to WhatsApp (${res.sent_with_media ?? (images?.length || 0)} image(s))`,
      }),
    })
      .then(() => refreshOutboxCount())
      .catch(() => {});
    return { ok: true, dry_run: false, outboxQueued: true, ...res };
  }

  return api("/api/whatsapp/send", {
    method: "POST",
    body: JSON.stringify({
      client,
      alert_id, vehicle_number, alert_type,
      stage_id,
      media_sig: effMediaSig,
      request_id: reqId, retry_of, summary_id, wa_scope:waScope, expected_dry_run:dry_run,
      message: cleanMessage,
      images,
      kind,
      action,
      expected_title,
      ...(whatsapp_group ? { whatsapp_group } : {}),
      ...(whatsapp_link ? { whatsapp_link } : {}),
    }),
  }).catch(error => {
    if (action !== "stage" && !dry_run && !error.responseReceived) error.sendAttempted = true;
    throw error;
  });
}

function shouldStageBeforeSend() {
  return !!state.settings.wa_confirm_mode && !state.settings.dry_run && state.settings.whatsapp_mode === "auto";
}

function openWaConfirmModal(postParams, stageRes, onCompleted) {
  $("modal-misalign").classList.add("hidden");
  $("modal-prompts")?.classList.add("hidden");
  $("modal-composer")?.classList.add("hidden");
  state.pendingWaConfirm = { postParams, stageRes, onCompleted };
  const targetName = stageRes.resolved_title || state.overview?.mapping?.whatsapp_group || postParams.client;
  const statusEl = $("wa-confirm-status");
  const hasMedia = (postParams.images || []).length > 0;
  const manual = !!stageRes.copyOnly;
  $("wa-confirm-hint").textContent = manual ? "Manual WhatsApp" : "Staged in WhatsApp Web";
  $("wa-confirm-title").textContent = manual ? "Verify your message" : "Confirm & send";
  $("btn-wa-confirm-send").classList.toggle("hidden",manual);
  const isVideo = postParams.media_kind === "video" || (hasMedia && isVideoMediaUrl(postParams.images[0]));
  if (manual) {
    statusEl.textContent = "Copied text only. Send it in " + targetName + (hasMedia ? " with the attachment" : "") + ". Confirm here once you see a sent check mark.";
  } else if (stageRes.send_button_found === false) {
    statusEl.textContent = `Staged in '${targetName}' — preview opened, click Send inside WhatsApp if button isn't detected automatically, then click 'Already sent in WhatsApp'.`;
  } else {
    statusEl.textContent = `Ready in '${targetName}' — text pasted & ${hasMedia ? (isVideo ? "video attached" : "image attached") : "ready"}. Inspect WhatsApp Web, then choose Confirm & send.`;
  }

  const imgWrap = $("wa-confirm-img-wrap");
  const imgEl = $("wa-confirm-img");
  const vidEl = $("wa-confirm-video");
  if (hasMedia) {
    imgWrap.classList.remove("hidden");
    const resolved = withApiBase(postParams.images[0]);
    if (isVideo && vidEl) {
      imgEl.classList.add("hidden");
      imgEl.removeAttribute("src");
      vidEl.classList.remove("hidden");
      vidEl.src = resolved;
    } else {
      if (vidEl) {
        vidEl.pause();
        vidEl.classList.add("hidden");
        vidEl.removeAttribute("src");
      }
      imgEl.classList.remove("hidden");
      imgEl.src = state.imageDataUrlCache.get(resolved) || resolved;
    }
  } else {
    imgWrap.classList.add("hidden");
    imgEl.removeAttribute("src");
    if (vidEl) {
      vidEl.pause();
      vidEl.classList.add("hidden");
      vidEl.removeAttribute("src");
    }
  }
  $("wa-confirm-caption").value = postParams.message || "";
  $("btn-wa-confirm-send").disabled = manual;
  $("btn-wa-confirm-send").textContent = "Confirm & send";
  $("modal-wa-confirm").classList.remove("hidden");
  $(manual ? "btn-wa-confirm-cancel" : "btn-wa-confirm-send").focus({ preventScroll: true });
}

let _waStagingInFlight = false;

async function executeWithConfirmFlow(postParams, onCompleted) {
  if (waBusy() || state.crmSaving || state.pendingWaConfirm) {
    toast("Finish the current WhatsApp action first.", "warn");
    return {busy:true};
  }
  const p = waGuard.prepare(postParams);
  if (waGuard.block(p)) return {duplicateBlocked:true};
  if (isQueuedDuplicate(p)) {
    toast("This post is in your queue.","warn");
    return {duplicateBlocked:true};
  }
  if (!p.dry_run && state.settings.whatsapp_mode === "manual") {
    _waStagingInFlight = true;
    try {
      if (!await copyToClipboard(p.message)) return {busy:true};
      openWaConfirmModal(p,{copyOnly:true,resolved_title:p.whatsapp_group || p.whatsapp_link},onCompleted);
      return {staged:true};
    } finally { _waStagingInFlight=false; }
  }
  if (shouldStageBeforeSend()) {
    _waStagingInFlight = true;
    try {
      toast("Preparing your post in WhatsApp…");
      const stageRes = await dispatchWhatsAppPost({...p,action:"stage",request_id:makeWaRequestId("stage"),
        retry_of:waGuard.relevant(p)?.retry_of || ""});
      if (!stageRes?.staged || !stageRes.stage_id) throw Error("WhatsApp did not confirm the draft. Check the group.");
      openWaConfirmModal(p,stageRes,onCompleted);
      return {staged:true};
    } catch (error) {
      waGuard.draftFailed(p,onCompleted,error);
      throw error;
    } finally { _waStagingInFlight = false; }
  }
  state.waConfirmInFlight = true;
  try { return await waGuard.run({...p,action:"send"},onCompleted); }
  finally { state.waConfirmInFlight = false; }
}

window.sendComposerWhatsApp = async ({ target, text }) => {
  const cleanTarget = String(target || "").trim();
  const isLink = /^https?:\/\/|chat\.whatsapp\.com/i.test(cleanTarget);
  const groupName = isLink ? "" : cleanTarget;
  const groupLink = isLink ? cleanTarget : "";
  return await executeWithConfirmFlow(
    {
      client: groupName || "CC & Support",
      alert_id: null,
      message: text,
      images: [],
      kind: "cc_support_message",
      expected_title: groupName,
      whatsapp_group: groupName,
      whatsapp_link: groupLink,
    },
    (res) => {
      if (res?.dry_run) {
        toast(`Dry-run prepared message for ${cleanTarget}`, "ok");
      } else {
        toast(`Message submitted to ${cleanTarget}`, "ok");
      }
    }
  );
};

function removeQueuedPost(item, posted = false) {
  const index = state.queue.indexOf(item);
  if (index < 0) return;
  state.queue.splice(index,1);
  if (posted) {
    state.postedCount++;
    if (item.is_fatigue) state.fatiguePostedCount++;
  }
  updateDonePill();
  $("stat-queued").textContent = state.queue.length;
  renderQueueDrawer();
}

async function flushWhatsAppQueue(items) {
  if (waBusy() || state.pendingWaConfirm || state.postActionInFlight) throw Error("A WhatsApp action is already running.");
  state.inFlightActions.add("flush_queue");
  let sent = 0;
  try {
    // Commit each receipt separately. Never replay the successful prefix of a batch.
    for (const item of [...items]) {
      if (!state.queue.includes(item) || item.client !== state.activeClient ||
          item.dry_run !== state.settings.dry_run || item.waScope !== waGuard.scope()) {
        throw Error("Queue changed. Check the client and working hour before posting.");
      }
      if (wasRecentlySentDuplicate(item)) {
        throw Error("A queued post was already sent. Remove that item and review the remaining queue.");
      }
      await waGuard.run({...item,action:"send"}, () => removeQueuedPost(item,true));
      sent++;
    }
    return {ok:true,dry_run:state.settings.dry_run,sent};
  } finally {
    state.inFlightActions.delete("flush_queue");
  }
}

function toast(msg, type = "ok", durationMs = null) {
  if (typeof window.showLiquidToast === "function") {
    return window.showLiquidToast(msg, type, durationMs);
  }
  const el = document.createElement("div");
  el.className = `toast ${type === "err" ? "err" : type === "warn" ? "warn" : ""}`;
  el.textContent = msg;
  $("toast-host").appendChild(el);
  const wait = durationMs ?? (type === "err" ? 7500 : type === "warn" ? 5000 : 3600);
  setTimeout(() => el.remove(), wait);
}

function getBridgeTimeoutMs(url) {
  if (url === "/api/health") return 3500;
  if (url.startsWith("/api/client/snapshots") && !url.includes("/status")) return 180000;
  if (url.startsWith("/api/whatsapp/flush-queue")) return 180000;
  if (url.startsWith("/api/client/overview") || url.startsWith("/api/whatsapp/send")) return 125000;
  return 45000;
}

async function api(url, opts = {}) {
  if (window.FleetDemo?.handles(url, opts, state.settings?.data_source)) {
    const demoRes = window.FleetDemo.handle(url, opts, state.settings);
    if (demoRes) return demoRes;
  }
  const callViaBridge = async () => {
    const parsedBody = opts.body ? JSON.parse(opts.body) : null;
    const data = await bridgeCall(
      "CAUTIO_BRIDGE_LOCAL_API",
      { path: url, method: opts.method || "GET", body: parsedBody },
      getBridgeTimeoutMs(url),
      opts.signal || null,
    );
    if (!data || data.ok === false) {
      const err = new Error(data?.error || "Chrome Bridge API failed");
      err.responseReceived = !!data && data.status !== 0;
      err.request_id = data?.request_id;
      err.duplicateBlocked = !!data?.duplicateBlocked;
      err.sendAttempted = !!data?.sendAttempted;
      err.busy = !!data?.busy;
      throw err;
    }
    return data;
  };

  if ((state.chromeOnly || state.preferBridgeProxy) && state.bridgeAvailable) {
    return callViaBridge();
  }

  let res;
  let localTimer = null;
  let fetchSignal = opts.signal || null;
  if (!fetchSignal && url === "/api/health" && typeof AbortController !== "undefined") {
    const ac = new AbortController();
    fetchSignal = ac.signal;
    localTimer = setTimeout(() => ac.abort(), 5000);
  }
  try {
    res = await fetch(withApiBase(url), {
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...(state.auth?.token ? { "X-Auth-Token": state.auth.token } : {}),
        ...(opts.headers || {}),
      },
      ...opts,
      ...(fetchSignal ? { signal: fetchSignal } : {}),
    });
  } catch (err) {
    if (localTimer) clearTimeout(localTimer);
    if (err && err.name === "AbortError" && opts.signal?.aborted) throw err;
    // A lost HTTP reply does not imply the write failed. Never replay it via Chrome.
    if (["/api/whatsapp/send","/api/whatsapp/flush-queue","/api/crm/save"].includes(url)) throw err;
    if (!state.bridgeAvailable) {
      await detectBridge();
    }
    if (state.bridgeAvailable) {
      const brData = await callViaBridge();
      state.chromeOnly = Boolean(brData && brData.chrome_only);
      state.preferBridgeProxy = true;
      return brData;
    }
    const base = getApiBase();
    if (base) {
      throw new Error(`Cannot reach backend at ${base} — start cautio-fleet-backend or reload Chrome Bridge extension.`);
    }
    throw err;
  } finally {
    if (localTimer) clearTimeout(localTimer);
  }
  const data = await res.json().catch(() => ({}));
  if (data?.auth_required) {
    lockProtectedViews(false);
  }
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.responseReceived = res.status < 500 && data.ok === false;
    err.request_id = data?.request_id;
    err.duplicateBlocked = !!data?.duplicateBlocked;
    err.sendAttempted = !!data?.sendAttempted;
    err.busy = !!data?.busy;
    err.authRequired = !!data?.auth_required;
    throw err;
  }
  return data;
}

// ---- AUTHENTICATOR LOCK FOR PROTECTED VIEWS ----

const AUTH_SESSION_KEY = "cautio_auth_session_v1";
const PROTECTED_TABS = new Set(["mappings", "templates", "outbox", "break-manager", "admin"]);
const PROTECTED_LABELS = {
  "break-manager": "Break Manager",
  admin: "Admin panel",
  mappings: "Client mapping",
  templates: "Message templates",
  outbox: "Outbox history",
  prompts: "Sheet Prompts Library",
};
let _authInitPromise = null;

function loadStoredAuthToken() {
  try {
    return sessionStorage.getItem(AUTH_SESSION_KEY) || "";
  } catch {
    return "";
  }
}

function saveStoredAuthToken(token) {
  try {
    if (token) sessionStorage.setItem(AUTH_SESSION_KEY, token);
    else sessionStorage.removeItem(AUTH_SESSION_KEY);
  } catch {}
}

async function authFetch(action, payload = {}) {
  const token = state.auth?.token || loadStoredAuthToken();
  const method = action === "status" && !Object.keys(payload).length ? "GET" : "POST";
  const urlPath = method === "GET" ? "/api/auth?action=status" : "/api/auth";
  const reqOpts = {
    method,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-Auth-Token": token } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify({ action, ...payload }) } : {}),
  };

  const isLocalHost = ["127.0.0.1", "localhost"].includes(window.location.hostname);
  const localEndpoint = withApiBase(urlPath);
  const candidates = [urlPath];
  if (!isLocalHost && localEndpoint && localEndpoint !== urlPath) {
    candidates.push(localEndpoint);
  }

  let lastErr = null;
  for (const endpoint of candidates) {
    try {
      const res = await fetch(endpoint, reqOpts);
      const data = await res.json().catch(() => ({}));
      if (res.status >= 500 || res.status === 404) {
        lastErr = new Error(data.error || `Authenticator service unavailable (${res.status})`);
        continue;
      }
      if (!res.ok || data.ok === false) {
        const err = new Error(data.error || `Authentication failed (${res.status})`);
        err.status = res.status;
        throw err;
      }
      return data;
    } catch (err) {
      if (err?.status && err.status < 500 && err.status !== 404) throw err;
      lastErr = err;
    }
  }
  throw lastErr || new Error("Authenticator service unreachable.");
}

function syncAuthUI() {
  const unlocked = Boolean(state.auth?.unlocked);
  const configured = Boolean(state.auth?.configured);
  document.body.classList.toggle("site-locked", !unlocked);
  if (!unlocked) {
    $("camera-gallery")?.close();
    $("wa-resolution")?.close();
  }
  document.body.classList.toggle("auth-unlocked", unlocked);
  const lockBtn = $("btn-auth-lock");
  const resetBtn = $("btn-auth-reset");
  if (lockBtn) lockBtn.classList.toggle("hidden", !unlocked);
  if (resetBtn) resetBtn.classList.toggle("hidden", !(unlocked && configured));
}

async function initAuth() {
  state.auth.token = loadStoredAuthToken();
  syncAuthUI();
  try {
    const res = await authFetch("status");
    state.auth.configured = Boolean(res.configured);
    state.auth.unlocked = Boolean(res.configured && res.unlocked);
    if (!state.auth.unlocked) {
      state.auth.token = "";
      saveStoredAuthToken("");
    }
  } catch {
    state.auth.unlocked = false;
  }
  syncAuthUI();
  return state.auth;
}

function setAuthError(msg = "") {
  const errEl = $("auth-error");
  if (!errEl) return;
  errEl.textContent = msg;
  errEl.classList.toggle("hidden", !msg);
}

function renderAuthSetupKey(setupData) {
  const qrWrap = $("auth-qr-wrap");
  const keyEl = $("auth-setup-key");
  if (qrWrap) {
    if (typeof window.renderQrSvg === "function" && setupData?.otpauth_uri) {
      qrWrap.innerHTML = window.renderQrSvg(setupData.otpauth_uri, { size: 196 });
    } else {
      qrWrap.innerHTML = `<div class="muted text-xs">QR generator unavailable — use setup key below.</div>`;
    }
  }
  if (keyEl) keyEl.textContent = setupData?.secret_formatted || "";
}

function applyAuthModalView(mode, targetLabel = "") {
  state.auth.mode = mode;
  setAuthError("");
  const input = $("auth-code-input");
  if (input) input.value = "";
  const setupPanel = $("auth-setup-panel");
  const switchResetBtn = $("btn-auth-switch-reset");
  const regenBtn = $("btn-auth-regen-key");
  const eyebrow = $("auth-modal-eyebrow");
  const title = $("auth-modal-title");
  const desc = $("auth-modal-desc");
  const label = $("auth-code-label");
  const submit = $("btn-auth-submit");

  if (mode === "setup") {
    const isRepair = Boolean(state.auth.resetActive);
    eyebrow.textContent = isRepair ? "Re-pair authenticator" : "One-time setup";
    title.textContent = isRepair ? "Pair new Authenticator App" : "Set up Authenticator App";
    desc.textContent = isRepair
      ? "Scan the new QR code in your authenticator app and enter its 6-digit code to replace the old one."
      : "Scan this QR code once in your authenticator app, then enter the 6-digit code to sign in to Fleet Swipe.";
    label.textContent = "6-digit code from your app";
    submit.textContent = isRepair ? "Save & Unlock" : "Activate & Sign in";
    setupPanel?.classList.remove("hidden");
    switchResetBtn?.classList.add("hidden");
    regenBtn?.classList.toggle("hidden", isRepair);
  } else if (mode === "reset_verify") {
    eyebrow.textContent = "Re-pair authenticator";
    title.textContent = "Verify current Authenticator";
    desc.textContent = "Enter the 6-digit code from your current authenticator app before generating a new QR code.";
    label.textContent = "Current 6-digit code";
    submit.textContent = "Continue";
    setupPanel?.classList.add("hidden");
    switchResetBtn?.classList.add("hidden");
  } else {
    eyebrow.textContent = "Authenticator sign-in";
    title.textContent = "Sign in to Fleet Swipe";
    desc.textContent = "Enter the 6-digit code from your authenticator app to sign in. CRM and Cautio AI will connect automatically (WhatsApp stays manual).";
    label.textContent = "6-digit authenticator code";
    submit.textContent = "Sign in";
    setupPanel?.classList.add("hidden");
    switchResetBtn?.classList.toggle("hidden", !state.auth.configured);
  }
}

async function openAuthModal({ mode = null, onUnlocked = null, targetLabel = "" } = {}) {
  if (_authInitPromise) {
    try { await _authInitPromise; } catch {}
  }
  state.auth.pendingAction = typeof onUnlocked === "function" ? onUnlocked : null;
  state.auth.pendingLabel = targetLabel || "";
  state.auth.resetActive = mode === "reset_verify";

  let effectiveMode = mode;
  if (!effectiveMode) {
    effectiveMode = state.auth.configured ? "unlock" : "setup";
  }

  applyAuthModalView(effectiveMode, targetLabel);
  $("modal-auth").classList.remove("hidden");
  $("auth-code-input")?.focus();

  if (effectiveMode === "setup") {
    try {
      const setupData = await authFetch("setup_start");
      if (setupData.configured) {
        state.auth.configured = true;
        syncAuthUI();
        applyAuthModalView("unlock", targetLabel);
      } else {
        renderAuthSetupKey(setupData);
      }
    } catch (err) {
      setAuthError(err.message || "Could not start authenticator setup.");
    }
  }
}

async function requireProtectedAuth(onUnlocked, targetLabel = "") {
  if (_authInitPromise) {
    try { await _authInitPromise; } catch {}
  }
  if (state.auth.unlocked) {
    onUnlocked?.();
    return true;
  }
  await openAuthModal({ onUnlocked, targetLabel });
  return false;
}

function lockProtectedViews(showToast = true) {
  fleetAdmin.lock();
  postingCache = null;
  state.auth.unlocked = false;
  state.auth.token = "";
  state.auth.pendingAction = null;
  state.auth.resetActive = false;
  saveStoredAuthToken("");
  state.clients = [];
  state.activeClient = null;
  state.overview = null;
  state.connections = { crm: {}, cautio: {}, whatsapp: {} };
  renderConnectionsUI();
  if ($("crm-saved-creds")) $("crm-saved-creds").textContent = "";
  if ($("cautio-saved-creds")) $("cautio-saved-creds").textContent = "";
  if ($("inp-crm-pass")) $("inp-crm-pass").value = "";
  if ($("inp-cautio-pass")) $("inp-cautio-pass").value = "";
  if ($("inp-crm-token")) $("inp-crm-token").value = "";
  if ($("client-list")) $("client-list").innerHTML = "";
  if ($("mappings-tbody")) $("mappings-tbody").innerHTML = "";
  if ($("templates-form")) $("templates-form").innerHTML = "";
  if ($("outbox-list")) $("outbox-list").innerHTML = "";
  if ($("prompts-library-list")) $("prompts-library-list").innerHTML = "";
  document.querySelectorAll(".modal-backdrop:not(#modal-auth)").forEach((m) => m.classList.add("hidden"));
  activateTab("deck", { skipAuth: true });
  syncAuthUI();
  openAuthModal();
  if (showToast) toast("Signed out & locked");
}

function renderSavedCredsUI(summary) {
  const crmEl = $("crm-saved-creds");
  const cautioEl = $("cautio-saved-creds");
  if (crmEl) {
    const c = summary?.crm || {};
    crmEl.textContent = c.configured
      ? `Auto-login saved: ${c.empId}${c.source === "env" ? " (.env)" : ""}`
      : "Auto-login not saved yet";
    if ($("inp-crm-empid") && !$("inp-crm-empid").value && c.empId) {
      $("inp-crm-empid").value = c.empId;
    }
  }
  if (cautioEl) {
    const m = summary?.cautio || {};
    cautioEl.textContent = m.configured
      ? `Auto-login saved: ${m.username}${m.source === "env" ? " (.env)" : ""}`
      : "Auto-login not saved yet";
    if ($("inp-cautio-user") && !$("inp-cautio-user").value && m.username) {
      $("inp-cautio-user").value = m.username;
    }
  }
}

async function loadSavedCredsSummary() {
  if (!state.auth?.unlocked) return;
  try {
    const res = await authFetch("credentials_get");
    renderSavedCredsUI(res);
  } catch {}
}

async function saveAutoLoginCreds({ crm = null, cautio = null, silent = false } = {}) {
  const payload = {};
  if (crm) payload.crm = crm;
  if (cautio) payload.cautio = cautio;
  const res = await authFetch("credentials_save", payload);
  renderSavedCredsUI(res);
  if (!silent) toast("Auto-login credentials saved securely");
  return res;
}

async function autoLoginPlatforms({ manualTrigger = false } = {}) {
  if (!state.auth?.unlocked || state.auth?.autoLoginInFlight) return null;
  state.auth.autoLoginInFlight = true;
  const btn = $("btn-auto-login-now");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Signing in…";
  }
  try {
    let result = null;
    const useChromeBridge = state.chromeOnly && state.bridgeAvailable;

    if (useChromeBridge) {
      let resolved = { crm: {}, cautio: {} };
      try {
        resolved = await authFetch("credentials_resolve");
      } catch {}
      const crmConnected = Boolean(state.connections?.crm?.connected);
      const cautioConnected = Boolean(state.connections?.cautio?.connected);
      const hasCrmCreds = Boolean(resolved?.crm?.empId && resolved?.crm?.password);
      const hasCautioCreds = Boolean(resolved?.cautio?.username && resolved?.cautio?.password);
      if ((crmConnected && cautioConnected) && !manualTrigger) {
        return { ok: true, crm: { ok: true, status: "already_connected" }, cautio: { ok: true, status: "already_connected" } };
      }
      if ((!crmConnected && !hasCrmCreds) && (!cautioConnected && !hasCautioCreds)) {
        if (manualTrigger) toast("Save CRM / Cautio AI credentials in Connections first.", "warn");
        return null;
      }
      result = await bridgeCall("CAUTIO_BRIDGE_AUTO_LOGIN", {
        payload: { crm: resolved.crm || {}, cautio: resolved.cautio || {} },
      }, 45000);
    } else {
      let resolved = {};
      try {
        const r = await authFetch("credentials_resolve");
        if (r?.crm?.empId || r?.cautio?.username) {
          resolved = { crm: r.crm, cautio: r.cautio };
        }
      } catch {}
      result = await api("/api/connect/auto-login", {
        method: "POST",
        body: JSON.stringify(resolved),
      });
    }

    if (result) {
      const via = useChromeBridge ? "chrome-bridge" : "backend";
      if (result.crm?.connected) {
        state.connections.crm = { connected: true, user: result.crm.user || null, via };
      }
      if (result.cautio?.connected) {
        state.connections.cautio = { connected: true, user: result.cautio.user || null, via };
      }
      renderConnectionsUI();
      const parts = [];
      let hasErr = false;
      const fmt = (name, r) => {
        if (!r) return;
        if (r.status === "logged_in") parts.push(`${name} logged in`);
        else if (r.status === "already_connected" && manualTrigger) parts.push(`${name} already signed in`);
        else if (r.status === "missing_credentials" && manualTrigger) {
          parts.push(`${name} needs saved credentials`);
          hasErr = true;
        } else if (r.ok === false && r.status !== "missing_credentials") {
          parts.push(`${name}: ${r.error || "login failed"}`);
          hasErr = true;
        }
      };
      fmt("CRM", result.crm);
      fmt("Cautio AI", result.cautio);
      if (parts.length) {
        toast(parts.join(" · "), hasErr ? "warn" : "ok");
      } else if (manualTrigger) {
        toast("CRM & Cautio AI already signed in");
      }
    }
    return result;
  } catch (err) {
    if (manualTrigger) toast(err.message || "Auto-login failed", "err");
    return null;
  } finally {
    state.auth.autoLoginInFlight = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Auto-login CRM & Cautio AI";
    }
  }
}

async function onSiteAuthenticated({ autoLogin = false } = {}) {
  document.body.classList.remove("site-locked");
  $("modal-auth")?.classList.add("hidden");
  syncAuthUI();
  await detectBridge();
  await refreshHealth();
  if (autoLogin) {
    await autoLoginPlatforms({ manualTrigger: false });
    await refreshHealth();
  }
  await Promise.all([refreshClients(), refreshOutboxCount(), loadSavedCredsSummary()]);
}

function activateTab(tab, { skipAuth = false } = {}) {
  if (!skipAuth && PROTECTED_TABS.has(tab) && !state.auth.unlocked) {
    requireProtectedAuth(() => activateTab(tab, { skipAuth: true }), PROTECTED_LABELS[tab] || tab);
    return;
  }
  document.querySelectorAll(".nav-tab").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  ["deck", ...PROTECTED_TABS].forEach((v) => {
    $(`view-${v}`).classList.toggle("hidden", v !== tab);
  });
  setQueueOpen(false);
  if (tab !== "admin") fleetAdmin.lock();
  else fleetAdmin.enter();
  breakManager.setActive(tab === "break-manager");
  if (tab === "mappings") loadMappingsTab().catch((e) => toast(e.message, "err"));
  if (tab === "templates") loadTemplatesTab().catch((e) => toast(e.message, "err"));
  if (tab === "outbox") loadOutboxTab().catch((e) => toast(e.message, "err"));
}

// ---- INIT & HEALTH ----

async function boot() {
  window.addEventListener("storage", e => {
    if (e.key?.startsWith("fleet_wa_receipt_v2:")) waGuard.render();
  });
  window.addEventListener("beforeunload", e => {
    if (state.queue.length || waBusy() || state.pendingWaConfirm) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  bindUI();
  _authInitPromise = initAuth();
  await _authInitPromise;
  if (!state.auth.unlocked) {
    await openAuthModal();
    return;
  }
  await onSiteAuthenticated({ autoLogin: false });
}

async function refreshHealth() {
  try {
    const data = await api("/api/health");
    state.chromeOnly = Boolean(data.chrome_only);
    state.settings = data.settings;
    state.connections = data.connections;
    if (state.bridgeAvailable && !data.chrome_only) {
      const me = await bridgeFetch("/api/auth/me").catch(() => null);
      if (me && me.ok && me.data?.user) {
        state.connections.crm = { connected: true, user: me.data.user, via: "chrome-bridge" };
      }
      const waBr = await bridgeCall("CAUTIO_BRIDGE_WA_STATUS", {}, 4000).catch(() => null);
      if (waBr && waBr.connected) {
        state.connections.whatsapp = { connected: true, state: "connected", via: "chrome-bridge", wa_ver: waBr.wa_ver || null };
      } else if (waBr && waBr.state && !state.connections.whatsapp?.connected) {
        state.connections.whatsapp = { connected: false, state: waBr.state, via: "chrome-bridge", error: waBr.error, wa_ver: waBr.wa_ver || null };
      }
    }
    if (state.bridgeAvailable) {
      const box = $("crm-bridge-box");
      if (box) {
        box.classList.add("connected");
        box.innerHTML = "<strong>Chrome Bridge Active:</strong> Cross-profile CRM & WhatsApp bridging ready (or paste <code>cautio_token</code> below).";
      }
      const curWaVer = state.connections?.whatsapp?.wa_ver || "";
      const outdatedBridge = state.bridgeVersion && compareSemver(state.bridgeVersion, REQUIRED_BRIDGE_VERSION) < 0;
      const outdatedWa = curWaVer && compareSemver(curWaVer, REQUIRED_BRIDGE_VERSION) < 0;
      if ((outdatedBridge || outdatedWa) && !state._warnedStaleBridge) {
        state._warnedStaleBridge = true;
        toast(`Chrome Bridge update ready (${curWaVer || state.bridgeVersion || "old"} -> ${REQUIRED_BRIDGE_VERSION}): click Reload (↻) in chrome://extensions & refresh tabs once.`, "warn");
      }
    }
    if (Array.isArray(state.settings.default_alert_types)) {
      state.activeAlertTypes = state.settings.default_alert_types.length
        ? new Set(state.settings.default_alert_types)
        : new Set(["all"]);
    }
    state.filterPastHours = state.settings.past_hours ?? 2;
    state.filterHasMedia = state.settings.has_attachments !== false;
    state.filterUnack = !!state.settings.unacknowledged_only;
    renderTopControls();
    syncAlertFilterControls();
    renderConnectionsUI();
    messageComposer?.refreshUser();
  } catch (e) {
    toast(e.message, "err");
  }
}

function renderTopControls() {
  const isDemo = state.settings.data_source === "demo";
  const srcBtn = $("btn-source-toggle");
  srcBtn.className = `pill ${isDemo ? "pill-demo" : "pill-live"}`;
  $("label-source").textContent = isDemo ? "Demo data" : "Live data";

  const dry = !!state.settings.dry_run;
  const dryBtn = $("btn-dryrun-toggle");
  dryBtn.className = `pill ${dry ? "pill-safe" : "pill-danger"}`;
  $("label-dryrun").textContent = dry ? "Dry run on" : "Live writes on";

  $("empty-mode-hint").textContent = dry
    ? "Dry run is on. Messages and CRM updates are simulated."
    : "Live writes are on. Messages and CRM updates will be sent.";
  $("empty-mode-hint").classList.toggle("live-warning", !dry);

  // Post mode, WA mode & Confirm toggle
  document.querySelectorAll("[data-postmode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.postmode === state.settings.post_mode);
  });
  document.querySelectorAll("[data-wamode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.wamode === state.settings.whatsapp_mode);
  });
  document.querySelectorAll("[data-waconfirm]").forEach((b) => {
    b.classList.toggle("active", (b.dataset.waconfirm === "true") === (state.settings.wa_confirm_mode !== false));
  });

  document.querySelectorAll("#delivery-settings button").forEach(button => {
    button.setAttribute("aria-pressed", String(button.classList.contains("active")));
  });
  $("delivery-summary").textContent = [...document.querySelectorAll("#delivery-settings .active")]
    .map(button => button.textContent.trim()).join(" · ");
  updatePostButtonLabel();
  window.dispatchEvent(new CustomEvent("cautio:state-updated"));
}

function renderConnectionsUI() {
  breakManager.updateEmployee();
  const c = state.connections;
  const setDot = (elId, ok) => $(elId).classList.toggle("ok", !!ok);
  setDot("dot-crm", c.crm?.connected);
  setDot("dot-cautio", c.cautio?.connected);
  setDot("dot-wa", c.whatsapp?.connected);

  const setBadge = (id, ok, textOk, textNo) => {
    const el = $(id);
    el.textContent = ok ? textOk : textNo;
    el.className = `tag ${ok ? "tag-green" : "tag-muted"}`;
  };
  setBadge(
    "conn-crm-badge",
    c.crm?.connected,
    `${c.crm?.via?.startsWith("chrome-bridge") ? "Chrome Bridge" : "Connected"} (${c.crm?.user?.name || c.crm?.user?.empId || "Active"})`,
    "Disconnected",
  );
  setBadge(
    "conn-cautio-badge",
    c.cautio?.connected,
    "Authenticated",
    c.cautio?.state === "tab_not_open"
      ? "Open ind-1.cautio.ai"
      : c.cautio?.state === "login_needed"
        ? "Login Needed"
        : c.cautio?.state === "reload_cautio_tab"
          ? "Reload Cautio Tab"
          : (c.cautio?.state || "Disconnected"),
  );
  setBadge(
    "conn-wa-badge",
    c.whatsapp?.connected,
    c.whatsapp?.via?.startsWith("chrome-bridge") ? "Chrome Tab Connected" : "Connected",
    c.whatsapp?.state === "tab_not_open"
      ? "Open web.whatsapp.com"
      : c.whatsapp?.state === "reload_wa_tab"
        ? "Reload WA Tab"
        : c.whatsapp?.state === "qr_needed"
          ? "QR Scan Needed"
          : "Disconnected",
  );
  window.dispatchEvent(new CustomEvent("cautio:state-updated"));
}

function updatePostButtonLabel() {
  const lbl = $("label-post-btn");
  if (!lbl) return;
  const isManual = state.settings.whatsapp_mode === "manual";
  const isQueue = state.settings.post_mode === "queue";
  if (isManual) {
    lbl.innerHTML = `Copy & verify <kbd>→</kbd>`;
  } else if (isQueue) {
    lbl.innerHTML = `Add to Queue <kbd>→</kbd>`;
  } else if (state.settings.dry_run) {
    lbl.innerHTML = `Simulate Post <kbd>→</kbd>`;
  } else {
    lbl.innerHTML = state.settings.wa_confirm_mode ? `Stage in WA <kbd>→</kbd>` : `Post Now <kbd>→</kbd>`;
  }
}

// ---- CLIENTS SIDEBAR ----

function boardSource() {
  const crm = state.connections.crm;
  return JSON.stringify([state.settings.data_source, crm?.via, crm?.user?.empId ?? crm?.user?.name, crm?.user?.sid]);
}

function invalidateHour() {
  state.hourStale = true;
  state.crmSavePermits = {};
  $("hour-switch").classList.add("historical");
  $("slot-label").textContent = "Refresh hour";
}

function canReadHours() {
  return state.settings.data_source === "live" && state.connections.crm?.via === "chrome-bridge";
}

function hourChangeBlocked() {
  return state.crmSaving || state.postActionInFlight || state.pendingWaConfirm || _waStagingInFlight ||
    state.waConfirmInFlight || state.inFlightActions.size || state.queue.length || state.snapshotLoading ||
    state.offlineSnapshotLoading || document.querySelector(".modal-backdrop:not(.hidden):not(#modal-connections)");
}

function resetHourView() {
  state.overviewAbort?.abort();
  state.overviewSeq++;
  state.snapshotSeq++;
  state.offlineSnapshotSeq++;
  state.activeClient = null;
  state.overview = null;
  state.reviewContext = null;
  state.clientSearch = $("client-search").value = "";
  state.clientFilter = "pending";
  document.querySelectorAll(".filter-pill").forEach(el => el.classList.toggle("active", el.dataset.filter === "pending"));
  $("stage-active").classList.add("hidden");
  $("stage-empty").classList.remove("hidden");
  hideAllPanels();
  setQueueOpen(false);
  document.querySelector(".stage").scrollTop = 0;
}

async function readShiftHours() {
  const seq = state.clientsSeq;
  const source = boardSource();
  const [{ ok, data }, me] = await Promise.all([
    bridgeFetch("/api/dashboard/my-day"), bridgeFetch("/api/auth/me")
  ]);
  if (seq !== state.clientsSeq) throw new Error("The client list changed. Reopen working hours.");
  const account = state.connections.crm?.user;
  if (!me.ok || !account?.empId || String(account.empId) !== String(me.data?.user?.empId) ||
      (account.sid && me.data?.user?.sid !== account.sid)) {
    invalidateHour();
    throw new Error("Check the signed-in CRM account in Connections before changing hours.");
  }
  if (!ok || !data?.date || !Array.isArray(data.timeline)) throw new Error("Could not load your CRM hours. Check Connections.");
  if (data.date !== state.shiftDate) {
    invalidateHour();
    throw new Error("Your shift changed. Load the current hour first.");
  }
  if (!state.earlierHour && data.timeline.some(entry => entry.hour === state.slot && entry.state === "done")) {
    invalidateHour();
  }
  const {keys,warning} = await readPostingRemovals(data.date);
  if (warning) toast(warning,"warn");
  if (keys?.size) {
    await Promise.all(data.timeline.map(async entry=>{
      if (!Array.isArray(entry.clients)) return;
      const removed = await removedPostingNames(keys,entry.hour,entry.clients.map(c=>c.client));
      entry.removedFromPosting = removed.size > 0;
      entry.clients = entry.clients.filter(c=>!removed.has(c.client));
    }));
  }
  if (seq !== state.clientsSeq || source !== boardSource()) {
    throw new Error("The client list changed. Reopen working hours.");
  }
  return data;
}

function assignedRows(entry) {
  return (entry.clients || []).filter(c => c.client && !c.unclaimed && !c.isCustom);
}

function hasHourPermit(permit) {
  return !!(permit?.token && permit.recordVersion);
}

function previousHourData(day, hour) {
  const entry = day.timeline.find(e => e.hour === hour);
  if (day.date !== state.shiftDate || entry?.state !== "done" || entry.isOnLeave || entry.isCustom) {
    throw new Error("This working hour is no longer available.");
  }
  const clients = assignedRows(entry);
  if ((!clients.length && !(entry.removedFromPosting && state.earlierHour && state.slot === hour)) ||
      (!state.settings.dry_run && clients.some(c => !hasHourPermit(c.savePermit)))) {
    throw new Error("CRM could not verify the assigned clients for this hour. Refresh your shift.");
  }
  return { hour, shiftDate: day.date, clients, filled: Object.fromEntries(clients.map(c => [c.client, c])), updatedToday: day.updatedOn || {} };
}

// Current assignments come from the live split. Earlier assignments and their
// individual save permits come from the signed-in employee's shift timeline.
async function refreshClients({ silent = false, picker = null, day = null, hour = state.earlierHour ? state.slot : null } = {}) {
  const seq = ++state.clientsSeq;
  const source = boardSource();
  const stale = () => seq !== state.clientsSeq || source !== boardSource() || (picker && !picker());
  try {
    let data;
    let raw = null;
    const permits = {};
    if (source !== state.boardSource) hour = null;
    if (canReadHours()) {
      if (hour !== null) {
        raw = previousHourData(day || await readShiftHours(), hour);
      } else {
        const br = await bridgeFetch("/api/clients/current");
        if (!br.ok || br.data?.reason || !Array.isArray(br.data?.clients)) {
          throw new Error(br.data?.reason === "expired" ? "CRM session expired in Chrome — log into CRM tab" : (br.error || `CRM HTTP ${br.status}`));
        }
        raw = br.data;
      }
      if (stale()) return false;
      if (!Number.isInteger(raw.hour) || raw.hour < 0 || raw.hour > 23) throw new Error("CRM did not return a valid working hour.");
      const [enriched,removals] = await Promise.all([
        api("/api/clients/enrich", { method:"POST",body:JSON.stringify(raw) }),
        hour === null ? readPostingRemovals(raw.shiftDate) : {},
      ]);
      if (stale()) return false;
      data = enriched;
      if (data.slot !== raw.hour || !Array.isArray(data.clients)) throw new Error("Working hour mismatch. Refresh the client list.");
      if (removals.warning) toast(removals.warning,"warn");
      const removed = await removedPostingNames(removals.keys,raw.hour,data.clients.map(c=>c.client));
      data.clients = data.clients.filter(c=>!removed.has(c.client));
      for (const item of raw.clients) {
        if (item.client && item.savePermit && !removed.has(item.client)) permits[`${raw.hour}|${item.client}`] = item.savePermit;
      }
    } else {
      data = await api("/api/clients");
    }
    if (stale()) return false;
    const shiftDate = raw?.shiftDate ?? null;
    const changed = state.hourStale || state.slot !== data.slot || shiftDate !== state.shiftDate || source !== state.boardSource || state.earlierHour !== (hour !== null);
    if (changed && state.boardSource !== null) {
      if (hourChangeBlocked() || (!picker && state.activeClient && !$("stage-active").classList.contains("hidden"))) {
        if (!picker) invalidateHour();
        toast("The CRM hour changed. Select a working hour before saving.", "warn");
        return false;
      }
      resetHourView();
      state.optimisticSavedClients.clear();
    }
    state.boardSource = source;
    state.hourStale = false;
    state.shiftDate = shiftDate;
    state.earlierHour = hour !== null;
    state.crmSavePermits = permits;
    const now = Date.now();
    state.clients = (data.clients || []).map((c) => {
      const opt = state.optimisticSavedClients.get(c.client);
      if (opt) {
        if (c.status || now - opt.savedAt > 15000) {
          state.optimisticSavedClients.delete(c.client);
        } else {
          return { ...c, ...opt.patch };
        }
      }
      return c;
    });
    state.slot = data.slot;

    renderClientList();
    return true;
  } catch (e) {
    if (stale()) return false;
    if (picker) throw e;
    if (silent) {
      console.warn("Background client refresh skipped:", e);
      return;
    }
    $("client-list").innerHTML = `<div class="panel muted text-sm">${escapeHtml(e.message)}<br/><br/><button id="btn-sidebar-reconnect" class="btn btn-primary btn-sm">Open Connections</button></div>`;
    $("btn-sidebar-reconnect").onclick = () => $("btn-connections").click();
  }
}

// Update an already open hour immediately, including removal of its final row.
function applyPostingChange({source,date,hour,client,restore}) {
  if (source !== boardSource() || source !== state.boardSource || state.slot !== hour || state.shiftDate !== date) return;
  state.clientsSeq++;
  if (restore) return refreshClients({silent:true});
  state.clients = state.clients.filter(c=>c.client !== client);
  delete state.crmSavePermits[`${hour}|${client}`];
  state.optimisticSavedClients.delete(client);
  if (state.activeClient === client && !hourChangeBlocked()) resetHourView();
  renderClientList();
}

function bindHourPicker() {
  const picker = $("hour-picker");
  if (!picker) return;
  const choices = $("hour-choices");
  const note = $("hour-note");
  let request = 0;
  $("hour-close").onclick = () => picker.close();
  $("hour-switch").onclick = async () => {
    if (hourChangeBlocked()) {
      toast("Finish the current action or clear queued messages before switching hours.", "warn");
      return;
    }
    const token = ++request;
    const source = boardSource();
    choices.replaceChildren();
    note.textContent = "Loading working hours…";
    picker.showModal();
    const add = (label, detail, selected, action) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "hour-option";
      button.setAttribute("aria-pressed", String(selected));
      button.disabled = !action;
      for (const text of [label, detail]) {
        const span = document.createElement("span");
        span.textContent = text;
        button.append(span);
      }
      button.onclick = async () => {
        if (selected) return picker.close();
        if (source !== boardSource() || hourChangeBlocked()) return picker.close();
        if (state.activeClient && !$("stage-active").classList.contains("hidden") &&
            !confirm("Switch working hours? This closes the active client and discards unsaved review changes.")) return;
        const buttons = [...choices.querySelectorAll("button:enabled")];
        buttons.forEach(b => { b.disabled = true; });
        note.textContent = "Loading clients…";
        try {
          const loaded = await refreshClients({ picker: () => request === token && picker.open, ...action });
          if (request !== token || !picker.open) return;
          if (!loaded) throw new Error("Could not switch. Close and reopen working hours.");
          picker.close();
          if ($("view-deck").classList.contains("hidden")) document.querySelector('[data-tab="deck"]').click();
        } catch (e) {
          if (request !== token || !picker.open) return;
          note.textContent = e.message;
          buttons.forEach(b => { b.disabled = false; });
        }
      };
      choices.append(button);
    };
    if (!canReadHours()) {
      note.textContent = "Connect the live CRM through Chrome to see other working hours.";
      add(formatSlot(state.slot), "Current", true, null);
      return;
    }
    try {
      const day = await readShiftHours();
      if (request !== token || !picker.open || source !== boardSource()) return;
      note.textContent = "Choose an assigned CRM hour. Vehicle counts, alerts and snapshots stay live.";
      if (!day.timeline.some(e => e.state === "current")) add("Current hour", "Refresh from CRM", false, { hour: null });
      for (const e of day.timeline) {
        if (!Number.isInteger(e.hour) || e.hour < 0 || e.hour > 23) continue;
        const current = e.state === "current";
        const rows = assignedRows(e);
        const count = `${rows.filter(c => c.status).length}/${rows.length} done`;
        const detail = e.isOnLeave ? "On leave" : e.isCustom ? "Other duty" : e.state === "upcoming" ? "Upcoming" :
          current ? "Current · " + count : rows.length ? count : "No clients";
        const allowed = !e.isOnLeave && !e.isCustom && (current || (e.state === "done" && rows.length));
        const selected = !state.hourStale && e.hour === state.slot && current !== state.earlierHour;
        add(formatSlot(e.hour).replace(/ slot$/, ""), detail, selected, allowed ? { day, hour: current ? null : e.hour } : null);
      }
    } catch (e) {
      if (request !== token || !picker.open) return;
      note.textContent = e.message;
      add("Current hour", "Refresh from CRM", false, { hour: null });
    }
  };
}

function formatSlot(hour) {
  if (hour === null || hour === undefined) return "Current slot";
  const h = Number(hour);
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${ampm} slot`;
}

const mobileQueue = matchMedia("(max-width: 800px)");
const hoverQueue = matchMedia("(any-hover: hover) and (any-pointer: fine)");
let queueTimer;

function setQueueOpen(expanded) {
  clearTimeout(queueTimer);
  queueTimer = null;
  const mobile = mobileQueue.matches;
  const toggle = $("sidebar-toggle");
  const label = expanded ? "Collapse Clients sidebar" : "Expand Clients sidebar";
  toggle.setAttribute("aria-expanded", String(expanded));
  toggle.setAttribute("aria-label", label);
  toggle.title = label;
  $("queue-toggle").setAttribute("aria-expanded", String(mobile && expanded));
  $("clients").inert = !expanded;
}

function renderClientList() {
  const search = state.clientSearch.trim().toLowerCase();
  const pending = state.clients.filter((c) => !c.status);
  const done = state.clients.filter((c) => !!c.status);

  $("queue-summary").textContent = pending.length + " pending";
  document.querySelectorAll(".filter-pill").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.filter === state.clientFilter));
  });
  $("count-pending").textContent = pending.length;
  $("count-done").textContent = done.length;
  $("count-all").textContent = state.clients.length;

  const filtered = state.clients.filter((c) => {
    if (search && !c.client.toLowerCase().includes(search)) return false;
    if (state.clientFilter === "pending") return !c.status;
    if (state.clientFilter === "done") return !!c.status;
    return true;
  });

  const first = filtered[0];
  $("shift-total").textContent = state.clients.length;
  $("shift-pending").textContent = pending.length;
  $("shift-done").textContent = done.length;
  const selectedHour = formatSlot(state.slot).replace(/ slot$/, "");
  $("selected-hour").textContent = selectedHour;
  $("hour-switch").setAttribute("aria-label", "Switch working hour, " + selectedHour);
  $("hour-switch").classList.toggle("historical", state.earlierHour || state.hourStale);
  $("slot-label").textContent = state.hourStale ? "Refresh hour" : state.earlierHour ? "Earlier hour" : "";
  $("home-slot").textContent = "Earlier hour · " + selectedHour;
  $("home-slot").classList.toggle("hidden", !state.earlierHour);
  const percent = state.clients.length ? Math.round(done.length * 100 / state.clients.length) : 0;
  $("completion").style.setProperty("--progress", percent + "%");
  $("completion").setAttribute("aria-valuenow", String(percent));
  $("completion-text").textContent = percent + "%";
  $("next-label").textContent = search ? "First match" : state.clientFilter === "pending" ? "Next pending client" : "First in queue";
  $("next-client").textContent = first?.client || (pending.length || search || !state.clients.length || state.clientFilter !== "pending" ? "No matching clients" : "All clients reviewed");
  $("next-info").textContent = first
    ? [first.vehicleCount != null ? first.vehicleCount + " vehicles" : "", first.mapping?.whatsapp_group || "Check client mapping"].filter(Boolean).join(" · ")
    : "Change the queue filter or refresh the client list.";
  $("open-first").disabled = !first;
  const gallery = $("home-gallery");
  gallery.disabled = !first;
  gallery.title = first ? "Capture and view cameras for " + first.client : "No client in the current queue";
  gallery.onclick = first ? () => reviewClient(first.client, true) : null;
  const list = $("client-list");
  list.innerHTML = "";
  if (!filtered.length) {
    list.innerHTML = `<div class="muted text-xs" style="padding:14px;">No clients in this filter.</div>`;
    return;
  }

  filtered.forEach((c) => {
    const div = document.createElement("button");
    div.type = "button";
    div.setAttribute("aria-label", c.client + ", " + (c.status || "Pending"));
    div.setAttribute("aria-current", String(state.activeClient === c.client));
    div.className = `client-item ${state.activeClient === c.client ? "active" : ""}`;
    const name = String(c.client || "").trim();
    const initials = name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase() || "?";
    const tone = Array.from(name).reduce((n, ch) => n + ch.codePointAt(0), 0) % 6;
    const uClass = `u-${escapeAttr(c.urgency || "yellow")}`;
    const statusPill = c.status
      ? `<span class="tag tag-green">${escapeHtml(c.status)}</span>`
      : c.mapped
        ? `<span class="tag tag-muted vehicle-count" title="Vehicles"><svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><use href="#fs-truck"/></svg> ${escapeHtml(c.vehicleCount ?? "—")}</span>`
        : `<span class="tag tag-amber">Unmapped</span>`;

    div.innerHTML = `
      <span class="avatar tone-${tone}" aria-hidden="true">${escapeHtml(initials)}<span class="urgency-dot ${uClass}"></span></span>
      <div class="client-item-top">
        <span class="client-item-name">
          <span>${escapeHtml(c.client)}</span>
        </span>
        ${statusPill}
      </div>
      <div class="client-item-meta">
        <span>${escapeHtml(c.lastUpdated || (c.status ? "Done" : "Pending"))}</span>
        <span title="${escapeAttr(c.mapping?.whatsapp_group || "")}">${escapeHtml(c.mapping?.whatsapp_group || "")}</span>
      </div>
    `;
    div.onclick = () => reviewClient(c.client);
    list.appendChild(div);
  });
}

// ---- CLIENT SELECTION & WORKFLOW ROUTING ----

function reviewClient(clientName, openGallery = false) {
  if (waBusy() || state.pendingWaConfirm || state.crmSaving) return toast("Wait for the current post or CRM save.","warn");
  setQueueOpen(false);
  selectClient(clientName, {openGallery});
  const stage = document.querySelector(".stage");
  stage.focus({ preventScroll: true });
  stage.scrollTop = 0;
}

async function selectClient(clientName, { preserveDeckView = false, afterSave = false, openGallery = false } = {}) {
  if (waBusy() || state.pendingWaConfirm || state.postActionInFlight || (state.crmSaving && !afterSave)) {
    toast("Finish the current action before changing clients.", "warn");
    return;
  }
  if (state.queue.length && (!preserveDeckView || clientName !== state.activeClient)) {
    toast("Send or remove queued posts before refreshing or changing clients.", "warn");
    return;
  }
  if (clientName !== state.activeClient) state.overview = null;
  const seq = ++state.overviewSeq;
  if (state.overviewAbort) {
    try { state.overviewAbort.abort(); } catch {}
  }
  const ac = new AbortController();
  state.overviewAbort = ac;

  state.activeClient = clientName;
  state.deckIndex = 0;
  state.skippedIds = new Set();
  if (!preserveDeckView) {
    const receipts = waGuard.status(clientName);
    state.postedCount = receipts.alerts;
    state.skippedCount = 0;
    state.fatiguePostedCount = receipts.fatigue;
    state.misalignedVehicles = new Set();
    state.misalignDetails = new Map();
    state.queue = [];
    if (state.snapshotJobId) {
      api("/api/client/snapshots/stop", { method: "POST", body: JSON.stringify({ job_id: state.snapshotJobId, cancel: true }) }).catch(() => {});
    }
    state.snapshots = [];
    state.allCapturedSnapshots = [];
    state.snapshotSidePanelUrl = "";
    state.snapshotSidePanelModel = null;
    state.snapshotRebuilding = false;
    state.snapshotComposite = null;
    state.snapshotLoading = false;
    state.snapshotPreviews = [];
    $("snapshot-grid").replaceChildren();
    $("btn-capture-snapshots").disabled = false;
    $("btn-capture-snapshots").textContent = "Capture snapshots";
    $("btn-capture-offline-list").disabled = false;
    $("btn-capture-offline-list").textContent = "Offline vehicles";
    state.snapshotProgress = null;
    state.snapshotJobId = null;
    state.snapshotError = null;
    state.snapshotSeq++;
    state.offlineSnapshot = null;
    state.offlineSnapshotLoading = false;
    state.offlineSnapshotError = null;
    state.offlineSnapshotSeq++;
    state.filterVehicle = "";
    state.alertRefreshAttempted.clear();
    state.alertRefreshInflight.clear();
    state.videoThumbAttempted.clear();
  }
  $("btn-toggle-snapshot-view")?.classList.add("hidden");
  renderClientList();

  $("stage-empty").classList.add("hidden");
  $("stage-active").classList.remove("hidden");
  $("active-client-name").textContent = clientName;
  waGuard.render();
  // The destination and review counts belong to the previous client until this overview loads.
  $("active-client-wa-badge").textContent = "";
  $("active-client-mention-badge").textContent = "";
  $("done-summary-pill").textContent = "";
  $("active-client-sub").textContent = "Loading live vehicle status & AI alerts...";

  hideAllPanels();
  try {
    const typesParam = state.activeAlertTypes.has("all")
      ? ""
      : Array.from(state.activeAlertTypes).join(",");
    const qs = new URLSearchParams({
      client: clientName,
      alert_types: typesParam,
      past_hours: String(state.filterPastHours ?? 2),
      has_media: state.filterHasMedia ? "true" : "false",
      unacknowledged: state.filterUnack ? "true" : "false",
    });
    const data = await api(`/api/client/overview?${qs.toString()}`, { signal: ac.signal });
    if (seq !== state.overviewSeq) return;
    state.overview = data;
    state.templatesCache = {
      alert_messages: data.alert_templates || {},
      status_messages: data.status_templates || {},
    };
    populateVehicleDatalist(data);

    if (data.needs_mapping) {
      renderUnmappedPanel(data);
      return;
    }

    const m = data.mapping || {};
    $("active-client-wa-badge").textContent = `WhatsApp · ${m.whatsapp_group || m.whatsapp_link || "Not set"}`;
    $("active-client-mention-badge").textContent = ensureBoldTeamMention(m.mention || "*@Team*");

    const st = data.live_status;
    $("active-client-sub").textContent = `${m.monitoring_org_name || clientName} · ${data.alerts.length} ${data.alerts.length === 1 ? "alert" : "alerts"}`;
    if (state.earlierHour) $("active-client-sub").textContent += ` · CRM ${formatSlot(state.slot)} · Counts and evidence are live`;
    renderFleetStrip(st);
    populateVehicleFilterDropdown();
    syncAlertFilterControls();

    const isZeroLiveOffline = !!st.all_offline || (st.live === 0 && !data.alerts.length && (st.total || 0) > 0);
    const toggleSnapBtn = $("btn-toggle-snapshot-view");
    if (toggleSnapBtn) {
      toggleSnapBtn.classList.toggle("hidden", isZeroLiveOffline);
      toggleSnapBtn.textContent = "Snapshots";
    }

    if (isZeroLiveOffline) {
      renderOfflinePanel(data);
    } else if (openGallery) {
      renderSnapshotPanel(data);
      updateDonePill();
      await captureLiveSnapshotView();
      // A delayed scan must never open over a different client or another review.
      if (seq === state.overviewSeq && !$("panel-snapshots").classList.contains("hidden") &&
          !document.querySelector("dialog[open], .modal-backdrop:not(.hidden)")) {
        showSnapshotGallery();
      }
      return;
    } else if (!data.alerts.length && !preserveDeckView) {
      renderSnapshotPanel(data, { autoCapture: true });
    } else {
      renderTinderDeck();
    }
    updateDonePill();
  } catch (e) {
    if (e.name === "AbortError" || seq !== state.overviewSeq) return;
    toast(e.message, "err");
    $("active-client-sub").textContent = `Error: ${e.message}`;
  }
}

function hideAllPanels() {
  $("fleet-strip").classList.add("hidden");
  $("panel-unmapped").classList.add("hidden");
  $("panel-offline").classList.add("hidden");
  $("panel-snapshots").classList.add("hidden");
  $("panel-tinder").classList.add("hidden");
}

function nowClockTime() {
  return new Date()
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })
    .replace(/\s+/g, " ")
    .trim();
}

function renderStatusTemplateText(key, statusObj) {
  const pool = state.overview?.status_templates || {};
  const tpl = pool[key];
  if (!tpl) return "";
  const st = statusObj || state.overview?.live_status || {};
  const mention = ensureBoldTeamMention(state.overview?.mapping?.mention || "*@Team*");
  const nowDt = new Date();
  const vars = {
    mention,
    running: st.running ?? 0,
    idle: st.idle ?? 0,
    stopped: st.stopped ?? 0,
    offline: st.offline ?? 0,
    live: st.live ?? 0,
    total: st.total ?? 0,
    alert_count: (state.overview?.alerts || []).length,
    time: nowClockTime(),
    date: nowDt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" }),
  };
  return ensureBoldTeamMention(
    String(tpl)
      .replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m))
      .replace(/\b1\s+Vehicles\s+are\s+active\b/g, "1 Vehicle is active")
      .trim()
  );
}

function updateSnapshotBannerCount() {
  const st = state.overview?.live_status;
  if (!st || !$("snapshot-mode-tag")) return;
  const alertCount = (state.overview?.alerts || []).length;
  const countTxt = `${st.live ?? 0} ACTIVE (${st.running ?? 0} RUN · ${st.idle ?? 0} IDLE) / ${st.total ?? 0} TOTAL`;
  $("snapshot-mode-tag").textContent = alertCount > 0
    ? `${countTxt} • ${alertCount} ALERTS`
    : `${countTxt} • 0 ALERTS`;
}

function applyLiveCountsUpdate(counts) {
  if (!counts || typeof counts !== "object" || !state.overview?.live_status) return;
  const st = state.overview.live_status;
  const running = Number(counts.running ?? st.running ?? 0);
  const idle = Number(counts.idle ?? st.idle ?? 0);
  const stopped = Number(counts.stopped ?? st.stopped ?? 0);
  const offline = Number(counts.offline ?? st.offline ?? 0);
  const lowNetwork = Number(counts.low_network ?? st.low_network ?? 0);
  const total = Number(counts.all ?? counts.total ?? (running + idle + stopped + offline + lowNetwork) ?? st.total ?? 0);
  const live = running + idle;
  st.running = running;
  st.idle = idle;
  st.stopped = stopped;
  st.offline = offline;
  st.low_network = lowNetwork;
  st.total = total;
  st.live = live;
  st.all_offline = (total > 0 && offline === total) || (total > 0 && live === 0 && stopped === 0);
  renderFleetStrip(st);
  updateSnapshotBannerCount();

  if (!st.all_offline && $("allclear-message-input") && !$("panel-snapshots")?.classList.contains("hidden")) {
    const key = (state.overview?.alerts || []).length > 0 ? "alerts_summary" : "all_clear";
    const freshMsg = renderStatusTemplateText(key, st);
    if (freshMsg) $("allclear-message-input").value = freshMsg;
  }

  if (state.activeClient && Array.isArray(state.clients)) {
    const cli = state.clients.find((c) => c.client === state.activeClient);
    if (cli && total > 0 && cli.vehicleCount !== total) {
      cli.vehicleCount = total;
      renderClientList();
    }
  }
}

function renderFleetStrip(st) {
  $("fleet-strip").classList.remove("hidden");
  $("stat-live").textContent = `${st.live} / ${st.total}`;
  $("stat-running").textContent = st.running;
  $("stat-idle").textContent = st.idle;
  $("stat-stopped").textContent = st.stopped;
  $("stat-offline").textContent = st.offline;
  $("stat-lownet").textContent = st.low_network;
  $("stat-misaligned").textContent = state.misalignedVehicles.size;
}

function updateDonePill() {
  const totalActed = state.postedCount + state.queue.length;
  $("done-summary-pill").textContent = `${totalActed} ${totalActed === 1 ? "action" : "actions"} · ${state.misalignedVehicles.size} flagged`;
  $("stat-misaligned").textContent = state.misalignedVehicles.size;
  renderQueueDrawer();
}

// ---- PANEL A: UNMAPPED ----

function renderUnmappedPanel(data) {
  $("panel-unmapped").classList.remove("hidden");
  $("map-crm-name").value = data.client;
  const sel = $("map-org-select");
  sel.innerHTML = "";

  const orgs = data.orgs || [];
  orgs.forEach((o) => {
    const opt = document.createElement("option");
    opt.value = o.id;
    opt.textContent = `${o.display_name} (${o.vehicle_count ?? "?"} vehicles)`;
    opt.dataset.name = o.display_name;
    sel.appendChild(opt);
  });

  if (data.suggested_org) {
    sel.value = data.suggested_org.id;
    $("map-suggest-hint").textContent = `Suggested (${Math.round((data.suggested_org.score || 0) * 100)}% match)`;
  } else {
    $("map-suggest-hint").textContent = "";
  }
  $("map-wa-group").value = data.mapping?.whatsapp_group || `${data.client} <> Cautio`;
  if ($("map-wa-link")) $("map-wa-link").value = data.mapping?.whatsapp_link || "";
  $("map-mention").value = ensureBoldTeamMention(data.mapping?.mention || "*@Team*");
}

function populateVehicleDatalist(data) {
  const dl = $("client-vehicle-datalist");
  if (!dl) return;
  const plates = new Set();
  (data?.live_status?.vehicles || []).forEach((v) => {
    if (v?.plate_number) plates.add(v.plate_number);
  });
  (data?.alerts || []).forEach((a) => {
    if (a?.vehicle_number) plates.add(a.vehicle_number);
  });
  dl.innerHTML = "";
  Array.from(plates).sort().forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p;
    dl.appendChild(opt);
  });
}

// ---- PANEL B: ALL OFFLINE ----

function updateOfflineMessagePreset(key) {
  document.querySelectorAll("#offline-prompt-pills .tmpl-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.offkey === key);
  });
  const vehWrap = $("offline-veh-picker-wrap");
  if (key === "offline_call_not_responding") {
    vehWrap?.classList.remove("hidden");
    const firstVeh = state.overview?.live_status?.vehicles?.[0]?.plate_number || "";
    const vehInp = $("offline-veh-input");
    if (vehInp && !vehInp.value.trim() && firstVeh) vehInp.value = firstVeh;
    const veh = vehInp?.value.trim() || "[Vehicle no.]";
    $("offline-message-input").value = renderTemplateEntry("status_messages", "offline_call_not_responding", { vehicle: veh });
  } else {
    vehWrap?.classList.add("hidden");
    $("offline-message-input").value = state.overview?.templates_rendered?.all_offline || renderTemplateEntry("status_messages", "all_offline");
  }
}

function renderOfflinePanel(data) {
  $("panel-offline").classList.remove("hidden");
  if ($("offline-veh-input")) $("offline-veh-input").value = "";
  updateOfflineMessagePreset("all_offline");
  renderOfflineSnapshotBox();
  if (state.settings.data_source === "live" && !state.offlineSnapshot && !state.offlineSnapshotLoading) {
    captureOfflineStatusScreenshot();
  }
}

function showOfflinePreview(img, meta, snapshot) {
  const src = withApiBase(snapshot.image_url);
  if (img && img.getAttribute("src") !== src) {
    img.parentElement.scrollTop = 0;
    img.src = src;
  }
  if (meta) {
    const count = snapshot.offline_count;
    meta.textContent = ["Vehicle Status", count == null ? "" : `${count} offline`, snapshot.captured_at]
      .filter(Boolean).join(" · ");
  }
}

function renderOfflineSnapshotBox() {
  const wrap = $("offline-snap-wrap");
  const img = $("offline-snap-img");
  const meta = $("offline-snap-meta");
  const statusEl = $("offline-snap-status");
  const btn = $("btn-capture-offline-snap");
  if (btn) {
    btn.disabled = state.offlineSnapshotLoading;
    btn.textContent = state.offlineSnapshotLoading ? "Capturing Status..." : "Capture Vehicle Status";
  }
  if (state.offlineSnapshotLoading) {
    if (statusEl) statusEl.textContent = "⏳ Capturing Vehicle Status in the background...";
    wrap?.classList.add("hidden");
    img?.removeAttribute("src");
    return;
  }
  if (state.offlineSnapshotError) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color:var(--red);">⚠ Status screenshot not captured: ${escapeHtml(state.offlineSnapshotError)}</span> <button id="btn-retry-offline-snap" class="btn btn-amber btn-sm" style="margin-left:8px;">↻ Retry</button>`;
      const retryBtn = $("btn-retry-offline-snap");
      if (retryBtn) retryBtn.onclick = captureOfflineStatusScreenshot;
    }
    wrap?.classList.add("hidden");
    return;
  }
  if (state.offlineSnapshot?.image_url) {
    if (statusEl) statusEl.textContent = "";
    wrap?.classList.remove("hidden");
    showOfflinePreview(img, meta, state.offlineSnapshot);
  } else {
    if (statusEl) statusEl.textContent = state.settings.data_source === "demo"
      ? "Demo mode: click Capture Vehicle Status or send text update directly."
      : "";
    wrap?.classList.add("hidden");
    img?.removeAttribute("src");
  }
}

async function captureOfflineStatusScreenshot() {
  if (state.offlineSnapshotLoading || !state.activeClient) return;
  const seq = ++state.offlineSnapshotSeq;
  const reqClient = state.activeClient;
  state.offlineSnapshotLoading = true;
  state.offlineSnapshotError = null;
  state.offlineSnapshot = null;
  renderOfflineSnapshotBox();
  try {
    const data = await api("/api/client/snapshots", {
      method: "POST",
      body: JSON.stringify({
        client: reqClient,
        vehicles: [],
        mode: "offline",
      }),
    });
    if (seq !== state.offlineSnapshotSeq || state.activeClient !== reqClient) return;
    const snapCounts = data.counts || data.composite?.counts;
    if (snapCounts) applyLiveCountsUpdate(snapCounts);
    state.offlineSnapshot = data.composite || null;
    state.offlineSnapshotError = null;
    if (state.overview?.templates_rendered?.all_offline && $("offline-message-input")) {
      $("offline-message-input").value = state.overview.templates_rendered.all_offline;
    }
    if (state.offlineSnapshot?.image_url) {
      toast("Offline Vehicle Status screenshot ready!");
    }
  } catch (e) {
    if (seq !== state.offlineSnapshotSeq || state.activeClient !== reqClient) return;
    state.offlineSnapshot = null;
    state.offlineSnapshotError = e.message;
  } finally {
    if (seq === state.offlineSnapshotSeq && state.activeClient === reqClient) {
      state.offlineSnapshotLoading = false;
      renderOfflineSnapshotBox();
    }
  }
}

// ---- PANEL C: ZERO ALERTS OR ACTIVE FLEET SNAPSHOT VIEW ----

function renderSnapshotPanel(data, { autoCapture = false } = {}) {
  $("panel-snapshots").classList.remove("hidden");
  const alertCount = (data.alerts || []).length;
  $("btn-back-to-deck")?.classList.toggle("hidden", alertCount === 0);
  if ($("btn-toggle-snapshot-view")) {
    $("btn-toggle-snapshot-view").textContent = alertCount > 0 ? "← Alerts" : "Snapshots";
  }

  updateSnapshotBannerCount();
  $("snapshot-heading").textContent = alertCount > 0
    ? "Fleet snapshots"
    : "All-clear review";

  const key = alertCount > 0 ? "alerts_summary" : "all_clear";
  document.querySelectorAll("#snap-prompt-pills .tmpl-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.snapkey === "auto");
  });
  const defaultMsg = renderStatusTemplateText(key, data.live_status)
    || (alertCount > 0
      ? (data.templates_rendered?.alerts_summary || data.templates_rendered?.all_clear || "")
      : (data.templates_rendered?.all_clear || ""));
  $("allclear-message-input").value = defaultMsg;
  renderSnapshotGrid();

  if (autoCapture && !state.snapshotComposite && !state.snapshotLoading) {
    captureLiveSnapshotView();
  }
}

async function loadHtmlImage(src) {
  const tryLoad = (urlStr) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image load failed"));
    img.src = urlStr;
  });
  try {
    return await tryLoad(withApiBase(src));
  } catch {
    const dataUrl = await fetchImageAsDataUrl(src);
    return tryLoad(dataUrl);
  }
}

async function rebuildSnapshotComposite() {
  const seq = ++state.snapshotSeq;
  const items = [...state.snapshots];
  state.snapshotRebuilding = items.length > 0;
  state.snapshotError = null;
  if (!items.length) {
    state.snapshotComposite = null;
    renderSnapshotGrid();
    return;
  }
  const sendBtn = $("btn-allclear-send");
  if (sendBtn) sendBtn.disabled = true;
  try {
    if (!globalThis.SnapshotLayout) await import("/chrome-bridge/snapshot-layout.js");
    let sideImg = null;
    if (state.snapshotSidePanelUrl) {
      sideImg = await loadHtmlImage(state.snapshotSidePanelUrl).catch(() => null);
    }
    const canvas = await SnapshotLayout.render(
      document.createElement("canvas"), sideImg, items, state.snapshotComposite?.counts || state.overview?.live_status,
      state.snapshotChannel, loadHtmlImage, state.snapshotSidePanelModel
    );
    if (state.snapshotSeq !== seq) return;
    const outUrl = canvas.toDataURL("image/png");
    if (!outUrl.startsWith("data:image/png")) throw new Error("Empty canvas");
    const prev = state.snapshotComposite || {};
    state.snapshotComposite = {
      ...prev,
      mode: "live",
      channel: prev.channel || state.snapshotChannel,
      loaded_count: items.length,
      total_opened: items.length,
      attempted_count: prev.attempted_count || state.allCapturedSnapshots.length || items.length,
      has_connecting: false,
      captured_at: prev.captured_at || nowClockTime(),
      image_url: outUrl,
    };
  } catch {
    if (state.snapshotSeq !== seq) return;
    state.snapshotComposite = null;
    state.snapshotError = "Could not rebuild the snapshot. Restore all feeds or capture again.";
  }
  state.snapshotRebuilding = false;
  renderSnapshotGrid();
}

function removeSnapshotFeed(idx) {
  if (idx < 0 || idx >= state.snapshots.length) return;
  const removed = state.snapshots.splice(idx, 1)[0];
  toast(`Removed ${removed.vehicle_number} (${removed.channel}) from screenshot`);
  rebuildSnapshotComposite();
}

function applySnapshotTrimFilter(kind) {
  const all = state.allCapturedSnapshots || [];
  if (!all.length) return;
  if (kind === "restore") {
    state.snapshots = [...all];
    toast(`Restored all ${all.length} camera feed(s)`);
  } else if (kind === "1perveh") {
    const rank = { ADAS: 1, DMS: 2, PASSENGER: 3, REAR: 4 };
    const byVeh = new Map();
    for (const item of all) {
      const k = item.vehicle_number;
      const cur = byVeh.get(k);
      const rNew = rank[String(item.channel || "").toUpperCase()] || 99;
      const rCur = cur ? (rank[String(cur.channel || "").toUpperCase()] || 99) : 999;
      if (!cur || rNew < rCur) byVeh.set(k, item);
    }
    state.snapshots = Array.from(byVeh.values());
    toast(`Kept 1 camera per vehicle (${state.snapshots.length} feeds)`);
  } else if (kind === "adas" || kind === "dms") {
    const targetCh = kind.toUpperCase();
    const filtered = all.filter((x) => String(x.channel || "").toUpperCase() === targetCh);
    if (!filtered.length) {
      toast(`No ${targetCh} feeds in captured results`, "warn");
      return;
    }
    state.snapshots = filtered;
    toast(`Filtered to ${targetCh} only (${filtered.length} feeds)`);
  }
  rebuildSnapshotComposite();
}

async function captureLiveSnapshotView(mode = "live") {
  if (state.snapshotLoading || !state.activeClient) return;
  const seq = ++state.snapshotSeq;
  const reqClient = state.activeClient;
  const cleanMode = typeof mode === "string" ? mode : "live";
  const isOfflineList = cleanMode === "offline_list";
  const btn = $("btn-capture-snapshots");
  const offBtn = $("btn-capture-offline-list");
  const sendBtn = $("btn-allclear-send");
  state.snapshotLoading = true;
  state.snapshotMode = cleanMode;
  state.snapshotPreviews = [];
  $("snapshot-grid").replaceChildren();
  state.snapshotProgress = { message: isOfflineList ? "Collecting offline vehicles…" : "Starting live camera scan across active vehicles...", captured_count: 0, scanned_count: 0, total_targets: 0 };
  state.snapshotJobId = null;
  state.snapshotComposite = null;
  state.snapshotSidePanelUrl = "";
  state.snapshotSidePanelModel = null;
  state.snapshotRebuilding = false;
  state.snapshotError = null;
  state.snapshots = [];
  state.allCapturedSnapshots = [];
  if (sendBtn) sendBtn.disabled = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = isOfflineList
      ? "Capture snapshots"
      : `Scanning ${state.snapshotChannel === "ALL" ? "All Cameras" : state.snapshotChannel}...`;
  }
  if (offBtn) {
    offBtn.disabled = true;
    if (isOfflineList) offBtn.textContent = "Capturing Offline...";
  }
  renderSnapshotGrid();
  try {
    let data = null;
    let startRes = null;
    try {
      startRes = await api("/api/client/snapshots/start", {
        method: "POST",
        body: JSON.stringify({
          client: reqClient,
          vehicles: state.overview?.live_status?.vehicles || [],
          channel: state.snapshotChannel,
          max_vehicles: state.snapshotMaxVehicles,
          mode: cleanMode,
        }),
      });
    } catch (startErr) {
      if (!/404|Endpoint not found/i.test(startErr?.message || "")) {
        throw startErr;
      }
    }

    if (startRes?.job_id) {
      if (seq !== state.snapshotSeq || state.activeClient !== reqClient) {
        api("/api/client/snapshots/stop", { method: "POST", body: JSON.stringify({ job_id: startRes.job_id, cancel: true }) }).catch(() => {});
        return;
      }
      state.snapshotJobId = startRes.job_id;
      state.stoppingSnapshotId = null;
      renderSnapshotGrid();

      while (true) {
        const stopping = state.stoppingSnapshotId === startRes.job_id;
        await new Promise(r => setTimeout(r, stopping ? 120 : 350));
        if (seq !== state.snapshotSeq || state.activeClient !== reqClient) {
          api("/api/client/snapshots/stop", { method: "POST", body: JSON.stringify({ job_id: startRes.job_id, cancel: true }) }).catch(() => {});
          return;
        }
        const st = await api(`/api/client/snapshots/status?job_id=${encodeURIComponent(startRes.job_id)}&after=${state.snapshotPreviews.length}`);
        if (seq !== state.snapshotSeq || state.activeClient !== reqClient) return;
        if (st.status === "running" && Array.isArray(st.previews)) {
          state.snapshotPreviews.push(...st.previews);
        }
        if (st.progress) {
          state.snapshotProgress = st.progress;
          renderSnapshotGrid();
        }
        if (st.status === "running") continue;
        if (st.status === "cancelled") return;
        if (st.status === "error" || st.ok === false) {
          throw new Error(st.error || "Snapshot View scan failed");
        }
        data = st;
        break;
      }
    } else {
      data = await api("/api/client/snapshots", {
        method: "POST",
        body: JSON.stringify({
          client: reqClient,
          vehicles: state.overview?.live_status?.vehicles || [],
          channel: state.snapshotChannel,
          max_vehicles: state.snapshotMaxVehicles,
          mode: cleanMode,
        }),
      });
    }

    if (seq !== state.snapshotSeq || state.activeClient !== reqClient) return;
    const comp = data.composite || null;
    const snapCounts = data.counts || comp?.counts;
    if (snapCounts) applyLiveCountsUpdate(snapCounts);
    const isOffResult = comp && (comp.mode === "offline" || comp.mode === "offline_list");
    if (comp && !isOffResult && (comp.has_connecting || (comp.loaded_count || 0) === 0 || comp.loaded_count < comp.total_opened)) {
      throw new Error("Blocked: snapshot has Connecting cameras — retry until all cameras are live.");
    }
    state.snapshotSidePanelUrl = data.side_panel_image || "";
    state.snapshotSidePanelModel = data.side_panel_model || null;
    state.snapshotComposite = comp;
    state.allCapturedSnapshots = (data.items || []).map((item, idx) => ({
      ...item,
      id: item.id || `feed_${idx + 1}_${item.vehicle_number}_${item.channel}`,
    }));
    state.snapshots = [...state.allCapturedSnapshots];
    state.snapshotError = null;
    if (isOffResult && state.overview?.templates_rendered?.all_offline) {
      $("allclear-message-input").value = state.overview.templates_rendered.all_offline;
    } else if (!isOffResult && $("allclear-message-input")) {
      const key = (state.overview?.alerts || []).length > 0 ? "alerts_summary" : "all_clear";
      const freshMsg = renderStatusTemplateText(key, state.overview?.live_status);
      if (freshMsg) {
        $("allclear-message-input").value = freshMsg;
      } else if ($("allclear-message-input").value) {
        $("allclear-message-input").value = $("allclear-message-input").value.replace(/\bat\s+\d{1,2}:\d{2}\s*[AP]M\b/i, `at ${nowClockTime()}`);
      }
    }
    let msg = `Captured ${state.snapshots.length} snapshot(s)`;
    if (isOffResult) {
      msg = "Offline Vehicles status screenshot captured!";
    } else if (comp) {
      const att = comp.attempted_count || comp.total_opened;
      msg = att > comp.loaded_count
        ? `Captured ${comp.loaded_count} of ${att} cameras. Review the partial snapshot before posting.`
        : `Snapshot View stitched (${comp.loaded_count}/${comp.total_opened} live cameras — 0 Connecting)!`;
    }
    toast(msg);
  } catch (e) {
    if (seq !== state.snapshotSeq || state.activeClient !== reqClient) return;
    state.snapshotComposite = null;
    state.snapshotError = e.message;
    toast(e.message, "err");
  } finally {
    if (seq === state.snapshotSeq && state.activeClient === reqClient) {
      state.snapshotLoading = false;
      state.snapshotPreviews = [];
      state.snapshotJobId = null;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Capture snapshots";
      }
      if (offBtn) {
        offBtn.disabled = false;
        offBtn.textContent = "📋 Offline Vehicles";
      }
      renderSnapshotGrid();
    }
  }
}

function canPostSnapshotView() {
  if (state.snapshotLoading || state.snapshotRebuilding || state.snapshotError) return false;
  const c = state.snapshotComposite;
  if (c) {
    if (c.mode === "offline" || c.mode === "offline_list") return !!c.image_url;
    return !c.has_connecting && (c.loaded_count || 0) > 0 && (c.loaded_count >= (c.total_opened || 1));
  }
  return state.snapshots.length > 0;
}

function renderSnapshotProgress(grid) {
  // Keep the same controls under the pointer between status polls.
  if (!grid.querySelector("#snap-progress-text")) {
    grid.innerHTML = `
      <div class="muted text-sm" style="grid-column:1/-1;padding:22px;border:1px dashed var(--accent);border-radius:10px;text-align:center;">
        <div id="snap-progress-text" role="status"></div>
        <div style="margin-top:12px;display:flex;gap:8px;justify-content:center;">
          <button id="btn-snap-stop-use" type="button" class="btn btn-primary btn-sm hidden"></button>
          <button id="btn-snap-cancel" type="button" class="btn btn-ghost btn-sm hidden">Cancel scan</button>
        </div>
        <div id="snap-progress-frames"></div>
      </div>`;
    $("btn-snap-stop-use").onclick = async () => {
      const jobId = state.snapshotJobId;
      if (!jobId || state.stoppingSnapshotId === jobId) return;
      state.stoppingSnapshotId = jobId;
      renderSnapshotProgress(grid);
      try {
        await api("/api/client/snapshots/stop", {
          method: "POST", body: JSON.stringify({ job_id: jobId, cancel: false }),
        });
      } catch (err) {
        if (state.snapshotJobId !== jobId) return;
        state.stoppingSnapshotId = null;
        renderSnapshotProgress(grid);
        toast(err.message || "Could not stop the scan. Try again.", "err");
      }
    };
    $("btn-snap-cancel").onclick = () => {
      const jid = state.snapshotJobId;
      if (!jid) return;
      state.snapshotSeq++;
      state.snapshotLoading = false;
      state.snapshotPreviews = [];
      state.snapshotJobId = null;
      state.stoppingSnapshotId = null;
      api("/api/client/snapshots/stop", { method: "POST", body: JSON.stringify({ job_id: jid, cancel: true }) }).catch(() => {});
      $("btn-capture-snapshots").disabled = false;
      $("btn-capture-snapshots").textContent = "Capture snapshots";
      const offline = $("btn-capture-offline-list");
      if (offline) { offline.disabled = false; offline.textContent = "📋 Offline Vehicles"; }
      renderSnapshotGrid();
      toast("Snapshot scan cancelled");
    };
  }
  // Keep incoming frames separate from the final, postable snapshot.
  const strip = $("snap-progress-frames");
  const previews = state.snapshotPreviews || [];
  for (let i = strip.childElementCount; i < previews.length; i++) {
    const frame = previews[i];
    const tile = document.createElement("figure");
    const image = new Image();
    image.alt = "";
    image.src = frame.dataUrl;
    const caption = document.createElement("figcaption");
    caption.textContent = `${frame.plate} · ${frame.channel}`;
    tile.append(image, caption);
    strip.append(tile);
  }
  const progress = state.snapshotProgress || {};
  const count = progress.captured_count || 0;
  const stopping = !!state.snapshotJobId && state.stoppingSnapshotId === state.snapshotJobId;
  const finishing = progress.phase === "stitching" || progress.phase === "stopping";
  const stop = $("btn-snap-stop-use");
  stop.classList.toggle("hidden", !state.snapshotJobId || !count || (finishing && !stopping));
  stop.disabled = stopping || finishing;
  stop.textContent = stopping ? "Finishing…" : `Stop & Use ${count} Captured`;
  $("btn-snap-cancel").classList.toggle("hidden", !state.snapshotJobId);
  $("snap-progress-text").textContent = stopping
    ? `Building your snapshot with ${count} captured cameras…`
    : progress.message || "Scanning active online vehicles and opening live cameras…";
}

function showSnapshotGallery(index = 0) {
  if (!state.snapshots.length || state.snapshotLoading || state.snapshotError) return;
  openCameraGallery(state.snapshots, state.activeClient, index);
}

function renderSnapshotGrid() {
  $("open-gallery").classList.toggle("hidden", !state.snapshots.length || state.snapshotLoading || !!state.snapshotError);
  $("open-gallery").onclick = () => showSnapshotGallery();
  const compWrap = $("snapshot-composite-wrap");
  const compImg = $("snapshot-composite-img");
  const compMeta = $("snapshot-composite-meta");
  const sendBtn = $("btn-allclear-send");
  if (sendBtn) {
    sendBtn.disabled = !canPostSnapshotView();
  }

  if (compWrap && compImg) {
    if (canPostSnapshotView() && state.snapshotComposite?.image_url) {
      compWrap.classList.remove("hidden");
      const c = state.snapshotComposite;
      compImg.style.maxHeight = "none";
      compImg.style.height = "auto";
      if (c.mode === "offline" || c.mode === "offline_list") {
        showOfflinePreview(compImg, compMeta, c);
      } else {
        compImg.src = withApiBase(c.image_url);
        if (compMeta) {
          const total = c.attempted_count || c.total_opened;
          compMeta.textContent = `${c.channel || state.snapshotChannel} · ${c.loaded_count}/${total} cameras included · ${c.captured_at || ""}`;
        }
      }
    } else {
      compWrap.classList.add("hidden");
      compImg.removeAttribute("src");
    }
  }

  const trimBar = $("snapshot-trim-bar");
  const trimCount = $("snapshot-trim-count");
  const restoreBtn = $("btn-trim-restore");
  const totalCap = state.allCapturedSnapshots.length;
  if (trimBar) {
    const showTrim = !state.snapshotLoading && !state.snapshotError && totalCap > 0;
    trimBar.classList.toggle("hidden", !showTrim);
    trimBar.style.display = showTrim ? "flex" : "none";
    if (trimCount) trimCount.textContent = `Showing ${state.snapshots.length} of ${totalCap} live camera feed(s)`;
    if (restoreBtn) restoreBtn.classList.toggle("hidden", state.snapshots.length >= totalCap);
  }

  const grid = $("snapshot-grid");
  if (state.snapshotLoading) {
    renderSnapshotProgress(grid);
    return;
  }
  grid.innerHTML = "";
  if (state.snapshotError) {
    const isConnErr = /\bconnecting\b/i.test(state.snapshotError);
    const prefix = isConnErr ? "Cannot save/post while cameras are still Connecting:" : "Snapshot View error:";
    grid.innerHTML = `<div class="alert-box" style="grid-column:1/-1;text-align:center;border-color:rgba(239,68,68,0.5);background:var(--red-dim);color:var(--red);"><strong>${prefix}</strong> ${escapeHtml(state.snapshotError)}<br/><br/><button id="btn-retry-snap-inline" class="btn btn-amber btn-sm">↻ Retry Snapshot View</button></div>`;
    const retryBtn = $("btn-retry-snap-inline");
    if (retryBtn) retryBtn.onclick = () => captureLiveSnapshotView(state.snapshotMode || "live");
    return;
  }
  if (!state.snapshots.length && !state.snapshotComposite) {
    const emptyMsg = state.allCapturedSnapshots.length > 0
      ? `All ${state.allCapturedSnapshots.length} captured feeds were removed — click <strong>↺ Restore All</strong> above or <strong>Capture snapshots</strong>.`
      : `Click <strong>Capture snapshots</strong> above to scan all active vehicles and stitch live feeds.`;
    grid.innerHTML = `<div class="muted text-sm" style="grid-column:1/-1;padding:18px;border:1px dashed var(--border);border-radius:10px;text-align:center;">${emptyMsg}</div>`;
    return;
  }

  state.snapshots.forEach((s, idx) => {
    const isMis = state.misalignedVehicles.has(s.vehicle_number);
    const misMeta = state.misalignDetails.get(s.vehicle_number);
    const flagTxt = isMis
      ? `⚠ ${MISALIGN_TYPE_LABELS[misMeta?.type] || "Flagged"}${misMeta?.camera ? ` · ${MISALIGN_CAM_LABELS[misMeta.camera] || misMeta.camera}` : ""}`
      : "⚠ Camera Issue?";
    const card = document.createElement("div");
    card.className = `snap-card ${isMis ? "misaligned" : ""}`;
    card.innerHTML = `
      <button type="button" class="snap-open" aria-haspopup="dialog"
        aria-label="View ${escapeAttr(s.vehicle_number)} ${escapeAttr(s.channel)} in gallery">
        <img src="${escapeAttr(withApiBase(s.image_url))}" alt="${escapeAttr(s.vehicle_number)}" />
        <svg class="glyph" aria-hidden="true"><use href="#fs-expand"/></svg>
      </button>
      <div class="snap-card-body">
        <div>
          <strong class="plate-text">${escapeHtml(s.vehicle_number)}</strong>
          <div class="muted text-xs">${escapeHtml(s.channel)} · ${escapeHtml(s.captured_at)}</div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="btn btn-sm btn-misalign ${isMis ? "btn-amber" : "btn-ghost"}">${escapeHtml(flagTxt)}</button>
          <button class="btn btn-sm btn-danger btn-remove-feed" title="Remove this feed from the final composite screenshot">✕ Remove</button>
        </div>
      </div>
    `;
    card.querySelector(".snap-open").onclick = () => showSnapshotGallery(idx);
    card.querySelector(".btn-misalign").onclick = () => openMisalignModal(s.vehicle_number, {
      channel: s.channel,
      caption: s.misalign_caption,
      type: misMeta?.type || "misaligned",
      templateKey: misMeta?.templateKey || null,
    }, [s.image_url]);
    card.querySelector(".btn-remove-feed").onclick = () => removeSnapshotFeed(idx);
    grid.appendChild(card);
  });
}

// ---- PANEL D: TINDER SWIPE DECK ----

function syncAlertFilterControls() {
  if ($("filter-past-hours")) $("filter-past-hours").value = String(state.filterPastHours ?? 2);
  $("filter-has-media")?.classList.toggle("active", !!state.filterHasMedia);
  $("filter-unack")?.classList.toggle("active", !!state.filterUnack);
  $("filter-dedupe")?.classList.toggle("active", !!state.filterDedupe);
  const allOn = state.activeAlertTypes.has("all");
  document.querySelectorAll(".chip[data-atype]").forEach((c) => {
    const at = c.dataset.atype;
    c.classList.toggle("active", at === "all" ? allOn : !allOn && state.activeAlertTypes.has(Number(at)));
  });
}

function populateVehicleFilterDropdown() {
  const sel = $("filter-vehicle");
  if (!sel) return;
  const alerts = state.overview?.alerts || [];
  const counts = {};
  alerts.forEach((a) => {
    const v = a.vehicle_number || "Unknown";
    counts[v] = (counts[v] || 0) + 1;
  });
  const current = state.filterVehicle || "";
  sel.innerHTML = `<option value="">All Vehicles (${alerts.length})</option>`;
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .forEach(([plate, n]) => {
      const opt = document.createElement("option");
      opt.value = plate;
      opt.textContent = `${plate} (${n})`;
      sel.appendChild(opt);
    });
  sel.value = counts[current] ? current : "";
  state.filterVehicle = sel.value;
}

function getFilteredAlerts() {
  let list = (state.overview?.alerts || []).filter((a) => !state.skippedIds?.has(a.id));
  if (state.filterVehicle) {
    list = list.filter((a) => a.vehicle_number === state.filterVehicle);
  }
  if (state.filterDedupe) {
    const seen = new Set();
    list = list.filter((a) => {
      const key = `${a.vehicle_number}__${a.alert_type}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return list;
}

function renderClientTemplate(templateKey, alertObj) {
  return renderTemplateEntry("alert_messages", templateKey, {
    vehicle: alertObj?.vehicle_number || "",
    location: alertObj?.location || "",
    speed: alertObj?.speed || "",
    time: alertObj?.incident_time || "",
    alert_label: alertObj?.alert_label || "Alert",
  }) || alertObj?.default_caption || "";
}

function renderCardVariants(_activeKey, _al) {
  // Keep normal alert selection clean; all misalignment/camera variants live inside the M modal.
  const row = $("card-variant-row");
  if (row) {
    row.classList.add("hidden");
    row.innerHTML = "";
  }
}

function applyCardTemplateSelection(templateKey, al, labelOverride = null) {
  const meta = PROMPT_META_BY_KEY.get(templateKey);
  const groupKey = meta?.group || templateKey;
  state.currentTemplateKey = templateKey;
  state.currentIsFatigue = groupKey === "fatigue";
  state.currentAlertLabel = labelOverride || meta?.label || al.alert_label;
  document.querySelectorAll("#card-template-pills .tmpl-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.tkey === templateKey || b.dataset.tkey === groupKey);
  });
  renderCardVariants(templateKey, al);
  $("card-caption").value = renderClientTemplate(templateKey, al);
}

function getSelectedCardMedia(al) {
  if (!al) return { kind: "image", url: "" };
  const imgs = al.image_urls || [];
  const vids = al.video_urls || [];
  if (state.selectedMediaKind === "video" && vids.length > 0) {
    return { kind: "video", url: vids[state.selectedVideoIdx] || vids[0] };
  }
  if (imgs.length > 0) {
    return { kind: "image", url: imgs[state.selectedThumbIdx] || imgs[0] };
  }
  if (vids.length > 0) {
    return { kind: "video", url: vids[state.selectedVideoIdx] || vids[0] };
  }
  return { kind: "image", url: "" };
}

function updateCardMediaPill(imgs, vids) {
  const pill = $("card-media-send-pill");
  if (!pill) return;
  if (!imgs.length && !vids.length) {
    pill.classList.add("hidden");
    return;
  }
  pill.classList.remove("hidden");
  if (state.selectedMediaKind === "video" && vids.length) {
    pill.textContent = imgs.length ? "🎬 Sending Video (V)" : "🎬 Sending Video";
    pill.style.background = "#006344";
  } else {
    pill.textContent = vids.length ? "📷 Sending Photo (V)" : "📷 Sending Photo";
    pill.style.background = "var(--overlay)";
  }
}

function alertNeedsRefresh(al) {
  if (!al) return false;
  const noMedia = !(al.image_urls || []).length && !(al.video_urls || []).length;
  const badMeta = (
    !al.vehicle_number
    || al.vehicle_number === "Unknown"
    || !al.location
    || al.location === "Location unavailable"
    || String(al.speed || "").startsWith("—")
  );
  return noMedia || badMeta;
}

async function captureVideoThumbnailDataUrl(al, videoUrl) {
  if (!al || !videoUrl || state.videoThumbAttempted.has(al.id)) return "";
  state.videoThumbAttempted.add(al.id);
  try {
    const mediaUrl = await fetchImageAsDataUrl(videoUrl);
    if (!mediaUrl) return "";
    const thumbDataUrl = await new Promise((resolve) => {
      const vid = document.createElement("video");
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        vid.pause();
        vid.removeAttribute("src");
        try { vid.load(); } catch {}
        resolve(val);
      };
      const timer = setTimeout(() => done(""), 12000);
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "auto";
      vid.onloadeddata = () => {
        try {
          const targetT = Number.isFinite(vid.duration) && vid.duration > 0.6 ? 0.5 : 0.05;
          vid.currentTime = targetT;
        } catch {
          done("");
        }
      };
      vid.onseeked = () => {
        try {
          const w = vid.videoWidth || 640;
          const h = vid.videoHeight || 360;
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(vid, 0, 0, w, h);
          const out = canvas.toDataURL("image/jpeg", 0.92);
          done(out && out.length > 500 ? out : "");
        } catch {
          done("");
        }
      };
      vid.onerror = () => done("");
      vid.src = mediaUrl;
    });
    if (thumbDataUrl) {
      cacheImageDataUrl(thumbDataUrl, thumbDataUrl);
      if (!(al.image_urls || []).length) {
        al.image_urls = [thumbDataUrl];
        al.generated_from_video = true;
      }
      const cur = getFilteredAlerts()[state.deckIndex];
      if (cur && cur.id === al.id) {
        renderTinderDeck();
      }
    }
    return thumbDataUrl;
  } catch {
    return "";
  }
}

async function refreshAlertInDeck(al, { silent = false } = {}) {
  if (!al || !al.id || !state.activeClient) return;
  if (state.alertRefreshInflight.has(al.id)) return;
  state.alertRefreshInflight.add(al.id);
  const emptyText = $("card-media-empty-text");
  const refreshBtn = $("btn-refresh-alert-media");
  if (emptyText && !al.image_urls?.length && !al.video_urls?.length) {
    emptyText.textContent = "Checking Cautio for images & metadata...";
  }
  if (refreshBtn) refreshBtn.disabled = true;
  try {
    const qs = new URLSearchParams({
      client: state.activeClient,
      alert_id: al.id,
      device_number: al.device_number || "",
      start_time: al.start_time || "",
      end_time: al.end_time || "",
    });
    const res = await api(`/api/client/alert/refresh?${qs.toString()}`);
    const fresh = res?.alert;
    if (!fresh) return;
    const merged = {
      ...al,
      image_urls: (fresh.image_urls || []).length ? fresh.image_urls : (al.image_urls || []),
      video_urls: (fresh.video_urls || []).length ? fresh.video_urls : (al.video_urls || []),
      generated_from_video: (fresh.image_urls || []).length ? !!fresh.generated_from_video : !!al.generated_from_video,
      vehicle_number: fresh.vehicle_number && fresh.vehicle_number !== "Unknown" ? fresh.vehicle_number : al.vehicle_number,
      location: fresh.location && fresh.location !== "Location unavailable" ? fresh.location : al.location,
      speed: fresh.speed && !String(fresh.speed).startsWith("—") ? fresh.speed : al.speed,
      driver_name: fresh.driver_name && fresh.driver_name !== "Unavailable" ? fresh.driver_name : al.driver_name,
      incident_time: fresh.incident_time || al.incident_time,
      default_caption: fresh.default_caption || al.default_caption,
      misalign_caption: fresh.misalign_caption || al.misalign_caption,
    };
    const list = state.overview?.alerts || [];
    const idx = list.findIndex((x) => x.id === al.id);
    if (idx >= 0) list[idx] = merged;

    const cur = getFilteredAlerts()[state.deckIndex];
    if (cur && cur.id === al.id) {
      const gainedMedia = ((merged.image_urls || []).length > (al.image_urls || []).length)
        || ((merged.video_urls || []).length > (al.video_urls || []).length);
      if (!silent) {
        toast(gainedMedia ? "Updated alert images & metadata!" : "Checked Cautio — no new media uploaded yet.", gainedMedia ? "ok" : "warn");
      } else if (gainedMedia) {
        toast(`Loaded new media for ${merged.vehicle_number}`);
      }
      renderTinderDeck();
    }
  } catch (e) {
    if (!silent) toast(e.message || "Failed refreshing alert", "err");
  } finally {
    state.alertRefreshInflight.delete(al.id);
    if (refreshBtn) refreshBtn.disabled = false;
    const cur = getFilteredAlerts()[state.deckIndex];
    if (cur && cur.id === al.id && emptyText && !(cur.image_urls || []).length && !(cur.video_urls || []).length) {
      emptyText.textContent = "No image/video attached on Cautio yet.";
    }
  }
}

function activateCardMediaChoice(al, kind, idx, { autoplay = false } = {}) {
  const imgs = al.image_urls || [];
  const vids = al.video_urls || [];
  const mainImg = $("card-main-img");
  const mainVid = $("card-main-video");
  const emptyBox = $("card-media-empty");
  const emptyText = $("card-media-empty-text");
  const thumbs = $("card-thumbs");

  if (kind === "video" && vids.length > 0) {
    state.selectedMediaKind = "video";
    state.selectedVideoIdx = Math.max(0, Math.min(idx, vids.length - 1));
    emptyBox?.classList.add("hidden");
    mainImg.classList.add("hidden");
    mainImg.removeAttribute("src");
    mainVid.classList.remove("hidden");
    mainVid.src = withApiBase(vids[state.selectedVideoIdx]);
    if (autoplay) mainVid.play().catch(() => {});
  } else {
    state.selectedMediaKind = "image";
    state.selectedThumbIdx = imgs.length ? Math.max(0, Math.min(idx, imgs.length - 1)) : 0;
    const chosen = imgs[state.selectedThumbIdx] || "";
    mainVid.pause();
    mainVid.removeAttribute("src");
    mainVid.classList.add("hidden");

    if (!chosen) {
      mainImg.onerror = null;
      mainImg.removeAttribute("src");
      mainImg.classList.add("hidden");
      emptyBox?.classList.remove("hidden");
      if (emptyText) {
        emptyText.textContent = state.alertRefreshInflight.has(al.id)
          ? "Checking Cautio for images & metadata..."
          : "No image/video attached on Cautio yet.";
      }
    } else {
      emptyBox?.classList.add("hidden");
      if (!chosen.startsWith("/api/video-thumb")) prefetchImageDataUrl(chosen);
      mainImg.classList.remove("hidden");
      mainImg.dataset.retry = "0";
      mainImg.onerror = () => {
        const curRetry = Number(mainImg.dataset.retry || "0");
        if (curRetry < 1) {
          mainImg.dataset.retry = "1";
          const sep = chosen.includes("?") ? "&" : "?";
          mainImg.src = `${withApiBase(chosen)}${sep}_r=${Date.now()}`;
          return;
        }
        mainImg.onerror = null;
        if (chosen.startsWith("/api/video-thumb") && vids.length > 0) {
          captureVideoThumbnailDataUrl(al, vids[0]);
          activateCardMediaChoice(al, "video", 0, { autoplay: false });
          return;
        }
        mainImg.removeAttribute("src");
        mainImg.classList.add("hidden");
        emptyBox?.classList.remove("hidden");
        if (emptyText) emptyText.textContent = "Image failed to load — click below to retry.";
      };
      mainImg.src = withApiBase(chosen);
    }
  }

  thumbs.querySelectorAll(".thumb-item").forEach((el) => {
    const isMatch = el.dataset.mkind === state.selectedMediaKind
      && Number(el.dataset.midx) === (state.selectedMediaKind === "video" ? state.selectedVideoIdx : state.selectedThumbIdx);
    el.classList.toggle("active", isMatch);
  });
  updateCardMediaPill(imgs, vids);
}

function renderTinderDeck() {
  $("panel-tinder").classList.remove("hidden");
  syncAlertFilterControls();
  const alerts = getFilteredAlerts();
  $("stat-posted").textContent = state.postedCount;
  $("stat-queued").textContent = state.queue.length;
  $("stat-skipped").textContent = state.skippedCount;

  if (!alerts.length) {
    $("swipe-card-wrap").classList.add("hidden");
    $("deck-finished").classList.remove("hidden");
    $("deck-progress").textContent = "0 / 0";
    const totalFetched = (state.overview?.alerts || []).length;
    const zeroMatch = totalFetched === 0;
    if ($("deck-finished-badge")) {
      $("deck-finished-badge").className = zeroMatch ? "tag tag-amber" : "tag tag-green";
      $("deck-finished-badge").textContent = zeroMatch ? "0 ALERTS MATCH FILTERS" : "DECK COMPLETE";
    }
    if ($("deck-finished-title")) {
      $("deck-finished-title").textContent = zeroMatch
        ? "No Alerts Match Current Filters"
        : "Filtered Out / Reviewed All Alerts";
    }
    if ($("deck-finished-sub")) {
      const hTxt = !state.filterPastHours
        ? "All Time"
        : state.filterPastHours < 1
          ? `Past ${Math.round(state.filterPastHours * 60)}m`
          : `Past ${state.filterPastHours}h`;
      $("deck-finished-sub").textContent = zeroMatch
        ? `0 alerts returned for ${hTxt}${state.filterHasMedia ? " + With Attachments" : ""}${state.filterUnack ? " + Unacknowledged" : ""}. Widen filters above or capture Snapshot View.`
        : "No remaining unreviewed alerts in this filter view. Review again, change vehicle/dedupe filters, or save CRM.";
    }
    $("btn-reset-filters-inline")?.classList.toggle("hidden", !zeroMatch);
    $("btn-open-snap-empty")?.classList.toggle("hidden", !!state.overview?.live_status?.all_offline);
    $("btn-reopen-deck")?.classList.toggle("hidden", zeroMatch);
    return;
  }

  $("btn-reset-filters-inline")?.classList.add("hidden");
  $("btn-open-snap-empty")?.classList.add("hidden");
  $("btn-reopen-deck")?.classList.remove("hidden");
  if ($("deck-finished-badge")) {
    $("deck-finished-badge").className = "tag tag-green";
    $("deck-finished-badge").textContent = "DECK COMPLETE";
  }
  if ($("deck-finished-title")) $("deck-finished-title").textContent = "All Alerts Reviewed!";
  if ($("deck-finished-sub")) $("deck-finished-sub").textContent = "Click below to review your queued posts & auto-filled CRM numbers before saving.";

  if (state.deckIndex >= alerts.length) {
    $("swipe-card-wrap").classList.add("hidden");
    $("deck-finished").classList.remove("hidden");
    $("deck-progress").textContent = `${alerts.length} / ${alerts.length}`;
    return;
  }

  $("swipe-card-wrap").classList.remove("hidden");
  $("deck-finished").classList.add("hidden");
  $("deck-progress").textContent = `Alert ${state.deckIndex + 1} of ${alerts.length}`;

  const al = alerts[state.deckIndex];
  state.selectedThumbIdx = 0;
  state.selectedVideoIdx = 0;
  state.selectedMediaKind = (al.image_urls || []).length ? "image" : ((al.video_urls || []).length ? "video" : "image");
  $("card-alert-badge").textContent = al.alert_label;
  $("card-time-badge").textContent = al.incident_time || "—";
  $("card-vehicle").textContent = al.vehicle_number;
  $("card-speed").textContent = al.speed || "—";
  $("card-driver").textContent = al.driver_name || "Unavailable";
  $("card-location").textContent = al.location || "—";

  // Count how many unreviewed alerts exist with the exact same vehicle + alert_type
  const remainingSame = alerts.slice(state.deckIndex).filter(
    (x) => x.vehicle_number === al.vehicle_number && x.alert_type === al.alert_type
  ).length;
  const repBadge = $("card-repeat-badge");
  const skipSimBtn = $("btn-skip-similar");
  if (remainingSame > 1) {
    repBadge?.classList.remove("hidden");
    if (repBadge) repBadge.textContent = `${remainingSame}× same alert`;
    skipSimBtn?.classList.remove("hidden");
    if (skipSimBtn) skipSimBtn.textContent = `Skip ${remainingSame - 1} repeats`;
  } else {
    repBadge?.classList.add("hidden");
    skipSimBtn?.classList.add("hidden");
  }

  // Highlight initial template chip & populate caption
  const initKey = al.template_key || "generic";
  const initGroup = PROMPT_META_BY_KEY.get(initKey)?.group || initKey;
  state.currentTemplateKey = initKey;
  state.currentIsFatigue = !!al.is_fatigue;
  state.currentAlertLabel = al.alert_label;
  document.querySelectorAll("#card-template-pills .tmpl-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.tkey === initKey || b.dataset.tkey === initGroup);
  });
  renderCardVariants(initKey, al);
  $("card-caption").value = ensureBoldTeamMention(al.default_caption || "");

  const imgs = al.image_urls || [];
  const vids = al.video_urls || [];
  if (imgs[0] && !imgs[0].startsWith("/api/video-thumb")) prefetchImageDataUrl(imgs[0]);
  const nextAl = alerts[state.deckIndex + 1];
  if (nextAl?.image_urls?.[0] && !nextAl.image_urls[0].startsWith("/api/video-thumb")) {
    prefetchImageDataUrl(nextAl.image_urls[0]);
  }

  const thumbs = $("card-thumbs");
  thumbs.innerHTML = "";
  imgs.forEach((url, idx) => {
    const t = document.createElement("div");
    t.className = "thumb-item";
    t.dataset.mkind = "image";
    t.dataset.midx = String(idx);
    if (al.generated_from_video && idx === 0) {
      t.title = "Generated snapshot frame from alert video";
    }
    const imgEl = document.createElement("img");
    imgEl.src = withApiBase(url);
    imgEl.onerror = () => {
      if (!imgEl.dataset.retry) {
        imgEl.dataset.retry = "1";
        const sep = url.includes("?") ? "&" : "?";
        imgEl.src = `${withApiBase(url)}${sep}_r=${Date.now()}`;
      }
    };
    t.appendChild(imgEl);
    t.onclick = () => {
      activateCardMediaChoice(al, "image", idx);
    };
    thumbs.appendChild(t);
  });

  vids.forEach((vurl, vidx) => {
    const vt = document.createElement("div");
    vt.className = "thumb-item";
    vt.dataset.mkind = "video";
    vt.dataset.midx = String(vidx);
    vt.style.cssText = "display:flex;align-items:center;justify-content:center;background:var(--surface-2);font-weight:700;font-size:12px;color:var(--accent);";
    vt.textContent = vids.length > 1 ? `▶ Video ${vidx + 1}` : "▶ Video";
    vt.title = "Select & preview video clip (will send video on Right Arrow)";
    vt.onclick = () => {
      activateCardMediaChoice(al, "video", vidx, { autoplay: true });
      toast("Selected Video clip for WhatsApp");
    };
    thumbs.appendChild(vt);
  });

  const refreshMediaBtn = $("btn-refresh-alert-media");
  if (refreshMediaBtn) {
    refreshMediaBtn.onclick = () => refreshAlertInDeck(al, { silent: false });
  }

  const pill = $("card-media-send-pill");
  if (pill) {
    pill.onclick = () => {
      if (!vids.length || !imgs.length) return;
      const nextKind = state.selectedMediaKind === "video" ? "image" : "video";
      activateCardMediaChoice(al, nextKind, nextKind === "video" ? state.selectedVideoIdx : state.selectedThumbIdx, { autoplay: nextKind === "video" });
      toast(nextKind === "video" ? "Switched to sending Video clip" : "Switched to sending Photo");
    };
  }
  activateCardMediaChoice(al, state.selectedMediaKind, 0, { autoplay: false });

  if (!imgs.length && vids.length > 0 && !state.videoThumbAttempted.has(al.id)) {
    captureVideoThumbnailDataUrl(al, vids[0]);
  }
  if (alertNeedsRefresh(al) && !state.alertRefreshAttempted.has(al.id)) {
    state.alertRefreshAttempted.add(al.id);
    refreshAlertInDeck(al, { silent: true });
  }
}

function animateSwipe(dir, cb) {
  const card = $("swipe-card");
  card.classList.add(dir === "left" ? "anim-left" : "anim-right");
  setTimeout(() => {
    card.classList.remove("anim-left", "anim-right");
    cb();
  }, 95);
}

function handleSkip() {
  if (state.postActionInFlight) return;
  const alerts = getFilteredAlerts();
  if (state.deckIndex >= alerts.length) return;
  state.postActionInFlight = true;
  state.skippedCount++;
  state.deckIndex++;
  animateSwipe("left", () => {
    state.postActionInFlight = false;
    renderTinderDeck();
  });
}

async function handlePost() {
  if (state.postActionInFlight || waBusy() || state.pendingWaConfirm || state.crmSaving) return;
  const alerts = getFilteredAlerts();
  if (state.deckIndex >= alerts.length) return;
  const al = alerts[state.deckIndex];
  const caption = $("card-caption").value.trim();
  const selMedia = getSelectedCardMedia(al);
  const images = selMedia.url ? [selMedia.url] : [];
  const usedFatigue = state.currentTemplateKey ? !!state.currentIsFatigue : !!al.is_fatigue;
  const usedLabel = state.currentAlertLabel || al.alert_label;
  const isMis = isMisalignTemplateKey(state.currentTemplateKey);
  const misMeta = isMis ? misalignMetaFromKey(state.currentTemplateKey) : null;
  const postKind = isMis
    ? (misMeta.type === "blurred" ? "camera_blurred" : misMeta.type === "blocked" ? "camera_blocked" : "camera_misalignment")
    : "whatsapp_alert";
  const postParams = {
    client: state.activeClient,
    alert_id: al.id,
    vehicle_number: al.vehicle_number || "",
    alert_type: isMis ? postKind : String(al.alert_type ?? al.alert_label ?? usedLabel ?? ""),
    message: caption,
    images,
    media_kind: selMedia.kind,
    is_fatigue: usedFatigue,
    kind: postKind,
  };
  const recordMisalignIfNeeded = () => {
    if (isMis) {
      state.misalignedVehicles.add(al.vehicle_number);
      state.misalignDetails.set(al.vehicle_number, misMeta);
    }
  };
  const advanceAfterDeckPost = (countAsPosted = true) => {
    if (countAsPosted) state.postedCount++;
    if (countAsPosted && usedFatigue) state.fatiguePostedCount++;
    // A delayed manual verification may arrive after the user moved to another alert.
    if (getFilteredAlerts()[state.deckIndex]?.id !== al.id) {
      updateDonePill();
      return;
    }
    state.postActionInFlight = true;
    state.deckIndex++;
    updateDonePill();
    animateSwipe("right", () => {
      state.postActionInFlight = false;
      renderTinderDeck();
    });
  };

  if (wasRecentlySentDuplicate(postParams)) {
    toast("This alert was already posted. Skipped without counting it again.", "warn");
    advanceAfterDeckPost(false);
    return;
  }

  if (state.settings.post_mode === "queue" && state.settings.whatsapp_mode !== "manual") {
    if (waGuard.block(postParams)) return;
    if (isQueuedDuplicate(postParams)) {
      toast(`Already in queue (${al.vehicle_number}) — skipped duplicate.`, "warn");
      advanceAfterDeckPost(false);
      return;
    }
    recordMisalignIfNeeded();
    state.queue.push(waGuard.prepare({
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      client: state.activeClient,
      alert_id: al.id,
      vehicle_number: al.vehicle_number,
      alert_type: postParams.alert_type,
      alert_label: usedLabel,
      is_fatigue: usedFatigue,
      message: caption,
      images,
      kind: postKind,
    }));
    advanceAfterDeckPost(false);
    toast(`Queued ${al.vehicle_number} (${usedLabel})`);
    return;
  }

  // Instant Send / Stage & Confirm
  const swipeBtn = $("btn-swipe-right");
  const swipeLbl = $("label-post-btn");
  const willStage = shouldStageBeforeSend();
  state.postActionInFlight = true;
  if (swipeBtn) swipeBtn.disabled = true;
  if (willStage && swipeLbl) swipeLbl.textContent = "Staging in WA...";
  try {
    const flowRes = await executeWithConfirmFlow(
      postParams,
      async (res) => {
        recordMisalignIfNeeded();
        toast(res.dry_run ? `[DRY RUN] Logged WA post for ${al.vehicle_number}` : `Submitted to WhatsApp for ${al.vehicle_number}`);
        if (!res.outboxQueued) refreshOutboxCount().catch(() => {});
        advanceAfterDeckPost(true);
      },
    );
    if (flowRes?.staged || flowRes?.duplicateBlocked || flowRes?.busy) {
      state.postActionInFlight = false;
    }
  } catch (e) {
    state.postActionInFlight = false;
    toast(e.message, e?.duplicateBlocked || e?.sendAttempted ? "warn" : "err");
  } finally {
    if (swipeBtn) swipeBtn.disabled = false;
    updatePostButtonLabel();
  }
}

function renderQueueDrawer() {
  const drawer = $("queue-drawer");
  if (!state.queue.length) {
    drawer.classList.add("hidden");
    return;
  }
  drawer.classList.remove("hidden");
  $("queue-count").textContent = state.queue.length;
  const list = $("queue-list");
  list.innerHTML = "";
  state.queue.forEach((q, idx) => {
    const row = document.createElement("div");
    row.className = "queue-item";
    row.innerHTML = `
      <div style="min-width:0;flex:1;">
        <strong>${escapeHtml(q.vehicle_number)}</strong> <span class="tag tag-amber">${escapeHtml(q.alert_label)}</span>
        <div class="muted text-xs" style="margin-top:2px;">${escapeHtml(q.message)}</div>
      </div>
      <button class="btn btn-icon btn-sm" title="Remove">✕</button>
    `;
    row.querySelector("button").onclick = () => {
      if (waBusy() || state.crmSaving) return;
      const issue = waGuard.relevant(q);
      if (issue && !["sent","skipped"].includes(issue.status)) return waGuard.review(issue);
      removeQueuedPost(q);
      renderTinderDeck();
    };
    list.appendChild(row);
  });
}

// ---- MISALIGNMENT MODAL (3 TYPES: MISALIGNED / BLURRED / BLOCKED) ----

function renderMisalignModalControls({ resetMessage = true } = {}) {
  const info = state.misalignPendingItem;
  if (!info) return;
  const variants = PROMPT_CATALOG.filter((p) => p.misType === info.type && p.cam === info.camera);

  document.querySelectorAll("#misalign-type-pills .issue-type-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mtype === info.type);
  });
  document.querySelectorAll("#misalign-cam-pills .chip").forEach((b) => {
    const cam = b.dataset.mcam;
    const hasVariants = PROMPT_CATALOG.some((p) => p.misType === info.type && p.cam === cam);
    b.classList.toggle("hidden", !hasVariants);
    b.classList.toggle("active", cam === info.camera);
  });

  if (!variants.length) {
    const fallback = PROMPT_CATALOG.find((p) => p.misType === info.type) || PROMPT_CATALOG[0];
    info.camera = fallback.cam;
    info.templateKey = fallback.key;
    return renderMisalignModalControls({ resetMessage });
  }

  if (!variants.some((v) => v.key === info.templateKey)) {
    info.templateKey = variants[0].key;
  }

  const varWrap = $("misalign-variant-pills");
  if (varWrap) {
    varWrap.innerHTML = "";
    variants.forEach((v) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `tmpl-chip ${v.key === info.templateKey ? "active" : ""}`;
      b.textContent = v.shortLabel || v.label;
      b.onclick = () => {
        info.templateKey = v.key;
        renderMisalignModalControls({ resetMessage: true });
      };
      varWrap.appendChild(b);
    });
  }

  const sumEl = $("misalign-type-summary");
  if (sumEl) {
    sumEl.textContent = `${MISALIGN_TYPE_LABELS[info.type] || info.type} · ${MISALIGN_CAM_LABELS[info.camera] || info.camera}`;
    sumEl.className = `tag ${info.type === "blocked" ? "tag-amber" : info.type === "blurred" ? "tag-green" : "tag-amber"}`;
  }

  if (resetMessage) {
    const rendered = renderTemplateEntry("alert_messages", info.templateKey, { vehicle: info.vehicleNumber });
    $("misalign-msg-input").value = rendered || info.fallbackCaption || "";
  }
}

function openMisalignModal(vehicleNumber, captionOrOpts, images) {
  const opts = typeof captionOrOpts === "string"
    ? { caption: captionOrOpts }
    : (captionOrOpts || {});
  const initialCam = opts.camera
    || (opts.channel ? inferMisalignCameraFromChannel(opts.channel) : null)
    || (opts.alertType !== undefined ? inferMisalignCameraFromAlert(opts.alertType) : null)
    || "driver";
  const initialMeta = opts.templateKey ? misalignMetaFromKey(opts.templateKey) : null;

  state.misalignPendingItem = {
    vehicleNumber,
    images: images || [],
    type: opts.type || initialMeta?.type || "misaligned",
    camera: initialMeta?.camera || initialCam,
    templateKey: opts.templateKey || null,
    fallbackCaption: opts.caption || "",
  };
  $("misalign-veh-label").textContent = vehicleNumber;
  renderMisalignModalControls({ resetMessage: true });
  $("modal-misalign").classList.remove("hidden");
}

async function confirmMisalign(sendWa) {
  const info = state.misalignPendingItem;
  if (!info || state.inFlightActions.has("misalign")) return;
  state.inFlightActions.add("misalign");
  const btnPost = $("btn-misalign-post");
  const btnFlag = $("btn-misalign-flag-only");
  if (btnPost) btnPost.disabled = true;
  if (btnFlag) btnFlag.disabled = true;
  try {
    state.misalignedVehicles.add(info.vehicleNumber);
    state.misalignDetails.set(info.vehicleNumber, {
      type: info.type,
      camera: info.camera,
      templateKey: info.templateKey,
    });

    const typeLabel = MISALIGN_TYPE_LABELS[info.type] || "Misaligned";
    const postKind = info.type === "blurred" ? "camera_blurred" : info.type === "blocked" ? "camera_blocked" : "camera_misalignment";

    if (sendWa) {
      const msg = $("misalign-msg-input").value.trim();
      if (state.settings.post_mode === "queue" && state.settings.whatsapp_mode !== "manual") {
        const qItem = {
          id: `q_mis_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          client: state.activeClient,
          vehicle_number: info.vehicleNumber,
          alert_type: `${postKind}:${info.camera || ""}`,
          alert_label: `${typeLabel} (${MISALIGN_CAM_LABELS[info.camera] || info.camera})`,
          is_fatigue: false,
          message: msg,
          images: info.images,
          kind: postKind,
        };
        if (wasRecentlySentDuplicate(qItem) || isQueuedDuplicate(qItem)) {
          toast(`Guardrail: duplicate misalignment alert skipped (${info.vehicleNumber}).`, "warn");
        } else {
          state.queue.push(waGuard.prepare(qItem));
          toast(`Flagged ${info.vehicleNumber} (${typeLabel}) & queued WA alert`);
        }
      } else {
        try {
          await executeWithConfirmFlow(
            {
              client: state.activeClient,
              vehicle_number: info.vehicleNumber,
              alert_type: `${postKind}:${info.camera || ""}`,
              message: msg,
              images: info.images,
              kind: postKind,
            },
            async (res) => {
              state.postedCount++;
              toast(res.dry_run
                ? `[DRY RUN] Flagged & logged WA ${typeLabel.toLowerCase()} for ${info.vehicleNumber}`
                : `Submitted ${typeLabel.toLowerCase()} alert for ${info.vehicleNumber}`);
              if (!res.outboxQueued) refreshOutboxCount().catch(() => {});
              updateDonePill();
              if (!$("panel-snapshots").classList.contains("hidden")) renderSnapshotGrid();
            },
          );
        } catch (e) {
          toast(e.message, "err");
        }
      }
    } else {
      toast(`Flagged ${info.vehicleNumber} as ${typeLabel}`);
    }

    $("modal-misalign").classList.add("hidden");
    updateDonePill();
    if (!$("panel-snapshots").classList.contains("hidden")) renderSnapshotGrid();
  } finally {
    if (btnPost) btnPost.disabled = false;
    if (btnFlag) btnFlag.disabled = false;
    state.inFlightActions.delete("misalign");
  }
}

// ---- CRM REVIEW MODAL ----

function openCrmReviewModal() {
  if (!state.overview || state.overview.needs_mapping) return;
  const st = state.overview.live_status;
  const misList = Array.from(state.misalignedVehicles);
  if (state.pendingWaConfirm || _waStagingInFlight || state.inFlightActions.has("flush_queue")) {
    return toast("Wait for WhatsApp before reviewing CRM.", "warn");
  }
  waGuard.render();
  const totalAlertsPosted = state.postedCount + state.queue.length;

  $("crm-hour-warning").classList.toggle("hidden", !state.earlierHour);
  // A sidebar refresh must never attach a different hour or record version to this draft.
  state.reviewContext = {
    client: state.activeClient, hour: state.slot, date: state.shiftDate,
    source: state.boardSource, earlier: state.earlierHour, dryRun: state.settings.dry_run,
    permit: state.crmSavePermits[`${state.slot}|${state.activeClient}`]
  };
  $("crm-review-title").textContent = `${state.activeClient} · ${formatSlot(state.slot)}`;
  $("crm-inp-live").value = st.live;
  $("crm-inp-alerts").value = totalAlertsPosted;
  $("crm-inp-misaligned").value = misList.join(", ");

  // Auto-pick exact CRM status rule
  if (st.all_offline) {
    $("crm-inp-status").value = "All Vehicles are Offline";
  } else if (misList.length > 0) {
    $("crm-inp-status").value = "Updated";
  } else {
    $("crm-inp-status").value = "No Misalignment";
  }

  const fatigueCount = state.fatiguePostedCount + state.queue.filter(item=>item.is_fatigue).length;
  const hasFatigue = fatigueCount > 0;
  $("crm-inp-fatigue").value = hasFatigue ? "Yes" : "No";
  $("crm-inp-fatigue-count").value = hasFatigue ? fatigueCount : "";
  $("crm-inp-fatigue-count").disabled = !hasFatigue;
  $("crm-inp-notes").value = "";
  if (state.earlierHour) {
    const row = state.clients.find(c => c.client === state.activeClient);
    // An earlier CRM record must never be overwritten with today's live telemetry.
    $("crm-inp-live").value = row?.liveVehicles ?? "";
    $("crm-inp-alerts").value = row?.alertCount ?? "";
    $("crm-inp-misaligned").value = row?.misalignVehicles ?? "";
    $("crm-inp-status").value = row?.status || "";
    $("crm-inp-fatigue").value = row?.fatigue || "No";
    $("crm-inp-fatigue-count").value = row?.fatigueCount ?? "";
    $("crm-inp-fatigue-count").disabled = row?.fatigue !== "Yes";
    $("crm-inp-notes").value = row?.notes ?? "";
  }

  const bdEl = $("crm-misalign-breakdown");
  if (bdEl) {
    const parts = (state.earlierHour ? [] : misList).map((plate) => {
      const m = state.misalignDetails.get(plate);
      if (!m) return `${plate} (Misaligned)`;
      return `${plate} (${MISALIGN_TYPE_LABELS[m.type] || m.type} · ${MISALIGN_CAM_LABELS[m.camera] || m.camera})`;
    });
    if (parts.length) {
      bdEl.classList.remove("hidden");
      bdEl.innerHTML = `<span>Breakdown: ${escapeHtml(parts.join(", "))}</span> <button type="button" id="btn-crm-append-breakdown" class="link-btn">+ Add to Notes</button>`;
      const addBtn = $("btn-crm-append-breakdown");
      if (addBtn) {
        addBtn.onclick = () => {
          const cur = $("crm-inp-notes").value.trim();
          const line = `Camera issues: ${parts.join("; ")}`;
          $("crm-inp-notes").value = cur ? `${cur}\n${line}` : line;
          toast("Added breakdown to CRM notes");
        };
      }
    } else {
      bdEl.classList.add("hidden");
      bdEl.innerHTML = "";
    }
  }

  const warn = $("crm-queue-warning");
  if (state.queue.length > 0) {
    warn.classList.remove("hidden");
    warn.textContent = `Note: You have ${state.queue.length} queued WhatsApp post(s). Saving will flush them first (${state.settings.dry_run ? "Dry-Run simulated" : "LIVE WhatsApp"}) and then save CRM.`;
  } else {
    warn.classList.add("hidden");
  }

  $("btn-crm-confirm-save").textContent = state.settings.dry_run
    ? "Simulate CRM save"
    : "Confirm & save live to CRM";

  $("modal-crm-review").classList.remove("hidden");
  $("crm-review-title").tabIndex = -1;
  $("crm-review-title").focus({ preventScroll: true });
}

function reviewStillCurrent(review) {
  if (!review || review !== state.reviewContext || state.hourStale ||
      review.client !== state.activeClient || review.hour !== state.slot ||
      review.date !== state.shiftDate || review.earlier !== state.earlierHour ||
      review.source !== boardSource() || review.dryRun !== state.settings.dry_run) return false;
  const permit = state.crmSavePermits[`${review.hour}|${review.client}`];
  return review.permit?.recordVersion === permit?.recordVersion &&
    state.clients.some(c => c.client === review.client);
}

async function submitCrmSave() {
  if (state.crmSaving) return;
  const review = state.reviewContext;
  if (!reviewStillCurrent(review)) {
    toast("The working hour or client record changed. Refresh the hour and reopen CRM review.", "warn");
    return;
  }
  if (waBusy() || state.pendingWaConfirm || state.postActionInFlight) return toast("Wait for WhatsApp before saving CRM.","warn");
  const { client: savedClient, hour, permit } = review;
  const {issue,sent} = waGuard.status();
  if (issue && !(state.queue.some(q=>q.waKey===issue.key) && ["failed","retry"].includes(issue.status))) {
    $("modal-crm-review").classList.add("hidden");
    waGuard.review(issue);
    return;
  }
  if (!state.earlierHour && !state.settings.dry_run && !sent && !state.queue.length &&
      !window.confirm("No WhatsApp post has been submitted for this client this hour. Save CRM only?")) return;
  if (state.earlierHour) {
    if (!canReadHours() || (!state.settings.dry_run && !hasHourPermit(permit))) {
      toast("Refresh this hour in CRM before saving.", "err");
      return;
    }
    if (!$("crm-inp-status").value || !$("crm-inp-live").value || !$("crm-inp-live").checkValidity()) {
      toast("Enter the vehicle count and status for the selected hour.", "warn");
      return;
    }
  }
  const btn = $("btn-crm-confirm-save");
  const prevBtnText = btn?.textContent || "";
  state.crmSaving = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = state.settings.dry_run ? "Simulating..." : "Saving CRM...";
  }
  try {
    if (state.queue.length > 0) {
      await flushWhatsAppQueue(state.queue);
      if (state.queue.length || waGuard.status().issue) throw Error("Review the remaining WhatsApp posts before saving CRM.");
      $("crm-queue-warning").classList.add("hidden");
      if (!reviewStillCurrent(review)) {
        toast("The queue was processed, but the CRM record changed. Reopen CRM review before saving.", "warn");
        return;
      }
    }

    const form = {
      liveVehicles: $("crm-inp-live").value,
      status: $("crm-inp-status").value,
      alertCount: $("crm-inp-alerts").value,
      misalignVehicles: $("crm-inp-misaligned").value,
      fatigue: $("crm-inp-fatigue").value,
      fatigueCount: $("crm-inp-fatigue-count").value,
      notes: $("crm-inp-notes").value,
    };

    const isLiveBridgeCrm =
      state.settings.data_source === "live" && !state.settings.dry_run && state.connections.crm?.via === "chrome-bridge";

    let res;
    let liveCrmUpdatedAt = null;
    let liveCrmBody = null;
    if (isLiveBridgeCrm) {
      liveCrmBody = {
        client: savedClient,
        slot: hour,
        ...form,
        ...(permit ? { requestId: crypto.randomUUID(), saveToken: permit.token, recordVersion: permit.recordVersion } : {}),
      };
      const br = await bridgeFetch("/api/crm/update", "POST", liveCrmBody);
      if (!br.ok || !br.data?.success) {
        throw new Error(br.data?.error || br.error || `CRM update failed (${br.status})`);
      }
      if (br.data.savePermit && hour != null) {
        state.crmSavePermits[`${hour}|${savedClient}`] = br.data.savePermit;
      }
      liveCrmUpdatedAt = br.data.updatedAt || "now";
      res = { ok: true, dry_run: false };
      window.dispatchEvent(new CustomEvent("cautio:crm-saved", {
        detail: { client: savedClient, hour, updatedAt: liveCrmUpdatedAt },
      }));
    } else {
      res = await api("/api/crm/save", {
        method: "POST",
        body: JSON.stringify({
          client: savedClient,
          slot: hour,
          expected_dry_run:review.dryRun,
          form,
        }),
      });
    }

    // Optimistically mark client done so next pending client opens with zero waterfall wait
    const optimisticPatch = {
      status: form.status,
      liveVehicles: form.liveVehicles,
      alertCount: form.alertCount,
      misalignVehicles: form.misalignVehicles,
      fatigue: form.fatigue,
      fatigueCount: form.fatigueCount,
      notes: form.notes,
      lastUpdated: "Just now",
    };
    state.optimisticSavedClients.set(savedClient, { patch: optimisticPatch, savedAt: Date.now() });
    state.clients = state.clients.map((c) => (c.client === savedClient ? { ...c, ...optimisticPatch } : c));

    $("modal-crm-review").classList.add("hidden");
    toast(res.dry_run ? `[DRY RUN] Simulated CRM save for ${savedClient}` : `Saved ${savedClient} live to CRM!`);

    // Background outbox record + sidebar/permit sync (do not block advancing to the next client)
    if (isLiveBridgeCrm && liveCrmBody) {
      api("/api/outbox/record", {
        method: "POST",
        body: JSON.stringify({
          kind: "crm_update",
          dry_run: false,
          target: savedClient,
          payload: liveCrmBody,
          result: `Saved live via Chrome Bridge (${liveCrmUpdatedAt})`,
        }),
      })
        .then(() => refreshOutboxCount())
        .catch(() => {});
    } else {
      refreshOutboxCount().catch(() => {});
    }

    // Immediately auto-select next pending client while refreshing CRM state in background
    const nextPending = state.clients.find((c) => !c.status && c.client !== savedClient);
    if (nextPending) {
      selectClient(nextPending.client,{afterSave:true});
    } else {
      renderClientList();
      $("stage-active").classList.add("hidden");
      $("stage-empty").classList.remove("hidden");
    }
    refreshClients({ silent: true }).catch(() => {});
  } catch (e) {
    if (state.queue.length) $("modal-crm-review").classList.add("hidden");
    toast(e.message, "err");
  } finally {
    state.crmSaving = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevBtnText || "Confirm & save live to CRM";
    }
  }
}

// ---- MAPPINGS / TEMPLATES / OUTBOX TABS ----

function applyMappingsFilter({ scrollTop = false } = {}) {
  const q = (state.mappingsFilterQuery || "").trim().toLowerCase();
  const rows = Array.from(document.querySelectorAll("#mappings-tbody tr.mapping-row"));
  let visibleCount = 0;
  rows.forEach((tr) => {
    const text = Array.from(tr.querySelectorAll("input"))
      .map((el) => el.value || "")
      .join(" ")
      .toLowerCase();
    const match = !q || text.includes(q);
    tr.classList.toggle("hidden", !match);
    if (match) visibleCount += 1;
  });
  const emptyRow = $("mappings-empty-row");
  if (emptyRow) {
    emptyRow.classList.toggle("hidden", visibleCount > 0);
    const emptyText = $("mappings-empty-text");
    if (emptyText) {
      emptyText.textContent = rows.length
        ? `No client mappings match "${(state.mappingsFilterQuery || "").trim()}".`
        : "No client mappings saved yet.";
    }
  }
  const countEl = $("mappings-match-count");
  if (countEl) {
    const unit = rows.length === 1 ? "mapping" : "mappings";
    if (!rows.length) countEl.textContent = "0 mappings";
    else if (q) countEl.textContent = `${visibleCount} of ${rows.length} ${unit}`;
    else countEl.textContent = `${rows.length} ${unit}`;
  }
  const clearBtn = $("btn-mappings-clear");
  if (clearBtn) clearBtn.classList.toggle("hidden", !q);
  if (scrollTop) {
    const view = $("view-mappings");
    const card = document.querySelector("#view-mappings .card");
    if (card) card.scrollTop = 0;
    if (view) view.scrollTop = 0;
  }
}

async function loadMappingsTab() {
  if (!state.auth.unlocked) {
    requireProtectedAuth(() => activateTab("mappings"), PROTECTED_LABELS.mappings);
    return;
  }
  const data = await api("/api/mappings");
  const tbody = $("mappings-tbody");
  tbody.innerHTML = "";
  const headings = tbody.closest("table").querySelectorAll("th");
  Object.entries(data.clients || {}).forEach(([crmName, m]) => {
    const tr = document.createElement("tr");
    tr.className = "mapping-row";
    tr.innerHTML = `
      <td><input class="input input-sm m-crm" value="${escapeAttr(crmName)}" /></td>
      <td><input class="input input-sm m-orgname" value="${escapeAttr(m.monitoring_org_name || "")}" /></td>
      <td><input class="input input-sm m-orgid" value="${escapeAttr(m.org_id || "")}" placeholder="UUID" /></td>
      <td><input class="input input-sm m-wa" value="${escapeAttr(m.whatsapp_group || "")}" placeholder="Group name (optional if link set)" /></td>
      <td><input class="input input-sm m-walink" value="${escapeAttr(m.whatsapp_link || "")}" placeholder="https://chat.whatsapp.com/..." /></td>
      <td><input class="input input-sm m-mention" value="${escapeAttr(ensureBoldTeamMention(m.mention || "*@Team*"))}" /></td>
      <td style="display:flex;gap:6px;">
        <button class="btn btn-primary btn-sm btn-save-row">Save</button>
        <button class="btn btn-danger btn-sm btn-del-row" aria-label="Delete mapping">✕</button>
      </td>
    `;
    tr.querySelectorAll("input").forEach((field, i) => {
      const title = headings[i].textContent;
      field.setAttribute("aria-label", title);
      field.closest("td").dataset.label = title;
    });
    tr.querySelector(".btn-save-row").onclick = async () => {
      try {
        await api("/api/mappings", {
          method: "POST",
          body: JSON.stringify({
            crm_name: tr.querySelector(".m-crm").value,
            monitoring_org_name: tr.querySelector(".m-orgname").value,
            org_id: tr.querySelector(".m-orgid").value,
            whatsapp_group: tr.querySelector(".m-wa").value,
            whatsapp_link: tr.querySelector(".m-walink").value,
            mention: tr.querySelector(".m-mention").value,
          }),
        });
        toast("Mapping saved");
        refreshClients();
      } catch (e) { toast(e.message, "err"); }
    };
    tr.querySelector(".btn-del-row").onclick = async () => {
      try {
        await api(`/api/mappings?crm_name=${encodeURIComponent(crmName)}`, { method: "DELETE" });
        toast("Mapping removed");
        loadMappingsTab();
        refreshClients();
      } catch (e) { toast(e.message, "err"); }
    };
    tbody.appendChild(tr);
  });
  const emptyRow = document.createElement("tr");
  emptyRow.id = "mappings-empty-row";
  emptyRow.className = "hidden";
  emptyRow.innerHTML = `<td colspan="7" class="mappings-empty-cell muted text-sm"><span id="mappings-empty-text">No client mappings saved yet.</span></td>`;
  tbody.appendChild(emptyRow);
  const searchInput = $("mappings-search");
  if (searchInput && searchInput.value !== (state.mappingsFilterQuery || "")) {
    searchInput.value = state.mappingsFilterQuery || "";
  }
  applyMappingsFilter();
}

function applyTemplatesTabFilter() {
  const q = (state.templatesFilterQuery || "").trim().toLowerCase();
  const cat = state.templatesFilterCat || "all";
  document.querySelectorAll("#templates-form .template-card").forEach((card) => {
    const cCat = card.dataset.tcat || "alerts";
    const matchCat = cat === "all" || cCat === cat;
    const text = `${card.dataset.search || ""} ${card.querySelector("textarea")?.value || ""}`.toLowerCase();
    const matchQ = !q || text.includes(q);
    card.classList.toggle("hidden", !(matchCat && matchQ));
  });
}

function resolveTemplateFilterBucket(key, category) {
  if (category === "status_messages") {
    return (key.includes("offline_call") || key.includes("customer_query")) ? "combos" : "status";
  }
  const meta = PROMPT_META_BY_KEY.get(key);
  if (meta?.misType) return meta.misType;
  if (meta?.pcat === "combos" || meta?.pcat === "calls" || key.startsWith("tried_call_")) return "combos";
  return "alerts";
}

async function loadTemplatesTab() {
  if (!state.auth.unlocked) {
    requireProtectedAuth(() => activateTab("templates"), PROTECTED_LABELS.templates);
    return;
  }
  const data = await api("/api/templates");
  const t = data.templates || {};
  state.templatesCache = t;
  const form = $("templates-form");
  form.innerHTML = "";

  const addGroup = (title, obj, category) => {
    Object.entries(obj || {}).forEach(([key, val]) => {
      const meta = PROMPT_META_BY_KEY.get(key);
      const bucket = resolveTemplateFilterBucket(key, category);
      const card = document.createElement("div");
      card.className = "template-card";
      card.dataset.tcat = bucket;
      card.dataset.search = `${key} ${meta?.label || ""} ${title}`;
      card.innerHTML = `
        <div class="label-row">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong>${escapeHtml(meta?.label || title)}</strong>
            <code>${escapeHtml(key)}</code>
          </div>
          <button type="button" class="link-btn btn-copy-raw">Copy</button>
        </div>
        <textarea class="input textarea tmpl-input" data-cat="${category}" data-key="${key}" rows="3">${escapeHtml(val)}</textarea>
      `;
      card.querySelector(".btn-copy-raw").onclick = () => copyToClipboard(card.querySelector("textarea").value);
      form.appendChild(card);
    });
  };

  addGroup("Alert Message", t.alert_messages, "alert_messages");
  addGroup("Status Message", t.status_messages, "status_messages");
  applyTemplatesTabFilter();
}

async function saveTemplatesTab() {
  const payload = { alert_messages: {}, status_messages: {} };
  document.querySelectorAll(".tmpl-input").forEach((el) => {
    payload[el.dataset.cat][el.dataset.key] = el.value;
  });
  const res = await api("/api/templates", { method: "POST", body: JSON.stringify(payload) });
  const saved = res.templates || payload;
  state.templatesCache = saved;
  if (state.overview) {
    state.overview.alert_templates = saved.alert_messages || {};
    state.overview.status_templates = saved.status_messages || {};
  }
  toast("Universal message templates saved!");
}

// ---- QUICK SHEET PROMPTS LIBRARY MODAL ----

async function openPromptsModal() {
  if (!state.auth.unlocked) {
    requireProtectedAuth(() => openPromptsModal(), PROTECTED_LABELS.prompts);
    return;
  }
  if (!state.templatesCache) {
    try {
      const data = await api("/api/templates");
      state.templatesCache = data.templates || {};
    } catch {}
  }
  const activeAlert = !($("panel-tinder")?.classList.contains("hidden")) ? getFilteredAlerts()[state.deckIndex] : null;
  const defaultVeh = activeAlert?.vehicle_number || state.overview?.live_status?.vehicles?.[0]?.plate_number || "";
  if ($("prompts-vehicle") && !$("prompts-vehicle").value.trim() && defaultVeh) {
    $("prompts-vehicle").value = defaultVeh;
  }
  if ($("prompts-mention")) {
    $("prompts-mention").value = ensureBoldTeamMention(state.overview?.mapping?.mention || state.templatesCache?.default_mention || "*@Team*");
  }
  renderPromptsLibrary();
  $("modal-prompts").classList.remove("hidden");
  $("modal-prompts").querySelector("[data-close]").focus();
}

function renderPromptsLibrary() {
  const list = $("prompts-library-list");
  if (!list) return;
  const cat = state.promptsModalCat || "all";
  const q = (state.promptsModalQuery || "").trim().toLowerCase();
  const rawVeh = ($("prompts-vehicle")?.value || "").trim();
  const mention = ensureBoldTeamMention(($("prompts-mention")?.value || "").trim() || "*@Team*");
  const activeAlert = !($("panel-tinder")?.classList.contains("hidden")) ? getFilteredAlerts()[state.deckIndex] : null;

  const items = PROMPT_CATALOG.filter((p) => {
    if (cat !== "all" && p.pcat !== cat) return false;
    if (!q) return true;
    const rawPreview = renderTemplateEntry(p.cat, p.key, {
      mention,
      vehicle: rawVeh || "[Vehicle no.]",
      speed: activeAlert?.speed || "__ km/h",
      location: activeAlert?.location || "location",
    });
    return `${p.label} ${p.key} ${p.pcat} ${rawPreview}`.toLowerCase().includes(q);
  });

  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = `<div class="muted text-sm" style="grid-column:1/-1;padding:18px;text-align:center;">No matching prompts found.</div>`;
    return;
  }

  const canSendWa = Boolean(state.activeClient && state.overview && !state.overview.needs_mapping);

  items.forEach((p) => {
    const rendered = renderTemplateEntry(p.cat, p.key, {
      mention,
      vehicle: rawVeh || "[Vehicle no.]",
      speed: activeAlert?.speed || "__ km/h",
      location: activeAlert?.location || "highway",
      time: activeAlert?.incident_time || nowClockTime(),
    });
    const badgeCls = p.pcat === "blocked" ? "tag-amber" : p.pcat === "blurred" ? "tag-green" : p.pcat === "misaligned" ? "tag-amber" : "tag-muted";
    const card = document.createElement("div");
    card.className = "prompt-item-card";
    card.innerHTML = `
      <div>
        <div class="prompt-item-top" style="margin-bottom:6px;">
          <strong class="text-sm">${escapeHtml(p.label)}</strong>
          <span class="tag ${badgeCls}">${escapeHtml(p.pcat.toUpperCase())}</span>
        </div>
        <div class="prompt-item-preview">${escapeHtml(rendered)}</div>
      </div>
      <div class="prompt-item-actions">
        <button type="button" class="btn btn-ghost btn-sm btn-prompt-copy">Copy</button>
        <button type="button" class="btn btn-primary btn-sm btn-prompt-send" ${canSendWa ? "" : "disabled title='Select a mapped client first'"}>🚀 ${state.settings.whatsapp_mode === "manual" ? "Copy" : state.settings.post_mode === "queue" ? "Queue WA" : "Stage / Send WA"}</button>
      </div>
    `;
    card.querySelector(".btn-prompt-copy").onclick = () => copyToClipboard(rendered);
    const btnPromptSend = card.querySelector(".btn-prompt-send");
    btnPromptSend.onclick = async () => {
      if (!canSendWa || state.inFlightActions.has("prompt_send")) return;
      state.inFlightActions.add("prompt_send");
      btnPromptSend.disabled = true;
      try {
        const flagIfMisalign = () => {
          if (isMisalignTemplateKey(p.key) && rawVeh) {
            state.misalignedVehicles.add(rawVeh);
            state.misalignDetails.set(rawVeh, misalignMetaFromKey(p.key));
          }
        };
        const postKind = p.misType === "blurred" ? "camera_blurred" : p.misType === "blocked" ? "camera_blocked" : isMisalignTemplateKey(p.key) ? "camera_misalignment" : "whatsapp_alert";
        if (state.settings.post_mode === "queue" && state.settings.whatsapp_mode !== "manual") {
          const qItem = {
            id: `q_pr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            client: state.activeClient,
            vehicle_number: rawVeh || state.activeClient,
            alert_label: p.label,
            is_fatigue: p.group === "fatigue",
            message: rendered,
            images: [],
            kind: postKind,
          };
          if (wasRecentlySentDuplicate(qItem) || isQueuedDuplicate(qItem)) {
            toast(`Guardrail: identical prompt was already sent/queued for ${state.activeClient}.`, "warn");
            return;
          }
          flagIfMisalign();
          state.queue.push(waGuard.prepare(qItem));
          updateDonePill();
          toast(`Queued prompt for ${state.activeClient}`);
          return;
        }
        try {
          $("modal-prompts").classList.add("hidden");
          await executeWithConfirmFlow(
            { client: state.activeClient, message: rendered, images: [], kind: postKind },
            async (res) => {
              flagIfMisalign();
              state.postedCount++;
              toast(res.dry_run ? `[DRY RUN] Logged prompt to ${state.activeClient}` : `Submitted prompt to ${state.activeClient}`);
              await refreshOutboxCount();
              updateDonePill();
            },
          );
        } catch (err) {
          toast(err.message, "err");
        }
      } finally {
        btnPromptSend.disabled = !canSendWa;
        state.inFlightActions.delete("prompt_send");
      }
    };
    list.appendChild(card);
  });
}

async function refreshOutboxCount() {
  try {
    const data = await api("/api/outbox");
    const items = data.items || [];
    $("outbox-badge").textContent = items.length;
    waGuard.hydrate(items);
  } catch {}
}

async function loadOutboxTab() {
  if (!state.auth.unlocked) {
    requireProtectedAuth(() => activateTab("outbox"), PROTECTED_LABELS.outbox);
    return;
  }
  const data = await api("/api/outbox");
  const items = data.items || [];
  $("outbox-badge").textContent = items.length;
  const list = $("outbox-list");
  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = `<div class="card panel muted">Outbox log is empty. Test a swipe or CRM review in Dry-Run mode to inspect generated payloads here.</div>`;
    return;
  }
  items.forEach((it) => {
    const div = document.createElement("div");
    div.className = "outbox-item";
    div.innerHTML = `
      <div class="outbox-top">
        <div>
          <span class="tag ${it.dry_run ? "tag-amber" : "tag-green"}">${it.dry_run ? "DRY RUN" : "LIVE"}</span>
          <span class="tag">${escapeHtml(it.kind)}</span>
          <strong>${escapeHtml(it.target || it.client || "")}</strong>
        </div>
        <span class="muted text-xs">${escapeHtml(it.timestamp)} · ${escapeHtml(it.result || "")}</span>
      </div>
      <pre class="outbox-pre">${escapeHtml(it.message ? it.message : JSON.stringify(it.payload, null, 2))}</pre>
    `;
    list.appendChild(div);
  });
}

// ---- BINDINGS ----

function bindWorkspaceMenu() {
  const menu = $("workspace-menu");
  const trigger = $("island-toggle");
  const sheet = $("tool-sheet");
  const hover = matchMedia("(any-hover: hover) and (any-pointer: fine)");
  let timer;
  function expand(open) {
    clearTimeout(timer);
    if (open === !sheet.inert) return;
    trigger.setAttribute("aria-expanded", String(open));
    sheet.inert = !open;
    if (open) sheet.querySelector(".island-items").scrollTop = 0;
  }

  // A brief dwell avoids opening when passing over the corner of the toolbar.
  menu.addEventListener("pointerenter", event => {
    clearTimeout(timer);
    if (event.pointerType === "mouse" && hover.matches && sheet.inert) {
      timer = setTimeout(() => expand(true), 110);
    }
  });
  menu.addEventListener("pointerleave", event => {
    clearTimeout(timer);
    if (event.pointerType !== "mouse") return;
    timer = setTimeout(() => {
      if (!sheet.contains(document.activeElement) && !trigger.matches(":focus-visible")) expand(false);
    }, 190);
  });
  trigger.addEventListener("click", () => expand(sheet.inert));
  document.addEventListener("pointerdown", event => {
    if (!menu.contains(event.target)) expand(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !sheet.inert) {
      event.preventDefault();
      const restore = menu.contains(document.activeElement);
      expand(false);
      if (restore) trigger.focus();
    }
  });
  menu.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (sheet.inert) expand(true);
    const items = [...sheet.querySelectorAll("button:not(.hidden):enabled")];
    const index = items.indexOf(document.activeElement);
    const inGrid = document.activeElement.closest(".island-pages");
    const step = inGrid && ["ArrowUp", "ArrowDown"].includes(event.key) ? 3 : 1;
    const back = ["ArrowUp", "ArrowLeft"].includes(event.key);
    let next = index + (back ? -step : step);
    if (event.key === "Home" || (index < 0 && !back)) next = 0;
    if (event.key === "End" || next < 0) next = items.length - 1;
    items[next % items.length]?.focus();
  });
  document.addEventListener("focusin", event => {
    if (!menu.contains(event.target)) expand(false);
  });
  window.addEventListener("blur", () => expand(false));
  // Restore focus before the selected tool opens a dialog.
  sheet.addEventListener("click", event => {
    if (event.target.closest("button")) {
      expand(false);
      trigger.focus({ preventScroll:true });
    }
  }, true);
  const filters = $("alert-types");
  filters.addEventListener("keydown", event => {
    if (event.key === "Escape" && filters.open) {
      filters.open = false;
      filters.querySelector("summary").focus();
    }
    event.stopPropagation();
  });
}

function bindUI() {
  bindWorkspaceMenu();
  bindHourPicker();
  // Nav Tabs
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.onclick = () => activateTab(btn.dataset.tab);
  });

  // Authenticator unlock / setup / lock handlers
  $("btn-auth-unlock")?.addEventListener("click", () => openAuthModal());
  $("btn-auth-lock")?.addEventListener("click", () => lockProtectedViews(true));
  $("btn-auth-reset")?.addEventListener("click", () => openAuthModal({ mode: "reset_verify" }));
  $("btn-auth-switch-reset")?.addEventListener("click", () => {
    state.auth.resetActive = true;
    applyAuthModalView("reset_verify", state.auth.pendingLabel);
    $("auth-code-input")?.focus();
  });
  $("btn-auth-copy-key")?.addEventListener("click", () => {
    const k = ($("auth-setup-key")?.textContent || "").replace(/\s+/g, "");
    if (k) copyToClipboard(k);
  });
  $("btn-auth-regen-key")?.addEventListener("click", async () => {
    if (state.auth.inFlight) return;
    state.auth.inFlight = true;
    setAuthError("");
    try {
      const setupData = await authFetch("setup_start", { regenerate: true });
      renderAuthSetupKey(setupData);
      toast("Generated new authenticator setup key");
    } catch (err) {
      setAuthError(err.message || "Could not regenerate key.");
    } finally {
      state.auth.inFlight = false;
    }
  });
  $("auth-code-input")?.addEventListener("input", (e) => {
    const digits = String(e.target.value || "").replace(/\D/g, "").slice(0, 6);
    if (e.target.value !== digits) e.target.value = digits;
    setAuthError("");
    if (digits.length === 6 && state.auth.mode === "unlock" && !state.auth.inFlight) {
      $("auth-form")?.requestSubmit();
    }
  });
  $("auth-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.auth.inFlight) return;
    const code = String($("auth-code-input")?.value || "").replace(/\D/g, "");
    if (code.length !== 6) {
      setAuthError("Enter all 6 digits from your authenticator app.");
      $("auth-code-input")?.focus();
      return;
    }
    const submitBtn = $("btn-auth-submit");
    const prevText = submitBtn.textContent;
    state.auth.inFlight = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "Verifying…";
    setAuthError("");
    try {
      if (state.auth.mode === "reset_verify") {
        const res = await authFetch("reset_start", { code });
        state.auth.resetActive = true;
        applyAuthModalView("setup", state.auth.pendingLabel);
        renderAuthSetupKey(res);
        $("auth-code-input")?.focus();
      } else {
        const action = state.auth.mode === "setup" ? "setup_verify" : "verify";
        const res = await authFetch(action, { code });
        state.auth.configured = true;
        state.auth.unlocked = true;
        state.auth.token = res.token || "";
        const wasReset = Boolean(state.auth.resetActive);
        state.auth.resetActive = false;
        saveStoredAuthToken(state.auth.token);
        const nextAction = state.auth.pendingAction;
        state.auth.pendingAction = null;
        state.auth.pendingLabel = "";
        $("modal-auth").classList.add("hidden");
        document.body.classList.remove("site-locked");
        syncAuthUI();
        toast(action === "setup_verify" ? (wasReset ? "Authenticator re-paired & unlocked" : "Authenticator paired & signed in") : "Signed in");
        if (typeof nextAction === "function") {
          nextAction();
        } else if (!wasReset) {
          onSiteAuthenticated({ autoLogin: true }).catch(() => {});
        }
      }
    } catch (err) {
      setAuthError(err.message || "Verification failed.");
      $("auth-code-input")?.focus();
      $("auth-code-input")?.select();
    } finally {
      state.auth.inFlight = false;
      submitBtn.disabled = false;
      if (!$("modal-auth").classList.contains("hidden")) {
        if (state.auth.mode === "reset_verify") submitBtn.textContent = "Continue";
        else if (state.auth.mode === "setup") submitBtn.textContent = state.auth.resetActive ? "Save & Unlock" : "Activate & Unlock";
        else submitBtn.textContent = prevText === "Verifying…" ? "Unlock" : prevText;
      }
    }
  });

  // Top toggles
  $("btn-source-toggle").onclick = async () => {
    if (hourChangeBlocked()) {
      toast("Finish this action and clear your queue before changing data sources.", "warn");
      return;
    }
    try {
      const next = state.settings.data_source === "demo" ? "live" : "demo";
      const data = await api("/api/settings", { method: "POST", body: JSON.stringify({ data_source: next }) });
      state.settings = data.settings;
      renderTopControls();
      toast(`Switched to ${next.toUpperCase()} data`);
      resetHourView();
      state.earlierHour = false;
      state.slot = state.shiftDate = null;
      state.clients = [];
      state.crmSavePermits = {};
      state.optimisticSavedClients.clear();
      renderClientList();
      await refreshClients();
    } catch (e) { toast(e.message, "err"); }
  };

  $("btn-dryrun-toggle").onclick = async () => {
    if (hourChangeBlocked()) return toast("Finish pending posts before switching dry run.","warn");
    try {
      const next = !state.settings.dry_run;
      if (!next && !confirm("Disable DRY RUN and enable LIVE WRITES? Real WhatsApp messages & CRM saves will execute!")) {
        return;
      }
      const data = await api("/api/settings", { method: "POST", body: JSON.stringify({ dry_run: next }) });
      state.settings = data.settings;
      renderTopControls();
      if (state.activeClient) await selectClient(state.activeClient);
      toast(next ? "Dry-Run SAFE MODE enabled" : "LIVE WRITES enabled!", next ? "ok" : "warn");
    } catch (e) { toast(e.message, "err"); }
  };

  // Post mode & WA mode
  document.querySelectorAll("[data-postmode]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        const data = await api("/api/settings", { method: "POST", body: JSON.stringify({ post_mode: btn.dataset.postmode }) });
        state.settings = data.settings;
        renderTopControls();
      } catch (e) { toast(e.message, "err"); }
    };
  });

  document.querySelectorAll("[data-wamode]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        const data = await api("/api/settings", { method: "POST", body: JSON.stringify({ whatsapp_mode: btn.dataset.wamode }) });
        state.settings = data.settings;
        renderTopControls();
      } catch (e) { toast(e.message, "err"); }
    };
  });

  document.querySelectorAll("[data-waconfirm]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        const next = btn.dataset.waconfirm === "true";
        const data = await api("/api/settings", { method: "POST", body: JSON.stringify({ wa_confirm_mode: next }) });
        state.settings = data.settings;
        renderTopControls();
        toast(next ? "Confirm First ON — stages in WhatsApp before sending" : "Auto Send ON — clicks Send automatically");
      } catch (e) { toast(e.message, "err"); }
    };
  });

  $("delivery-toggle").onclick = (event) => {
    const toggle = event.currentTarget;
    toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
  };
  const queueButton = $("queue-toggle");
  const sidebarButton = $("sidebar-toggle");
  const sidebar = $("clients");
  sidebarButton.onclick = () => setQueueOpen(sidebar.inert);
  // Treat the floating handle and the panel as a single hover area.
  for (const area of [sidebarButton, sidebar]) {
    area.addEventListener("pointerenter", event => {
      clearTimeout(queueTimer);
      if (!mobileQueue.matches && hoverQueue.matches && event.pointerType === "mouse" && sidebar.inert) {
        queueTimer = setTimeout(() => setQueueOpen(true), 110);
      }
    });
    area.addEventListener("pointerleave", event => {
      clearTimeout(queueTimer);
      if (mobileQueue.matches || event.pointerType !== "mouse") return;
      queueTimer = setTimeout(() => {
        if (!sidebar.querySelector(":focus-visible") && !sidebarButton.matches(":focus-visible")) setQueueOpen(false);
      }, 190);
    });
  }
  function dismissQueue(event) {
    if (mobileQueue.matches || sidebar.contains(event.target) || sidebarButton.contains(event.target)) return;
    if (!sidebar.inert || queueTimer) setQueueOpen(false);
  }
  document.addEventListener("pointerdown", dismissQueue);
  document.addEventListener("focusin", dismissQueue);
  window.addEventListener("blur", () => { if (!mobileQueue.matches) setQueueOpen(false); });
  mobileQueue.addEventListener("change", () => setQueueOpen(false));
  setQueueOpen(false);
  queueButton.onclick = () => setQueueOpen(queueButton.getAttribute("aria-expanded") !== "true");
  function focusClientSearch() {
    setQueueOpen(true);
    $("client-search").focus();
    $("client-search").select();
  }
  $("find-client").onclick = focusClientSearch;
  $("home-composer").onclick = () => messageComposer?.open();
  $("home-prompts").onclick = () => $("btn-quick-prompts").click();
  $("home-shortcuts").onclick = () => $("show-keys").click();
  $("open-first").onclick = () => $("client-list").querySelector(".client-item")?.click();
  const types = $("alert-types");
  function updateTypeSummary() {
    const active = [...types.querySelectorAll("[data-atype].active")];
    $("type-summary").textContent = active.some(el => el.dataset.atype === "all")
      ? "All types" : active.map(el => el.textContent.replace(/ *\(\d+\)$/, "")).join(" · ") || "None selected";
  }
  new MutationObserver(updateTypeSummary).observe(types, { subtree: true, attributes: true, attributeFilter: ["class"] });
  updateTypeSummary();

  // Sidebar search & filters
  $("client-search").oninput = (e) => { state.clientSearch = e.target.value; renderClientList(); };
  document.querySelectorAll(".filter-pill").forEach((p) => {
    p.onclick = () => {
      document.querySelectorAll(".filter-pill").forEach((x) => x.classList.remove("active"));
      p.classList.add("active");
      state.clientFilter = p.dataset.filter;
      renderClientList();
    };
  });
  $("btn-refresh-clients").onclick = refreshClients;

  // Inline unmapped save
  $("btn-save-inline-mapping").onclick = async () => {
    try {
      const sel = $("map-org-select");
      const opt = sel.options[sel.selectedIndex];
      if (!sel.value) {
        toast("Select a Monitoring Org first!", "err");
        return;
      }
      await api("/api/mappings", {
        method: "POST",
        body: JSON.stringify({
          crm_name: $("map-crm-name").value,
          org_id: sel.value,
          monitoring_org_name: opt?.dataset?.name || $("map-crm-name").value,
          whatsapp_group: $("map-wa-group").value,
          whatsapp_link: $("map-wa-link")?.value || "",
          mention: $("map-mention").value,
        }),
      });
      toast("Mapping saved! Loading client...");
      await refreshClients();
      selectClient(state.activeClient);
    } catch (e) {
      toast(e.message, "err");
    }
  };

  // Refresh active client live counts & alerts
  if ($("btn-refresh-client")) {
    $("btn-refresh-client").onclick = async () => {
      if (!state.activeClient) return;
      await selectClient(state.activeClient, { preserveDeckView: false });
      toast("Live vehicle counts & alerts refreshed");
    };
  }

  // Offline panel buttons & preset switcher
  document.querySelectorAll("#offline-prompt-pills .tmpl-chip").forEach((btn) => {
    btn.onclick = () => updateOfflineMessagePreset(btn.dataset.offkey);
  });
  if ($("offline-veh-input")) {
    $("offline-veh-input").oninput = () => {
      const activeOff = document.querySelector("#offline-prompt-pills .tmpl-chip.active")?.dataset?.offkey;
      if (activeOff === "offline_call_not_responding") updateOfflineMessagePreset(activeOff);
    };
  }
  $("btn-offline-copy").onclick = () => copyToClipboard($("offline-message-input").value);
  if ($("btn-capture-offline-snap")) {
    $("btn-capture-offline-snap").onclick = captureOfflineStatusScreenshot;
  }
  $("btn-offline-send").onclick = async () => {
    const btn = $("btn-offline-send");
    if (state.inFlightActions.has("offline_send")) return;
    const attachChecked = $("chk-offline-attach-img") ? $("chk-offline-attach-img").checked : false;
    if (attachChecked && state.offlineSnapshotLoading) {
      toast("Capturing Vehicle Status screenshot — please wait a second...", "warn");
      return;
    }
    if (attachChecked && !state.offlineSnapshot?.image_url) {
      toast("Retry the Vehicle Status capture or uncheck the attachment to send text only.", "warn");
      return;
    }
    state.inFlightActions.add("offline_send");
    if (btn) btn.disabled = true;
    try {
      const imgs = attachChecked && state.offlineSnapshot?.image_url ? [state.offlineSnapshot.image_url] : [];
      await executeWithConfirmFlow(
        {
          client: state.activeClient,
          message: $("offline-message-input").value,
          images: imgs,
          kind: "all_offline",
        },
        async (res) => {
          toast(res.dry_run ? "[DRY RUN] Logged offline WA message" : "Offline message submitted to WhatsApp");
          if (!res.outboxQueued) refreshOutboxCount().catch(() => {});
          openCrmReviewModal();
        },
      );
    } catch (e) {
      toast(e.message, "err");
    } finally {
      if (btn) btn.disabled = false;
      state.inFlightActions.delete("offline_send");
    }
  };
  $("btn-offline-skip").onclick = openCrmReviewModal;

  // Snapshots panel buttons & Alert Deck / Snapshot View switcher
  $("btn-toggle-snapshot-view").onclick = () => {
    if (!state.overview || state.overview.needs_mapping || state.overview.live_status?.all_offline) return;
    const snapVisible = !$("panel-snapshots").classList.contains("hidden");
    if (snapVisible && (state.overview.alerts || []).length > 0) {
      $("panel-snapshots").classList.add("hidden");
      $("btn-toggle-snapshot-view").textContent = "Snapshots";
      renderTinderDeck();
    } else {
      $("panel-tinder").classList.add("hidden");
      renderSnapshotPanel(state.overview, { autoCapture: true });
    }
  };
  $("btn-back-to-deck").onclick = () => {
    $("panel-snapshots").classList.add("hidden");
    if ($("btn-toggle-snapshot-view")) $("btn-toggle-snapshot-view").textContent = "Snapshots";
    renderTinderDeck();
  };
  if ($("btn-show-alerts-filters")) {
    $("btn-show-alerts-filters").onclick = () => {
      $("alert-types").open = true;
      $("panel-snapshots").classList.add("hidden");
      renderTinderDeck();
    };
  }
  document.querySelectorAll("[data-snapch]").forEach((btn) => {
    btn.onclick = () => {
      state.snapshotChannel = btn.dataset.snapch || "ADAS";
      document.querySelectorAll("[data-snapch]").forEach((b) => b.classList.toggle("active", b === btn));
      state.snapshotComposite = null;
      captureLiveSnapshotView();
    };
  });
  if ($("snap-max-vehicles")) {
    $("snap-max-vehicles").onchange = (e) => {
      const val = e.target.value;
      state.snapshotMaxVehicles = val === "all" ? "all" : (parseInt(val, 10) || "all");
      state.snapshotComposite = null;
      captureLiveSnapshotView();
    };
  }
  if ($("btn-trim-1perveh")) $("btn-trim-1perveh").onclick = () => applySnapshotTrimFilter("1perveh");
  if ($("btn-trim-adas")) $("btn-trim-adas").onclick = () => applySnapshotTrimFilter("adas");
  if ($("btn-trim-dms")) $("btn-trim-dms").onclick = () => applySnapshotTrimFilter("dms");
  if ($("btn-trim-restore")) $("btn-trim-restore").onclick = () => applySnapshotTrimFilter("restore");
  $("btn-capture-snapshots").onclick = () => captureLiveSnapshotView("live");
  if ($("btn-capture-offline-list")) {
    $("btn-capture-offline-list").onclick = () => captureLiveSnapshotView("offline_list");
  }
  $("btn-allclear-copy").onclick = () => copyToClipboard(ensureBoldTeamMention($("allclear-message-input").value));
  document.querySelectorAll("#snap-prompt-pills .tmpl-chip").forEach((btn) => {
    btn.onclick = () => {
      const skey = btn.dataset.snapkey;
      document.querySelectorAll("#snap-prompt-pills .tmpl-chip").forEach((b) => b.classList.toggle("active", b === btn));
      if (skey === "auto") {
        const alertCount = (state.overview?.alerts || []).length;
        const key = alertCount > 0 ? "alerts_summary" : "all_clear";
        $("allclear-message-input").value = renderStatusTemplateText(key, state.overview?.live_status);
      } else {
        const firstVeh = state.snapshots?.[0]?.vehicle_number || state.overview?.live_status?.vehicles?.[0]?.plate_number || "[Vehicle no.]";
        $("allclear-message-input").value = renderTemplateEntry("status_messages", skey, { vehicle: firstVeh });
      }
    };
  });
  $("btn-allclear-send").onclick = async () => {
    const btn = $("btn-allclear-send");
    if (state.inFlightActions.has("allclear_send")) return;
    if (!canPostSnapshotView()) {
      toast("Cannot post while cameras are Connecting or unloaded — wait for Snapshot View to complete!", "err");
      return;
    }
    state.inFlightActions.add("allclear_send");
    if (btn) btn.disabled = true;
    try {
      const imgs = state.snapshotComposite?.image_url
        ? [state.snapshotComposite.image_url]
        : state.snapshots.map((s) => s.image_url).filter(Boolean);
      const hasAlerts = (state.overview?.alerts || []).length > 0;
      await executeWithConfirmFlow(
        {
          client: state.activeClient,
          message: $("allclear-message-input").value,
          images: imgs,
          kind: hasAlerts ? "fleet_snapshot_summary" : "all_clear_snapshot",
        },
        async (res) => {
          toast(res.dry_run ? "[DRY RUN] Logged Snapshot View post" : "Snapshot submitted to WhatsApp");
          if (!res.outboxQueued) refreshOutboxCount().catch(() => {});
          if (!hasAlerts) {
            openCrmReviewModal();
          }
        },
      );
    } catch (e) {
      toast(e.message, "err");
    } finally {
      if (btn) btn.disabled = false;
      state.inFlightActions.delete("allclear_send");
    }
  };

  // Alert type filter chips + Cautio.ai time/attachments/ack/vehicle/dedupe controls
  document.querySelectorAll(".chip[data-atype]").forEach((chip) => {
    chip.onclick = () => {
      const t = chip.dataset.atype;
      if (t === "all") {
        state.activeAlertTypes = new Set(["all"]);
      } else {
        state.activeAlertTypes.delete("all");
        const num = Number(t);
        if (state.activeAlertTypes.has(num)) state.activeAlertTypes.delete(num);
        else state.activeAlertTypes.add(num);
        if (state.activeAlertTypes.size === 0) state.activeAlertTypes.add("all");
      }
      syncAlertFilterControls();
      const nextTypes = state.activeAlertTypes.has("all") ? [] : Array.from(state.activeAlertTypes);
      api("/api/settings", { method: "POST", body: JSON.stringify({ default_alert_types: nextTypes }) }).catch(() => {});
      if (state.activeClient) selectClient(state.activeClient, { preserveDeckView: true });
    };
  });

  if ($("filter-past-hours")) {
    $("filter-past-hours").onchange = (e) => {
      const parsed = Number(e.target.value);
      state.filterPastHours = Number.isFinite(parsed) && parsed >= 0 ? parsed : 2;
      api("/api/settings", { method: "POST", body: JSON.stringify({ past_hours: state.filterPastHours }) }).catch(() => {});
      if (state.activeClient) selectClient(state.activeClient, { preserveDeckView: true });
    };
  }
  if ($("filter-has-media")) {
    $("filter-has-media").onclick = () => {
      state.filterHasMedia = !state.filterHasMedia;
      syncAlertFilterControls();
      api("/api/settings", { method: "POST", body: JSON.stringify({ has_attachments: state.filterHasMedia }) }).catch(() => {});
      if (state.activeClient) selectClient(state.activeClient, { preserveDeckView: true });
    };
  }
  if ($("filter-unack")) {
    $("filter-unack").onclick = () => {
      state.filterUnack = !state.filterUnack;
      syncAlertFilterControls();
      api("/api/settings", { method: "POST", body: JSON.stringify({ unacknowledged_only: state.filterUnack }) }).catch(() => {});
      if (state.activeClient) selectClient(state.activeClient, { preserveDeckView: true });
    };
  }
  if ($("filter-vehicle")) {
    $("filter-vehicle").onchange = (e) => {
      state.filterVehicle = e.target.value;
      state.deckIndex = 0;
      renderTinderDeck();
    };
  }
  if ($("filter-dedupe")) {
    $("filter-dedupe").onclick = () => {
      state.filterDedupe = !state.filterDedupe;
      state.deckIndex = 0;
      syncAlertFilterControls();
      renderTinderDeck();
      toast(state.filterDedupe ? "Showing 1 alert per vehicle + alert type" : "Showing all alerts (including repeats)");
    };
  }

  // 1-click alert text template switcher on swipe card
  document.querySelectorAll("#card-template-pills .tmpl-chip").forEach((btn) => {
    btn.onclick = () => {
      const al = getFilteredAlerts()[state.deckIndex];
      if (!al) return;
      applyCardTemplateSelection(btn.dataset.tkey, al, btn.dataset.label);
      toast(`Switched caption to ${btn.dataset.label} template`);
    };
  });

  if ($("btn-skip-similar")) {
    $("btn-skip-similar").onclick = () => {
      const alerts = getFilteredAlerts();
      const cur = alerts[state.deckIndex];
      if (!cur) return;
      let removed = 0;
      for (let i = state.deckIndex + 1; i < alerts.length; i++) {
        const x = alerts[i];
        if (x.vehicle_number === cur.vehicle_number && x.alert_type === cur.alert_type) {
          state.skippedIds.add(x.id);
          state.skippedCount++;
          removed++;
        }
      }
      renderTinderDeck();
      if (removed > 0) toast(`Skipped ${removed} repeat ${cur.alert_label} alert(s) for ${cur.vehicle_number}`);
    };
  }

  // Tinder buttons
  $("btn-swipe-left").onclick = handleSkip;
  $("btn-swipe-right").onclick = handlePost;
  $("btn-copy-alert").onclick = () => copyToClipboard(ensureBoldTeamMention($("card-caption").value));
  $("btn-reset-caption").onclick = () => {
    const al = getFilteredAlerts()[state.deckIndex];
    if (al) {
      applyCardTemplateSelection(al.template_key || "generic", al, al.alert_label);
      state.currentIsFatigue = !!al.is_fatigue;
      $("card-caption").value = ensureBoldTeamMention(al.default_caption || "");
    }
  };
  $("btn-flag-misaligned").onclick = () => {
    const al = getFilteredAlerts()[state.deckIndex];
    if (!al) return;
    const selMedia = getSelectedCardMedia(al);
    const isCurMis = isMisalignTemplateKey(state.currentTemplateKey);
    const curMeta = isCurMis ? misalignMetaFromKey(state.currentTemplateKey) : null;
    openMisalignModal(al.vehicle_number, {
      caption: al.misalign_caption,
      alertType: al.alert_type,
      type: curMeta?.type || "misaligned",
      camera: curMeta?.camera || inferMisalignCameraFromAlert(al.alert_type),
      templateKey: isCurMis ? state.currentTemplateKey : null,
    }, selMedia.url ? [selMedia.url] : []);
  };
  $("btn-reopen-deck").onclick = () => { state.deckIndex = 0; renderTinderDeck(); };
  if ($("btn-reset-filters-inline")) {
    $("btn-reset-filters-inline").onclick = async () => {
      state.activeAlertTypes = new Set(["all"]);
      state.filterPastHours = 24;
      state.filterHasMedia = true;
      state.filterUnack = false;
      state.filterVehicle = "";
      syncAlertFilterControls();
      await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ default_alert_types: [], past_hours: 24, has_attachments: true, unacknowledged_only: false }),
      }).catch(() => {});
      if (state.activeClient) selectClient(state.activeClient, { preserveDeckView: true });
    };
  }
  if ($("btn-open-snap-empty")) {
    $("btn-open-snap-empty").onclick = () => {
      $("panel-tinder").classList.add("hidden");
      if (state.overview) renderSnapshotPanel(state.overview, { autoCapture: true });
    };
  }
  $("btn-done-client").onclick = openCrmReviewModal;
  $("btn-finish-to-crm").onclick = openCrmReviewModal;

  $("btn-flush-queue").onclick = async () => {
    if (!state.queue.length || state.crmSaving || waBusy()) return;
    const btn = $("btn-flush-queue");
    const prevText = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Sending Queue...";
    }
    try {
      const res = await flushWhatsAppQueue(state.queue);
      updateDonePill();
      renderTinderDeck();
      await refreshOutboxCount();
      toast(res.dry_run ? `[DRY RUN] Flushed ${res.sent} queued posts` : `Submitted ${res.sent} queued posts to WhatsApp`);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText || "🚀 Flush Queue";
      }
    }
  };

  // Misalignment modal (3-type selector + camera + variants)
  document.querySelectorAll("#misalign-type-pills .issue-type-btn").forEach((btn) => {
    btn.onclick = () => {
      if (!state.misalignPendingItem) return;
      state.misalignPendingItem.type = btn.dataset.mtype;
      state.misalignPendingItem.templateKey = null;
      renderMisalignModalControls({ resetMessage: true });
    };
  });
  document.querySelectorAll("#misalign-cam-pills .chip").forEach((btn) => {
    btn.onclick = () => {
      if (!state.misalignPendingItem) return;
      state.misalignPendingItem.camera = btn.dataset.mcam;
      state.misalignPendingItem.templateKey = null;
      renderMisalignModalControls({ resetMessage: true });
    };
  });
  if ($("btn-misalign-copy")) {
    $("btn-misalign-copy").onclick = () => copyToClipboard($("misalign-msg-input").value);
  }
  $("btn-misalign-flag-only").onclick = () => confirmMisalign(false);
  $("btn-misalign-post").onclick = () => confirmMisalign(true);

  // Quick Sheet Prompts Library modal & Templates search/filter
  if ($("btn-quick-prompts")) {
    $("btn-quick-prompts").onclick = () => openPromptsModal();
  }
  messageComposer?.bind();
  $("modal-composer")?.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => $("modal-composer")?.classList.add("hidden"));
  });
  if ($("btn-msg-composer")) {
    $("btn-msg-composer").onclick = () => messageComposer?.open();
  }
  if ($("open-msg-composer")) {
    $("open-msg-composer").onclick = () => {
      $("break-panel")?.close();
      messageComposer?.open("logout");
    };
  }
  if ($("prompts-search")) {
    $("prompts-search").oninput = (e) => {
      state.promptsModalQuery = e.target.value;
      renderPromptsLibrary();
    };
  }
  if ($("prompts-vehicle")) $("prompts-vehicle").oninput = renderPromptsLibrary;
  if ($("prompts-mention")) $("prompts-mention").oninput = renderPromptsLibrary;
  document.querySelectorAll("#prompts-cat-pills .chip").forEach((btn) => {
    btn.onclick = () => {
      state.promptsModalCat = btn.dataset.pcat || "all";
      document.querySelectorAll("#prompts-cat-pills .chip").forEach((b) => b.classList.toggle("active", b === btn));
      renderPromptsLibrary();
    };
  });
  if ($("mappings-search")) {
    $("mappings-search").oninput = (e) => {
      state.mappingsFilterQuery = e.target.value;
      applyMappingsFilter({ scrollTop: true });
    };
  }
  if ($("mappings-search-form")) {
    $("mappings-search-form").onsubmit = (e) => {
      e.preventDefault();
      const input = $("mappings-search");
      state.mappingsFilterQuery = input?.value || "";
      applyMappingsFilter({ scrollTop: true });
      if (!state.mappingsFilterQuery.trim()) {
        input?.focus();
      }
    };
  }
  if ($("btn-mappings-clear")) {
    $("btn-mappings-clear").onclick = () => {
      state.mappingsFilterQuery = "";
      const input = $("mappings-search");
      if (input) {
        input.value = "";
        input.focus();
      }
      applyMappingsFilter({ scrollTop: true });
    };
  }
  if ($("templates-search")) {
    $("templates-search").oninput = (e) => {
      state.templatesFilterQuery = e.target.value;
      applyTemplatesTabFilter();
    };
  }
  document.querySelectorAll("#templates-cat-pills .chip").forEach((btn) => {
    btn.onclick = () => {
      state.templatesFilterCat = btn.dataset.tcat || "all";
      document.querySelectorAll("#templates-cat-pills .chip").forEach((b) => b.classList.toggle("active", b === btn));
      applyTemplatesTabFilter();
    };
  });

  // CRM review modal
  $("crm-inp-fatigue").onchange = (e) => {
    const yes = e.target.value === "Yes";
    $("crm-inp-fatigue-count").disabled = !yes;
    if (!yes) $("crm-inp-fatigue-count").value = "";
  };
  $("btn-crm-confirm-save").onclick = submitCrmSave;

  // Modals close
  document.querySelectorAll(".close-modal").forEach((b) => {
    b.onclick = () => {
      const targetId = b.dataset.close;
      $(targetId).classList.add("hidden");
      if (targetId === "modal-auth") {
        state.auth.pendingAction = null;
        state.auth.pendingLabel = "";
        state.auth.resetActive = false;
        if ($("auth-code-input")) $("auth-code-input").value = "";
        setAuthError("");
      }
    };
  });
  $("btn-connections").onclick = () => {
    if ($("inp-backend-url")) $("inp-backend-url").value = getApiBase() || window.location.origin;
    refreshHealth();
    $("modal-connections").classList.remove("hidden");
    $("modal-connections").querySelector("[data-close]").focus();
  };
  if ($("btn-backend-save")) {
    $("btn-backend-save").onclick = async () => {
      const val = ($("inp-backend-url")?.value || "").trim().replace(/\/+$/, "");
      if (val && val !== window.location.origin) localStorage.setItem("cautio_api_base", val);
      else localStorage.removeItem("cautio_api_base");
      toast(`Backend set to ${getApiBase() || window.location.origin}`);
      await refreshHealth();
      await refreshClients();
    };
  }
  if ($("btn-backend-local")) {
    $("btn-backend-local").onclick = async () => {
      localStorage.setItem("cautio_api_base", "http://127.0.0.1:8765");
      if ($("inp-backend-url")) $("inp-backend-url").value = "http://127.0.0.1:8765";
      toast("Backend reset to http://127.0.0.1:8765");
      await refreshHealth();
      await refreshClients();
    };
  }

  // Connections actions
  $("btn-auto-login-now")?.addEventListener("click", async () => {
    await autoLoginPlatforms({ manualTrigger: true });
    await refreshHealth();
    await refreshClients();
  });
  $("btn-crm-save-creds")?.addEventListener("click", async () => {
    const empId = ($("inp-crm-empid")?.value || "").trim();
    const password = $("inp-crm-pass")?.value || "";
    if (!empId) return toast("Enter CRM Employee ID first", "err");
    try {
      await saveAutoLoginCreds({ crm: { empId, password } });
      if ($("inp-crm-pass")) $("inp-crm-pass").value = "";
    } catch (e) { toast(e.message, "err"); }
  });
  $("btn-cautio-save-creds")?.addEventListener("click", async () => {
    const username = ($("inp-cautio-user")?.value || "").trim();
    const password = $("inp-cautio-pass")?.value || "";
    if (!username) return toast("Enter Cautio AI username/email first", "err");
    try {
      await saveAutoLoginCreds({ cautio: { username, password } });
      if ($("inp-cautio-pass")) $("inp-cautio-pass").value = "";
    } catch (e) { toast(e.message, "err"); }
  });
  $("btn-crm-token").onclick = async () => {
    try {
      await api("/api/connect/crm/token", {
        method: "POST",
        body: JSON.stringify({ token: $("inp-crm-token").value }),
      });
      $("inp-crm-token").value = "";
      toast("CRM session token attached (shared with Chrome)!");
      await refreshHealth();
      await refreshClients();
    } catch (e) { toast(e.message, "err"); }
  };
  $("btn-crm-login").onclick = async () => {
    let empId = ($("inp-crm-empid").value || "").trim();
    let password = $("inp-crm-pass").value || "";
    const typedPass = password;
    if (!empId || !password) {
      try {
        const resCreds = await authFetch("credentials_resolve");
        if (!empId) empId = resCreds?.crm?.empId || "";
        if (!password) password = resCreds?.crm?.password || "";
      } catch {}
    }
    try {
      await api("/api/connect/crm/login", {
        method: "POST",
        body: JSON.stringify({ empId, password }),
      });
      if ($("chk-save-crm-creds")?.checked && empId && typedPass) {
        await saveAutoLoginCreds({ crm: { empId, password: typedPass }, silent: true }).catch(() => {});
      }
      if ($("inp-crm-pass")) $("inp-crm-pass").value = "";
      toast("CRM connected!");
      await refreshHealth();
      await refreshClients();
    } catch (e) { toast(e.message, "err"); }
  };
  $("btn-crm-logout").onclick = async () => {
    try {
      await api("/api/connect/crm/logout", { method: "POST" });
      toast("CRM logged out");
      await refreshHealth();
    } catch (e) { toast(e.message, "err"); }
  };
  $("btn-cautio-login").onclick = async () => {
    let username = ($("inp-cautio-user").value || "").trim();
    let password = $("inp-cautio-pass").value || "";
    if (!username || !password) {
      try {
        const resCreds = await authFetch("credentials_resolve");
        if (!username) username = resCreds?.cautio?.username || "";
        if (!password) password = resCreds?.cautio?.password || "";
      } catch {}
    }
    try {
      const res = await api("/api/connect/cautio/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      if ($("chk-save-cautio-creds")?.checked && $("inp-cautio-user").value.trim() && $("inp-cautio-pass").value) {
        await saveAutoLoginCreds({
          cautio: { username: $("inp-cautio-user").value.trim(), password: $("inp-cautio-pass").value },
          silent: true,
        }).catch(() => {});
        $("inp-cautio-pass").value = "";
      }
      toast(res.connected ? "Cautio AI authenticated!" : "Opened Cautio AI browser window — finish login there, then click Check.");
      await refreshHealth();
    } catch (e) { toast(e.message, "err"); }
  };
  $("btn-cautio-check").onclick = refreshHealth;
  $("btn-wa-open").onclick = async () => {
    try {
      if (state.bridgeAvailable) {
        await bridgeCall("CAUTIO_BRIDGE_WA_OPEN");
        toast("Switched to Chrome WhatsApp Web tab — refresh it once if newly reloaded.");
        setTimeout(refreshHealth, 800);
        return;
      }
      const res = await api("/api/connect/whatsapp/open", { method: "POST" });
      toast(res.connected ? "WhatsApp Web connected!" : "Opened WhatsApp Web — scan QR in Chromium, then click Check Status.");
      await refreshHealth();
    } catch (e) { toast(e.message, "err"); }
  };
  $("btn-wa-check").onclick = refreshHealth;
  $("btn-wa-analyse").onclick = async () => {
    const out = $("wa-analyse-out");
    out.classList.remove("hidden");
    out.textContent = "Inspecting live WhatsApp Web tab UI...";
    try {
      let rep;
      if (state.bridgeAvailable && state.connections.whatsapp?.via === "chrome-bridge") {
        rep = await bridgeCall("CAUTIO_BRIDGE_WA_ANALYSE", {}, 10000);
        await reportWaTelemetry(rep);
      } else {
        rep = await api("/api/whatsapp/analyse");
      }
      out.textContent = JSON.stringify({
        activeChatTitle: rep.activeChatTitle,
        mediaPreviewOpen: rep.mediaPreviewOpen,
        footerButtons: rep.footerButtons,
        fileInputs: rep.fileInputs,
        sendCandidates: rep.sendCandidates,
      }, null, 2);
      toast("WhatsApp UI snapshot saved!");
    } catch (e) {
      out.textContent = `Analyse failed: ${e.message}`;
      toast(e.message, "err");
    }
  };

  // WhatsApp Staged Confirmation Modal
  const closeWaConfirm = (discardRemote = false) => {
    if (discardRemote && state.waConfirmInFlight) return;
    if (state.pendingWaConfirm?.stageRes.copyOnly) discardRemote = false;
    state.pendingWaConfirm = null;
    const vidEl = $("wa-confirm-video");
    if (vidEl) {
      vidEl.pause();
      vidEl.removeAttribute("src");
    }
    $("modal-wa-confirm").classList.add("hidden");
    if (discardRemote && state.bridgeAvailable) {
      bridgeCall("CAUTIO_BRIDGE_WA_DISCARD", {}, 4000).catch(() => {});
    }
  };
  $("btn-wa-confirm-close").onclick = () => closeWaConfirm(true);
  $("btn-wa-confirm-cancel").onclick = () => closeWaConfirm(true);
  $("btn-wa-confirm-send").onclick = async () => {
    const pending = state.pendingWaConfirm;
    if (!pending || state.waConfirmInFlight) return;
    const btn = $("btn-wa-confirm-send");
    btn.disabled = true;
    if (pending.stageRes.copyOnly || waGuard.block(pending.postParams)) {
      closeWaConfirm();
      return;
    }
    state.waConfirmInFlight = true;
    state.pendingWaConfirm = null;
    btn.textContent = "Submitting to WhatsApp…";
    try {
      await waGuard.run({...pending.postParams,action:"confirm",
        stage_id:pending.stageRes.stage_id,expected_title:pending.stageRes.resolved_title},pending.onCompleted);
    } catch (e) {
      toast(e.message,"warn");
    } finally {
      state.waConfirmInFlight = false;
      closeWaConfirm();
    }
  };
  $("btn-wa-confirm-manual").onclick = async () => {
    const pending = state.pendingWaConfirm;
    if (!pending || waBusy()) return;
    const {postParams,stageRes,onCompleted} = pending;
    if (waGuard.block(postParams)) return closeWaConfirm();
    waGuard.sent(postParams,makeWaRequestId("manual"),true);
    closeWaConfirm();
    recordManualPost(postParams,stageRes.resolved_title || postParams.client);
    await onCompleted({ok:true,dry_run:postParams.dry_run,manual:true,outboxQueued:true});
  };

  // Mappings / Templates / Outbox buttons
  $("btn-add-mapping-row").onclick = async () => {
    try {
      const name = prompt("Enter exact CRM client name:");
      if (!name) return;
      const trimmedName = name.trim();
      if (!trimmedName) return;
      await api("/api/mappings", {
        method: "POST",
        body: JSON.stringify({ crm_name: trimmedName, monitoring_org_name: trimmedName, whatsapp_group: `${trimmedName} <> Cautio`, mention: "*@Team*" }),
      });
      if (state.mappingsFilterQuery && !trimmedName.toLowerCase().includes(state.mappingsFilterQuery.trim().toLowerCase())) {
        state.mappingsFilterQuery = "";
        if ($("mappings-search")) $("mappings-search").value = "";
      }
      await loadMappingsTab();
      const addedInput = Array.from(document.querySelectorAll("#mappings-tbody tr.mapping-row .m-crm"))
        .find((el) => el.value.trim() === trimmedName);
      addedInput?.scrollIntoView({ block: "nearest" });
      refreshClients();
    } catch (e) { toast(e.message, "err"); }
  };
  if ($("btn-import-mappings") && $("inp-import-mappings")) {
    $("btn-import-mappings").onclick = () => $("inp-import-mappings").click();
    $("inp-import-mappings").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const res = await api("/api/mappings/import", {
          method: "POST",
          body: JSON.stringify(parsed),
        });
        toast(`Imported ${res.imported} client mappings (${res.total} total)!`);
        await loadMappingsTab();
        await refreshClients();
      } catch (err) {
        toast(`Import failed: ${err.message}`, "err");
      } finally {
        e.target.value = "";
      }
    };
  }
  if ($("btn-export-mappings")) {
    $("btn-export-mappings").onclick = async () => {
      try {
        const data = await api("/api/mappings");
        const blob = new Blob([JSON.stringify({ clients: data.clients || {} }, null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "clients.json";
        a.click();
        URL.revokeObjectURL(a.href);
      } catch (err) {
        toast(err.message, "err");
      }
    };
  }
  $("btn-save-templates").onclick = () => saveTemplatesTab().catch((e) => toast(e.message, "err"));
  $("btn-refresh-outbox").onclick = () => loadOutboxTab().catch((e) => toast(e.message, "err"));
  $("btn-clear-outbox").onclick = async () => {
    try {
      await api("/api/outbox", { method: "DELETE" });
      await loadOutboxTab();
      await refreshOutboxCount();
    } catch (e) { toast(e.message, "err"); }
  };

  // Keyboard shortcuts for modals & Tinder deck
  const search = $("client-search");
  const help = $("key-help");
  const stage = document.querySelector(".stage");
  stage.tabIndex = -1;
  $("show-keys").onclick = () => help.showModal();
  const visible = el => el && el.getClientRects().length && !el.disabled;
  const firstVisible = (...ids) => ids.map(id => $(id)).find(visible);

  const topModal = () => [...document.querySelectorAll(".modal-backdrop:not(.hidden)")].pop();
  const controls = modal => [...modal.querySelectorAll(
    "button, input, select, textarea, a[href], video[controls], [tabindex]"
  )].filter(el => visible(el) && el.tabIndex >= 0);
  for (const modal of document.querySelectorAll(".modal-backdrop")) {
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const heading = modal.querySelector("h3, h2");
    if (heading) {
      heading.id ||= modal.id + "-heading";
      modal.setAttribute("aria-labelledby", heading.id);
    }
    new MutationObserver(() => {
      const current = topModal();
      if (current && !current.contains(document.activeElement)) controls(current)[0]?.focus();
    }).observe(modal, { attributes: true, attributeFilter: ["class"] });
  }

  // Keep key labels and dispatch in sync, including temporarily hidden cameras.
  const menuKeys = new Map();
  function registerMenu(id, choices, targets, hint) {
    const modal = $(id);
    const bindings = new Map();
    menuKeys.set(modal, bindings);
    function bind(key, el, label, activate) {
      const badge = document.createElement("kbd");
      badge.textContent = key.toUpperCase();
      label?.append(badge);
      el.setAttribute("aria-keyshortcuts", key);
      bindings.set(key, { el, activate });
    }
    if (choices) {
      modal.querySelectorAll(choices).forEach((el, i) => bind(String(i + 1), el, el, true));
    }
    for (const [key, target] of Object.entries(targets)) {
      const el = $(target);
      const label = el.closest(".field")?.querySelector("label");
      if (label) label.htmlFor = target;
      // Save and post buttons rewrite their captions during requests.
      bind(key, el, label || (el.matches("button") && !el.matches("#btn-crm-confirm-save") ? el : null), false);
    }
    const guide = document.createElement("div");
    guide.className = "menu-keys";
    guide.textContent = hint + " · Esc leaves a field or closes the menu";
    modal.querySelector(".modal-body").prepend(guide);
  }
  registerMenu("modal-crm-review", null, {
    1: "crm-inp-live", 2: "crm-inp-status", 3: "crm-inp-alerts", 4: "crm-inp-misaligned",
    5: "crm-inp-fatigue", 6: "crm-inp-fatigue-count", 7: "crm-inp-notes", s: "btn-crm-confirm-save"
  }, "1–7 jump to fields · S focuses Save · Ctrl+Enter saves");
  registerMenu("modal-misalign", "[data-mtype], [data-mcam]", {
    e: "misalign-msg-input", f: "btn-misalign-flag-only", p: "btn-misalign-post"
  }, "V next template · C copy · E edit · F or P focuses an action · Enter confirms");
  registerMenu("modal-prompts", "[data-pcat]", { "/": "prompts-search" }, "/ search · 1–8 filter");

  function handleMenuKey(modal, focused, e) {
    const bindings = menuKeys.get(modal);
    if (!bindings || e.shiftKey) return false;
    if (focused.matches("input, textarea, select") || focused.isContentEditable) {
      if (e.key !== "Escape") return false;
      if (!e.repeat) {
        const target = modal.id === "modal-crm-review" ? $("crm-review-title") : modal.querySelector("[data-close]");
        if (target.id === "crm-review-title") target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      return true;
    }
    const key = e.key.toLowerCase();
    const binding = bindings.get(key);
    if (binding) {
      const { el, activate } = binding;
      if (!e.repeat && visible(el)) {
        el.focus();
        if (activate && !el.classList.contains("active")) el.click();
      }
      return true;
    }
    if (modal.id !== "modal-misalign") return false;
    if (key === "c") {
      if (!e.repeat) $("btn-misalign-copy").click();
      return true;
    }
    if (key === "v") {
      const variants = [...$("misalign-variant-pills").querySelectorAll("button")].filter(visible);
      if (!e.repeat && variants.length > 1) {
        const index = variants.findIndex(el => el.classList.contains("active"));
        variants[(index + 1) % variants.length].click();
        $("misalign-variant-pills").querySelector(".active")?.focus();
      }
      return true;
    }
    return false;
  }

  // CSS keeps the hints in place when loading states replace button text.
  function hint(el, text, shortcut) {
    el.dataset.keyHint = text;
    el.setAttribute("aria-keyshortcuts", shortcut);
  }
  const confirmations = new Map([
    [$("modal-crm-review"), $("btn-crm-confirm-save")],
    [$("modal-wa-confirm"), $("btn-wa-confirm-send")]
  ]);
  for (const button of confirmations.values()) {
    hint(button, "Ctrl+Enter", "Control+Enter Meta+Enter");
  }
  $("btn-crm-confirm-save").setAttribute("aria-keyshortcuts", "s Control+Enter Meta+Enter");
  const reviewKeys = {
    x: ["btn-back-to-deck", "btn-toggle-snapshot-view", "btn-open-snap-empty"],
    o: ["btn-capture-offline-list"],
    w: ["btn-allclear-send", "btn-offline-send"],
    s: ["btn-capture-snapshots", "btn-capture-offline-snap"],
    c: ["btn-allclear-copy", "btn-offline-copy"]
  };
  for (const [key, ids] of Object.entries(reviewKeys)) {
    for (const id of ids) hint($(id), key === "w" ? "W then Enter" : key.toUpperCase(), key);
  }
  hint($("btn-wa-confirm-cancel"), "Esc", "Escape");
  const channels = [...document.querySelectorAll("[data-snapch]")];
  channels.forEach((button, i) => hint(button, String(i + 1), String(i + 1)));

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.altKey || help.open) return;
    if (document.querySelector("dialog[open], #island-toggle[aria-expanded=true]")) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key !== "Enter" || e.shiftKey) return;
      const modal = topModal();
      const confirm = confirmations.get(modal);
      // Suppress native button activation too, including held keys across dialogs.
      if (modal || document.activeElement.matches("button")) e.preventDefault();
      if (e.repeat || !visible(confirm) || !modal.contains(document.activeElement)) return;
      const editingCrm = modal.id === "modal-crm-review" &&
        document.activeElement.matches("#crm-review-title, input, textarea, select");
      if (!editingCrm && document.activeElement !== confirm) return;
      confirm.click();
      return;
    }
    const focused = document.activeElement;
    const key = e.key;
    if (e.repeat && (key === "Enter" || key === " ") && focused.matches("button")) {
      e.preventDefault();
      return;
    }
    // Let native Enter/Space activate only the focused dialog button.
    const modal = topModal();
    if (modal) {
      if (handleMenuKey(modal, focused, e)) { e.preventDefault(); return; }
      if (key === "Tab") {
        const items = controls(modal);
        if (!modal.contains(focused) || focused === (e.shiftKey ? items[0] : items.at(-1))) {
          e.preventDefault();
          (e.shiftKey ? items.at(-1) : items[0])?.focus();
        }
      } else if (key === "Escape" && !e.repeat) {
        if (modal.id === "modal-auth" && document.body.classList.contains("site-locked")) return;
        const close = modal.querySelector("#btn-wa-confirm-cancel, [data-close]");
        if (close) { e.preventDefault(); close.click(); }
      }
      return;
    }
    if (visible($("view-mappings"))) {
      const mappingsSearch = $("mappings-search");
      const typing = focused.matches("input, textarea, select") || focused.isContentEditable;
      if (key === "Escape" && focused === mappingsSearch) {
        e.preventDefault();
        if (mappingsSearch.value) {
          state.mappingsFilterQuery = mappingsSearch.value = "";
          applyMappingsFilter({ scrollTop: true });
        } else {
          mappingsSearch.blur();
        }
        return;
      }
      if (!typing && !e.repeat && !e.shiftKey && key === "/" && mappingsSearch) {
        e.preventDefault();
        mappingsSearch.focus();
        mappingsSearch.select();
        return;
      }
      return;
    }
    if (!visible($("view-deck"))) return;
    const row = focused.closest(".client-item");
    const typing = focused.matches("input, textarea, select") || focused.isContentEditable;
    if (key === "Escape" && (typing || row)) {
      if (focused === search || row) {
        search.value = "";
        search.oninput({ target: search });
        setQueueOpen(false);
      }
      stage.focus({ preventScroll: true });
      e.preventDefault();
      return;
    }
    if (typing && focused !== search) return;
    if (focused === search && key === "Enter") {
      e.preventDefault();
      if (!e.repeat) $("client-list").querySelector(".client-item")?.click();
      return;
    }
    if (e.shiftKey && key !== "?") return;
    const browse = (row || focused === search) && ["ArrowDown", "ArrowUp"].includes(key);
    if (browse || (!typing && (key === "j" || key === "k"))) {
      e.preventDefault();
      const items = [...$("client-list").querySelectorAll(".client-item")];
      const index = items.indexOf(row || (focused !== search && items.find(item => item.matches(".active"))));
      const step = key === "j" || key === "ArrowDown" ? 1 : -1;
      const next = index < 0 ? (step > 0 ? items[0] : items.at(-1)) : items[index + step];
      if (next) {
        setQueueOpen(true);
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
      } else if (row && step < 0) search.focus();
      return;
    }
    if (typing || e.repeat) return;
    if (key === "/") { e.preventDefault(); focusClientSearch(); return; }
    if (key === "?") { e.preventDefault(); help.showModal(); return; }
    if (key === "Escape" && !mobileQueue.matches && !sidebar.inert) {
      setQueueOpen(false);
      sidebarButton.focus({preventScroll:true});
      return;
    }
    if (queueButton.getAttribute("aria-expanded") === "true" && visible(queueButton)) {
      if (key === "Escape") { setQueueOpen(false); $("queue-toggle").focus(); }
      return;
    }
    if (!$("modal-composer")?.classList.contains("hidden")) {
      if (e.key === "Escape") {
        e.preventDefault();
        $("modal-composer").classList.add("hidden");
      }
      return;
    }
    if (row || focused.closest("video, audio, .sidebar, .topbar, #alert-types, #delivery-settings, #delivery-toggle, #queue-toggle, #sidebar-toggle")) return;
    if (key === "p") { e.preventDefault(); $("btn-quick-prompts").click(); return; }
    if (key === "l" || key === "L") { e.preventDefault(); messageComposer?.open(); return; }
    if (!visible($("stage-active"))) return;
    if (key === "d") {
      e.preventDefault();
      firstVisible("btn-done-client")?.click();
      return;
    }
    const snapshots = visible($("panel-snapshots"));
    if (key === "x") {
      e.preventDefault();
      const button = snapshots ? firstVisible("btn-back-to-deck")
        : firstVisible("btn-toggle-snapshot-view", "btn-open-snap-empty");
      button?.click();
      return;
    }
    if (snapshots && /^[1-5]$/.test(key)) {
      e.preventDefault();
      const channel = channels[Number(key) - 1];
      if (!state.snapshotLoading && visible(channel) && !channel.classList.contains("active")) channel.click();
      return;
    }
    if (key === "o" || key === "w") {
      e.preventDefault();
      const action = firstVisible(...reviewKeys[key]);
      if (key === "o") action?.click();
      else action?.focus();
      return;
    }
    if (key === "e") {
      e.preventDefault();
      firstVisible("card-caption", "offline-message-input", "allclear-message-input")?.focus();
      return;
    }
    if (key === "c" || key === "s") {
      e.preventDefault();
      const action = key === "c"
        ? firstVisible("btn-copy-alert", ...reviewKeys.c)
        : firstVisible(...reviewKeys.s);
      action?.click();
      return;
    }
    if (!visible($("panel-tinder")) || !visible($("swipe-card-wrap"))) return;

    const templatePills = Array.from(document.querySelectorAll("#card-template-pills .tmpl-chip"));
    if (/^[1-8]$/.test(e.key) && templatePills.length) {
      const idx = Number(e.key) - 1;
      if (templatePills[idx]) {
        e.preventDefault();
        templatePills[idx].click();
      }
      return;
    }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && templatePills.length) {
      e.preventDefault();
      const curIdx = templatePills.findIndex((b) => b.classList.contains("active"));
      const nextIdx = e.key === "ArrowDown"
        ? (curIdx >= 0 ? (curIdx + 1) % templatePills.length : 0)
        : (curIdx >= 0 ? (curIdx - 1 + templatePills.length) % templatePills.length : templatePills.length - 1);
      templatePills[nextIdx].click();
      return;
    }

    if (e.key === "ArrowLeft") { e.preventDefault(); handleSkip(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); handlePost(); }
    else if (e.key.toLowerCase() === "m") { e.preventDefault(); $("btn-flag-misaligned").click(); }
    else if (e.key.toLowerCase() === "r") { e.preventDefault(); $("btn-reset-caption").click(); toast("Reset to detected alert template"); }
    else if (e.key.toLowerCase() === "v") {
      const al = getFilteredAlerts()[state.deckIndex];
      if (al && (al.video_urls || []).length > 0 && (al.image_urls || []).length > 0) {
        e.preventDefault();
        $("card-media-send-pill")?.click();
      }
    }
  });
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied to clipboard!");
    return true;
  } catch {
    toast("Clipboard copy blocked — select & copy manually", "warn");
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replaceAll("'", "&#39;");
}

boot();
