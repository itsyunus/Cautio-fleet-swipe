importScripts("local_api.js");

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
      await chrome.scripting.executeScript({ target: { tabId: curTab.id }, files: [scriptFile] }).catch(() => {});
      await sleep(80);
      const upgraded = await sendTabMessage(curTab.id, pingMsg);
      if (upgraded && !upgraded._commError) ping = upgraded;
    }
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

let waSendInFlight = false;
const WA_SENT_LEDGER_KEY = "cautio_wa_sent_ledger_v1";
const WA_LEDGER_MAX_AGE_MS = 15 * 60 * 1000;
let waLedgerLoaded = false;
const waSentLedger = new Map();
const inFlightWaRequests = new Set();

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
  waLedgerLoaded = true;
  try {
    const res = await chrome.storage.local.get(WA_SENT_LEDGER_KEY);
    const saved = res?.[WA_SENT_LEDGER_KEY] || {};
    const now = Date.now();
    for (const [k, ts] of Object.entries(saved)) {
      if (typeof ts === "number" && now - ts < WA_LEDGER_MAX_AGE_MS) {
        waSentLedger.set(k, ts);
      }
    }
  } catch {}
}

async function persistWaSentLedger() {
  const now = Date.now();
  for (const [k, ts] of waSentLedger.entries()) {
    if (now - ts >= WA_LEDGER_MAX_AGE_MS) waSentLedger.delete(k);
  }
  if (waSentLedger.size > 250) {
    const sorted = Array.from(waSentLedger.entries()).sort((a, b) => b[1] - a[1]).slice(0, 250);
    waSentLedger.clear();
    for (const [k, ts] of sorted) waSentLedger.set(k, ts);
  }
  try {
    await chrome.storage.local.set({ [WA_SENT_LEDGER_KEY]: Object.fromEntries(waSentLedger.entries()) });
  } catch {}
}

