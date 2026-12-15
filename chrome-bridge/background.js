importScripts("local_api.js");

const CRM_BASE = "https://cautio-crm-workforce.vercel.app";
const CAUTIO_BASE = "https://ind-1.cautio.ai";
const LOCAL_BASE = "http://127.0.0.1:8765";
const PEER_ID = `chrome_${Math.random().toString(36).slice(2, 10)}`;

let loopRunning = false;
let cachedCrm = { has_crm: false, crm_user: null, checkedAt: 0 };
const inviteTitleCache = {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extractInviteCode(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  const m1 = s.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{8,})/i);
  if (m1) return m1[1];
  const m2 = s.match(/web\.whatsapp\.com\/accept\?[^#]*\bcode=([A-Za-z0-9_-]{8,})/i);
  if (m2) return m2[1];
  return "";
}

async function findWhatsAppTab() {
  const tabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
  return tabs && tabs.length ? tabs[0] : null;
}

function sendTabMessage(tabId, msg) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ _commError: chrome.runtime.lastError.message || "tab_comm_error" });
          return;
        }
        resolve(res || null);
      });
    } catch (err) {
      resolve({ _commError: String(err) });
    }
  });
}

async function crmFetch(path, method = "GET", body = null) {
  if (!String(path).startsWith("/api/")) {
    return { ok: false, status: 400, error: "Blocked non-API path" };
  }
  const opts = {
    method: method.toUpperCase(),
    credentials: "include",
    headers: { Accept: "application/json" },
  };
  if (body !== undefined && body !== null) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const resp = await fetch(CRM_BASE + path, opts);
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { ok: resp.ok, status: resp.status, data };
}

async function checkWaStatus() {
  const tab = await findWhatsAppTab();
  if (!tab) return { connected: false, state: "tab_not_open", error: "Open web.whatsapp.com in Chrome first." };
  const res = await sendTabMessage(tab.id, { type: "WA_CHECK_STATUS" });
  if (!res || res._commError) {
    return { connected: false, state: "reload_wa_tab", error: "Reload your web.whatsapp.com tab once." };
  }
  return res;
}

async function analyseWaTab() {
  const tab = await findWhatsAppTab();
  if (!tab) return { ok: false, error: "WhatsApp Web tab not open in Chrome." };
  const res = await sendTabMessage(tab.id, { type: "WA_ANALYSE_UI" });
  if (!res || res._commError) {
    return { ok: false, error: "Could not inspect WhatsApp tab — refresh web.whatsapp.com once." };
  }
  return res;
}

async function waitForWaTabReady(tabId, timeoutMs = 28000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t && t.status === "complete") {
        const st = await sendTabMessage(tabId, { type: "WA_CHECK_STATUS" });
        if (st && !st._commError) {
          if (st.connected) return { ok: true };
          if (st.state === "qr_needed") {
            return { ok: false, error: "WhatsApp Web requires QR scan." };
          }
        }
      }
    } catch (err) {
      return { ok: false, error: `WhatsApp tab closed or unreachable (${String(err)})` };
    }
    await sleep(450);
  }
  return { ok: false, error: "Timed out waiting for WhatsApp Web tab to load group link." };
}

async function sendWaViaTab(payload) {
  const tab = await findWhatsAppTab();
  if (!tab) return { ok: false, error: "WhatsApp Web tab not open in Chrome." };

  const action = payload?.action || "send";
  if (action === "confirm") {
    const res = await sendTabMessage(tab.id, { type: "WA_CONFIRM_SEND", payload: payload || {} });
    if (!res || res._commError) {
      return { ok: false, error: "Could not talk to WhatsApp tab — refresh web.whatsapp.com once." };
    }
    return res;
  }

  const inviteCode = extractInviteCode(payload?.group_link) || extractInviteCode(payload?.group_name);
  let skipGroupOpen = false;
  let viaInviteUrl = false;

  if (inviteCode) {
    const fast = await sendTabMessage(tab.id, {
      type: "WA_TRY_OPEN_BY_LINK_CACHE",
      payload: {
        invite_code: inviteCode,
        cached_title: inviteTitleCache[inviteCode] || "",
        group_name: payload?.group_name || "",
      },
    });
    if (fast && fast.opened) {
      skipGroupOpen = true;
      if (fast.title) inviteTitleCache[inviteCode] = fast.title;
    } else {
      const acceptUrl = `https://web.whatsapp.com/accept?code=${encodeURIComponent(inviteCode)}`;
      await chrome.tabs.update(tab.id, { url: acceptUrl });
      const ready = await waitForWaTabReady(tab.id, 28000);
      if (!ready.ok) return { ok: false, error: ready.error };
      viaInviteUrl = true;
    }
  }

  const res = await sendTabMessage(tab.id, {
    type: "WA_EXEC_SEND",
    payload: {
      ...(payload || {}),
      action,
      invite_code: inviteCode,
      skip_group_open: skipGroupOpen,
      via_invite_url: viaInviteUrl,
    },
  });
  if (!res || res._commError) {
    return { ok: false, error: "Could not talk to WhatsApp tab — refresh web.whatsapp.com once." };
  }
  if (res.ok && inviteCode && res.resolved_title) {
    inviteTitleCache[inviteCode] = res.resolved_title;
  }
  return res;
}

