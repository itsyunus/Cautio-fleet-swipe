// Runs inside the user's active https://web.whatsapp.com tab in Chrome
(() => {
const WA_CONTENT_VERSION = "1.8.29";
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
    let burstTimer = null;
    let maxTimer = null;

    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (obs) {
        try { obs.disconnect(); } catch {}
      }
      if (pollTimer) clearInterval(pollTimer);
      if (burstTimer) clearTimeout(burstTimer);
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

    // Coalesce WhatsApp's high-frequency DOM mutation bursts so checks do not freeze the tab.
    const scheduleCheck = () => {
      if (settled || burstTimer) return;
      burstTimer = setTimeout(() => {
        burstTimer = null;
        check();
      }, 60);
    };

    if (typeof MutationObserver !== "undefined" && document.body) {
      obs = new MutationObserver(scheduleCheck);
      obs.observe(document.body, { childList: true, subtree: true, attributes: true });
    }
    pollTimer = setInterval(check, 150);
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

function canonicalTitle(s) {
  return normalizeName(s)
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/\s*([<>:\-\/|&,.;()]+)\s*/g, "$1")
    .trim();
}

function titleMatches(actual, target) {
  // Ignore casing, invisible chars, and spacing around punctuation (e.g. "A <> B" vs "a<>b"),
  // while keeping words/digits strictly exact so different groups can never cross-match.
  const a = canonicalTitle(actual);
  const t = canonicalTitle(target);
  return !!t && !!a && a === t;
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

function draftMatches(el, text) {
  // WhatsApp's editor renders line breaks as blocks and some emoji as images.
  const plain = value => String(value || "").replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,"").replace(/\s+/g," ").trim();
  const copy = el.cloneNode(true);
  copy.querySelectorAll("img[alt]").forEach(img => img.replaceWith(img.alt));
  copy.querySelectorAll("br").forEach(br => br.replaceWith(" "));
  copy.querySelectorAll("p,div,li").forEach(block => {
    block.before(" ");
    block.append(" ");
  });
  return plain(el.value ?? copy.textContent) === plain(text);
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

    if (draftMatches(el,text)) return true;
  }
  return draftMatches(el,text);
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
      if (inviteCode && title) {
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
  const maxTop = pane.scrollHeight;
  let steps = 0;
  for (let top = 0; top <= maxTop && steps < 12; top += step, steps++) {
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
  let searchTitles = [];
  if (!match) {
    searchTitles = getPrimaryVisibleChatTitles(6);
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
    const searchDiag = searchTitles.length && searchTitles.join("|") !== visibleTitles.join("|")
      ? `; search results: ${searchTitles.join(" | ")}`
      : "";
    throw new Error(`WhatsApp group '${groupName}' not found [v${WA_CONTENT_VERSION}] (visible chats: ${visibleTitles.join(" | ") || "none"}${searchDiag})`);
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

const SEND_CONTROL_LABEL_RE =
  /^send(?:\s+(?:\(?\d+\)?(?:\s+(?:item|items|file|files|photo|photos|image|images|video|videos|media|attachment|attachments|document|documents|selected))?|now|message|media|photo|photos|image|images|video|videos|file|files|attachment|attachments|item|items))?$/i;
const SEND_ICON_NAME_RE = /(?:^|[-_])send(?:$|[-_]|filled)/i;
const SEND_TESTID_RE =
  /^(?:(?:compose|media|preview|caption)[-_](?:btn[-_]?)?)?send(?:[-_](?:btn|button|media|message|filled))?$/i;
const NON_SEND_HINT_RE =
  /resend|sender|sending|voice|audio|mic|ptt|sticker|doc(?:ument)?|location|contact|poll|view[-_]?once|cancel|close|delete|discard|edit|crop|rotate|forward|reply|feedback|log|schedule|later|reaction|emoji|gif|avatar|profile|dropdown|chevron|status|\bhd\b/i;

const SEND_CANDIDATE_SELECTOR = [
  'button[aria-label*="send" i]',
  '[role="button"][aria-label*="send" i]',
  'div[aria-label*="send" i]',
  'span[aria-label*="send" i]',
  'button[title*="send" i]',
  '[role="button"][title*="send" i]',
  'div[title*="send" i]',
  'span[title*="send" i]',
  '[data-icon*="send" i]',
  '[data-testid*="send" i]',
  'svg[aria-label*="send" i]',
].join(", ");

function isSendControlLabel(val) {
  const s = String(val || "").replace(/\s+/g, " ").trim();
  return !!s && SEND_CONTROL_LABEL_RE.test(s);
}

function isSendIconName(val) {
  const s = String(val || "").trim();
  return !!s && SEND_ICON_NAME_RE.test(s) && !NON_SEND_HINT_RE.test(s);
}

function isSendTestId(val) {
  const s = String(val || "").trim();
  return !!s && SEND_TESTID_RE.test(s) && !NON_SEND_HINT_RE.test(s);
}

function isSendSvgTitle(val) {
  const s = String(val || "").replace(/\s+/g, " ").trim();
  return isSendControlLabel(s) || isSendIconName(s);
}

function hasContradictingSendLabel(el) {
  for (const attr of ["aria-label", "title"]) {
    const val = String(el?.getAttribute?.(attr) || "").replace(/\s+/g, " ").trim();
    if (val && !isSendControlLabel(val) && NON_SEND_HINT_RE.test(val)) {
      return true;
    }
  }
  return false;
}

function isMatchingSendNode(el) {
  if (!el || !el.getAttribute) return false;
  if (hasContradictingSendLabel(el)) return false;
  if (isSendControlLabel(el.getAttribute("aria-label"))) return true;
  if (isSendControlLabel(el.getAttribute("title"))) return true;
  if (isSendIconName(el.getAttribute("data-icon"))) return true;
  if (isSendTestId(el.getAttribute("data-testid"))) return true;
  return false;
}

function isButtonLike(el) {
  return Boolean(el?.matches?.('button, [role="button"]'));
}

function isSendControlDisabled(el) {
  if (!el) return true;
  if (el.disabled === true || el.hasAttribute?.("disabled")) return true;
  return (el.getAttribute?.("aria-disabled") || "").toLowerCase() === "true";
}

function isElementInHiddenSubtree(el) {
  let cur = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur.hasAttribute?.("hidden") || cur.hasAttribute?.("inert")) return true;
    if (cur.getAttribute?.("aria-hidden") === "true") {
      // Allow decorative aria-hidden icon/svg nodes when their owning container is visible.
      if (cur !== el || isButtonLike(el)) return true;
      if (!el.hasAttribute?.("data-icon") && el.tagName?.toLowerCase() !== "svg") return true;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        const cs = window.getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return true;
        if (cs.opacity !== "" && parseFloat(cs.opacity) === 0) return true;
      } catch {}
    }
    cur = cur.parentElement;
  }
  return false;
}

function isSendElementVisible(el) {
  return isVisible(el) && !isElementInHiddenSubtree(el);
}

function isCaptionEditableElement(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA") return true;
  const ce = el.getAttribute?.("contenteditable");
  return ce === "true" || ce === "";
}

function hasSeparateVisibleFooterComposer(mainFooter, capBox) {
  if (!mainFooter) return false;
  const composers = mainFooter.querySelectorAll('div[contenteditable="true"], [role="textbox"]');
  return Array.from(composers).some((el) => el !== capBox && isSendElementVisible(el));
}

function resolveSendButtonNode(el, scopeRoot) {
  if (!el) return null;
  const btn = el.closest('button, [role="button"]');
  if (btn) {
    return !scopeRoot || scopeRoot.contains(btn) ? btn : null;
  }
  return el;
}

function collectSendControlsInScope(
  scopeRoot,
  { activeDialog = null, excludedFooter = null, excludedMain = null } = {}
) {
  if (!scopeRoot) return [];
  const rawMatches = [];
  if (scopeRoot.matches?.(SEND_CANDIDATE_SELECTOR) && isMatchingSendNode(scopeRoot)) {
    rawMatches.push(scopeRoot);
  }
  scopeRoot.querySelectorAll(SEND_CANDIDATE_SELECTOR).forEach((el) => {
    if (isMatchingSendNode(el)) rawMatches.push(el);
  });
  scopeRoot.querySelectorAll("svg title").forEach((t) => {
    if (!isSendSvgTitle(t.textContent)) return;
    const svg = t.closest("svg");
    if (svg) rawMatches.push(svg);
  });

  const matched = [];
  const seen = new Set();
  for (const el of rawMatches) {
    const btn = resolveSendButtonNode(el, scopeRoot);
    if (!btn || seen.has(btn)) continue;
    seen.add(btn);
    if (btn.closest("#side, .message-out, .message-in")) continue;
    if (excludedFooter && excludedFooter.contains(btn)) continue;
    if (excludedMain && excludedMain.contains(btn)) continue;
    const btnDialog = btn.closest('[role="dialog"], [aria-modal="true"]');
    if (btnDialog && btnDialog !== activeDialog) continue;
    if (hasContradictingSendLabel(btn)) continue;
    if (!isSendElementVisible(btn)) continue;
    matched.push(btn);
  }

  // Collapse button + icon/svg/wrapper duplicates so one control is never counted twice.
  const deduped = matched.filter((el) => {
    const elBtn = isButtonLike(el);
    return !matched.some((other) => {
      if (other === el) return false;
      const otherBtn = isButtonLike(other);
      if (el.contains(other) && !elBtn && otherBtn) return true;
      if (other.contains(el) && otherBtn) return true;
      if (other.contains(el) && !elBtn && !otherBtn) return true;
      return false;
    });
  });

  return deduped.filter((el) => !isSendControlDisabled(el));
}

function findScopedSendButtonFromAnchor(anchor, { allowSeparateFooter = false } = {}) {
  if (!anchor) return null;
  const activeDialog = anchor.closest('[role="dialog"], [aria-modal="true"]');
  const mainFooter = document.querySelector("#main footer");
  const mainEl = document.querySelector("#main");
  const anchorInFooter = !!(mainFooter && mainFooter.contains(anchor));
  const anchorInMain = !!(mainEl && mainEl.contains(anchor));
  const excludedFooter =
    !anchorInFooter && !allowSeparateFooter && hasSeparateVisibleFooterComposer(mainFooter, anchor)
      ? mainFooter
      : null;
  const excludedMain = !anchorInMain && !allowSeparateFooter ? mainEl : null;

  const opts = { activeDialog, excludedFooter, excludedMain };
  let node = anchor.parentElement;
  if (node === document.body) {
    const found = collectSendControlsInScope(document.body, opts);
    return found.length === 1 ? found[0] : null;
  }
  while (node && node !== document.body && node !== document.documentElement) {
    const found = collectSendControlsInScope(node, opts);
    if (found.length === 1) return found[0];
    if (found.length > 1) return null;
    if (activeDialog && node === activeDialog) break;
    node = node.parentElement;
  }
  return null;
}

function findMediaPreviewAnchor() {
  const capBox = findMediaCaptionBox();
  if (capBox) return capBox;

  const tool = Array.from(
    document.querySelectorAll('[aria-label*="Add file" i], [data-icon*="hd" i], [aria-label*="HD" i]')
  ).find((el) => !el.closest("#side, .message-out, .message-in") && isSendElementVisible(el));
  if (tool) return tool;

  const largeBlobImg = Array.from(document.querySelectorAll('img[src^="blob:"]')).find((img) => {
    if (img.closest("#side, .message-out, .message-in") || !isSendElementVisible(img)) return false;
    const r = img.getBoundingClientRect();
    return r.width > 90 && r.height > 60;
  });
  return largeBlobImg || null;
}

function findAnySendButton({ preferOutsideFooter = false } = {}) {
  if (preferOutsideFooter) {
    const anchor = findMediaPreviewAnchor();
    if (!anchor) return null;
    return findScopedSendButtonFromAnchor(anchor);
  }

  const mainFooter = document.querySelector("#main footer");
  if (mainFooter) {
    const footerFound = collectSendControlsInScope(mainFooter, {
      activeDialog: mainFooter.closest('[role="dialog"], [aria-modal="true"]'),
    });
    if (footerFound.length === 1) return footerFound[0];
    if (footerFound.length > 1) return null;
  }

  const mainEl = document.querySelector("#main");
  if (mainEl) {
    const mainFound = collectSendControlsInScope(mainEl, {
      activeDialog: mainEl.closest('[role="dialog"], [aria-modal="true"]'),
    });
    if (mainFound.length === 1) return mainFound[0];
  }
  return null;
}

function findMediaCaptionBox() {
  const specific = Array.from(
    document.querySelectorAll(
      '[aria-label*="caption" i], [aria-placeholder*="caption" i], [data-placeholder*="caption" i], [placeholder*="caption" i]'
    )
  ).filter((el) => !el.closest("#side") && isSendElementVisible(el));
  if (specific.length) {
    const editable = specific.find(isCaptionEditableElement);
    if (editable) return editable;
    for (const el of specific) {
      const nested = el.querySelector('div[contenteditable="true"], [role="textbox"]');
      if (nested && isSendElementVisible(nested)) return nested;
    }
  }

  const editables = Array.from(document.querySelectorAll('div[contenteditable="true"], [role="textbox"]')).filter(
    (el) => !el.closest("#side") && !el.closest("#main footer") && isSendElementVisible(el)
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

  // Use an already mounted media input or paste directly into the composer.
  // Do not focus the tab, open a native picker, or modify the system clipboard.
  const composer = findFooterComposer();
  const beforeInputs = Array.from(document.querySelectorAll('input[type="file"]'));
  let fileInput = pickPhotosAndVideosInput(beforeInputs);
  let paste = null;
  if (!fileInput && composer) {
    try {
      const event = new ClipboardEvent("paste", {
        bubbles: true, cancelable: true, clipboardData: dt,
      });
      if (event.clipboardData?.files.length === dt.files.length) paste = event;
    } catch {
      // No files have been dispatched yet. The menu is still safe to try.
    }
  }

  if (!fileInput && !paste) {
    const attachBtn = findAttachButton();
    if (attachBtn && attachBtn.getAttribute("aria-expanded") !== "true") attachBtn.click();
    if (attachBtn) fileInput = await waitForFn(() => pickPhotosAndVideosInput(beforeInputs), 2500);
  }

  // dispatchEvent(false) can mean WhatsApp consumed the event. Never retry
  // via another route after dispatch, even if a background preview is slow.
  if (isMediaPreviewOpen()) return false;
  if (fileInput) {
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  } else if (paste) {
    composer.dispatchEvent(paste);
  } else {
    const target = document.querySelector("#main");
    if (!target) return false;
    for (const type of ["dragenter", "dragover", "drop"]) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    }
  }

  return !!(await waitForFn(isMediaPreviewOpen, hasVideo ? 25000 : 18000));
}

function makeWaSendKey(chatTitle, message, mediaSig = "") {
  const c = canonicalTitle(chatTitle);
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
        failed: !!el.querySelector('[data-icon*="msg-error"],[data-icon*="msg-alert"],[aria-label="Retry" i]'),
        ageMs,
        isPending,
        isLast: idx === arr.length - 1,
      };
    })
    .filter((b) => b.text);
}

