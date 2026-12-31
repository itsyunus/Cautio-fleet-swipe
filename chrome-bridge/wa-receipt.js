// Capture the conversation *before* Send. A disappearing preview, blank editor,
// clock or old outgoing bubble is never a receipt. Shared with the Python worker.
(() => {
  const normalize = text => String(text || "").replace(/[*_~`\u200b-\u200f\ufeff]/g, "").replace(/\s+/g," ").trim();
  const messageId = el => (el.closest("[data-id]") || el.querySelector("[data-id]"))?.getAttribute("data-id");
  const rows = () => Array.from(document.querySelectorAll("#main .message-out"));
  const pending = '[data-icon*="msg-time"],[data-icon*="status-time"],[aria-label="Pending" i],[data-icon*="msg-error"],[data-icon*="msg-alert"],[aria-label="Retry" i]';
  const check = '[data-icon="msg-check"],[data-icon^="msg-dblcheck"],[data-icon="msg-check-ack"],[data-icon^="status-check"],[data-icon^="status-dblcheck"],[aria-label="Sent" i],[aria-label="Delivered" i],[aria-label="Read" i]';
  const media = 'img:not([alt][data-plain-text]):not(.emoji):not([data-emoji]),video,canvas,[data-testid="image-thumb"],[data-testid="video-thumb"],[data-icon*="video-play"]';
  function matchesText(row, expected) {
    if (!expected) return true;
    const candidates = [...row.querySelectorAll(".selectable-text,[data-pre-plain-text],[data-testid=msg-text]"), row];
    return candidates.some(el => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll("[data-testid=msg-meta],[data-icon],time,[aria-hidden=true]").forEach(el => el.remove());
      copy.querySelectorAll("img[alt]").forEach(el => el.replaceWith(el.alt));
      copy.querySelectorAll("br").forEach(el => el.replaceWith(" "));
      return normalize(copy.textContent) === expected || normalize(el.innerText) === expected;
    });
  }

  globalThis.fleetWaReceipt = (message, mediaCount) => {
    const before = new Set(rows());
    const seen = new Set([...before].map(messageId).filter(Boolean));
    const expected = normalize(message);
    return () => {
      if (!expected && !mediaCount) return false;
      const fresh = rows().filter(row => {
        const id = messageId(row);
        return id && !seen.has(id) && !before.has(row) && !row.querySelector(pending) && row.querySelector(check);
      });
      const matches = fresh.filter(row => !mediaCount || row.querySelector(media));
      return matches.length >= Math.max(1,mediaCount) && matches.some(row => matchesText(row,expected));
    };
  };
})();