async function probeCapabilities() {
  const now = Date.now();
  if (now - cachedCrm.checkedAt > 8000) {
    try {
      const me = await crmFetch("/api/auth/me", "GET");
      if (me.ok && me.data && me.data.user) {
        cachedCrm = { has_crm: true, crm_user: me.data.user, checkedAt: now };
      } else {
        cachedCrm = { has_crm: false, crm_user: null, checkedAt: now };
      }
    } catch {
      cachedCrm = { has_crm: false, crm_user: null, checkedAt: now };
    }
  }

  let has_wa = false;
  let wa_state = "";
  try {
    const wa = await checkWaStatus();
    has_wa = !!wa.connected;
    wa_state = wa.state || "";
  } catch {}

  return { has_crm: cachedCrm.has_crm, crm_user: cachedCrm.crm_user, has_wa, wa_state };
}

async function runBridgeLoop() {
  if (loopRunning) return;
  loopRunning = true;
  try {
    while (true) {
      try {
        const caps = await probeCapabilities();
        const r = await fetch(`${LOCAL_BASE}/api/bridge/poll`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ peer_id: PEER_ID, ...caps }),
        });
        if (!r.ok) {
          await sleep(2500);
          continue;
        }
        const data = await r.json();
        const task = data && data.task;
        if (task) {
          let result;
          if (task.role === "crm") {
            result = await crmFetch(task.path, task.method || "GET", task.body ?? null);
            if (result.status === 401) cachedCrm.checkedAt = 0;
          } else if (task.role === "whatsapp") {
            if (task.action === "analyse_ui") {
              result = await analyseWaTab();
            } else {
              result = await sendWaViaTab({
                action: task.action || "send",
                group_name: task.group_name || "",
                group_link: task.group_link || "",
                expected_title: task.expected_title || "",
                message: task.message,
                images: task.images || [],
              });
            }
          } else {
            result = { ok: false, error: `Unknown bridge task role: ${task.role}` };
          }
          await fetch(`${LOCAL_BASE}/api/bridge/reply`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: task.id, result }),
          });
        }
      } catch {
        await sleep(2500);
      }
    }
  } finally {
    loopRunning = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("cautio_bridge_keepalive", { periodInMinutes: 1 });
  runBridgeLoop();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("cautio_bridge_keepalive", { periodInMinutes: 1 });
  runBridgeLoop();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "cautio_bridge_keepalive") runBridgeLoop();
});

runBridgeLoop();

async function findCautioTab() {
  const tabs = await chrome.tabs.query({ url: "https://ind-1.cautio.ai/*" });
  return tabs && tabs.length ? tabs[0] : null;
}

function cautioTabMatchesOrg(tabUrl, orgId) {
  if (!tabUrl || !orgId) return false;
  try {
    const u = new URL(tabUrl);
    if (!u.pathname.includes("/fleet-live-monitoring/live-tracking")) return false;
    const rawOrgs = decodeURIComponent(u.searchParams.get("orgs") || "");
    const cleanOrg = String(orgId).split(":")[0].trim();
    return rawOrgs === `${cleanOrg}:0` || rawOrgs === cleanOrg;
  } catch {
    return false;
  }
}

async function ensureCautioContentReady(tabId) {
  for (let i = 0; i < 12; i++) {
    const res = await sendTabMessage(tabId, { type: "CAUTIO_CHECK_STATUS" });
    if (res && !res._commError) return res;
    if (i === 2 && chrome.scripting?.executeScript) {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["cautio_content.js"] }).catch(() => {});
    }
    await sleep(350);
  }
  return null;
}

async function ensureCautioTab(targetUrl = null, orgId = "", activate = false) {
  let tab = await findCautioTab();
  if (!tab) {
    tab = await chrome.tabs.create({ url: targetUrl || `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking`, active: activate });
    await sleep(2200);
  } else if (targetUrl && !(orgId ? cautioTabMatchesOrg(tab.url, orgId) : tab.url === targetUrl)) {
    await chrome.tabs.update(tab.id, { url: targetUrl, ...(activate ? { active: true } : {}) });
    await sleep(1600);
  } else if (activate) {
    await chrome.tabs.update(tab.id, { active: true });
  }
  if (activate && tab?.windowId !== undefined) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
  for (let i = 0; i < 25; i++) {
    const t = await chrome.tabs.get(tab.id).catch(() => null);
    if (t) tab = t;
    if (t && t.status === "complete") break;
    await sleep(300);
  }
  return tab;
}

