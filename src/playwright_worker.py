"""
Cautio Fleet Command — Single-Thread Playwright Worker
Runs Chromium on one dedicated thread with a persistent profile so:
  1. Cautio AI tab maintains Keycloak OIDC session & signs DPoP API calls via /api/auth/dpop-proof.
  2. WhatsApp Web tab maintains QR login & sends messages/images when dry_run=False.
"""

import base64
import concurrent.futures
import glob
import io
import math
import os
import queue
import threading
import time
from PIL import Image, ImageDraw, ImageFont, ImageOps
from playwright.sync_api import sync_playwright, BrowserContext, Page
from src.config import ConfigStore, USER_DATA_DIR, CACHE_DIR
from src.logger import log


def _load_ui_font(size: int):
    for candidate in (
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if os.path.exists(candidate):
            try:
                return ImageFont.truetype(candidate, size=size)
            except Exception:
                pass
    for fallback in glob.glob("/usr/share/fonts/**/*.ttf", recursive=True):
        if "regular" in os.path.basename(fallback).lower():
            try:
                return ImageFont.truetype(fallback, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def _rounded_crop_mask(w: int, h: int, r: int) -> Image.Image:
    mask = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([(0, 0), (w - 1, h - 1)], radius=r, fill=255)
    return mask


def _draw_player_controls(tile: Image.Image, playback: dict, font) -> None:
    """Draw the compact player footer. A live stream may have no duration."""
    width, height = tile.size
    footer = Image.new("RGBA", (width, 74))
    draw = ImageDraw.Draw(footer)
    alpha = (0, 36, 128, 219, 255)
    for y in range(footer.height):
        pos = (y + 0.5) * 4 / footer.height
        i = int(pos)
        opacity = round(alpha[i] + (alpha[i + 1] - alpha[i]) * (pos - i))
        draw.line((0, y, width, y), fill=(0, 0, 0, opacity))
    y = 42
    draw.polygon([(13, y - 4), (13, y + 4), (19, y)], fill="white")
    elapsed, duration = playback.get("currentTime"), playback.get("duration")
    draw.rounded_rectangle((11, 58, width - 12, 60), 1, fill="#626262")
    if isinstance(elapsed, (int, float)) and math.isfinite(elapsed) and elapsed >= 0:
        label = f"{int(elapsed) // 60}:{int(elapsed) % 60:02}"
        if isinstance(duration, (int, float)) and math.isfinite(duration) and duration > 0:
            label += f" / {int(duration) // 60}:{int(duration) % 60:02}"
            progress = round((width - 23) * min(1, elapsed / duration))
            if progress:
                draw.rounded_rectangle((11, 58, 11 + progress, 60), 1, fill="white")
        draw.text((32, y), label, fill="white", font=font, anchor="lm")

    x = width - 80
    draw.polygon([(x - 5, y - 2), (x - 3, y - 2), (x, y - 5), (x, y + 5),
                  (x - 3, y + 2), (x - 5, y + 2)], fill="white")
    draw.arc((x - 4, y - 5, x + 4, y + 5), -50, 50, fill="white")
    if playback.get("muted", True):
        draw.line((x - 5, y - 5, x + 5, y + 5), fill="white")
    x = width - 48
    for dx in (-4, 4):
        for dy in (-4, 4):
            draw.line([(x + dx, y + dy // 2), (x + dx, y + dy),
                       (x + dx // 2, y + dy)], fill="white")
    for cy in (y - 4, y, y + 4):
        draw.ellipse((width - 17, cy - 1, width - 16, cy), fill="white")
    tile.alpha_composite(footer, (0, height - footer.height))


def _snapshot_profile(count: int):
    """Columns, panel, grid width, top, gap, height limit, bar y and height."""
    if count <= 6:
        return 2, 218, 816, 58, 6, 282, 10, 27
    if count <= 8:
        return 3, 222, 970, 66, 6, 282, 18, 27
    if count == 9:
        return 3, 297, 1435, 81, 14, 540, 17, 36
    if count <= 11:
        return 4, 223, 1266, 57, 6, 282, 9, 27
    if count == 12:
        return 3, 198, 1066, 52, 5, 250, 9, 24
    if count <= 14:
        return 4, 190, 1171, 42, 5, 250, 0, 23
    if count <= 16:
        return 4, 199, 1265, 54, 5, 250, 11, 24
    if count <= 20:
        return 4, 152, 864, 39, 4, 188, 7, 18
    return 5, 205, 1455, 48, 5, 250, 5, 24


def _snapshot_grid(count: int, side_w: int) -> tuple[int, int, list[tuple]]:
    """Return the canvas size and the per-feed rectangles, in capture order."""
    cols, _, grid_w, y, gap, cap, _, bar_h = _snapshot_profile(count)
    compact = bar_h < 36
    left = side_w + (gap if compact else 11)
    cells = []
    for first in range(0, count, cols):
        row_size = min(cols, count - first)
        pitch = (grid_w + gap) / row_size
        inset = 0 if not compact else 3 if gap == 4 else 5
        height = min(cap, int((pitch - gap - inset) * 9 / 16 + 0.5))
        if gap == 5 and first and first % (3 * cols) == 0:
            y += 1
        for col in range(row_size):
            x = int(col * pitch + 0.5)
            width = int((col + 1) * pitch + 0.5) - x - gap
            cells.append((left + x, y, width, height))
        y += height + (gap if compact else 8)
    right = 7 if not compact else 8 if gap == 5 else 4 if gap == 4 else 5
    return left + grid_w + right, y - (1 if gap == 6 else 0), cells


def build_cautio_composite_png(side_panel_path: str | None, frame_items: list[dict], counts: dict | None, channel: str, out_path: str) -> str:
    """Match the desktop Live Tracking layout in chrome-bridge/snapshot-layout.js."""
    if not frame_items:
        return ""
    n = len(frame_items)
    _, panel_width, _, _, _, _, bar_y, bar_h = _snapshot_profile(n)
    compact = bar_h < 36

    side_img = None
    side_w = 0
    side_h = 0
    if side_panel_path and os.path.exists(side_panel_path):
        try:
            with Image.open(side_panel_path) as s_raw:
                s_conv = s_raw.convert("RGBA")
                side_w = panel_width
                side_h = max(1, round((s_conv.height / max(1, s_conv.width)) * side_w))
                side_img = s_conv.resize((side_w, side_h), Image.Resampling.LANCZOS)
        except Exception:
            side_img = None
            side_w = 0
            side_h = 0

    total_w, total_h, cells = _snapshot_grid(n, side_w)
    if not compact:
        total_h = max(total_h, side_h)

    canvas = Image.new("RGBA", (total_w, total_h), (255, 255, 255, 255))
    if side_img is not None:
        canvas.paste(side_img, (0, 0), side_img)

    draw = ImageDraw.Draw(canvas)
    if side_img is not None:
        draw.line([(side_w - 1, 0), (side_w - 1, total_h - (17 if compact else 1))], fill="#e4e4e4")
    bar_x, bar_right = (side_w + 3, total_w - 6) if compact else (side_w + 4, total_w - 1)
    draw.rounded_rectangle([(bar_x, bar_y), (bar_right, bar_y + bar_h - 1)], radius=5 if compact else 8, fill="#1d1d1d")
    c = counts or {}
    bar_text = (
        "Clear All Videos"
        if side_img is not None
        else f"Clear All Videos   ·   All: {c.get('all', n)}  Running: {c.get('running', '?')}  Idle: {c.get('idle', '?')}  Offline: {c.get('offline', '?')}  ({channel or 'LIVE'})"
    )
    bar_font = _load_ui_font(round(bar_h * 0.39))
    draw.text(((bar_x + bar_right) // 2, bar_y + bar_h // 2), bar_text, font=bar_font, anchor="mm", fill="white")

    pill_h, pill_pad, pill_y = (22, 5, 10) if compact else (32, 8, 16)
    pill_font = _load_ui_font(8 if compact else 12)
    badge_overlay = Image.new("RGBA", (total_w, total_h), (0, 0, 0, 0))
    badge_draw = ImageDraw.Draw(badge_overlay)

    for it, (x, y, tile_w, tile_h) in zip(frame_items, cells):
        tile_img = Image.new("RGBA", (tile_w, tile_h), "white")
        raw_bytes = it.get("raw_bytes")
        fpath = it.get("local_path")
        try:
            src_im = None
            if raw_bytes:
                src_im = Image.open(io.BytesIO(raw_bytes)).convert("RGBA")
            elif fpath and os.path.exists(fpath):
                src_im = Image.open(fpath).convert("RGBA")
            if src_im is not None:
                frame = ImageOps.contain(src_im, tile_img.size, Image.Resampling.LANCZOS)
                tile_img.paste(frame, ((tile_w - frame.width) // 2, (tile_h - frame.height) // 2))
                src_im.close()
        except Exception:
            pass
        if compact:
            _draw_player_controls(tile_img, it.get("playback") or {}, bar_font)
        canvas.paste(tile_img, (x, y), _rounded_crop_mask(tile_w, tile_h, 10 if compact else 12))

        ch = str(it.get("channel") or "CAM").upper()
        plate = str(it.get("vehicle_number") or it.get("plate") or "Vehicle")
        if ch not in ("ADAS", "DMS", "CAM"):
            ch = ch.capitalize()
        right = x + tile_w - (11 if compact else 13)
        for text in ("✕", plate, ch):
            bbox = draw.textbbox((0, 0), text, font=pill_font)
            width = pill_h if text == "✕" else max(pill_h, bbox[2] - bbox[0] + 2 * pill_pad)
            top = y + pill_y
            badge_draw.rounded_rectangle((right - width, top, right - 1, top + pill_h - 1),
                                         radius=pill_h // 2, fill=(18, 18, 18, 128))
            cx, cy = right - width // 2, top + pill_h // 2
            if text == "✕":
                d = max(3, pill_h // 8)
                badge_draw.line((cx - d, cy - d, cx + d, cy + d), fill="white")
                badge_draw.line((cx + d, cy - d, cx - d, cy + d), fill="white")
            else:
                badge_draw.text((cx, cy), text, font=pill_font, fill="white", anchor="mm")
            right -= width + pill_pad

    canvas = Image.alpha_composite(canvas, badge_overlay).convert("RGB")
    canvas.save(out_path, format="PNG")
    return out_path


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
                "--autoplay-policy=no-user-gesture-required",
                "--disable-background-timer-throttling",
                "--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding",
                "--window-size=1680,1400",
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

    def get_cautio_page(self, lightweight: bool = False) -> Page:
        self._ensure_context()
        if self._cautio_page is None or self._cautio_page.is_closed():
            self._cautio_page = self._context.new_page()
            dest = f"{ConfigStore.MONITORING_URL}/api/auth/session" if lightweight else f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking"
            self._cautio_page.goto(dest, wait_until="domcontentloaded")
        return self._cautio_page

    def _park_cautio_idle(self, page: Page):
        """Navigates away from heavy Google Maps / WebRTC views so headless Chromium uses ~0% CPU when idle."""
        try:
            url = page.url or ""
            if "/login" in url or "auth.cautio.ai" in url:
                return
            if "/api/auth/session" not in url:
                page.goto(f"{ConfigStore.MONITORING_URL}/api/auth/session", wait_until="domcontentloaded")
        except Exception:
            pass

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
            page = self.get_cautio_page(lightweight=True)
            url = page.url
            if "/login" in url or "auth.cautio.ai" in url:
                return {"connected": False, "state": "login_required", "url": url}
            if ConfigStore.MONITORING_URL not in url:
                page.goto(f"{ConfigStore.MONITORING_URL}/api/auth/session", wait_until="domcontentloaded")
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

    def cautio_open_login(self, username: str = "", password: str = "", auto: bool = False) -> dict:
        st = self.cautio_status()
        if st.get("connected"):
            return {**st, "status": "already_connected"}
        if auto and not (username and password):
            return {"connected": False, "state": "missing_credentials", "error": "Cautio AI credentials not configured."}
        if not (username and password):
            self._relaunch(headless=False)
        else:
            self._ensure_context()
        page = self.get_cautio_page()
        if not auto:
            page.bring_to_front()
        page.goto(f"{ConfigStore.MONITORING_URL}/login", wait_until="domcontentloaded")
        time.sleep(0.8)
        if "ind-1.cautio.ai/login" in page.url:
            btn = page.locator("button:has-text('Sign in'), button:has-text('Login'), button[type='submit']").first
            if btn.count() > 0:
                btn.click()
                for _ in range(16):
                    if "auth.cautio.ai" in page.url or ("ind-1.cautio.ai" in page.url and "/login" not in page.url):
                        break
                    time.sleep(0.5)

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
                        page.wait_for_url("**/ind-1.cautio.ai/**", timeout=18000)
                    except Exception:
                        pass

        status = self.cautio_status()
        if status.get("connected"):
            status["status"] = "logged_in"
            if ConfigStore.HEADLESS and self._current_headless != ConfigStore.HEADLESS:
                self._relaunch(headless=True)
        return status

    def cautio_api(self, method: str, path: str, params: dict | None = None, body: dict | None = None) -> dict:
        """Calls https://ind-1.api.cautio.ai via the page's /api/auth/dpop-proof signer."""
        return self.cautio_api_batch([{"method": method, "path": path, "params": params or {}, "body": body}])[0]

    def cautio_api_batch(self, calls: list[dict]) -> list[dict]:
        """Executes a batch of Cautio API calls in parallel using batched DPoP proof signing."""
        if not calls:
            return []
        page = self.get_cautio_page(lightweight=True)
        if "ind-1.cautio.ai" not in page.url or "/login" in page.url:
            page.goto(f"{ConfigStore.MONITORING_URL}/api/auth/session", wait_until="domcontentloaded")
            time.sleep(0.3)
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

            const readBody = async (resp, item) => {
                if (resp.ok && item.htuUrl.endsWith('/snapshot') && resp.headers.get('content-type')?.startsWith('image/')) {
                    const blob = await resp.blob();
                    const image = await new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(reader.result);
                        reader.onerror = () => reject(reader.error);
                        reader.readAsDataURL(blob);
                    });
                    return { image };
                }
                const text = await resp.text();
                try { return JSON.parse(text); } catch { return { raw: text }; }
            };
            const fetchOne = async (item) => {
                const execSingle = async (useNonce = null) => {
                    const pr = await fetch('/api/auth/dpop-proof', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            requests: [{ method: item.method, url: item.htuUrl, ...(useNonce ? { nonce: useNonce } : {}) }]
                        })
                    });
                    if (!pr.ok) {
                        return { ok: false, status: pr.status, data: null, error: 'DPoP proof failed: HTTP ' + pr.status };
                    }
                    const pj = await pr.json();
                    const accessToken = pj.accessToken;
                    const proof = (pj.proofs || [])[0];
                    if (!accessToken || !proof) {
                        return { ok: false, status: 401, data: null, error: 'DPoP proof missing token' };
                    }
                    const headers = {
                        'Authorization': 'DPoP ' + accessToken,
                        'DPoP': proof,
                    };
                    if (item.body !== null && item.body !== undefined) {
                        headers['Content-Type'] = 'application/json';
                    }
                    const ctrl = new AbortController();
                    const timer = setTimeout(() => ctrl.abort(), 25000);
                    try {
                        const resp = await fetch(item.fullUrl, {
                            method: item.method,
                            cache: 'no-store',
                            headers,
                            body: item.body !== null && item.body !== undefined ? JSON.stringify(item.body) : undefined,
                            signal: ctrl.signal,
                        });
                        if (resp.status === 401 && !useNonce) {
                            const dpopNonce = resp.headers.get('dpop-nonce');
                            if (dpopNonce) {
                                return await execSingle(dpopNonce);
                            }
                        }
                        const parsed = await readBody(resp, item);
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
                            error: err?.name === 'AbortError' ? 'Cautio API request timed out' : (err?.message || String(err)),
                        };
                    } finally {
                        clearTimeout(timer);
                    }
                };
                return execSingle(null);
            };

            const results = [];
            for (let offset = 0; offset < prepared.length; offset += 15) {
                const chunk = prepared.slice(offset, offset + 15);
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
                    let res = null;
                    const ctrl = new AbortController();
                    const timer = setTimeout(() => ctrl.abort(), 25000);
                    try {
                        let resp = await fetch(item.fullUrl, {
                            method: item.method,
                            cache: 'no-store',
                            headers,
                            body: item.body !== null && item.body !== undefined ? JSON.stringify(item.body) : undefined,
                            signal: ctrl.signal,
                        });
                        if (resp.status === 401) {
                            const dpopNonce = resp.headers.get('dpop-nonce');
                            if (dpopNonce) {
                                res = await fetchOne(item);
                            }
                        }
                        if (!res) {
                            const parsed = await readBody(resp, item);
                            res = {
                                ok: resp.ok,
                                status: resp.status,
                                data: parsed,
                                error: resp.ok ? null : (parsed?.message || parsed?.error || `HTTP ${resp.status}`),
                            };
                        }
                    } catch (err) {
                        res = {
                            ok: false,
                            status: 0,
                            data: null,
                            error: err?.name === 'AbortError' ? 'Cautio API request timed out' : (err?.message || String(err)),
                        };
                    } finally {
                        clearTimeout(timer);
                    }
                    if (!res.ok && !item.htuUrl.endsWith('/snapshot') && (res.status === 0 || res.status === 401 || res.status === 429 || res.status >= 500)) {
                        await new Promise(r => setTimeout(r, 300));
                        res = await fetchOne(item);
                    }
                    return res;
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
        try:
            page.goto(target, wait_until="domcontentloaded")
            try:
                page.wait_for_selector("text=Vehicle Status", timeout=20000)
            except Exception:
                return {}
            info = self._wait_and_read_panel(page, timeout_ticks=25)
            return info.get("counts") or {}
        finally:
            self._park_cautio_idle(page)

    @staticmethod
    def _update_job(job: dict | None, **patch):
        if job is None:
            return
        job.update(patch)
        job["updated_at"] = time.time()

    def _capture_offline_side_panel(self, page: Page, clean_id: str, clean_mode: str, pill_counts: dict, snap_dir: str, ts: int) -> dict:
        meta = page.evaluate("""async ({ cleanMode }) => {
            const sleep = (ms) => new Promise(r => setTimeout(r, ms));
            const clr = Array.from(document.querySelectorAll('button')).find(b => /Clear(?:\\s+All)?\\s+Videos?/i.test((b.textContent || '').trim()));
            if (clr) { clr.click(); await sleep(350); }
            const findSideEl = () => {
                const searchInp = document.querySelector('input[placeholder*="Search for a vehicle" i]');
                if (searchInp) {
                    let el = searchInp.parentElement, best = null;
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
                let el = hdr ? hdr.parentElement : null, best = null;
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

    def _run_headless_snapshot_batch(self, page: Page, batch: list[dict], captured_map: dict, wait_ms: int = 18000, job: dict | None = None) -> list[dict]:
        """Opens one batch of cameras in headless Chromium, waits out spinners/Connecting, closes each loaded tile early, and returns failed items."""
        opened_targets = page.evaluate("""async ({ batch }) => {
            if (!window.__pwSnap) return [];
            return await window.__pwSnap.openBatch(batch);
        }""", {"batch": batch}) or []

        if not opened_targets:
            return list(batch)

        batch_done: dict[str, dict] = {}
        closed_cors_keys: set[str] = set()
        start_t = time.time()
        deadline_t = start_t + (wait_ms / 1000.0)

        while time.time() < deadline_t:
            if job and (job.get("cancelled") or job.get("stop_early")):
                break
            step_items = page.evaluate("""({ targets }) => {
                if (!window.__pwSnap) return [];
                return window.__pwSnap.pollStep(targets);
            }""", {"targets": opened_targets}) or []

            for item in step_items:
                key = item.get("key")
                if not key:
                    continue
                ticks = int(item.get("ticksLive") or 0)
                if item.get("dataUrl") and len(item["dataUrl"]) > 300:
                    raw_b64 = item["dataUrl"].split(",", 1)[-1]
                    try:
                        raw_bytes = base64.b64decode(raw_b64)
                    except Exception:
                        raw_bytes = b""
                    if raw_bytes:
                        batch_done[key] = {
                            "plate": item.get("plate") or "Vehicle",
                            "channel": item.get("channel") or "CAM",
                            "playback": item.get("playback"),
                            "raw_bytes": raw_bytes,
                            "ticksLive": ticks,
                        }
                elif item.get("needsCrop") and item.get("rect") and ticks >= 2 and key not in closed_cors_keys:
                    try:
                        shot_bytes = page.screenshot(clip=item["rect"], type="jpeg", quality=90)
                        if shot_bytes and len(shot_bytes) > 500:
                            batch_done[key] = {
                                "plate": item.get("plate") or "Vehicle",
                                "channel": item.get("channel") or "CAM",
                                "playback": item.get("playback"),
                                "raw_bytes": shot_bytes,
                                "ticksLive": ticks,
                            }
                            closed_cors_keys.add(key)
                            page.evaluate("""({ k }) => window.__pwSnap && window.__pwSnap.closeTileByKey(k)""", {"k": key})
                    except Exception:
                        pass

            if job and batch_done:
                loaded = len(captured_map.keys() | batch_done.keys())
                self._update_job(job, progress={
                    **job.get("progress", {}), "captured_count": loaded,
                    "message": f"Captured {loaded} live cameras…",
                })
            if len(batch_done) == len(opened_targets):
                break
            time.sleep(0.15)

        # Final pass if anything finished right at the deadline
        if len(batch_done) < len(opened_targets) and not (job and (job.get("cancelled") or job.get("stop_early"))):
            final_items = page.evaluate("""({ targets }) => {
                if (!window.__pwSnap) return [];
                return window.__pwSnap.pollStep(targets);
            }""", {"targets": opened_targets}) or []
            for item in final_items:
                key = item.get("key")
                if not key or key in batch_done:
                    continue
                if item.get("dataUrl") and len(item["dataUrl"]) > 300:
                    try:
                        raw_bytes = base64.b64decode(item["dataUrl"].split(",", 1)[-1])
                        if raw_bytes:
                            batch_done[key] = {
                                "plate": item.get("plate") or "Vehicle",
                                "channel": item.get("channel") or "CAM",
                                "playback": item.get("playback"),
                                "raw_bytes": raw_bytes,
                                "ticksLive": int(item.get("ticksLive") or 1),
                            }
                    except Exception:
                        pass
                elif item.get("needsCrop") and item.get("rect"):
                    try:
                        shot_bytes = page.screenshot(clip=item["rect"], type="jpeg", quality=90)
                        if shot_bytes and len(shot_bytes) > 500:
                            batch_done[key] = {
                                "plate": item.get("plate") or "Vehicle",
                                "channel": item.get("channel") or "CAM",
                                "playback": item.get("playback"),
                                "raw_bytes": shot_bytes,
                                "ticksLive": int(item.get("ticksLive") or 1),
                            }
                    except Exception:
                        pass

        page.evaluate("""async () => { if (window.__pwSnap) await window.__pwSnap.clearAndRestore(); }""")

        missing = []
        for k, val in batch_done.items():
            if k not in captured_map:
                captured_map[k] = val
        for t in batch:
            k = f"{t['plate']}__{t['channel']}"
            if k not in captured_map:
                missing.append(t)
        return missing

    def cautio_snapshot_view_capture(self, org_id: str, channel: str = "ADAS", max_vehicles: int = 9999, mode: str = "live", job: dict | None = None) -> dict:
        """Runs full Snapshot View workflow invisibly in headless Chromium: scans all active vehicles, waits for spinners/streams, closes loaded tiles early, retries failed cams LAST, and stitches a responsive grid."""
        page = self.get_cautio_page()
        clean_id = str(org_id or "").split(":")[0].strip()
        target = f"{ConfigStore.MONITORING_URL}/fleet-live-monitoring/live-tracking?orgs={clean_id}:0"
        snap_dir = os.path.join(CACHE_DIR, "snapshots", clean_id)
        os.makedirs(snap_dir, exist_ok=True)
        ts = int(time.time())
        clean_mode = (mode or "live").strip().lower()
        is_offline_mode = clean_mode in ("offline", "offline_list")
        preferred = (channel or "ADAS").strip().upper()
        if preferred in ("ALL", "ALL_CAMERAS", "ALL CAMERAS"):
            preferred = "ALL"
        raw_mv = str(max_vehicles if max_vehicles is not None else "all").strip().lower()
        limit_num = 9999 if raw_mv in ("all", "0", "") else max(1, int(raw_mv))

        try:
            self._update_job(job, progress={
                "phase": "opening",
                "captured_count": 0,
                "scanned_count": 0,
                "total_targets": 0,
                "message": "Loading Cautio Live Tracking in headless backend...",
            })
            page.set_viewport_size({"width": 1680, "height": 1400})
            page.goto(target, wait_until="domcontentloaded")
            if "/login" in page.url or "auth.cautio.ai" in page.url:
                return {"ok": False, "error": "Headless backend Cautio session expired — sign into Cautio in Connections."}
            try:
                page.wait_for_selector("text=Vehicle Status", timeout=20000)
            except Exception:
                return {"ok": False, "error": "Cautio Live Tracking did not load Vehicle Status panel."}

            ready_st = self._wait_and_read_panel(page, timeout_ticks=30)
            if not ready_st.get("ready"):
                return {
                    "ok": False,
                    "error": "Cautio Vehicle Status panel did not finish loading." if is_offline_mode else "Cautio Live Tracking did not finish loading vehicles.",
                }

            pill_counts = ready_st.get("counts") or {}
            all_num = pill_counts.get("all") or 0
            if all_num == 0:
                return {"ok": False, "reason": "no_vehicles", "counts": pill_counts, "error": "No vehicles linked in Cautio for this organisation."}

            if not is_offline_mode and not ready_st.get("hasActive"):
                run_n = pill_counts.get("running") or 0
                idle_n = pill_counts.get("idle") or 0
                stop_n = pill_counts.get("stopped") or 0
                if run_n == 0 and idle_n == 0 and stop_n == 0:
                    is_offline_mode = True
                    clean_mode = "offline"
                else:
                    return {"ok": False, "counts": pill_counts, "error": "Cautio Live Tracking has no active (In-trip/Idle) vehicles to stream."}

            time.sleep(0.35)
            if is_offline_mode:
                return self._capture_offline_side_panel(page, clean_id, clean_mode, pill_counts, snap_dir, ts)

            if job and job.get("cancelled"):
                return {"ok": False, "cancelled": True, "error": "Snapshot scan cancelled."}

            self._update_job(job, progress={
                "phase": "scanning",
                "captured_count": 0,
                "scanned_count": 0,
                "total_targets": 0,
                "message": "Scanning all active vehicles in headless Cautio backend...",
            })

            setup = page.evaluate("""async ({ preferred, limitNum }) => {
                const sleep = (ms) => new Promise(r => setTimeout(r, ms));
                const CAM_RE = /^(ADAS|DMS|Passenger|Rear|Cabin|Front|Back|Side|Left|Right|Cargo|Internal|External|Interior|Exterior|Dashcam|Ch\\s*\\d+|Cam\\s*\\d+)$/i;
                const NON_PLATE_RE = /^(ADAS|DMS|PASSENGER|REAR|CABIN|FRONT|BACK|SIDE|LEFT|RIGHT|CARGO|INTERNAL|EXTERNAL|INTERIOR|EXTERIOR|DASHCAM|ONLINE|OFFLINE|CONNECTING|LOADING|VEHICLE|VEHICLES|CAMERA|CAMERAS|VIDEO|VIDEOS|STATUS|RETRY|LIVE|CLEAR|FAILED|UNABLE)$/i;
                const normPlate = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

                const isElVisible = (el) => {
                    if (!el || !el.isConnected) return false;
                    const win = el.ownerDocument?.defaultView || window;
                    const st = win.getComputedStyle(el);
                    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.05) return false;
                    const r = getViewportRect(el);
                    return r.width > 1 && r.height > 1;
                };

                const getViewportRect = (el) => {
                    if (!el || typeof el.getBoundingClientRect !== 'function') {
                        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
                    }
                    const r = el.getBoundingClientRect();
                    let dx = 0, dy = 0;
                    try {
                        let curDoc = el.ownerDocument;
                        while (curDoc && curDoc !== document && curDoc.defaultView?.frameElement) {
                            const fr = curDoc.defaultView.frameElement.getBoundingClientRect();
                            dx += fr.left;
                            dy += fr.top;
                            curDoc = curDoc.defaultView.frameElement.ownerDocument;
                        }
                    } catch {}
                    return { left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy, width: r.width, height: r.height };
                };

                const querySelectorAllDeep = (root, selector) => {
                    const out = [];
                    const seen = new Set();
                    const visit = (node) => {
                        if (!node || typeof node.querySelectorAll !== 'function') return;
                        for (const el of node.querySelectorAll(selector)) {
                            if (!seen.has(el)) { seen.add(el); out.push(el); }
                        }
                        for (const el of node.querySelectorAll('*')) {
                            if (el.shadowRoot) visit(el.shadowRoot);
                            if (el.tagName === 'IFRAME') {
                                try { if (el.contentDocument) visit(el.contentDocument); } catch {}
                            }
                        }
                    };
                    visit(root || document);
                    return out;
                };

                const getPlayableMediaInRoot = (root, sideEl) => {
                    if (!root) return [];
                    const inSide = (el) => {
                        if (!sideEl) return false;
                        try { return sideEl.contains(el); } catch { return false; }
                    };
                    const vids = querySelectorAllDeep(root, 'video').filter(v => !inSide(v));
                    const cans = querySelectorAllDeep(root, 'canvas').filter(c => {
                        if (inSide(c)) return false;
                        if (c.closest && c.closest('.gm-style')) return false;
                        const r = getViewportRect(c);
                        return c.width >= 120 && c.height >= 75 && r.width >= 100 && r.height >= 60;
                    });
                    const media = [...vids, ...cans];
                    if (media.length > 0) return media;
                    return querySelectorAllDeep(root, 'img[src^="blob:"]').filter(img => {
                        if (inSide(img)) return false;
                        if (img.closest && img.closest('.gm-style')) return false;
                        const r = getViewportRect(img);
                        return img.complete && img.naturalWidth >= 160 && img.naturalHeight >= 90 && r.width >= 100 && r.height >= 60;
                    });
                };

                const findSideEl = () => {
                    const searchInp = document.querySelector('input[placeholder*="Search for a vehicle" i]');
                    if (searchInp) {
                        let el = searchInp.parentElement, best = null;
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
                    let el = hdr ? hdr.parentElement : null, best = null;
                    while (el && el !== document.body) {
                        const r = el.getBoundingClientRect();
                        const txt = el.innerText || '';
                        if (r.width >= 200 && r.width <= 580 && r.height >= 220 && /All\\s*\\d+/i.test(txt) && /Running\\s*\\d+/i.test(txt)) best = el;
                        else if (r.width > 580) break;
                        el = el.parentElement;
                    }
                    return best || (hdr ? hdr.closest('div[class]')?.parentElement : document.body);
                };

                const findScrollEl = (sideEl) => {
                    if (!sideEl) return null;
                    const cands = Array.from(sideEl.querySelectorAll('div')).filter(d => {
                        const st = getComputedStyle(d);
                        return (st.overflowY === 'auto' || st.overflowY === 'scroll' || d.scrollHeight > d.clientHeight + 24)
                            && d.clientHeight >= 150
                            && /In-trip|Idle since|Idling|Offline since|Stopped since|Network Unavailable/i.test(d.innerText || '');
                    });
                    cands.sort((a, b) => a.scrollHeight - b.scrollHeight);
                    return cands.length ? cands[cands.length - 1] : null;
                };

                const findClearBtn = () => Array.from(document.querySelectorAll('button, [role="button"]')).find(b => /Clear(?:\\s+All)?\\s+Videos?/i.test((b.textContent || '').trim())) || null;

                const findRightWorkspace = (sideEl) => {
                    const mapNode = document.querySelector('.gm-style, canvas[aria-label*="Map" i]');
                    let rightHost = null;
                    if (mapNode) {
                        let el = mapNode;
                        while (el && el !== document.body) {
                            if (sideEl && (el === sideEl || el.contains(sideEl))) break;
                            const r = el.getBoundingClientRect();
                            if (r.width >= 250 && r.height >= 200) rightHost = el;
                            el = el.parentElement;
                        }
                    }
                    return rightHost;
                };

                const findVidPane = () => {
                    const s = findSideEl();
                    const cb = findClearBtn();
                    if (!cb) {
                        const r = findRightWorkspace(s);
                        return (r && getPlayableMediaInRoot(r, s).length > 0) ? r : null;
                    }
                    let el = cb.parentElement;
                    for (let d = 0; d < 6 && el && el !== document.body; d++) {
                        if (getPlayableMediaInRoot(el, s).length > 0) return el;
                        const p = el.parentElement;
                        if (!p || p === document.body) break;
                        if (/Vehicle Status/i.test(p.innerText || '') || p.querySelector('.gm-style, canvas[aria-label*="Map" i]')) {
                            if (getPlayableMediaInRoot(el, s).length === 0 && getPlayableMediaInRoot(p, s).length > 0) return p;
                            break;
                        }
                        el = p;
                    }
                    const r = findRightWorkspace(s);
                    if (r && getPlayableMediaInRoot(r, s).length > 0) return r;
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
                const clearVideos = async () => {
                    const clr = findClearBtn();
                    if (!clr) return;
                    clr.click();
                    for (let w = 0; w < 12; w++) {
                        if (!findClearBtn() && querySelectorAllDeep(document, 'video').length === 0) break;
                        await sleep(100);
                    }
                };

                const findSingleTileRoot = (mediaEl, scope) => {
                    const sEl = findSideEl();
                    let cur = mediaEl.parentElement, chosen = null;
                    const mRect = getViewportRect(mediaEl);
                    while (cur && cur !== scope && cur !== document.body) {
                        if (Array.from(cur.querySelectorAll('button, [role="button"]')).some(b => /Clear(?:\\s+All)?\\s+Videos?/i.test(b.textContent || ''))) break;
                        const mc = getPlayableMediaInRoot(cur, sEl).length;
                        if (mc === 1) {
                            const r = getViewportRect(cur);
                            if (r.width >= Math.max(80, mRect.width - 10) && r.height >= Math.max(50, mRect.height - 10) && r.width < window.innerWidth * 0.96) {
                                chosen = cur;
                            }
                        } else if (mc > 1) break;
                        const closeBtns = Array.from(cur.querySelectorAll('button, [role="button"]')).filter(b => {
                            const txt = (b.textContent || '').trim();
                            const aria = (b.getAttribute?.('aria-label') || b.getAttribute?.('title') || '').trim();
                            return !/Clear/i.test(txt) && (txt === '✕' || txt === '×' || txt === 'X' || /close|remove/i.test(aria));
                        }).length;
                        if (closeBtns > 1) break;
                        const parent = cur.parentElement;
                        if (parent) {
                            const win = parent.ownerDocument?.defaultView || window;
                            const pst = win.getComputedStyle(parent);
                            if ((pst.display.includes('grid') || pst.display.includes('flex')) && parent.children.length >= 2) {
                                const sibHasOverlay = Array.from(parent.children).some(ch =>
                                    ch !== cur && (/Connecting|Reconnecting|Buffering|Loading|Offline|ADAS|DMS|Passenger|Rear|Cabin|Front|Ch\\s*\\d+/i.test(ch.innerText || '') || ch.querySelector('video, canvas, [class*="animate-spin"], button'))
                                );
                                if (sibHasOverlay) break;
                            }
                            const pr = getViewportRect(parent);
                            if (mRect.width > 40 && mRect.height > 40 && pr.width > mRect.width * 1.75 && pr.height > mRect.height * 1.75) break;
                        }
                        cur = parent;
                    }
                    return chosen || mediaEl.parentElement;
                };

                const hasVisibleStatusBlock = (tile) => {
                    if (!tile) return false;
                    // Inspect direct text too, e.g. a status with a nested icon or animated dots.
                    for (const el of [tile, ...tile.querySelectorAll("*")]) {
                        if (el.closest("button") || !isElVisible(el)) continue;
                        const txt = Array.from(el.childNodes)
                            .filter(node => node.nodeType === Node.TEXT_NODE)
                            .map(node => node.textContent).join(" ").trim();
                        if (/^(Connecting|Reconnecting|Buffering|Loading\\s*(?:stream|video)?|Stream\\s*(?:unavailable|offline|failed)|Failed\\s*to\\s*load|Unable\\s*to\\s*(?:load|connect)|Camera\\s*offline|Device\\s*offline)\\b/i.test(txt)) {
                            return true;
                        }
                    }
                    // A camera badge or watermark SVG can remain visible throughout playback.
                    const loader = '[class*="animate-spin"], [class*="spinner" i], [class~="loader" i], svg[class*="loader" i], [role="progressbar"], [aria-label*="loading" i]';
                    for (const sp of tile.querySelectorAll(loader + ', svg')) {
                        if (sp.closest('button, [role="button"], a') || !isElVisible(sp)) continue;
                        const win = sp.ownerDocument?.defaultView || window;
                        const animName = win.getComputedStyle(sp).animationName || '';
                        if (!sp.matches(loader) && !sp.querySelector?.('animateTransform, animate') &&
                                !/spin|load|rotat/i.test(animName)) continue;
                        const r = getViewportRect(sp);
                        if (r.width >= 16 && r.height >= 16) return true;
                    }
                    return false;
                };

                const closeSingleTile = (tile) => {
                    if (!tile || !tile.isConnected) return false;
                    const btns = Array.from(tile.querySelectorAll('button, [role="button"], span')).filter(b => !/Clear/i.test(b.textContent || ''));
                    const explicitX = btns.find(b => {
                        const txt = (b.textContent || '').trim();
                        const aria = (b.getAttribute?.('aria-label') || b.getAttribute?.('title') || '').trim();
                        return txt === '✕' || txt === '×' || txt === 'X' || /close|remove/i.test(aria);
                    });
                    if (explicitX) { try { explicitX.click(); return true; } catch {} }
                    const tileRect = getViewportRect(tile);
                    const cornerIconBtn = btns.find(b => {
                        if (b.tagName !== 'BUTTON' || (b.textContent || '').trim() !== '' || !b.querySelector('svg')) return false;
                        const r = getViewportRect(b);
                        return tileRect.width > 0 && (r.top - tileRect.top < 48) && (tileRect.right - r.right < 56);
                    });
                    if (cornerIconBtn) { try { cornerIconBtn.click(); return true; } catch {} }
                    return false;
                };

                const isCanvasNonBlank = (canvas) => {
                    try {
                        const ctx = canvas.getContext('2d', { willReadFrequently: true });
                        if (!ctx) return true;
                        const w = canvas.width, h = canvas.height;
                        const xs = [0.2, 0.5, 0.8].map(f => Math.max(0, Math.min(w - 1, Math.floor(w * f))));
                        const ys = [0.2, 0.5, 0.8].map(f => Math.max(0, Math.min(h - 1, Math.floor(h * f))));
                        for (const x of xs) {
                            for (const y of ys) {
                                const d = ctx.getImageData(x, y, 1, 1).data;
                                if (Math.max(d[0], d[1], d[2]) > 6) return true;
                            }
                        }
                        return false;
                    } catch { return true; }
                };

                const extractCardPlate = (cardText) => {
                    const lines = String(cardText || '').split(/\\r?\\n/).map(l => l.trim()).filter(Boolean);
                    for (const rawLine of lines) {
                        if (CAM_RE.test(rawLine)) continue;
                        if (/^(In-trip|Idle(?:\\s+since)?|Idling|Stopped(?:\\s+since)?|Offline(?:\\s+since)?|Network\\s+Unavailable)\\b/i.test(rawLine)) continue;
                        if (/^\\d+(?:\\.\\d+)?\\s*km\\/h/i.test(rawLine) || /^\\d+\\s*[smhd]\\s*ago$/i.test(rawLine)) continue;
                        const cleaned = rawLine.replace(/\\s+(In-trip|Idle\\b|Stopped\\b|Offline\\b|Running\\b).*$/i, '').trim();
                        if (!cleaned) continue;
                        if (/^[A-Z]{2}\\s+\\d{1,2}\\s+[A-Z]{1,3}\\s+\\d{1,4}$/i.test(cleaned)) return cleaned.replace(/\\s+/g, ' ');
                        const firstTok = cleaned.split(/\\s+/)[0];
                        if (firstTok && normPlate(firstTok).length >= 5) return firstTok;
                        if (normPlate(cleaned).length >= 4) return cleaned.slice(0, 24);
                    }
                    return ((cardText || '').split('\\n').find(Boolean) || '').trim().split(/\\s+/)[0] || 'Vehicle';
                };

                const collectVisibleActive = (sideEl) => {
                    if (!sideEl) return [];
                    const pills = Array.from(sideEl.querySelectorAll('button, span')).filter(b => CAM_RE.test((b.textContent || '').trim()));
                    const cardSet = new Set();
                    for (const pill of pills) {
                        let cur = pill.parentElement, best = null;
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
                        const plate = extractCardPlate(t);
                        out.push({ card, plate, isRunning, pills: cp });
                    }
                    return out;
                };

                const scanAllActiveCards = async () => {
                    const sideEl = findSideEl();
                    const scrollEl = findScrollEl(sideEl);
                    const map = new Map();
                    const grab = () => {
                        for (const c of collectVisibleActive(sideEl)) {
                            const key = normPlate(c.plate) || c.plate;
                            if (!map.has(key)) map.set(key, c);
                        }
                    };
                    if (scrollEl) scrollEl.scrollTop = 0;
                    await sleep(160);
                    grab();
                    if (scrollEl) {
                        const maxSc = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
                        const step = Math.max(160, Math.round(scrollEl.clientHeight * 0.72));
                        for (let pos = step; pos <= maxSc + step; pos += step) {
                            scrollEl.scrollTop = Math.min(pos, maxSc);
                            await sleep(170);
                            grab();
                            if (pos >= maxSc) break;
                        }
                        scrollEl.scrollTop = 0;
                        await sleep(100);
                    }
                    return Array.from(map.values()).sort((a, b) => (a.isRunning === b.isRunning ? 0 : a.isRunning ? -1 : 1));
                };

                await clearVideos();
                const allCandidates = await scanAllActiveCards();
                const knownPlates = new Map();
                for (const c of allCandidates) {
                    const nk = normPlate(c.plate);
                    if (nk) knownPlates.set(nk, c.plate);
                }

                const buildTargets = (allowFallback) => {
                    const list = [];
                    let vc = 0;
                    for (const item of allCandidates) {
                        if (vc >= limitNum) break;
                        const u = new Map();
                        for (const p of item.pills) {
                            const ch = (p.textContent || '').trim().toUpperCase();
                            if (!u.has(ch)) u.set(ch, p);
                        }
                        if (!u.size) continue;
                        if (preferred === 'ALL') {
                            vc++;
                            for (const [chName] of u.entries()) list.push({ plate: item.plate, channel: chName, isRunning: item.isRunning });
                        } else {
                            let tb = u.get(preferred) || (u.size === 1 ? Array.from(u.values())[0] : null);
                            if (!tb && allowFallback) tb = Array.from(u.values())[0];
                            if (tb) {
                                vc++;
                                list.push({ plate: item.plate, channel: (tb.textContent || '').trim().toUpperCase(), isRunning: item.isRunning });
                            }
                        }
                    }
                    return list;
                };

                let targets = buildTargets(false);
                if (!targets.length && allCandidates.length) targets = buildTargets(true);

                const computeSideCrop = (sEl) => {
                    const rb = sEl ? sEl.getBoundingClientRect() : null;
                    if (!rb || rb.width <= 120 || rb.width > 620) return null;
                    const cards = Array.from(sEl.querySelectorAll('div')).filter(d => {
                        const r = d.getBoundingClientRect();
                        const t = d.innerText || '';
                        return r.width >= 160 && r.height >= 55 && r.height <= 260
                            && /Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable/i.test(t)
                            && (t.match(/(Offline since|Stopped since|In-trip|Idle since|Idling|Network Unavailable)/gi) || []).length === 1;
                    });
                    let maxBottom = 0;
                    for (const c of cards) {
                        const cr = c.getBoundingClientRect();
                        if (cr.top < window.innerHeight && cr.bottom > maxBottom) maxBottom = Math.min(cr.bottom, rb.bottom);
                    }
                    let maxRight = rb.right;
                    for (const p of sEl.querySelectorAll('button, span')) {
                        const pr = p.getBoundingClientRect();
                        if (pr.width > 0 && pr.right <= rb.right + 42 && pr.right > maxRight) {
                            maxRight = pr.right;
                        }
                    }
                    const x = Math.max(0, Math.round(rb.left - 4));
                    const y = Math.max(0, Math.round(rb.top - 4));
                    const width = Math.min(window.innerWidth - x, Math.round((maxRight - x) + 10));
                    const tightBottom = maxBottom ? Math.min(rb.bottom + 4, maxBottom + 16) : rb.bottom + 4;
                    const bottom = Math.min(window.innerHeight, Math.max(y + 180, Math.round(tightBottom)));
                    return { x, y, width, height: bottom - y };
                };

                const sideEl = findSideEl();
                const sideCrop = computeSideCrop(sideEl);

                const grabTrackFrameDataUrl = async (track) => {
                    if (typeof ImageCapture === 'undefined' || !track || track.readyState !== 'live' || !track.enabled) return '';
                    let bmp = null;
                    try {
                        const ic = new ImageCapture(track);
                        bmp = await Promise.race([ic.grabFrame(), sleep(1200).then(() => null)]);
                        if (!bmp || bmp.width <= 0 || bmp.height <= 0) return '';
                        const c = document.createElement('canvas');
                        c.width = bmp.width;
                        c.height = bmp.height;
                        c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, c.width, c.height);
                        if (!isCanvasNonBlank(c)) return '';
                        return c.toDataURL('image/jpeg', 0.90);
                    } catch {
                        return '';
                    } finally {
                        try { if (bmp && typeof bmp.close === 'function') bmp.close(); } catch {}
                    }
                };

                window.__pwSnap = {
                    _ticks: new Map(),
                    _tilesByKey: new Map(),
                    _closedKeys: new Set(),
                    _expanded: false,
                    _diag: { clicked: 0, mediaFound: 0, readyVideosFound: 0, liveTracksFound: 0, connectingBlocked: 0, blankFramesSkipped: 0 },
                    getDiag: () => ({ ...window.__pwSnap._diag }),
                    openBatch: async (batchList) => {
                        await clearVideos();
                        restoreSt();
                        window.__pwSnap._ticks.clear();
                        window.__pwSnap._tilesByKey.clear();
                        window.__pwSnap._closedKeys.clear();
                        window.__pwSnap._expanded = false;
                        window.__pwSnap._diag = { clicked: 0, mediaFound: 0, readyVideosFound: 0, liveTracksFound: 0, connectingBlocked: 0, blankFramesSkipped: 0 };
                        const sEl = findSideEl();
                        const scEl = findScrollEl(sEl);
                        const fresh = collectVisibleActive(sEl);
                        const opened = [];
                        for (const item of batchList) {
                            // A channel selection can replace the card or its controls.
                            const wantedPlate = normPlate(item.plate);
                            const pickFrom = (list) => {
                                const co = (list || []).find(c => c.card?.isConnected && normPlate(c.plate) === wantedPlate);
                                if (!co) return null;
                                const b = co.pills.find(p => p.isConnected && (p.textContent || '').trim().toUpperCase() === item.channel)
                                    || Array.from(co.card.querySelectorAll('button, span'))
                                        .find(p => p.isConnected && (p.textContent || '').trim().toUpperCase() === item.channel);
                                return b ? { cardObj: co, btn: b } : null;
                            };
                            let found = pickFrom(fresh) || pickFrom(collectVisibleActive(sEl?.isConnected ? sEl : findSideEl()));
                            if (!found && scEl) {
                                const maxSc = Math.max(0, scEl.scrollHeight - scEl.clientHeight);
                                const step = Math.max(140, Math.round(scEl.clientHeight * 0.65));
                                for (let pos = 0; pos <= maxSc + step; pos += step) {
                                    scEl.scrollTop = Math.min(pos, maxSc);
                                    await sleep(120);
                                    found = pickFrom(collectVisibleActive(sEl?.isConnected ? sEl : findSideEl()));
                                    if (found || pos >= maxSc) break;
                                }
                            }
                            if (found) {
                                try {
                                    found.cardObj.card.scrollIntoView({ block: 'center' });
                                    found.btn.click();
                                    opened.push({ plate: found.cardObj.plate, channel: item.channel, isRunning: found.cardObj.isRunning });
                                } catch {}
                                await window.scheduler?.yield?.();
                            }
                        }
                        window.__pwSnap._diag.clicked = opened.length;
                        if (scEl) scEl.scrollTop = 0;
                        if (findVidPane()) {
                            expandPane();
                            window.__pwSnap._expanded = true;
                        }
                        return opened;
                    },
                    pollStep: async (activeTargets) => {
                        const sEl = findSideEl();
                        let scope = findVidPane() || findRightWorkspace(sEl) || document.body;
                        if (findVidPane() && !window.__pwSnap._expanded) {
                            expandPane();
                            window.__pwSnap._expanded = true;
                        }
                        let mediaEls = getPlayableMediaInRoot(scope, sEl);
                        if (!mediaEls.length && scope !== document.body) {
                            const fbScope = findRightWorkspace(sEl) || document.body;
                            const fbMedia = getPlayableMediaInRoot(fbScope, sEl);
                            if (fbMedia.length) {
                                scope = fbScope;
                                mediaEls = fbMedia;
                            }
                        }
                        window.__pwSnap._diag.mediaFound = Math.max(window.__pwSnap._diag.mediaFound, mediaEls.length);
                        const out = [];
                        let readyCnt = 0, trackCnt = 0, blockedCnt = 0;
                        for (let idx = 0; idx < mediaEls.length; idx++) {
                            const media = mediaEls[idx];
                            if (!media || !media.isConnected) continue;
                            if (!isElVisible(media) && !(media.tagName === 'VIDEO' && media.srcObject?.getVideoTracks?.().length)) continue;
                            let hasVideoDims = true;
                            let liveTrack = null;
                            if (media.tagName === 'VIDEO') {
                                if (media.paused && !media.ended && (media.srcObject || media.currentSrc || media.src)) {
                                    try { media.muted = true; media.play().catch(() => {}); } catch {}
                                }
                                hasVideoDims = media.readyState >= 2 && media.videoWidth > 0 && media.videoHeight > 0;
                                if (hasVideoDims) readyCnt++;
                                const tracks = media.srcObject && typeof media.srcObject.getVideoTracks === 'function' ? media.srcObject.getVideoTracks() : [];
                                liveTrack = tracks.find(t => t && t.readyState === 'live' && t.enabled) || null;
                                if (liveTrack) trackCnt++;
                                if (!hasVideoDims && !liveTrack) continue;
                            } else if (media.tagName === 'CANVAS' && (media.width < 120 || media.height < 75)) {
                                continue;
                            } else if (media.tagName === 'IMG' && (!media.complete || media.naturalWidth < 160 || media.naturalHeight < 90)) {
                                continue;
                            }
                            const tile = findSingleTileRoot(media, scope);
                            if (hasVisibleStatusBlock(tile)) { blockedCnt++; continue; }

                            const rawTxt = (tile?.innerText || '').replace(/\\s+/g, ' ').trim();
                            const fb = activeTargets[idx] || activeTargets[0] || { plate: `Vehicle ${idx + 1}`, channel: preferred };
                            const chM = rawTxt.match(/\\b(ADAS|DMS|Passenger|Rear|Cabin|Front|Back|Side|Left|Right|Cargo|Ch\\s*\\d+)\\b/i);
                            const ch = chM ? chM[1].toUpperCase() : fb.channel;
                            const toks = rawTxt.split(/\\s+/);
                            let plate = '';
                            for (const tok of toks) {
                                const nk = normPlate(tok);
                                if (nk && knownPlates.has(nk)) { plate = knownPlates.get(nk); break; }
                            }
                            if (!plate) {
                                const rawNorm = normPlate(rawTxt);
                                for (const [nk, origPlate] of knownPlates.entries()) {
                                    if (nk.length >= 5 && rawNorm.includes(nk)) { plate = origPlate; break; }
                                }
                            }
                            if (!plate) {
                                const cands = toks.map(x => x.replace(/[^A-Za-z0-9-]/g, '')).filter(x => {
                                    const nk = normPlate(x);
                                    return nk.length >= 5 && nk.length <= 14 && !NON_PLATE_RE.test(nk);
                                });
                                plate = cands[0] || fb.plate;
                            }
                            const key = `${plate}__${ch}`;
                            if (!activeTargets.some(t => t.plate === plate && t.channel === ch)) continue;
                            window.__pwSnap._tilesByKey.set(key, tile);

                            let rBox = getViewportRect(media);
                            if (rBox.width >= 80 && rBox.height >= 50 && (rBox.bottom <= 20 || rBox.top >= window.innerHeight - 20)) {
                                try { media.scrollIntoView({ block: 'nearest' }); rBox = getViewportRect(media); } catch {}
                            }
                            const rx = Math.max(0, Math.round(rBox.left));
                            const ry = Math.max(0, Math.round(rBox.top));
                            const rw = Math.min(window.innerWidth, Math.round(rBox.right)) - rx;
                            const rh = Math.min(window.innerHeight, Math.round(rBox.bottom)) - ry;
                            const rect = (rw >= 60 && rh >= 40) ? { x: rx, y: ry, width: rw, height: rh } : null;

                            let dataUrl = '';
                            let tainted = false;
                            let blankCanvas = false;
                            if (media.tagName !== 'VIDEO' || hasVideoDims) {
                                try {
                                    const c = document.createElement('canvas');
                                    c.width = media.tagName === 'VIDEO' ? media.videoWidth : (media.tagName === 'IMG' ? media.naturalWidth : media.width);
                                    c.height = media.tagName === 'VIDEO' ? media.videoHeight : (media.tagName === 'IMG' ? media.naturalHeight : media.height);
                                    c.getContext('2d', { willReadFrequently: true }).drawImage(media, 0, 0, c.width, c.height);
                                    if (!isCanvasNonBlank(c)) blankCanvas = true;
                                    else dataUrl = c.toDataURL('image/jpeg', 0.90);
                                } catch { tainted = true; }
                            }
                            if (!dataUrl && liveTrack) {
                                dataUrl = await grabTrackFrameDataUrl(liveTrack);
                            }
                            if (blankCanvas && !dataUrl) {
                                window.__pwSnap._diag.blankFramesSkipped++;
                                continue;
                            }
                            const canUseCrop = !!rect && tainted;
                            if ((dataUrl && dataUrl.length > 500) || canUseCrop) {
                                const ticks = (window.__pwSnap._ticks.get(key) || 0) + 1;
                                window.__pwSnap._ticks.set(key, ticks);
                                const playback = media.tagName === 'VIDEO' ? {
                                    currentTime: Number.isFinite(media.currentTime) ? media.currentTime : null,
                                    duration: Number.isFinite(media.duration) ? media.duration : null,
                                    muted: media.muted || media.volume === 0,
                                } : null;
                                out.push({ key, plate, channel: ch, dataUrl: dataUrl || '', needsCrop: !dataUrl && canUseCrop, rect, ticksLive: ticks, playback });
                                if (ticks >= 2 && dataUrl && !window.__pwSnap._closedKeys.has(key)) {
                                    window.__pwSnap._closedKeys.add(key);
                                    closeSingleTile(tile);
                                }
                            }
                        }
                        window.__pwSnap._diag.readyVideosFound = Math.max(window.__pwSnap._diag.readyVideosFound, readyCnt);
                        window.__pwSnap._diag.liveTracksFound = Math.max(window.__pwSnap._diag.liveTracksFound, trackCnt);
                        window.__pwSnap._diag.connectingBlocked = blockedCnt;
                        return out;
                    },
                    closeTileByKey: (key) => {
                        const tile = window.__pwSnap._tilesByKey.get(key);
                        if (tile && !window.__pwSnap._closedKeys.has(key)) {
                            window.__pwSnap._closedKeys.add(key);
                            return closeSingleTile(tile);
                        }
                        return false;
                    },
                    clearAndRestore: async () => {
                        await clearVideos();
                        restoreSt();
                    },
                    highlightCaptured: (capturedList) => {
                        const sEl = findSideEl();
                        const scEl = findScrollEl(sEl);
                        if (!sEl) return null;
                        const activeSet = new Set((capturedList || []).map(x => `${normPlate(x.plate)}__${String(x.channel || '').toUpperCase()}`));
                        for (const c of collectVisibleActive(sEl)) {
                            for (const p of c.pills) {
                                const ch = (p.textContent || '').trim().toUpperCase();
                                if (activeSet.has(`${normPlate(c.plate)}__${ch}`)) {
                                    p.style.backgroundColor = '#111315';
                                    p.style.color = '#ffffff';
                                    p.style.borderColor = '#111315';
                                }
                            }
                        }
                        if (scEl) scEl.scrollTop = 0;
                        window.scrollTo(0, 0);
                        return computeSideCrop(sEl);
                    },
                };
                return { ok: true, targets, sideCrop };
            }""", {"preferred": preferred, "limitNum": limit_num})

            targets = setup.get("targets") or []
            if not targets:
                return {"ok": False, "error": f"No active Running/Idle vehicles have '{preferred}' cameras available."}

            side_crop = setup.get("sideCrop")
            side_file = f"side_panel_{ts}.png"
            side_path = os.path.join(snap_dir, side_file)
            if side_crop:
                try:
                    page.screenshot(path=side_path, clip=side_crop)
                except Exception:
                    side_path = ""
            else:
                side_path = ""

            total_targets = len(targets)
            pending_fresh = list(targets)
            retry_last_queue: list[dict] = []
            captured_map: dict[str, dict] = {}
            batch_num = 0

            # Phase 1: Progressive batches of 4 with 18s patient wait, close loaded early, defer failed to LAST
            while pending_fresh and not (job and (job.get("cancelled") or job.get("stop_early"))):
                batch_num += 1
                batch = pending_fresh[:4]
                del pending_fresh[:4]
                checked_count = total_targets - len(pending_fresh)
                self._update_job(job, progress={
                    "phase": "capturing",
                    "batch_num": batch_num,
                    "captured_count": len(captured_map),
                    "scanned_count": checked_count,
                    "total_targets": total_targets,
                    "message": f"Batch {batch_num}: Waiting up to 18s for {len(batch)} camera(s) ({len(captured_map)} captured, {checked_count}/{total_targets})...",
                })
                failed = self._run_headless_snapshot_batch(page, batch, captured_map, wait_ms=18000, job=job)
                retry_last_queue.extend(failed)
                self._update_job(job, progress={
                    "phase": "capturing",
                    "batch_num": batch_num,
                    "captured_count": len(captured_map),
                    "scanned_count": total_targets - len(pending_fresh),
                    "total_targets": total_targets,
                    "message": f"Captured {len(captured_map)} camera(s) ({total_targets - len(pending_fresh)}/{total_targets} checked, {len(retry_last_queue)} queued for last retry)...",
                })

            # Phase 2: Reopen failed cameras LAST in pairs of 2 with 16s wait each
            while retry_last_queue and not (job and (job.get("cancelled") or job.get("stop_early"))):
                batch_num += 1
                batch = retry_last_queue[:2]
                del retry_last_queue[:2]
                self._update_job(job, progress={
                    "phase": "retrying_last",
                    "batch_num": batch_num,
                    "captured_count": len(captured_map),
                    "scanned_count": total_targets,
                    "total_targets": total_targets,
                    "message": f"Final Retry ({len(retry_last_queue) + len(batch)} left): Reopening {', '.join(f'{b['plate']} {b['channel']}' for b in batch)}...",
                })
                self._run_headless_snapshot_batch(page, batch, captured_map, wait_ms=16000, job=job)

            if job and job.get("cancelled"):
                page.evaluate("""async () => { if (window.__pwSnap) await window.__pwSnap.clearAndRestore(); }""")
                return {"ok": False, "cancelled": True, "error": "Snapshot scan cancelled."}

            ordered_frames = []
            seen_keys = set()
            for t in targets:
                k = f"{t['plate']}__{t['channel']}"
                if k in captured_map and k not in seen_keys:
                    seen_keys.add(k)
                    ordered_frames.append(captured_map[k])
            for k, fr in captured_map.items():
                if k not in seen_keys:
                    seen_keys.add(k)
                    ordered_frames.append(fr)

            if not ordered_frames:
                diag = page.evaluate("""() => window.__pwSnap ? window.__pwSnap.getDiag() : {}""") or {}
                clicked = int(diag.get("clicked") or 0)
                media_found = int(diag.get("mediaFound") or 0)
                ready_vids = int(diag.get("readyVideosFound") or 0)
                live_tracks = int(diag.get("liveTracksFound") or 0)
                conn_blocked = int(diag.get("connectingBlocked") or 0)
                blank_skipped = int(diag.get("blankFramesSkipped") or 0)
                if clicked == 0:
                    err_msg = f"Could not open camera controls in Cautio Vehicle Status list (0/{total_targets} clicked)."
                elif media_found == 0 and conn_blocked > 0:
                    err_msg = f"Blocked: 0/{total_targets} camera(s) came online — all streams stayed Connecting."
                elif media_found == 0:
                    err_msg = f"No video/canvas player mounted for {total_targets} camera(s). Check playback in Cautio Live Tracking and retry."
                elif conn_blocked > 0 and ready_vids == 0 and live_tracks == 0:
                    err_msg = f"Blocked: 0/{total_targets} camera(s) came online — all streams stayed Connecting."
                elif ready_vids == 0 and live_tracks == 0:
                    err_msg = f"Opened {media_found} player(s) for {total_targets} camera(s), but video streams stalled before decoding."
                elif blank_skipped > 0:
                    err_msg = f"Opened {media_found} player(s) for {total_targets} camera(s), but only blank frames were painted."
                else:
                    err_msg = f"No live frames captured from {total_targets} camera(s). Check playback in Cautio Live Tracking and retry."
                return {
                    "ok": False,
                    "reason": "no_live_frames",
                    "diag": diag,
                    "error": err_msg,
                }

            hi_crop = page.evaluate("""({ frames }) => {
                return window.__pwSnap ? window.__pwSnap.highlightCaptured(frames) : null;
            }""", {"frames": [{"plate": f["plate"], "channel": f["channel"]} for f in ordered_frames]})
            time.sleep(0.15)
            if hi_crop or side_crop:
                try:
                    side_path = os.path.join(snap_dir, side_file)
                    page.screenshot(path=side_path, clip=hi_crop or side_crop)
                except Exception:
                    pass
            page.evaluate("""async () => { if (window.__pwSnap) await window.__pwSnap.clearAndRestore(); }""")

            items = []
            for idx, fr in enumerate(ordered_frames):
                plate = fr.get("plate") or f"Vehicle {idx + 1}"
                ch_name = fr.get("channel") or preferred
                raw_bytes = fr.get("raw_bytes") or b""
                if not raw_bytes:
                    continue
                fname = f"{plate}_{ch_name}_{ts}_{idx + 1}.jpg"
                fpath = os.path.join(snap_dir, fname)
                with open(fpath, "wb") as f:
                    f.write(raw_bytes)
                items.append({
                    "id": f"feed_{idx + 1}_{plate}_{ch_name}",
                    "vehicle_number": plate,
                    "channel": ch_name,
                    "image_url": f"/cache/snapshots/{clean_id}/{fname}",
                    "local_path": fpath,
                    "raw_bytes": raw_bytes,
                    "playback": fr.get("playback"),
                    "captured_at": time.strftime("%H:%M:%S"),
                })

            self._update_job(job, progress={
                "phase": "stitching",
                "captured_count": len(items),
                "scanned_count": total_targets,
                "total_targets": total_targets,
                "message": f"Stitching {len(items)} live camera(s) into Snapshot View...",
            })
            full_file = f"snapshot_view_{ts}.png"
            full_path = os.path.join(snap_dir, full_file)
            build_cautio_composite_png(side_path or None, items, pill_counts, preferred, full_path)

            clean_items = [{k: v for k, v in it.items() if k != "raw_bytes"} for it in items]
            loaded_count = len(clean_items)
            log.info(f"Headless Snapshot View stitched for {clean_id} (ch={preferred}): {loaded_count}/{total_targets} live ({full_file})")
            return {
                "ok": True,
                "source": "live_snapshot_view",
                "counts": pill_counts,
                "side_panel_image": f"/cache/snapshots/{clean_id}/{side_file}" if side_path and os.path.exists(side_path) else "",
                "composite": {
                    "mode": "live",
                    "image_url": f"/cache/snapshots/{clean_id}/{full_file}",
                    "local_path": full_path,
                    "captured_at": time.strftime("%H:%M:%S"),
                    "loaded_count": loaded_count,
                    "total_opened": loaded_count,
                    "attempted_count": total_targets,
                    "has_connecting": False,
                    "channel": preferred,
                    "counts": pill_counts,
                },
                "items": clean_items,
            }
        finally:
            try:
                page.set_viewport_size({"width": 1440, "height": 900})
            except Exception:
                pass
            self._park_cautio_idle(page)

    # ---- WhatsApp Web Integration ----

    def wa_status(self) -> dict:
        if not self._context or self._wa_page is None or self._wa_page.is_closed():
            return {"connected": False, "state": "browser_not_started"}
        try:
            page = self._wa_page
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
