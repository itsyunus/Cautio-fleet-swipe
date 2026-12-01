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
  default_mention: "@Team",
  alert_messages: {
    phone_call: "Vehicle no- {vehicle} {mention} The driver's on a call while driving. Requesting you to address this immediately.",
    smoking: "Vehicle no- {vehicle} {mention} Smoking detected while driving. Kindly take necessary action.",
    fatigue: "{mention} Vehicle no- {vehicle} Drowsiness detected - kindly ask the driver to take a short break if needed.",
    camera_misalignment: "Vehicle no- {vehicle} {mention} The driver view camera is misaligned. Kindly adjust the driver-facing view at earliest.",
    overspeeding: "Vehicle no- {vehicle} {mention} Alert: Overspeeding detected at {speed} km/hr near {location}. Please alert the driver.",
    distracted: "Vehicle no- {vehicle} {mention} Distracted driving detected near {location}. Please caution the driver.",
    seatbelt: "Vehicle no- {vehicle} {mention} Seatbelt not detected. Kindly remind the driver to fasten their seatbelt.",
    generic: "Vehicle no- {vehicle} {mention} {alert_label} detected at {time} near {location}.",
  },
  status_messages: {
    all_offline: "{mention} Fleet update: All {total} vehicles are currently offline.",
    all_clear: "{mention} Fleet update: {live} Vehicles are active ({running} running, {idle} idle) out of {total}. Live channels verified — no alerts detected. All clear.",
    alerts_summary: "{mention} Fleet update: {live} Vehicles are active ({running} running, {idle} idle) out of {total}. {alert_count} alert(s) posted.",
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
  9: ["Driver Not Detected", "generic", false],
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
    const r = await fetch(`${CLOUD_STORE_BASE}?key=${encodeURIComponent(key)}`);
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.ok ? j.data : null;
  } catch {
    return null;
  }
}