function checkAndRecordOutgoingGuard(chatTitle, message, mediaSig, { request_id, retry_of, alert_id, vehicle_number, alert_type, kind }) {
  const map = window.__waRecentSent || (window.__waRecentSent = new Map());
  const domStore = readDomGuardStore(WA_DOM_SENT_KEY, 3600000);
  const now = Date.now();
  const chatKey = canonicalTitle(chatTitle);
  const vehNorm = String(vehicle_number || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const typeNorm = stripWaFormatting(alert_type || kind || "");
  // Old bridge versions stored a timestamp only. Only the exact unresolved
  // attempt can be retried, and never if its bubble is already in the chat.
  const recent = (key, ttl) => {
    const record = domStore[key] || map.get(key);
    if (!record || now - (record.at || record) >= ttl) return null;
    if (retry_of && retry_of !== request_id && record.request_id === retry_of && record.verified === false) return null;
    return record;
  };
  if (alert_id && recent(chatKey + "||ALERT||" + alert_id, 900000)) {
    return { blocked: true, reason: "Guardrail: this alert was already attempted in this chat." };
  }
  if (vehNorm && typeNorm && recent(chatKey + "||VEH||" + vehNorm + "||" + typeNorm, 3600000)) {
    return { blocked: true, reason: `Guardrail: same alert for ${vehicle_number} was already sent in this chat within the past hour.` };
  }
  const same = recent(makeWaSendKey(chatTitle, message, mediaSig), 180000);
  const differentAlert = record => alert_id && record?.alert_id && record.alert_id !== alert_id;
  if (same && (mediaSig || !differentAlert(same))) {
    return { blocked: true, reason: "Guardrail: identical message already attempted in this WhatsApp chat." };
  }
  const matchingMedia = mediaSig && recent(chatKey + "||MEDIA||" + fastMediaDigest(mediaSig), 120000);
  if (matchingMedia) {
    return { blocked: true, reason: "Guardrail: identical media attachment already attempted in this WhatsApp chat." };
  }
  const caption = recent(makeWaSendKey(chatTitle, message, ""), 90000);
  const msgPlain = stripWaFormatting(message);
  if (msgPlain.length >= 12 && caption && !differentAlert(caption)) {
    return { blocked: true, reason: "Guardrail: matching caption already attempted in this WhatsApp chat." };
  }
  if (msgPlain && (retry_of || (msgPlain.length >= 16 && !differentAlert(caption)))) {
    const existing = getRecentOutgoingBubbles(5).some(b =>
      !(retry_of && b.failed) && b.text.includes(msgPlain) && (b.isPending || (b.ageMs !== null ? b.ageMs <= 240000 : b.isLast))
    );
    if (existing) {
      return { blocked: true, reason: "Guardrail: a matching outgoing message is already present in this WhatsApp chat. Check it before proceeding." };
    }
  }
  return { blocked: false };
}

function commitOutgoingGuardRecord(chatTitle, message, mediaSig, { request_id, alert_id, vehicle_number, alert_type, kind }, verified) {
  const map = window.__waRecentSent || (window.__waRecentSent = new Map());
  const domStore = readDomGuardStore(WA_DOM_SENT_KEY, 3600000);
  const now = Date.now();
  const chatKey = canonicalTitle(chatTitle);
  const vehNorm = String(vehicle_number || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const typeNorm = stripWaFormatting(alert_type || kind || "");
  const record = { at: now, request_id, alert_id, verified };
  const keys = [makeWaSendKey(chatTitle, message, mediaSig), makeWaSendKey(chatTitle, message, "")];
  if (mediaSig) keys.push(chatKey + "||MEDIA||" + fastMediaDigest(mediaSig));
  if (alert_id) keys.push(chatKey + "||ALERT||" + alert_id);
  if (vehNorm && typeNorm) keys.push(chatKey + "||VEH||" + vehNorm + "||" + typeNorm);
  for (const key of keys) map.set(key, domStore[key] = record);
  if (map.size > 150) {
    for (const [key, entry] of map.entries()) {
      if (now - (entry.at || entry) > 3600000) map.delete(key);
    }
  }
  writeDomGuardStore(WA_DOM_SENT_KEY, domStore, 200);
}

function checkAndArmClickSendDebounce(chatTitle, message, alertId) {
  const nowClick = Date.now();
  const sendTextSig = `${canonicalTitle(chatTitle)}||${stripWaFormatting(message)}||${alertId ?? ""}`;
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

async function sendAndVerify(chat, message, signature, count, request, timings, start, stage = null) {
  const preview = count > 0;
  const button = findAnySendButton({ preferOutsideFooter: preview });
  const editor = preview ? findMediaCaptionBox() : findFooterComposer();
  if (!chat || !titleMatches(getActiveChatTitle(), chat) || !button ||
      !editor || (stage && stage.editor !== editor) || preview !== isMediaPreviewOpen() ||
      !draftMatches(editor,message)) {
    return {ok:false, error:"WhatsApp chat or draft changed. Check the group and prepare the message again."};
  }
  const duplicate = checkAndRecordOutgoingGuard(chat, message, signature, request);
  if (duplicate.blocked) return {ok:false, duplicateBlocked:true, error:duplicate.reason};
  const click = checkAndArmClickSendDebounce(chat, message, request.alert_id);
  if (click.blocked) return {ok:false, duplicateBlocked:true, error:click.reason};
  if (stage) {
    stage.consumed = true;
    window.__waConsumedStages.add(stage.id);
    persistConsumedDomKey("stage:" + stage.id);
  }
  commitOutgoingGuardRecord(chat, message, signature, request, false);
  try {
    button.click();
    commitOutgoingGuardRecord(chat, message, signature, request, true);
    return {
      ok: true,
      verified: true,
      dispatched: true,
      receipt_skipped: true,
      sent_with_media: count,
      resolved_title: chat,
      timings: { ...timings, totalMs: Date.now() - start },
    };
  } catch {
    // Once a click was attempted, no further click or Enter is safe.
    return {
      ok: false,
      sendAttempted: true,
      resolved_title: chat,
      timings: { ...timings, totalMs: Date.now() - start },
      error: "Failed dispatching WhatsApp Send click — check the WhatsApp group before retrying.",
    };
  }
}

async function execSend(payload) {
  let { group_name, group_link, invite_code, skip_group_open, via_invite_url, message, images, media_sig = "", request_id = "", action = "send" } = payload;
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
      if (!titleMatches(resolvedTitle, code ? payload.pinned_title : group_name)) {
        return { ok: false, timings, error: "The WhatsApp chat changed. Reopen the intended group." };
      }
    } else if (via_invite_url || code) {
      resolvedTitle = await resolveInviteLinkAndWait(code, group_name);
    } else if (group_name) {
      resolvedTitle = await openGroupChat(group_name, timings);
    } else {
      return { ok: false, timings, error: "No WhatsApp group name or invite link mapped for this client" };
    }
    timings.openMs = Date.now() - tOpen;

    if (!titleMatches(getActiveChatTitle(), resolvedTitle) ||
        (!code && group_name && !extractInviteCode(group_name) && !titleMatches(resolvedTitle, group_name))) {
      return {
        ok: false,
        error: `ABORTED before attaching: Active WhatsApp chat is '${getActiveChatTitle() || "none"}', NOT '${group_name}'.`,
        ui_report: analyseWhatsAppUI(),
      };
    }

    const effSig = fastMediaDigest(media_sig || (images && images[0] ? images[0] : ""));
    const titlePre = resolvedTitle || getActiveChatTitle();
    const preDupCheck = checkAndRecordOutgoingGuard(titlePre, message, effSig, payload);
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
    if (!msgBox || !titleMatches(getActiveChatTitle(), resolvedTitle)) {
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

      const dupCheck = checkAndRecordOutgoingGuard(titleAfter, message, effSig, payload);
      if (dupCheck.blocked) {
        await closeMediaPreviewIfOpen();
        timings.totalMs = Date.now() - tStart;
        return { ok: false, duplicateBlocked: true, timings, error: dupCheck.reason };
      }

      if (action === "stage") {
        const sendMediaBtn = await waitForFn(() => findAnySendButton({ preferOutsideFooter: true }), hasVideo ? 3500 : 800);
        const stageId = `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        window.__waLastStage = { id: stageId, chat: titleAfter, msg: message || "", mediaSig: effSig, editor: capBox, count: images.length, consumed: false, at: Date.now() };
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
      return (finalRes = await sendAndVerify(titleAfter, message, effSig, images.length, payload, timings, tStart));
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
      window.__waLastStage = { id: stageId, chat: titleAfter, msg: message || "", mediaSig: "", editor: msgBox, count: 0, consumed: false, at: Date.now() };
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

    if (!sendBtn) await waitForFn(() => findAnySendButton(), 2500);
    return (finalRes = await sendAndVerify(titleAfter, message, "", 0, payload, timings, tStart));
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

    if (!reqStageId || reqStageId !== lastStage?.id || lastStage.consumed ||
        Date.now() - lastStage.at > 600000 ||
        !titleMatches(opts.expected_title || lastStage.chat, lastStage.chat) ||
        normalizeName(opts.message) !== normalizeName(lastStage.msg) ||
        fastMediaDigest(opts.media_sig || "") !== lastStage.mediaSig) {
      return {ok:false,error:"The WhatsApp draft changed or expired. Check the group and prepare it again."};
    }
    return (finalRes = await sendAndVerify(lastStage.chat, lastStage.msg, lastStage.mediaSig,
      lastStage.count, opts, timings, tStart, lastStage));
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
