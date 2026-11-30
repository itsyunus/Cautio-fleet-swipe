// Cautio AI tab content script: executes DPoP-signed API calls & prepares Live Snapshot View

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAUTIO_API_BASE = "https://ind-1.api.cautio.ai";

function isCautioLoggedIn() {
  const host = window.location.hostname || "";
  const path = window.location.pathname || "";
  if (!host.includes("ind-1.cautio.ai")) return false;
  if (path.includes("/login") || path.includes("/auth")) return false;
  return true;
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
    const pr = await fetch("/api/auth/dpop-proof", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests: chunk.map((x) => ({ method: x.method, url: x.htuUrl })) }),
    });
    if (!pr.ok) {
      chunk.forEach(() => results.push({ ok: false, status: pr.status, error: `DPoP proof failed: HTTP ${pr.status}` }));
      continue;
    }
    const pj = await pr.json();
    const accessToken = pj.accessToken;
    const proofs = pj.proofs || [];

    const chunkRes = await Promise.all(
      chunk.map(async (item, idx) => {
        const headers = {
          Authorization: "DPoP " + accessToken,
          DPoP: proofs[idx],
        };
        if (item.body !== null && item.body !== undefined) {
          headers["Content-Type"] = "application/json";
        }
        let resp = await fetch(item.fullUrl, {
          method: item.method,
          headers,
          body: item.body !== undefined && item.body !== null ? JSON.stringify(item.body) : undefined,
        });
        if (resp.status === 401) {
          const dpopNonce = resp.headers.get("dpop-nonce");
          if (dpopNonce) {
            const r2 = await fetch("/api/auth/dpop-proof", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ requests: [{ method: item.method, url: item.htuUrl, nonce: dpopNonce }] }),
            });
            if (r2.ok) {
              const j2 = await r2.json();
              headers.Authorization = "DPoP " + j2.accessToken;
              headers.DPoP = j2.proofs[0];
              resp = await fetch(item.fullUrl, {
                method: item.method,
                headers,
                body: item.body !== undefined && item.body !== null ? JSON.stringify(item.body) : undefined,
              });
            }
          }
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
      }),
    );
    results.push(...chunkRes);
  }
  return results;
}

