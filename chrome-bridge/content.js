// Bridges window.postMessage from Fleet Swipe UI to Chrome extension background service worker
(() => {
  if (typeof window.__cautioBridgeContentCleanup === "function") {
    try { window.__cautioBridgeContentCleanup(); } catch {}
  }
  window.__cautioBridgeContentInstalled = true;

  const BRIDGE_EPOCH = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    if (document.documentElement) {
      document.documentElement.dataset.cautioBridgeEpoch = BRIDGE_EPOCH;
    }
  } catch {}

  const seenWaIds = new Map();
  const announceReady = () => {
    try {
      if (document.documentElement) {
        document.documentElement.dataset.cautioBridgeEpoch = BRIDGE_EPOCH;
      }
    } catch {}
    let ver = "1.8.31";
    try { ver = chrome?.runtime?.getManifest?.()?.version || ver; } catch {}
    window.postMessage({ type: "CAUTIO_BRIDGE_READY", version: ver }, "*");
  };

  announceReady();

  const onWindowMessage = (event) => {
    if (event.source !== window || !event.data) return;

    // If a newer reinjected content script claimed the DOM epoch, retire this stale listener silently
    const curEpoch = document.documentElement?.dataset?.cautioBridgeEpoch;
    if (curEpoch && curEpoch !== BRIDGE_EPOCH) {
      window.removeEventListener("message", onWindowMessage);
      return;
    }

    if (event.data.type === "CAUTIO_BRIDGE_PING") {
      announceReady();
      return;
    }

    const forward = (runtimeMsg) => {
      const { id } = event.data;
      if (!chrome?.runtime?.id) {
        window.removeEventListener("message", onWindowMessage);
        window.postMessage({
          type: "CAUTIO_BRIDGE_RES",
          id,
          ok: false,
          status: 0,
          contextInvalidated: true,
          error: "Chrome Bridge extension was updated/reloaded — refresh this page once.",
        }, "*");
        return;
      }
      try {
        chrome.runtime.sendMessage(runtimeMsg, (res) => {
          if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || "Extension communication error";
            const invalidated = /Extension context invalidated/i.test(errMsg);
            if (invalidated) {
              window.removeEventListener("message", onWindowMessage);
              if (document.documentElement?.dataset?.cautioBridgeEpoch && document.documentElement.dataset.cautioBridgeEpoch !== BRIDGE_EPOCH) {
                return;
              }
            }
            window.postMessage({
              type: "CAUTIO_BRIDGE_RES",
              id,
              ok: false,
              status: 0,
              contextInvalidated: invalidated,
              error: invalidated
                ? "Chrome Bridge extension was updated/reloaded — refresh this page once."
                : errMsg,
            }, "*");
            return;
          }
          window.postMessage({ type: "CAUTIO_BRIDGE_RES", id, ...(res || { ok: false, status: 0, error: "Empty response from Chrome Bridge" }) }, "*");
        });
      } catch (err) {
        const errMsg = err?.message || String(err);
        const invalidated = /Extension context invalidated/i.test(errMsg);
        if (invalidated) {
          window.removeEventListener("message", onWindowMessage);
          if (document.documentElement?.dataset?.cautioBridgeEpoch && document.documentElement.dataset.cautioBridgeEpoch !== BRIDGE_EPOCH) {
            return;
          }
        }
        window.postMessage({
          type: "CAUTIO_BRIDGE_RES",
          id,
          ok: false,
          status: 0,
          contextInvalidated: invalidated,
          error: invalidated
            ? "Chrome Bridge extension was updated/reloaded — refresh this page once."
            : errMsg,
        }, "*");
      }
    };

    if (event.data.type === "CAUTIO_BRIDGE_REQ") {
      const { path, method, body } = event.data;
      forward({ type: "CRM_FETCH", path, method, body });
    } else if (event.data.type === "CAUTIO_BRIDGE_LOCAL_API") {
      const { path, method, body } = event.data;
      forward({ type: "LOCAL_API", path, method, body });
    } else if (event.data.type === "CAUTIO_BRIDGE_WA_STATUS") {
      forward({ type: "WA_STATUS" });
    } else if (event.data.type === "CAUTIO_BRIDGE_WA_OPEN") {
      forward({ type: "WA_OPEN_TAB" });
    } else if (event.data.type === "CAUTIO_BRIDGE_WA_SEND") {
      const msgId = String(event.data.id || "");
      const payload = event.data.payload && typeof event.data.payload === "object"
        ? { ...event.data.payload }
        : {};
      if (msgId) {
        const now = Date.now();
        const prev = seenWaIds.get(msgId);
        if (prev && now - prev < 300000) return;
        seenWaIds.set(msgId, now);
        if (seenWaIds.size > 200) {
          for (const [k, ts] of seenWaIds.entries()) {
            if (now - ts > 300000) seenWaIds.delete(k);
          }
        }
        if (!payload.request_id) payload.request_id = msgId;
      }
      forward({ type: "WA_SEND", payload });
    } else if (event.data.type === "CAUTIO_BRIDGE_WA_DISCARD") {
      forward({ type: "WA_DISCARD" });
    } else if (event.data.type === "CAUTIO_BRIDGE_WA_ANALYSE") {
      forward({ type: "WA_ANALYSE" });
    } else if (event.data.type === "CAUTIO_BRIDGE_FETCH_IMAGE") {
      forward({ type: "FETCH_IMAGE_DATA_URL", url: event.data.url });
    } else if (event.data.type === "CAUTIO_BRIDGE_AUTO_LOGIN") {
      forward({ type: "AUTO_LOGIN_PLATFORMS", payload: event.data.payload || {} });
    }
  };

  window.addEventListener("message", onWindowMessage);
  window.__cautioBridgeContentCleanup = () => window.removeEventListener("message", onWindowMessage);
})();
