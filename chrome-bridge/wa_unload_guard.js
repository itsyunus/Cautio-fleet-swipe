// Runs at document_start in MAIN world on web.whatsapp.com so background invite navigation/reload
// never triggers Chrome's focus-stealing "Leave site?" beforeunload modal.
if (!window.__cautioUnloadGuardInstalled) {
  window.__cautioUnloadGuardInstalled = true;
  window.__cautioSuppressUnload = false;
  const origAdd = window.addEventListener.bind(window);
  origAdd("beforeunload", (ev) => {
    if (window.__cautioSuppressUnload) {
      try { ev.stopImmediatePropagation(); } catch {}
    }
  }, true);
  window.addEventListener = function (type, listener, options) {
    if (type === "beforeunload" && listener) {
      const wrapped = function (ev) {
        if (window.__cautioSuppressUnload) return undefined;
        if (typeof listener === "function") return listener.call(this, ev);
        if (typeof listener.handleEvent === "function") return listener.handleEvent(ev);
        return undefined;
      };
      return origAdd(type, wrapped, options);
    }
    return origAdd(type, listener, options);
  };
}