async function prepareSnapshotView({ channel = "ADAS", maxVehicles = 6 }) {
  if (!isCautioLoggedIn()) {
    return { ok: false, error: "Cautio AI login required — log into ind-1.cautio.ai tab." };
  }

  // Wait for Vehicle Status panel and active vehicles to hydrate
  let ready = false;
  for (let i = 0; i < 30; i++) {
    const txt = document.body.innerText || "";
    const hasHeader = /Vehicle Status/i.test(txt);
    const hasActive = /In-trip|Idle since|Idling/i.test(txt);
    const m = txt.match(/All\s+(\d+)/i);
    if (hasHeader && hasActive && m && parseInt(m[1], 10) > 0) {
      ready = true;
      break;
    }
    await sleep(450);
  }
  if (!ready) {
    return { ok: false, error: "Cautio Live Tracking did not load active vehicles." };
  }
  await sleep(700);

  // Clear any existing videos first
  const existingClear = Array.from(document.querySelectorAll("button")).find((b) => /Clear All Videos/i.test(b.textContent || ""));
  if (existingClear) {
    existingClear.click();
    await sleep(400);
  }

  const preferred = String(channel || "ADAS").trim().toUpperCase();
  const nodes = Array.from(document.querySelectorAll("div")).filter((d) => {
    const r = d.getBoundingClientRect();
    if (r.left > 380 || r.width < 180 || r.width > 380 || r.height < 60 || r.height > 190) return false;
    const t = d.innerText || "";
    if (!/In-trip|Idle since|Idling/i.test(t)) return false;
    if (/Offline|Stopped|Network Unavailable/i.test(t)) return false;
    const btns = Array.from(d.querySelectorAll("button, span")).filter((b) => /^(ADAS|DMS|Passenger)$/i.test((b.textContent || "").trim()));
    return btns.length > 0;
  });

  const picked = [];
  const seenCard = new Set();
  let vehCount = 0;
  for (const card of nodes) {
    if (vehCount >= maxVehicles) break;
    let isChild = false;
    for (const prev of seenCard) {
      if (prev.contains(card) || card.contains(prev)) { isChild = true; break; }
    }
    if (isChild) continue;
    seenCard.add(card);

    const pills = Array.from(card.querySelectorAll("button, span")).filter((b) => /^(ADAS|DMS|Passenger)$/i.test((b.textContent || "").trim()));
    const uniqueByCh = new Map();
    for (const p of pills) {
      const ch = (p.textContent || "").trim().toUpperCase();
      if (!uniqueByCh.has(ch)) uniqueByCh.set(ch, p);
    }
    const plate = ((card.innerText || "").split("\n").find(Boolean) || "").trim().split(/\s+/)[0] || "Vehicle";

    if (preferred === "ALL") {
      if (uniqueByCh.size === 0) continue;
      card.scrollIntoView({ block: "nearest" });
      vehCount++;
      for (const [chName, btn] of uniqueByCh.entries()) {
        btn.click();
        picked.push({ plate, channel: chName });
      }
    } else {
      const targetBtn = uniqueByCh.get(preferred) || (uniqueByCh.size === 1 ? Array.from(uniqueByCh.values())[0] : null);
      if (targetBtn) {
        card.scrollIntoView({ block: "nearest" });
        vehCount++;
        targetBtn.click();
        picked.push({ plate, channel: (targetBtn.textContent || "").trim().toUpperCase() });
      }
    }
  }

  if (!picked.length) {
    return { ok: false, error: `No active Running/Idle vehicles have '${channel}' cameras available.` };
  }
  await sleep(700);

  // Expand right video grid panel across the map
  const clearBtn = Array.from(document.querySelectorAll("button")).find((b) => /Clear All Videos/i.test(b.textContent || ""));
  if (clearBtn) {
    const vidPane = clearBtn.parentElement;
    const panelWrapper = vidPane.closest("[data-panel]") || vidPane.parentElement;
    if (panelWrapper && panelWrapper.parentElement) {
      for (const sib of Array.from(panelWrapper.parentElement.children)) {
        if (
          sib !== panelWrapper &&
          (sib.querySelector('.gm-style, canvas[aria-label*="Map" i]') ||
            sib.getAttribute("role") === "separator" ||
            sib.hasAttribute("data-panel-resize-handle-id"))
        ) {
          sib.style.display = "none";
        }
      }
      panelWrapper.style.flex = "1 1 0%";
      panelWrapper.style.maxWidth = "none";
      panelWrapper.style.width = "100%";
      vidPane.style.width = "100%";
      vidPane.style.maxHeight = "none";
      vidPane.style.overflow = "visible";
      window.dispatchEvent(new Event("resize"));
    }
  }
  await sleep(400);

  // Strictly wait up to 32s until 0 'Connecting...' remain and all videos have frames
  const expected = picked.length;
  let lastSt = { vidsCount: 0, readyVids: 0, connecting: expected, stuckLabels: [] };
  for (let i = 0; i < 64; i++) {
    await sleep(500);
    const cb = Array.from(document.querySelectorAll("button")).find((b) => /Clear All Videos/i.test(b.textContent || ""));
    const container = cb ? cb.parentElement : null;
    const vids = Array.from(container ? container.querySelectorAll("video") : document.querySelectorAll("video"));
    const readyVids = vids.filter((v) => v.readyState >= 2 && v.videoWidth > 0).length;
    const connEls = container
      ? Array.from(container.querySelectorAll("*")).filter((el) => el.children.length === 0 && /Connecting/i.test(el.textContent || ""))
      : [];
    const stuckLabels = connEls
      .map((el) => {
        const c = el.closest("div[class]")?.parentElement;
        return (c?.innerText || "").replace(/Connecting\.\.\./gi, "").replace(/\s+/g, " ").trim();
      })
      .filter(Boolean)
      .slice(0, 6);

    lastSt = { vidsCount: vids.length, readyVids, connecting: connEls.length, stuckLabels };
    if (lastSt.connecting === 0 && lastSt.readyVids >= expected && expected > 0) {
      await sleep(700);
      return {
        ok: true,
        loaded_count: lastSt.readyVids,
        total_opened: expected,
        channel: preferred,
      };
    }
  }

  return {
    ok: false,
    reason: "cameras_still_connecting",
    error: `Blocked: ${lastSt.connecting || (expected - lastSt.readyVids)} camera(s) still Connecting (${lastSt.readyVids}/${expected} live). Stuck: ${(lastSt.stuckLabels || []).join(", ") || "waiting for stream"}.`,
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === "CAUTIO_CHECK_STATUS") {
    const ok = isCautioLoggedIn();
    sendResponse({
      connected: ok,
      state: ok ? "connected" : "login_needed",
      url: window.location.href,
    });
    return true;
  }
  if (msg.type === "CAUTIO_API_BATCH") {
    execCautioBatch(msg.calls || [])
      .then((results) => sendResponse({ ok: true, results }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (msg.type === "CAUTIO_SNAPSHOT_PREPARE") {
    prepareSnapshotView(msg.payload || {})
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  return false;
});
