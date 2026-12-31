// Capture the conversation *before* Send. A disappearing preview, blank editor,
// clock or old outgoing bubble is never a receipt. Shared with the Python worker.
(() => {
  const CHECK_ICON_RE =
    /^(?:wds-ic-)?(?:msg-|status-|status-v3-|ic-)?(?:dbl[-_]?check|double[-_]?check|check[-_]?double|check)(?:[-_](?:ack|filled|outline|small|sent|delivered|read|v\d+))?$/i;
  const CHECK_LABEL_RE =
    /^(?:(?:message\s+)?(?:sent|delivered|read|seen|played)(?:\s+(?:to|by)\s+.+)?|(?:single|double)\s+check(?:\s+mark)?)$/i;
  const PENDING_ICON_RE =
    /(?:msg|status|ic)[-_](?:time|clock|error|alert)|wds-ic-(?:time|clock|error|alert)/i;
  const PENDING_LABEL_RE = /^(?:pending|sending|failed|error|retry|not sent|message not sent)$/i;

  const stripInvisible = text =>
    String(text || "").replace(/[*_~`\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "");
  const normalize = text => stripInvisible(text).replace(/\s+/g, " ").trim();
  const messageId = el =>
    (el.closest("[data-id]") || el.querySelector("[data-id]"))?.getAttribute("data-id");
  const rows = () => Array.from(document.querySelectorAll("#main .message-out"));
  const mediaSelector =
    'img:not([alt][data-plain-text]):not(.emoji):not([data-emoji]),video,canvas,[data-testid="image-thumb"],[data-testid="video-thumb"],[data-icon*="video-play"]';

  function inQuotedMessage(el, row) {
    const quoted = el.closest?.('[data-testid="quoted-message"]');
    return !!(quoted && row.contains(quoted));
  }

  function matchesMetaPattern(el, iconRe, labelRe) {
    for (const attr of ["data-icon", "data-testid"]) {
      const val = (el.getAttribute?.(attr) || "").trim();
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
    return Array.from(nodes).some(
      el => !inQuotedMessage(el, row) && matchesMetaPattern(el, CHECK_ICON_RE, CHECK_LABEL_RE)
    );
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
    copy.querySelectorAll("img[alt]").forEach(img => {
      const src = img.getAttribute("src") || "";
      const isEmoji =
        img.classList?.contains("emoji") ||
        img.hasAttribute?.("data-emoji") ||
        img.hasAttribute?.("data-plain-text");
      if (!isEmoji && /^(?:blob:|data:)/i.test(src)) return;
      img.replaceWith(img.alt);
    });
    copy.querySelectorAll('[data-testid="msg-meta"],[data-testid="msg-status"],[data-icon],time').forEach(n => n.remove());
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
      ...row.querySelectorAll('[data-testid="msg-text"],.selectable-text,[data-pre-plain-text],.copyable-text'),
      row,
    ];
    return candidates.some(el => {
      if (inQuotedMessage(el, row) && el !== row) return false;
      if (cleanCaptionText(el, false) === expected) return true;
      if (cleanCaptionText(el, true) === expected) return true;
      return normalize(el.innerText) === expected;
    });
  }

  globalThis.fleetWaReceipt = (message, mediaCount) => {
    const before = new Set(rows());
    const seen = new Set([...before].map(messageId).filter(Boolean));
    const expected = normalize(message);
    const checkFn = () => {
      if (!expected && !mediaCount) return false;
      const allRows = rows();
      const tail = new Set(allRows.slice(-Math.max(1, mediaCount || 1)));
      const fresh = allRows.filter(row => {
        if (before.has(row)) return false;
        const id = messageId(row);
        if (id && seen.has(id)) return false;
        if (!id && !tail.has(row)) return false;
        return !hasPendingOrError(row) && hasCheckMark(row);
      });
      let mediaTotal = 0;
      const matches = fresh.filter(row => {
        if (!mediaCount) return true;
        const c = countRowMedia(row);
        mediaTotal += c;
        return c > 0;
      });
      const enough = mediaCount ? mediaTotal >= Math.max(1, mediaCount) : matches.length >= 1;
      return enough && matches.some(row => matchesText(row, expected));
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
