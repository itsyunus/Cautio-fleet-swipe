// Capture the conversation *before* Send. A disappearing preview, blank editor,
// clock or old outgoing bubble is never a receipt. Shared with the Python worker.
(() => {
  const CHECK_ICON_RE =
    /^(?:wds-ic-)?(?:msg-|status-|status-v3-|ic-)?(?:(?:dbl|double|single)[-_]?)?check(?:[-_]?mark)?(?:[-_]?(?:double|single))?(?:[-_](?:ack|filled|outline|small|sent|delivered|read|v\d+))?$/i;
  const CHECK_LABEL_RE =
    /^(?:(?:message\s+)?(?:sent|delivered|read|seen|played)(?:\s+(?:to|by)\s+.+)?|(?:single|double)\s+check(?:\s+mark)?)$/i;
  const PENDING_ICON_RE =
    /^(?:(?:wds-)?ic|msg|status)[-_](?:time|clock|error|alert|pending|sending|failed)(?:[-_].*)?$/i;
  const PENDING_LABEL_RE = /^(?:pending|sending|failed|error|retry|not sent|message not sent)$/i;

  const stripInvisible = text =>
    String(text || "").replace(/[*_~`\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe0e\ufe0f\ufeff]/g, "");
  const normalize = text => stripInvisible(text).replace(/\s+/g, " ").trim();
  const messageId = el =>
    (el.closest("[data-id]") || el.querySelector("[data-id]"))?.getAttribute("data-id");
  const quotedSelector = '[data-testid="quoted-message"],[data-testid="quoted-msg"],[data-testid="quoted-message-container"]';
  function rows() {
    // Some layouts place the status next to the bubble. Use its own outgoing
    // envelope, never a shared list container, and count each message once.
    const found = new Set();
    for (const el of document.querySelectorAll('#main .message-out, #main [data-id^="true_"]')) {
      if (el.closest(quotedSelector + ',.message-in,footer,header')) continue;
      const envelope = el.closest('[data-id^="true_"]');
      if (envelope && /^true_[^_\s]+@(?:g\.us|c\.us|s\.whatsapp\.net|lid|broadcast)_\S+$/i.test(envelope.dataset.id)) {
        found.add(envelope.closest(".message-out") || envelope);
      } else if (el.matches(".message-out") && !el.closest('[data-id^="false_"]')) {
        found.add(el);
      }
    }
    return [...found];
  }
  const mediaSelector =
    'img:not([data-plain-text]):not(.emoji):not([data-emoji]),video,canvas,[data-testid="image-thumb"],[data-testid="video-thumb"],[data-icon*="video-play"]';

  function inQuotedMessage(el, row) {
    const quoted = el.closest?.(quotedSelector);
    return !!(quoted && row.contains(quoted));
  }

  function matchesMetaPattern(el, iconRe, labelRe) {
    for (const attr of ["data-icon", "data-testid"]) {
      const val = (el.getAttribute?.(attr) || "").trim();
      // "msg-time" also labels a plain text timestamp on some layouts.
      // An actual clock icon in or beside it must still block confirmation.
      if (attr === "data-testid" && val === "msg-time" && /\d{1,2}:\d{2}/.test(el.textContent)) continue;
      if (val && iconRe.test(val)) return true;
    }
    for (const attr of ["aria-label", "title"]) {
      const val = (el.getAttribute?.(attr) || "").replace(/\s+/g, " ").trim();
      if (val && labelRe.test(val)) return true;
    }
    if (el.tagName?.toLowerCase() === "title" && el.parentElement?.tagName?.toLowerCase() === "svg") {
      const val = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (val && (iconRe.test(val) || labelRe.test(val))) return true;
    }
    return false;
  }

  function hasPendingOrError(row) {
    const nodes = row.querySelectorAll(
      '[data-icon],[data-testid],[aria-label],[title],svg title'
    );
    return Array.from(nodes).some(
      el => !inQuotedMessage(el, row) && matchesMetaPattern(el, PENDING_ICON_RE, PENDING_LABEL_RE)
    );
  }

  function hasCheckMark(row) {
    const nodes = row.querySelectorAll(
      '[data-icon],[data-testid],[aria-label],[title],svg title'
    );
    return Array.from(nodes).some(el => {
      if (inQuotedMessage(el, row) || el.closest('[role="checkbox"],[data-testid="reaction"]')) return false;
      // A selectable check button is not an acknowledgement.
      const button = el.closest('button,[role="button"]');
      if (button && row.contains(button) && button !== row &&
          !el.closest('[data-testid="msg-meta"],[data-testid="msg-status"]') &&
          !/^(?:msg-|status-)/i.test(el.getAttribute("data-icon") || "")) return false;
      return matchesMetaPattern(el, CHECK_ICON_RE, CHECK_LABEL_RE);
    });
  }

  function isBgMediaNode(el) {
    const bg = el.getAttribute?.("style") || "";
    return /background-image\s*:\s*url\(\s*['"]?(?:blob:|data:)/i.test(bg);
  }

  function countRowMedia(row) {
    const mediaNodes = Array.from(row.querySelectorAll(mediaSelector)).filter(
      el => !inQuotedMessage(el, row)
    );
    const videos = mediaNodes.filter(el => el.tagName === "VIDEO" || el.getAttribute?.("data-testid") === "video-thumb");
    const imgs = mediaNodes.filter(el => el.tagName === "IMG" && !el.closest?.('[data-testid="video-thumb"],video'));
    const others = mediaNodes.filter(
      el =>
        (el.tagName === "CANVAS" && !el.closest?.('[data-testid="video-thumb"],video')) ||
        (el.getAttribute?.("data-testid") === "image-thumb" && !el.querySelector?.("img,canvas"))
    );
    const bgNodes = Array.from(row.querySelectorAll('[style*="background-image"]')).filter(
      el => !inQuotedMessage(el, row) && isBgMediaNode(el) && !el.closest?.('[data-testid="video-thumb"],video')
    );

    if (videos.length === 1 && imgs.length <= 1 && others.length === 0 && bgNodes.length === 0) {
      return 1;
    }
    const videoPlayOnly = mediaNodes.some(el => (el.getAttribute?.("data-icon") || "").includes("video-play"));
    const total = videos.length + imgs.length + others.length + bgNodes.length;
    return total > 0 ? total : (videoPlayOnly ? 1 : 0);
  }

  function cleanCaptionText(el, stripAriaHidden) {
    const copy = el.cloneNode(true);
    copy.querySelectorAll(quotedSelector).forEach(n => n.remove());
    copy.querySelectorAll("img[alt],img[data-plain-text]").forEach(img => {
      const src = img.getAttribute("src") || "";
      const isEmoji =
        img.classList?.contains("emoji") ||
        img.hasAttribute?.("data-emoji") ||
        img.hasAttribute?.("data-plain-text");
      if (!isEmoji && /^(?:blob:|data:)/i.test(src)) return;
      img.replaceWith(img.getAttribute("data-plain-text") || img.alt);
    });
    copy.querySelectorAll('[data-testid="msg-meta"],[data-testid="msg-status"],[data-testid="msg-time"],[data-icon],time').forEach(n => n.remove());
    if (stripAriaHidden) {
      copy.querySelectorAll("[aria-hidden=true]").forEach(n => n.remove());
    }
    copy.querySelectorAll("[aria-label],[title]").forEach(n => {
      if (n === copy) return;
      const lbl = (n.getAttribute("aria-label") || n.getAttribute("title") || "").replace(/\s+/g, " ").trim();
      if (CHECK_LABEL_RE.test(lbl) || PENDING_LABEL_RE.test(lbl)) n.remove();
    });
    copy.querySelectorAll("br").forEach(br => br.replaceWith(" "));
    copy.querySelectorAll("p,div,li").forEach(block => {
      block.before(" ");
      block.append(" ");
    });
    return normalize(copy.textContent);
  }

  function matchesText(row, expected) {
    if (!expected) return true;
    const candidates = [
      ...row.querySelectorAll('[data-testid="msg-text"],[data-testid="media-caption"],[data-testid="msg-caption"],.selectable-text,[data-pre-plain-text],.copyable-text'),
      row,
    ];
    return candidates.some(el => {
      if (inQuotedMessage(el, row) && el !== row) return false;
      if (cleanCaptionText(el, false) === expected) return true;
      if (cleanCaptionText(el, true) === expected) return true;
      return !el.querySelector(quotedSelector) && normalize(el.innerText) === expected;
    });
  }

  globalThis.fleetWaReceipt = (message, mediaCount) => {
    const before = new Set(rows());
    const originalIds = new Map([...before].map(el => [el, messageId(el)]));
    const seen = new Set([...originalIds.values()].filter(Boolean));
    const expected = normalize(message);
    const checkFn = () => {
      checkFn.pending = false;
      if (!expected && !mediaCount) return false;
      // Stay at the conversation tail. Scrolling in older history must never
      // turn an existing check mark into a receipt for this send.
      const tail = rows().slice(-Math.max(1, mediaCount || 1));
      const freshIds = new Set();
      let mediaTotal = 0, matched = false;
      for (const row of tail) {
        const id = messageId(row);
        if (id && (seen.has(id) || freshIds.has(id))) continue;
        if (before.has(row) && (!id || !originalIds.get(row))) continue;
        if (id) freshIds.add(id);
        const count = mediaCount ? countRowMedia(row) : 0;
        if (mediaCount && !count) continue;
        const textMatches = matchesText(row, expected);
        if (hasPendingOrError(row) || !hasCheckMark(row)) {
          if (textMatches && row.querySelector('[data-icon*="clock"],[data-icon="msg-time"],[data-icon*="pending"],[aria-label="Sending" i],[aria-label="Pending" i],[role="progressbar"]')) {
            checkFn.pending = true;
          }
          continue;
        }
        mediaTotal += count;
        matched ||= textMatches;
      }
      return matched && mediaTotal >= (mediaCount || 0);
    };
    checkFn._state = { before, seen, expected, mediaCount };
    return checkFn;
  };

  globalThis.fleetWaReceiptDiag = (message, mediaCount, receiptFn) => {
    const st = receiptFn?._state;
    const allRows = rows();
    const before = st?.before || new Set();
    const seen = st?.seen || new Set();
    const expected = st?.expected ?? normalize(message);
    const fresh = allRows.filter(row => {
      if (before.has(row)) return false;
      const id = messageId(row);
      return !(id && seen.has(id));
    });
    const last = fresh[fresh.length - 1] || allRows[allRows.length - 1] || null;
    const sample = (nodes, attr) =>
      Array.from(new Set(Array.from(nodes).map(n => (attr ? n.getAttribute(attr) : n.textContent || "").trim()).filter(Boolean))).slice(0, 8);
    return {
      totalOutRows: allRows.length,
      freshRows: fresh.length,
      expectedMediaCount: mediaCount || 0,
      lastRow: last
        ? {
            hasId: !!messageId(last),
            hasPending: hasPendingOrError(last),
            hasCheck: hasCheckMark(last),
            mediaCount: countRowMedia(last),
            textMatched: matchesText(last, expected),
            icons: sample(last.querySelectorAll("[data-icon]"), "data-icon"),
            testids: sample(last.querySelectorAll("[data-testid]"), "data-testid"),
            labels: sample(last.querySelectorAll("[aria-label]"), "aria-label"),
            svgTitles: sample(last.querySelectorAll("svg title"), null),
          }
        : null,
    };
  };
})();
