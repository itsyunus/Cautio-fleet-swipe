// Bridges window.postMessage from localhost:8765 to Chrome extension background service worker
window.postMessage({ type: "CAUTIO_BRIDGE_READY" }, "*");

window.addEventListener("message", (event) => {
  if (event.source !== window || !event.data) return;

  if (event.data.type === "CAUTIO_BRIDGE_PING") {
    window.postMessage({ type: "CAUTIO_BRIDGE_READY" }, "*");
    return;
  }

  const forward = (runtimeMsg) => {
    const { id } = event.data;
    chrome.runtime.sendMessage(runtimeMsg, (res) => {
      if (chrome.runtime.lastError) {
        window.postMessage({
          type: "CAUTIO_BRIDGE_RES",
          id,
          ok: false,
          status: 0,
          error: chrome.runtime.lastError.message,
        }, "*");
        return;
      }
      window.postMessage({ type: "CAUTIO_BRIDGE_RES", id, ...res }, "*");
    });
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
    forward({ type: "WA_SEND", payload: event.data.payload });
  } else if (event.data.type === "CAUTIO_BRIDGE_WA_ANALYSE") {
    forward({ type: "WA_ANALYSE" });
  } else if (event.data.type === "CAUTIO_BRIDGE_FETCH_IMAGE") {
    forward({ type: "FETCH_IMAGE_DATA_URL", url: event.data.url });
  }
});
