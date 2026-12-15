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
                        cache: 'no-store',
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
                                    cache: 'no-store',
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

    def _wait_and_read_panel(self, page, timeout_ticks: int = 30) -> dict:
        """Waits until Cautio's Vehicle Status sidebar has zero skeletons/spinners and returns pill counts."""
        state_info = {}
        for tick in range(timeout_ticks):
            time.sleep(0.45)
            state_info = page.evaluate("""({ tick }) => {
                const searchInp = document.querySelector('input[placeholder*="Search for a vehicle" i]');
                let side = searchInp ? searchInp.parentElement : null;
                let best = null;
                while (side && side !== document.body) {
                    const r = side.getBoundingClientRect();
                    const txt = side.innerText || '';
                    if (r.width >= 200 && r.width <= 580 && r.height >= 200 && /Vehicle Status/i.test(txt)) best = side;
                    else if (r.width > 580) break;
                    side = side.parentElement;
                }
                if (!best) {
                    const hdr = Array.from(document.querySelectorAll('h1,h2,h3,h4,div,span,p')).find(el => el.children.length === 0 && /^Vehicle Status$/i.test((el.textContent || '').trim()));
                    let el = hdr ? hdr.parentElement : null;
                    while (el && el !== document.body) {
                        const r = el.getBoundingClientRect();
                        if (r.width >= 200 && r.width <= 580 && r.height >= 200 && /All\\s*\\d+/i.test(el.innerText || '')) best = el;
                        else if (r.width > 580) break;
                        el = el.parentElement;
                    }
                }
                const stxt = best ? (best.innerText || '') : '';
                const hasSkeleton = !!(best && (best.querySelector('[class*="animate-pulse"], [class*="skeleton"], svg[class*="animate-spin"]') || /animate-pulse/i.test(best.innerHTML)));
                const grab = (lbl) => {
                    const m = stxt.match(new RegExp('\\\\b' + lbl + '\\\\s*(\\\\d+)', 'i'));
                    return m ? parseInt(m[1], 10) : null;
                };
                const counts = {
                    all: grab('All'),
                    running: grab('Running'),
                    idle: grab('Idle'),
                    stopped: grab('Stopped'),
                    offline: grab('Offline'),
                    low_network: grab('Low network'),
                };
                const stripped = stxt.replace(/Low network\\s*\\d+/gi, '');
                const hasCards = /Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable/i.test(stripped);
                const hasActive = /In-trip|Idle since|Idling/i.test(stripped);
                const isZeroConfirmed = (counts.all === 0 && /No vehicles found/i.test(stxt) && tick >= 8);
                const ready = Boolean(best && !hasSkeleton && counts.all !== null && ((counts.all > 0 && hasCards) || isZeroConfirmed));
                return { ready, counts, hasActive, hasSkeleton };
            }""", {"tick": tick})
            if state_info.get("ready"):
                return state_info
        return state_info

    def cautio_read_live_tracking_counts(self, org_id: str) -> dict:
        """Reads exact Running/Idle/Stopped/Offline/Low network pill counts from Live Tracking UI."""
        page = self.get_cautio_page()
        clean_id = org_id.split(":")[0]
        target = f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking?orgs={clean_id}:0"
        page.goto(target, wait_until="domcontentloaded")
        try:
            page.wait_for_selector("text=Vehicle Status", timeout=20000)
        except Exception:
            return {}
        info = self._wait_and_read_panel(page, timeout_ticks=25)
        return info.get("counts") or {}

    def cautio_snapshot_view_capture(self, org_id: str, channel: str = "ADAS", max_vehicles: int = 6, mode: str = "live") -> dict:
        """Opens Cautio Live Tracking for the org, progressively captures each camera as it becomes live, stitches them into one grid matching Cautio UI, or captures offline Vehicle Status."""
        page = self.get_cautio_page()
        clean_id = org_id.split(":")[0]
        target = f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking?orgs={clean_id}:0"
        snap_dir = os.path.join(CACHE_DIR, "snapshots", clean_id)
        os.makedirs(snap_dir, exist_ok=True)
        ts = int(time.time())
        clean_mode = (mode or "live").strip().lower()
        is_offline_mode = clean_mode in ("offline", "offline_list")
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

            # Wait strictly until skeletons disappear and real counts + vehicle cards hydrate
            ready_st = self._wait_and_read_panel(page, timeout_ticks=30)
            if not ready_st.get("ready"):
                return {
                    "ok": False,
                    "error": "Cautio Vehicle Status panel did not finish loading." if is_offline_mode else "Cautio Live Tracking did not finish loading vehicles.",
                }

            pill_counts = ready_st.get("counts") or {}
            all_num = pill_counts.get("all") or 0
            if all_num == 0:
                return {
                    "ok": False,
                    "reason": "no_vehicles",
                    "counts": pill_counts,
                    "error": "No vehicles linked in Cautio for this organisation.",
                }

            if not is_offline_mode and not ready_st.get("hasActive"):
                run_n = pill_counts.get("running") or 0
                idle_n = pill_counts.get("idle") or 0
                stop_n = pill_counts.get("stopped") or 0
                if run_n == 0 and idle_n == 0 and stop_n == 0:
                    # Fleet transitioned offline — capture offline status screenshot automatically instead of failing 400
                    is_offline_mode = True
                    clean_mode = "offline"
                else:
                    return {
                        "ok": False,
                        "counts": pill_counts,
                        "error": "Cautio Live Tracking has no active (In-trip/Idle) vehicles to stream.",
                    }

            time.sleep(0.35)

            if is_offline_mode:
                meta = page.evaluate("""async ({ cleanMode }) => {
                    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
                    const clr = Array.from(document.querySelectorAll('button')).find(b => /Clear All Videos/i.test((b.textContent || '').trim()));
                    if (clr) { clr.click(); await sleep(350); }
                    const findSideEl = () => {
                        const searchInp = document.querySelector('input[placeholder*="Search for a vehicle" i]');
                        if (searchInp) {
                            let el = searchInp.parentElement;
                            let best = null;
                            while (el && el !== document.body) {
                                const r = el.getBoundingClientRect();
                                const txt = el.innerText || '';
                                if (r.width >= 200 && r.width <= 580 && r.height >= 220 && /Vehicle Status/i.test(txt) && /All\\s*\\d+/i.test(txt)) best = el;
                                else if (r.width > 580) break;
                                el = el.parentElement;
                            }
                            if (best) return best;
                        }
                        const hdr = Array.from(document.querySelectorAll('h1,h2,h3,h4,div,span,p')).find(el => el.children.length === 0 && /^Vehicle Status$/i.test((el.textContent || '').trim()));
                        let el = hdr ? hdr.parentElement : null;
                        let best = null;
                        while (el && el !== document.body) {
                            const r = el.getBoundingClientRect();
                            const txt = el.innerText || '';
                            if (r.width >= 200 && r.width <= 580 && r.height >= 220 && /All\\s*\\d+/i.test(txt) && /Running\\s*\\d+/i.test(txt)) best = el;
                            else if (r.width > 580) break;
                            el = el.parentElement;
                        }
                        return best || (hdr ? hdr.closest('div[class]')?.parentElement : null);
                    };
                    const sideEl = findSideEl();
                    if (cleanMode === 'offline_list' && sideEl) {
                        const offPill = Array.from(sideEl.querySelectorAll('button, span, div'))
                            .find(el => el.children.length <= 2 && /^Offline\\s*\\d+$/i.test((el.innerText || '').replace(/\\s+/g, ' ').trim()));
                        if (offPill) {
                            offPill.click();
                            await sleep(450);
                            for (let w = 0; w < 10; w++) {
                                const sk = sideEl.querySelector('[class*="animate-pulse"], [class*="skeleton"], svg[class*="animate-spin"]');
                                if (!sk) break;
                                await sleep(250);
                            }
                        }
                    }
                    if (sideEl) {
                        const sc = Array.from(sideEl.querySelectorAll('div')).find(d => d.scrollHeight > d.clientHeight + 24 && d.clientHeight >= 150);
                        if (sc) sc.scrollTop = 0;
                    }
                    window.scrollTo(0, 0);
                    await sleep(220);
                    const b = sideEl ? sideEl.getBoundingClientRect() : null;
                    if (!b || b.width < 100) return { crop: null };
                    const cards = sideEl ? Array.from(sideEl.querySelectorAll('div')).filter(d => {
                        const r = d.getBoundingClientRect();
                        const t = d.innerText || '';
                        return r.width >= 160 && r.height >= 55 && r.height <= 260 &&
                            /Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable/i.test(t) &&
                            (t.match(/(Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable)/gi) || []).length === 1;
                    }) : [];
                    let maxBottom = 0;
                    for (const c of cards) {
                        const cr = c.getBoundingClientRect();
                        if (cr.top < 1400 && cr.bottom > maxBottom) maxBottom = Math.min(cr.bottom, b.bottom);
                    }
                    const x = Math.max(0, Math.round(b.left - 4));
                    const y = Math.max(0, Math.round(b.top - 4));
                    const right = Math.min(1676, Math.round(b.right + 4));
                    const tightBottom = maxBottom ? Math.min(b.bottom + 4, maxBottom + 14) : b.bottom + 4;
                    const bottom = Math.min(1396, Math.max(y + 180, Math.round(tightBottom)));
                    return { crop: { x, y, width: Math.max(100, right - x), height: Math.max(100, bottom - y) } };
                }""", {"cleanMode": clean_mode})
                time.sleep(0.2)
                off_file = f"offline_status_{ts}.png"
                off_path = os.path.join(snap_dir, off_file)
                crop = meta.get("crop")
                if crop:
                    page.screenshot(path=off_path, clip=crop)
                else:
                    page.screenshot(path=off_path, full_page=False)
                return {
                    "ok": True,
                    "source": "live_offline_status",
                    "counts": pill_counts,
                    "composite": {
                        "mode": clean_mode,
                        "image_url": f"/cache/snapshots/{clean_id}/{off_file}",
                        "local_path": off_path,
                        "captured_at": time.strftime("%H:%M:%S"),
                        "loaded_count": 0,
                        "total_opened": 0,
                        "has_connecting": False,
                        "channel": "OFFLINE",
                        "counts": pill_counts,
                    },
                    "items": [],
                }

            # Progressive per-camera capture (Pass 1 parallel + Pass 2 rescue in batches of 2) + stitched grid
            meta = page.evaluate("""async ({ preferred, maxVehicles }) => {
                const sleep = (ms) => new Promise(r => setTimeout(r, ms));
                const CAM_RE = /^(ADAS|DMS|Passenger|Rear|Cabin|Front|Back|Side|Left|Right|Cargo|Internal|External|Interior|Exterior|Dashcam|Ch\\s*\\d+|Cam\\s*\\d+)$/i;

                const findClearBtn = () => Array.from(document.querySelectorAll('button')).find(b => /Clear All Videos/i.test((b.textContent || '').trim())) || null;
                const clearVideos = async () => {
                    const clr = findClearBtn();
                    if (!clr) return;
                    clr.click();
                    for (let w = 0; w < 12; w++) {
                        await sleep(220);
                        if (!findClearBtn() && document.querySelectorAll('video').length === 0) break;
                    }
                    await sleep(220);
                };

                const findVidPane = () => {
                    const cb = findClearBtn();
                    if (!cb) return null;
                    let el = cb.parentElement;
                    for (let d = 0; d < 5 && el && el !== document.body; d++) {
                        if (el.querySelector('video') || el.querySelector("[class*='grid']")) return el;
                        const p = el.parentElement;
                        if (!p || /Vehicle Status/i.test(p.innerText || '') || p.querySelector('.gm-style, canvas[aria-label*="Map" i]')) return el;
                        el = p;
                    }
                    return cb.parentElement;
                };

                const savedStyles = [];
                const setSt = (el, prop, val) => {
                    if (!el) return;
                    savedStyles.push({ el, prop, prev: el.style[prop] || '' });
                    el.style[prop] = val;
                };
                const restoreSt = () => {
                    for (let i = savedStyles.length - 1; i >= 0; i--) {
                        const s = savedStyles[i];
                        try { if (s.el && s.el.isConnected) s.el.style[s.prop] = s.prev; } catch {}
                    }
                    savedStyles.length = 0;
                    window.dispatchEvent(new Event('resize'));
                };

                const expandPane = () => {
                    const vp = findVidPane();
                    if (!vp) return;
                    const pw = vp.closest('[data-panel]') || vp.parentElement;
                    if (pw && pw.parentElement) {
                        for (const sib of Array.from(pw.parentElement.children)) {
                            if (sib !== pw && (sib.querySelector('.gm-style, canvas[aria-label*="Map" i]') || sib.getAttribute('role') === 'separator' || sib.hasAttribute('data-panel-resize-handle-id'))) {
                                setSt(sib, 'display', 'none');
                            }
                        }
                        setSt(pw, 'flex', '1 1 0%');
                        setSt(pw, 'maxWidth', 'none');
                        setSt(pw, 'width', '100%');
                        setSt(vp, 'width', '100%');
                        setSt(vp, 'maxHeight', 'none');
                        setSt(vp, 'overflow', 'visible');
                        window.dispatchEvent(new Event('resize'));
                    }
                };

                const findSideEl = () => {
                    const searchInp = document.querySelector('input[placeholder*="Search for a vehicle" i]');
                    if (searchInp) {
                        let el = searchInp.parentElement;
                        let best = null;
                        while (el && el !== document.body) {
                            const r = el.getBoundingClientRect();
                            const txt = el.innerText || '';
                            if (r.width >= 200 && r.width <= 580 && r.height >= 220 && /Vehicle Status/i.test(txt) && /All\\s*\\d+/i.test(txt)) best = el;
                            else if (r.width > 580) break;
                            el = el.parentElement;
                        }
                        if (best) return best;
                    }
                    const hdr = Array.from(document.querySelectorAll('h1,h2,h3,h4,div,span,p')).find(el => el.children.length === 0 && /^Vehicle Status$/i.test((el.textContent || '').trim()));
                    let el = hdr ? hdr.parentElement : null;
                    let best = null;
                    while (el && el !== document.body) {
                        const r = el.getBoundingClientRect();
                        const txt = el.innerText || '';
                        if (r.width >= 200 && r.width <= 580 && r.height >= 220 && /All\\s*\\d+/i.test(txt) && /Running\\s*\\d+/i.test(txt)) best = el;
                        else if (r.width > 580) break;
                        el = el.parentElement;
                    }
                    return best || (hdr ? hdr.closest('div[class]')?.parentElement : document.body);
                };
                const sideEl = findSideEl();

                const scrollEl = Array.from(sideEl.querySelectorAll('div')).find(d => {
                    const st = getComputedStyle(d);
                    return (st.overflowY === 'auto' || st.overflowY === 'scroll' || d.scrollHeight > d.clientHeight + 24)
                        && d.clientHeight >= 150
                        && /In-trip|Idle since|Idling|Offline since|Stopped since|Network Unavailable/i.test(d.innerText || '');
                });

                const collectVisible = () => {
                    const pills = Array.from(sideEl.querySelectorAll('button, span')).filter(b => CAM_RE.test((b.textContent || '').trim()));
                    const cardSet = new Set();
                    for (const pill of pills) {
                        let cur = pill.parentElement;
                        let best = null;
                        while (cur && cur !== sideEl && cur !== document.body) {
                            const r = cur.getBoundingClientRect();
                            const t = cur.innerText || '';
                            const matches = t.match(/(In-trip|Idle since|Idling|Offline since|Stopped since|Network Unavailable)/gi) || [];
                            if (matches.length === 1 && r.width >= 160 && r.height >= 55 && r.height <= 260) best = cur;
                            else if (matches.length > 1) break;
                            cur = cur.parentElement;
                        }
                        if (best) cardSet.add(best);
                    }
                    const out = [];
                    for (const card of cardSet) {
                        const t = card.innerText || '';
                        const isRunning = /In-trip/i.test(t);
                        const isIdle = /Idle since|Idling/i.test(t);
                        if (!isRunning && !isIdle) continue;
                        if (/Offline since|Stopped since|Network Unavailable/i.test(t)) continue;
                        const cp = Array.from(card.querySelectorAll('button, span')).filter(b => CAM_RE.test((b.textContent || '').trim()));
                        if (!cp.length) continue;
                        const plate = ((t || '').split('\\n').find(Boolean) || '').trim().split(/\\s+/)[0] || 'Vehicle';
                        out.push({ card, plate, isRunning, pills: cp });
                    }
                    return out;
                };

                const scanCards = async () => {
                    const map = new Map();
                    const grab = () => { for (const c of collectVisible()) if (!map.has(c.plate)) map.set(c.plate, c); };
                    if (scrollEl) scrollEl.scrollTop = 0;
                    await sleep(140);
                    grab();
                    if (scrollEl && map.size < maxVehicles) {
                        const maxSc = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
                        const step = Math.max(180, Math.round(scrollEl.clientHeight * 0.75));
                        for (let pos = step; pos <= maxSc + step && map.size < maxVehicles * 2; pos += step) {
                            scrollEl.scrollTop = Math.min(pos, maxSc);
                            await sleep(160);
                            grab();
                            if (pos >= maxSc) break;
                        }
                    }
                    return Array.from(map.values()).sort((a, b) => (a.isRunning === b.isRunning ? 0 : a.isRunning ? -1 : 1));
                };

                await clearVideos();
                const candidates = await scanCards();
                const buildTargets = (allowFallback, limitVeh = maxVehicles, skipPlates = new Set()) => {
                    const list = [];
                    let vc = 0;
                    for (const item of candidates) {
                        if (skipPlates.has(item.plate)) continue;
                        if (vc >= limitVeh) break;
                        const u = new Map();
                        for (const p of item.pills) {
                            const ch = (p.textContent || '').trim().toUpperCase();
                            if (!u.has(ch)) u.set(ch, p);
                        }
                        if (!u.size) continue;
                        if (preferred === 'ALL') {
                            vc++;
                            for (const [chName, btn] of u.entries()) list.push({ plate: item.plate, channel: chName, card: item.card, btn });
                        } else {
                            let tb = u.get(preferred) || (u.size === 1 ? Array.from(u.values())[0] : null);
                            if (!tb && allowFallback) tb = Array.from(u.values())[0];
                            if (tb) {
                                vc++;
                                list.push({ plate: item.plate, channel: (tb.textContent || '').trim().toUpperCase(), card: item.card, btn: tb });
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
                if (!targets.length) return { ok: false, error: `No active Running/Idle vehicles have '${preferred}' cameras available.` };
                const initialPlates = new Set(targets.map(t => t.plate));
                const backupTargets = buildTargets(usedFallback, 4, initialPlates);

                const captureLive = (capturedMap, fallbackTargets) => {
                    const scope = findVidPane() || document.body;
                    const vids = Array.from(scope.querySelectorAll('video'));
                    vids.forEach((v, idx) => {
                        if (!v || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) return;
                        const tile = v.closest('div[class]')?.parentElement || v.parentElement;
                        const tTxt = tile ? (tile.innerText || '') : '';
                        if (/Connecting|Loading|Failed|Unable to|Offline|Retry/i.test(tTxt)) return;
                        const raw = tTxt.replace(/\\s+/g, ' ').trim();
                        const chM = raw.match(/\\b(ADAS|DMS|Passenger|Rear|Cabin|Front|Back|Side|Left|Right|Cargo|Ch\\s*\\d+)\\b/i);
                        const toks = raw.split(/\\s+/).filter(tok => /^[A-Z0-9]{5,14}$/.test(tok) && !/^(ADAS|PASSENGER|CABIN|FRONT|CARGO)$/i.test(tok));
                        const fb = fallbackTargets[idx] || { plate: `Vehicle ${idx + 1}`, channel: preferred };
                        const plate = toks[0] || fb.plate;
                        const ch = chM ? chM[1].toUpperCase() : fb.channel;
                        const key = `${plate}__${ch}`;
                        try {
                            const c = document.createElement('canvas');
                            c.width = v.videoWidth;
                            c.height = v.videoHeight;
                            c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
                            const dataUrl = c.toDataURL('image/jpeg', 0.92);
                            if (dataUrl && dataUrl.length > 500) {
                                const prev = capturedMap.get(key);
                                capturedMap.set(key, { key, plate, channel: ch, dataUrl, ticksLive: (prev?.ticksLive || 0) + 1 });
                            }
                        } catch {}
                    });
                };

                const capturedMap = new Map();

                // Pass 1: Parallel open + capture each camera as it becomes active
                for (const t of targets) {
                    try { t.card.scrollIntoView({ block: 'nearest' }); t.btn.click(); } catch {}
                    await sleep(70);
                }
                if (scrollEl) scrollEl.scrollTop = 0;
                await sleep(450);
                expandPane();

                for (let i = 0; i < 34; i++) {
                    await sleep(450);
                    captureLive(capturedMap, targets);
                    if (targets.every(t => (capturedMap.get(`${t.plate}__${t.channel}`)?.ticksLive || 0) >= 2)) break;
                }

                // Pass 2: Progressive rescue in pairs of 2 for any camera that stayed Connecting/failed
                const missing = targets.filter(t => !capturedMap.has(`${t.plate}__${t.channel}`));
                if (missing.length > 0) {
                    await clearVideos();
                    restoreSt();
                    await sleep(250);
                    for (let off = 0; off < missing.length; off += 2) {
                        const batch = missing.slice(off, off + 2);
                        const fresh = await scanCards();
                        const bTargets = [];
                        for (const mItem of batch) {
                            const cardObj = fresh.find(c => c.plate === mItem.plate);
                            if (!cardObj) continue;
                            const btn = cardObj.pills.find(p => (p.textContent || '').trim().toUpperCase() === mItem.channel);
                            if (btn) {
                                cardObj.card.scrollIntoView({ block: 'nearest' });
                                btn.click();
                                bTargets.push(mItem);
                                await sleep(80);
                            }
                        }
                        if (!bTargets.length) continue;
                        if (scrollEl) scrollEl.scrollTop = 0;
                        await sleep(400);
                        expandPane();
                        for (let tick = 0; tick < 22; tick++) {
                            await sleep(450);
                            captureLive(capturedMap, bTargets);
                            if (bTargets.every(bt => (capturedMap.get(`${bt.plate}__${bt.channel}`)?.ticksLive || 0) >= 2)) break;
                        }
                        await clearVideos();
                        restoreSt();
                    }

                    // Pass 2b: Pull backup active vehicles if any target streams stayed dead
                    if (capturedMap.size < targets.length && backupTargets.length > 0) {
                        for (let off = 0; off < backupTargets.length && capturedMap.size < targets.length; off += 2) {
                            const batch = backupTargets.slice(off, off + 2);
                            const fresh = await scanCards();
                            const bTargets = [];
                            for (const bItem of batch) {
                                const cardObj = fresh.find(c => c.plate === bItem.plate);
                                if (!cardObj) continue;
                                const btn = cardObj.pills.find(p => (p.textContent || '').trim().toUpperCase() === bItem.channel);
                                if (btn) {
                                    cardObj.card.scrollIntoView({ block: 'nearest' });
                                    btn.click();
                                    bTargets.push(bItem);
                                    await sleep(80);
                                }
                            }
                            if (!bTargets.length) continue;
                            if (scrollEl) scrollEl.scrollTop = 0;
                            await sleep(400);
                            expandPane();
                            for (let tick = 0; tick < 20; tick++) {
                                await sleep(450);
                                captureLive(capturedMap, bTargets);
                                if (bTargets.every(bt => (capturedMap.get(`${bt.plate}__${bt.channel}`)?.ticksLive || 0) >= 2) || capturedMap.size >= targets.length) break;
                            }
                            await clearVideos();
                            restoreSt();
                        }
                    }
                } else {
                    await clearVideos();
                    restoreSt();
                }

                const capturedList = [];
                const used = new Set();
                for (const t of targets) {
                    const k = `${t.plate}__${t.channel}`;
                    if (capturedMap.has(k) && !used.has(k)) { used.add(k); capturedList.push(capturedMap.get(k)); }
                }
                for (const [k, v] of capturedMap.entries()) {
                    if (!used.has(k)) { used.add(k); capturedList.push(v); }
                }

                if (!capturedList.length) {
                    return { ok: false, reason: 'cameras_still_connecting', error: `Blocked: 0/${targets.length} camera(s) came online — streams stayed Connecting.` };
                }

                // Highlight captured pills on Vehicle Status
                const activeSet = new Set(capturedList.map(x => `${x.plate}__${x.channel}`));
                for (const c of collectVisible()) {
                    for (const p of c.pills) {
                        if (activeSet.has(`${c.plate}__${(p.textContent || '').trim().toUpperCase()}`)) {
                            p.style.backgroundColor = '#111315';
                            p.style.color = '#ffffff';
                            p.style.borderColor = '#111315';
                        }
                    }
                }
                if (scrollEl) scrollEl.scrollTop = 0;
                window.scrollTo(0, 0);
                await sleep(150);

                // Find right workspace pane (containing Google Map, NOT sideEl) and render stitched Cautio grid
                let rightHost = null;
                const mapNode = document.querySelector('.gm-style, canvas[aria-label*="Map" i]');
                if (mapNode) {
                    let el = mapNode;
                    while (el && el !== document.body) {
                        if (sideEl && (el === sideEl || el.contains(sideEl))) break;
                        const r = el.getBoundingClientRect();
                        if (r.width >= 250 && r.height >= 200) rightHost = el;
                        el = el.parentElement;
                    }
                }
                if (!rightHost) {
                    let cur = sideEl;
                    for (let d = 0; d < 5 && cur && cur.parentElement && cur.parentElement !== document.body; d++) {
                        for (const sib of Array.from(cur.parentElement.children)) {
                            if (sib !== cur && sib.getBoundingClientRect().width > 200 && (!sideEl || !sib.contains(sideEl))) { rightHost = sib; break; }
                        }
                        if (rightHost) break;
                        cur = cur.parentElement;
                    }
                }
                if (rightHost) {
                    for (const ch of Array.from(rightHost.children)) ch.style.display = 'none';
                    rightHost.style.display = 'flex';
                    rightHost.style.flexDirection = 'column';
                    rightHost.style.overflow = 'visible';
                    rightHost.style.background = '#ffffff';
                }

                const rawSideRect = sideEl ? sideEl.getBoundingClientRect() : null;
                const sideRect = rawSideRect && rawSideRect.width > 120 && rawSideRect.width <= 600
                    ? rawSideRect
                    : { top: 64, left: 60, right: 380, bottom: 1380 };
                const hostRect = rightHost ? rightHost.getBoundingClientRect() : null;
                const availW = Math.max(540, hostRect && hostRect.width > 300 ? hostRect.width : (window.innerWidth - sideRect.right - 20));
                const availH = Math.max(360, window.innerHeight - Math.max(8, Math.round(sideRect.top)) - 18);

                const panel = document.createElement('div');
                panel.style.cssText = [
                    'box-sizing:border-box',
                    rightHost ? 'width:100%' : `position:fixed;left:${Math.round(sideRect.right + 6)}px;top:${Math.round(sideRect.top)}px;width:${availW}px;z-index:9999`,
                    'padding:10px 14px',
                    'background:#ffffff',
                    'display:flex',
                    'flex-direction:column',
                    'gap:12px'
                ].join(';');
                const clearBar = document.createElement('button');
                clearBar.type = 'button';
                clearBar.textContent = 'Clear All Videos';
                clearBar.style.cssText = 'width:100%;height:40px;border:none;border-radius:8px;background:#111315;color:#fff;font-size:13px;font-weight:600;display:flex;align-items:center;justify-content:center;';
                panel.appendChild(clearBar);

                const n = capturedList.length;
                let cols = n === 1 ? 1 : n >= 7 ? 3 : 2;
                let rows = Math.ceil(n / cols);
                const gap = 12;
                const gridMaxH = Math.max(260, availH - 64);
                let tileW = cols === 1 ? Math.min(720, Math.floor(availW - 28)) : Math.floor((availW - 28 - gap * (cols - 1)) / cols);
                let tileH = Math.round((tileW * 9) / 16);
                if (n >= 5 && cols === 2 && rows * tileH + (rows - 1) * gap > gridMaxH) {
                    cols = 3; rows = Math.ceil(n / cols);
                    tileW = Math.floor((availW - 28 - gap * (cols - 1)) / cols);
                    tileH = Math.round((tileW * 9) / 16);
                }
                if (rows * tileH + (rows - 1) * gap > gridMaxH) {
                    tileH = Math.max(140, Math.floor((gridMaxH - (rows - 1) * gap) / rows));
                    tileW = Math.min(tileW, Math.round((tileH * 16) / 9));
                }

                const grid = document.createElement('div');
                grid.style.cssText = `display:flex;flex-wrap:wrap;justify-content:center;gap:${gap}px;width:100%;`;
                for (const item of capturedList) {
                    const tile = document.createElement('div');
                    tile.style.cssText = `position:relative;width:${tileW}px;height:${tileH}px;border-radius:10px;overflow:hidden;background:#000;flex:0 0 auto;`;
                    const img = document.createElement('img');
                    img.src = item.dataUrl;
                    img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
                    tile.appendChild(img);
                    const ov = document.createElement('div');
                    ov.style.cssText = 'position:absolute;top:10px;right:10px;display:flex;align-items:center;gap:6px;z-index:5;';
                    const bs = 'background:rgba(17,24,39,0.72);backdrop-filter:blur(4px);color:#fff;font-size:12px;font-weight:500;line-height:1;padding:6px 11px;border-radius:9999px;white-space:nowrap;';
                    ov.innerHTML = `<span style="${bs}">${item.channel}</span><span style="${bs}">${item.plate}</span><span style="background:rgba(17,24,39,0.72);color:#fff;width:24px;height:24px;border-radius:9999px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;">✕</span>`;
                    tile.appendChild(ov);
                    grid.appendChild(tile);
                }
                panel.appendChild(grid);
                (rightHost || document.body).appendChild(panel);
                await sleep(220);

                const rawSb = sideEl ? sideEl.getBoundingClientRect() : null;
                const sb = rawSb && rawSb.width > 120 && rawSb.width <= 600 ? rawSb : sideRect;
                const pb = panel.getBoundingClientRect();
                const cb = clearBar.getBoundingClientRect();
                const gb = grid.getBoundingClientRect();
                const x = Math.max(0, Math.round(sb.left - 4));
                const y = Math.max(0, Math.round(Math.min(sb.top, cb.top) - 6));
                const right = Math.min(1676, Math.round(Math.max(cb.right, pb.right) + 4));
                const tilesBottom = Math.max(cb.bottom, gb.bottom) + 12;
                const bottom = Math.min(1396, Math.round(Math.max(tilesBottom, Math.min(sb.bottom, tilesBottom + 80))));

                return {
                    ok: true,
                    crop: { x, y, width: Math.max(280, right - x), height: Math.max(180, bottom - y) },
                    loaded_count: capturedList.length,
                    attempted_count: targets.length,
                    frames: capturedList.map(it => ({ plate: it.plate, channel: it.channel, dataUrl: it.dataUrl })),
                };
            }""", {"preferred": preferred, "maxVehicles": max_vehicles})

            if not meta or not meta.get("ok"):
                return meta if isinstance(meta, dict) else {"ok": False, "error": "Snapshot stitch failed."}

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
                plate = fr.get("plate") or f"Vehicle {idx+1}"
                ch_name = fr.get("channel") or preferred
                durl = fr.get("dataUrl") or ""
                if durl and "," in durl:
                    fname = f"{plate}_{ch_name}_{ts}.jpg"
                    fpath = os.path.join(snap_dir, fname)
                    with open(fpath, "wb") as f:
                        f.write(base64.b64decode(durl.split(",", 1)[1]))
                    items.append({
                        "vehicle_number": plate,
                        "channel": ch_name,
                        "image_url": f"/cache/snapshots/{clean_id}/{fname}",
                        "local_path": fpath,
                        "captured_at": time.strftime("%H:%M:%S"),
                    })

            loaded_count = meta.get("loaded_count", len(items))
            log.info(f"Snapshot View stitched for {clean_id} (ch={preferred}): {loaded_count}/{meta.get('attempted_count', loaded_count)} live ({full_file})")
            return {
                "ok": True,
                "source": "live_snapshot_view",
                "counts": pill_counts,
                "composite": {
                    "mode": "live",
                    "image_url": f"/cache/snapshots/{clean_id}/{full_file}",
                    "local_path": full_path,
                    "captured_at": time.strftime("%H:%M:%S"),
                    "loaded_count": loaded_count,
                    "total_opened": loaded_count,
                    "attempted_count": meta.get("attempted_count", loaded_count),
                    "has_connecting": False,
                    "channel": preferred,
                    "counts": pill_counts,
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
