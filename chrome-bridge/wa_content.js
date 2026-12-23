// Runs inside the user's active https://web.whatsapp.com tab in Chrome
(() => {
const WA_CONTENT_VERSION = "1.8.12";
if (window.__waContentVersion !== WA_CONTENT_VERSION) {
  window.__waContentVersion = WA_CONTENT_VERSION;
  window.__waContentInstalled = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INVITE_MAP_KEY = "cautio_wa_invite_map_v2";

function isVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function isInViewport(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return (
    r.width > 0 &&
    r.height > 0 &&
    r.right > 4 &&
    r.bottom > 4 &&
    r.left < (window.innerWidth || 2000) &&
    r.top < (window.innerHeight || 2000) &&
    !el.closest('[aria-hidden="true"]')
  );
}

function waitForFn(fn, timeoutMs = 8000) {
  const immediate = fn();
  if (immediate) return Promise.resolve(immediate);
  return new Promise((resolve) => {
    let settled = false;
    let obs = null;
    let pollTimer = null;
    let maxTimer = null;

    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (obs) {
        try { obs.disconnect(); } catch {}
      }
      if (pollTimer) clearInterval(pollTimer);
      if (maxTimer) clearTimeout(maxTimer);
      resolve(val ?? null);
    };

    const check = () => {
      if (settled) return;
      try {
        const val = fn();
        if (val) finish(val);
      } catch {}
    };

    if (typeof MutationObserver !== "undefined" && document.body) {
      obs = new MutationObserver(check);
      obs.observe(document.body, { childList: true, subtree: true, attributes: true });
    }
    pollTimer = setInterval(check, 120);
    maxTimer = setTimeout(() => {
      check();
      finish(null);
    }, timeoutMs);
  });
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

function loadInviteMap() {
  try {
    return JSON.parse(localStorage.getItem(INVITE_MAP_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveInviteTitle(code, title) {
  if (!code || !title) return;
  try {
    const m = loadInviteMap();
    m[code] = title;
    localStorage.setItem(INVITE_MAP_KEY, JSON.stringify(m));
  } catch {}
}

function getStatus() {
  const chatList = document.querySelector('[aria-label="Chat list"], #pane-side, [data-testid="chat-list"]');
  const qr = document.querySelector('canvas[aria-label*="Scan"], [data-ref]');
  if (chatList) return { connected: true, state: "connected", wa_ver: WA_CONTENT_VERSION };
  if (qr) return { connected: false, state: "qr_needed", wa_ver: WA_CONTENT_VERSION };
  return { connected: false, state: "loading", wa_ver: WA_CONTENT_VERSION };
}

function normalizeName(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function stripWaFormatting(s) {
  return normalizeName(String(s || "").replace(/[*_~`]+/g, ""));
}

function fastMediaDigest(val) {
  const s = String(val || "");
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

const WA_DOM_REQ_KEY = "cautio_wa_dom_reqs_v1";
const WA_DOM_SENT_KEY = "cautio_wa_dom_sent_v1";

function readDomGuardStore(key, ttlMs) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const now = Date.now();
    const out = {};
    for (const [k, v] of Object.entries(parsed || {})) {
      const ts = typeof v === "number" ? v : v?.at;
      if (typeof ts === "number" && now - ts < ttlMs) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeDomGuardStore(key, obj, maxEntries = 200) {
  try {
    const entries = Object.entries(obj || {}).sort((a, b) => {
      const ta = typeof a[1] === "number" ? a[1] : (a[1]?.at || 0);
      const tb = typeof b[1] === "number" ? b[1] : (b[1]?.at || 0);
      return tb - ta;
    }).slice(0, maxEntries);
    localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

function persistConsumedDomKey(key) {
  if (!key) return;
  const store = readDomGuardStore(WA_DOM_REQ_KEY, 600000);
  store[key] = { status: "done", at: Date.now(), ok: true };
  writeDomGuardStore(WA_DOM_REQ_KEY, store, 200);
}

function hasConsumedDomKey(key) {
  if (!key) return false;
  const store = readDomGuardStore(WA_DOM_REQ_KEY, 600000);
  const hit = store[key];
  return Boolean(hit && hit.status === "done" && Date.now() - (hit.at || 0) < 600000);
}

function isRequestDuplicateOrRecord(requestId, markDone = false, cachedRes = null) {
  const rid = String(requestId || "").trim();
  if (!rid) return null;
  const map = window.__waHandledRequests || (window.__waHandledRequests = new Map());
  const now = Date.now();
  const prev = map.get(rid);
  if (prev && now - prev.at < 600000) {
    if (prev.status === "inflight") {
      return { ok: false, duplicateBlocked: true, busy: true, error: "Guardrail: identical request is already running in WhatsApp tab." };
    }
    if (prev.status === "done") {
      return { ok: false, duplicateBlocked: true, error: "Guardrail: identical request was already completed in WhatsApp tab." };
    }
  }
  if (hasConsumedDomKey(`req:${rid}`)) {
    map.set(rid, { status: "done", at: now, ok: true });
    return { ok: false, duplicateBlocked: true, error: "Guardrail: identical request was already completed in WhatsApp tab." };
  }
  if (markDone) {
    map.set(rid, { status: "done", at: now, ok: Boolean(cachedRes?.ok) });
    if (cachedRes?.ok || cachedRes?.sendAttempted || cachedRes?.duplicateBlocked) {
      persistConsumedDomKey(`req:${rid}`);
    }
  } else {
    map.set(rid, { status: "inflight", at: now });
  }
  if (map.size > 200) {
    for (const [k, v] of map.entries()) {
      if (now - v.at > 600000) map.delete(k);
    }
  }
  return null;
}

function releaseInflightRequest(requestId, finalRes = null) {
  const rid = String(requestId || "").trim();
  if (!rid) return;
  const map = window.__waHandledRequests || (window.__waHandledRequests = new Map());
  if (finalRes?.ok || finalRes?.sendAttempted || finalRes?.duplicateBlocked) {
    map.set(rid, { status: "done", at: Date.now(), ok: true });
    persistConsumedDomKey(`req:${rid}`);
  } else {
    map.delete(rid);
  }
}

function matchTitleScore(actual, target) {
  const a = normalizeName(actual);
  const t = normalizeName(target);
  if (!a || !t || extractInviteCode(target)) return 0;
  if (a === t) return 100;
  const ca = a.replace(/[^a-z0-9]/g, "");
  const ct = t.replace(/[^a-z0-9]/g, "");
  if (!ca || !ct) return 0;
  if (ca === ct) return 95;
  if (ca.length >= 6 && ct.length >= 6 && (a.includes(t) || ca.includes(ct))) {
    return 85;
  }
  const minPrefixLen = Math.max(10, Math.floor(ct.length * 0.55));
  if ((t.startsWith(a) && a.length >= minPrefixLen) || (ct.startsWith(ca) && ca.length >= minPrefixLen)) {
    return 75;
  }
  const targetPrefix = normalizeName(target.split(/<>|:/)[0]).replace(/[^a-z0-9]/g, "");
  if (targetPrefix.length >= 6 && (ca === targetPrefix || ca.startsWith(targetPrefix))) {
    return 70;
  }
  const actualPrefix = normalizeName(String(actual || "").split(/<>|:/)[0]).replace(/[^a-z0-9]/g, "");
  if (
    actualPrefix.length >= 9 &&
    /[<>:]|cautio/i.test(String(actual || "")) &&
    /[<>:]|cautio/i.test(String(target || "")) &&
    targetPrefix.startsWith(actualPrefix)
  ) {
    return 68;
  }
  return 0;
}

function titleMatches(actual, target) {
  return matchTitleScore(actual, target) > 0;
}

function getActiveChatTitle() {
  const main = document.querySelector("#main");
  if (!main) return "";
  const header = main.querySelector("header");
  if (header) {
    const candidates = [
      ...header.querySelectorAll('[data-testid="conversation-info-header-chat-title"]'),
      ...header.querySelectorAll('span[title]'),
      ...header.querySelectorAll('span[dir="auto"]'),
    ];
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const t = (el.getAttribute("title") || el.textContent || "").trim();
      if (t && !/^(click here|tap here|online|typing|last seen|select messages|group info)/i.test(t)) {
        return t;
      }
    }
  }
  const composer = main.querySelector('footer div[contenteditable="true"][aria-label], footer [role="textbox"][aria-label]');
  if (composer) {
    const lbl = (composer.getAttribute("aria-label") || "").trim();
    const m = lbl.match(/^Type a message to(?: group)?\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  return "";
}

function getFileInputContext(input) {
  const row =
    input.closest('[role="menuitem"], [role="option"], li, [role="button"], button, label') ||
    input.parentElement?.parentElement ||
    input.parentElement;
  const text = (
    (row?.textContent || "") +
    " " +
    (row?.getAttribute?.("aria-label") || "") +
    " " +
    (input.getAttribute("aria-label") || "")
  )
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const icons = Array.from(row?.querySelectorAll?.("[data-icon]") || [])
    .map((el) => (el.getAttribute("data-icon") || "").toLowerCase())
    .join(" ");
  return {
    row,
    text,
    icons,
    accept: (input.getAttribute("accept") || "").toLowerCase(),
  };
}

function isDisallowedFileInput(ctx) {
  const labelAndIcons = `${ctx.text} ${ctx.icons}`;
  if (/sticker|avatar|profile|emoji|catalog|contact|poll|document|audio/.test(labelAndIcons)) {
    return true;
  }
  if (ctx.accept === "*" || ctx.accept === "*/*") return true;
  if (!ctx.accept.includes("image") && !ctx.accept.includes("video")) return true;
  return false;
}

function analyseWhatsAppUI() {
  const st = getStatus();
  const rectSummary = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  };

  const footerButtons = Array.from(document.querySelectorAll('#main footer button, #main footer [role="button"]'))
    .filter(isVisible)
    .map((b) => {
      const icon = b.querySelector("[data-icon]");
      const svgTitle = b.querySelector("svg title")?.textContent?.trim() || "";
      return {
        tag: b.tagName,
        role: b.getAttribute("role") || "",
        ariaLabel: b.getAttribute("aria-label") || "",
        title: b.getAttribute("title") || "",
        dataIcon: icon ? icon.getAttribute("data-icon") : (b.getAttribute("data-icon") || ""),
        svgTitle,
        rect: rectSummary(b),
      };
    });

  const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')).map((i) => {
    const ctx = getFileInputContext(i);
    return {
      accept: ctx.accept,
      multiple: !!i.multiple,
      inMain: !!i.closest("#main"),
      inMenu: !!i.closest('[role="application"], [role="menu"], ul'),
      rowText: ctx.text.slice(0, 80),
      rowIcons: ctx.icons,
      disallowed: isDisallowedFileInput(ctx),
    };
  });

  const sendRaw = [
    ...document.querySelectorAll('[aria-label*="send" i], [title*="send" i], [data-icon*="send" i]'),
    ...Array.from(document.querySelectorAll("svg title"))
      .filter((t) => /send/i.test(t.textContent || ""))
      .map((t) => t.closest('button, [role="button"], svg') || t),
  ];
  const seenSend = new Set();
  const sendCandidates = [];
  for (const el of sendRaw) {
    if (!el || seenSend.has(el) || !isVisible(el)) continue;
    seenSend.add(el);
    sendCandidates.push({
      tag: el.tagName,
      role: el.getAttribute("role") || "",
      ariaLabel: el.getAttribute("aria-label") || "",
      dataIcon: el.getAttribute("data-icon") || "",
      inFooter: !!el.closest("footer"),
      inMain: !!el.closest("#main"),
      inDialog: !!el.closest('[role="dialog"], [aria-modal="true"]'),
      rect: rectSummary(el),
    });
  }

  const editables = Array.from(
    document.querySelectorAll('input:not([type="hidden"]):not([type="file"]), div[contenteditable="true"], [role="textbox"]')
  )
    .filter(isVisible)
    .map((el) => ({
      tag: el.tagName,
      ariaLabel: el.getAttribute("aria-label") || "",
      placeholder: el.getAttribute("aria-placeholder") || el.getAttribute("placeholder") || "",
      inSide: !!el.closest("#side"),
      inFooter: !!el.closest("footer"),
      textLen: (el.value ?? el.textContent ?? "").trim().length,
      rect: rectSummary(el),
    }));

  const firstChatRow = document.querySelector('#pane-side [role="listitem"], #pane-side [role="row"], #pane-side [role="button"]');
  const firstRowInfo = firstChatRow
    ? {
        tag: firstChatRow.tagName,
        role: firstChatRow.getAttribute("role") || "",
        tabIndex: firstChatRow.getAttribute("tabindex") || "",
        rect: rectSummary(firstChatRow),
      }
    : null;

  const visibleChats = Array.from(
    document.querySelectorAll('#pane-side [role="listitem"] span[title], #pane-side [role="row"] span[title], #pane-side span[title]')
  )
    .filter((s) => isVisible(s) && !s.closest("#main"))
    .map((s) => (s.getAttribute("title") || "").trim())
    .filter((t, i, arr) => t && !/^(All|Unread|Favourites|Favorites|Groups)$/i.test(t) && arr.indexOf(t) === i)
    .slice(0, 12);

  return {
    ok: true,
    waVersion: WA_CONTENT_VERSION,
    timestamp: new Date().toISOString(),
    url: location.href,
    status: st,
    activeChatTitle: getActiveChatTitle(),
    visibleChats,
    footerButtons,
    fileInputs,
    sendCandidates,
    editables,
    firstRowInfo,
    mediaPreviewOpen: isMediaPreviewOpen(),
    hasCaptionBox: !!findMediaCaptionBox(),
  };
}

async function analyseWhatsAppWithAttachProbe() {
  const previewAlready = isMediaPreviewOpen();
  if (!previewAlready) {
    const attachBtn = findAttachButton();
    if (attachBtn && !document.querySelector('[role="application"], [role="menu"] input[type="file"]')) {
      attachBtn.click();
      await sleep(550);
      const report = analyseWhatsAppUI();
      // Close the attach popup cleanly via Escape or toggling attach again
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      await sleep(200);
      if (document.querySelector('[role="menu"] input[type="file"]')) {
        attachBtn.click();
      }
      return report;
    }
  }
  return analyseWhatsAppUI();
}

function clearEditableViaMainWorld(targetKind = "caption") {
  return new Promise((resolve) => {
    try {
      if (!chrome?.runtime?.sendMessage) return resolve(false);
      chrome.runtime.sendMessage({ type: "WA_MAIN_CLEAR_EDITABLE", targetKind }, (res) => {
        if (chrome.runtime.lastError) return resolve(false);
        resolve(!!(res && res.ok));
      });
    } catch {
      resolve(false);
    }
  });
}

async function clearContentEditableStrict(el) {
  const targetKind = el && el.closest("#main footer") ? "footer" : "caption";
  if ((el.textContent || "").trim().length === 0) return true;
  for (let attempt = 0; attempt < 3; attempt++) {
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
    if ((el.textContent || "").trim().length === 0) return true;
    await sleep(25);
    if ((el.textContent || "").trim().length === 0) return true;

    try {
      el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, inputType: "deleteContentBackward", data: null }));
    } catch {}
    if ((el.textContent || "").trim().length === 0) return true;
    await sleep(25);
    if ((el.textContent || "").trim().length === 0) return true;

    await clearEditableViaMainWorld(targetKind);
    if ((el.textContent || "").trim().length === 0) return true;
    await sleep(35);
    if ((el.textContent || "").trim().length === 0) return true;
  }
  return (el.textContent || "").trim().length === 0;
}

async function setInputValue(el, text) {
  el.focus();
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
    try { el.select?.(); } catch {}
    try {
      document.execCommand("selectAll", false, null);
      document.execCommand("delete", false, null);
    } catch {}
    if ((el.value || "") !== "") {
      await sleep(15);
    }

    if (!text) {
      if ((el.value || "") !== "") {
        const proto = el.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, "");
        else el.value = "";
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward", data: null }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return true;
    }

    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, text);
    } catch {}
    if (!inserted || el.value !== text) {
      const prevVal = el.value;
      const proto = el.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, text);
      else el.value = text;
      try {
        if (el._valueTracker) el._valueTracker.setValue(prevVal === text ? "" : prevVal);
      } catch {}
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return true;
  }

  // ContentEditable / Lexical editor: guarantee empty before pasting, and verify exact non-concatenated text
  const expectedNorm = normalizeName(text);
  for (let pass = 0; pass < 2; pass++) {
    const cleared = await clearContentEditableStrict(el);
    if (!text) return cleared;
    if (!cleared) continue;

    let pasteAccepted = false;
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        })
      );
      if ((el.textContent || "").trim().length > 0) {
        pasteAccepted = true;
      } else {
        await sleep(25);
        if ((el.textContent || "").trim().length === 0) {
          await sleep(55);
        }
        if ((el.textContent || "").trim().length > 0) {
          pasteAccepted = true;
        }
      }
    } catch {}

    if (!pasteAccepted) {
      document.execCommand("insertText", false, text);
      if ((el.textContent || "").trim().length === 0) {
        await sleep(30);
      }
    }

    const actualNorm = normalizeName(el.textContent || "");
    if (actualNorm === expectedNorm || (expectedNorm && actualNorm.length <= expectedNorm.length + 6 && actualNorm.includes(expectedNorm))) {
      return true;
    }
  }
  return normalizeName(el.textContent || "") === expectedNorm;
}

function findSearchBox() {
  const selectors = [
    '#side div[contenteditable="true"][data-tab]',
    '#side div[contenteditable="true"]',
    '#side input[type="text"]',
    '#side input[type="search"]',
    '#side input:not([type="hidden"]):not([type="file"]):not([type="checkbox"])',
    '#side [role="textbox"]',
    '[aria-label*="Search input" i]',
    '[aria-label*="Search or start" i][contenteditable="true"]',
    '[aria-label*="Search or start" i] input',
    '[aria-label*="Search" i][role="textbox"]',
    'div[title*="Search input" i]',
    'input[placeholder*="Search" i]',
    '[data-testid*="search" i] [contenteditable="true"]',
    '[data-testid*="search" i] input',
    '[data-tab="3"][contenteditable="true"]',
  ];
  for (const sel of selectors) {
    const matches = Array.from(document.querySelectorAll(sel));
    const el = matches.find(isInViewport) || matches.find(isVisible);
    if (el) return el;
  }
  const allCandidates = Array.from(
    document.querySelectorAll('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]), div[contenteditable="true"], [role="textbox"]')
  );
  return allCandidates.find((el) => {
    if (!isInViewport(el)) return false;
    if (el.closest("#main") || el.closest("footer")) return false;
    const r = el.getBoundingClientRect();
    return r.left < window.innerWidth * 0.55 && r.top >= 15 && r.top < 320 && r.width > 60;
  }) || null;
}

function findChatRowElement(span) {
  if (!span) return null;
  const directRow = span.closest('[role="listitem"], [role="row"]');
  if (directRow) return directRow;
  let cur = span.parentElement;
  while (cur && cur !== document.body && !cur.closest("#main")) {
    const r = cur.getBoundingClientRect();
    if (r.height >= 42 && r.height <= 180) {
      if (cur.matches('[tabindex="-1"], [tabindex="0"], [role="button"], [role="gridcell"]')) {
        return cur;
      }
    }
    if (r.height > 180) break;
    cur = cur.parentElement;
  }
  return null;
}

function findVisibleChatSpan(groupName) {
  if (!normalizeName(groupName) || extractInviteCode(groupName)) return null;

  const rowPrimarySpans = new Map();
  const spans = Array.from(document.querySelectorAll(
    '#pane-side span[title], [aria-label="Chat list"] span[title], [aria-label*="Search results" i] span[title], #side [role="listitem"] span[title], #side [role="row"] span[title], #side [role="button"] span[title]'
  )).filter((s) => {
    if (!isVisible(s) || s.closest("#main")) return false;
    const title = (s.getAttribute("title") || "").trim();
    if (!title || /^(All|Unread|Favourites|Favorites|Groups|Chats|Contacts|Messages)$/i.test(title)) return false;
    const row = findChatRowElement(s);
    if (row) {
      if (row.getBoundingClientRect().height < 42) return false;
      // Only consider the first/uppermost title span per chat row (skip message sender/preview spans)
      const prev = rowPrimarySpans.get(row);
      if (prev && prev !== s) {
        const pr = prev.getBoundingClientRect();
        const sr = s.getBoundingClientRect();
        if (sr.top >= pr.top + 8) return false;
      }
      rowPrimarySpans.set(row, s);
    }
    return true;
  });

  let bestSpan = null;
  let bestScore = 0;
  for (const s of spans) {
    const score = matchTitleScore(s.getAttribute("title"), groupName);
    if (score > bestScore) {
      bestScore = score;
      bestSpan = s;
      if (score === 100) break;
    }
  }
  return bestSpan;
}

function dispatchRealClick(target) {
  if (!target || !target.isConnected) return;
  try { target.scrollIntoView({ block: "center", inline: "nearest" }); } catch {}
  const r = target.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  const cx = Math.max(4, Math.round(r.left + Math.max(2, r.width / 2)));
  const cy = Math.max(4, Math.round(r.top + Math.max(2, r.height / 2)));
  const ptrOpts = { bubbles: true, cancelable: true, view: window, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: cx, clientY: cy, button: 0, buttons: 1 };
  const mouseOpts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1, detail: 1, which: 1 };
  try {
    target.dispatchEvent(new PointerEvent("pointerover", ptrOpts));
    target.dispatchEvent(new PointerEvent("pointerdown", ptrOpts));
  } catch {}
  target.dispatchEvent(new MouseEvent("mouseover", mouseOpts));
  target.dispatchEvent(new MouseEvent("mousedown", mouseOpts));
  try { target.dispatchEvent(new PointerEvent("pointerup", { ...ptrOpts, buttons: 0 })); } catch {}
  target.dispatchEvent(new MouseEvent("mouseup", { ...mouseOpts, buttons: 0 }));
  target.dispatchEvent(new MouseEvent("click", { ...mouseOpts, buttons: 0 }));
}

function clickChatViaMainWorld(groupName, strategyIdx = 0) {
  return new Promise((resolve) => {
    try {
      if (!chrome?.runtime?.sendMessage) return resolve({ ok: false });
      chrome.runtime.sendMessage({ type: "WA_MAIN_CLICK_CHAT", groupName, strategyIdx }, (res) => {
        if (chrome.runtime.lastError) return resolve({ ok: false });
        resolve(res || { ok: false });
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

async function clickChatSpan(span, expectedName = "", trace = null) {
  const targetName = expectedName || (span?.getAttribute("title") || "").trim();
  const clickSteps = trace ? (trace.clickSteps || (trace.clickSteps = [])) : null;

  // Strategy 1: Execute click & React handler invocation in MAIN world with live DOM lookup each step
  for (let sIdx = 0; sIdx < 4; sIdx++) {
    const ts = Date.now();
    const mainRes = await clickChatViaMainWorld(targetName, sIdx);
    if (mainRes && mainRes.ok) {
      const waitMs = sIdx === 2 ? 750 : (sIdx === 0 ? 650 : 550);
      const switched = await waitForFn(() => {
        const cur = getActiveChatTitle();
        if (expectedName) return titleMatches(cur, expectedName) ? cur : null;
        return cur || null;
      }, waitMs);
      if (clickSteps) {
        clickSteps.push(`m${sIdx}:${mainRes.strategy || "?"}:hit=${mainRes.hadHitInRow ? 1 : 0}:${Date.now() - ts}ms:${switched ? "OK" : "no"}`);
      }
      if (expectedName && switched) {
        return switched;
      }
      if (!expectedName && switched) return switched;
    } else if (clickSteps) {
      clickSteps.push(`m${sIdx}:skip:${mainRes?.reason || "fail"}:${Date.now() - ts}ms`);
    }
  }

  // Strategy 2: Re-query fresh connected elements in isolated world (never click detached nodes)
  const selectors = [
    (s) => {
      const row = findChatRowElement(s);
      return row?.querySelector?.('[role="button"], button, [tabindex="0"], [role="gridcell"]') || null;
    },
    (s) => s.closest('[role="gridcell"]'),
    (s) => s.closest('[role="row"]'),
    (s) => s.closest('[role="button"], [tabindex="0"], [tabindex="-1"]'),
    (s) => findChatRowElement(s),
    (s) => s,
  ];

  const seen = new Set();
  for (let i = 0; i < selectors.length; i++) {
    const liveSpan = (targetName ? findVisibleChatSpan(targetName) : null) || (span?.isConnected ? span : null);
    if (!liveSpan) break;
    const target = selectors[i](liveSpan);
    if (!target || !target.isConnected || !isVisible(target) || target.closest("#main") || seen.has(target)) continue;
    seen.add(target);
    const ts = Date.now();
    dispatchRealClick(target);
    const switched = await waitForFn(() => {
      const cur = getActiveChatTitle();
      if (expectedName) return titleMatches(cur, expectedName) ? cur : null;
      return cur || null;
    }, 500);
    if (clickSteps) {
      clickSteps.push(`i${i}:${target.tagName}:${Date.now() - ts}ms:${switched ? "OK" : "no"}`);
    }
    if (expectedName && switched) {
      return switched;
    }
  }
  return getActiveChatTitle();
}

async function tryOpenCachedChat({ invite_code, cached_title, group_name }) {
  const t0 = Date.now();
  const timings = { mode: "cache", steps: [] };
  const st = getStatus();
  if (!st.connected) return { ok: false, opened: false, state: st.state, timings };

  const stored = loadInviteMap();
  const seen = new Set();
  const candidates = [cached_title, invite_code ? stored[invite_code] : "", group_name]
    .map((x) => String(x || "").trim())
    .filter((x) => {
      if (!x || extractInviteCode(x)) return false;
      const k = normalizeName(x);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

  const current = getActiveChatTitle();
  for (const cand of candidates) {
    if (titleMatches(current, cand)) {
      if (invite_code && current) saveInviteTitle(invite_code, current);
      timings.steps.push(`already_open:${Date.now() - t0}ms`);
      return { ok: true, opened: true, title: current, timings };
    }
  }

  await closeMediaPreviewIfOpen();

  for (const cand of candidates) {
    const span = findVisibleChatSpan(cand);
    if (span) {
      const tc = Date.now();
      const openedTitle = await clickChatSpan(span, cand, timings);
      timings.steps.push(`visible_click:${cand}:${Date.now() - tc}ms:${titleMatches(openedTitle, cand) ? "OK" : "no"}`);
      if (titleMatches(openedTitle, cand)) {
        if (invite_code && openedTitle) saveInviteTitle(invite_code, openedTitle);
        return { ok: true, opened: true, title: openedTitle, timings };
      }
    }
  }

  // Search WhatsApp sidebar silently in the background before resorting to accept?code= navigation
  for (const cand of candidates) {
    const ts = Date.now();
    try {
      const openedTitle = await openGroupChat(cand, timings);
      timings.steps.push(`search_open:${cand}:${Date.now() - ts}ms:${titleMatches(openedTitle, cand) ? "OK" : "no"}`);
      if (titleMatches(openedTitle, cand)) {
        if (invite_code && openedTitle) saveInviteTitle(invite_code, openedTitle);
        return { ok: true, opened: true, title: openedTitle, timings };
      }
    } catch (e) {
      timings.steps.push(`search_err:${cand}:${Date.now() - ts}ms:${String(e?.message || e).slice(0, 80)}`);
    }
  }

  timings.totalMs = Date.now() - t0;
  return { ok: false, opened: false, timings };
}

async function resolveInviteLinkAndWait(inviteCode, groupName = "") {
  await sleep(600);
  const start = Date.now();
  let sawModal = false;
  while (Date.now() - start < 35000) {
    const modal = Array.from(
      document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-animate-modal-popup="true"]')
    ).find(isVisible);

    if (modal) {
      sawModal = true;
      const txt = (modal.textContent || "").toLowerCase();
      if (
        /invite link.*(reset|invalid|expired|revoked)|couldn'?t join|unable to join|link is invalid|no longer active/.test(txt)
      ) {
        throw new Error("WhatsApp group invite link is invalid, expired, or was reset.");
      }
      const buttons = Array.from(modal.querySelectorAll('button, [role="button"]')).filter(isVisible);
      const actionBtn = buttons.find((b) =>
        /^(view group|join group|view chat|join chat|join)$/i.test((b.textContent || "").trim())
      );
      if (actionBtn) {
        actionBtn.click();
        await sleep(800);
        continue;
      }
    }

    const composer = document.querySelector('#main footer div[contenteditable="true"], #main footer [role="textbox"]');
    const elapsed = Date.now() - start;
    if (!modal && composer && isVisible(composer) && (sawModal || elapsed > 1800 || (groupName && titleMatches(getActiveChatTitle(), groupName)))) {
      await sleep(200);
      const title = getActiveChatTitle();
      if (!title) {
        await sleep(300);
        continue;
      }
      if (!sawModal && groupName && !titleMatches(title, groupName)) {
        throw new Error(`Invite link opened '${title}' which does not match expected group '${groupName}'. Aborted before sending.`);
      }
      if (inviteCode && title && (sawModal || (groupName && titleMatches(title, groupName)))) {
        saveInviteTitle(inviteCode, title);
      }
      return title;
    }
    await sleep(250);
  }
  throw new Error("Timed out opening WhatsApp group from invite link.");
}

function getPrimaryVisibleChatTitles(limit = 6) {
  const rowPrimarySpans = new Map();
  const spans = Array.from(document.querySelectorAll(
    '#pane-side [role="listitem"] span[title], #pane-side [role="row"] span[title], #pane-side span[title], #side [role="listitem"] span[title], #side [role="button"] span[title]'
  )).filter((s) => {
    if (!isVisible(s) || s.closest("#main")) return false;
    const title = (s.getAttribute("title") || "").trim();
    if (!title || /^(All|Unread|Favourites|Favorites|Groups|Chats|Contacts|Messages)$/i.test(title)) return false;
    const row = findChatRowElement(s);
    if (row) {
      if (row.getBoundingClientRect().height < 42) return false;
      const prev = rowPrimarySpans.get(row);
      if (prev && prev !== s && s.getBoundingClientRect().top >= prev.getBoundingClientRect().top + 8) return false;
      rowPrimarySpans.set(row, s);
    }
    return true;
  });
  return spans
    .map((s) => (s.getAttribute("title") || "").trim())
    .filter((t, i, arr) => t && arr.indexOf(t) === i)
    .slice(0, limit);
}

function setSearchViaMainWorld(text) {
  return new Promise((resolve) => {
    try {
      if (!chrome?.runtime?.sendMessage) return resolve(false);
      chrome.runtime.sendMessage({ type: "WA_MAIN_SET_SEARCH", text }, (res) => {
        if (chrome.runtime.lastError) return resolve(false);
        resolve(!!(res && res.ok));
      });
    } catch {
      resolve(false);
    }
  });
}

function findSideSearchClearButton() {
  const side = document.querySelector("#side") || document;
  const btns = Array.from(side.querySelectorAll('button, [role="button"], [data-icon]')).filter((el) => {
    if (!isVisible(el) || el.closest("#main")) return false;
    const r = el.getBoundingClientRect();
    if (r.top > 220 || r.width > 80) return false;
    const meta = [
      el.getAttribute("aria-label") || "",
      el.getAttribute("title") || "",
      el.getAttribute("data-icon") || "",
      el.querySelector("svg title")?.textContent || "",
      el.querySelector("[data-icon]")?.getAttribute("data-icon") || "",
    ].join(" ");
    return /cancel search|clear|x-alt|ic-close|close-search|arrow-back|back/i.test(meta);
  });
  return btns[0] || null;
}

async function findChatByScrollingPane(groupName) {
  const direct = findVisibleChatSpan(groupName);
  if (direct) return direct;
  const pane = document.querySelector("#pane-side");
  if (!pane || pane.scrollHeight <= pane.clientHeight + 20) return null;
  const origTop = pane.scrollTop;
  const step = Math.max(280, Math.floor((pane.clientHeight || 500) * 0.8));
  const maxTop = Math.min(pane.scrollHeight, 3200);
  let steps = 0;
  for (let top = 0; top <= maxTop && steps < 5; top += step, steps++) {
    pane.scrollTop = top;
    await sleep(90);
    const hit = findVisibleChatSpan(groupName);
    if (hit) return hit;
  }
  pane.scrollTop = origTop;
  return null;
}

async function applySearchQueryAndFind(searchBox, queryText, groupName, waitMs = 2600, trace = null) {
  const searchSteps = trace ? (trace.searchSteps || (trace.searchSteps = [])) : null;
  const isNativeInput = searchBox && (searchBox.tagName === "INPUT" || searchBox.tagName === "TEXTAREA");
  if (isNativeInput) {
    // Run MAIN-world value + _valueTracker update FIRST so isolated world doesn't desync React's tracker
    const ts = Date.now();
    const usedMain = await setSearchViaMainWorld(queryText);
    if (usedMain) {
      const m1 = await waitForFn(() => findVisibleChatSpan(groupName), waitMs);
      if (searchSteps) searchSteps.push(`main_q:${queryText}:${Date.now() - ts}ms:${m1 ? "OK" : "miss"}`);
      if (m1) return m1;
      // If MAIN-world already wrote the exact query into the native <input>, avoid a redundant second full wait.
      const liveVal = String((findSearchBox() || searchBox)?.value || "").trim();
      if (liveVal === String(queryText || "").trim()) {
        return null;
      }
    }
  }

  const ts2 = Date.now();
  await setInputValue(searchBox, queryText);
  let match = await waitForFn(() => findVisibleChatSpan(groupName), waitMs);
  if (searchSteps) searchSteps.push(`iso_q:${queryText}:${Date.now() - ts2}ms:${match ? "OK" : "miss"}`);
  if (!match && !isNativeInput) {
    const ts3 = Date.now();
    const usedMain = await setSearchViaMainWorld(queryText);
    if (usedMain) {
      match = await waitForFn(() => findVisibleChatSpan(groupName), waitMs);
      if (searchSteps) searchSteps.push(`main_fb:${queryText}:${Date.now() - ts3}ms:${match ? "OK" : "miss"}`);
    }
  }
  return match;
}

async function openGroupChat(groupName, trace = null) {
  if (titleMatches(getActiveChatTitle(), groupName)) return getActiveChatTitle();

  const directSpan = findVisibleChatSpan(groupName);
  if (directSpan) {
    const directTitle = await clickChatSpan(directSpan, groupName, trace);
    if (titleMatches(directTitle, groupName)) return directTitle;
  }

  let searchBox = findSearchBox();
  if (!searchBox) {
    const triggerSelectors = [
      '#side button[aria-label*="Search" i]',
      '#side [data-icon*="search" i]',
      'button[aria-label*="Search" i]',
      '[data-icon="search"]',
      '[data-icon="search-refreshed"]',
      '[aria-label*="Search or start" i]',
    ];
    for (const sel of triggerSelectors) {
      const trigger = Array.from(document.querySelectorAll(sel)).find(isVisible);
      if (trigger) {
        (trigger.closest("button, [role='button']") || trigger).click();
        await sleep(350);
        if (
          document.activeElement &&
          (document.activeElement.tagName === "INPUT" || document.activeElement.isContentEditable) &&
          !document.activeElement.closest("#main")
        ) {
          searchBox = document.activeElement;
          break;
        }
        searchBox = findSearchBox();
        if (searchBox) break;
      }
    }
    if (!searchBox) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "/", code: "Slash", ctrlKey: true, altKey: true, bubbles: true }));
      await sleep(350);
      if (
        document.activeElement &&
        (document.activeElement.tagName === "INPUT" || document.activeElement.isContentEditable) &&
        !document.activeElement.closest("#main")
      ) {
        searchBox = document.activeElement;
      } else {
        searchBox = await waitForFn(findSearchBox, 3500);
      }
    }
  }
  if (!searchBox) {
    const allInputs = document.querySelectorAll('input, [contenteditable="true"], [role="textbox"]').length;
    throw new Error(`WhatsApp search box not found (page inputs: ${allInputs}). Paste the WhatsApp Group Invite Link (https://chat.whatsapp.com/...) in Client Mapping to skip search!`);
  }

  const clearBtn = findSideSearchClearButton();
  if (clearBtn && (searchBox.value || searchBox.textContent || "").trim()) {
    clearBtn.click();
    await waitForFn(() => !((findSearchBox()?.value || findSearchBox()?.textContent || "").trim()) ? true : null, 450);
    searchBox = findSearchBox() || searchBox;
  }
  if ((searchBox.value || searchBox.textContent || "").trim()) {
    await setSearchViaMainWorld("");
    if ((searchBox.value || searchBox.textContent || "").trim()) {
      await setInputValue(searchBox, "");
    }
  }

  searchBox.click();
  if (
    document.activeElement &&
    (document.activeElement.tagName === "INPUT" || document.activeElement.isContentEditable) &&
    !document.activeElement.closest("#main")
  ) {
    searchBox = document.activeElement;
  }

  let match = await applySearchQueryAndFind(searchBox, groupName, groupName, 3200, trace);
  if (!match) {
    const shortQuery = groupName.split(/<>|:/)[0].trim();
    if (shortQuery.length >= 4 && normalizeName(shortQuery) !== normalizeName(groupName)) {
      match = await applySearchQueryAndFind(searchBox, shortQuery, groupName, 2200, trace);
    }
    if (!match) {
      const words = shortQuery.split(/\s+/).filter(Boolean);
      const twoWordQuery = words.length >= 3 ? words.slice(0, 2).join(" ") : "";
      if (twoWordQuery.length >= 7 && normalizeName(twoWordQuery) !== normalizeName(shortQuery)) {
        match = await applySearchQueryAndFind(searchBox, twoWordQuery, groupName, 1800, trace);
      }
    }
  }
  if (!match) {
    const clr = findSideSearchClearButton();
    if (clr) {
      clr.click();
      await waitForFn(() => !((findSearchBox()?.value || findSearchBox()?.textContent || "").trim()) ? true : null, 400);
    } else if (searchBox) {
      await setSearchViaMainWorld("");
      if ((searchBox.value || searchBox.textContent || "").trim()) {
        await setInputValue(searchBox, "");
      }
    }
    match = await findChatByScrollingPane(groupName);
  }
  if (!match) {
    const visibleTitles = getPrimaryVisibleChatTitles(6);
    throw new Error(`WhatsApp group '${groupName}' not found [v${WA_CONTENT_VERSION}] (visible chats: ${visibleTitles.join(" | ") || "none"})`);
  }

  const matchedTitle = (match.getAttribute("title") || "").trim();
  let active = await clickChatSpan(match, groupName, trace);
  if (!titleMatches(active, groupName)) {
    // Re-query in case virtualized search row re-mounted
    match = findVisibleChatSpan(groupName) || match;
    active = await clickChatSpan(match, groupName, trace);
  }
  if (!titleMatches(active, groupName) && searchBox && titleMatches(matchedTitle, groupName)) {
    // Keyboard navigation fallback if search list didn't respond to pointer click
    searchBox.focus();
    searchBox.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true }));
    await sleep(80);
    searchBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    const kbSwitched = await waitForFn(() => {
      const cur = getActiveChatTitle();
      return titleMatches(cur, groupName) ? cur : null;
    }, 1500);
    if (kbSwitched) active = kbSwitched;
  }
  if (!titleMatches(active, groupName)) {
    throw new Error(`ABORTED [v${WA_CONTENT_VERSION}]: Could not switch WhatsApp chat to '${groupName}' (clicked='${matchedTitle || "none"}', active='${active || "none"}'). Click the group once manually or paste its invite link in Client Mapping.`);
  }
  return active;
}

function findAttachButton() {
  const selectors = [
    '#main footer button[title="Attach" i]',
    '#main footer button[aria-label="Attach" i]',
    '#main footer button[aria-label="Add" i]',
    '#main footer [data-icon="plus-rounded"]',
    '#main footer [data-icon="plus"]',
    '#main footer [data-icon="clip"]',
    '#main footer [data-icon*="attach" i]',
    'button[title="Attach" i]',
    'button[aria-label="Attach" i]',
    '[data-icon="plus-rounded"]',
    '[data-icon="plus"]',
    '[data-icon="clip"]',
  ];
  for (const sel of selectors) {
    const el = Array.from(document.querySelectorAll(sel)).find(isVisible);
    if (el) return el.closest("button, [role='button']") || el;
  }
  return null;
}

function findAnySendButton({ preferOutsideFooter = false } = {}) {
  const candidates = [];
  const add = (el) => {
    if (!el || !isVisible(el)) return;
    const btn = el.closest('button, [role="button"]') || el;
    if (!isVisible(btn)) return;
    if (!candidates.includes(btn)) candidates.push(btn);
  };

  const selectors = [
    'button[aria-label="Send" i]',
    '[role="button"][aria-label="Send" i]',
    'div[aria-label="Send" i]',
    'span[aria-label="Send" i]',
    '[data-icon="send"]',
    '[data-icon="wds-ic-send-filled"]',
    '[data-icon="wds-ic-send"]',
    '[data-icon="send-filled"]',
    '[data-icon*="send" i]',
  ];
  for (const sel of selectors) {
    document.querySelectorAll(sel).forEach(add);
  }
  document.querySelectorAll("svg title").forEach((t) => {
    if (/send/i.test((t.textContent || "").trim())) add(t.closest("svg"));
  });

  if (!candidates.length) return null;
  if (preferOutsideFooter) {
    const outside = candidates.find((b) => !b.closest("#main footer"));
    if (outside) return outside;
  }
  return candidates[candidates.length - 1];
}

function findMediaCaptionBox() {
  const specific = Array.from(
    document.querySelectorAll(
      '[aria-label*="caption" i], [aria-placeholder*="caption" i], [data-placeholder*="caption" i]'
    )
  ).filter((el) => isVisible(el) && !el.closest("#side"));
  if (specific.length) {
    const editable = specific.find((el) => el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA");
    if (editable) return editable;
    const nested = specific[0].querySelector('div[contenteditable="true"], [role="textbox"]');
    if (nested && isVisible(nested)) return nested;
  }

  const editables = Array.from(document.querySelectorAll('div[contenteditable="true"], [role="textbox"]')).filter(
    (el) => isVisible(el) && !el.closest("#side") && !el.closest("#main footer")
  );
  return editables[editables.length - 1] || null;
}

function isMediaPreviewOpen() {
  if (findMediaCaptionBox()) return true;

  const hasMediaTools = Array.from(
    document.querySelectorAll('[aria-label*="Add file" i], [data-icon*="hd" i], [aria-label*="HD" i]')
  ).some(isVisible);
  if (hasMediaTools) return true;

  const outsideSend = Array.from(
    document.querySelectorAll('button[aria-label="Send" i], [role="button"][aria-label="Send" i], [data-icon*="send" i]')
  ).some((el) => isVisible(el) && !el.closest("#main footer"));
  const hasLargeBlobImg = Array.from(document.querySelectorAll('img[src^="blob:"]')).some((img) => {
    if (!isVisible(img) || img.closest("#side")) return false;
    const r = img.getBoundingClientRect();
    return r.width > 90 && r.height > 60;
  });
  return outsideSend && hasLargeBlobImg;
}

function pickPhotosAndVideosInput(beforeInputs = []) {
  const all = Array.from(document.querySelectorAll('input[type="file"]'));
  const added = all.filter((i) => !beforeInputs.includes(i));
  const ordered = [...added, ...all.filter((i) => !added.includes(i))];

  const candidates = ordered
    .map((input) => ({ input, ctx: getFileInputContext(input) }))
    .filter(({ ctx }) => !isDisallowedFileInput(ctx));

  // Priority 1: Menu row explicitly labeled Photos / Videos / Gallery / Media
  const byLabel = candidates.find(
    ({ ctx }) => /photo|photos|video|gallery|media/.test(ctx.text) || /photo|media|gallery|image/.test(ctx.icons)
  );
  if (byLabel) return byLabel.input;

  // Priority 2: Accepts BOTH image and video (WhatsApp's Photos & Videos option)
  const bothImgVid = candidates.find(({ ctx }) => ctx.accept.includes("image") && ctx.accept.includes("video"));
  if (bothImgVid) return bothImgVid.input;

  // Priority 3: Newly mounted non-webp image/* input
  const cleanAdded = candidates.find(
    ({ input, ctx }) => added.includes(input) && ctx.accept.includes("image/*") && !ctx.accept.includes("webp")
  );
  if (cleanAdded) return cleanAdded.input;

  // Priority 4: Any non-excluded image/* without webp
  const cleanAny = candidates.find(({ ctx }) => ctx.accept.includes("image/*") && !ctx.accept.includes("webp"));
  return cleanAny?.input || null;
}

function findFooterComposer() {
  const els = Array.from(
    document.querySelectorAll('#main footer div[contenteditable="true"], #main footer [role="textbox"]')
  );
  return els.find(isVisible) || null;
}

function dataUrlToFile(dataUrl, filename) {
  const parts = String(dataUrl).split(",");
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
  const bin = atob(parts[1] || "");
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new File([arr], filename, { type: mime });
}

function findMediaPreviewCloseButton() {
  const btns = Array.from(document.querySelectorAll(
    'button, [role="button"], [data-icon="x"], [data-icon="x-viewer"], [data-icon="ic-close"]'
  )).filter((el) => isVisible(el) && !el.closest("#side") && !el.closest("#main footer"));
  for (const el of btns) {
    const btn = el.closest('button, [role="button"]') || el;
    const meta = [
      btn.getAttribute("aria-label") || "",
      btn.getAttribute("title") || "",
      btn.getAttribute("data-icon") || "",
      btn.querySelector("svg title")?.textContent || "",
      btn.querySelector("[data-icon]")?.getAttribute("data-icon") || "",
    ].join(" ");
    if (/close|x-viewer|ic-close|discard|cancel/i.test(meta)) {
      const r = btn.getBoundingClientRect();
      if (r.top < 260 && r.left > (window.innerWidth * 0.2)) return btn;
    }
  }
  return null;
}

async function closeMediaPreviewIfOpen() {
  if (!isMediaPreviewOpen()) return true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const closeBtn = findMediaPreviewCloseButton();
    if (closeBtn) {
      closeBtn.click();
    } else {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
    }
    const closed = await waitForFn(() => (!isMediaPreviewOpen() ? true : null), 900);
    if (closed) return true;
    const discardModal = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).find(isVisible);
    if (discardModal) {
      const discardBtn = Array.from(discardModal.querySelectorAll('button, [role="button"]'))
        .find((b) => /discard|close|yes|ok/i.test((b.textContent || "").trim()));
      if (discardBtn) {
        discardBtn.click();
        const closedAfterModal = await waitForFn(() => (!isMediaPreviewOpen() ? true : null), 900);
        if (closedAfterModal) return true;
      }
    }
  }
  return !isMediaPreviewOpen();
}

async function discardStagedPreview() {
  window.__waLastStage = null;
  const closed = await closeMediaPreviewIfOpen();
  return { ok: true, closed };
}

async function prepareForBackgroundNav() {
  window.__waLastStage = null;
  await closeMediaPreviewIfOpen();
  const composer = findFooterComposer();
  if (composer && (composer.textContent || "").trim()) {
    await clearContentEditableStrict(composer);
  }
  return { ok: true };
}

async function attachImagesToWhatsApp(images) {
  if (isMediaPreviewOpen()) {
    const closed = await closeMediaPreviewIfOpen();
    if (!closed) return false;
  }

  const dt = new DataTransfer();
  let hasVideo = false;
  images.forEach((imgDataUrl, idx) => {
    const mimeMatch = String(imgDataUrl).split(",")[0].match(/:(.*?);/);
    const mime = (mimeMatch ? mimeMatch[1] : "image/jpeg").toLowerCase();
    const isVid = mime.startsWith("video/");
    if (isVid) hasVideo = true;
    const ext = mime.includes("webm")
      ? "webm"
      : mime.includes("quicktime")
        ? "mov"
        : mime.includes("mp4") || isVid
          ? "mp4"
          : mime.includes("png")
            ? "png"
            : mime.includes("webp")
              ? "webp"
              : "jpg";
    dt.items.add(dataUrlToFile(imgDataUrl, `cautio_${idx + 1}.${ext}`));
  });

  // Way 1: Try Attach -> Photos & Videos input FIRST with strict label/sticker exclusion.
  // Once a valid input/paste mechanism dispatches, NEVER stack a second mechanism on top (prevents double-media preview).
  const beforeInputs = Array.from(document.querySelectorAll('input[type="file"]'));
  const attachBtn = findAttachButton();
  let fileInput = null;
  if (attachBtn) {
    if (attachBtn.getAttribute("aria-expanded") !== "true") {
      attachBtn.click();
    }
    fileInput = await waitForFn(() => pickPhotosAndVideosInput(beforeInputs), 2500);
  } else {
    fileInput = pickPhotosAndVideosInput(beforeInputs);
  }

  if (fileInput) {
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    const opened = await waitForFn(() => (findMediaCaptionBox() || isMediaPreviewOpen() ? true : null), hasVideo ? 25000 : 18000);
    if (opened || isMediaPreviewOpen()) return true;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    await sleep(150);
    // Do NOT fall through to paste/drop after dispatching change on a real file input;
    // in throttled background tabs React may still be decoding the first file.
    return isMediaPreviewOpen();
  }

  if (findMediaCaptionBox() || isMediaPreviewOpen()) return true;

  // Way 2: Native ClipboardEvent paste into composer (only when no Photos & Videos input was matched)
  const composer = findFooterComposer();
  let pasteDispatched = false;
  if (composer) {
    composer.focus();
    try {
      pasteDispatched = composer.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        })
      );
      const opened = await waitForFn(() => (findMediaCaptionBox() || isMediaPreviewOpen() ? true : null), hasVideo ? 12000 : 7000);
      if (opened || isMediaPreviewOpen()) return true;
    } catch {}
  }

  if (findMediaCaptionBox() || isMediaPreviewOpen()) return true;
  if (pasteDispatched) return isMediaPreviewOpen();

  // Way 3: Drag & Drop onto #main (only if neither fileInput nor paste handled it)
  const dropTarget = document.querySelector("#main") || document.body;
  try {
    dropTarget.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
    dropTarget.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
    dropTarget.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    const opened = await waitForFn(() => (findMediaCaptionBox() || isMediaPreviewOpen() ? true : null), hasVideo ? 10000 : 6000);
    if (opened || isMediaPreviewOpen()) return true;
  } catch {}

  return isMediaPreviewOpen();
}

function makeWaSendKey(chatTitle, message, mediaSig = "") {
  const c = normalizeName(chatTitle);
  const m = stripWaFormatting(message);
  return `${c}||${m}||${fastMediaDigest(mediaSig)}`;
}

function parsePrePlainAgeMs(prePlainText) {
  const m = String(prePlainText || "").match(/\[(\d{1,2}):(\d{2})(?:\s*([ap]m))?(?:,\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4}))?/i);
  if (!m) return null;
  let hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ap = (m[3] || "").toLowerCase();
  if (ap === "pm" && hh < 12) hh += 12;
  else if (ap === "am" && hh === 12) hh = 0;

  const now = new Date();
  if (m[4] && m[5] && m[6]) {
    const a = parseInt(m[4], 10);
    const b = parseInt(m[5], 10);
    let yr = parseInt(m[6], 10);
    if (yr < 100) yr += 2000;
    const nd = now.getDate();
    const nm = now.getMonth() + 1;
    const ny = now.getFullYear();
    const exactToday = yr === ny && ((a === nd && b === nm) || (a === nm && b === nd));
    if (!exactToday && now.getHours() > 0) return Infinity;
  }

  let diffMin = (now.getHours() * 60 + now.getMinutes()) - (hh * 60 + mm);
  if (diffMin < -720) diffMin += 1440;
  if (diffMin < -2) return Infinity;
  return Math.max(0, diffMin) * 60000;
}

function getRecentOutgoingBubbles(limit = 5) {
  const outs = Array.from(document.querySelectorAll('#main .message-out'));
  return outs
    .slice(-limit)
    .map((el, idx, arr) => {
      const preNode = el.matches?.("[data-pre-plain-text]") ? el : el.querySelector?.("[data-pre-plain-text]");
      const preAttr = preNode?.getAttribute?.("data-pre-plain-text") || "";
      const ageMs = parsePrePlainAgeMs(preAttr);
      const isPending = Boolean(
        el.querySelector?.('[data-icon*="msg-time" i], [data-icon*="status-time" i], [aria-label*="Pending" i]')
      );
      return {
        text: stripWaFormatting(el.textContent || ""),
        ageMs,
        isPending,
        isLast: idx === arr.length - 1,
      };
    })
    .filter((b) => b.text);
}

function checkAndRecordOutgoingGuard(chatTitle, message, mediaSig = "") {
  const map = window.__waRecentSent || (window.__waRecentSent = new Map());
  const domStore = readDomGuardStore(WA_DOM_SENT_KEY, 900000);
  const key = makeWaSendKey(chatTitle, message, mediaSig);
  const now = Date.now();
  const prev = Math.max(map.get(key) || 0, typeof domStore[key] === "number" ? domStore[key] : 0);
  if (prev && now - prev < 180000) {
    return { blocked: true, reason: "Guardrail: identical message already sent in this WhatsApp chat seconds ago." };
  }
  const mDigest = fastMediaDigest(mediaSig);
  if (mDigest) {
    const mediaKey = `${normalizeName(chatTitle)}||MEDIA||${mDigest}`;
    const prevMedia = Math.max(map.get(mediaKey) || 0, typeof domStore[mediaKey] === "number" ? domStore[mediaKey] : 0);
    if (prevMedia && now - prevMedia < 120000) {
      return { blocked: true, reason: "Guardrail: identical media attachment was already sent to this WhatsApp chat seconds ago." };
    }
  }
  const msgPlain = stripWaFormatting(message);
  if (msgPlain.length >= 12) {
    const bareKey = makeWaSendKey(chatTitle, message, "");
    const barePrev = Math.max(map.get(bareKey) || 0, typeof domStore[bareKey] === "number" ? domStore[bareKey] : 0);
    if (barePrev && now - barePrev < 90000) {
      return { blocked: true, reason: "Guardrail: matching caption was already sent in this WhatsApp chat seconds ago." };
    }
    const recentBubbles = getRecentOutgoingBubbles(5);
    if (msgPlain.length >= 16) {
      const domHit = recentBubbles.find((b) => {
        if (!b.text.includes(msgPlain)) return false;
        if (b.isPending) return true;
        if (b.ageMs !== null) return b.ageMs <= 240000;
        return b.isLast;
      });
      if (domHit) {
        return { blocked: true, reason: "Guardrail: identical outgoing bubble is already present in this WhatsApp chat (DOM check)." };
      }
    }
  }
  return { blocked: false, key };
}

function commitOutgoingGuardRecord(chatTitle, message, mediaSig = "") {
  const map = window.__waRecentSent || (window.__waRecentSent = new Map());
  const domStore = readDomGuardStore(WA_DOM_SENT_KEY, 900000);
  const now = Date.now();
  const fullKey = makeWaSendKey(chatTitle, message, mediaSig);
  const bareKey = makeWaSendKey(chatTitle, message, "");
  map.set(fullKey, now);
  map.set(bareKey, now);
  domStore[fullKey] = now;
  domStore[bareKey] = now;
  const mDigest = fastMediaDigest(mediaSig);
  if (mDigest) {
    const mKey = `${normalizeName(chatTitle)}||MEDIA||${mDigest}`;
    map.set(mKey, now);
    domStore[mKey] = now;
  }
  if (map.size > 150) {
    for (const [k, t] of map.entries()) {
      if (now - t > 900000) map.delete(k);
    }
  }
  writeDomGuardStore(WA_DOM_SENT_KEY, domStore, 200);
}

function checkAndArmClickSendDebounce(chatTitle, message) {
  const nowClick = Date.now();
  const sendTextSig = `${normalizeName(chatTitle)}||${stripWaFormatting(message)}`;
  const domStore = readDomGuardStore(WA_DOM_SENT_KEY, 900000);
  const domClickTs = typeof domStore[`click:${sendTextSig}`] === "number" ? domStore[`click:${sendTextSig}`] : 0;
  const lastAt = Math.max(
    window.__waLastClickSendSig === sendTextSig ? (window.__waLastClickSendAt || 0) : 0,
    domClickTs
  );
  if (lastAt && nowClick - lastAt < 15000) {
    return { blocked: true, reason: "Guardrail: blocked rapid double-click of WhatsApp Send." };
  }
  window.__waLastClickSendSig = sendTextSig;
  window.__waLastClickSendAt = nowClick;
  domStore[`click:${sendTextSig}`] = nowClick;
  writeDomGuardStore(WA_DOM_SENT_KEY, domStore, 200);
  return { blocked: false };
}

async function execSend({ group_name, group_link, invite_code, skip_group_open, via_invite_url, message, images, media_sig = "", request_id = "", action = "send" }) {
  if (message) {
    message = String(message).replace(/(?<!\*)(@(?:Team|TEAM))\b(?!\*)/g, "*$1*");
  }
  const reqDup = isRequestDuplicateOrRecord(request_id, false);
  if (reqDup) return reqDup;
  if (window.__waExecBusy) {
    releaseInflightRequest(request_id);
    return { ok: false, busy: true, error: "WhatsApp tab is busy with another send — please wait a second." };
  }
  window.__waExecBusy = true;
  const tStart = Date.now();
  const timings = { ver: WA_CONTENT_VERSION, vis: document.visibilityState || "unknown" };
  let finalRes = null;
  try {
    const st = getStatus();
    if (!st.connected) {
      return { ok: false, timings, error: `WhatsApp Web not logged in (${st.state})` };
    }

    const code = invite_code || extractInviteCode(group_link) || extractInviteCode(group_name);
    let resolvedTitle = getActiveChatTitle();

    const tOpen = Date.now();
    if (skip_group_open) {
      if (!code && group_name && !titleMatches(resolvedTitle, group_name)) {
        return { ok: false, timings, error: `ABORTED: Active chat '${resolvedTitle}' does not match '${group_name}'.` };
      }
    } else if (via_invite_url || code) {
      resolvedTitle = await resolveInviteLinkAndWait(code, group_name);
    } else if (group_name) {
      resolvedTitle = await openGroupChat(group_name, timings);
    } else {
      return { ok: false, timings, error: "No WhatsApp group name or invite link mapped for this client" };
    }
    timings.openMs = Date.now() - tOpen;

    if (!code && group_name && !titleMatches(getActiveChatTitle(), group_name)) {
      return {
        ok: false,
        error: `ABORTED before attaching: Active WhatsApp chat is '${getActiveChatTitle() || "none"}', NOT '${group_name}'.`,
        ui_report: analyseWhatsAppUI(),
      };
    }

    const effSig = fastMediaDigest(media_sig || (images && images[0] ? images[0] : ""));
    const titlePre = resolvedTitle || getActiveChatTitle();
    const preDupCheck = checkAndRecordOutgoingGuard(titlePre, message, effSig);
    if (preDupCheck.blocked) {
      await closeMediaPreviewIfOpen();
      return { ok: false, duplicateBlocked: true, error: preDupCheck.reason };
    }

    // Ensure no leftover Media Preview from a cancelled/previous alert stays open
    const previewCleared = await closeMediaPreviewIfOpen();
    if (!previewCleared) {
      return {
        ok: false,
        error: "Previous WhatsApp Media Preview is still open — close it in WhatsApp before staging the next alert.",
        ui_report: analyseWhatsAppUI(),
      };
    }

    const msgBox = await waitForFn(findFooterComposer, 6000);
    if (!msgBox) {
      return { ok: false, error: "WhatsApp message compose box not found", ui_report: analyseWhatsAppUI() };
    }

    if (images && images.length > 0) {
      const hasVideo = images.some((m) => String(m || "").toLowerCase().startsWith("data:video/"));
      // Attach media FIRST (do not put text in #main footer text bar, paste straight into Media Caption!)
      const tAttach = Date.now();
      const opened = await attachImagesToWhatsApp(images);
      timings.attachMs = Date.now() - tAttach;
      if (!opened) {
        timings.totalMs = Date.now() - tStart;
        return {
          ok: false,
          timings,
          error: "Could not open WhatsApp Media Preview (Photos & videos input not matched). Click 'Analyse WA UI' in Connections so we can inspect the exact Attach menu.",
          ui_report: await analyseWhatsAppWithAttachProbe(),
        };
      }
      const tCapFind = Date.now();
      const capBox = await waitForFn(findMediaCaptionBox, hasVideo ? 8000 : 5000);
      timings.capFindMs = Date.now() - tCapFind;
      if (!capBox) {
        timings.totalMs = Date.now() - tStart;
        return {
          ok: false,
          timings,
          error: "Preview opened without a caption box (aborted before sending). Click 'Analyse WA UI' in Connections to inspect DOM.",
          ui_report: analyseWhatsAppUI(),
        };
      }

      if (message) {
        const tCapSet = Date.now();
        const capOk = await setInputValue(capBox, message);
        timings.capSetMs = Date.now() - tCapSet;
        if (!capOk) {
          await closeMediaPreviewIfOpen();
          timings.totalMs = Date.now() - tStart;
          return {
            ok: false,
            timings,
            error: "Aborted staging: could not cleanly set caption without duplicating/concatenating text in WhatsApp.",
            ui_report: analyseWhatsAppUI(),
          };
        }
      }

      const titleAfter = resolvedTitle || getActiveChatTitle();
      if (code && titleAfter) saveInviteTitle(code, titleAfter);

      const dupCheck = checkAndRecordOutgoingGuard(titleAfter, message, effSig);
      if (dupCheck.blocked) {
        await closeMediaPreviewIfOpen();
        timings.totalMs = Date.now() - tStart;
        return { ok: false, duplicateBlocked: true, timings, error: dupCheck.reason };
      }

      if (action === "stage") {
        const sendMediaBtn = await waitForFn(() => findAnySendButton({ preferOutsideFooter: true }), hasVideo ? 3500 : 800);
        const stageId = `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        window.__waLastStage = { id: stageId, chat: titleAfter, msg: message || "", mediaSig: effSig, consumed: false, at: Date.now() };
        timings.totalMs = Date.now() - tStart;
        return (finalRes = {
          ok: true,
          staged: true,
          stage_id: stageId,
          has_media: images.length,
          send_button_found: !!sendMediaBtn,
          resolved_title: titleAfter,
          timings,
        });
      }

      const sendMediaBtn = await waitForFn(() => findAnySendButton({ preferOutsideFooter: true }), hasVideo ? 12000 : 4500);

      if (!sendMediaBtn) {
        return {
          ok: false,
          error: "WhatsApp media preview Send button did not appear",
          ui_report: analyseWhatsAppUI(),
        };
      }
      const clickDup = checkAndArmClickSendDebounce(titleAfter, message);
      if (clickDup.blocked) {
        return (finalRes = { ok: false, duplicateBlocked: true, error: clickDup.reason });
      }
      const outBefore = document.querySelectorAll('#main .message-out').length;
      commitOutgoingGuardRecord(titleAfter, message, effSig);
      sendMediaBtn.click();
      await waitForFn(
        () => (!isMediaPreviewOpen() || document.querySelectorAll('#main .message-out').length > outBefore ? true : null),
        hasVideo ? 9000 : 6500
      );
      if (isMediaPreviewOpen() && document.querySelectorAll('#main .message-out').length <= outBefore) {
        return (finalRes = {
          ok: false,
          sendAttempted: true,
          error: "WhatsApp Media Preview did not close after Send — check WhatsApp before retrying so it does not double-send.",
          ui_report: analyseWhatsAppUI(),
        });
      }
      return (finalRes = { ok: true, sent_with_media: images.length, resolved_title: titleAfter, timings: { ...timings, totalMs: Date.now() - tStart } });
    }

    // Text-only message: paste ONCE into #main footer composer
    if (message) {
      const tMsgSet = Date.now();
      const msgOk = await setInputValue(msgBox, message);
      timings.msgSetMs = Date.now() - tMsgSet;
      if (!msgOk) {
        timings.totalMs = Date.now() - tStart;
        return {
          ok: false,
          timings,
          error: "Aborted: could not cleanly set message text without concatenating.",
          ui_report: analyseWhatsAppUI(),
        };
      }
    }

    const titleAfter = resolvedTitle || getActiveChatTitle();
    if (code && titleAfter) saveInviteTitle(code, titleAfter);
    const sendBtn = findAnySendButton({ preferOutsideFooter: false });

    if (action === "stage") {
      const stageId = `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      window.__waLastStage = { id: stageId, chat: titleAfter, msg: message || "", mediaSig: "", consumed: false, at: Date.now() };
      timings.totalMs = Date.now() - tStart;
      return (finalRes = {
        ok: true,
        staged: true,
        stage_id: stageId,
        has_media: 0,
        send_button_found: !!sendBtn,
        resolved_title: titleAfter,
        timings,
      });
    }

    const dupTextCheck = checkAndRecordOutgoingGuard(titleAfter, message, "");
    if (dupTextCheck.blocked) {
      return (finalRes = { ok: false, duplicateBlocked: true, error: dupTextCheck.reason });
    }
    const clickTextDup = checkAndArmClickSendDebounce(titleAfter, message);
    if (clickTextDup.blocked) {
      return (finalRes = { ok: false, duplicateBlocked: true, error: clickTextDup.reason });
    }
    commitOutgoingGuardRecord(titleAfter, message, "");

    if (sendBtn) {
      sendBtn.click();
    } else {
      msgBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    }
    await sleep(700);
    return (finalRes = { ok: true, sent_with_media: 0, resolved_title: titleAfter });
  } catch (err) {
    timings.totalMs = Date.now() - tStart;
    return {
      ok: false,
      timings,
      error: err?.message || String(err),
      ui_report: analyseWhatsAppUI(),
    };
  } finally {
    releaseInflightRequest(request_id, finalRes);
    window.__waExecBusy = false;
  }
}

async function confirmStagedSend(opts = {}) {
  const reqId = String(opts.request_id || "").trim();
  const reqDup = isRequestDuplicateOrRecord(reqId, false);
  if (reqDup) return reqDup;
  if (window.__waExecBusy) {
    releaseInflightRequest(reqId);
    return { ok: false, busy: true, error: "WhatsApp tab is busy confirming a send — please wait a moment." };
  }
  window.__waExecBusy = true;
  const tStart = Date.now();
  const timings = { ver: WA_CONTENT_VERSION, vis: document.visibilityState || "unknown" };
  let finalRes = null;
  try {
    const st = getStatus();
    if (!st.connected) {
      return { ok: false, error: `WhatsApp Web not logged in (${st.state})` };
    }
    const lastStage = window.__waLastStage;
    const consumedStages = window.__waConsumedStages || (window.__waConsumedStages = new Set());
    const reqStageId = String(opts.stage_id || "").trim();
    if (
      (reqStageId && (consumedStages.has(reqStageId) || hasConsumedDomKey(`stage:${reqStageId}`))) ||
      (lastStage && lastStage.consumed && (!reqStageId || reqStageId === lastStage.id) && Date.now() - lastStage.at < 600000)
    ) {
      return (finalRes = { ok: false, duplicateBlocked: true, error: "Guardrail: blocked duplicate confirm on already-sent staged alert." });
    }

    const previewOpen = isMediaPreviewOpen();
    const sendBtn = findAnySendButton({ preferOutsideFooter: previewOpen });
    const title = getActiveChatTitle();
    const expectedTitle = String(opts.expected_title || "").trim();
    const expectedGroup = String(opts.expected_group || opts.group_name || "").trim();
    const hasInvite = !!(opts.invite_code || extractInviteCode(opts.group_link));

    if (expectedTitle && !titleMatches(title, expectedTitle)) {
      return {
        ok: false,
        error: `ABORTED before Send: Active WhatsApp chat switched to '${title || "none"}', expected '${expectedTitle}'. Re-stage to attach in the right group.`,
      };
    }
    if (!hasInvite && expectedGroup && !titleMatches(title, expectedGroup)) {
      return {
        ok: false,
        error: `ABORTED before Send: Active WhatsApp chat is '${title || "none"}', NOT '${expectedGroup}'. Re-stage before sending.`,
      };
    }

    const effMsg = String(opts.message || lastStage?.msg || "");
    const effSig = fastMediaDigest(opts.media_sig || lastStage?.mediaSig || "");
    const dupCheck = checkAndRecordOutgoingGuard(title, effMsg, effSig);
    if (dupCheck.blocked) {
      return (finalRes = { ok: false, duplicateBlocked: true, error: dupCheck.reason });
    }

    const markStageConsumed = () => {
      if (reqStageId) {
        consumedStages.add(reqStageId);
        persistConsumedDomKey(`stage:${reqStageId}`);
      }
      if (lastStage && (!reqStageId || reqStageId === lastStage.id)) lastStage.consumed = true;
    };

    if (sendBtn) {
      const clickDup = checkAndArmClickSendDebounce(title, effMsg);
      if (clickDup.blocked) {
        return (finalRes = { ok: false, duplicateBlocked: true, error: clickDup.reason });
      }
      const outBefore = document.querySelectorAll('#main .message-out').length;
      markStageConsumed();
      commitOutgoingGuardRecord(title, effMsg, effSig);
      sendBtn.click();
      await sleep(150);
      if (previewOpen) {
        await waitForFn(
          () => (!isMediaPreviewOpen() || document.querySelectorAll('#main .message-out').length > outBefore ? true : null),
          8000
        );
        if (isMediaPreviewOpen() && document.querySelectorAll('#main .message-out').length <= outBefore) {
          return (finalRes = {
            ok: false,
            sendAttempted: true,
            error: "WhatsApp Media Preview did not close after clicking Send — check WhatsApp and click 'Already Sent Manually' if it went out.",
            ui_report: analyseWhatsAppUI(),
          });
        }
      }
      return (finalRes = { ok: true, sent_with_media: previewOpen ? 1 : 0, resolved_title: title, timings: { ...timings, totalMs: Date.now() - tStart } });
    }

    if (previewOpen) {
      const capBox = findMediaCaptionBox();
      if (capBox) {
        const clickDup = checkAndArmClickSendDebounce(title, effMsg);
        if (clickDup.blocked) {
          return (finalRes = { ok: false, duplicateBlocked: true, error: clickDup.reason });
        }
        markStageConsumed();
        commitOutgoingGuardRecord(title, effMsg, effSig);
        capBox.focus();
        capBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
        await waitForFn(() => (!isMediaPreviewOpen() ? true : null), 2000);
        if (!isMediaPreviewOpen()) {
          return (finalRes = { ok: true, sent_with_media: 1, resolved_title: title });
        }
        return (finalRes = {
          ok: false,
          sendAttempted: true,
          error: "WhatsApp Media Preview did not close after Enter — check WhatsApp and hit 'Already Sent Manually' if it went out.",
          ui_report: analyseWhatsAppUI(),
        });
      }
      return {
        ok: false,
        error: "WhatsApp Media Preview Send button was not found — click Send in WhatsApp and hit 'Already Sent Manually'.",
        ui_report: analyseWhatsAppUI(),
      };
    }

    const composer = findFooterComposer();
    if (composer && (composer.textContent || "").trim()) {
      const clickDup = checkAndArmClickSendDebounce(title, effMsg);
      if (clickDup.blocked) {
        return (finalRes = { ok: false, duplicateBlocked: true, error: clickDup.reason });
      }
      markStageConsumed();
      commitOutgoingGuardRecord(title, effMsg, effSig);
      composer.focus();
      composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
      await sleep(180);
      return (finalRes = { ok: true, sent_with_media: 0, resolved_title: title });
    }

    return {
      ok: false,
      error: "Nothing appears staged in WhatsApp right now — if you already sent it in WhatsApp, click 'Already Sent Manually'.",
      ui_report: analyseWhatsAppUI(),
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || String(err),
      ui_report: analyseWhatsAppUI(),
    };
  } finally {
    releaseInflightRequest(reqId, finalRes);
    window.__waExecBusy = false;
  }
}

  window.__waApi = {
    getStatus,
    analyseWhatsAppWithAttachProbe,
    analyseWhatsAppUI,
    tryOpenCachedChat,
    discardStagedPreview,
    prepareForBackgroundNav,
    execSend,
    confirmStagedSend,
  };

  if (!window.__waRuntimeListenerInstalled) {
    window.__waRuntimeListenerInstalled = true;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg) return false;
      const api = window.__waApi;
      if (!api) return false;
      if (msg.type === "WA_CHECK_STATUS") {
        sendResponse(api.getStatus());
        return false;
      }
      if (msg.type === "WA_DISCARD_STAGE") {
        api.discardStagedPreview()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      if (msg.type === "WA_PREPARE_NAVIGATE") {
        api.prepareForBackgroundNav()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      if (msg.type === "WA_ANALYSE_UI") {
        api.analyseWhatsAppWithAttachProbe()
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      if (msg.type === "WA_TRY_OPEN_BY_LINK_CACHE") {
        api.tryOpenCachedChat(msg.payload || {})
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, opened: false, error: String(err) }));
        return true;
      }
      if (msg.type === "WA_EXEC_SEND") {
        api.execSend(msg.payload || {})
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err?.message || String(err), ui_report: api.analyseWhatsAppUI() }));
        return true;
      }
      if (msg.type === "WA_CONFIRM_SEND") {
        api.confirmStagedSend(msg.payload || {})
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err?.message || String(err), ui_report: api.analyseWhatsAppUI() }));
        return true;
      }
      return false;
    });
  }
}
})();
