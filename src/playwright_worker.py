"""
Cautio Fleet Command — Single-Thread Playwright Worker
Runs Chromium on one dedicated thread with a persistent profile so:
  1. Cautio AI tab maintains Keycloak OIDC session & signs DPoP API calls via /api/auth/dpop-proof.
  2. WhatsApp Web tab maintains QR login & sends messages/images when dry_run=False.
"""

import concurrent.futures
import os
import queue
import threading
import time
from playwright.sync_api import sync_playwright, BrowserContext, Page
from src.config import ConfigStore, USER_DATA_DIR, CACHE_DIR
from src.logger import log


class PlaywrightWorker:
    """Thread-safe dispatcher owning a single persistent Chromium context."""

    def __init__(self):
        self._tasks: queue.Queue = queue.Queue()
        self._thread: threading.Thread | None = None
        self._started = threading.Event()
        self._stop_flag = False
        self._pw = None
        self._context: BrowserContext | None = None
        self._current_headless: bool = ConfigStore.HEADLESS
        self._cautio_page: Page | None = None
        self._wa_page: Page | None = None

    def ensure_started(self):
        if self._thread and self._thread.is_alive():
            return
        self._stop_flag = False
        self._started.clear()
        self._thread = threading.Thread(target=self._run_loop, name="PlaywrightWorker", daemon=True)
        self._thread.start()
        self._started.wait(timeout=30)

    def submit(self, fn, *args, timeout: float = 45.0, **kwargs):
        self.ensure_started()
        fut: concurrent.futures.Future = concurrent.futures.Future()
        self._tasks.put((fn, args, kwargs, fut))
        return fut.result(timeout=timeout)

    def _launch_context(self, headless: bool | None = None):
        os.makedirs(USER_DATA_DIR, exist_ok=True)
        if self._pw is None:
            self._pw = sync_playwright().start()
        if headless is not None:
            self._current_headless = headless
        self._context = self._pw.chromium.launch_persistent_context(
            user_data_dir=USER_DATA_DIR,
            headless=self._current_headless,
            viewport={"width": 1440, "height": 900},
            args=[
                "--disable-blink-features=AutomationControlled",
                "--no-sandbox",
                "--disable-dev-shm-usage",
            ],
            ignore_default_args=["--enable-automation"],
        )
        self._context.set_default_timeout(15000)
        self._cautio_page = None
        self._wa_page = None
        log.info(f"Playwright persistent browser context launched (headless={self._current_headless})")

    def _relaunch(self, headless: bool):
        if self._context is not None and self._current_headless == headless:
            try:
                _ = self._context.pages
                return
            except Exception:
                pass
        if self._context is not None:
            try:
                self._context.close()
            except Exception:
                pass
            self._context = None
        self._launch_context(headless=headless)

    def _ensure_context(self):
        if self._context is not None:
            try:
                _ = self._context.pages
                return
            except Exception:
                log.warning("Browser context was closed — relaunching silently in background")
                try:
                    self._context.close()
                except Exception:
                    pass
                self._context = None
        self._launch_context(headless=ConfigStore.HEADLESS)

    def _run_loop(self):
        try:
            self._launch_context()
        except Exception as exc:
            log.error(f"Playwright launch failed: {exc}")
        finally:
            self._started.set()

        while not self._stop_flag:
            try:
                fn, args, kwargs, fut = self._tasks.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                self._ensure_context()
                res = fn(self, *args, **kwargs)
                fut.set_result(res)
            except Exception as exc:
                if "Target page, context or browser has been closed" in str(exc):
                    log.warning("Recovered from closed browser context — retrying once")
                    try:
                        self._context = None
                        self._ensure_context()
                        res = fn(self, *args, **kwargs)
                        fut.set_result(res)
                        continue
                    except Exception as retry_exc:
                        fut.set_exception(retry_exc)
                        continue
                fut.set_exception(exc)

        try:
            if self._context:
                self._context.close()
            if self._pw:
                self._pw.stop()
        except Exception:
            pass

    def get_cautio_page(self) -> Page:
        self._ensure_context()
        if self._cautio_page is None or self._cautio_page.is_closed():
            self._cautio_page = self._context.new_page()
            self._cautio_page.goto(f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking", wait_until="domcontentloaded")
        return self._cautio_page

    def get_wa_page(self) -> Page:
        self._ensure_context()
        if self._wa_page is None or self._wa_page.is_closed():
            self._wa_page = self._context.new_page()
            self._wa_page.goto(ConfigStore.WHATSAPP_URL, wait_until="domcontentloaded")
        return self._wa_page

    def shutdown(self):
        self._stop_flag = True

    # ---- Cautio AI Auth & DPoP API Bridge ----

    def cautio_status(self) -> dict:
        if not self._context:
            return {"connected": False, "state": "browser_not_started"}
        try:
            page = self.get_cautio_page()
            url = page.url
            if "/login" in url or "auth.cautio.ai" in url:
                return {"connected": False, "state": "login_required", "url": url}
            res = page.evaluate("""async () => {
                try {
                    const r = await fetch('/api/auth/session');
                    const data = await r.json();
                    return { ok: r.ok && !!(data && data.user), user: data?.user || null };
                } catch (e) {
                    return { ok: false, error: String(e) };
                }
            }""")
            if res.get("ok"):
                return {"connected": True, "state": "authenticated", "user": res.get("user"), "url": url}
            return {"connected": False, "state": "session_missing", "url": url}
        except Exception as exc:
            return {"connected": False, "state": "error", "error": str(exc)}

    def cautio_open_login(self, username: str = "", password: str = "") -> dict:
        if not (username and password):
            st = self.cautio_status()
            if st.get("connected"):
                return st
        self._relaunch(headless=False)
        page = self.get_cautio_page()
        page.bring_to_front()
        page.goto(f"{ConfigStore.MONITORING_URL}/login", wait_until="domcontentloaded")
        time.sleep(1.0)
        if "ind-1.cautio.ai/login" in page.url:
            btn = page.locator("button:has-text('Sign in'), button:has-text('Login'), button[type='submit']").first
            if btn.count() > 0:
                btn.click()
                page.wait_for_load_state("domcontentloaded")
                time.sleep(1.2)

        if "auth.cautio.ai" in page.url and username and password:
            user_input = page.locator("#username, input[name='username'], input[type='email']").first
            pass_input = page.locator("#password, input[name='password'], input[type='password']").first
            if user_input.count() > 0 and pass_input.count() > 0:
                user_input.fill(username)
                pass_input.fill(password)
                submit = page.locator("#kc-login, button[type='submit'], input[type='submit']").first
                if submit.count() > 0:
                    submit.click()
                    try:
                        page.wait_for_url("**/fleet-live-monitoring/**", timeout=15000)
                    except Exception:
                        pass

        status = self.cautio_status()
        if status.get("connected") and ConfigStore.HEADLESS:
            self._relaunch(headless=True)
        return status

    def cautio_api(self, method: str, path: str, params: dict | None = None, body: dict | None = None) -> dict:
        """Calls https://ind-1.api.cautio.ai via the page's /api/auth/dpop-proof signer."""
        return self.cautio_api_batch([{"method": method, "path": path, "params": params or {}, "body": body}])[0]

    def cautio_api_batch(self, calls: list[dict]) -> list[dict]:
        """Executes a batch of Cautio API calls in parallel using batched DPoP proof signing."""
        if not calls:
            return []
        page = self.get_cautio_page()
        if "ind-1.cautio.ai" not in page.url or "/login" in page.url:
            page.goto(f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking", wait_until="domcontentloaded")
            time.sleep(1.0)
            if "/login" in page.url or "auth.cautio.ai" in page.url:
                return [{"ok": False, "status": 401, "error": "Cautio AI login required — click Connect Cautio AI first."} for _ in calls]

        return page.evaluate("""async ({ apiBase, calls }) => {
            const prepared = calls.map((c) => {
                const urlObj = new URL(apiBase + c.path);
                if (c.params) {
                    for (const [k, v] of Object.entries(c.params)) {
                        if (v === undefined || v === null || v === '') continue;
                        if (Array.isArray(v)) {
                            v.forEach(item => urlObj.searchParams.append(k, String(item)));
                        } else {
                            urlObj.searchParams.set(k, String(v));
                        }
                    }
                }
                return {
                    method: (c.method || 'GET').toUpperCase(),
                    fullUrl: urlObj.toString(),
                    htuUrl: urlObj.origin + urlObj.pathname,
                    body: c.body,
                };
            });

            const results = [];
            for (let offset = 0; offset < prepared.length; offset += 40) {
                const chunk = prepared.slice(offset, offset + 40);
                const pr = await fetch('/api/auth/dpop-proof', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ requests: chunk.map(x => ({ method: x.method, url: x.htuUrl })) })
                });
                if (!pr.ok) {
                    chunk.forEach(() => results.push({ ok: false, status: pr.status, error: 'DPoP proof failed: HTTP ' + pr.status }));
                    continue;
                }
                const pj = await pr.json();
                const accessToken = pj.accessToken;
                const proofs = pj.proofs || [];

                const chunkRes = await Promise.all(chunk.map(async (item, idx) => {
                    const headers = {
                        'Authorization': 'DPoP ' + accessToken,
                        'DPoP': proofs[idx],
                    };
                    if (item.body !== null && item.body !== undefined) {
                        headers['Content-Type'] = 'application/json';
                    }
                    let resp = await fetch(item.fullUrl, {
                        method: item.method,
                        headers,
                        body: item.body ? JSON.stringify(item.body) : undefined,
                    });
                    if (resp.status === 401) {
                        const dpopNonce = resp.headers.get('dpop-nonce');
                        if (dpopNonce) {
                            const r2 = await fetch('/api/auth/dpop-proof', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ requests: [{ method: item.method, url: item.htuUrl, nonce: dpopNonce }] })
                            });
                            if (r2.ok) {
                                const j2 = await r2.json();
                                headers['Authorization'] = 'DPoP ' + j2.accessToken;
                                headers['DPoP'] = j2.proofs[0];
                                resp = await fetch(item.fullUrl, {
                                    method: item.method,
                                    headers,
                                    body: item.body ? JSON.stringify(item.body) : undefined,
                                });
                            }
                        }
                    }
                    const text = await resp.text();
                    let parsed = null;
                    try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
                    return {
                        ok: resp.ok,
                        status: resp.status,
                        data: parsed,
                        error: resp.ok ? null : (parsed?.message || parsed?.error || `HTTP ${resp.status}`),
                    };
                }));
                results.push(...chunkRes);
            }
            return results;
        }""", {
            "apiBase": ConfigStore.API_URL,
            "calls": calls,
        })

    def cautio_read_live_tracking_counts(self, org_id: str) -> dict:
        """Reads exact Running/Idle/Stopped/Offline/Low network pill counts from Live Tracking UI."""
        page = self.get_cautio_page()
        clean_id = org_id.split(":")[0]
        target = f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking?orgs={clean_id}:0"
        page.goto(target, wait_until="domcontentloaded")
        for _ in range(25):
            time.sleep(0.4)
            counts = page.evaluate("""() => {
                const text = document.body.innerText || '';
                const grab = (label) => {
                    const re = new RegExp(label + '\\\\s+(\\\\d+)', 'i');
                    const m = text.match(re);
                    return m ? parseInt(m[1], 10) : null;
                };
                return {
                    all: grab('All'),
                    running: grab('Running'),
                    idle: grab('Idle'),
                    stopped: grab('Stopped'),
                    offline: grab('Offline'),
                    low_network: grab('Low network'),
                };
            }""")
            if counts and (counts.get("all") or 0) > 0:
                return counts
        return counts

    def cautio_snapshot_view_capture(self, org_id: str, channel: str = "ADAS", max_vehicles: int = 6) -> dict:
        """Opens Cautio Live Tracking for the org, opens active vehicle camera feeds (single channel or ALL), strictly waits until 0 Connecting... remain, and captures one full composite screenshot."""
        page = self.get_cautio_page()
        clean_id = org_id.split(":")[0]
        target = f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking?orgs={clean_id}:0"
        snap_dir = os.path.join(CACHE_DIR, "snapshots", clean_id)
        os.makedirs(snap_dir, exist_ok=True)
        ts = int(time.time())
        preferred = (channel or "ADAS").strip().upper()
        if preferred in ("ALL", "ALL_CAMERAS", "ALL CAMERAS"):
            preferred = "ALL"

        try:
            page.set_viewport_size({"width": 1680, "height": 1400})
            page.goto(target, wait_until="domcontentloaded")
            try:
                page.wait_for_selector("text=Vehicle Status", timeout=20000)
            except Exception:
                return {"ok": False, "error": "Cautio Live Tracking did not load Vehicle Status panel."}

            # Wait for active cards & org counts to hydrate cleanly
            for _ in range(25):
                time.sleep(0.4)
                ready_st = page.evaluate("""() => {
                    const txt = document.body.innerText || '';
                    const m = txt.match(/All\\s+(\\d+)/i);
                    const hasActive = /In-trip|Idle since|Idling/i.test(txt);
                    return { allNum: m ? parseInt(m[1], 10) : 0, hasActive };
                }""")
                if ready_st.get("allNum", 0) > 0 and ready_st.get("hasActive"):
                    break

            time.sleep(0.8)

            # Click active vehicle camera chips (either specific channel or ALL available cameras per active vehicle)
            opened_feeds = page.evaluate("""({ preferred, maxVehicles }) => {
                const nodes = Array.from(document.querySelectorAll('div')).filter((d) => {
                    const r = d.getBoundingClientRect();
                    if (r.left > 350 || r.width < 180 || r.width > 360 || r.height < 60 || r.height > 180) return false;
                    const t = d.innerText || '';
                    if (!/In-trip|Idle since|Idling/i.test(t)) return false;
                    if (/Offline|Stopped|Network Unavailable/i.test(t)) return false;
                    const btns = Array.from(d.querySelectorAll('button, span')).filter(b => /^(ADAS|DMS|Passenger)$/i.test((b.textContent || '').trim()));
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

                    const pills = Array.from(card.querySelectorAll('button, span')).filter(b => /^(ADAS|DMS|Passenger)$/i.test((b.textContent || '').trim()));
                    const uniqueByCh = new Map();
                    for (const p of pills) {
                        const ch = (p.textContent || '').trim().toUpperCase();
                        if (!uniqueByCh.has(ch)) uniqueByCh.set(ch, p);
                    }
                    const plate = ((card.innerText || '').split('\\n').find(Boolean) || '').trim().split(/\\s+/)[0] || 'Vehicle';

                    if (preferred === 'ALL') {
                        if (uniqueByCh.size === 0) continue;
                        card.scrollIntoView({ block: 'nearest' });
                        vehCount++;
                        for (const [chName, btn] of uniqueByCh.entries()) {
                            btn.click();
                            picked.push({ plate, channel: chName });
                        }
                    } else {
                        const targetBtn =
                            uniqueByCh.get(preferred) ||
                            (uniqueByCh.size === 1 ? Array.from(uniqueByCh.values())[0] : null);
                        if (targetBtn) {
                            card.scrollIntoView({ block: 'nearest' });
                            vehCount++;
                            targetBtn.click();
                            picked.push({ plate, channel: (targetBtn.textContent || '').trim().toUpperCase() });
                        }
                    }
                }
                return picked;
            }""", {"preferred": preferred, "maxVehicles": max_vehicles})

            if not opened_feeds:
                return {"ok": False, "error": f"No active Running/Idle vehicles have '{channel}' cameras available."}

            time.sleep(0.8)

            # Expand right video grid panel across the map to render a clean multi-column grid (zero scrolling/clipping)
            page.evaluate("""() => {
                const clearBtn = Array.from(document.querySelectorAll('button')).find(b => /Clear All Videos/i.test(b.textContent || ''));
                if (!clearBtn) return;
                const vidPane = clearBtn.parentElement;
                let panelWrapper = vidPane.closest('[data-panel]') || vidPane.parentElement;
                if (panelWrapper && panelWrapper.parentElement) {
                    for (const sib of Array.from(panelWrapper.parentElement.children)) {
                        if (sib !== panelWrapper && (sib.querySelector('.gm-style, canvas[aria-label*="Map" i]') || sib.getAttribute('role') === 'separator' || sib.hasAttribute('data-panel-resize-handle-id'))) {
                            sib.style.display = 'none';
                        }
                    }
                    panelWrapper.style.flex = '1 1 0%';
                    panelWrapper.style.maxWidth = 'none';
                    panelWrapper.style.width = '100%';
                    vidPane.style.width = '100%';
                    vidPane.style.maxHeight = 'none';
                    vidPane.style.overflow = 'visible';
                    window.dispatchEvent(new Event('resize'));
                }
            }""")
            time.sleep(0.4)

            # Strictly wait up to 32s until ALL opened streams load live frames AND 0 'Connecting...' badges exist
            expected = len(opened_feeds)
            last_st = {"vidsCount": 0, "readyVids": 0, "connecting": expected, "stuckLabels": []}
            for _ in range(64):
                time.sleep(0.5)
                st = page.evaluate("""() => {
                    const clearBtn = Array.from(document.querySelectorAll('button')).find(b => /Clear All Videos/i.test(b.textContent || ''));
                    const container = clearBtn ? clearBtn.parentElement : null;
                    const vids = Array.from(container ? container.querySelectorAll('video') : document.querySelectorAll('video')).map(v => ({
                        ready: v.readyState, w: v.videoWidth, h: v.videoHeight
                    }));
                    const connEls = container
                        ? Array.from(container.querySelectorAll('*')).filter(el => el.children.length === 0 && /Connecting/i.test(el.textContent || ''))
                        : [];
                    const stuckLabels = connEls.map(el => {
                        const card = el.closest('div[class]')?.parentElement;
                        return (card?.innerText || '').replace(/Connecting\\.\\.\\./ig, '').replace(/\\s+/g, ' ').trim();
                    }).filter(Boolean).slice(0, 6);
                    return {
                        vidsCount: vids.length,
                        readyVids: vids.filter(v => v.ready >= 2 && v.w > 0).length,
                        connecting: connEls.length,
                        stuckLabels,
                        scrollBottom: container ? Math.round(container.getBoundingClientRect().top + container.scrollHeight) : 0
                    };
                }""")
                last_st = st
                if st["vidsCount"] >= expected and st["readyVids"] >= expected and st["connecting"] == 0:
                    time.sleep(0.8)
                    # Double-check after settle delay that no stream dropped back to Connecting...
                    recheck = page.evaluate("""() => {
                        const clearBtn = Array.from(document.querySelectorAll('button')).find(b => /Clear All Videos/i.test(b.textContent || ''));
                        const container = clearBtn ? clearBtn.parentElement : null;
                        const vids = Array.from(container ? container.querySelectorAll('video') : []).map(v => ({ ready: v.readyState, w: v.videoWidth }));
                        const conn = container ? Array.from(container.querySelectorAll('*')).filter(el => el.children.length === 0 && /Connecting/i.test(el.textContent || '')).length : 99;
                        return { readyVids: vids.filter(v => v.ready >= 2 && v.w > 0).length, vidsCount: vids.length, connecting: conn };
                    }""")
                    if recheck["connecting"] == 0 and recheck["readyVids"] >= expected:
                        last_st["readyVids"] = recheck["readyVids"]
                        last_st["connecting"] = 0
                        break

            if last_st.get("connecting", 1) > 0 or last_st.get("readyVids", 0) < expected:
                stuck_txt = ", ".join(last_st.get("stuckLabels") or []) or f"{expected - last_st.get('readyVids', 0)} feed(s)"
                return {
                    "ok": False,
                    "reason": "cameras_still_connecting",
                    "error": f"Blocked: cameras still Connecting... ({last_st.get('readyVids', 0)}/{expected} ready; pending: {stuck_txt}). Click Capture to retry or lower Vehicle count.",
                }

            # Ensure viewport tall enough to show every grid row unclipped
            needed_h = max(1080, min(2600, (last_st.get("scrollBottom") or 900) + 40))
            if needed_h > 1400:
                page.set_viewport_size({"width": 1680, "height": needed_h})
                time.sleep(0.4)

            # Extract individual frame JPEGs from loaded videos + calculate tight clean crop
            meta = page.evaluate("""({ maxH }) => {
                const hdr = Array.from(document.querySelectorAll('*')).find(el => el.children.length === 0 && /^Vehicle Status$/i.test((el.textContent || '').trim()));
                const sideEl = hdr ? hdr.closest('div[class]')?.parentElement : null;
                const sideBox = sideEl ? sideEl.getBoundingClientRect() : null;
                const clearBtn = Array.from(document.querySelectorAll('button')).find(b => /Clear All Videos/i.test(b.textContent || ''));
                const vidContainer = clearBtn ? clearBtn.parentElement : null;
                const vidBox = vidContainer ? vidContainer.getBoundingClientRect() : null;

                const frames = [];
                if (vidContainer) {
                    const cards = Array.from(vidContainer.querySelectorAll('video')).map((v, idx) => {
                        let dataUrl = '';
                        try {
                            if (v.readyState >= 2 && v.videoWidth > 0) {
                                const c = document.createElement('canvas');
                                c.width = v.videoWidth;
                                c.height = v.videoHeight;
                                c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
                                dataUrl = c.toDataURL('image/jpeg', 0.9);
                            }
                        } catch {}
                        return { idx, dataUrl };
                    });
                    frames.push(...cards);
                }

                let crop = null;
                if (vidBox) {
                    const x = Math.max(0, Math.round((sideBox ? sideBox.left : 50) - 6));
                    const y = Math.max(0, Math.round(Math.min(sideBox ? sideBox.top : vidBox.top, vidBox.top) - 6));
                    const right = Math.min(1676, Math.round(vidBox.right - 2));
                    const bottom = Math.min(maxH - 4, Math.round(Math.max(vidBox.bottom + 8, Math.min(sideBox ? sideBox.bottom : vidBox.bottom, vidBox.bottom + 90))));
                    if (right - x > 300 && bottom - y > 200) {
                        crop = { x, y, width: right - x, height: bottom - y };
                    }
                }
                return { crop, frames };
            }""", {"maxH": needed_h})

            full_file = f"snapshot_view_{ts}.png"
            full_path = os.path.join(snap_dir, full_file)
            crop = meta.get("crop")
            if crop:
                page.screenshot(path=full_path, clip=crop)
            else:
                page.screenshot(path=full_path, full_page=False)

            import base64
            items = []
            for idx, fr in enumerate(meta.get("frames") or []):
                info = opened_feeds[idx] if idx < len(opened_feeds) else {"plate": f"Vehicle {idx+1}", "channel": preferred}
                durl = fr.get("dataUrl") or ""
                if durl and "," in durl:
                    fname = f"{info['plate']}_{info['channel']}_{ts}.jpg"
                    fpath = os.path.join(snap_dir, fname)
                    with open(fpath, "wb") as f:
                        f.write(base64.b64decode(durl.split(",", 1)[1]))
                    items.append({
                        "vehicle_number": info["plate"],
                        "channel": info["channel"],
                        "image_url": f"/cache/snapshots/{clean_id}/{fname}",
                        "local_path": fpath,
                        "captured_at": time.strftime("%H:%M:%S"),
                    })

            log.info(f"Snapshot View composite saved for {clean_id} (ch={preferred}): {last_st.get('readyVids')}/{expected} live ({full_file})")
            return {
                "ok": True,
                "source": "live_snapshot_view",
                "composite": {
                    "image_url": f"/cache/snapshots/{clean_id}/{full_file}",
                    "local_path": full_path,
                    "captured_at": time.strftime("%H:%M:%S"),
                    "loaded_count": last_st.get("readyVids", 0),
                    "total_opened": expected,
                    "has_connecting": False,
                    "channel": preferred,
                },
                "items": items or [{
                    "vehicle_number": "Snapshot View Grid",
                    "channel": preferred,
                    "image_url": f"/cache/snapshots/{clean_id}/{full_file}",
                    "local_path": full_path,
                    "captured_at": time.strftime("%H:%M:%S"),
                }],
            }
        finally:
            try:
                page.set_viewport_size({"width": 1440, "height": 900})
            except Exception:
                pass

    # ---- WhatsApp Web Integration ----

    def wa_status(self) -> dict:
        if not self._context:
            return {"connected": False, "state": "browser_not_started"}
        try:
            page = self.get_wa_page()
            info = page.evaluate("""() => {
                const chatList = document.querySelector('[aria-label="Chat list"], #pane-side');
                const qr = document.querySelector('canvas[aria-label*="Scan"], [data-ref]');
                if (chatList) return { connected: true, state: 'connected' };
                if (qr) return { connected: false, state: 'qr_needed' };
                return { connected: false, state: 'loading' };
            }""")
            return info
        except Exception as exc:
            return {"connected": False, "state": "error", "error": str(exc)}

    def wa_open(self) -> dict:
        self._relaunch(headless=False)
        page = self.get_wa_page()
        page.bring_to_front()
        time.sleep(1.5)
        return self.wa_status()

    def wa_send(self, group_name: str, text: str, image_paths: list[str] | None = None) -> dict:
        """Sends text + optional images to a WhatsApp group via WhatsApp Web."""
        page = self.get_wa_page()
        status = self.wa_status()
        if not status.get("connected"):
            return {"ok": False, "error": f"WhatsApp Web not connected (state: {status.get('state')}). Open WhatsApp & scan QR first."}

        # Search for group in sidebar search box
        search_box = page.locator('div[contenteditable="true"][data-tab="3"], div[role="textbox"][aria-label*="Search"]').first
        search_box.click()
        page.keyboard.press("Control+A")
        page.keyboard.press("Backspace")
        search_box.fill(group_name)
        time.sleep(1.2)

        # Click matching chat row
        chat_row = page.locator(f'span[title="{group_name}"]').first
        if chat_row.count() == 0:
            chat_row = page.locator(f'#pane-side span[title*="{group_name}"]').first
        if chat_row.count() == 0:
            return {"ok": False, "error": f"WhatsApp group '{group_name}' not found in chat list."}
        chat_row.click()
        time.sleep(0.8)

        valid_imgs = [p for p in (image_paths or []) if p and os.path.exists(p)]
        if valid_imgs:
            # Attach images via hidden file input under + / Attach button
            attach_btn = page.locator('button[title="Attach"], span[data-icon="plus"], span[data-icon="clip"]').first
            attach_btn.click()
            time.sleep(0.5)
            file_input = page.locator('input[type="file"][accept*="image"]').first
            file_input.set_input_files(valid_imgs)
            time.sleep(1.2)

            caption_box = page.locator('div[contenteditable="true"][aria-label*="caption"], div[contenteditable="true"][data-tab="10"]').last
            if caption_box.count() > 0 and text:
                caption_box.click()
                page.keyboard.insert_text(text)
                time.sleep(0.4)

            send_btn = page.locator('span[data-icon="send"], div[aria-label="Send"]').last
            send_btn.click()
            time.sleep(1.2)
            return {"ok": True, "sent_with_media": len(valid_imgs)}

        # Text-only message
        msg_box = page.locator('footer div[contenteditable="true"][role="textbox"]').first
        msg_box.click()
        page.keyboard.insert_text(text)
        time.sleep(0.3)
        page.keyboard.press("Enter")
        time.sleep(0.8)
        return {"ok": True, "sent_with_media": 0}


worker = PlaywrightWorker()