function waTargetAliases(payload, extraTitle = "") {
  const set = new Set();
  const add = (v) => {
    const norm = String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (norm) set.add(norm);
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
  const rawMedia = payload?.media_sig || (Array.isArray(payload?.images) ? payload.images[0] : "") || "";
  const mediaDigest = fastWaMediaDigest(rawMedia);

  return {
    requestId,
    stageId,
    alertKeys: alertId ? aliases.map((t) => `alert:${t}||${alertId}`) : [],
    fpKeys: aliases.map((t) => `fp:${t}||${msg}||${mediaDigest}`),
    mediaKeys: mediaDigest ? aliases.map((t) => `media:${t}||${mediaDigest}`) : [],
  };
}

function checkWaSentDuplicate(payload, { skipInFlightCheck = false } = {}) {
  const action = payload?.action || "send";
  const now = Date.now();
  const keys = getWaLedgerKeys(payload);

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
    for (const ak of keys.alertKeys) {
      const prev = waSentLedger.get(ak);
      if (prev && now - prev < WA_LEDGER_MAX_AGE_MS) {
        return { ok: false, duplicateBlocked: true, error: "Guardrail: this exact alert was already sent to WhatsApp." };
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
    for (const fk of keys.fpKeys) waSentLedger.set(fk, now);
    for (const mk of keys.mediaKeys) waSentLedger.set(mk, now);
  }
  await persistWaSentLedger();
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
      const res = await sendTabMessage(tab.id, {
        type: "WA_CONFIRM_SEND",
        payload: payload || {},
      });
      timings.execMs = Date.now() - tExec;
      if (!res || res._commError) {
        return {
          ok: false,
          timings: { ...timings, totalMs: Date.now() - tStart },
          error: "Lost connection to WhatsApp tab while confirming — verify in WhatsApp before retrying (click 'Already Sent Manually' if it went through).",
        };
      }
      if (res.ok || res.sendAttempted) {
        await recordWaSentLedger(payload, res);
      }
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
    let skipGroupOpen = false;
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
      if (fast && fast.opened) {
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
      via_invite_url: viaInviteUrl,
    };
    const tExec = Date.now();
    let res = await sendTabMessage(tab.id, {
      type: "WA_EXEC_SEND",
      payload: execPayload,
    });
    timings.execMs = Date.now() - tExec;
    if (!res || res._commError) {
      return { ok: false, timings: { ...timings, totalMs: Date.now() - tStart }, error: "Could not talk to WhatsApp tab — refresh web.whatsapp.com once." };
    }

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
      const retryRes = await sendTabMessage(tab.id, {
        type: "WA_EXEC_SEND",
        payload: execPayload,
      });
      timings.retryMs = Date.now() - tRetry;
      if (retryRes && !retryRes._commError) {
        res = retryRes;
      }
    }

    if (res.ok && inviteCode && res.resolved_title) {
      persistInviteTitle(inviteCode, res.resolved_title);
    }
    if ((res.ok || res.sendAttempted) && action === "send") {
      await recordWaSentLedger(payload, res);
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
                stage_id: task.stage_id || "",
                media_sig: task.media_sig || "",
                request_id: task.request_id || task.id || "",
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
            files: [g.file],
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

async function cropDataUrlPng(dataUrl, crop, mimeType = "image/png", quality = 0.92, fallbackToOriginal = true) {
  if (!crop || !crop.width || !crop.height || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    return fallbackToOriginal ? dataUrl : "";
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
      const sw = Math.min(bmp.width - sx, Math.max(0, Math.round(crop.width * scaleX)));
      const sh = Math.min(bmp.height - sy, Math.max(0, Math.round(crop.height * scaleY)));
      if (sw < 60 || sh < 40) return fallbackToOriginal ? dataUrl : "";
      const canvas = new OffscreenCanvas(sw, sh);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      const outBlob = await canvas.convertToBlob({ type: mimeType, quality });
      const buf = new Uint8Array(await outBlob.arrayBuffer());
      return `data:${mimeType};base64,${uint8ToBase64(buf)}`;
    } finally {
      bmp.close();
    }
  } catch {
    return fallbackToOriginal ? dataUrl : "";
  }
}

async function decodeImageBitmap(dataUrl) {
  const r = await fetch(dataUrl);
  return createImageBitmap(await r.blob());
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawPill(ctx, text, x, y, h = 24, padX = 11) {
  ctx.font = "600 12px sans-serif";
  const w = Math.max(24, Math.round(ctx.measureText(text).width) + padX * 2);
  ctx.fillStyle = "rgba(17, 24, 39, 0.78)";
  drawRoundedRectPath(ctx, x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + padX, y + h / 2 + 0.5);
  return w;
}

async function buildCautioCompositePng(sidePanelDataUrl, items, counts, channel) {
  if (!items?.length || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    return "";
  }
  let sideBmp = null;
  try {
    if (sidePanelDataUrl) {
      sideBmp = await decodeImageBitmap(sidePanelDataUrl).catch(() => null);
    }
    const n = items.length;
    const cols = n === 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
    const rows = Math.ceil(n / cols);
    const pad = 10;
    const gap = 8;
    const sideW = sideBmp ? 290 : 0;
    const sideH = sideBmp ? Math.round((sideBmp.height / Math.max(1, sideBmp.width)) * sideW) : 0;
    const rightX = sideW ? sideW + 14 : pad;
    const tileW = cols === 1 ? 740 : cols === 2 ? 480 : cols === 3 ? 360 : 300;
    const tileH = Math.round((tileW * 9) / 16);
    const gridW = cols * tileW + (cols - 1) * gap;
    const barH = 38;
    const rightH = pad + barH + gap + rows * tileH + (rows - 1) * gap + pad;
    const totalW = rightX + gridW + pad;
    const totalH = Math.max(rightH, sideH ? sideH + pad * 2 : 0);

    const canvas = new OffscreenCanvas(totalW, totalH);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, totalW, totalH);

    if (sideBmp) {
      ctx.drawImage(sideBmp, 6, 6, sideW, sideH);
    }

    ctx.fillStyle = "#111315";
    drawRoundedRectPath(ctx, rightX, pad, gridW, barH, 8);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 13px sans-serif";
    ctx.textBaseline = "middle";
    const c = counts || {};
    const barText = sideBmp
      ? "Clear All Videos"
      : `Clear All Videos   ·   All: ${c.all ?? n}  Running: ${c.running ?? "?"}  Idle: ${c.idle ?? "?"}  Offline: ${c.offline ?? "?"}  (${channel || "LIVE"})`;
    const bw = ctx.measureText(barText).width;
    ctx.fillText(barText, rightX + Math.max(12, Math.round((gridW - bw) / 2)), pad + barH / 2 + 0.5);

    for (let i = 0; i < n; i++) {
      const it = items[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = rightX + col * (tileW + gap);
      const y = pad + barH + gap + row * (tileH + gap);

      ctx.save();
      drawRoundedRectPath(ctx, x, y, tileW, tileH, 8);
      ctx.clip();
      ctx.fillStyle = "#000000";
      ctx.fillRect(x, y, tileW, tileH);
      try {
        const bmp = await decodeImageBitmap(it.image_url);
        try {
          ctx.drawImage(bmp, x, y, tileW, tileH);
        } finally {
          bmp.close();
        }
      } catch {}
      ctx.restore();

      // Draw crisp top-right badges (CHANNEL  PLATE  ✕) matching Cautio UI
      const ch = String(it.channel || "CAM").toUpperCase();
      const plate = String(it.vehicle_number || it.plate || "Vehicle");
      const pillH = cols >= 4 ? 22 : 24;
      const closeW = pillH;
      ctx.font = cols >= 4 ? "600 11px sans-serif" : "600 12px sans-serif";
      const plateW = Math.round(ctx.measureText(plate).width) + 18;
      const chW = Math.round(ctx.measureText(ch).width) + 18;
      let cursorX = x + tileW - 8 - closeW;
      drawPill(ctx, "✕", cursorX, y + 8, pillH, 6);
      cursorX -= 5 + plateW;
      drawPill(ctx, plate, cursorX, y + 8, pillH, 9);
      cursorX -= 5 + chW;
      drawPill(ctx, ch, cursorX, y + 8, pillH, 9);
    }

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
    const data = await resp.json().catch(() => ({ ok: false, error: `Backend HTTP ${resp.status}` }));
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

async function restoreTabAndWindow(restoreTabId, focusWindowId) {
  if (focusWindowId !== undefined && focusWindowId !== null) {
    await withTabEditRetry(() => chrome.windows.update(focusWindowId, { focused: true })).catch(() => {});
  }
  if (restoreTabId) {
    await withTabEditRetry(() => chrome.tabs.update(restoreTabId, { active: true })).catch(() => {});
  }
}

async function waitForTabPaint(tabId) {
  if (!chrome.scripting?.executeScript) return;
  await Promise.race([
    chrome.scripting.executeScript({
      target: { tabId },
      func: () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
    }),
    sleep(500),
  ]).catch(() => {});
}

async function captureTabPngWithRetry(tabId, callerTab = null) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let switchedTabId = null;
    let restoreWinId = null;
    try {
      const latest = await chrome.tabs.get(tabId).catch(() => null);
      if (!latest || latest.windowId === undefined) throw new Error("Cautio tab window is unavailable.");
      const win = await chrome.windows.get(latest.windowId).catch(() => null);
      const needsFocus = attempt >= 1;
      const wasMinimized = Boolean(win && win.state === "minimized");
      const lastFocusedWin = (needsFocus || wasMinimized) ? await chrome.windows.getLastFocused().catch(() => null) : null;

      if (wasMinimized) {
        await withTabEditRetry(() => chrome.windows.update(latest.windowId, { state: "normal" })).catch(() => {});
      }
      if (!latest.active) {
        const [prevActive] = await chrome.tabs.query({ windowId: latest.windowId, active: true }).catch(() => []);
        if (prevActive?.id && prevActive.id !== tabId) {
          switchedTabId = prevActive.id;
        } else if (callerTab?.id && callerTab.id !== tabId && callerTab.windowId === latest.windowId) {
          switchedTabId = callerTab.id;
        }
        await withTabEditRetry(() => chrome.tabs.update(tabId, { active: true }));
      }
      if (needsFocus || wasMinimized) {
        const prevWinId = callerTab?.windowId ?? lastFocusedWin?.id;
        if (prevWinId !== undefined && prevWinId !== latest.windowId) {
          restoreWinId = prevWinId;
        }
        if (needsFocus) {
          await withTabEditRetry(() => chrome.windows.update(latest.windowId, { focused: true })).catch(() => {});
        }
      }

      await waitForTabPaint(tabId);
      await sleep(220 + attempt * 140);
      return await chrome.tabs.captureVisibleTab(latest.windowId, { format: "png" });
    } catch (err) {
      lastErr = err;
    } finally {
      if (switchedTabId) {
        await withTabEditRetry(() => chrome.tabs.update(switchedTabId, { active: true })).catch(() => {});
      }
      if (restoreWinId !== null) {
        await restoreTabAndWindow(callerTab?.id || null, restoreWinId);
      }
    }
  }
  throw lastErr || new Error("Failed to capture Cautio tab screenshot.");
}

async function fetchImageAsDataUrlInBg(url) {
  if (!url) return "";
  if (String(url).startsWith("data:")) return url;
  const isVidUrl = /\.(mp4|webm|mov|m4v|3gp)(\?|#|$)/i.test(String(url));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), isVidUrl ? 60000 : 20000);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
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

function pruneOldSnapshotJobs() {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, j] of snapshotJobs.entries()) {
    if (j.updatedAt < cutoff && j.status !== "running") snapshotJobs.delete(id);
  }
}

async function resolveBatchFrames(opened) {
  const out = [];
  for (const o of opened || []) {
    const dataUrl = o.dataUrl || "";
    if (dataUrl && dataUrl.length > 300) {
      out.push({
        plate: o.plate,
        channel: o.channel,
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
    if (!dev?.id) continue;
    const rawChans = dev.channels || dev.details?.dashcam?.channels || [];
    for (const ch of rawChans) {
      if (ch && ch.enabled === false) continue;
      if (ch?.index === undefined || ch?.index === null) continue;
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

  if (allChannels.length === 1) return allChannels[0];
  return null;
}

async function fetchDeviceFallbackSnapshots(cleanId, missingTargets, passedVehicles = []) {
  if (!missingTargets?.length) return [];
  let vehicles = Array.isArray(passedVehicles) && passedVehicles.length ? passedVehicles : [];
  if (!vehicles.length) {
    for (const entityType of [0, 1]) {
      const [res] = await cautioBatch([
        {
          method: "GET",
          path: `/v2/organisations/${cleanId}/vehicles`,
          params: { entity_type: entityType, limit: 1000, page: 1, is_linked: "true", organisations: `${cleanId}:0` },
        },
      ]);
      const items = res?.ok ? (res.data?.data?.items || []) : [];
      if (items.length) {
        vehicles = items;
        break;
      }
    }
  }
  if (!vehicles.length) return [];

  const matched = [];
  for (const t of missingTargets) {
    const devCh = matchSnapshotTargetDevice(vehicles, t);
    if (devCh) matched.push({ target: t, devCh });
  }
  if (!matched.length) return [];

  const apiCalls = matched.map(({ devCh }) => ({
    method: "POST",
    path: `/v2/organisations/${cleanId}/devices/${devCh.devId}/snapshot`,
    params: { channel_id: devCh.chIdx, num_shots: 1, resolution: 2, quality: 1, purpose: "snapshot" },
  }));
  const results = await cautioBatch(apiCalls);
  const out = [];
  for (let i = 0; i < matched.length; i++) {
    const r = results[i];
    if (!r?.ok) continue;
    const body = r.data || {};
    const payload = (body.data && typeof body.data === "object" && !Array.isArray(body.data)) ? body.data : body;
    const imgUrl = payload.image_url || payload.url || payload.snapshot_url || (Array.isArray(payload.images) ? payload.images[0] : "") || "";
    const rawB64 = payload.image || payload.base64 || "";
    let dataUrl = "";
    if (imgUrl) {
      dataUrl = await fetchImageAsDataUrlInBg(imgUrl).catch(() => "");
    } else if (rawB64) {
      dataUrl = String(rawB64).startsWith("data:") ? String(rawB64) : `data:image/jpeg;base64,${String(rawB64).replace(/^.*,/, "")}`;
    }
    if (dataUrl && dataUrl.length > 300) {
      out.push({
        plate: matched[i].target.plate,
        channel: matched[i].target.channel,
        dataUrl,
      });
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
  acc.connectingBlocked += d.connectingBlocked || 0;
  acc.blankFramesSkipped += d.blankFramesSkipped || 0;
}

function buildSnapshotZeroError(totalTargets, diag) {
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
      window.__cautioForceVisible = !!enable;
      if (!window.__cautioVisibilityPatched) {
        window.__cautioVisibilityPatched = true;
        const hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, "hidden") || Object.getOwnPropertyDescriptor(document, "hidden");
        const visDesc = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState") || Object.getOwnPropertyDescriptor(document, "visibilityState");
        const origHasFocus = Document.prototype.hasFocus;
        try {
          Object.defineProperty(document, "hidden", {
            configurable: true,
            get() {
              if (window.__cautioForceVisible) return false;
              return hiddenDesc?.get ? hiddenDesc.get.call(this) : false;
            },
          });
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get() {
              if (window.__cautioForceVisible) return "visible";
              return visDesc?.get ? visDesc.get.call(this) : "visible";
            },
          });
          document.hasFocus = function () {
            if (window.__cautioForceVisible) return true;
            return origHasFocus ? origHasFocus.call(this) : true;
          };
        } catch {}
      }
      if (enable) {
        try { document.dispatchEvent(new Event("visibilitychange")); } catch {}
      }
    },
  }).catch(() => {});
}

async function executeSnapshotScanCore({ orgId, channel = "ADAS", maxVehicles = "all", callerTabId = null, mode = "live", vehicles = [], job = null }) {
  const cleanId = String(orgId || "").split(":")[0].trim();
  const targetUrl = `${CAUTIO_BASE}/fleet-live-monitoring/live-tracking?orgs=${encodeURIComponent(cleanId)}:0`;
  const callerTab = callerTabId ? await chrome.tabs.get(callerTabId).catch(() => null) : null;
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

    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    const ready = await ensureCautioContentReady(tab.id);
    if (!ready) {
      return { ok: false, error: "Could not connect to ind-1.cautio.ai tab — reload it once and retry." };
    }
    if (!ready.connected) {
      return { ok: false, error: ready.error || "Cautio AI login required — log into ind-1.cautio.ai tab in Chrome first." };
    }

    await setCautioTabVisibilityOverride(tab.id, true);

    updateJob({ progress: { phase: "scanning", message: "Scanning all active online vehicles in background...", captured_count: 0, scanned_count: 0, total_targets: 0 } });
    const setup = await sendTabMessage(tab.id, {
      type: "CAUTIO_SCAN_LIVE_SETUP",
      payload: { channel, maxVehicles, mode },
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
      const capturedAt = new Date().toLocaleTimeString();
      return {
        ok: true,
        source: "chrome_offline_status",
        counts: setup.counts || null,
        composite: {
          mode: setup.mode,
          channel: "OFFLINE",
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

    const sidePanelDataUrl = "";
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
      connectingBlocked: 0,
      blankFramesSkipped: 0,
    };
    let batchNum = 0;
    let backgroundStalledEarly = false;

    // Phase 1: Open fresh active vehicles in batches of 4 silently in background tab (never switch tabs!)
    while (pendingFresh.length > 0 && !job?.cancelled && !job?.stopEarly) {
      batchNum++;
      const batch = pendingFresh.splice(0, batchSize);
      const checkedCount = totalTargets - pendingFresh.length;
      updateJob({
        progress: {
          phase: "capturing",
          batch_num: batchNum,
          captured_count: capturedMap.size,
          scanned_count: checkedCount,
          total_targets: totalTargets,
          message: `Batch ${batchNum}: Capturing ${batch.length} camera(s) in background (${capturedMap.size} captured, ${checkedCount}/${totalTargets})...`,
        },
      });

      const batchRes = await sendTabMessage(tab.id, {
        type: "CAUTIO_OPEN_BATCH",
        payload: { targets: batch, waitMs: 14000, allowCrop: false },
      });

      if (batchRes && !batchRes._commError && batchRes.ok) {
        mergeBatchDiag(diagSummary, batchRes.diag);
        const resolved = await resolveBatchFrames(batchRes.opened || []);
        for (const fr of resolved) {
          const k = `${fr.plate}__${fr.channel}`;
          if (!capturedMap.has(k)) capturedMap.set(k, fr);
        }
        await sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }).catch(() => {});

        for (const orig of batch) {
          const k = `${orig.plate}__${orig.channel}`;
          if (!capturedMap.has(k)) {
            retryLastQueue.push(orig);
          }
        }
        const d = batchRes.diag || {};
        if (capturedMap.size === 0 && d.clicked > 0 && ((d.mediaFound > 0 && d.readyVideosFound === 0 && d.liveTracksFound === 0) || d.blankFramesSkipped > 0 || d.taintedBlocked > 0)) {
          backgroundStalledEarly = true;
          retryLastQueue.push(...pendingFresh.splice(0));
          break;
        }
      } else {
        await sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }).catch(() => {});
        retryLastQueue.push(...batch);
      }

      updateJob({
        progress: {
          phase: "capturing",
          batch_num: batchNum,
          captured_count: capturedMap.size,
          scanned_count: totalTargets - pendingFresh.length,
          total_targets: totalTargets,
          message: `Captured ${capturedMap.size} live camera(s) (${totalTargets - pendingFresh.length}/${totalTargets} checked)...`,
        },
      });
    }

    let retryError = "";
    // Phase 2: Reopen missed cameras in pairs of 2 silently in background (if Phase 1 captured some)
    if (!backgroundStalledEarly && retryLastQueue.length > 0) {
      const bgRetryQueue = [...retryLastQueue];
      retryLastQueue.length = 0;
      while (bgRetryQueue.length > 0 && !job?.cancelled && !job?.stopEarly) {
        batchNum++;
        const batch = bgRetryQueue.splice(0, 2);
        updateJob({
          progress: {
            phase: "retrying_last",
            batch_num: batchNum,
            captured_count: capturedMap.size,
            scanned_count: totalTargets,
            total_targets: totalTargets,
            message: `Background Retry (${bgRetryQueue.length + batch.length} remaining): ${batch.map((b) => `${b.plate} ${b.channel}`).join(", ")}...`,
          },
        });

        const batchRes = await sendTabMessage(tab.id, {
          type: "CAUTIO_OPEN_BATCH",
          payload: { targets: batch, waitMs: 11000, allowCrop: false },
        });

        if (batchRes && !batchRes._commError && batchRes.ok) {
          mergeBatchDiag(diagSummary, batchRes.diag);
          const resolved = await resolveBatchFrames(batchRes.opened || []);
          for (const fr of resolved) {
            const k = `${fr.plate}__${fr.channel}`;
            if (!capturedMap.has(k)) capturedMap.set(k, fr);
          }
          if (batchRes.opened?.length && !resolved.length) {
            retryError = "The live cameras opened, but Chrome could not capture the frames. Keep Cautio Live Tracking visible and retry.";
          }
        } else if (batchRes?._commError || batchRes?.error) {
          retryError = batchRes?.error || "Chrome Bridge lost contact with Cautio Live Tracking. Refresh the Cautio tab and retry.";
        }
        await sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }).catch(() => {});
      }
    }

    // Phase 3: Silent Device Snapshot API fallback for any targets still missing (zero tab switching!)
    const stillMissing = targets.filter((t) => !capturedMap.has(`${t.plate}__${t.channel}`));
    if (stillMissing.length > 0 && !job?.cancelled && !job?.stopEarly) {
      updateJob({
        progress: {
          phase: "device_fallback",
          captured_count: capturedMap.size,
          scanned_count: totalTargets,
          total_targets: totalTargets,
          message: `Requesting silent device snapshot for ${stillMissing.length} camera(s)...`,
        },
      });
      const devFrames = await fetchDeviceFallbackSnapshots(cleanId, stillMissing, vehicles).catch(() => []);
      for (const fr of devFrames) {
        const k = `${fr.plate}__${fr.channel}`;
        if (!capturedMap.has(k)) capturedMap.set(k, fr);
      }
    }

    if (job?.cancelled) {
      await sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }).catch(() => {});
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
      await sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }).catch(() => {});
      const errMsg = buildSnapshotZeroError(totalTargets, diagSummary);
      const isConn = /Connecting/i.test(errMsg);
      return {
        ok: false,
        reason: isConn ? "cameras_still_connecting" : "no_live_frames",
        diag: diagSummary,
        error: (retryError && /^No live frames captured from /i.test(errMsg)) ? retryError : errMsg,
      };
    }

    await sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }).catch(() => {});

    const capturedAt = new Date().toLocaleTimeString();
    const items = orderedFrames.map((fr, idx) => ({
      id: `feed_${idx + 1}_${fr.plate}_${fr.channel}`,
      vehicle_number: fr.plate || `Vehicle ${idx + 1}`,
      channel: fr.channel || preferred,
      image_url: fr.dataUrl,
      captured_at: capturedAt,
    }));

    updateJob({ progress: { phase: "stitching", captured_count: items.length, scanned_count: totalTargets, total_targets: totalTargets, message: `Stitching ${items.length} live camera(s) into Snapshot View...` } });
    const compositeUrl = await buildCautioCompositePng(sidePanelDataUrl, items, setup.counts, preferred);

    return {
      ok: true,
      source: "chrome_capture",
      counts: setup.counts || null,
      side_panel_image: sidePanelDataUrl,
      composite: {
        mode: "live",
        channel: preferred,
        loaded_count: items.length,
        total_opened: items.length,
        attempted_count: totalTargets,
        has_connecting: false,
        captured_at: capturedAt,
        counts: setup.counts || null,
        image_url: compositeUrl || items[0].image_url,
      },
      items,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    if (tab?.id) {
      await setCautioTabVisibilityOverride(tab.id, false).catch(() => {});
      await sendTabMessage(tab.id, { type: "CAUTIO_CLEAR_VIDEOS" }).catch(() => {});
    }
    doneKeepalive();
  }
}