async function getCautioStatus() {
  const tab = await findCautioTab();
  if (!tab) return { connected: false, state: "tab_not_open", error: "Open ind-1.cautio.ai in Chrome" };
  if ((tab.url || "").includes("/login") || (tab.url || "").includes("auth.cautio.ai")) {
    return { connected: false, state: "login_needed", error: "Log into ind-1.cautio.ai tab in Chrome" };
  }
  let res = await sendTabMessage(tab.id, { type: "CAUTIO_CHECK_STATUS" });
  if (!res || res._commError) {
    res = await ensureCautioContentReady(tab.id);
  }
  if (!res || res._commError) {
    return { connected: false, state: "reload_cautio_tab", error: "Reload ind-1.cautio.ai tab once" };
  }
  return res;
}

async function openCautioTab() {
  const tab = await findCautioTab();
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    const st = await getCautioStatus();
    return { ok: true, connected: !!st.connected, ...st };
  }
  await chrome.tabs.create({ url: `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking`, active: true });
  return { ok: true, connected: false, state: "opened" };
}

async function cautioBatch(calls) {
  const tab = await findCautioTab();
  if (!tab) {
    return calls.map(() => ({ ok: false, status: 401, error: "Open & log into https://ind-1.cautio.ai in Chrome first." }));
  }
  let res = await sendTabMessage(tab.id, { type: "CAUTIO_API_BATCH", calls });
  if (!res || res._commError) {
    const ready = await ensureCautioContentReady(tab.id);
    if (ready) {
      res = await sendTabMessage(tab.id, { type: "CAUTIO_API_BATCH", calls });
    }
  }
  if (!res || res._commError) {
    return calls.map(() => ({ ok: false, status: 500, error: "Reload your ind-1.cautio.ai tab once." }));
  }
  return res.ok ? (res.results || []) : calls.map(() => ({ ok: false, status: 500, error: res.error || "Cautio batch failed" }));
}

async function readCautioCounts(orgId) {
  const cleanId = String(orgId || "").split(":")[0].trim();
  const targetUrl = `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking?orgs=${encodeURIComponent(cleanId)}:0`;
  const tab = await ensureCautioTab(targetUrl, cleanId, false);
  const ready = await ensureCautioContentReady(tab.id);
  if (!ready || !ready.connected) return null;
  const res = await sendTabMessage(tab.id, { type: "CAUTIO_READ_COUNTS" });
  return res && res.ok ? res.counts : null;
}

function uint8ToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function cropDataUrlPng(dataUrl, crop) {
  if (!crop || !crop.width || !crop.height || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    return dataUrl;
  }
  try {
    const resp = await fetch(dataUrl);
    const blob = await resp.blob();
    const bmp = await createImageBitmap(blob);
    try {
      const scaleX = bmp.width / (crop.viewportW || bmp.width);
      const scaleY = bmp.height / (crop.viewportH || bmp.height);
      const sx = Math.max(0, Math.round(crop.x * scaleX));
      const sy = Math.max(0, Math.round(crop.y * scaleY));
      const sw = Math.min(bmp.width - sx, Math.max(1, Math.round(crop.width * scaleX)));
      const sh = Math.min(bmp.height - sy, Math.max(1, Math.round(crop.height * scaleY)));
      if (sw < 100 || sh < 100) return dataUrl;
      const canvas = new OffscreenCanvas(sw, sh);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      const outBlob = await canvas.convertToBlob({ type: "image/png" });
      const buf = new Uint8Array(await outBlob.arrayBuffer());
      return `data:image/png;base64,${uint8ToBase64(buf)}`;
    } finally {
      bmp.close();
    }
  } catch {
    return dataUrl;
  }
}

