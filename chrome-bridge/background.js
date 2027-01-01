importScripts("local_api.js", "snapshot-layout.js");

const CRM_BASE = "https://cautio-crm-workforce.vercel.app";
const CAUTIO_BASE = "https://ind-1.cautio.ai";
const LOCAL_BASE = "http://127.0.0.1:8765";
const PEER_ID = `chrome_${Math.random().toString(36).slice(2, 10)}`;

let loopRunning = false;
let localBackoffMs = 3000;
let cachedCrm = { has_crm: false, crm_user: null, checkedAt: 0 };
const INVITE_CACHE_STORAGE_KEY = "cautio_wa_invite_title_cache_v1";
const inviteTitleCache = {};
let inviteTitleCacheLoaded = false;

async function ensureInviteTitleCacheLoaded() {
  if (inviteTitleCacheLoaded) return;
  inviteTitleCacheLoaded = true;
  try {
    const res = await chrome.storage?.local?.get?.(INVITE_CACHE_STORAGE_KEY);
    const saved = res && res[INVITE_CACHE_STORAGE_KEY];
    if (saved && typeof saved === "object") {
      Object.assign(inviteTitleCache, saved);
    }
  } catch {}
}

function persistInviteTitle(code, title) {
  if (!code || !title) return;
  inviteTitleCache[code] = title;
  try {
    chrome.storage?.local?.set?.({ [INVITE_CACHE_STORAGE_KEY]: inviteTitleCache }).catch?.(() => {});
  } catch {}
}

async function prepareWaTabForBackgroundNav(tabId) {
  if (!tabId) return;
  await sendTabMessage(tabId, { type: "WA_PREPARE_NAVIGATE" }).catch(() => {});
  if (chrome.scripting?.executeScript) {
    await chrome.scripting
      .executeScript({ target: { tabId }, world: "MAIN", files: ["wa_unload_guard.js"] })
      .catch(() => {});
    await chrome.scripting
      .executeScript({
        target: { tabId },
        world: "MAIN",
        func: () => {
          window.__cautioSuppressUnload = true;
          try { window.onbeforeunload = null; } catch {}
        },
      })
      .catch(() => {});
  }
}

