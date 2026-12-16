// Cautio AI tab content script: executes DPoP-signed API calls & prepares Live Snapshot View

if (!window.__cautioContentInstalled) {
  window.__cautioContentInstalled = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
    for (let offset = 0; offset < prepared.length; offset += 40) {
      const chunk = prepared.slice(offset, offset + 40);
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

      const chunkRes = await Promise.all(
        chunk.map(async (item, idx) => {
          try {
            const headers = {
              Authorization: "DPoP " + accessToken,
              DPoP: proofs[idx],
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

  function findClearVideosButton() {
    return Array.from(document.querySelectorAll("button"))
      .find((b) => /Clear All Videos/i.test((b.textContent || "").trim())) || null;
  }

  function findVideoGridContainer() {
    const clearBtn = findClearVideosButton();
    if (!clearBtn) return { clearBtn: null, vidPane: null };
    let el = clearBtn.parentElement;
    for (let depth = 0; depth < 5 && el && el !== document.body; depth++) {
      const parent = el.parentElement;
      if (el.querySelector("video") || el.querySelector("[class*='grid']")) {
        return { clearBtn, vidPane: el };
      }
      if (!parent || parent === document.body) break;
      const pTxt = parent.innerText || "";
      if (/Vehicle Status/i.test(pTxt) || parent.querySelector(".gm-style, canvas[aria-label*='Map' i]")) {
        return { clearBtn, vidPane: el };
      }
      el = parent;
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

  function collectActiveCards(sideEl) {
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
      if (!isRunning && !isIdle) continue;
      if (/Offline since|Stopped since|Network Unavailable/i.test(t)) continue;

      const cardPills = Array.from(card.querySelectorAll("button, span")).filter((b) =>
        CAM_PILL_RE.test((b.textContent || "").trim())
      );
      if (!cardPills.length) continue;

      const plate = ((t || "").split("\n").find(Boolean) || "").trim().split(/\s+/)[0] || "Vehicle";
      cards.push({ card, plate, isRunning, pills: cardPills });
    }

    // Running (In-trip) vehicles always come before Idle vehicles
    cards.sort((a, b) => (a.isRunning === b.isRunning ? 0 : a.isRunning ? -1 : 1));
    return cards;
  }

  function getTileContainerAndElements(vidContainer) {
    if (!vidContainer) return { tiles: [], vids: [], connEls: [] };
    const vids = Array.from(vidContainer.querySelectorAll("video"));
    const connEls = Array.from(vidContainer.querySelectorAll("*")).filter(
      (el) => el.children.length === 0 && /Connecting/i.test(el.textContent || "")
    );

    // Group into individual video tile cards (each tile has 1 close 'X' button or 1 video/connecting overlay)
    const tileSet = new Set();
    const seeds = [...vids, ...connEls];
    for (const seed of seeds) {
      let cur = seed.parentElement;
      let chosen = null;
      while (cur && cur !== vidContainer && cur !== document.body) {
        const innerVids = cur.querySelectorAll("video").length;
        const innerBtns = Array.from(cur.querySelectorAll("button")).filter((b) => !/Clear All Videos/i.test(b.textContent || "")).length;
        if (innerVids <= 1 && innerBtns >= 1) {
          chosen = cur;
        } else if (innerVids > 1) {
          break;
        }
        cur = cur.parentElement;
      }
      if (chosen) tileSet.add(chosen);
    }
    return { tiles: Array.from(tileSet), vids, connEls };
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

  function captureLiveTilesIntoMap(vidContainer, capturedMap, fallbackTargets = [], knownPlates = null) {
    const scope = vidContainer || document.body;
    const { tiles, vids } = getTileContainerAndElements(scope);
    let activeNow = 0;

    for (let idx = 0; idx < vids.length; idx++) {
      const v = vids[idx];
      if (!v || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) continue;
      const tile = tiles.find((t) => t.contains(v)) || v.closest("div[class]")?.parentElement || v.parentElement;
      const tileTxt = tile ? (tile.innerText || "") : "";
      if (/Connecting|Loading|Failed|Unable to|Offline|Retry/i.test(tileTxt)) continue;

      const fallback = fallbackTargets[idx] || fallbackTargets[0] || { plate: `Vehicle ${idx + 1}`, channel: "CAM" };
      const info = readTileLabel(tile, fallback, knownPlates);
      const key = `${info.plate}__${info.channel}`;

      try {
        const c = document.createElement("canvas");
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        const dataUrl = c.toDataURL("image/jpeg", 0.92);
        if (dataUrl && dataUrl.length > 500) {
          activeNow++;
          const prev = capturedMap.get(key);
          capturedMap.set(key, {
            key,
            plate: info.plate,
            channel: info.channel,
            dataUrl,
            ticksLive: (prev?.ticksLive || 0) + 1,
          });
        }
      } catch {}
    }
    return activeNow;
  }

  async function clearOpenVideosWait() {
    const existingClear = findClearVideosButton();
    if (!existingClear) return;
    existingClear.click();
    for (let w = 0; w < 12; w++) {
      await sleep(220);
      if (!findClearVideosButton() && document.querySelectorAll("video").length === 0) break;
    }
    await sleep(220);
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

      await clearOpenVideosWait();

      const preferred = String(channel || "ADAS").trim().toUpperCase();
      const scanCardsList = async () => {
        const curSide = findVehicleStatusPanel() || sideEl;
        const curScroll = findVehicleScrollContainer(curSide) || scrollEl;
        const map = new Map();
        const grab = () => {
          for (const c of collectActiveCards(curSide)) {
            if (!map.has(c.plate)) map.set(c.plate, c);
          }
        };
        if (curScroll) curScroll.scrollTop = 0;
        await sleep(140);
        grab();
        if (curScroll && map.size < maxVehicles) {
          const maxScroll = Math.max(0, curScroll.scrollHeight - curScroll.clientHeight);
          const step = Math.max(180, Math.round(curScroll.clientHeight * 0.75));
          for (let pos = step; pos <= maxScroll + step && map.size < maxVehicles * 2; pos += step) {
            curScroll.scrollTop = Math.min(pos, maxScroll);
            await sleep(160);
            grab();
            if (pos >= maxScroll) break;
          }
        }
        return Array.from(map.values()).sort((a, b) => (a.isRunning === b.isRunning ? 0 : a.isRunning ? -1 : 1));
      };

      const candidates = await scanCardsList();

      const buildTargets = (allowFallbackCh, limitVehicles = maxVehicles, skipPlates = new Set()) => {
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
              list.push({ plate: item.plate, channel: chName, card: item.card, btn });
            }
          } else {
            let targetBtn = uniqueByCh.get(preferred) || (uniqueByCh.size === 1 ? Array.from(uniqueByCh.values())[0] : null);
            if (!targetBtn && allowFallbackCh) targetBtn = Array.from(uniqueByCh.values())[0];
            if (targetBtn) {
              vehCount++;
              list.push({ plate: item.plate, channel: (targetBtn.textContent || "").trim().toUpperCase(), card: item.card, btn: targetBtn });
            }
          }
        }
        return list;
      };

      let usedFallback = false;
      let targets = buildTargets(false, maxVehicles);
      if (!targets.length && candidates.length) {
        usedFallback = true;
        targets = buildTargets(true, maxVehicles);
      }

      if (!targets.length) {
        return { ok: false, error: `No active Running/Idle vehicles have '${channel}' cameras available.` };
      }

      const initialPlates = new Set(targets.map((t) => t.plate));
      const backupTargets = buildTargets(usedFallback, 4, initialPlates);
      const knownPlates = new Map();
      for (const t of [...targets, ...backupTargets]) {
        const np = normalizePlate(t.plate);
        if (np) knownPlates.set(np, t.plate);
      }

      const expandRealVidPane = () => {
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
      };

      const openAndCaptureBatch = async (batchList, maxTicks, stopWhenTotalTargetReached = false) => {
        const freshCandidates = await scanCardsList();
        const activeTargets = [];
        for (const item of batchList) {
          let btn = item.btn && item.btn.isConnected ? item.btn : null;
          let card = item.card && item.card.isConnected ? item.card : null;
          if (!btn || !card) {
            const cardObj = freshCandidates.find((c) => c.plate === item.plate);
            if (cardObj) {
              card = cardObj.card;
              btn = cardObj.pills.find((p) => (p.textContent || "").trim().toUpperCase() === item.channel) || null;
            }
          }
          if (btn && card) {
            try {
              card.scrollIntoView({ block: "nearest" });
              btn.click();
              activeTargets.push(item);
            } catch {}
            await sleep(75);
          }
        }
        if (!activeTargets.length) return;

        if (scrollEl) scrollEl.scrollTop = 0;
        await sleep(400);
        expandRealVidPane();

        for (let tick = 0; tick < maxTicks; tick++) {
          if (Date.now() > deadlineMs && capturedMap.size > 0) break;
          await sleep(450);
          const { vidPane } = findVideoGridContainer();
          captureLiveTilesIntoMap(vidPane || document.body, capturedMap, activeTargets, knownPlates);
          const batchDone = activeTargets.every((bt) => {
            const entry = capturedMap.get(`${bt.plate}__${bt.channel}`);
            return entry && entry.ticksLive >= 2;
          });
          if (batchDone || (stopWhenTotalTargetReached && capturedMap.size >= targets.length)) break;
        }
        await clearOpenVideosWait();
        restoreSnapshotLayout();
      };

      // Progressive Capture Map: captures each camera the moment it produces live frames
      const capturedMap = new Map();

      // Pass 1: Open targets together (or in batches of 6 when All Cameras + high vehicle count > 8)
      const chunkSize = targets.length > 8 ? 6 : targets.length;
      const pass1Ticks = targets.length > 8 ? 26 : 32;
      for (let off = 0; off < targets.length; off += chunkSize) {
        if (Date.now() > deadlineMs && capturedMap.size > 0) break;
        const batch = targets.slice(off, off + chunkSize);
        await openAndCaptureBatch(batch, pass1Ticks, false);
        if (off + chunkSize < targets.length) await sleep(200);
      }

      // Pass 2: Retry missing cameras in pairs of 2 while budget remains
      const missing = targets.filter((t) => !capturedMap.has(`${t.plate}__${t.channel}`));
      if (missing.length > 0 && Date.now() < deadlineMs) {
        await sleep(200);
        for (let off = 0; off < missing.length; off += 2) {
          if (Date.now() > deadlineMs && capturedMap.size > 0) break;
          await openAndCaptureBatch(missing.slice(off, off + 2), 18, false);
        }

        // Pass 2b: Pull backup active vehicles if any target cameras stayed dead
        if (capturedMap.size < targets.length && backupTargets.length > 0 && Date.now() < deadlineMs) {
          for (let off = 0; off < backupTargets.length && capturedMap.size < targets.length; off += 2) {
            if (Date.now() > deadlineMs && capturedMap.size > 0) break;
            await openAndCaptureBatch(backupTargets.slice(off, off + 2), 18, true);
          }
        }
      }

      // Order captured frames cleanly matching original target order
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
          reason: "cameras_still_connecting",
          error: `Blocked: 0/${targets.length} camera(s) came online — streams stayed Connecting. Retry or lower Vehicle count.`,
        };
      }

      // Highlight captured vehicle camera pills in Vehicle Status cleanly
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

      if (scrollEl) scrollEl.scrollTop = 0;
      window.scrollTo(0, 0);
      await sleep(150);

      // Stitch all captured camera frames into one identical Cautio grid beside Vehicle Status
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

      const frames = capturedList.map((item) => ({
        plate: item.plate,
        channel: item.channel,
        dataUrl: item.dataUrl,
      }));

      return {
        ok: true,
        mode: "live",
        counts: pillCounts,
        loaded_count: capturedList.length,
        total_opened: capturedList.length,
        attempted_count: targets.length,
        channel: preferred,
        crop,
        frames,
      };
    } catch (err) {
      restoreSnapshotLayout();
      return { ok: false, error: err?.message || String(err) };
    }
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
