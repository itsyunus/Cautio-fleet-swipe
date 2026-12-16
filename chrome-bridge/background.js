importScripts("local_api.js");

const CRM_BASE = "https://cautio-crm-workforce.vercel.app";
const CAUTIO_BASE = "https://ind-1.cautio.ai";
const LOCAL_BASE = "http://127.0.0.1:8765";
const PEER_ID = `chrome_${Math.random().toString(36).slice(2, 10)}`;

let loopRunning = false;
let localBackoffMs = 3000;
let cachedCrm = { has_crm: false, crm_user: null, checkedAt: 0 };
const inviteTitleCache = {};
let swActiveOps = 0;
let swKeepaliveTimer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function beginSwKeepalive() {
  swActiveOps++;
  if (!swKeepaliveTimer) {
    swKeepaliveTimer = setInterval(() => {
      try { chrome.runtime.getPlatformInfo(() => {}); } catch {}
    }, 10000);
  }
  return () => {
    swActiveOps = Math.max(0, swActiveOps - 1);
    if (swActiveOps === 0 && swKeepaliveTimer) {
      clearInterval(swKeepaliveTimer);
      swKeepaliveTimer = null;
    }
  };
}

function extractInviteCode(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  const m1 = s.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{8,})/i);
  if (m1) return m1[1];
  const m2 = s.match(/web\.whatsapp\.com\/accept\?[^#]*\bcode=([A-Za-z0-9_-]{8,})/i);
  if (m2) return m2[1];
  return "";
}

async function withTabEditRetry(fn, retries = 4) {
  let lastErr = null;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err?.message || String(err);
      if (/cannot be edited right now|dragging|locked/i.test(msg) && i < retries - 1) {
        await sleep(260 * (i + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const start = Date.now();
  let latest = null;
  while (Date.now() - start < timeoutMs) {
    latest = await chrome.tabs.get(tabId).catch(() => null);
    if (!latest) return null;
    if (latest.status === "complete" && !latest.discarded) return latest;
    await sleep(300);
  }
  return latest;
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

async function wakeAndEnsureTabContent(tab, pingMsg, scriptFile) {
  if (!tab || !tab.id) return { tab: null, ping: null };
  let curTab = await chrome.tabs.get(tab.id).catch(() => tab);
  if (!curTab) return { tab: null, ping: null };

  if (curTab.discarded || curTab.status === "unloaded") {
    await chrome.tabs.reload(curTab.id).catch(() => {});
    curTab = (await waitForTabComplete(curTab.id, 18000)) || curTab;
  } else if (curTab.status === "loading") {
    curTab = (await waitForTabComplete(curTab.id, 12000)) || curTab;
  }

  let ping = await sendTabMessage(curTab.id, pingMsg);
  if (ping && !ping._commError) {
    return { tab: curTab, ping };
  }

  if (chrome.scripting?.executeScript && scriptFile) {
    await chrome.scripting.executeScript({ target: { tabId: curTab.id }, files: [scriptFile] }).catch(() => {});
    await sleep(250);
  }

  for (let i = 0; i < 10; i++) {
    ping = await sendTabMessage(curTab.id, pingMsg);
    if (ping && !ping._commError) {
      return { tab: curTab, ping };
    }
    if (i === 3 && chrome.scripting?.executeScript && scriptFile) {
      await chrome.scripting.executeScript({ target: { tabId: curTab.id }, files: [scriptFile] }).catch(() => {});
    }
    await sleep(350);
  }
  return { tab: curTab, ping };
}

async function findBestTab(urlPattern, scorer) {
  const tabs = await chrome.tabs.query({ url: urlPattern }).catch(() => []);
  if (!tabs || !tabs.length) return null;
  const focusedWin = await chrome.windows.getLastFocused().catch(() => null);
  const focusedWinId = focusedWin?.id;
  const ranked = [...tabs].sort((a, b) => scorer(b, focusedWinId) - scorer(a, focusedWinId));
  return ranked[0];
}

async function findWhatsAppTab() {
  return findBestTab("https://web.whatsapp.com/*", (t, focusedWinId) => {
    let s = 0;
    if (!t.discarded) s += 100;
    if (t.status === "complete") s += 20;
    if (t.active) s += 10;
    if (focusedWinId !== undefined && t.windowId === focusedWinId) s += 5;
    return s;
  });
}

async function findCautioTab() {
  return findBestTab("https://ind-1.cautio.ai/*", (t, focusedWinId) => {
    const u = t.url || "";
    const isLogin = u.includes("/login") || u.includes("auth.cautio.ai");
    let s = 0;
    if (!isLogin) s += 1000;
    if (u.includes("/fleet-live-monitoring/live-tracking")) s += 200;
    if (!t.discarded) s += 100;
    if (t.status === "complete") s += 20;
    if (t.active) s += 10;
    if (focusedWinId !== undefined && t.windowId === focusedWinId) s += 5;
    return s;
  });
}

async function crmFetch(path, method = "GET", body = null) {
  if (!String(path).startsWith("/api/")) {
    return { ok: false, status: 400, error: "Blocked non-API path" };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const opts = {
      method: method.toUpperCase(),
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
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
  } catch (err) {
    const errMsg = err?.name === "AbortError" ? "CRM request timed out" : (err?.message || String(err));
    return { ok: false, status: 0, error: errMsg };
  } finally {
    clearTimeout(timer);
  }
}

async function checkWaStatus() {
  const tab = await findWhatsAppTab();
  if (!tab) return { connected: false, state: "tab_not_open", error: "Open web.whatsapp.com in Chrome first." };
  const { ping } = await wakeAndEnsureTabContent(tab, { type: "WA_CHECK_STATUS" }, "wa_content.js");
  if (!ping || ping._commError) {
    return { connected: false, state: "reload_wa_tab", error: "Reload your web.whatsapp.com tab once." };
  }
  return ping;
}

async function analyseWaTab() {
  const tab = await findWhatsAppTab();
  if (!tab) return { ok: false, error: "WhatsApp Web tab not open in Chrome." };
  const ready = await wakeAndEnsureTabContent(tab, { type: "WA_CHECK_STATUS" }, "wa_content.js");
  if (!ready.ping || ready.ping._commError) {
    return { ok: false, error: "Could not inspect WhatsApp tab — refresh web.whatsapp.com once." };
  }
  const res = await sendTabMessage(ready.tab.id, { type: "WA_ANALYSE_UI" });
  if (!res || res._commError) {
    return { ok: false, error: "Could not inspect WhatsApp tab — refresh web.whatsapp.com once." };
  }
  return res;
}

async function waitForWaTabReady(tabId, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t && t.status === "complete") {
        let st = await sendTabMessage(tabId, { type: "WA_CHECK_STATUS" });
        if (st && st._commError && chrome.scripting?.executeScript) {
          await chrome.scripting.executeScript({ target: { tabId }, files: ["wa_content.js"] }).catch(() => {});
          st = await sendTabMessage(tabId, { type: "WA_CHECK_STATUS" });
        }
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
  const doneKeepalive = beginSwKeepalive();
  try {
    const rawTab = await findWhatsAppTab();
    if (!rawTab) return { ok: false, error: "WhatsApp Web tab not open in Chrome." };

    const readyTab = await wakeAndEnsureTabContent(rawTab, { type: "WA_CHECK_STATUS" }, "wa_content.js");
    const tab = readyTab.tab || rawTab;
    if (!readyTab.ping || readyTab.ping._commError) {
      return { ok: false, error: "Could not talk to WhatsApp tab — refresh web.whatsapp.com once." };
    }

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
        await withTabEditRetry(() => chrome.tabs.update(tab.id, { url: acceptUrl }));
        const ready = await waitForWaTabReady(tab.id, 30000);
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
  } finally {
    doneKeepalive();
  }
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

async function isLocalServerReachable() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const r = await fetch(`${LOCAL_BASE}/api/settings`, { method: "GET", cache: "no-store", signal: ctrl.signal });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function runBridgeLoop() {
  if (loopRunning) return;
  loopRunning = true;
  try {
    while (true) {
      try {
        const localUp = await isLocalServerReachable();
        if (!localUp) {
          await sleep(localBackoffMs);
          localBackoffMs = Math.min(30000, Math.round(localBackoffMs * 1.7));
          continue;
        }
        localBackoffMs = 3000;
        const caps = await probeCapabilities();
        const r = await fetch(`${LOCAL_BASE}/api/bridge/poll`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ peer_id: PEER_ID, ...caps }),
        });
        if (!r.ok) {
          await sleep(3000);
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
        await sleep(localBackoffMs);
        localBackoffMs = Math.min(30000, Math.round(localBackoffMs * 1.7));
      }
    }
  } finally {
    loopRunning = false;
  }
}

async function reinjectOpenTabs() {
  if (!chrome.scripting?.executeScript) return;
  const groups = [
    {
      urls: [
        "https://cautio-fleet-swipe.vercel.app/*",
        "https://cautio-fleet-swipe-itsyunus-projects.vercel.app/*",
        "http://127.0.0.1:8765/*",
        "http://localhost:8765/*",
      ],
      file: "content.js",
    },
    { urls: ["https://ind-1.cautio.ai/*"], file: "cautio_content.js" },
    { urls: ["https://web.whatsapp.com/*"], file: "wa_content.js" },
  ];
  for (const g of groups) {
    const tabs = await chrome.tabs.query({ url: g.urls }).catch(() => []);
    for (const t of tabs) {
      if (t.id && !t.discarded && t.status !== "unloaded") {
        await chrome.scripting.executeScript({ target: { tabId: t.id }, files: [g.file] }).catch(() => {});
      }
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("cautio_bridge_keepalive", { periodInMinutes: 1 });
  reinjectOpenTabs();
  runBridgeLoop();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("cautio_bridge_keepalive", { periodInMinutes: 1 });
  reinjectOpenTabs();
  runBridgeLoop();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "cautio_bridge_keepalive") {
    localBackoffMs = 3000;
    runBridgeLoop();
  }
});

runBridgeLoop();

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
  const initialTab = await chrome.tabs.get(tabId).catch(() => null);
  if (!initialTab) return null;
  const { ping } = await wakeAndEnsureTabContent(initialTab, { type: "CAUTIO_CHECK_STATUS" }, "cautio_content.js");
  return ping && !ping._commError ? ping : null;
}

async function focusWindowAndTab(tabId) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) return null;
  if (t.windowId !== undefined) {
    const win = await chrome.windows.get(t.windowId).catch(() => null);
    if (win) {
      const patch = {};
      if (win.state === "minimized") patch.state = "normal";
      if (!win.focused) patch.focused = true;
      if (Object.keys(patch).length) {
        await withTabEditRetry(() => chrome.windows.update(t.windowId, patch)).catch(() => {});
      }
    }
  }
  await withTabEditRetry(() => chrome.tabs.update(t.id, { active: true })).catch(() => {});
  return chrome.tabs.get(t.id).catch(() => t);
}

async function ensureCautioTab(targetUrl = null, orgId = "", activate = false) {
  let tab = await findCautioTab();
  if (!tab) {
    tab = await chrome.tabs.create({ url: targetUrl || `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking`, active: activate });
    await sleep(1800);
  } else {
    if (tab.discarded || tab.status === "unloaded") {
      await chrome.tabs.reload(tab.id).catch(() => {});
      tab = (await waitForTabComplete(tab.id, 18000)) || tab;
    }
    const isSame = targetUrl && (orgId ? cautioTabMatchesOrg(tab.url, orgId) : tab.url === targetUrl);
    if (targetUrl && !isSame) {
      await withTabEditRetry(() => chrome.tabs.update(tab.id, { url: targetUrl, ...(activate ? { active: true } : {}) }));
      await sleep(1500);
    } else if (activate) {
      await withTabEditRetry(() => chrome.tabs.update(tab.id, { active: true }));
    }
  }
  if (activate && tab?.id) {
    tab = (await focusWindowAndTab(tab.id)) || tab;
  }
  if (tab?.id) {
    tab = (await waitForTabComplete(tab.id, 15000)) || tab;
  }
  return tab;
}

async function getCautioStatus() {
  const tab = await findCautioTab();
  if (!tab) return { connected: false, state: "tab_not_open", error: "Open ind-1.cautio.ai in Chrome" };
  if ((tab.url || "").includes("/login") || (tab.url || "").includes("auth.cautio.ai")) {
    return { connected: false, state: "login_needed", error: "Log into ind-1.cautio.ai tab in Chrome" };
  }
  const { ping } = await wakeAndEnsureTabContent(tab, { type: "CAUTIO_CHECK_STATUS" }, "cautio_content.js");
  if (!ping || ping._commError) {
    return { connected: false, state: "reload_cautio_tab", error: "Reload ind-1.cautio.ai tab once" };
  }
  return ping;
}

async function openCautioTab() {
  const tab = await findCautioTab();
  if (tab) {
    await focusWindowAndTab(tab.id);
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
  if ((tab.url || "").includes("/login") || (tab.url || "").includes("auth.cautio.ai")) {
    return calls.map(() => ({ ok: false, status: 401, error: "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome." }));
  }
  const { tab: readyTab, ping } = await wakeAndEnsureTabContent(tab, { type: "CAUTIO_CHECK_STATUS" }, "cautio_content.js");
  if (!ping || ping._commError) {
    return calls.map(() => ({ ok: false, status: 500, error: "Reload your ind-1.cautio.ai tab once." }));
  }
  if (!ping.connected) {
    return calls.map(() => ({ ok: false, status: 401, error: ping.error || "Cautio AI login required — log into ind-1.cautio.ai tab." }));
  }
  const res = await sendTabMessage(readyTab.id, { type: "CAUTIO_API_BATCH", calls });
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

async function buildCompositeFallbackPng(frames, counts, channel) {
  if (!frames?.length || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    return "";
  }
  try {
    const n = frames.length;
    const cols = n === 1 ? 1 : n >= 5 ? 3 : 2;
    const rows = Math.ceil(n / cols);
    const pad = 16;
    const headerH = 54;
    const tileW = cols === 1 ? 760 : cols === 2 ? 520 : 380;
    const tileH = Math.round((tileW * 9) / 16);
    const width = pad * 2 + cols * tileW + (cols - 1) * 12;
    const height = headerH + pad + rows * tileH + (rows - 1) * 12 + pad;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = "#111315";
    ctx.fillRect(pad, 10, width - pad * 2, 36);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 14px sans-serif";
    const c = counts || {};
    const summary = `Vehicle Status (${channel || "LIVE"}) · All: ${c.all ?? n} · Running: ${c.running ?? "?"} · Idle: ${c.idle ?? "?"} · Offline: ${c.offline ?? "?"}`;
    ctx.fillText(summary, pad + 14, 33);

    for (let i = 0; i < n; i++) {
      const fr = frames[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * (tileW + 12);
      const y = headerH + row * (tileH + 12);
      ctx.fillStyle = "#000000";
      ctx.fillRect(x, y, tileW, tileH);
      try {
        const r = await fetch(fr.dataUrl);
        const bmp = await createImageBitmap(await r.blob());
        ctx.drawImage(bmp, x, y, tileW, tileH);
        bmp.close();
      } catch {}

      const label = `${fr.channel || "CAM"} · ${fr.plate || "Vehicle"}`;
      ctx.font = "bold 12px sans-serif";
      const tw = Math.min(tileW - 20, Math.round(ctx.measureText(label).width) + 20);
      ctx.fillStyle = "rgba(17, 24, 39, 0.78)";
      ctx.fillRect(x + tileW - tw - 10, y + 10, tw, 24);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, x + tileW - tw, y + 26);
    }

    const outBlob = await canvas.convertToBlob({ type: "image/png" });
    const buf = new Uint8Array(await outBlob.arrayBuffer());
    return `data:image/png;base64,${uint8ToBase64(buf)}`;
  } catch {
    return "";
  }
}

async function captureTabPngWithRetry(tabId) {
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const t = await focusWindowAndTab(tabId);
      if (!t || t.windowId === undefined) {
        throw new Error("Cautio tab window is unavailable.");
      }
      await sleep(380 + attempt * 200);
      const latest = await chrome.tabs.get(tabId).catch(() => null);
      if (!latest) throw new Error("Cautio tab was closed.");
      if (!latest.active) {
        await withTabEditRetry(() => chrome.tabs.update(tabId, { active: true }));
        await sleep(250);
      }
      return await chrome.tabs.captureVisibleTab(latest.windowId, { format: "png" });
    } catch (err) {
      lastErr = err;
      await sleep(320 * (attempt + 1));
    }
  }
  throw lastErr || new Error("Failed to capture active tab screenshot.");
}

async function fetchImageAsDataUrlInBg(url) {
  if (!url) return "";
  if (String(url).startsWith("data:")) return url;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching image`);
    const ct = resp.headers.get("content-type") || "image/jpeg";
    const mime = ct.split(";")[0].trim() || "image/jpeg";
    const buf = new Uint8Array(await resp.arrayBuffer());
    return `data:${mime};base64,${uint8ToBase64(buf)}`;
  } finally {
    clearTimeout(timer);
  }
}

async function captureCautioSnapshot(orgId, channel = "ADAS", maxVehicles = 6, callerTabId = null, mode = "live") {
  const cleanId = String(orgId || "").split(":")[0].trim();
  const targetUrl = `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking?orgs=${encodeURIComponent(cleanId)}:0`;
  const callerTab = callerTabId ? await chrome.tabs.get(callerTabId).catch(() => null) : null;
  const doneKeepalive = beginSwKeepalive();

  let tab = null;
  let prepApplied = false;
  try {
    // Keep Cautio tab active while streams connect so Chrome does not throttle/pause <video> decoding
    tab = await ensureCautioTab(targetUrl, cleanId, true);
    if (!tab || !tab.id) {
      return { ok: false, error: "Could not open ind-1.cautio.ai tab in Chrome." };
    }
    if ((tab.url || "").includes("/login") || (tab.url || "").includes("auth.cautio.ai")) {
      return { ok: false, error: "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome first." };
    }

    const ready = await ensureCautioContentReady(tab.id);
    if (!ready) {
      return { ok: false, error: "Could not connect to ind-1.cautio.ai tab — reload it once and retry." };
    }
    if (!ready.connected) {
      return { ok: false, error: ready.error || "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome first." };
    }

    const prep = await sendTabMessage(tab.id, {
      type: "CAUTIO_SNAPSHOT_PREPARE",
      payload: { channel, maxVehicles, mode },
    });
    if (!prep || prep._commError) {
      return { ok: false, error: "Reload your ind-1.cautio.ai tab once." };
    }
    if (!prep.ok) return prep;
    prepApplied = true;

    let croppedDataUrl = "";
    try {
      const rawDataUrl = await captureTabPngWithRetry(tab.id);
      croppedDataUrl = await cropDataUrlPng(rawDataUrl, prep.crop);
    } catch (capErr) {
      if (mode === "live" && Array.isArray(prep.frames) && prep.frames.length > 0) {
        croppedDataUrl = await buildCompositeFallbackPng(prep.frames, prep.counts, prep.channel || channel);
      }
      if (!croppedDataUrl) {
        throw capErr;
      }
    }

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
    if (prepApplied && tab?.id) {
      await sendTabMessage(tab.id, { type: "CAUTIO_SNAPSHOT_RESTORE" }).catch(() => {});
    }
    doneKeepalive();
    if (callerTab) {
      const freshCaller = await chrome.tabs.get(callerTab.id).catch(() => null);
      if (freshCaller) {
        if (freshCaller.windowId !== undefined && tab && freshCaller.windowId !== tab.windowId) {
          await withTabEditRetry(() => chrome.windows.update(freshCaller.windowId, { focused: true })).catch(() => {});
        }
        await withTabEditRetry(() => chrome.tabs.update(freshCaller.id, { active: true })).catch(() => {});
      }
    }
  }
}

// Direct same-profile message bridge
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;
  localBackoffMs = 3000;
  runBridgeLoop();

  if (msg.type === "LOCAL_API") {
    const doneKeepalive = beginSwKeepalive();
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
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }))
      .finally(doneKeepalive);
    return true;
  }

  if (msg.type === "FETCH_IMAGE_DATA_URL") {
    fetchImageAsDataUrlInBg(msg.url)
      .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "CRM_FETCH") {
    crmFetch(msg.path, msg.method || "GET", msg.body ?? null)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, status: 0, error: err?.message || String(err) }));
    return true;
  }
  if (msg.type === "WA_STATUS") {
    checkWaStatus().then(sendResponse).catch((err) => sendResponse({ connected: false, state: "error", error: err?.message || String(err) }));
    return true;
  }
  if (msg.type === "WA_ANALYSE") {
    analyseWaTab().then(sendResponse).catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (msg.type === "WA_OPEN_TAB") {
    findWhatsAppTab().then(async (tab) => {
      if (tab) {
        await focusWindowAndTab(tab.id);
        sendResponse({ ok: true, focused: true });
      } else {
        await chrome.tabs.create({ url: "https://web.whatsapp.com/", active: true });
        sendResponse({ ok: true, opened: true });
      }
    }).catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (msg.type === "WA_SEND") {
    sendWaViaTab(msg.payload).then(sendResponse).catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  return false;
});