let swActiveOps = 0;
let swKeepaliveTimer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function beginSwKeepalive() {
  swActiveOps++;
  if (!swKeepaliveTimer) {
    swKeepaliveTimer = setInterval(() => {
      try { chrome.runtime.getPlatformInfo(() => {}); } catch {}
    }, 4000);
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

async function waitForTabComplete(tabId, timeoutMs = 15000, orgId = "") {
  const start = Date.now();
  let latest = null;
  while (Date.now() - start < timeoutMs) {
    latest = await chrome.tabs.get(tabId).catch(() => null);
    if (!latest) return null;
    const arrived = !orgId || cautioTabMatchesOrg(latest.url, orgId) || /\/login|auth\.cautio\.ai/.test(latest.url || "");
    if (latest.status === "complete" && !latest.discarded && arrived &&
        (!orgId || (!latest.pendingUrl && !latest.frozen))) return latest;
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

function contentScriptFiles(file) {
  return file === "cautio_content.js" ? ["offline-snapshot.js", file] : [file];
}

async function wakeAndEnsureTabContent(tab, pingMsg, scriptFile) {
  if (!tab || !tab.id) return { tab: null, ping: null };
  let curTab = await chrome.tabs.get(tab.id).catch(() => tab);
  if (!curTab) return { tab: null, ping: null };

  if (curTab.discarded || curTab.status === "unloaded") {
    if (scriptFile === "wa_content.js" && !curTab.discarded) {
      await prepareWaTabForBackgroundNav(curTab.id);
    }
    await chrome.tabs.reload(curTab.id).catch(() => {});
    curTab = (await waitForTabComplete(curTab.id, 18000)) || curTab;
  } else if (curTab.status === "loading") {
    curTab = (await waitForTabComplete(curTab.id, 12000)) || curTab;
  }

  let ping = await sendTabMessage(curTab.id, pingMsg);
  if (ping && !ping._commError) {
    let expectedVer = null;
    try { expectedVer = chrome?.runtime?.getManifest?.()?.version || null; } catch {}
    if (
      scriptFile === "wa_content.js" &&
      expectedVer &&
      ping.wa_ver !== expectedVer &&
      chrome.scripting?.executeScript
    ) {
      await chrome.scripting.executeScript({ target: { tabId: curTab.id }, files: contentScriptFiles(scriptFile) }).catch(() => {});
      await sleep(80);
      const upgraded = await sendTabMessage(curTab.id, pingMsg);
      if (upgraded && !upgraded._commError) ping = upgraded;
    }
    return { tab: curTab, ping };
  }

  if (chrome.scripting?.executeScript && scriptFile) {
    await chrome.scripting.executeScript({ target: { tabId: curTab.id }, files: contentScriptFiles(scriptFile) }).catch(() => {});
    await sleep(250);
  }

  for (let i = 0; i < 10; i++) {
    ping = await sendTabMessage(curTab.id, pingMsg);
    if (ping && !ping._commError) {
      return { tab: curTab, ping };
    }
    if (i === 3 && chrome.scripting?.executeScript && scriptFile) {
      await chrome.scripting.executeScript({ target: { tabId: curTab.id }, files: contentScriptFiles(scriptFile) }).catch(() => {});
    }
    await sleep(350);
  }
  return { tab: curTab, ping };
}

async function fastTabAction(rawTab, pingMsg, scriptFile, actionMsg, allowWakeCheck = true) {
  if (!rawTab || !rawTab.id) return { tab: null, res: null, woke: false };
  if (allowWakeCheck && !rawTab.discarded && rawTab.status === "complete") {
    const direct = await sendTabMessage(rawTab.id, actionMsg);
    if (direct && !direct._commError) {
      return { tab: rawTab, res: direct, woke: false };
    }
  }
  const ready = await wakeAndEnsureTabContent(rawTab, pingMsg, scriptFile);
  if (!ready.ping || ready.ping._commError) {
    return { tab: ready.tab || rawTab, ping: ready.ping, res: null, woke: true };
  }
  const res = await sendTabMessage((ready.tab || rawTab).id, actionMsg);
  return { tab: ready.tab || rawTab, ping: ready.ping, res, woke: true };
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
          await chrome.scripting.executeScript({ target: { tabId }, files: contentScriptFiles("wa_content.js") }).catch(() => {});
          st = await sendTabMessage(tabId, { type: "WA_CHECK_STATUS" });
        }
        if (st && !st._commError) {
          if (st.connected) return st.wa_ver === chrome.runtime.getManifest().version
            ? {ok:true} : {ok:false,error:"Refresh WhatsApp Web to load the updated bridge."};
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

let waSendInFlight = false;
const WA_SENT_LEDGER_KEY = "cautio_wa_sent_ledger_v1";
const WA_LEDGER_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const WA_PENDING_KEY = "cautio_wa_pending_v1";
const waPending = new Map();
let waLedgerLoaded = false;
const waSentLedger = new Map();
const inFlightWaRequests = new Set();

// Keep repeated captions and group aliases out of the stored send ledger.
// Four independent 32-bit accumulators make a compact, stable lookup key.
function compactWaLedgerKey(value) {
  const s = String(value);
  if (s.startsWith("k2:")) return s;
  let a = 2166136261, b = 5381, c = 0x9e3779b9, d = 0x85ebca6b;
  for (let i = 0; i < s.length; i++) {
    const n = s.charCodeAt(i);
    a = Math.imul(a ^ n, 16777619);
    b = Math.imul(b ^ n, 33);
    c = Math.imul(c ^ n, 0x27d4eb2d);
    d = Math.imul(d ^ n, 0x165667b1);
  }
  return "k2:" + [a, b, c, d].map(n => (n >>> 0).toString(16).padStart(8, "0")).join("");
}
function migrateWaLedgerKey(key) {
  return /^(?:summary|alert|veh|fp|media):/.test(key) ? compactWaLedgerKey(key) : key;
}

function stripWaLedgerText(s) {
  return String(s || "")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function fastWaMediaDigest(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  if (!s.startsWith("data:") && s.length <= 160) return s;
  let h = 2166136261;
  const step = Math.max(1, Math.floor(s.length / 256));
  for (let i = 0; i < s.length; i += step) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `h_${s.length}_${(h >>> 0).toString(36)}_${s.slice(-24)}`;
}

async function ensureWaSentLedgerLoaded() {
  if (waLedgerLoaded) return;
  const res = await chrome.storage.local.get([WA_SENT_LEDGER_KEY, WA_PENDING_KEY]);
  const now = Date.now();
  for (const [k,ts] of Object.entries(res[WA_SENT_LEDGER_KEY] || {})) {
    if (typeof ts === "number" && now - ts < WA_LEDGER_MAX_AGE_MS) {
      const key = migrateWaLedgerKey(k);
      waSentLedger.set(key, Math.max(ts, waSentLedger.get(key) || 0));
    }
  }
  for (const [key, record] of Object.entries(res[WA_PENDING_KEY] || {})) {
    if (record && Number.isFinite(record.at) && Date.now() - record.at < WA_LEDGER_MAX_AGE_MS) {
      const compact = migrateWaLedgerKey(key);
      if (!waPending.has(compact) || waPending.get(compact).at < record.at) waPending.set(compact, record);
    }
  }
  waLedgerLoaded = true;
}

async function persistWaSentLedger() {
  const now = Date.now();
  for (const [k, ts] of waSentLedger.entries()) {
    if (now - ts >= WA_LEDGER_MAX_AGE_MS) waSentLedger.delete(k);
  }
  if (waSentLedger.size > 2000) {
    const sorted = Array.from(waSentLedger.entries()).sort((a, b) => b[1] - a[1]).slice(0, 2000);
    waSentLedger.clear();
    for (const [k, ts] of sorted) waSentLedger.set(k, ts);
  }
  for (const [key, record] of waPending) {
    if (now - record.at >= WA_LEDGER_MAX_AGE_MS) waPending.delete(key);
  }
  await chrome.storage.local.set({
    [WA_SENT_LEDGER_KEY]: Object.fromEntries(waSentLedger),
    [WA_PENDING_KEY]: Object.fromEntries(waPending),
  });
}

function waTargetAliases(payload, extraTitle = "") {
  const set = new Set();
  const add = (v) => {
    const norm = String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (norm) {
      set.add(norm);
      const canon = norm.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "").replace(/\s*([<>:\-\/|&,.;()]+)\s*/g, "$1").trim();
      if (canon) set.add(canon);
    }
  };
  add(extraTitle);
  add(payload?.expected_title);
  add(payload?.group_name);
  add(payload?.group_link);
  add(payload?.client);
  const code = extractInviteCode(payload?.group_link) || extractInviteCode(payload?.group_name);
  if (code) {
    add(`invite:${code.toLowerCase()}`);
    if (inviteTitleCache[code]) add(inviteTitleCache[code]);
  }
  if (set.size === 0) set.add("default");
  return Array.from(set);
}

function getWaLedgerKeys(payload, extraTitle = "") {
  const aliases = waTargetAliases(payload, extraTitle);
  const msg = stripWaLedgerText(payload?.message);
  const alertId = String(payload?.alert_id || "").trim();
  const stageId = String(payload?.stage_id || "").trim();
  const requestId = String(payload?.request_id || "").trim();
  const veh = String(payload?.vehicle_number || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const alertType = stripWaLedgerText(payload?.alert_type || payload?.kind || "");
  const rawMedia = payload?.media_sig || (Array.isArray(payload?.images) ? payload.images[0] : "") || "";
  const mediaDigest = fastWaMediaDigest(rawMedia);

  return {
    requestId,
    stageId,
    summaryKeys: payload?.summary_id ? aliases.map(t => compactWaLedgerKey(`summary:${t}||${payload.summary_id}`)) : [],
    alertKeys: alertId ? aliases.map(t => compactWaLedgerKey(`alert:${t}||${alertId}`)) : [],
    vehKeys: veh && alertType && !payload?.summary_id ? aliases.map(t => compactWaLedgerKey(`veh:${t}||${veh}||${alertType}`)) : [],
    fpKeys: alertId || payload?.summary_id ? [] : aliases.map(t => compactWaLedgerKey(`fp:${t}||${msg}||${mediaDigest}`)),
    mediaKeys: !payload?.summary_id && mediaDigest ? aliases.map(t => compactWaLedgerKey(`media:${t}||${mediaDigest}`)) : [],
  };
}

function checkWaSentDuplicate(payload, { skipInFlightCheck = false } = {}) {
  const action = payload?.action || "send";
  const now = Date.now();
  const keys = getWaLedgerKeys(payload);
  for (const key of [...keys.summaryKeys, ...keys.alertKeys, ...keys.vehKeys, ...keys.fpKeys, ...keys.mediaKeys]) {
    const prior = waPending.get(key);
    if (!prior || now - prior.at >= WA_LEDGER_MAX_AGE_MS) continue;
    if (payload.retry_of && prior.id === payload.retry_of && prior.id !== keys.requestId &&
        (!prior.inflight || now - prior.at > 135000)) continue;
    return {ok:false,sendAttempted:true,request_id:prior.id,error:"An earlier WhatsApp attempt is unconfirmed. Check the group before sending again."};
  }

  if (keys.requestId) {
    if (!skipInFlightCheck && inFlightWaRequests.has(keys.requestId)) {
      return { ok: false, duplicateBlocked: true, busy: true, error: "Guardrail: identical request is already in flight." };
    }
    const reqTs = waSentLedger.get(`req:${keys.requestId}`);
    if (reqTs && now - reqTs < 600000) {
      return { ok: false, duplicateBlocked: true, error: "Guardrail: blocked duplicate WhatsApp request (already processed)." };
    }
  }
  if (action === "confirm" && keys.stageId) {
    const stTs = waSentLedger.get(`stage:${keys.stageId}`);
    if (stTs && now - stTs < WA_LEDGER_MAX_AGE_MS) {
      return { ok: false, duplicateBlocked: true, error: "Guardrail: blocked duplicate WhatsApp confirm for already-sent stage." };
    }
  }
  if (action === "send" || action === "confirm" || action === "stage") {
    for (const ak of [...keys.alertKeys, ...keys.summaryKeys]) {
      const prev = waSentLedger.get(ak);
      if (prev && now - prev < WA_LEDGER_MAX_AGE_MS) {
        return { ok: false, duplicateBlocked: true, error: "This WhatsApp update was already sent." };
      }
    }
    for (const vk of keys.vehKeys) {
      const prev = waSentLedger.get(vk);
      if (prev && now - prev < 3600000) {
        return { ok: false, duplicateBlocked: true, error: "Guardrail: same alert for this vehicle was already sent within the past hour." };
      }
    }
    for (const fk of keys.fpKeys) {
      const prev = waSentLedger.get(fk);
      if (prev && now - prev < 180000) {
        return { ok: false, duplicateBlocked: true, error: "Guardrail: blocked duplicate WhatsApp message (already sent seconds ago)." };
      }
    }
    for (const mk of keys.mediaKeys) {
      const prev = waSentLedger.get(mk);
      if (prev && now - prev < 120000) {
        return { ok: false, duplicateBlocked: true, error: "Guardrail: blocked duplicate WhatsApp image/video (already sent seconds ago)." };
      }
    }
  }
  return null;
}

async function recordWaSentLedger(payload, res) {
  const now = Date.now();
  const keys = getWaLedgerKeys(payload, res?.resolved_title || "");
  if (keys.requestId) waSentLedger.set(`req:${keys.requestId}`, now);
  if ((payload?.action || "send") === "confirm" && keys.stageId) {
    waSentLedger.set(`stage:${keys.stageId}`, now);
  }
  if ((payload?.action || "send") !== "stage") {
    for (const ak of keys.alertKeys) waSentLedger.set(ak, now);
    for (const vk of keys.vehKeys) waSentLedger.set(vk, now);
    for (const sk of keys.summaryKeys) waSentLedger.set(sk, now);
    for (const fk of keys.fpKeys) waSentLedger.set(fk, now);
    for (const mk of keys.mediaKeys) waSentLedger.set(mk, now);
  }
  await persistWaSentLedger();
}

// Save the reservation before handing off to another tab. A worker restart or
// lost response must not turn a possible Send into an automatic second click.
async function dispatchToWaTab(tabId, type, payload) {
  const staging = payload.action === "stage";
  const keys = getWaLedgerKeys(payload);
  const slots = staging ? [] : [...keys.summaryKeys, ...keys.alertKeys, ...keys.vehKeys, ...keys.fpKeys, ...keys.mediaKeys];
  const prior = new Map(slots.map(key => [key,waPending.get(key)]));
  const record = {id:keys.requestId,at:Date.now(),inflight:true};
  if (!staging) {
    for (const key of slots) waPending.set(key,record);
    try { await persistWaSentLedger(); }
    catch (err) {
      for (const [key,old] of prior) old ? waPending.set(key,old) : waPending.delete(key);
      const quota = /quota|bytes|storage full/i.test(String(err?.message || err));
      return {ok:false,error:quota
        ? "Could not save the WhatsApp send guard because Chrome storage is full. No message was sent."
        : "Could not save the WhatsApp send guard in Chrome storage. No message was sent. Reload the bridge and retry."};
    }
  }
  const res = await sendTabMessage(tabId,{type,payload}).catch(() => null);
  const lost = !res || res._commError || typeof res.ok !== "boolean";
  if (staging) return lost ? {ok:false,error:"The WhatsApp preview was not confirmed. Check the draft."} : res;
  const dispatched = res?.dispatched === true && res.request_id === payload.request_id;
  if (lost || (res.ok && ((!dispatched && res.verified !== true) || res.receipt_skipped)) || (!res.ok && res.sendAttempted)) {
    record.inflight = false;
    await persistWaSentLedger().catch(() => {});
    return {ok:false,sendAttempted:true,request_id:keys.requestId,
      error:res?.error || "Lost the WhatsApp response. The post is held to prevent a duplicate."};
  }
  for (const [key,old] of prior) {
    if (!res.ok && old) waPending.set(key,old);
    else waPending.delete(key);
  }
  if (res.ok) await recordWaSentLedger(payload,res).catch(() => {});
  else await persistWaSentLedger().catch(() => {});
  return res;
}

async function sendWaViaTab(payload) {
  const tStart = Date.now();
  const action = payload?.action || "send";
  const reqId = String(payload?.request_id || "").trim();
  if (reqId && inFlightWaRequests.has(reqId)) {
    return { ok: false, duplicateBlocked: true, busy: true, error: "Guardrail: identical request is already in flight." };
  }
  if (waSendInFlight) {
    return { ok: false, busy: true, error: "WhatsApp send already in progress — please wait a moment." };
  }
  // Reserve synchronously BEFORE any await so concurrent calls cannot slip past cold-load awaits.
  waSendInFlight = true;
  if (reqId) inFlightWaRequests.add(reqId);
  const doneKeepalive = beginSwKeepalive();
  const timings = { action, didRetry: false, skipGroupOpen: false, viaInviteUrl: false };
  let tab = null;
  try {
    await ensureInviteTitleCacheLoaded();
    await ensureWaSentLedgerLoaded();

    const dup = checkWaSentDuplicate(payload, { skipInFlightCheck: true });
    if (dup) return dup;

    const rawTab = await findWhatsAppTab();
    if (!rawTab) return { ok: false, error: "WhatsApp Web tab not open in Chrome." };

    if (rawTab.id && rawTab.autoDiscardable !== false) {
      await chrome.tabs.update(rawTab.id, { autoDiscardable: false }).catch(() => {});
    }

    if (action === "confirm") {
      // Never auto-retry WA_CONFIRM_SEND and never steal Chrome focus when confirming.
      const tWake = Date.now();
      const ready = await wakeAndEnsureTabContent(rawTab, { type: "WA_CHECK_STATUS" }, "wa_content.js");
      timings.wakeMs = Date.now() - tWake;
      tab = ready.tab || rawTab;
      if (!ready.ping || ready.ping._commError) {
        return { ok: false, timings: { ...timings, totalMs: Date.now() - tStart }, error: "Could not talk to WhatsApp tab — refresh web.whatsapp.com once." };
      }
      const tExec = Date.now();
      if (ready.ping.wa_ver !== chrome.runtime.getManifest().version) return {ok:false,error:"Refresh WhatsApp Web to load the updated bridge."};
      const res = await dispatchToWaTab(tab.id,"WA_CONFIRM_SEND",payload);
      timings.execMs = Date.now() - tExec;
      timings.totalMs = Date.now() - tStart;
      return { ...res, timings: { ...timings, wa: res.timings || null } };
    }

    const tWake = Date.now();
    const readyTab = await wakeAndEnsureTabContent(rawTab, { type: "WA_CHECK_STATUS" }, "wa_content.js");
    timings.wakeMs = Date.now() - tWake;
    tab = readyTab.tab || rawTab;
    if (!readyTab.ping || readyTab.ping._commError) {
      return { ok: false, timings: { ...timings, totalMs: Date.now() - tStart }, error: "Could not talk to WhatsApp tab — refresh web.whatsapp.com once." };
    }

    const inviteCode = extractInviteCode(payload?.group_link) || extractInviteCode(payload?.group_name);
    if (readyTab.ping.wa_ver !== chrome.runtime.getManifest().version) return {ok:false,error:"Refresh WhatsApp Web to load the updated bridge."};
    let skipGroupOpen = false;
    let pinnedTitle = "";
    let viaInviteUrl = false;

    if (inviteCode) {
      const tCache = Date.now();
      const fast = await sendTabMessage(tab.id, {
        type: "WA_TRY_OPEN_BY_LINK_CACHE",
        payload: {
          invite_code: inviteCode,
          cached_title: inviteTitleCache[inviteCode] || "",
          group_name: payload?.group_name || "",
        },
      });
      timings.tryCacheMs = Date.now() - tCache;
      if (fast?.timings) timings.tryCacheTrace = fast.timings;
      if (fast?.opened && fast.title) {
        pinnedTitle = fast.title;
        skipGroupOpen = true;
        timings.skipGroupOpen = true;
        if (fast.title) persistInviteTitle(inviteCode, fast.title);
      } else {
        const tNav = Date.now();
        await prepareWaTabForBackgroundNav(tab.id);
        const acceptUrl = `https://web.whatsapp.com/accept?code=${encodeURIComponent(inviteCode)}`;
        await withTabEditRetry(() => chrome.tabs.update(tab.id, { url: acceptUrl }));
        timings.acceptNavMs = Date.now() - tNav;
        // Execute completely in the background without stealing tab/window focus.
        const tReady = Date.now();
        const ready = await waitForWaTabReady(tab.id, 45000);
        timings.waitReadyMs = Date.now() - tReady;
        if (!ready.ok) {
          return { ok: false, timings: { ...timings, totalMs: Date.now() - tStart }, error: ready.error };
        }
        viaInviteUrl = true;
        timings.viaInviteUrl = true;
      }
    }

    const execPayload = {
      ...(payload || {}),
      action,
      invite_code: inviteCode,
      skip_group_open: skipGroupOpen,
      pinned_title: pinnedTitle,
      via_invite_url: viaInviteUrl,
    };
    const tExec = Date.now();
    let res = await dispatchToWaTab(tab.id,"WA_EXEC_SEND",execPayload);
    timings.execMs = Date.now() - tExec;

    // Retry once quietly in the background if throttling prevented chat switch before any send/attach
    if (
      !res.ok &&
      !res.duplicateBlocked &&
      !res.busy &&
      !res.sendAttempted &&
      !viaInviteUrl &&
      !skipGroupOpen &&
      /Could not switch WhatsApp chat|WhatsApp group .* not found|search box not found/i.test(String(res.error || ""))
    ) {
      timings.didRetry = true;
      const tRetry = Date.now();
      await sleep(550);
      res = await dispatchToWaTab(tab.id,"WA_EXEC_SEND",execPayload);
      timings.retryMs = Date.now() - tRetry;
    }

    if (res.ok && inviteCode && res.resolved_title) {
      persistInviteTitle(inviteCode, res.resolved_title);
    }
    timings.totalMs = Date.now() - tStart;
    return { ...res, timings: { ...timings, wa: res.timings || null } };
  } finally {
    if (reqId) inFlightWaRequests.delete(reqId);
    waSendInFlight = false;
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
                client: task.client || "",
                alert_id: task.alert_id || null,
                vehicle_number: task.vehicle_number, alert_type: task.alert_type, kind: task.kind,
                stage_id: task.stage_id || "",
                media_sig: task.media_sig || "",
                request_id: task.request_id || task.id || "",
                retry_of: task.retry_of || "",
                summary_id: task.summary_id || "",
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
            body: JSON.stringify({ id: task.id, peer_id: PEER_ID, result }),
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
    { urls: ["https://web.whatsapp.com/*"], file: "wa_unload_guard.js", world: "MAIN" },
    { urls: ["https://web.whatsapp.com/*"], file: "wa_content.js" },
  ];
  for (const g of groups) {
    const tabs = await chrome.tabs.query({ url: g.urls }).catch(() => []);
    for (const t of tabs) {
      if (t.id && !t.discarded && t.status !== "unloaded") {
        await chrome.scripting
          .executeScript({
            target: { tabId: t.id },
            ...(g.world ? { world: g.world } : {}),
            files: contentScriptFiles(g.file),
          })
          .catch(() => {});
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
  } else {
    if (tab.frozen || tab.discarded || tab.status === "unloaded") {
      await chrome.tabs.reload(tab.id).catch(() => {});
      tab = (await waitForTabComplete(tab.id, 18000)) || tab;
    }
    const isSame = targetUrl && (orgId ? cautioTabMatchesOrg(tab.url, orgId) : tab.url === targetUrl);
    if (targetUrl && !isSame) {
      tab = await withTabEditRetry(() => chrome.tabs.update(tab.id, { url: targetUrl, ...(activate ? { active: true } : {}) }));
    } else if (activate) {
      await withTabEditRetry(() => chrome.tabs.update(tab.id, { active: true }));
    }
  }
  if (activate && tab?.id) {
    tab = (await focusWindowAndTab(tab.id)) || tab;
  }
  if (tab?.id) {
    tab = (await waitForTabComplete(tab.id, 15000, orgId)) || tab;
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

async function crmLoginWithCreds(empId = "", password = "", force = false) {
  if (!force) {
    const me = await crmFetch("/api/auth/me", "GET", null, 8000);
    if (me.ok && me.data?.user) {
      return { ok: true, status: "already_connected", connected: true, user: me.data.user };
    }
  }
  const cleanId = String(empId || "").trim();
  const cleanPass = String(password || "");
  if (!cleanId || !cleanPass) {
    return { ok: false, status: "missing_credentials", connected: false, error: "CRM credentials not saved." };
  }
  const res = await crmFetch("/api/auth/login", "POST", { empId: cleanId, password: cleanPass }, 15000);
  if (!res.ok) {
    return { ok: false, status: "failed", connected: false, error: res.data?.error || res.error || `CRM login failed (${res.status})` };
  }
  const me2 = await crmFetch("/api/auth/me", "GET", null, 8000);
  if (me2.ok && me2.data?.user) {
    return { ok: true, status: "logged_in", connected: true, user: me2.data.user };
  }
  return {
    ok: Boolean(res.data?.user),
    status: res.data?.user ? "logged_in" : "failed",
    connected: Boolean(res.data?.user),
    user: res.data?.user || null,
    error: res.data?.error || "CRM login completed but session cookie was not persisted.",
  };
}

async function cautioLoginWithCreds(username = "", password = "", force = false) {
  if (!force) {
    const cur = await getCautioStatus();
    if (cur?.connected) {
      return { ok: true, status: "already_connected", ...cur };
    }
  }
  const u = String(username || "").trim();
  const p = String(password || "");
  if (!u || !p) {
    return { ok: false, status: "missing_credentials", connected: false, error: "Cautio AI credentials not saved." };
  }

  let tab = await findCautioTab();
  if (!tab) {
    const authTabs = await chrome.tabs.query({ url: "https://auth.cautio.ai/*" }).catch(() => []);
    tab = authTabs?.[0] || null;
  }
  if (!tab) {
    tab = await chrome.tabs.create({ url: `${CAUTIO_BASE}/login`, active: false });
  } else {
    const curUrl = tab.url || "";
    if (!curUrl.includes("/login") && !curUrl.includes("auth.cautio.ai")) {
      await withTabEditRetry(() => chrome.tabs.update(tab.id, { url: `${CAUTIO_BASE}/login` }));
    } else if (tab.discarded || tab.status === "unloaded") {
      await chrome.tabs.reload(tab.id).catch(() => {});
    }
  }

  const tabId = tab.id;
  let clickedLoginAt = 0;
  let submittedKeycloak = false;
  const deadline = Date.now() + 28000;

  while (Date.now() < deadline) {
    const t = await waitForTabComplete(tabId, 8000);
    if (!t) return { ok: false, status: "failed", connected: false, error: "Cautio tab was closed." };
    const url = t.url || "";

    if (url.startsWith(CAUTIO_BASE) && !url.includes("/login") && !url.includes("/auth")) {
      const ready = await ensureCautioContentReady(tabId);
      if (ready?.connected) {
        return { ok: true, status: "logged_in", ...ready };
      }
    }

    if (url.startsWith(`${CAUTIO_BASE}/login`) && (Date.now() - clickedLoginAt > 3500) && chrome.scripting?.executeScript) {
      const clickRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const btns = Array.from(document.querySelectorAll("button, a[role='button'], input[type='submit']"));
          const match = btns.find((el) => /sign\s*in|log\s*in|continue/i.test((el.textContent || el.value || "").trim()))
            || document.querySelector("button[type='submit'], button");
          if (match) match.click();
          return Boolean(match);
        },
      }).catch(() => null);
      if (clickRes?.[0]?.result) clickedLoginAt = Date.now();
    } else if (url.includes("auth.cautio.ai") && chrome.scripting?.executeScript) {
      const kcState = await chrome.scripting.executeScript({
        target: { tabId },
        args: [u, p, submittedKeycloak],
        func: (userVal, passVal, alreadySubmitted) => {
          const errEl = document.querySelector(".alert-error, #input-error, .kc-feedback-text, .pf-m-error");
          const errTxt = (errEl?.textContent || "").trim();
          if (alreadySubmitted && errTxt) {
            return { error: errTxt };
          }
          if (alreadySubmitted) return { waiting: true };
          const userInput = document.querySelector("#username, input[name='username'], input[type='email']");
          const passInput = document.querySelector("#password, input[name='password'], input[type='password']");
          const submitBtn = document.querySelector("#kc-login, button[type='submit'], input[type='submit']");
          if (!userInput || !passInput || !submitBtn) return { loading: true };
          const setVal = (el, val) => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          };
          setVal(userInput, userVal);
          setVal(passInput, passVal);
          submitBtn.click();
          return { submitted: true };
        },
      }).catch(() => null);

      const res = kcState?.[0]?.result;
      if (res?.error) {
        return { ok: false, status: "failed", connected: false, error: res.error };
      }
      if (res?.submitted) submittedKeycloak = true;
    }

    await sleep(650);
  }

  const finalSt = await getCautioStatus();
  if (finalSt?.connected) return { ok: true, status: "logged_in", ...finalSt };
  return { ok: false, status: "failed", connected: false, error: finalSt?.error || "Timed out waiting for Cautio AI login." };
}

async function autoLoginPlatforms(payload = {}) {
  const crmCreds = payload?.crm || {};
  const cautioCreds = payload?.cautio || {};
  const [crmRes, cautioRes] = await Promise.all([
    crmLoginWithCreds(crmCreds.empId, crmCreds.password, false).catch((err) => ({ ok: false, status: "failed", connected: false, error: err?.message || String(err) })),
    cautioLoginWithCreds(cautioCreds.username, cautioCreds.password, false).catch((err) => ({ ok: false, status: "failed", connected: false, error: err?.message || String(err) })),
  ]);
  return { ok: true, crm: crmRes, cautio: cautioRes };
}

async function cautioBatch(calls) {
  const tab = await findCautioTab();
  if (!tab) {
    return calls.map(() => ({ ok: false, status: 401, error: "Open & log into https://ind-1.cautio.ai in Chrome first." }));
  }
  if ((tab.url || "").includes("/login") || (tab.url || "").includes("auth.cautio.ai")) {
    return calls.map(() => ({ ok: false, status: 401, error: "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome." }));
  }
  const fast = await fastTabAction(tab, { type: "CAUTIO_CHECK_STATUS" }, "cautio_content.js", {
    type: "CAUTIO_API_BATCH",
    calls,
  });
  if (fast.woke && (!fast.ping || fast.ping._commError)) {
    return calls.map(() => ({ ok: false, status: 500, error: "Reload your ind-1.cautio.ai tab once." }));
  }
  if (fast.woke && fast.ping && !fast.ping.connected) {
    return calls.map(() => ({ ok: false, status: 401, error: fast.ping.error || "Cautio AI login required — log into ind-1.cautio.ai tab." }));
  }
  const res = fast.res;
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

async function decodeImageBitmap(dataUrl) {
  const r = await fetch(dataUrl);
  return createImageBitmap(await r.blob());
}

async function buildCautioCompositePng(sidePanelDataUrl, items, counts, channel, panel) {
  if (!items?.length || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    return "";
  }
  let sideBmp = null;
  try {
    if (sidePanelDataUrl) {
      sideBmp = await decodeImageBitmap(sidePanelDataUrl).catch(() => null);
    }
    const canvas = await SnapshotLayout.render(
      new OffscreenCanvas(1, 1), sideBmp, items, counts, channel, decodeImageBitmap, panel
    );
    const outBlob = await canvas.convertToBlob({ type: "image/png" });
    const buf = new Uint8Array(await outBlob.arrayBuffer());
    return `data:image/png;base64,${uint8ToBase64(buf)}`;
  } catch {
    return "";
  } finally {
    try { if (sideBmp) sideBmp.close(); } catch {}
  }
}

async function buildCompositeFallbackPng(frames, counts, channel) {
  const items = (frames || []).map((fr) => ({
    vehicle_number: fr.plate || fr.vehicle_number || "Vehicle",
    channel: fr.channel || channel || "CAM",
    image_url: fr.dataUrl || fr.image_url || "",
  }));
  return buildCautioCompositePng("", items, counts, channel);
}

async function proxyToLocalBackend(path, method = "GET", body = null) {
  const ctrl = new AbortController();
  const cleanPath = String(path || "");
  const timeoutMs = cleanPath === "/api/health"
    ? 5000
    : (cleanPath.startsWith("/api/client/snapshots") && !cleanPath.includes("/status"))
      ? 180000
      : cleanPath.startsWith("/api/whatsapp/send")
        ? 125000
        : 60000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const m = String(method || "GET").toUpperCase();
    const opts = { method: m, cache: "no-store", headers: {}, signal: ctrl.signal };
    if (m !== "GET" && m !== "HEAD" && body !== null && body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = typeof body === "string" ? body : JSON.stringify(body);
    }
    const resp = await fetch(`${LOCAL_BASE}${cleanPath}`, opts);
    const data = await resp.json().catch(() => ({ ok: false, error: `Backend HTTP ${resp.status}`,
      sendAttempted:cleanPath.startsWith("/api/whatsapp/") && body?.action !== "stage" }));
    if (resp.status >= 500 && cleanPath.startsWith("/api/whatsapp/") && body?.action !== "stage") {
      return {ok:false,sendAttempted:true,error:"The WhatsApp result is unknown. Check the group."};
    }
    if (!resp.ok && data && data.ok === undefined) {
      return { ok: false, error: data.error || `Backend HTTP ${resp.status}`, ...data };
    }
    return data;
  } catch (err) {
    return { _proxyUnreachable: true, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImageAsDataUrlInBg(url, cache = "default") {
  if (!url) return "";
  if (String(url).startsWith("data:")) return url;
  const isVidUrl = /\.(mp4|webm|mov|m4v|3gp)(\?|#|$)/i.test(String(url));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), isVidUrl ? 60000 : 20000);
  try {
    const resp = await fetch(url, { signal: ctrl.signal, cache });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching media`);
    const rawCt = (resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    let mime = rawCt;
    if (!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") {
      const low = String(url).toLowerCase().split("?")[0].split("#")[0];
      if (low.endsWith(".webm")) mime = "video/webm";
      else if (low.endsWith(".mov")) mime = "video/quicktime";
      else if (low.endsWith(".mp4") || low.endsWith(".m4v")) mime = "video/mp4";
      else if (low.endsWith(".png")) mime = "image/png";
      else if (low.endsWith(".webp")) mime = "image/webp";
      else mime = "image/jpeg";
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    return `data:${mime};base64,${uint8ToBase64(buf)}`;
  } finally {
    clearTimeout(timer);
  }
}

const snapshotJobs = new Map();

// Chrome can leave a message port open indefinitely in a frozen tab. Bound
// each step independently so large fleets can continue while making progress.
async function snapshotStep(task, ms, fallback) {
  let timer;
  try {
    return await Promise.race([task, new Promise(resolve => {
      timer = setTimeout(() => resolve(fallback), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function pruneOldSnapshotJobs() {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, j] of snapshotJobs.entries()) {
    if (j.updatedAt < cutoff && j.status !== "running") snapshotJobs.delete(id);
  }
}

function resolveBatchFrames(opened) {
  const out = [];
  for (const o of opened || []) {
    const dataUrl = o.dataUrl || "";
    if (dataUrl && dataUrl.length > 300) {
      out.push({
        plate: o.plate,
        channel: o.channel,
        playback: o.playback,
        dataUrl,
      });
    }
  }
  return out;
}

function normalizeSnapKey(val) {
  return String(val || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function channelAliasGroup(name) {
  const n = normalizeSnapKey(name);
  if (!n) return "";
  if (/(ADAS|FRONT|ROAD)/.test(n)) return "FRONT";
  if (/(DMS|DRIVER)/.test(n)) return "DRIVER";
  if (/(PASSENGER|CABIN|INTERNAL|INTERIOR)/.test(n)) return "PASSENGER";
  if (/(REAR|BACK|EXTERNAL|EXTERIOR)/.test(n)) return "REAR";
  return n;
}

function matchSnapshotTargetDevice(vehicles, target) {
  const targetPlate = normalizeSnapKey(target?.plate);
  if (!targetPlate || /^(UNKNOWN|VEHICLE)$/.test(targetPlate)) return null;
  const vehMatches = (vehicles || []).filter((v) => {
    const p = v?.license?.plate_number || v?.plate_number || "";
    return normalizeSnapKey(p) === targetPlate;
  });
  if (vehMatches.length !== 1) return null;

  const veh = vehMatches[0];
  const allChannels = [];
  for (const dev of veh.devices || []) {
    if (!dev?.id || !/^[\w-]+$/.test(dev.id)) continue;
    const rawChans = dev.channels || dev.details?.dashcam?.channels || [];
    for (const ch of rawChans) {
      if (ch && ch.enabled === false) continue;
      if (!/^\d+$/.test(String(ch?.index))) continue;
      allChannels.push({
        devId: dev.id,
        chIdx: ch.index,
        chName: String(ch.name || ch.alias_name || `Ch ${ch.index}`).trim(),
      });
    }
  }
  if (!allChannels.length) return null;

  const wantedCh = normalizeSnapKey(target?.channel);
  const exact = allChannels.filter(
    (c) => normalizeSnapKey(c.chName) === wantedCh || normalizeSnapKey(`CH${c.chIdx}`) === wantedCh
  );
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;

  const wantedGroup = channelAliasGroup(target?.channel);
  if (wantedGroup) {
    const byGroup = allChannels.filter((c) => channelAliasGroup(c.chName) === wantedGroup);
    if (byGroup.length === 1) return byGroup[0];
    if (byGroup.length > 1) return null;
  }

  return null;
}

async function fetchDeviceFallbackSnapshots(cleanId, missingTargets, passedVehicles, diag, job, onFrame) {
  if (!missingTargets?.length) return [];
  const request = calls => {
    const pending = cautioBatch(calls);
    return job ? Promise.race([pending, job.interrupted.then(() => [])]) : pending;
  };
  let vehicles = Array.isArray(passedVehicles) && passedVehicles.length ? passedVehicles : [];
  if (!vehicles.length) {
    for (const entityType of [0, 1]) {
      if (job?.cancelled || job?.stopEarly) return [];
      const [res] = await snapshotStep(request([
        {
          method: "GET",
          path: `/v2/organisations/${cleanId}/vehicles`,
          params: { entity_type: entityType, limit: 1000, page: 1, is_linked: "true", organisations: `${cleanId}:0` },
        },
      ]), 45000, [{ ok:false, signingFailed:true, error:"Cautio device lookup timed out." }]);
      if (res?.signingFailed || [401,403].includes(res?.status)) {
        diag.deviceError = res.error || "Check your Cautio login.";
        return [];
      }
      const items = res?.ok ? (res.data?.data?.items || []) : [];
      if (items.length) {
        vehicles = items;
        break;
      }
    }
  }
  if (!vehicles.length) { diag.deviceError = "No device records available."; return []; }

  const matched = [];
  for (const t of missingTargets) {
    const devCh = matchSnapshotTargetDevice(vehicles, t);
    if (devCh) matched.push({ target: t, devCh });
  }
  if (!matched.length) { diag.deviceError = "No matching camera channel in the linked device records."; return []; }
  if (job?.cancelled || job?.stopEarly) return [];

  const apiCalls = matched.map(({ devCh }) => ({
    method: "POST",
    path: `/v2/organisations/${cleanId}/devices/${devCh.devId}/snapshot`,
    params: { channel_id: devCh.chIdx, num_shots: 1, resolution: 2, quality: 1, purpose: "snapshot" },
  }));
  const out = [];
  async function decodeStill(r, i) {
    if (!r?.ok) {
      diag.deviceError = r?.status ? `Device snapshot request returned HTTP ${r.status}.` : "Device snapshot request failed.";
      return;
    }
    const body = r.data || {};
    const payload = (body.data && typeof body.data === "object" && !Array.isArray(body.data)) ? body.data : body;
    const first = Array.isArray(payload.images) ? payload.images[0] : null;
    const imgUrl = payload.image_url || payload.url || payload.snapshot_url || (typeof first === "string" ? first : first?.image_url || first?.url);
    const rawB64 = payload.image || payload.base64 || first?.image || first?.base64;
    let dataUrl = "";
    if (typeof imgUrl === "string" && (imgUrl.startsWith("https://") || imgUrl.startsWith("data:image/"))) {
      dataUrl = await fetchImageAsDataUrlInBg(imgUrl, "no-store").catch(() => "");
    } else if (rawB64) {
      dataUrl = String(rawB64).startsWith("data:") ? String(rawB64) : `data:image/jpeg;base64,${String(rawB64).replace(/^.*,/, "")}`;
    }
    // A queued request, HTML error page or invalid base64 is not a live image.
    const bitmap = dataUrl.startsWith("data:image/") ? await decodeImageBitmap(dataUrl).catch(() => null) : null;
    const valid = bitmap && bitmap.width >= 120 && bitmap.height >= 75;
    bitmap?.close();
    if (!valid) {
      diag.deviceError = dataUrl ? "Device returned an unreadable image." : "Device returned no image.";
    } else {
      const frame = {
        plate: matched[i].target.plate,
        channel: matched[i].target.channel,
        dataUrl,
      };
      if (job?.cancelled || job?.stopEarly) return;
      out.push(frame);
      onFrame?.(frame);
    }
  }
  for (let i = 0; i < apiCalls.length; i += 4) {
    if (job?.cancelled || job?.stopEarly) break;
    const chunk = apiCalls.slice(i, i + 4);
    const response = await snapshotStep(request(chunk), 45000, null);
    if (job?.cancelled || job?.stopEarly) break;
    if (!response) {
      diag.deviceError = "Cautio device snapshots timed out. Check Live Tracking before retrying.";
      break;
    }
    await Promise.all(chunk.map((_, j) => decodeStill(response[j], i + j)));
    const failed = response.find(r => r?.signingFailed || r?.status === 401);
    if (failed) {
      diag.deviceError = failed.error || "Check your Cautio login.";
      break;
    }
  }
  return out;
}

function mergeBatchDiag(acc, d) {
  if (!d) return;
  acc.batches++;
  acc.clicked += d.clicked || 0;
  acc.clearBtnFound = acc.clearBtnFound || !!d.clearBtnFound;
  acc.mediaFound = Math.max(acc.mediaFound, d.mediaFound || 0);
  acc.readyVideosFound = Math.max(acc.readyVideosFound, d.readyVideosFound || 0);
  acc.liveTracksFound = Math.max(acc.liveTracksFound, d.liveTracksFound || 0);
  acc.unmatchedTiles += d.unmatchedTiles || 0;
  acc.connectingBlocked += d.connectingBlocked || 0;
  acc.blankFramesSkipped += d.blankFramesSkipped || 0;
  acc.taintedBlocked += d.taintedBlocked || 0;
}

function buildSnapshotZeroError(totalTargets, diag) {
  if (diag.taintedBlocked > 0) return "The video played but the browser blocked frame readback.";
  if (diag.clicked === 0) {
    return `Could not open camera controls in Cautio Vehicle Status list (0/${totalTargets} camera pills clicked).`;
  }
  if (diag.mediaFound === 0 && diag.connectingBlocked > 0) {
    return `Blocked: 0/${totalTargets} camera(s) came online — all streams stayed Connecting.`;
  }
  if (diag.mediaFound === 0) {
    return `No video/canvas player mounted for ${totalTargets} camera(s). Check playback in Cautio Live Tracking and retry.`;
  }
  if (diag.connectingBlocked > 0 && diag.readyVideosFound === 0 && diag.liveTracksFound === 0) {
    return `Blocked: 0/${totalTargets} camera(s) came online — all streams stayed Connecting.`;
  }
  if (diag.readyVideosFound === 0 && diag.liveTracksFound === 0) {
    return `Opened ${diag.mediaFound} player(s) for ${totalTargets} camera(s), but video streams stalled before decoding. Check playback in Cautio Live Tracking and retry.`;
  }
  if (diag.unmatchedTiles > 0) return "Could not match the open players to the requested vehicle and camera labels.";
  if (diag.connectingBlocked > 0) return "Camera players opened but still showed a loading or offline indicator.";
  if (diag.blankFramesSkipped > 0) {
    return `Opened ${diag.mediaFound} player(s) for ${totalTargets} camera(s), but only blank frames were painted. Check playback in Cautio Live Tracking and retry.`;
  }
  return `No live frames captured from ${totalTargets} camera(s). Check playback in Cautio Live Tracking and retry.`;
}

async function setCautioTabVisibilityOverride(tabId, enabled) {
  if (!tabId || !chrome.scripting?.executeScript) return;
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [Boolean(enabled)],
    func: (enable) => {
      if (enable) {
        if (window.__cautioRestoreVisibility || !document.hidden) return;
        const keys = ["hidden", "visibilityState", "hasFocus"];
        const previous = keys.map(key => Object.getOwnPropertyDescriptor(document, key));
        window.__cautioRestoreVisibility = () => {
          keys.forEach((key, i) => {
            if (previous[i]) Object.defineProperty(document, key, previous[i]);
            else delete document[key];
          });
          delete window.__cautioRestoreVisibility;
        };
        Object.defineProperties(document, {
          hidden: { configurable: true, value: false },
          visibilityState: { configurable: true, value: "visible" },
          hasFocus: { configurable: true, value: () => true },
        });
      } else {
        if (!window.__cautioRestoreVisibility) return;
        window.__cautioRestoreVisibility();
      }
      document.dispatchEvent(new Event("visibilitychange"));
    },
  }).catch(() => {});
}

async function executeSnapshotScanCore({ orgId, channel = "ADAS", maxVehicles = "all", callerTabId = null, mode = "live", vehicles = [], organisation = "", job = null }) {
  const cleanId = String(orgId || "").split(":")[0].trim();
  const targetUrl = `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking?orgs=${encodeURIComponent(cleanId)}:0`;
  let restoreDiscardable = false;
  let liveScan = false;
  const doneKeepalive = beginSwKeepalive();

  const updateJob = (patch) => {
    if (!job) return;
    Object.assign(job, patch, { updatedAt: Date.now() });
  };

  let tab = null;
  try {
    updateJob({ progress: { phase: "opening", message: "Scanning Cautio AI quietly in background tab (no tab switch)...", captured_count: 0, scanned_count: 0, total_targets: 0 } });
    tab = await ensureCautioTab(targetUrl, cleanId, false);
    if (!tab || !tab.id) {
      return { ok: false, error: "Could not open ind-1.cautio.ai tab in Chrome." };
    }
    if ((tab.url || "").includes("/login") || (tab.url || "").includes("auth.cautio.ai")) {
      return { ok: false, error: "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome first." };
    }

    if (job?.cancelled) return { ok:false, cancelled:true };
    if (!cautioTabMatchesOrg(tab.url, cleanId) || tab.pendingUrl) {
      return {ok:false, error:"Live Tracking did not open the requested organisation. Refresh Cautio and retry."};
    }
    const ready = await snapshotStep(ensureCautioContentReady(tab.id), 22000, null);
    if (!ready) {
      return { ok: false, error: "Could not connect to ind-1.cautio.ai tab — reload it once and retry." };
    }
    if (!ready.connected) {
      return { ok: false, error: ready.error || "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome first." };
    }

    if (job?.cancelled) return { ok:false, cancelled:true };
    updateJob({ progress: { phase: "scanning", message: mode === "live" ? "Scanning active vehicles…" : "Collecting offline vehicles…", captured_count: 0, scanned_count: 0, total_targets: 0 } });
    const setup = await snapshotStep(sendTabMessage(tab.id, {
      type: "CAUTIO_SCAN_LIVE_SETUP",
      payload: { channel, maxVehicles, mode, organisation, orgId: cleanId },
    }), mode === "live" ? 45000 : 120000, {
      ok:false, error:"Vehicle Status stopped responding. Refresh Cautio Live Tracking and retry.",
    });
    if (!setup || setup._commError) {
      return { ok: false, error: "Reload your ind-1.cautio.ai tab once." };
    }
    if (!setup.ok) return setup;

    if (setup.mode === "offline" || setup.mode === "offline_list") {
      // Never activate Cautio or capture the user's foreground tab for offline reports.
      const imgUrl = setup.panelPng;
      if (!imgUrl?.startsWith("data:image/png;base64,")) {
        return { ok: false, error: "Vehicle Status image unavailable. Refresh the Cautio tab and retry." };
      }
      if (!Number.isInteger(setup.offline_count) || setup.offline_count !== setup.counts?.offline) {
        return { ok: false, error: "Could not verify the full offline list. Refresh the Cautio tab and retry." };
      }
      const capturedAt = new Date().toLocaleTimeString();
      return {
        ok: true,
        source: "chrome_offline_status",
        counts: setup.counts || null,
        composite: {
          mode: setup.mode,
          channel: "OFFLINE",
          offline_count: setup.offline_count,
          loaded_count: 0,
          total_opened: 0,
          attempted_count: 0,
          has_connecting: false,
          captured_at: capturedAt,
          counts: setup.counts || null,
          image_url: imgUrl,
        },
        items: [],
      };
    }

    if (job?.cancelled) return { ok: false, cancelled: true, error: "Snapshot scan cancelled." };

    liveScan = true;
    if (tab.autoDiscardable === true) {
      restoreDiscardable = !!(await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => null));
    }
    await snapshotStep(setCautioTabVisibilityOverride(tab.id, true), 2500);

    const targets = setup.targets || [];
    const totalTargets = targets.length;
    const preferred = String(channel || "ADAS").trim().toUpperCase();
    const batchSize = 4;
    const pendingFresh = [...targets];
    const retryLastQueue = [];
    const capturedMap = new Map();
    const diagSummary = {
      batches: 0,
      clicked: 0,
      clearBtnFound: false,
      mediaFound: 0,
      readyVideosFound: 0,
      liveTracksFound: 0,
      unmatchedTiles: 0,
      connectingBlocked: 0,
      blankFramesSkipped: 0,
      taintedBlocked: 0,
    };
    let batchNum = 0;
    let retryError = "";
    let playerStalled = false;

    const interrupted = () => job?.cancelled || job?.stopEarly;
    const waitFor = task => job ? Promise.race([task, job.interrupted]) : task;
    const accept = frame => {
      const key = frame.plate + "__" + frame.channel;
      if (interrupted() || capturedMap.has(key)) return;
      capturedMap.set(key, frame);
      if (job) {
        job.frames.push(frame);
        updateJob({ progress: {
          ...job.progress, captured_count: capturedMap.size,
          message: `Captured ${capturedMap.size} of ${totalTargets} cameras…`,
        } });
      }
    };

    async function captureBatch(batch, retry) {
      const batchId = (job?.id || crypto.randomUUID()) + ":" + (++batchNum);
      const current = new Set(batch.map(t => t.plate + "__" + t.channel));
      const receive = opened => {
        for (const frame of resolveBatchFrames(opened)) {
          if (current.has(frame.plate + "__" + frame.channel)) accept(frame);
        }
      };
      if (job) {
        job.activeBatch = { tabId: tab.id, batchId, receive };
        updateJob({ progress: {
          phase: retry ? "retrying_last" : "capturing", batch_num: batchNum,
          captured_count: capturedMap.size, scanned_count: totalTargets - pendingFresh.length,
          total_targets: totalTargets,
          message: `${retry ? "Retrying" : "Opening"} ${batch.length} cameras · ${capturedMap.size} of ${totalTargets} captured…`,
        } });
      }
      const waitMs = retry ? 11000 : 14000;
      const result = await snapshotStep(waitFor(sendTabMessage(tab.id, {
        type: "CAUTIO_OPEN_BATCH",
        payload: { jobId: job?.id, batchId, orgId: cleanId, targets: batch, waitMs, allowCrop: false },
      })), waitMs + 10000, { timedOut:true });
      if (job) job.activeBatch = null;
      if (interrupted()) return;
      if (result?.orgChanged) {
        playerStalled = true;
        retryError = result.error;
        return;
      }
      if (result?.timedOut || result?._commError || !result) {
        playerStalled = true;
        retryError = "Cautio Live Tracking stopped responding. Refresh the Cautio tab and retry.";
        sendTabMessage(tab.id, { type:"CAUTIO_STOP_BATCH", batchId });
        return;
      }
      if (result.ok) {
        mergeBatchDiag(diagSummary, result.diag);
        receive(result.opened);
      } else {
        retryError = result?.error || "Chrome Bridge lost contact with Cautio Live Tracking. Refresh the Cautio tab and retry.";
      }
      if (!retry) {
        retryLastQueue.push(...batch.filter(t => !capturedMap.has(t.plate + "__" + t.channel)));
      }
      // The content script clears players before the next batch. Avoid a
      // second round trip (and a second wait) for the same cleanup.
    }

    while (pendingFresh.length && !playerStalled && !interrupted()) {
      await captureBatch(pendingFresh.splice(0, batchSize), false);
    }
    while (retryLastQueue.length && !playerStalled && !interrupted()) {
      await captureBatch(retryLastQueue.splice(0, 2), true);
    }

    const stillMissing = targets.filter(t => !capturedMap.has(t.plate + "__" + t.channel));
    if (stillMissing.length && !playerStalled && !interrupted()) {
      await snapshotStep(waitFor(sendTabMessage(tab.id, {type:"CAUTIO_CLEAR_VIDEOS"})), 350);
      updateJob({ progress: {
        phase: "device_fallback", captured_count: capturedMap.size,
        scanned_count: totalTargets, total_targets: totalTargets,
        message: `Requesting device snapshots for ${stillMissing.length} cameras…`,
      } });
      await waitFor(fetchDeviceFallbackSnapshots(cleanId, stillMissing, vehicles, diagSummary, job, accept)
        .catch(() => { diagSummary.deviceError = "Device snapshot request failed."; }));
    }

    if (job?.cancelled) {
      return { ok: false, cancelled: true, error: "Snapshot scan cancelled." };
    }

    const orderedFrames = [];
    const seenKeys = new Set();
    for (const t of targets) {
      const k = `${t.plate}__${t.channel}`;
      if (capturedMap.has(k) && !seenKeys.has(k)) {
        seenKeys.add(k);
        orderedFrames.push(capturedMap.get(k));
      }
    }
    for (const [k, fr] of capturedMap.entries()) {
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        orderedFrames.push(fr);
      }
    }

    if (!orderedFrames.length) {
      const errMsg = buildSnapshotZeroError(totalTargets, diagSummary);
      const isConn = /Connecting/i.test(errMsg);
      return {
        ok: false,
        reason: isConn ? "cameras_still_connecting" : "no_live_frames",
        diag: diagSummary,
        error: [retryError || errMsg, diagSummary.deviceError].filter(Boolean).join(" "),
      };
    }

    updateJob({ progress: { phase: "stitching", captured_count: orderedFrames.length, scanned_count: totalTargets - pendingFresh.length, total_targets: totalTargets, message: `Building snapshot from ${orderedFrames.length} cameras…` } });
    const layout = SnapshotLayout.geometry(orderedFrames.length, true);
    const panel = setup.cards?.length ? { cards: setup.cards, organisation } : null;
    // A structured panel can be rendered without waiting for the tab.
    const sidebar = panel || job?.stopEarly || playerStalled ? null : await snapshotStep(sendTabMessage(tab.id, {
      type: "CAUTIO_HIGHLIGHT_PILLS",
      payload: {
        frames: orderedFrames.map(({ plate, channel }) => ({ plate, channel })),
        panelHeight: layout.height,
        panelWidth: layout.sideW,
      },
    }), 3000, null);
    const sidePanelDataUrl = sidebar?.panelPng || "";
    const capturedAt = new Date().toLocaleTimeString();
    const items = orderedFrames.map((fr, idx) => ({
      id: `feed_${idx + 1}_${fr.plate}_${fr.channel}`,
      vehicle_number: fr.plate || `Vehicle ${idx + 1}`,
      channel: fr.channel || preferred,
      image_url: fr.dataUrl,
      playback: fr.playback,
      captured_at: capturedAt,
    }));

    const compositeUrl = await snapshotStep(buildCautioCompositePng(sidePanelDataUrl, items, setup.counts, preferred, panel), 25000, "");
    if (!compositeUrl) {
      return { ok: false, error: "Could not assemble the captured feeds. Try capturing fewer vehicles." };
    }

    return {
      ok: true,
      source: "chrome_capture",
      stopped_early: !!job?.stopEarly,
      counts: setup.counts || null,
      side_panel_image: sidePanelDataUrl,
      side_panel_model: panel,
      composite: {
        mode: "live",
        channel: preferred,
        loaded_count: items.length,
        total_opened: items.length,
        attempted_count: totalTargets,
        has_connecting: false,
        captured_at: capturedAt,
        counts: setup.counts || null,
        image_url: compositeUrl,
      },
      items,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    if (tab?.id) {
      if (liveScan) await snapshotStep(setCautioTabVisibilityOverride(tab.id, false).catch(() => {}), 1500);
      if (restoreDiscardable) await chrome.tabs.update(tab.id, { autoDiscardable: true }).catch(() => {});
      if (liveScan) await snapshotStep(sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }), 350);
    }
    doneKeepalive();
  }
}

function startSnapshotJob(orgId, channel = "ADAS", maxVehicles = "all", callerTabId = null, mode = "live", vehicles = [], organisation = "") {
  pruneOldSnapshotJobs();
  const jobId = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const job = {
    id: jobId,
    frames: [],
    status: "running",
    cancelled: false,
    stopEarly: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    progress: { phase: "starting", message: "Starting live camera scan...", captured_count: 0, scanned_count: 0, total_targets: 0 },
    result: null,
  };
  job.interrupted = new Promise(resolve => { job.interrupt = resolve; });
  snapshotJobs.set(jobId, job);

  executeSnapshotScanCore({ orgId, channel, maxVehicles, callerTabId, mode, vehicles, organisation, job })
    .then((res) => {
      job.frames = [];
      if (job.cancelled) {
        job.status = "cancelled";
        job.result = null;
        return;
      }
      job.status = res?.ok ? "done" : "error";
      job.result = res;
      job.updatedAt = Date.now();
    })
    .catch((err) => {
      job.status = "error";
      job.result = { ok: false, error: err?.message || String(err) };
      job.updatedAt = Date.now();
    });

  return { ok: true, job_id: jobId, status: "running" };
}

function getSnapshotJobStatus(jobId, after = null) {
  const job = snapshotJobs.get(jobId);
  if (!job) return { ok: false, error: "Snapshot scan job not found or expired." };
  if (job.status === "running") {
    return {
      ok: true,
      job_id: job.id,
      status: "running",
      progress: job.progress,
      // Only send newly arrived images, keeping polling cheap across large fleets.
      ...(Number.isSafeInteger(after) && after >= 0 && !job.cancelled
        ? { previews: job.frames.slice(after, after + 4) } : {}),
    };
  }
  return {
    ok: job.status === "done",
    job_id: job.id,
    status: job.status,
    progress: job.progress,
    ...(job.result || {}),
  };
}

function stopSnapshotJob(jobId, cancel = false) {
  const job = snapshotJobs.get(jobId);
  if (!job) return { ok: false, error: "Snapshot scan job not found or expired." };
  if (job.status !== "running") return { ok: true, status: job.status };
  if (cancel) {
    job.cancelled = true;
  } else {
    if (!job.progress.captured_count) return { ok: false, error: "No camera frames have arrived yet." };
    job.stopEarly = true;
    job.progress = { ...job.progress, phase: "stopping", message: "Finishing with captured cameras…" };
  }
  if (job.activeBatch) {
    const { tabId, batchId } = job.activeBatch;
    sendTabMessage(tabId, { type: "CAUTIO_STOP_BATCH", batchId });
  }
  job.interrupt();
  job.updatedAt = Date.now();
  return { ok: true, status: job.status };
}

async function captureCautioSnapshot(orgId, channel = "ADAS", maxVehicles = "all", callerTabId = null, mode = "live", vehicles = [], organisation = "") {
  return executeSnapshotScanCore({ orgId, channel, maxVehicles, callerTabId, mode, vehicles, organisation, job: null });
}

// Direct same-profile message bridge
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;
  localBackoffMs = 3000;
  runBridgeLoop();

  if (msg.type === "CAUTIO_BATCH_FRAMES") {
    const job = snapshotJobs.get(msg.jobId);
    const active = job?.activeBatch;
    const ok = !!active && active.tabId === sender?.tab?.id && active.batchId === msg.batchId
      && !job.cancelled && !job.stopEarly && Array.isArray(msg.opened);
    if (ok) active.receive(msg.opened);
    sendResponse({ ok });
    return false;
  }
  if (msg.type === "LOCAL_API") {
    const doneKeepalive = beginSwKeepalive();
    const senderTabId = sender?.tab?.id || null;
    (async () => {
      // A bridge-owned job must keep using the same worker, even if a local
      // server comes online or stops responding during the scan.
      if (msg.path?.startsWith("/api/client/snapshots/")) {
        const url = new URL(msg.path, "https://local.cautio");
        const jid = msg.body?.job_id || url.searchParams.get("job_id");
        if (snapshotJobs.has(jid)) {
          if (url.pathname === "/api/client/snapshots/status") {
            const after = url.searchParams.get("after");
            return getSnapshotJobStatus(jid, after === null ? null : Number(after));
          }
          if (url.pathname === "/api/client/snapshots/stop") return stopSnapshotJob(jid, !!msg.body?.cancel);
        }
      }
      const posting = ["/api/whatsapp/send","/api/whatsapp/flush-queue","/api/crm/save"].includes(msg.path);
      // Probe with a read only. Never replay a POST locally after a lost reply.
      const snapshotStart = msg.path === "/api/client/snapshots/start" || msg.path === "/api/client/snapshots";
      const probe = (posting || snapshotStart) && await proxyToLocalBackend("/api/health","GET");
      const backendRes = (posting || snapshotStart) && !probe?.ok ? null : await proxyToLocalBackend(msg.path, msg.method, msg.body);
      if (snapshotStart && backendRes?._proxyUnreachable) {
        return {ok:false, error:"Lost contact with the local snapshot service. Check the scan before retrying."};
      }
      if (posting && backendRes?._proxyUnreachable) {
        return {ok:false,sendAttempted:msg.path.startsWith("/api/whatsapp/") && msg.body?.action!=="stage",
          error:"The backend reply was lost. Check the result before retrying."};
      }
      if (backendRes && !backendRes._proxyUnreachable) {
        return backendRes;
      }
      return handleLocalApi(msg.path, msg.method, msg.body, {
        probeCrm: async () => {
          try {
            const me = await crmFetch("/api/auth/me", "GET");
            return me.ok && me.data?.user ? { has_crm: true, crm_user: me.data.user } : { has_crm: false, crm_user: null };
          } catch {
            return { has_crm: false, crm_user: null };
          }
        },
        crmFetch,
        crmLoginWithCreds,
        getCautioStatus,
        openCautioTab,
        cautioLoginWithCreds,
        cautioBatch,
        readCautioCounts,
        fetchImageDataUrl: fetchImageAsDataUrlInBg,
        captureSnapshot: (orgId, ch, mv, mode, vehs, orgName) => captureCautioSnapshot(orgId, ch, mv, senderTabId, mode || "live", vehs || [], orgName),
        startSnapshotJob: (orgId, ch, mv, mode, vehs, orgName) => startSnapshotJob(orgId, ch, mv, senderTabId, mode || "live", vehs || [], orgName),
        getSnapshotJobStatus,
        stopSnapshotJob,
        checkWaStatus,
        sendWaViaTab: (p) => sendWaViaTab(p),
        analyseWaTab,
      });
    })()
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
  if (msg.type === "AUTO_LOGIN_PLATFORMS") {
    const doneKeepalive = beginSwKeepalive();
    autoLoginPlatforms(msg.payload || {})
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }))
      .finally(doneKeepalive);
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
  if (msg.type === "WA_DISCARD") {
    findWhatsAppTab()
      .then((tab) => (tab?.id ? sendTabMessage(tab.id, { type: "WA_DISCARD_STAGE" }) : { ok: true }))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === "WA_MAIN_CLEAR_EDITABLE" && sender?.tab?.id && chrome.scripting?.executeScript) {
    const targetKind = String(msg.targetKind || "caption");
    chrome.scripting
      .executeScript({
        target: { tabId: sender.tab.id },
        world: "MAIN",
        args: [targetKind],
        func: (kind) => {
          const isVis = (el) => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          let el = null;
          if (kind === "footer") {
            el = Array.from(document.querySelectorAll('#main footer div[contenteditable="true"], #main footer [role="textbox"]')).find(isVis);
          } else {
            const spec = Array.from(document.querySelectorAll('[aria-label*="caption" i], [aria-placeholder*="caption" i], [data-placeholder*="caption" i]'))
              .filter((n) => isVis(n) && !n.closest("#side"));
            el = spec.find((n) => n.isContentEditable) || spec[0]?.querySelector('div[contenteditable="true"], [role="textbox"]') ||
              Array.from(document.querySelectorAll('div[contenteditable="true"], [role="textbox"]')).filter((n) => isVis(n) && !n.closest("#side") && !n.closest("#main footer")).pop();
          }
          if (!el) return { ok: false };
          el.focus();
          try {
            const sel = window.getSelection();
            if (sel) {
              const range = document.createRange();
              range.selectNodeContents(el);
              sel.removeAllRanges();
              sel.addRange(range);
            }
            document.execCommand("selectAll", false, null);
            document.execCommand("delete", false, null);
          } catch {}
          if ((el.textContent || "").trim().length > 0) {
            try {
              el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType: "deleteContentBackward", data: null }));
            } catch {}
          }
          return { ok: (el.textContent || "").trim().length === 0 };
        },
      })
      .then((resArr) => sendResponse(resArr?.[0]?.result || { ok: false }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === "WA_MAIN_SET_SEARCH" && sender?.tab?.id && chrome.scripting?.executeScript) {
    const searchText = String(msg.text || "");
    chrome.scripting
      .executeScript({
        target: { tabId: sender.tab.id },
        world: "MAIN",
        args: [searchText],
        func: async (val) => {
          const isVis = (n) => {
            if (!n) return false;
            const r = n.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.right > 4 && r.bottom > 4 && r.top < window.innerHeight && r.left < window.innerWidth * 0.6 && !n.closest('[aria-hidden="true"]');
          };
          const searchSelectors = [
            '#side div[contenteditable="true"][data-tab]',
            '#side div[contenteditable="true"]',
            '#side input[type="search"]',
            '#side input[type="text"]',
            '[aria-label*="Search input" i]',
            '[aria-label*="Search or start" i][contenteditable="true"]',
            '[aria-label*="Search or start" i] input',
            'input[placeholder*="Search" i]',
            '#side input:not([type="hidden"]):not([type="file"]):not([type="checkbox"])',
            '#side [role="textbox"]',
            '[aria-label*="Search" i] input',
            '[aria-label*="Search" i][contenteditable="true"]',
          ];
          let el = null;
          for (const sel of searchSelectors) {
            el = Array.from(document.querySelectorAll(sel)).find(isVis);
            if (el) break;
          }
          if (!el) return { ok: false, error: "no_search_el" };

          try { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window, detail: 1 })); } catch {}
          try { el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window, detail: 1 })); } catch {}
          try { el.click?.(); } catch {}
          el.focus();
          try { el.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); } catch {}

          const makeSynth = (type) => ({
            type,
            target: el,
            currentTarget: el,
            bubbles: true,
            cancelable: true,
            defaultPrevented: false,
            timeStamp: Date.now(),
            nativeEvent: new InputEvent("input", { bubbles: true, composed: true, inputType: val ? "insertText" : "deleteContentBackward", data: val || null }),
            preventDefault() { this.defaultPrevented = true; },
            stopPropagation() {},
            isDefaultPrevented() { return this.defaultPrevented; },
            isPropagationStopped() { return false; },
            persist() {},
          });

          const invokeReactInput = () => {
            let cur = el;
            for (let depth = 0; depth < 6 && cur; depth++) {
              const rk = Object.keys(cur).find((k) => k.startsWith("__reactProps$"));
              if (rk && cur[rk]) {
                if (typeof cur[rk].onChange === "function") {
                  try { cur[rk].onChange(makeSynth("change")); } catch {}
                }
                if (typeof cur[rk].onInput === "function") {
                  try { cur[rk].onInput(makeSynth("input")); } catch {}
                }
              }
              const fk = Object.keys(cur).find((k) => k.startsWith("__reactFiber$"));
              let fib = fk ? cur[fk] : null;
              for (let f = 0; f < 8 && fib; f++) {
                const mp = fib.memoizedProps;
                if (mp) {
                  if (typeof mp.onChange === "function") {
                    try { mp.onChange(makeSynth("change")); } catch {}
                  }
                  if (typeof mp.onInput === "function") {
                    try { mp.onInput(makeSynth("input")); } catch {}
                  }
                }
                fib = fib.return;
              }
              cur = cur.parentElement;
            }
          };

          if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
            const proto = el.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            const tracker = el._valueTracker;

            try {
              el.select?.();
              document.execCommand("selectAll", false, null);
              document.execCommand("delete", false, null);
              if (val) document.execCommand("insertText", false, val);
            } catch {}

            if ((el.value || "") !== val) {
              if (val && (el.value || "") !== "") {
                if (setter) setter.call(el, "");
                else el.value = "";
                if (tracker) {
                  try { tracker.setValue("__cautio_clear__"); } catch {}
                }
                el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward", data: null }));
              }

              if (setter) setter.call(el, val);
              else el.value = val;

              // Force React's _valueTracker to always see a change vs `val`
              if (tracker) {
                try { tracker.setValue(val === "" ? "__cautio_force_empty__" : "__cautio_force_prev__"); } catch {}
              }
              el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType: val ? "insertText" : "deleteContentBackward", data: val || null }));
              el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: val ? "insertText" : "deleteContentBackward", data: val || null }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
              if (val) {
                const ch = val.slice(-1);
                try {
                  el.dispatchEvent(new KeyboardEvent("keydown", { key: ch, bubbles: true }));
                  el.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
                } catch {}
              }
              invokeReactInput();
            }
            return { ok: true, mode: "input", valueLen: (el.value || "").length, hasTracker: !!tracker };
          }

          // ContentEditable / Lexical search input
          try {
            const sel = window.getSelection();
            if (sel) {
              const range = document.createRange();
              range.selectNodeContents(el);
              sel.removeAllRanges();
              sel.addRange(range);
            }
            document.execCommand("selectAll", false, null);
            document.execCommand("delete", false, null);
          } catch {}
          if (val) {
            let pasted = false;
            try {
              const dt = new DataTransfer();
              dt.setData("text/plain", val);
              el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
              pasted = (el.textContent || "").trim().length > 0;
            } catch {}
            if (!pasted) {
              try { document.execCommand("insertText", false, val); } catch {}
            }
            if ((el.textContent || "").trim().length === 0) {
              el.textContent = val;
              el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType: "insertText", data: val }));
              el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: val }));
            }
          }
          return { ok: true, mode: "editable", valueLen: (el.textContent || "").length };
        },
      })
      .then((resArr) => sendResponse(resArr?.[0]?.result || { ok: false }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (msg.type === "WA_MAIN_CLICK_CHAT" && sender?.tab?.id && chrome.scripting?.executeScript) {
    const targetName = String(msg.groupName || "");
    const strategyIdx = Number(msg.strategyIdx || 0);
    chrome.scripting
      .executeScript({
        target: { tabId: sender.tab.id },
        world: "MAIN",
        args: [targetName, strategyIdx],
        func: (groupName, sIdx) => {
          const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
          const scoreTitle = (actual, target) => {
            const a = norm(actual);
            const t = norm(target);
            if (!a || !t) return 0;
            if (a === t) return 100;
            const ca = a.replace(/[^a-z0-9]/g, "");
            const ct = t.replace(/[^a-z0-9]/g, "");
            if (!ca || !ct) return 0;
            if (ca === ct) return 95;
            if (ca.length >= 6 && ct.length >= 6 && (a.includes(t) || ca.includes(ct))) return 85;
            const minP = Math.max(10, Math.floor(ct.length * 0.55));
            if ((t.startsWith(a) && a.length >= minP) || (ct.startsWith(ca) && ca.length >= minP)) return 75;
            const tp = norm(target.split(/<>|:/)[0]).replace(/[^a-z0-9]/g, "");
            if (tp.length >= 6 && (ca === tp || ca.startsWith(tp))) return 70;
            const ap = norm(String(actual || "").split(/<>|:/)[0]).replace(/[^a-z0-9]/g, "");
            if (
              ap.length >= 9 &&
              /[<>:]|cautio/i.test(String(actual || "")) &&
              /[<>:]|cautio/i.test(String(target || "")) &&
              tp.startsWith(ap)
            ) return 68;
            return 0;
          };
          const isVis = (el) => {
            if (!el || !el.isConnected) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const findRow = (sp) => {
            const r0 = sp.closest('[role="listitem"], [role="row"]');
            if (r0) return r0;
            let cur = sp.parentElement;
            while (cur && cur !== document.body && !cur.closest("#main")) {
              const rc = cur.getBoundingClientRect();
              if (rc.height >= 42 && rc.height <= 180 && cur.matches('[tabindex="-1"], [tabindex="0"], [role="button"], [role="gridcell"]')) {
                return cur;
              }
              if (rc.height > 180) break;
              cur = cur.parentElement;
            }
            return sp;
          };

          const rowMap = new Map();
          const spans = Array.from(document.querySelectorAll(
            '#pane-side span[title], [aria-label="Chat list"] span[title], [aria-label*="Search results" i] span[title], #side [role="listitem"] span[title], #side [role="row"] span[title], #side [role="button"] span[title]'
          )).filter((s) => {
            if (!isVis(s) || s.closest("#main")) return false;
            const t = (s.getAttribute("title") || "").trim();
            if (!t || /^(All|Unread|Favourites|Favorites|Groups|Chats|Contacts|Messages)$/i.test(t)) return false;
            const rw = findRow(s);
            if (rw && rw !== s) {
              if (rw.getBoundingClientRect().height < 42) return false;
              const prev = rowMap.get(rw);
              if (prev && prev !== s && s.getBoundingClientRect().top >= prev.getBoundingClientRect().top + 8) return false;
              rowMap.set(rw, s);
            }
            return true;
          });

          let best = null;
          let bestScore = 0;
          for (const s of spans) {
            const sc = scoreTitle(s.getAttribute("title"), groupName);
            if (sc > bestScore) {
              bestScore = sc;
              best = s;
              if (sc === 100) break;
            }
          }
          if (!best) return { ok: false, reason: "span_not_found" };

          const row = findRow(best);
          try { (row || best).scrollIntoView({ block: "center", inline: "nearest" }); } catch {}

          const box = (row || best).getBoundingClientRect();
          const cx = Math.max(4, Math.round(box.left + Math.max(8, Math.min(box.width * 0.45, 160))));
          const cy = Math.max(4, Math.round(box.top + Math.max(4, box.height / 2)));
          const hit = document.elementFromPoint(cx, cy);
          const hitInRow = hit && !hit.closest("#main") && (row?.contains(hit) || hit === row) ? hit : null;

          const makeClickMouse = (type, buttons) => new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: cx,
            clientY: cy,
            button: 0,
            buttons,
            detail: 1,
            which: 1,
          });
          const makeClickPtr = (type, buttons) => new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
            clientX: cx,
            clientY: cy,
            button: 0,
            buttons,
          });

          const fireMainClick = (target) => {
            if (!target || !target.isConnected) return false;
            try { target.dispatchEvent(makeClickPtr("pointerover", 0)); } catch {}
            try { target.dispatchEvent(makeClickPtr("pointerdown", 1)); } catch {}
            target.dispatchEvent(makeClickMouse("mouseover", 0));
            target.dispatchEvent(makeClickMouse("mousedown", 1));
            try { target.dispatchEvent(makeClickPtr("pointerup", 0)); } catch {}
            target.dispatchEvent(makeClickMouse("mouseup", 0));
            target.dispatchEvent(makeClickMouse("click", 0));
            return true;
          };

          const invokeReactRowHandlers = () => {
            const nodes = [];
            const push = (n) => { if (n && !n.closest("#main") && !nodes.includes(n)) nodes.push(n); };
            push(hitInRow);
            let cur = best;
            while (cur && cur !== document.body && !cur.closest("#main")) {
              push(cur);
              if (cur === row) break;
              cur = cur.parentElement;
            }
            if (row) {
              row.querySelectorAll('[role="button"], button, a, [tabindex="0"], [tabindex="-1"], [role="row"], [role="gridcell"]').forEach(push);
            }
            let invoked = 0;
            let clicked = 0;
            for (const el of nodes) {
              const makeSynth = (type, fnName) => ({
                type,
                target: el,
                currentTarget: el,
                bubbles: true,
                cancelable: true,
                button: 0,
                buttons: 1,
                detail: 1,
                clientX: cx,
                clientY: cy,
                defaultPrevented: false,
                nativeEvent: fnName === "onPointerDown"
                  ? makeClickPtr("pointerdown", 1)
                  : makeClickMouse(fnName === "onMouseDown" ? "mousedown" : "click", 0),
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() {},
                isDefaultPrevented() { return this.defaultPrevented; },
                isPropagationStopped() { return false; },
                persist() {},
              });
              const rk = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
              if (rk && el[rk]) {
                for (const fnName of ["onPointerDown", "onMouseDown", "onClick", "onClickCapture"]) {
                  if (typeof el[rk][fnName] === "function") {
                    try {
                      el[rk][fnName](makeSynth(fnName.toLowerCase().includes("down") ? "mousedown" : "click", fnName));
                      invoked++;
                      if (fnName.includes("Click")) clicked++;
                    } catch {}
                  }
                }
              }
              const fk = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
              let fib = fk ? el[fk] : null;
              for (let d = 0; d < 8 && fib; d++) {
                const mp = fib.memoizedProps;
                if (mp) {
                  for (const fnName of ["onMouseDown", "onClick", "onClickCapture"]) {
                    if (typeof mp[fnName] === "function") {
                      try {
                        mp[fnName](makeSynth(fnName === "onMouseDown" ? "mousedown" : "click", fnName));
                        invoked++;
                        if (fnName.includes("Click")) clicked++;
                      } catch {}
                    }
                  }
                }
                fib = fib.return;
              }
              if (clicked > 0) break;
            }
            return invoked;
          };

          if (sIdx === 0) {
            const target = hitInRow || best.closest('[role="gridcell"]') || best.closest('[role="row"]') || row || best;
            fireMainClick(target);
            return { ok: true, strategy: "hit_or_gridcell", hadHitInRow: !!hitInRow, tag: target?.tagName || "" };
          }
          if (sIdx === 1) {
            const innerBtn = row?.querySelector?.('[role="button"], button, [tabindex="0"], [tabindex="-1"], [role="row"], [role="gridcell"]');
            const target = innerBtn || best.closest('[role="button"], [tabindex="0"], [tabindex="-1"], [role="row"]') || best;
            fireMainClick(target);
            return { ok: true, strategy: "interactive_child", hadHitInRow: !!hitInRow, tag: target?.tagName || "" };
          }
          if (sIdx === 2) {
            const invoked = invokeReactRowHandlers();
            return { ok: invoked > 0, strategy: "react_props", invoked, hadHitInRow: !!hitInRow };
          }
          fireMainClick(best);
          return { ok: true, strategy: "span_direct", hadHitInRow: !!hitInRow };
        },
      })
      .then((resArr) => sendResponse(resArr?.[0]?.result || { ok: false }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  return false;
});