function startSnapshotJob(orgId, channel = "ADAS", maxVehicles = "all", callerTabId = null, mode = "live", vehicles = []) {
  pruneOldSnapshotJobs();
  const jobId = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const job = {
    id: jobId,
    status: "running",
    cancelled: false,
    stopEarly: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    progress: { phase: "starting", message: "Starting live camera scan...", captured_count: 0, scanned_count: 0, total_targets: 0 },
    result: null,
  };
  snapshotJobs.set(jobId, job);

  executeSnapshotScanCore({ orgId, channel, maxVehicles, callerTabId, mode, vehicles, job })
    .then((res) => {
      if (job.cancelled) {
        job.status = "cancelled";
        job.result = res;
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

function getSnapshotJobStatus(jobId) {
  const job = snapshotJobs.get(jobId);
  if (!job) return { ok: false, error: "Snapshot scan job not found or expired." };
  if (job.status === "running") {
    return {
      ok: true,
      job_id: job.id,
      status: "running",
      progress: job.progress,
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
  if (!job) return { ok: true };
  if (cancel) job.cancelled = true;
  else job.stopEarly = true;
  job.updatedAt = Date.now();
  return { ok: true, status: job.status };
}

async function captureCautioSnapshot(orgId, channel = "ADAS", maxVehicles = "all", callerTabId = null, mode = "live", vehicles = []) {
  return executeSnapshotScanCore({ orgId, channel, maxVehicles, callerTabId, mode, vehicles, job: null });
}

// Direct same-profile message bridge
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;
  localBackoffMs = 3000;
  runBridgeLoop();

  if (msg.type === "LOCAL_API") {
    const doneKeepalive = beginSwKeepalive();
    const senderTabId = sender?.tab?.id || null;
    (async () => {
      // Always prefer local headless Python backend when running so zero Chrome windows ever open
      const backendRes = await proxyToLocalBackend(msg.path, msg.method, msg.body);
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
        captureSnapshot: (orgId, ch, mv, mode, vehs) => captureCautioSnapshot(orgId, ch, mv, senderTabId, mode || "live", vehs || []),
        startSnapshotJob: (orgId, ch, mv, mode, vehs) => startSnapshotJob(orgId, ch, mv, senderTabId, mode || "live", vehs || []),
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