async function cloudSet(key, data) {
  try {
    await fetch(`${CLOUD_STORE_BASE}?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    });
  } catch {}
}

async function getClientsMap() {
  const { cautio_clients } = await storageGet(["cautio_clients"]);
  const local = cautio_clients || {};
  if (!_cloudClientsHydrated || Object.keys(local).length === 0) {
    _cloudClientsHydrated = true;
    const remote = await cloudGet("clients");
    if (remote && typeof remote === "object" && Object.keys(remote).length > 0) {
      const merged = { ...remote, ...local };
      await storageSet({ cautio_clients: merged });
      return merged;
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
    mention: String(mapping.mention || "@Team").trim(),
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

async function getMessages() {
  const { cautio_messages } = await storageGet(["cautio_messages"]);
  let m = cautio_messages || null;
  if (!_cloudTemplatesHydrated || !m) {
    _cloudTemplatesHydrated = true;
    const remote = await cloudGet("templates");
    if (remote && typeof remote === "object") {
      m = { ...remote, ...(m || {}) };
      await storageSet({ cautio_messages: m });
    }
  }
  m = m || {};
  return {
    default_mention: m.default_mention || DEFAULT_MESSAGES.default_mention,
    alert_messages: { ...DEFAULT_MESSAGES.alert_messages, ...(m.alert_messages || {}) },
    status_messages: { ...DEFAULT_MESSAGES.status_messages, ...(m.status_messages || {}) },
  };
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
    mention: msgs.default_mention || "@Team",
    ...vars,
  };
  if (ctx.vehicle === undefined && ctx.vehicle_number !== undefined) ctx.vehicle = ctx.vehicle_number;
  if (ctx.vehicle_number === undefined && ctx.vehicle !== undefined) ctx.vehicle_number = ctx.vehicle;
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (ctx[k] !== undefined && ctx[k] !== null ? String(ctx[k]) : m)).trim();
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

function cleanOrgId(orgId) {
  return String(orgId || "").split(":")[0].trim();
}

function orgFilterParam(orgId) {
  const raw = String(orgId || "").trim();
  return raw.includes(":") ? raw : `${raw}:0`;
}

function tallyMarkers(mRes) {
  const c = { running: 0, idle: 0, stopped: 0, offline: 0, low_network: 0 };
  if (!mRes || !mRes.ok) return c;
  const items = mRes.data?.data?.items || [];
  for (const marker of items) {
    if (marker.type === "cluster" && marker.cluster?.stats) {
      const st = marker.cluster.stats;
      c.running += st.moving || 0;
      c.idle += st.idle || 0;
      c.stopped += st.stopped || 0;
      c.offline += st.offline || 0;
    } else if (marker.type === "vehicle") {
      const sn = marker.vehicle?.status?.state;
      if (sn === 0) c.running += 1;
      else if (sn === 1) c.idle += 1;
      else if (sn === 2) c.stopped += 1;
      else if (sn === 3) c.offline += 1;
      else if (sn === 4) c.low_network += 1;
    }
  }
  return c;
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
    const rawClients = Array.isArray(body?.clients) ? body.clients : [];
    const enriched = rawClients.map((c) => {
      const mapping = findClientMapping(clientsMap, c.client);
      return {
        ...c,
        mapped: !!(mapping && mapping.org_id),
        mapping,
      };
    });
    return { ok: true, source: "chrome-bridge", slot: body?.hour ?? null, clients: enriched };
  }

  if (m === "GET" && path === "/api/clients") {
    const br = await helpers.crmFetch("/api/clients/current", "GET");
    if (!br.ok || br.data?.reason) {
      return { ok: false, error: br.data?.reason === "expired" ? "CRM session expired — log into CRM tab" : (br.error || `CRM HTTP ${br.status}`) };
    }
    const clientsMap = await getClientsMap();
    const rawClients = Array.isArray(br.data?.clients) ? br.data.clients : [];
    const enriched = rawClients.map((c) => {
      const mapping = findClientMapping(clientsMap, c.client);
      return { ...c, mapped: !!(mapping && mapping.org_id), mapping };
    });
    return { ok: true, source: "chrome-bridge", slot: br.data?.hour ?? null, clients: enriched };
  }

  if (m === "POST" && path === "/api/connect/cautio/login") {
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
    const mention = mapping.mention || msgs.default_mention || "@Team";

    const atRaw = url.searchParams.get("alert_types");
    const activeAlertTypes = atRaw === null
      ? (settings.default_alert_types || [4, 5, 6])
      : atRaw === "" ? [] : atRaw.split(",").map((x) => parseInt(x, 10)).filter((n) => !Number.isNaN(n));
    const phRaw = url.searchParams.get("past_hours");
    const pastHours = phRaw !== null ? (parseInt(phRaw, 10) || 0) : (settings.past_hours ?? 2);
    const hmRaw = url.searchParams.get("has_media");
    const hasMedia = hmRaw !== null ? hmRaw === "true" : settings.has_attachments !== false;
    const unackRaw = url.searchParams.get("unacknowledged");
    const unack = unackRaw !== null ? unackRaw === "true" : !!settings.unacknowledged_only;

    const indiaBounds = {
      viewport: {
        vertices: [
          { latitude: 5.0, longitude: 65.0 },
          { latitude: 38.0, longitude: 65.0 },
          { latitude: 38.0, longitude: 99.0 },
          { latitude: 5.0, longitude: 99.0 },
          { latitude: 5.0, longitude: 65.0 },
        ],
      },
      zoom: 5,
      organisations: [{ id: cleanId, is_directly_assigned: orgFilter.endsWith(":1") }],
    };

    const [vehRes, mapRes] = await helpers.cautioBatch([
      { method: "GET", path: `/v2/organisations/${cleanId}/vehicles`, params: { entity_type: 0, limit: 1000, organisations: orgFilter } },
      { method: "POST", path: `/v2/organisations/${cleanId}/vehicles/in-bounds`, params: { entity_type: 0 }, body: indiaBounds },
    ]);

    if (!vehRes?.ok && !mapRes?.ok) {
      return { ok: false, error: vehRes?.error || mapRes?.error || "Failed querying Cautio AI tab" };
    }

    const vehiclesRaw = vehRes?.ok ? (vehRes.data?.data?.items || []) : [];
    const counts = tallyMarkers(mapRes);
    const total = vehiclesRaw.length || Object.values(counts).reduce((a, b) => a + b, 0);
    const live = counts.running + counts.idle;
    const summed = Object.values(counts).reduce((a, b) => a + b, 0);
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
        devices: (v.devices || []).map((d) => ({
          id: d.id,
          device_number: d.device_number,
          state: d.state,
        })),
      })),
    };

    let alerts = [];
    if (!allOffline) {
      const aParams = { limit: 100, page: 1, organisations: orgFilter, alert_validity: "true" };
      if (pastHours > 0) aParams.last_n_hours = pastHours;
      if (hasMedia) aParams.has_media = "true";
      if (activeAlertTypes.length) aParams.alert_types = activeAlertTypes;
      if (unack) aParams.acknowledgement_filter = 3;

      const [alRes] = await helpers.cautioBatch([
        { method: "GET", path: `/v2/organisations/${cleanId}/alerts`, params: aParams },
      ]);
      if (!alRes?.ok) return { ok: false, error: alRes?.error || "Failed fetching Cautio alerts" };

      let items = alRes.data?.data?.items || [];
      if (activeAlertTypes.length) {
        const allow = new Set(activeAlertTypes);
        items = items.filter((it) => allow.has(it.type));
      }

      const detailCalls = items.map((it) => ({
        method: "GET",
        path: `/v2/organisations/${cleanId}/alerts/${it.id}`,
        params: { device_number: it.device_number, start_time: it.start_time, end_time: it.end_time },
      }));
      const detResults = detailCalls.length ? await helpers.cautioBatch(detailCalls) : [];

      alerts = items.map((item, idx) => {
        const [label, tmplKey, isFatigue] = ALERT_TYPE_LABELS[item.type] || [`Alert #${item.type}`, "generic", false];
        const det = detResults[idx] || {};
        const dd = det.ok ? (det.data?.data || {}) : {};
        const veh = dd.vehicle_number || item.vehicle_number || "Unknown";
        const loc = dd.incident_location || item.location || "Location unavailable";
        const incTime = formatTs(dd.incident_time || item.timestamp);
        const speed = `${(dd.metadata || item.metadata || {}).speed ?? "—"} km/hr`;
        const vars = { mention, vehicle: veh, location: loc, speed, time: incTime, alert_label: label };
        return {
          id: item.id,
          device_number: item.device_number,
          alert_type: item.type,
          template_key: tmplKey,
          alert_label: label,
          vehicle_number: veh,
          location: loc,
          incident_time: incTime,
          speed,
          driver_name: (dd.driver_details || item.driver_details || {}).name || "Unavailable",
          image_urls: (dd.image_urls || []).filter(Boolean),
          video_urls: dd.video_urls || [],
          is_fatigue: isFatigue,
          acknowledged: Boolean(item.acknowledgement && item.acknowledgement.at),
          default_caption: renderTemplate(msgs, "alert_messages", tmplKey, vars),
          misalign_caption: renderTemplate(msgs, "alert_messages", "camera_misalignment", vars),
        };
      });
    }

    const statusVars = {
      mention,
      running: status.running,
      idle: status.idle,
      stopped: status.stopped,
      offline: status.offline,
      live: status.live,
      total: status.total,
      alert_count: alerts.length,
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
      templates_rendered: {
        all_offline: renderTemplate(msgs, "status_messages", "all_offline", statusVars),
        all_clear: renderTemplate(msgs, "status_messages", "all_clear", statusVars),
        alerts_summary: renderTemplate(msgs, "status_messages", "alerts_summary", statusVars),
      },
    };
  }

  if (m === "POST" && path === "/api/client/snapshots") {
    const clientName = body?.client || "";
    const clientsMap = await getClientsMap();
    const mapping = findClientMapping(clientsMap, clientName);
    if (!mapping || !mapping.org_id) return { ok: false, error: "Client mapping missing org_id" };
    return helpers.captureSnapshot(cleanOrgId(mapping.org_id), body?.channel || "ADAS", body?.max_vehicles || 6);
  }

  if (m === "POST" && path === "/api/crm/save") {
    const rec = await appendOutbox({
      kind: "crm_update",
      dry_run: true,
      target: body?.client,
      payload: body,
      result: "Dry-Run simulated CRM save (Chrome storage)",
    });
    return { ok: true, dry_run: true, outbox: rec };
  }

  if (m === "POST" && path === "/api/whatsapp/send") {
    const rec = await appendOutbox({
      kind: body?.kind || "whatsapp_alert",
      dry_run: true,
      target: body?.client,
      message: body?.message,
      images: body?.images || [],
      result: "Dry-Run simulated WhatsApp post (Chrome storage)",
    });
    return { ok: true, dry_run: true, outbox: rec };
  }

  return { ok: false, error: `Unsupported standalone endpoint: ${m} ${path}` };
}
