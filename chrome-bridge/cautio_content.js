// Cautio AI tab content script: executes DPoP-signed API calls & prepares Live Snapshot View

if (!window.__cautioContentInstalled) {
  window.__cautioContentInstalled = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pendingBatches = new Map();

  // Background tabs throttle timers to whole seconds. Wake on playback, DOM
  // changes or a stop request, keeping a timer for canvas-only players.
  function waitForPlayerChange(timeout, signal, clearing = false) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(done, timeout);
      const events = ["loadeddata", "playing", "canplay"];
      const observer = new MutationObserver(records => {
        if (clearing || records.some(r => [...r.addedNodes].some(n =>
          n.nodeType === 1 && (n.matches("video,canvas") || n.querySelector("video,canvas"))))) done();
      });
      function done() {
        clearTimeout(timer);
        observer.disconnect();
        for (const event of events) document.removeEventListener(event, done, true);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      observer.observe(document.body, { childList: true, subtree: true });
      for (const event of events) document.addEventListener(event, done, true);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  const CAUTIO_API_BASE = "https://ind-1.api.cautio.ai";
  const CAM_PILL_RE = /^(ADAS|DMS|Passenger|Rear|Cabin|Front|Back|Side|Left|Right|Cargo|Internal|External|Interior|Exterior|Dashcam|Ch\s*\d+|Cam\s*\d+)$/i;
  const NON_PLATE_WORDS_RE = /^(ADAS|DMS|PASSENGER|REAR|CABIN|FRONT|BACK|SIDE|LEFT|RIGHT|CARGO|INTERNAL|EXTERNAL|INTERIOR|EXTERIOR|DASHCAM|ONLINE|OFFLINE|CONNECTING|LOADING|VEHICLE|VEHICLES|CAMERA|CAMERAS|VIDEO|VIDEOS|STATUS|RETRY|LIVE|CLEAR|FAILED|UNABLE)$/i;
  let _authSessionCache = { checkedAt: 0, connected: true, state: "connected" };

  function normalizePlate(val) {
    return String(val || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  async function fetchWithTimeout(url, opts = {}, timeoutMs = 25000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { ...opts, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function isCautioLoggedIn() {
    const host = window.location.hostname || "";
    const path = window.location.pathname || "";
    if (!host.includes("ind-1.cautio.ai")) return false;
    if (path.includes("/login") || path.includes("/auth")) return false;
    return true;
  }

  async function checkCautioAuthSession(force = false) {
    if (!isCautioLoggedIn()) {
      _authSessionCache = { checkedAt: Date.now(), connected: false, state: "login_needed" };
      return { connected: false, state: "login_needed", url: window.location.href };
    }
    const now = Date.now();
    if (!force && now - _authSessionCache.checkedAt < 10000) {
      return { connected: _authSessionCache.connected, state: _authSessionCache.state, url: window.location.href };
    }
    try {
      const r = await fetchWithTimeout("/api/auth/session", { cache: "no-store" }, 6000);
      if (r.status === 401 || r.status === 403) {
        _authSessionCache = { checkedAt: now, connected: false, state: "login_needed" };
        return { connected: false, state: "login_needed", url: window.location.href, error: "Cautio AI session expired — log into ind-1.cautio.ai tab." };
      }
      if (r.ok) {
        const data = await r.json().catch(() => null);
        if (data && !data.user && !data.accessToken) {
          _authSessionCache = { checkedAt: now, connected: false, state: "login_needed" };
          return { connected: false, state: "login_needed", url: window.location.href, error: "Cautio AI session expired — log into ind-1.cautio.ai tab." };
        }
      }
    } catch {}
    _authSessionCache = { checkedAt: now, connected: true, state: "connected" };
    return { connected: true, state: "connected", url: window.location.href };
  }

  async function execCautioBatch(calls) {
    if (!isCautioLoggedIn()) {
      return calls.map(() => ({ ok: false, status: 401, error: "Cautio AI login required — log into ind-1.cautio.ai tab." }));
    }

    const prepared = calls.map((c) => {
      const urlObj = new URL(CAUTIO_API_BASE + c.path);
      if (c.params) {
        for (const [k, v] of Object.entries(c.params)) {
          if (v === undefined || v === null || v === "") continue;
          if (Array.isArray(v)) {
            v.forEach((item) => urlObj.searchParams.append(k, String(item)));
          } else {
            urlObj.searchParams.set(k, String(v));
          }
        }
      }
      return {
        method: (c.method || "GET").toUpperCase(),
        fullUrl: urlObj.toString(),
        htuUrl: urlObj.origin + urlObj.pathname,
        body: c.body,
      };
    });

    const results = [];
    for (let offset = 0; offset < prepared.length; offset += 15) {
      const chunk = prepared.slice(offset, offset + 15);
      let pr;
      try {
        pr = await fetchWithTimeout("/api/auth/dpop-proof", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requests: chunk.map((x) => ({ method: x.method, url: x.htuUrl })) }),
        }, 15000);
      } catch (err) {
        const errText = err?.name === "AbortError" ? "DPoP auth signing timed out" : (err?.message || String(err));
        chunk.forEach(() => results.push({ ok: false, status: 0, error: errText }));
        continue;
      }
      if (!pr.ok) {
        if (pr.status === 401 || pr.status === 403) _authSessionCache = { checkedAt: 0, connected: false, state: "login_needed" };
        chunk.forEach(() => results.push({
          ok: false,
          status: pr.status,
          error: (pr.status === 401 || pr.status === 403)
            ? "Cautio AI session expired — reload & sign into ind-1.cautio.ai tab."
            : `DPoP proof failed: HTTP ${pr.status}`,
        }));
        continue;
      }
      const pj = await pr.json().catch(() => null);
      const accessToken = pj?.accessToken;
      const proofs = pj?.proofs || [];
      if (!accessToken || !proofs.length) {
        _authSessionCache = { checkedAt: 0, connected: false, state: "login_needed" };
        chunk.forEach(() => results.push({ ok: false, status: 401, error: "Cautio AI session expired — reload & sign into ind-1.cautio.ai tab." }));
        continue;
      }

      const execItem = async (item, initialToken = null, initialProof = null) => {
        try {
          let tok = initialToken;
          let prf = initialProof;
          if (!tok || !prf) {
            const rp = await fetchWithTimeout("/api/auth/dpop-proof", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ requests: [{ method: item.method, url: item.htuUrl }] }),
            }, 15000);
            if (!rp.ok) return { ok: false, status: rp.status, data: null, error: `DPoP proof failed: HTTP ${rp.status}` };
            const jp = await rp.json().catch(() => null);
            tok = jp?.accessToken;
            prf = jp?.proofs?.[0];
            if (!tok || !prf) return { ok: false, status: 401, data: null, error: "Cautio AI session expired" };
          }
          const headers = {
            Authorization: "DPoP " + tok,
            DPoP: prf,
          };
          if (item.body !== null && item.body !== undefined) {
            headers["Content-Type"] = "application/json";
          }
          let resp = await fetchWithTimeout(item.fullUrl, {
            method: item.method,
            cache: "no-store",
            headers,
            body: item.body !== undefined && item.body !== null ? JSON.stringify(item.body) : undefined,
          }, 25000);
          if (resp.status === 401) {
            const dpopNonce = resp.headers.get("dpop-nonce");
            if (dpopNonce) {
              const r2 = await fetchWithTimeout("/api/auth/dpop-proof", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ requests: [{ method: item.method, url: item.htuUrl, nonce: dpopNonce }] }),
              }, 15000);
              if (r2.ok) {
                const j2 = await r2.json().catch(() => null);
                if (j2?.accessToken && j2?.proofs?.[0]) {
                  headers.Authorization = "DPoP " + j2.accessToken;
                  headers.DPoP = j2.proofs[0];
                  resp = await fetchWithTimeout(item.fullUrl, {
                    method: item.method,
                    cache: "no-store",
                    headers,
                    body: item.body !== undefined && item.body !== null ? JSON.stringify(item.body) : undefined,
                  }, 25000);
                }
              }
            }
          }
          if (resp.status === 401) {
            _authSessionCache = { checkedAt: 0, connected: false, state: "login_needed" };
          }
          if (resp.ok && item.htuUrl.endsWith("/snapshot") && resp.headers.get("content-type")?.startsWith("image/")) {
            const blob = await resp.blob();
            const image = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(blob);
            });
            return { ok: true, status: resp.status, data: { image } };
          }
          const text = await resp.text();
          let parsed = null;
          try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text }; }
          return {
            ok: resp.ok,
            status: resp.status,
            data: parsed,
            error: resp.ok ? null : (parsed?.message || parsed?.error || `HTTP ${resp.status}`),
          };
        } catch (err) {
          return {
            ok: false,
            status: 0,
            data: null,
            error: err?.name === "AbortError" ? "Cautio API request timed out" : (err?.message || String(err)),
          };
        }
      };

      const chunkRes = await Promise.all(
        chunk.map(async (item, idx) => {
          let r = await execItem(item, accessToken, proofs[idx]);
          if (!r.ok && !item.htuUrl.endsWith("/snapshot") && (r.status === 0 || r.status === 429 || r.status >= 500)) {
            await sleep(300);
            r = await execItem(item);
          }
          return r;
        }),
      );
      results.push(...chunkRes);
    }
    return results;
  }

  function findVehicleStatusPanel() {
    const searchInp = document.querySelector('input[placeholder*="Search for a vehicle" i]');
    if (searchInp) {
      let el = searchInp.parentElement;
      let best = null;
      while (el && el !== document.body) {
        const r = el.getBoundingClientRect();
        const txt = el.innerText || "";
        if (r.width >= 200 && r.width <= 580 && r.height >= 220 && /Vehicle Status/i.test(txt) && /All\s*\d+/i.test(txt)) {
          best = el;
        } else if (r.width > 580) {
          break;
        }
        el = el.parentElement;
      }
      if (best) return best;
    }
    const hdr = Array.from(document.querySelectorAll("h1,h2,h3,h4,div,span,p"))
      .find((el) => el.children.length === 0 && /^Vehicle Status$/i.test((el.textContent || "").trim()));
    if (!hdr) return null;
    let el = hdr.parentElement;
    let best = null;
    while (el && el !== document.body) {
      const r = el.getBoundingClientRect();
      const txt = el.innerText || "";
      if (r.width >= 200 && r.width <= 580 && r.height >= 220 && /All\s*\d+/i.test(txt) && /Running\s*\d+/i.test(txt)) {
        best = el;
      } else if (r.width > 580) {
        break;
      }
      el = el.parentElement;
    }
    return best || hdr.closest("div[class]")?.parentElement || null;
  }

  function findVehicleScrollContainer(sideEl) {
    if (!sideEl) return null;
    const candidates = Array.from(sideEl.querySelectorAll("div")).filter((d) => {
      const st = getComputedStyle(d);
      const scrollable = (st.overflowY === "auto" || st.overflowY === "scroll" || d.scrollHeight > d.clientHeight + 24);
      return scrollable && d.clientHeight >= 150 && /In-trip|Idle since|Idling|Offline since|Stopped since|Network Unavailable/i.test(d.innerText || "");
    });
    if (candidates.length) {
      candidates.sort((a, b) => a.scrollHeight - b.scrollHeight);
      return candidates[candidates.length - 1];
    }
    return null;
  }

  function querySelectorAllDeep(root, selector) {
    const out = [];
    const seen = new Set();
    const visit = (node) => {
      if (!node || typeof node.querySelectorAll !== "function") return;
      for (const el of node.querySelectorAll(selector)) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
      for (const el of node.querySelectorAll("*")) {
        if (el.shadowRoot) visit(el.shadowRoot);
        if (el.tagName === "IFRAME") {
          try {
            if (el.contentDocument) visit(el.contentDocument);
          } catch {}
        }
      }
    };
    visit(root || document);
    return out;
  }

  function getViewportRect(el) {
    if (!el || typeof el.getBoundingClientRect !== "function") {
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    const r = el.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    try {
      let curDoc = el.ownerDocument;
      while (curDoc && curDoc !== document && curDoc.defaultView?.frameElement) {
        const fr = curDoc.defaultView.frameElement.getBoundingClientRect();
        dx += fr.left;
        dy += fr.top;
        curDoc = curDoc.defaultView.frameElement.ownerDocument;
      }
    } catch {}
    return {
      left: r.left + dx,
      top: r.top + dy,
      right: r.right + dx,
      bottom: r.bottom + dy,
      width: r.width,
      height: r.height,
    };
  }

  function getPlayableMediaInRoot(root, sideEl = null) {
    if (!root) return [];
    const inSide = (el) => {
      if (!sideEl) return false;
      try { return sideEl.contains(el); } catch { return false; }
    };
    const vids = querySelectorAllDeep(root, "video").filter((v) => !inSide(v));
    const canvases = querySelectorAllDeep(root, "canvas").filter((c) => {
      if (inSide(c)) return false;
      if (c.closest?.('.gm-style, [aria-label*="Map" i], .mapboxgl-map, .maplibregl-map')) return false;
      const r = getViewportRect(c);
      return c.width >= 120 && c.height >= 75 && r.width >= 100 && r.height >= 60;
    });
    const media = [...vids, ...canvases];
    if (media.length > 0) return media;
    return querySelectorAllDeep(root, 'img[src^="blob:"]').filter((img) => {
      if (inSide(img)) return false;
      if (img.closest && img.closest(".gm-style")) return false;
      const r = getViewportRect(img);
      return img.complete && img.naturalWidth >= 160 && img.naturalHeight >= 90 && r.width >= 100 && r.height >= 60;
    });
  }

  function findClearVideosButton() {
    return Array.from(document.querySelectorAll('button, [role="button"]'))
      .find((b) => /Clear(?:\s+All)?\s+Videos?/i.test((b.textContent || "").trim())) || null;
  }

  function findVideoGridContainer() {
    const sideEl = findVehicleStatusPanel();
    const clearBtn = findClearVideosButton();
    if (!clearBtn) {
      const rightEl = findRightWorkspaceContainer(sideEl);
      if (rightEl && getPlayableMediaInRoot(rightEl, sideEl).length > 0) {
        return { clearBtn: null, vidPane: rightEl };
      }
      return { clearBtn: null, vidPane: null };
    }
    let el = clearBtn.parentElement;
    for (let depth = 0; depth < 6 && el && el !== document.body; depth++) {
      const parent = el.parentElement;
      if (getPlayableMediaInRoot(el, sideEl).length > 0) {
        return { clearBtn, vidPane: el };
      }
      if (!parent || parent === document.body) break;
      const pTxt = parent.innerText || "";
      if (/Vehicle Status/i.test(pTxt) || parent.querySelector(".gm-style, canvas[aria-label*='Map' i]")) {
        if (getPlayableMediaInRoot(el, sideEl).length === 0 && getPlayableMediaInRoot(parent, sideEl).length > 0) {
          return { clearBtn, vidPane: parent };
        }
        break;
      }
      el = parent;
    }
    const rightEl = findRightWorkspaceContainer(sideEl);
    if (rightEl && getPlayableMediaInRoot(rightEl, sideEl).length > 0) {
      return { clearBtn, vidPane: rightEl };
    }
    return { clearBtn, vidPane: clearBtn.parentElement };
  }

  function saveStyle(el, prop) {
    if (!el) return;
    if (!window.__cautioSnapSavedStyles) window.__cautioSnapSavedStyles = [];
    window.__cautioSnapSavedStyles.push({ el, prop, prev: el.style[prop] || "" });
  }

  function setSavedStyle(el, prop, val) {
    if (!el) return;
    saveStyle(el, prop);
    el.style[prop] = val;
  }

  function findRightWorkspaceContainer(sideEl) {
    const mapNode = document.querySelector('.gm-style, canvas[aria-label*="Map" i]');
    if (mapNode) {
      let el = mapNode;
      let highest = null;
      while (el && el !== document.body) {
        if (sideEl && (el === sideEl || el.contains(sideEl))) break;
        const r = el.getBoundingClientRect();
        if (r.width >= 250 && r.height >= 200) highest = el;
        el = el.parentElement;
      }
      if (highest) return highest;
    }
    let cur = sideEl;
    for (let depth = 0; depth < 5 && cur && cur.parentElement && cur.parentElement !== document.body; depth++) {
      for (const sib of Array.from(cur.parentElement.children)) {
        if (sib !== cur && sib.getBoundingClientRect().width > 200 && (!sideEl || !sib.contains(sideEl))) {
          return sib;
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function buildStitchedPanel(rightContainer, sideEl, capturedList) {
    // Hide real right-pane children temporarily (saved so CAUTIO_SNAPSHOT_RESTORE restores them)
    if (rightContainer) {
      for (const ch of Array.from(rightContainer.children)) {
        if (ch.id === "__cautio_stitched_panel") continue;
        setSavedStyle(ch, "display", "none");
      }
      setSavedStyle(rightContainer, "display", "flex");
      setSavedStyle(rightContainer, "flexDirection", "column");
      setSavedStyle(rightContainer, "overflow", "visible");
      setSavedStyle(rightContainer, "background", "#ffffff");
    }

    const old = document.getElementById("__cautio_stitched_panel");
    if (old) old.remove();

    const host = rightContainer || document.body;
    const panel = document.createElement("div");
    panel.id = "__cautio_stitched_panel";
    const sideRect = sideEl && sideEl.getBoundingClientRect().width <= 600
      ? sideEl.getBoundingClientRect()
      : { top: 64, left: 60, right: 380 };
    const hostRect = rightContainer ? host.getBoundingClientRect() : null;
    const availW = Math.max(520, hostRect && hostRect.width > 300 ? hostRect.width : (window.innerWidth - sideRect.right - 20));
    const topAnchor = Math.max(8, Math.round(sideRect.top));
    const availH = Math.max(300, window.innerHeight - topAnchor - 18);

    panel.style.cssText = [
      "box-sizing:border-box",
      rightContainer ? "width:100%" : `position:fixed;left:${Math.round(sideRect.right + 6)}px;top:${Math.round(sideRect.top)}px;width:${availW}px;z-index:9999`,
      "padding:10px 14px",
      "background:#ffffff",
      "display:flex",
      "flex-direction:column",
      "gap:12px",
      "align-items:stretch",
    ].join(";");

    const clearBar = document.createElement("button");
    clearBar.type = "button";
    clearBar.textContent = "Clear All Videos";
    clearBar.style.cssText = [
      "width:100%",
      "height:40px",
      "border:none",
      "border-radius:8px",
      "background:#111315",
      "color:#ffffff",
      "font-family:inherit",
      "font-size:13px",
      "font-weight:600",
      "display:flex",
      "align-items:center",
      "justify-content:center",
      "flex-shrink:0",
    ].join(";");
    panel.appendChild(clearBar);

    const n = capturedList.length;
    let cols = n === 1 ? 1 : n >= 7 ? 3 : 2;
    let rows = Math.ceil(n / cols);
    const gridMaxH = Math.max(240, availH - 64);
    const gap = 12;

    // If 2 columns would overflow viewport vertically (e.g. 5-6 feeds on shorter laptop screens), switch to 3 cols or scale tiles proportionally
    let tileW = cols === 1
      ? Math.min(720, Math.floor(availW - 28))
      : Math.floor((availW - 28 - gap * (cols - 1)) / cols);
    let tileH = Math.round((tileW * 9) / 16);

    if (n >= 5 && cols === 2 && rows * tileH + (rows - 1) * gap > gridMaxH) {
      cols = 3;
      rows = Math.ceil(n / cols);
      tileW = Math.floor((availW - 28 - gap * (cols - 1)) / cols);
      tileH = Math.round((tileW * 9) / 16);
    }
    if (rows * tileH + (rows - 1) * gap > gridMaxH) {
      tileH = Math.max(135, Math.floor((gridMaxH - (rows - 1) * gap) / rows));
      tileW = Math.min(tileW, Math.round((tileH * 16) / 9));
    }

    const grid = document.createElement("div");
    grid.style.cssText = [
      "display:flex",
      "flex-wrap:wrap",
      "justify-content:center",
      `gap:${gap}px`,
      "width:100%",
    ].join(";");

    for (const item of capturedList) {
      const tile = document.createElement("div");
      tile.style.cssText = [
        "position:relative",
        `width:${tileW}px`,
        `height:${tileH}px`,
        "border-radius:10px",
        "overflow:hidden",
        "background:#000000",
        "flex:0 0 auto",
      ].join(";");

      const img = document.createElement("img");
      img.src = item.dataUrl;
      img.alt = `${item.plate} ${item.channel}`;
      img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
      tile.appendChild(img);

      const overlay = document.createElement("div");
      overlay.style.cssText = [
        "position:absolute",
        "top:10px",
        "right:10px",
        "display:flex",
        "align-items:center",
        "gap:6px",
        "z-index:5",
      ].join(";");

      const badgeStyle = [
        "background:rgba(17,24,39,0.72)",
        "backdrop-filter:blur(4px)",
        "color:#ffffff",
        "font-family:inherit",
        "font-size:12px",
        "font-weight:500",
        "line-height:1",
        "padding:6px 11px",
        "border-radius:9999px",
        "white-space:nowrap",
      ].join(";");

      const chPill = document.createElement("span");
      chPill.textContent = item.channel;
      chPill.style.cssText = badgeStyle;
      overlay.appendChild(chPill);

      const platePill = document.createElement("span");
      platePill.textContent = item.plate;
      platePill.style.cssText = badgeStyle;
      overlay.appendChild(platePill);

      const closePill = document.createElement("span");
      closePill.textContent = "✕";
      closePill.style.cssText = [
        "background:rgba(17,24,39,0.72)",
        "backdrop-filter:blur(4px)",
        "color:#ffffff",
        "width:24px",
        "height:24px",
        "border-radius:9999px",
        "display:inline-flex",
        "align-items:center",
        "justify-content:center",
        "font-size:11px",
        "font-weight:600",
      ].join(";");
      overlay.appendChild(closePill);

      tile.appendChild(overlay);
      grid.appendChild(tile);
    }

    panel.appendChild(grid);
    host.appendChild(panel);
    return { panel, clearBar, grid };
  }

  function restoreSnapshotLayout() {
    const stitched = document.getElementById("__cautio_stitched_panel");
    if (stitched) stitched.remove();
    const saved = window.__cautioSnapSavedStyles || [];
    for (let i = saved.length - 1; i >= 0; i--) {
      const { el, prop, prev } = saved[i];
      try {
        if (el && el.isConnected) el.style[prop] = prev;
      } catch {}
    }
    window.__cautioSnapSavedStyles = [];
    if (window.__cautioSnapLeftOfflineTab) {
      window.__cautioSnapLeftOfflineTab = false;
      try {
        const sideEl = findVehicleStatusPanel();
        const allPill = sideEl && Array.from(sideEl.querySelectorAll("button, span, div"))
          .find((el) => el.children.length <= 2 && /^All\s*\d+$/i.test((el.innerText || "").replace(/\s+/g, " ").trim()));
        if (allPill) allPill.click();
      } catch {}
    }
    window.dispatchEvent(new Event("resize"));
  }

  function extractCardPlate(cardText) {
    const lines = String(cardText || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const rawLine of lines) {
      if (CAM_PILL_RE.test(rawLine)) continue;
      if (/^(In-trip|Idle(?:\s+since)?|Idling|Stopped(?:\s+since)?|Offline(?:\s+since)?|Network\s+Unavailable)\b/i.test(rawLine)) continue;
      if (/^\d+(?:\.\d+)?\s*km\/h/i.test(rawLine) || /^\d+\s*[smhd]\s*ago$/i.test(rawLine)) continue;
      const cleaned = rawLine.replace(/\s+(In-trip|Idle\b|Stopped\b|Offline\b|Running\b).*$/i, "").trim();
      if (!cleaned) continue;
      if (/^[A-Z]{2}\s+\d{1,2}\s+[A-Z]{1,3}\s+\d{1,4}$/i.test(cleaned)) {
        return cleaned.replace(/\s+/g, " ");
      }
      const firstTok = cleaned.split(/\s+/)[0];
      if (firstTok && normalizePlate(firstTok).length >= 5) return firstTok;
      if (normalizePlate(cleaned).length >= 4) return cleaned.slice(0, 24);
    }
    return ((cardText || "").split("\n").find(Boolean) || "").trim().split(/\s+/)[0] || "Vehicle";
  }

  function collectActiveCards(sideEl, includeInactive = false) {
    if (!sideEl) return [];
    const pills = Array.from(sideEl.querySelectorAll("button, span")).filter((b) =>
      CAM_PILL_RE.test((b.textContent || "").trim())
    );

    const cardSet = new Set();
    for (const pill of pills) {
      let cur = pill.parentElement;
      let best = null;
      while (cur && cur !== sideEl && cur !== document.body) {
        const r = cur.getBoundingClientRect();
        const t = cur.innerText || "";
        const statusMatches = t.match(/(In-trip|Idle since|Idling|Offline since|Stopped since|Network Unavailable)/gi) || [];
        if (statusMatches.length === 1 && r.width >= 160 && r.height >= 55 && r.height <= 260) {
          best = cur;
        } else if (statusMatches.length > 1) {
          break;
        }
        cur = cur.parentElement;
      }
      if (best) cardSet.add(best);
    }

    const cards = [];
    for (const card of cardSet) {
      const t = card.innerText || "";
      const isRunning = /In-trip/i.test(t);
      const isIdle = /Idle since|Idling/i.test(t);
      if (!includeInactive && ((!isRunning && !isIdle) || /Offline since|Stopped since|Network Unavailable/i.test(t))) continue;

      const cardPills = Array.from(card.querySelectorAll("button, span")).filter((b) =>
        CAM_PILL_RE.test((b.textContent || "").trim())
      );
      if (!cardPills.length) continue;

      const plate = extractCardPlate(t);
      const status = t.match(/(?:In-trip(?:\s+since)?|Idle since|Idling|Offline since|Stopped since|Network Unavailable(?: since)?)(?:\s+\d+\s*(?:seconds?|minutes?|mins?|hours?|hrs?|days?|[smhd]))*/i)?.[0];
      cards.push({ card, plate, isRunning, status: status?.replace(/\s+/g, " "), pills: cardPills });
    }

    // Running (In-trip) vehicles always come before Idle vehicles
    cards.sort((a, b) => (a.isRunning === b.isRunning ? 0 : a.isRunning ? -1 : 1));
    return cards;
  }

  function isElVisible(el) {
    if (!el || !el.isConnected) return false;
    const win = el.ownerDocument?.defaultView || window;
    const st = win.getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") < 0.05) return false;
    const r = getViewportRect(el);
    return r.width > 0 && r.height > 0;
  }

  function findSingleTileRoot(mediaEl, vidContainer) {
    const sideEl = findVehicleStatusPanel();
    const mRect = getViewportRect(mediaEl);
    let cur = mediaEl.parentElement;
    let chosen = mediaEl.parentElement;
    while (cur && cur !== vidContainer && cur !== document.body) {
      if (Array.from(cur.querySelectorAll('button, [role="button"]')).some((b) => /Clear(?:\s+All)?\s+Videos?/i.test(b.textContent || ""))) {
        break;
      }
      const mediaCount = getPlayableMediaInRoot(cur, sideEl).length;
      if (mediaCount > 1) break;
      const connCount = Array.from(cur.querySelectorAll("*"))
        .filter((el) => el.children.length === 0 && isElVisible(el) && /^(Connecting|Reconnecting|Loading stream)/i.test((el.textContent || "").trim())).length;
      if (connCount > 1) break;
      const closeBtns = Array.from(cur.querySelectorAll('button, [role="button"]')).filter((b) => {
        const txt = (b.textContent || "").trim();
        const aria = (b.getAttribute?.("aria-label") || b.getAttribute?.("title") || "").trim();
        return !/Clear/i.test(txt) && (txt === "✕" || txt === "×" || txt === "X" || /close|remove/i.test(aria));
      }).length;
      if (closeBtns > 1) break;
      chosen = cur;
      const parent = cur.parentElement;
      if (parent) {
        const win = parent.ownerDocument?.defaultView || window;
        const pst = win.getComputedStyle(parent);
        if ((pst.display.includes("grid") || pst.display.includes("flex")) && parent.children.length >= 2) {
          const sibHasOverlay = Array.from(parent.children).some((ch) =>
            ch !== cur && (/Connecting|Reconnecting|Buffering|Loading|Offline|ADAS|DMS|Passenger|Rear|Cabin|Front|Ch\s*\d+/i.test(ch.innerText || "") || ch.querySelector('video, canvas, [class*="animate-spin"], button'))
          );
          if (sibHasOverlay) break;
        }
        const pr = getViewportRect(parent);
        if (mRect.width > 40 && mRect.height > 40 && pr.width > mRect.width * 1.75 && pr.height > mRect.height * 1.75) {
          break;
        }
      }
      cur = cur.parentElement;
    }
    return chosen || mediaEl.parentElement;
  }

  function hasVisibleStatusBlock(tile) {
    if (!tile) return false;
    // Inspect direct text too, e.g. a status with a nested icon or animated dots.
    for (const el of [tile, ...tile.querySelectorAll("*")]) {
      if (el.closest("button") || !isElVisible(el)) continue;
      const txt = Array.from(el.childNodes)
        .filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent).join(" ").trim();
      if (/^(Connecting|Reconnecting|Buffering|Loading\s*(?:stream|video)?|Stream\s*(?:unavailable|offline|failed)|Failed\s*to\s*load|Unable\s*to\s*(?:load|connect)|Camera\s*offline|Device\s*offline)\b/i.test(txt)) {
        return true;
      }
    }
    // A camera badge or watermark SVG can remain visible throughout playback.
    const loader = '[class*="animate-spin"], [class*="spinner" i], [class~="loader" i], svg[class*="loader" i], [role="progressbar"], [aria-label*="loading" i]';
    for (const sp of tile.querySelectorAll(loader + ", svg")) {
      if (sp.closest('button, [role="button"], a') || !isElVisible(sp)) continue;
      const win = sp.ownerDocument?.defaultView || window;
      const animName = win.getComputedStyle(sp).animationName || "";
      if (!sp.matches(loader) && !sp.querySelector?.("animateTransform, animate") &&
          !/spin|load|rotat/i.test(animName)) continue;
      const r = getViewportRect(sp);
      if (r.width >= 16 && r.height >= 16) return true;
    }
    return false;
  }

  function closeSingleTile(tile) {
    if (!tile || !tile.isConnected) return false;
    const btns = Array.from(tile.querySelectorAll('button, [role="button"], span'))
      .filter((b) => !/Clear/i.test(b.textContent || ""));
    const explicitX = btns.find((b) => {
      const txt = (b.textContent || "").trim();
      const aria = (b.getAttribute?.("aria-label") || b.getAttribute?.("title") || "").trim();
      return txt === "✕" || txt === "×" || txt === "X" || /close|remove/i.test(aria);
    });
    if (explicitX) {
      try { explicitX.click(); return true; } catch {}
    }
    const tileRect = getViewportRect(tile);
    const cornerIconBtn = btns.find((b) => {
      if (b.tagName !== "BUTTON" || (b.textContent || "").trim() !== "" || !b.querySelector("svg")) return false;
      const r = getViewportRect(b);
      return tileRect.width > 0 && (r.top - tileRect.top < 48) && (tileRect.right - r.right < 56);
    });
    if (cornerIconBtn) {
      try { cornerIconBtn.click(); return true; } catch {}
    }
    return false;
  }

  function getTileContainerAndElements(vidContainer) {
    if (!vidContainer) return { tiles: [], mediaEls: [], vids: [], connEls: [] };
    const sideEl = findVehicleStatusPanel();
    const mediaEls = getPlayableMediaInRoot(vidContainer, sideEl);
    const vids = mediaEls.filter((m) => m.tagName === "VIDEO");
    const connEls = Array.from(vidContainer.querySelectorAll("*")).filter(
      (el) => el.children.length === 0 && isElVisible(el) && /Connecting/i.test(el.textContent || "")
    );

    const tileSet = new Set();
    for (const m of mediaEls) {
      const root = findSingleTileRoot(m, vidContainer);
      if (root) tileSet.add(root);
    }
    return { tiles: Array.from(tileSet), mediaEls, vids, connEls };
  }

  function readTileLabel(tile, fallbackInfo, knownPlates = null) {
    if (!tile) return fallbackInfo;
    const raw = (tile.innerText || "").replace(/\s+/g, " ").trim();
    const chMatch = raw.match(/\b(ADAS|DMS|Passenger|Rear|Cabin|Front|Back|Side|Left|Right|Cargo|Ch\s*\d+)\b/i);
    const channel = chMatch ? chMatch[1].toUpperCase() : fallbackInfo.channel;
    const rawTokens = raw.split(/\s+/);
    if (knownPlates && knownPlates.size) {
      for (const tok of rawTokens) {
        const norm = normalizePlate(tok);
        if (norm && knownPlates.has(norm)) {
          return { plate: knownPlates.get(norm), channel };
        }
      }
      const rawNorm = normalizePlate(raw);
      if (rawNorm) {
        for (const [norm, origPlate] of knownPlates.entries()) {
          if (norm.length >= 5 && rawNorm.includes(norm)) {
            return { plate: origPlate, channel };
          }
        }
      }
    }
    const tokens = rawTokens
      .map((tok) => tok.replace(/[^A-Za-z0-9-]/g, ""))
      .filter((tok) => {
        const norm = normalizePlate(tok);
        return norm.length >= 5 && norm.length <= 14 && !NON_PLATE_WORDS_RE.test(norm);
      });
    return {
      plate: tokens[0] || fallbackInfo.plate,
      channel,
    };
  }

  function inspectVehiclePanelState(tick = 0) {
    const sideEl = findVehicleStatusPanel();
    const stxt = sideEl ? (sideEl.innerText || "") : "";
    const grab = (label) => {
      const m = stxt.match(new RegExp(`\\b${label}\\s*(\\d+)`, "i"));
      return m ? parseInt(m[1], 10) : null;
    };
    const counts = {
      all: grab("All"),
      running: grab("Running"),
      idle: grab("Idle"),
      stopped: grab("Stopped"),
      offline: grab("Offline"),
      low_network: grab("Low network"),
    };
    const stripped = stxt.replace(/Low network\s*\d+/gi, "");
    const hasCards = /Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable/i.test(stripped);
    const hasActive = /In-trip|Idle since|Idling/i.test(stripped);
    const skelEls = sideEl ? Array.from(sideEl.querySelectorAll('[class*="animate-pulse"], [class*="skeleton"], svg[class*="animate-spin"]')) : [];
    const hasSkeleton = skelEls.some((el) => {
      if (!hasCards) return true;
      const r = el.getBoundingClientRect();
      return r.width >= 36 || r.height >= 14;
    });
    const isZeroConfirmed = (counts.all === 0 && /No vehicles found/i.test(stxt) && tick >= 8);
    const ready = Boolean(sideEl && !hasSkeleton && counts.all !== null && ((counts.all > 0 && hasCards) || isZeroConfirmed));
    return { sideEl, ready, counts, hasActive, hasSkeleton };
  }

  async function readLiveTrackingCounts() {
    for (let i = 0; i < 25; i++) {
      const st = inspectVehiclePanelState(i);
      if (st.ready) {
        return { ok: true, counts: st.counts };
      }
      await sleep(450);
    }
    return { ok: false, counts: null };
  }

  function isCanvasNonBlank(canvas) {
    try {
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return true;
      const w = canvas.width;
      const h = canvas.height;
      const xs = [0.2, 0.5, 0.8].map((f) => Math.max(0, Math.min(w - 1, Math.floor(w * f))));
      const ys = [0.2, 0.5, 0.8].map((f) => Math.max(0, Math.min(h - 1, Math.floor(h * f))));
      let maxVal = 0;
      for (const x of xs) {
        for (const y of ys) {
          const d = ctx.getImageData(x, y, 1, 1).data;
          maxVal = Math.max(maxVal, d[0], d[1], d[2]);
          if (maxVal > 6) return true;
        }
      }
      return false;
    } catch {
      return true;
    }
  }

  async function grabTrackFrameDataUrl(track) {
    if (typeof ImageCapture === "undefined" || !track || track.readyState !== "live" || !track.enabled) {
      return "";
    }
    let bmp = null;
    let expired = false;
    try {
      const ic = new ImageCapture(track);
      bmp = await Promise.race([
        ic.grabFrame().then(frame => {
          if (!expired) return frame;
          frame.close();
          return null;
        }),
        sleep(1200).then(() => null),
      ]);
      if (!bmp || bmp.width <= 0 || bmp.height <= 0) return "";
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext("2d", { willReadFrequently: true }).drawImage(bmp, 0, 0, c.width, c.height);
      if (!isCanvasNonBlank(c)) return "";
      return c.toDataURL("image/jpeg", 0.90);
    } catch {
      return "";
    } finally {
      expired = true;
      try { if (bmp && typeof bmp.close === "function") bmp.close(); } catch {}
    }
  }

  function buildTileCropRect(media) {
    let rectBox = getViewportRect(media);
    if (
      rectBox.width >= 80 &&
      rectBox.height >= 50 &&
      (rectBox.bottom <= 20 || rectBox.top >= window.innerHeight - 20)
    ) {
      try {
        media.scrollIntoView({ block: "nearest", inline: "nearest" });
        rectBox = getViewportRect(media);
      } catch {}
    }
    if (rectBox.width < 80 || rectBox.height < 50) return null;
    const x = Math.max(0, Math.round(rectBox.left));
    const y = Math.max(0, Math.round(rectBox.top));
    const right = Math.min(window.innerWidth, Math.round(rectBox.right));
    const bottom = Math.min(window.innerHeight, Math.round(rectBox.bottom));
    const w = right - x;
    const h = bottom - y;
    if (w < 60 || h < 40) return null;
    return {
      x,
      y,
      width: w,
      height: h,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
    };
  }

  async function captureLiveTilesIntoMap(vidContainer, capturedMap, fallbackTargets = [], knownPlates = null, allowCrop = true) {
    const sideEl = findVehicleStatusPanel();
    let scope = vidContainer || findRightWorkspaceContainer(sideEl) || document.body;
    let { tiles, mediaEls, connEls } = getTileContainerAndElements(scope);
    if (!mediaEls.length && scope !== document.body) {
      const fallbackScope = findRightWorkspaceContainer(sideEl) || document.body;
      const fb = getTileContainerAndElements(fallbackScope);
      if (fb.mediaEls.length) {
        scope = fallbackScope;
        tiles = fb.tiles;
        mediaEls = fb.mediaEls;
        connEls = fb.connEls;
      }
    }

    const stats = {
      activeNow: 0,
      mediaFound: mediaEls.length,
      readyVideosFound: 0,
      liveTracksFound: 0,
      connectingBlocked: connEls.length,
      unmatchedTiles: 0,
      blankFramesSkipped: 0,
      taintedBlocked: 0,
    };

    for (let idx = 0; idx < mediaEls.length; idx++) {
      const media = mediaEls[idx];
      if (!media || !media.isConnected) continue;
      // Background players may provide a live track before the element has a box.
      if (!isElVisible(media) && !(media.tagName === "VIDEO" && media.srcObject?.getVideoTracks?.().length)) continue;

      let hasVideoDims = true;
      let liveTrack = null;
      if (media.tagName === "VIDEO") {
        if (media.paused && !media.ended && (media.srcObject || media.currentSrc || media.src)) {
          try {
            media.muted = true;
            media.play().catch(() => {});
          } catch {}
        }
        hasVideoDims = media.readyState >= 2 && media.videoWidth > 0 && media.videoHeight > 0;
        if (hasVideoDims) stats.readyVideosFound++;
        const tracks = media.srcObject && typeof media.srcObject.getVideoTracks === "function"
          ? media.srcObject.getVideoTracks()
          : [];
        liveTrack = tracks.find((t) => t && t.readyState === "live" && t.enabled) || null;
        if (liveTrack) stats.liveTracksFound++;
        if (!hasVideoDims && !liveTrack) continue;
      } else if (media.tagName === "CANVAS") {
        if (media.width < 120 || media.height < 75) continue;
      } else if (media.tagName === "IMG") {
        if (!media.complete || media.naturalWidth < 160 || media.naturalHeight < 90) continue;
      }

      const tile = findSingleTileRoot(media, scope) || tiles.find((t) => t.contains(media)) || media.parentElement;
      if (hasVisibleStatusBlock(tile)) {
        stats.connectingBlocked++;
        continue;
      }

      const fallback = fallbackTargets[idx] || fallbackTargets[0] || { plate: `Vehicle ${idx + 1}`, channel: "CAM" };
      const info = readTileLabel(tile, fallback, knownPlates);
      const key = `${info.plate}__${info.channel}`;
      if (!fallbackTargets.some(t => t.plate === info.plate && t.channel === info.channel)) {
        stats.unmatchedTiles++;
        continue;
      }
      if (!allowCrop && capturedMap.get(key)?.dataUrl) continue;
      const tileRect = allowCrop ? buildTileCropRect(media) : null;

      let dataUrl = "";
      let tainted = false;
      let blankCanvas = false;
      if (media.tagName !== "VIDEO" || hasVideoDims) {
        try {
          const c = document.createElement("canvas");
          c.width = media.tagName === "VIDEO" ? media.videoWidth : (media.tagName === "IMG" ? media.naturalWidth : media.width);
          c.height = media.tagName === "VIDEO" ? media.videoHeight : (media.tagName === "IMG" ? media.naturalHeight : media.height);
          c.getContext("2d", { willReadFrequently: true }).drawImage(media, 0, 0, c.width, c.height);
          if (!isCanvasNonBlank(c)) {
            blankCanvas = true;
          } else {
            dataUrl = c.toDataURL("image/jpeg", 0.90);
          }
        } catch {
          tainted = true;
        }
      }

      if (!dataUrl && liveTrack) {
        dataUrl = await grabTrackFrameDataUrl(liveTrack);
      }

      if (blankCanvas && !dataUrl) {
        stats.blankFramesSkipped++;
        continue;
      }
      if (tainted && !dataUrl) {
        stats.taintedBlocked++;
      }

      const canUseCrop = allowCrop && !!tileRect && tainted;
      if ((dataUrl && dataUrl.length > 500) || canUseCrop) {
        stats.activeNow++;
        const prev = capturedMap.get(key);
        capturedMap.set(key, {
          key,
          plate: info.plate,
          channel: info.channel,
          dataUrl: dataUrl || "",
          needsCrop: !dataUrl && canUseCrop,
          rect: tileRect,
          tileEl: tile,
          playback: media.tagName === "VIDEO" ? {
            currentTime: Number.isFinite(media.currentTime) ? media.currentTime : null,
            duration: Number.isFinite(media.duration) ? media.duration : null,
            muted: media.muted || media.volume === 0,
          } : null,
          ticksLive: (prev?.ticksLive || 0) + 1,
        });
      }
    }
    return stats;
  }

  async function clearOpenVideosWait(signal) {
    const existingClear = findClearVideosButton();
    if (!existingClear) return;
    existingClear.click();
    const until = Date.now() + 2600;
    while (!signal?.aborted && Date.now() < until) {
      if (!document.querySelector("video")) {
        // Some dashboard versions leave Clear All Videos mounted on an empty grid.
        const { vidPane } = findVideoGridContainer();
        if (!vidPane || (!getPlayableMediaInRoot(vidPane).length && !/Connecting/i.test(vidPane.innerText))) break;
      }
      await waitForPlayerChange(160, signal, true);
    }
  }

  function findOfflineBottomAnchor(sideEl) {
    if (!sideEl) return null;
    const cards = Array.from(sideEl.querySelectorAll("div")).filter((d) => {
      const r = d.getBoundingClientRect();
      const t = d.innerText || "";
      return r.width >= 160 && r.height >= 55 && r.height <= 260 && /Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable/i.test(t) &&
        (t.match(/(Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable)/gi) || []).length === 1;
    });
    if (!cards.length) return null;
    let maxBottom = 0;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (r.top < window.innerHeight && r.bottom > maxBottom) {
        maxBottom = Math.min(r.bottom, sideEl.getBoundingClientRect().bottom);
      }
    }
    return maxBottom || null;
  }

  async function ensureAllFilterPillSelected(sideEl) {
    if (!sideEl) return false;
    const allPill = Array.from(sideEl.querySelectorAll("button, span, div"))
      .find((el) => el.children.length <= 2 && /^All\s*\d+$/i.test((el.innerText || "").replace(/\s+/g, " ").trim()));
    if (!allPill) return false;
    allPill.click();
    await sleep(450);
    for (let w = 0; w < 10; w++) {
      const st = inspectVehiclePanelState(w);
      if (st.ready) break;
      await sleep(250);
    }
    return true;
  }

  async function prepareSnapshotView({ channel = "ADAS", maxVehicles = 6, mode = "live" }) {
    if (!isCautioLoggedIn()) {
      return { ok: false, error: "Cautio AI login required — log into ind-1.cautio.ai tab." };
    }

    restoreSnapshotLayout();
    let cleanMode = String(mode || "live").toLowerCase();
    let isOfflineMode = cleanMode === "offline" || cleanMode === "offline_list";
    const deadlineMs = Date.now() + 125000;

    try {
      // Wait strictly until skeletons/spinners disappear and real counts + vehicle cards hydrate
      let panelState = null;
      for (let i = 0; i < 32; i++) {
        const st = inspectVehiclePanelState(i);
        if (st.ready) {
          panelState = st;
          break;
        }
        await sleep(450);
      }

      if (!panelState || !panelState.ready) {
        return {
          ok: false,
          error: isOfflineMode
            ? "Cautio Vehicle Status panel did not finish loading."
            : "Cautio Live Tracking did not finish loading vehicles.",
        };
      }

      if (!isOfflineMode && !panelState.hasActive && ((panelState.counts?.running || 0) > 0 || (panelState.counts?.idle || 0) > 0)) {
        // Recover if an earlier Offline filter pill was left active in this tab
        if (await ensureAllFilterPillSelected(panelState.sideEl)) {
          panelState = inspectVehiclePanelState(10);
        }
      }

      const pillCounts = panelState.counts || {};
      if ((pillCounts.all || 0) === 0) {
        return {
          ok: false,
          reason: "no_vehicles",
          counts: pillCounts,
          error: "No vehicles linked in Cautio for this organisation.",
        };
      }

      if (!isOfflineMode && !panelState.hasActive) {
        if ((pillCounts.running || 0) === 0 && (pillCounts.idle || 0) === 0 && (pillCounts.stopped || 0) === 0) {
          isOfflineMode = true;
          cleanMode = "offline";
        } else {
          return {
            ok: false,
            counts: pillCounts,
            error: "Cautio Live Tracking has no active (In-trip/Idle) vehicles to stream.",
          };
        }
      }
      await sleep(350);

      const sideEl = findVehicleStatusPanel();
      const scrollEl = findVehicleScrollContainer(sideEl);

      if (isOfflineMode) {
        await clearOpenVideosWait();
        if (cleanMode === "offline_list" && sideEl) {
          const offPill = Array.from(sideEl.querySelectorAll("button, span, div"))
            .find((el) => el.children.length <= 2 && /^Offline\s*\d+$/i.test((el.innerText || "").replace(/\s+/g, " ").trim()));
          if (offPill) {
            offPill.click();
            window.__cautioSnapLeftOfflineTab = true;
            await sleep(450);
            for (let w = 0; w < 10; w++) {
              const sk = sideEl.querySelector('[class*="animate-pulse"], [class*="skeleton"], svg[class*="animate-spin"]');
              if (!sk || (sk.getBoundingClientRect().width < 36 && sk.getBoundingClientRect().height < 14)) break;
              await sleep(250);
            }
          }
        }
        if (scrollEl) scrollEl.scrollTop = 0;
        window.scrollTo(0, 0);
        await sleep(220);

        const sideBox = sideEl ? sideEl.getBoundingClientRect() : null;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        let crop = null;
        if (sideBox && sideBox.width > 100 && sideBox.height > 100) {
          const contentBottom = findOfflineBottomAnchor(sideEl);
          const x = Math.max(0, Math.round(sideBox.left - 4));
          const y = Math.max(0, Math.round(sideBox.top - 4));
          const right = Math.min(vw, Math.round(sideBox.right + 4));
          const tightBottom = contentBottom ? Math.min(sideBox.bottom + 4, contentBottom + 14) : sideBox.bottom + 4;
          const bottom = Math.min(vh, Math.max(y + 180, Math.round(tightBottom)));
          crop = { x, y, width: Math.max(100, right - x), height: Math.max(100, bottom - y), viewportW: vw, viewportH: vh, dpr: window.devicePixelRatio || 1 };
        }
        return {
          ok: true,
          mode: cleanMode,
          counts: pillCounts,
          loaded_count: 0,
          total_opened: 0,
          channel: "OFFLINE",
          crop,
          frames: [],
        };
      }

      const rawLimit = String(maxVehicles ?? "all").trim().toLowerCase();
      const limitNum = (rawLimit === "all" || rawLimit === "0" || rawLimit === "")
        ? 9999
        : Math.max(1, parseInt(rawLimit, 10) || 9999);
      const { targets, backupTargets, knownPlates } = await buildLiveTargetsPlan(sideEl, scrollEl, channel, limitNum);
      if (!targets.length) {
        return { ok: false, error: `No active Running/Idle vehicles have '${channel}' cameras available.` };
      }

      const capturedMap = new Map();
      const chunkSize = targets.length > 6 ? 5 : targets.length;
      const deadlineMs = Date.now() + 125000;
      for (let off = 0; off < targets.length; off += chunkSize) {
        if (Date.now() > deadlineMs) break;
        const batch = targets.slice(off, off + chunkSize);
        await runBatchOpenWaitCapture(batch, knownPlates, capturedMap, 8000);
      }

      const missing = targets.filter((t) => !capturedMap.has(`${t.plate}__${t.channel}`));
      if (missing.length > 0 && Date.now() < deadlineMs) {
        for (let off = 0; off < missing.length; off += 2) {
          if (Date.now() > deadlineMs) break;
          await runBatchOpenWaitCapture(missing.slice(off, off + 2), knownPlates, capturedMap, 7000);
        }
        if (capturedMap.size < targets.length && backupTargets.length > 0 && Date.now() < deadlineMs) {
          for (let off = 0; off < backupTargets.length && capturedMap.size < targets.length; off += 2) {
            if (Date.now() > deadlineMs) break;
            await runBatchOpenWaitCapture(backupTargets.slice(off, off + 2), knownPlates, capturedMap, 7000);
          }
        }
      }

      const capturedList = [];
      const usedKeys = new Set();
      for (const t of targets) {
        const k = `${t.plate}__${t.channel}`;
        if (capturedMap.has(k) && !usedKeys.has(k)) {
          usedKeys.add(k);
          capturedList.push(capturedMap.get(k));
        }
      }
      for (const [k, val] of capturedMap.entries()) {
        if (!usedKeys.has(k)) {
          usedKeys.add(k);
          capturedList.push(val);
        }
      }

      if (!capturedList.length) {
        return {
          ok: false,
          reason: "no_live_frames",
          error: `No live frames captured from ${targets.length} camera(s). Check playback in Cautio Live Tracking and retry.`,
        };
      }

      highlightCapturedPills(sideEl, capturedList);
      if (scrollEl) scrollEl.scrollTop = 0;
      window.scrollTo(0, 0);
      await sleep(150);

      const rightContainer = findRightWorkspaceContainer(sideEl);
      const { panel: stitchedPanel, clearBar, grid } = buildStitchedPanel(rightContainer, sideEl, capturedList);
      await sleep(220);

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rawSideBox = sideEl ? sideEl.getBoundingClientRect() : null;
      const sideBox = rawSideBox && rawSideBox.width > 120 && rawSideBox.width <= 600 ? rawSideBox : null;
      const panelBox = stitchedPanel.getBoundingClientRect();
      const clearBox = clearBar.getBoundingClientRect();
      const gridBox = grid.getBoundingClientRect();

      let crop = null;
      if (panelBox && panelBox.width > 200) {
        const topY = Math.min(sideBox ? sideBox.top : 9999, clearBox.top);
        const x = Math.max(0, Math.round((sideBox ? sideBox.left : panelBox.left) - 4));
        const y = Math.max(0, Math.round(topY - 6));
        const right = Math.min(vw, Math.round(Math.max(clearBox.right, panelBox.right) + 4));
        const tilesBottom = Math.max(clearBox.bottom, gridBox.bottom) + 12;
        const bottomTarget = Math.max(tilesBottom, Math.min(sideBox ? sideBox.bottom : tilesBottom, tilesBottom + 80));
        const bottom = Math.min(vh, Math.round(bottomTarget));
        if (right - x > 280 && bottom - y > 180) {
          crop = {
            x,
            y,
            width: right - x,
            height: bottom - y,
            viewportW: vw,
            viewportH: vh,
            dpr: window.devicePixelRatio || 1,
          };
        }
      }

      return {
        ok: true,
        mode: "live",
        counts: pillCounts,
        loaded_count: capturedList.length,
        total_opened: capturedList.length,
        attempted_count: targets.length,
        channel: String(channel || "ADAS").trim().toUpperCase(),
        crop,
        frames: capturedList.map((item) => ({
          plate: item.plate,
          channel: item.channel,
          dataUrl: item.dataUrl || "",
          needsCrop: !!item.needsCrop,
          rect: item.rect || null,
        })),
      };
    } catch (err) {
      restoreSnapshotLayout();
      return { ok: false, error: err?.message || String(err) };
    }
  }

  async function scanAllActiveCards(sideEl, scrollEl) {
    const curSide = findVehicleStatusPanel() || sideEl;
    const curScroll = findVehicleScrollContainer(curSide) || scrollEl;
    const map = new Map();
    const grab = () => {
      for (const c of collectActiveCards(curSide)) {
        if (!map.has(c.plate)) map.set(c.plate, c);
      }
    };
    if (curScroll?.scrollTop) {
      curScroll.scrollTop = 0;
      await sleep(120);
    }
    grab();
    const counts = inspectVehiclePanelState().counts;
    const expected = (counts.running || 0) + (counts.idle || 0);
    if (expected && !map.size) {
      await waitForPlayerChange(180, null, true);
      grab();
    }
    if (curScroll && (!expected || map.size < expected)) {
      const maxScroll = Math.max(0, curScroll.scrollHeight - curScroll.clientHeight);
      const step = Math.max(160, Math.round(curScroll.clientHeight * 0.65));
      for (let pos = step; pos <= maxScroll + step; pos += step) {
        curScroll.scrollTop = Math.min(pos, maxScroll);
        await sleep(150);
        grab();
        if (pos >= maxScroll) break;
      }
      if (curScroll.scrollTop) {
        curScroll.scrollTop = 0;
        await sleep(100);
      }
    }
    return Array.from(map.values()).sort((a, b) => (a.isRunning === b.isRunning ? 0 : a.isRunning ? -1 : 1));
  }

  function expandRightVideoPane() {
    const { vidPane } = findVideoGridContainer();
    if (!vidPane) return;
    const panelWrapper = vidPane.closest("[data-panel]") || vidPane.parentElement;
    if (panelWrapper && panelWrapper.parentElement) {
      for (const sib of Array.from(panelWrapper.parentElement.children)) {
        if (
          sib !== panelWrapper &&
          (sib.querySelector('.gm-style, canvas[aria-label*="Map" i]') ||
            sib.getAttribute("role") === "separator" ||
            sib.hasAttribute("data-panel-resize-handle-id"))
        ) {
          setSavedStyle(sib, "display", "none");
        }
      }
      setSavedStyle(panelWrapper, "flex", "1 1 0%");
      setSavedStyle(panelWrapper, "maxWidth", "none");
      setSavedStyle(panelWrapper, "width", "100%");
      setSavedStyle(vidPane, "width", "100%");
      setSavedStyle(vidPane, "maxHeight", "none");
      setSavedStyle(vidPane, "overflow", "visible");
      window.dispatchEvent(new Event("resize"));
    }
  }

  async function buildLiveTargetsPlan(sideEl, scrollEl, channel = "ADAS", limitNum = 9999) {
    const preferred = String(channel || "ADAS").trim().toUpperCase();
    const candidates = await scanAllActiveCards(sideEl, scrollEl);

    const buildTargets = (allowFallbackCh, limitVehicles, skipPlates = new Set()) => {
      const list = [];
      let vehCount = 0;
      for (const item of candidates) {
        if (skipPlates.has(item.plate)) continue;
        if (vehCount >= limitVehicles) break;
        const uniqueByCh = new Map();
        for (const p of item.pills) {
          const ch = (p.textContent || "").trim().toUpperCase();
          if (!uniqueByCh.has(ch)) uniqueByCh.set(ch, p);
        }
        if (!uniqueByCh.size) continue;

        if (preferred === "ALL") {
          vehCount++;
          for (const [chName, btn] of uniqueByCh.entries()) {
            list.push({ plate: item.plate, channel: chName, isRunning: item.isRunning, card: item.card, btn });
          }
        } else {
          let targetBtn = uniqueByCh.get(preferred) || (uniqueByCh.size === 1 ? Array.from(uniqueByCh.values())[0] : null);
          if (!targetBtn && allowFallbackCh) targetBtn = Array.from(uniqueByCh.values())[0];
          if (targetBtn) {
            vehCount++;
            list.push({
              plate: item.plate,
              channel: (targetBtn.textContent || "").trim().toUpperCase(),
              isRunning: item.isRunning,
              card: item.card,
              btn: targetBtn,
            });
          }
        }
      }
      return list;
    };

    let usedFallback = false;
    let targets = buildTargets(false, limitNum);
    if (!targets.length && candidates.length) {
      usedFallback = true;
      targets = buildTargets(true, limitNum);
    }

    const initialPlates = new Set(targets.map((t) => t.plate));
    const backupTargets = limitNum < 9999 ? buildTargets(usedFallback, 6, initialPlates) : [];
    const knownPlates = new Map();
    for (const t of [...targets, ...backupTargets]) {
      const np = normalizePlate(t.plate);
      if (np) knownPlates.set(np, t.plate);
    }
    // Include visible offline cards for context, never as capture targets.
    const rows = new Map(candidates.map(c => [c.plate, c]));
    for (const card of collectActiveCards(sideEl, true)) {
      if (!rows.has(card.plate) && card.status) rows.set(card.plate, card);
    }
    const cards = Array.from(rows.values()).map(({ plate, isRunning, status, pills }) => ({
      plate, isRunning, status,
      channels: [...new Set(pills.map(p => p.textContent.trim().toUpperCase()))],
    }));
    return { targets, backupTargets, knownPlates, cards };
  }

  function highlightCapturedPills(sideEl, capturedList) {
    if (!sideEl || !capturedList?.length) return;
    const activeSet = new Set(capturedList.map((x) => `${x.plate}__${x.channel}`));
    for (const c of collectActiveCards(sideEl)) {
      for (const p of c.pills) {
        const ch = (p.textContent || "").trim().toUpperCase();
        if (activeSet.has(`${c.plate}__${ch}`)) {
          setSavedStyle(p, "backgroundColor", "#111315");
          setSavedStyle(p, "color", "#ffffff");
          setSavedStyle(p, "borderColor", "#111315");
        }
      }
    }
  }

  function getSidePanelCrop(sideEl) {
    const rawSideBox = sideEl ? sideEl.getBoundingClientRect() : null;
    if (!rawSideBox || rawSideBox.width <= 120 || rawSideBox.width > 600) return null;
    // A never-activated tab can have a 0x0 viewport. The exported panel
    // has its own layout and should not be clipped to the browser viewport.
    const vw = Math.max(window.innerWidth, rawSideBox.right + 4);
    const vh = Math.max(window.innerHeight, rawSideBox.bottom + 4);
    const contentBottom = findOfflineBottomAnchor(sideEl);
    const x = Math.max(0, Math.round(rawSideBox.left - 4));
    const y = Math.max(0, Math.round(rawSideBox.top - 4));
    const right = Math.min(vw, Math.round(rawSideBox.right + 4));
    const tightBottom = contentBottom ? Math.min(rawSideBox.bottom + 4, contentBottom + 14) : rawSideBox.bottom + 4;
    const bottom = Math.min(vh, Math.max(y + 180, Math.round(tightBottom)));
    return { x, y, width: Math.max(100, right - x), height: Math.max(100, bottom - y), viewportW: vw, viewportH: vh, dpr: window.devicePixelRatio || 1 };
  }

  async function findAndClickCardPill(item, sideEl, scrollEl, freshCandidates, signal) {
    let btn = item.btn && item.btn.isConnected ? item.btn : null;
    let card = item.card && item.card.isConnected ? item.card : null;
    const wantedPlate = normalizePlate(item.plate);
    const wantedCh = String(item.channel || "").trim().toUpperCase();

    const pickFromList = (list) => {
      const cardObj = (list || []).find((c) => c.card?.isConnected && normalizePlate(c.plate) === wantedPlate);
      if (!cardObj) return null;
      // Selecting a channel can replace sibling controls inside the vehicle card.
      const pill = cardObj.pills.find((p) => p.isConnected && (p.textContent || "").trim().toUpperCase() === wantedCh)
        || Array.from(cardObj.card.querySelectorAll("button, span"))
          .find((p) => p.isConnected && (p.textContent || "").trim().toUpperCase() === wantedCh);
      return pill ? { card: cardObj.card, btn: pill } : null;
    };

    if (!btn || !card) {
      const found = pickFromList(freshCandidates) || pickFromList(collectActiveCards(sideEl?.isConnected ? sideEl : findVehicleStatusPanel()));
      if (found) {
        card = found.card;
        btn = found.btn;
      }
    }

    if ((!btn || !card) && scrollEl) {
      const maxSc = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const step = Math.max(140, Math.round(scrollEl.clientHeight * 0.65));
      for (let pos = 0; pos <= maxSc + step; pos += step) {
        scrollEl.scrollTop = Math.min(pos, maxSc);
        await sleep(120);
        if (signal?.aborted) return false;
        const found = pickFromList(collectActiveCards(sideEl));
        if (found) {
          card = found.card;
          btn = found.btn;
          break;
        }
        if (pos >= maxSc) break;
      }
    }

    if (!btn || !card) return false;
    try {
      card.scrollIntoView({ block: "center", inline: "nearest" });
      if (signal?.aborted) return false;
      if (!btn.isConnected) {
        const current = pickFromList(collectActiveCards(findVehicleStatusPanel()));
        if (!current) return false;
        btn = current.btn;
      }
      btn.click();
      return true;
    } catch {
      return false;
    }
  }

  async function runBatchOpenWaitCapture(batchList, knownPlates, outMap, waitMs = 18000, keepOpenOnExit = false, allowCrop = true, signal = null, report = null) {
    await clearOpenVideosWait(signal);
    restoreSnapshotLayout();
    const sideEl = findVehicleStatusPanel();
    const scrollEl = findVehicleScrollContainer(sideEl);
    // The initial scan already enumerated the fleet. Re-find only this batch;
    // findAndClickCardPill scrolls for virtualized controls on demand.
    const freshCandidates = collectActiveCards(sideEl);
    const activeTargets = [];
    const clickFailed = [];

    for (const item of batchList) {
      if (signal?.aborted) break;
      const clicked = await findAndClickCardPill(item, sideEl, scrollEl, freshCandidates, signal);
      if (clicked) {
        activeTargets.push(item);
      } else {
        clickFailed.push({ plate: item.plate, channel: item.channel, isRunning: !!item.isRunning });
      }
      // Give the page a task to commit its selection before the next click.
      await window.scheduler?.yield?.();
    }
    if (!activeTargets.length) {
      return {
        opened: [],
        missing: batchList,
        diag: {
          requested: batchList.length,
          clicked: 0,
          clearBtnFound: Boolean(findClearVideosButton()),
          mediaFound: 0,
          readyVideosFound: 0,
          liveTracksFound: 0,
          connectingBlocked: 0,
          blankFramesSkipped: 0,
        },
      };
    }

    if (scrollEl) scrollEl.scrollTop = 0;
    let expandedPane = false;
    if (findVideoGridContainer().vidPane) {
      expandRightVideoPane();
      expandedPane = true;
    }

    const batchCaptured = new Map();
    const closedTiles = new Set();
    let maxMediaFound = 0;
    let maxReadyVideos = 0;
    let maxLiveTracks = 0;
    let lastConnectingBlocked = 0;
    let totalBlankSkipped = 0;
    let totalTaintedBlocked = 0;
    const deadline = Date.now() + waitMs;
    let unmatchedTiles = 0;
    while (!signal?.aborted) {
      const { vidPane } = findVideoGridContainer();
      if (vidPane && !expandedPane) {
        expandRightVideoPane();
        expandedPane = true;
      }
      const before = batchCaptured.size;
      const stats = await captureLiveTilesIntoMap(vidPane || document.body, batchCaptured, activeTargets, knownPlates, allowCrop);
      maxMediaFound = Math.max(maxMediaFound, stats.mediaFound);
      maxReadyVideos = Math.max(maxReadyVideos, stats.readyVideosFound);
      maxLiveTracks = Math.max(maxLiveTracks, stats.liveTracksFound);
      lastConnectingBlocked = stats.connectingBlocked;
      unmatchedTiles = stats.unmatchedTiles;
      totalBlankSkipped += stats.blankFramesSkipped;
      totalTaintedBlocked += stats.taintedBlocked || 0;
      if (signal?.aborted) break;
      const ready = activeTargets.every(t => {
        const frame = batchCaptured.get(t.plate + "__" + t.channel);
        return frame && (frame.dataUrl || frame.ticksLive >= 2);
      });
      if (ready || Date.now() >= deadline) break;
      if (report && batchCaptured.size > before) report([...batchCaptured.values()].slice(before));
      for (const [key, frame] of batchCaptured) {
        if (frame.dataUrl && frame.tileEl && !closedTiles.has(key)) {
          closedTiles.add(key);
          closeSingleTile(frame.tileEl);
        }
      }
      await waitForPlayerChange(Math.min(250, deadline - Date.now()), signal);
    }

    const opened = [];
    const missing = [...clickFailed];
    for (const t of activeTargets) {
      const k = `${t.plate}__${t.channel}`;
      if (batchCaptured.has(k)) {
        const item = batchCaptured.get(k);
        outMap.set(k, item);
        opened.push(item);
      } else {
        missing.push({ plate: t.plate, channel: t.channel, isRunning: !!t.isRunning });
      }
    }
    for (const [k, item] of batchCaptured.entries()) {
      if (!activeTargets.some((t) => `${t.plate}__${t.channel}` === k)) {
        outMap.set(k, item);
        opened.push(item);
      }
    }

    const diag = {
      requested: batchList.length,
      clicked: activeTargets.length,
      clearBtnFound: Boolean(findClearVideosButton()),
      mediaFound: maxMediaFound,
      readyVideosFound: maxReadyVideos,
      liveTracksFound: maxLiveTracks,
      connectingBlocked: lastConnectingBlocked,
      unmatchedTiles,
      blankFramesSkipped: totalBlankSkipped,
      taintedBlocked: totalTaintedBlocked,
    };

    if (!keepOpenOnExit) {
      await clearOpenVideosWait();
      restoreSnapshotLayout();
    }
    return { opened, missing, diag };
  }

  // captureVisibleTab requires switching away from Fleet Swipe. Render only the
  // Vehicle Status panel, with its current layout and colors, in the inactive tab.
  async function renderStatusPanel(panel, frames = [], panelHeight = 0, panelWidth = 297) {
    const crop = getSidePanelCrop(panel);
    if (!crop || !panel.isConnected) throw new Error("Cautio Vehicle Status panel is unavailable. Retry capture.");
    const box = panel.getBoundingClientRect();
    // Only change the exported copy. The tab may still be animating a pill's
    // foreground color when we read its computed style.
    const selected = new Set();
    const scroll = frames.length ? findVehicleScrollContainer(panel) : null;
    if (frames.length) {
      const keys = new Set(frames.map(f => f.plate + "__" + f.channel));
      for (const { plate, pills } of collectActiveCards(panel)) {
        for (const pill of pills) {
          if (keys.has(plate + "__" + pill.textContent.trim().toUpperCase())) selected.add(pill);
        }
      }
    }
    const targetHeight = Math.round(panelHeight * crop.width / panelWidth);
    const extra = scroll ? Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight,
      targetHeight - crop.height)) : 0;
    const doc = document.implementation.createHTMLDocument("");
    const copy = doc.importNode(panel, true);
    const source = [panel, ...panel.querySelectorAll("*")];
    const nodes = [copy, ...copy.querySelectorAll("*")];
    const properties = [
      "display", "box-sizing", "position", "inset", "z-index", "overflow", "visibility",
      "opacity", "width", "height", "min-width", "min-height", "max-width", "max-height",
      "margin", "padding", "border-top", "border-right", "border-bottom", "border-left",
      "border-radius", "box-shadow", "background-color", "background-image", "color",
      "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing",
      "text-align", "text-transform", "text-overflow", "white-space", "word-break", "direction",
      "vertical-align", "flex", "flex-flow", "align-items", "align-self", "align-content",
      "justify-content", "justify-items", "justify-self", "gap", "order", "grid-template-columns",
      "grid-template-rows", "grid-column", "grid-row", "transform", "transform-origin",
      "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
    ];
    for (let i = 0; i < source.length; i++) {
      const el = source[i];
      const node = nodes[i];
      if (!copy.contains(node)) continue;
      const style = getComputedStyle(el);
      if (style.display === "none" || el.matches("script,style,link,iframe,object,embed,template")) {
        node.remove();
        continue;
      }
      // Keep the SVG self-contained. Never fetch external resources or include
      // event handlers, application state, or typed input values in the export.
      for (const attr of Array.from(node.attributes)) {
        if (/^(on.*|style|src|srcset|href|xlink:href|value|data-.*)$/i.test(attr.name)) node.removeAttribute(attr.name);
      }
      for (const prop of properties) {
        const value = style.getPropertyValue(prop);
        if (value && !value.includes("url(")) node.style.setProperty(prop, value);
      }
      // Web fonts and the page's scrollbar CSS aren't available in a data SVG.
      node.style.fontFamily = "Arial, sans-serif";
      node.style.scrollbarWidth = "none";
      if (selected.has(el)) {
        node.style.backgroundColor = "#1e1e1e";
        node.style.borderColor = "#1e1e1e";
      }
      if (selected.has(el) || selected.has(el.closest("button"))) {
        node.style.color = "#fff";
        node.style.webkitTextFillColor = "#fff";
      }
      if (extra && (el === scroll || el.contains(scroll))) {
        node.style.height = (parseFloat(style.height) + extra) + "px";
        node.style.maxHeight = "none";
      }
    }
    Object.assign(copy.style, {
      position: "absolute", top: (box.top - crop.y) + "px", left: (box.left - crop.x) + "px",
      right: "auto", bottom: "auto", margin: "0", transform: "none",
    });
    const width = crop.width;
    const height = crop.height + extra;
    const markup = new XMLSerializer().serializeToString(copy);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`;
    const image = new Image();
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = frames.length ? 2 : Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    // Transparent panels inherit the page background, including in dark mode.
    for (let parent = panel.parentElement; parent; parent = parent.parentElement) {
      const color = getComputedStyle(parent).backgroundColor;
      if (color !== "rgba(0, 0, 0, 0)") {
        ctx.fillStyle = color;
        break;
      }
    }
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  }

  async function scanLiveSetup({ channel = "ADAS", maxVehicles = "all", mode = "live" }) {
    if (!isCautioLoggedIn()) {
      return { ok: false, error: "Cautio AI login required — log into ind-1.cautio.ai tab." };
    }
    restoreSnapshotLayout();
    await clearOpenVideosWait();

    let cleanMode = String(mode || "live").toLowerCase();
    let isOfflineMode = cleanMode === "offline" || cleanMode === "offline_list";
    let panelState = null;
    for (let i = 0; i < 32; i++) {
      const st = inspectVehiclePanelState(i);
      if (st.ready) {
        panelState = st;
        break;
      }
      await sleep(450);
    }
    if (!panelState || !panelState.ready) {
      return {
        ok: false,
        error: isOfflineMode
          ? "Cautio Vehicle Status panel did not finish loading."
          : "Cautio Live Tracking did not finish loading vehicles.",
      };
    }

    if (!isOfflineMode && !panelState.hasActive && ((panelState.counts?.running || 0) > 0 || (panelState.counts?.idle || 0) > 0)) {
      if (await ensureAllFilterPillSelected(panelState.sideEl)) {
        panelState = inspectVehiclePanelState(10);
      }
    }

    const pillCounts = panelState.counts || {};
    if ((pillCounts.all || 0) === 0) {
      return { ok: false, reason: "no_vehicles", counts: pillCounts, error: "No vehicles linked in Cautio for this organisation." };
    }

    if (!isOfflineMode && !panelState.hasActive) {
      if ((pillCounts.running || 0) === 0 && (pillCounts.idle || 0) === 0 && (pillCounts.stopped || 0) === 0) {
        isOfflineMode = true;
        cleanMode = "offline";
      } else {
        return { ok: false, counts: pillCounts, error: "Cautio Live Tracking has no active (In-trip/Idle) vehicles to stream." };
      }
    }

    const sideEl = findVehicleStatusPanel();
    const scrollEl = findVehicleScrollContainer(sideEl);
    if (scrollEl) scrollEl.scrollTop = 0;
    window.scrollTo(0, 0);

    if (isOfflineMode) {
      if (cleanMode === "offline_list" && sideEl) {
        const offPill = Array.from(sideEl.querySelectorAll("button, span, div"))
          .find((el) => el.children.length <= 2 && /^Offline\s*\d+$/i.test((el.innerText || "").replace(/\s+/g, " ").trim()));
        if (offPill) {
          offPill.click();
          window.__cautioSnapLeftOfflineTab = true;
          await sleep(450);
          for (let w = 0; w < 10; w++) {
            const sk = sideEl.querySelector('[class*="animate-pulse"], [class*="skeleton"], svg[class*="animate-spin"]');
            if (!sk || (sk.getBoundingClientRect().width < 36 && sk.getBoundingClientRect().height < 14)) break;
            await sleep(250);
          }
        }
      }
      if (scrollEl) scrollEl.scrollTop = 0;
      await sleep(160);
      try {
        const current = inspectVehiclePanelState(10);
        if (!current.ready) throw new Error("Cautio Vehicle Status is still loading. Retry capture.");
        const panelPng = await renderStatusPanel(current.sideEl);
        return { ok: true, mode: cleanMode, counts: current.counts, panelPng, targets: [] };
      } finally {
        restoreSnapshotLayout();
      }
    }

    const rawLimit = String(maxVehicles ?? "all").trim().toLowerCase();
    const limitNum = (rawLimit === "all" || rawLimit === "0" || rawLimit === "")
      ? 9999
      : Math.max(1, parseInt(rawLimit, 10) || 9999);
    const { targets, cards } = await buildLiveTargetsPlan(sideEl, scrollEl, channel, limitNum);
    if (!targets.length) {
      return { ok: false, counts: pillCounts, error: `No active Running/Idle vehicles have '${channel}' cameras available.` };
    }

    return {
      ok: true,
      mode: "live",
      counts: pillCounts,
      cards,
      sideCrop: getSidePanelCrop(sideEl),
      targets: targets.map((t) => ({ plate: t.plate, channel: t.channel, isRunning: !!t.isRunning })),
    };
  }

  async function openAndCaptureBatchCmd({ targets = [], waitMs = 8000, allowCrop = false, jobId, batchId }) {
    const knownPlates = new Map();
    for (const t of targets) {
      const np = normalizePlate(t.plate);
      if (np) knownPlates.set(np, t.plate);
    }
    const outMap = new Map();
    const ctrl = new AbortController();
    if (batchId) pendingBatches.set(batchId, ctrl);
    // Forward partial results so Stop & Use can finish even if another
    // camera in this same batch never connects. Keep unacknowledged frames.
    const sent = new Set();
    const report = frames => {
      if (!jobId || !batchId || !chrome.runtime.sendMessage) return;
      const opened = frames.map(({ plate, channel, playback, dataUrl }) => ({ plate, channel, playback, dataUrl }));
      chrome.runtime.sendMessage({ type: "CAUTIO_BATCH_FRAMES", jobId, batchId, opened })
        .then(reply => { if (reply?.ok) frames.forEach(frame => sent.add(frame)); })
        .catch(() => {});
    };
    let res;
    try {
      res = await runBatchOpenWaitCapture(targets, knownPlates, outMap, waitMs, true, allowCrop, ctrl.signal, report);
    } finally {
      if (batchId) pendingBatches.delete(batchId);
    }
    if (res.error) return { ok: false, error: res.error };
    const needsScreenshot = res.opened.some((o) => o.needsCrop);
    return {
      ok: true,
      needsScreenshot,
      diag: res.diag || null,
      opened: res.opened.filter(o => !sent.has(o)).map((o) => ({
        plate: o.plate,
        channel: o.channel,
        dataUrl: o.dataUrl || "",
        playback: o.playback,
        needsCrop: !!o.needsCrop,
        rect: o.rect || null,
      })),
      missing: res.missing,
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === "CAUTIO_CHECK_STATUS") {
      checkCautioAuthSession(!!msg.force)
        .then(sendResponse)
        .catch(() => {
          const ok = isCautioLoggedIn();
          sendResponse({ connected: ok, state: ok ? "connected" : "login_needed", url: window.location.href });
        });
      return true;
    }
    if (msg.type === "CAUTIO_API_BATCH") {
      execCautioBatch(msg.calls || [])
        .then((results) => sendResponse({ ok: true, results }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    if (msg.type === "CAUTIO_READ_COUNTS") {
      readLiveTrackingCounts()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    if (msg.type === "CAUTIO_SCAN_LIVE_SETUP") {
      scanLiveSetup(msg.payload || {})
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "CAUTIO_STOP_BATCH") {
      pendingBatches.get(msg.batchId)?.abort();
      sendResponse({ok: true});
      return false;
    }
    if (msg.type === "CAUTIO_OPEN_BATCH") {
      openAndCaptureBatchCmd(msg.payload || {})
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (msg.type === "CAUTIO_CLEAR_VIDEOS") {
      clearOpenVideosWait()
        .then(() => {
          restoreSnapshotLayout();
          sendResponse({ ok: true });
        })
        .catch(() => sendResponse({ ok: true }));
      return true;
    }
    if (msg.type === "CAUTIO_HIGHLIGHT_PILLS") {
      const sideEl = findVehicleStatusPanel();
      const scrollEl = findVehicleScrollContainer(sideEl);
      if (scrollEl) scrollEl.scrollTop = 0;
      renderStatusPanel(sideEl, msg.payload?.frames, msg.payload?.panelHeight, msg.payload?.panelWidth)
        .then(panelPng => sendResponse({ ok: true, panelPng }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (msg.type === "CAUTIO_SNAPSHOT_PREPARE") {
      prepareSnapshotView(msg.payload || {})
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    if (msg.type === "CAUTIO_SNAPSHOT_RESTORE") {
      restoreSnapshotLayout();
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
}