async function fetchImageAsDataUrlInBg(url) {
  if (!url) return "";
  if (String(url).startsWith("data:")) return url;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching image`);
  const ct = resp.headers.get("content-type") || "image/jpeg";
  const mime = ct.split(";")[0].trim() || "image/jpeg";
  const buf = new Uint8Array(await resp.arrayBuffer());
  return `data:${mime};base64,${uint8ToBase64(buf)}`;
}

async function captureCautioSnapshot(orgId, channel = "ADAS", maxVehicles = 6, callerTabId = null, mode = "live") {
  const cleanId = String(orgId || "").split(":")[0].trim();
  const targetUrl = `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking?orgs=${encodeURIComponent(cleanId)}:0`;
  const callerTab = callerTabId ? await chrome.tabs.get(callerTabId).catch(() => null) : null;
  const swKeepalive = setInterval(() => {
    try { chrome.runtime.getPlatformInfo(() => {}); } catch {}
  }, 15000);

  let tab = null;
  try {
    // Keep Cautio tab active while streams connect so Chrome does not throttle/pause <video> decoding
    tab = await ensureCautioTab(targetUrl, cleanId, true);
    if ((tab.url || "").includes("/login") || (tab.url || "").includes("auth.cautio.ai")) {
      return { ok: false, error: "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome first." };
    }

    const ready = await ensureCautioContentReady(tab.id);
    if (!ready) {
      return { ok: false, error: "Could not connect to ind-1.cautio.ai tab — reload it once and retry." };
    }
    if (!ready.connected) {
      return { ok: false, error: "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome first." };
    }

    const prep = await sendTabMessage(tab.id, {
      type: "CAUTIO_SNAPSHOT_PREPARE",
      payload: { channel, maxVehicles, mode },
    });
    if (!prep || prep._commError) {
      return { ok: false, error: "Reload your ind-1.cautio.ai tab once." };
    }
    if (!prep.ok) return prep;

    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    await sleep(300);

    const rawDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const croppedDataUrl = await cropDataUrlPng(rawDataUrl, prep.crop);
    await sendTabMessage(tab.id, { type: "CAUTIO_SNAPSHOT_RESTORE" }).catch(() => {});

    const capturedAt = new Date().toLocaleTimeString();
    const items = (prep.frames || []).map((fr, idx) => ({
      vehicle_number: fr.plate || `Vehicle ${idx + 1}`,
      channel: fr.channel || prep.channel || channel,
      image_url: fr.dataUrl,
      captured_at: capturedAt,
    }));

    return {
      ok: true,
      source: mode === "offline" || mode === "offline_list" ? "chrome_offline_status" : "chrome_capture",
      counts: prep.counts || null,
      composite: {
        mode: prep.mode || mode,
        channel: prep.channel || channel,
        loaded_count: prep.loaded_count || 0,
        total_opened: prep.total_opened || 0,
        attempted_count: prep.attempted_count || prep.total_opened || 0,
        has_connecting: false,
        captured_at: capturedAt,
        counts: prep.counts || null,
        image_url: croppedDataUrl,
      },
      items,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    clearInterval(swKeepalive);
    if (callerTab) {
      if (callerTab.windowId !== undefined && tab && callerTab.windowId !== tab.windowId) {
        await chrome.windows.update(callerTab.windowId, { focused: true }).catch(() => {});
      }
      await chrome.tabs.update(callerTab.id, { active: true }).catch(() => {});
    }
  }
}

// Direct same-profile message bridge
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;
  runBridgeLoop();

  if (msg.type === "LOCAL_API") {
    handleLocalApi(msg.path, msg.method, msg.body, {
      probeCrm: async () => {
        try {
          const me = await crmFetch("/api/auth/me", "GET");
          return me.ok && me.data?.user ? { has_crm: true, crm_user: me.data.user } : { has_crm: false, crm_user: null };
        } catch {
          return { has_crm: false, crm_user: null };
        }
      },
      crmFetch,
      getCautioStatus,
      openCautioTab,
      cautioBatch,
      readCautioCounts,
      fetchImageDataUrl: fetchImageAsDataUrlInBg,
      captureSnapshot: (orgId, ch, mv, mode) => captureCautioSnapshot(orgId, ch, mv, sender?.tab?.id || null, mode || "live"),
      checkWaStatus,
      sendWaViaTab,
      analyseWaTab,
    })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "FETCH_IMAGE_DATA_URL") {
    fetchImageAsDataUrlInBg(msg.url)
      .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "CRM_FETCH") {
    crmFetch(msg.path, msg.method || "GET", msg.body ?? null)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, status: 0, error: String(err) }));
    return true;
  }
  if (msg.type === "WA_STATUS") {
    checkWaStatus().then(sendResponse).catch((err) => sendResponse({ connected: false, state: "error", error: String(err) }));
    return true;
  }
  if (msg.type === "WA_ANALYSE") {
    analyseWaTab().then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (msg.type === "WA_OPEN_TAB") {
    findWhatsAppTab().then(async (tab) => {
      if (tab) {
        await chrome.tabs.update(tab.id, { active: true });
        sendResponse({ ok: true, focused: true });
      } else {
        await chrome.tabs.create({ url: "https://web.whatsapp.com/", active: true });
        sendResponse({ ok: true, opened: true });
      }
    }).catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (msg.type === "WA_SEND") {
    sendWaViaTab(msg.payload).then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  return false;
});
