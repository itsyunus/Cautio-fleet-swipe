"""Exercise production gallery entry points with local fixtures and no live services."""

import os
from pathlib import Path
import unittest
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright


WEB = Path(__file__).resolve().parents[1] / "web"


class GalleryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
        cls.addClassCleanup(cls.browser.close)

    def open_workspace(self, width, height, dark=False):
        page = self.browser.new_page(viewport={"width": width, "height": height},
                                     has_touch=True, color_scheme="dark" if dark else "light")
        self.addCleanup(page.close)
        page.set_default_timeout(4000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        self.addCleanup(self.assertEqual, errors, [])

        def route_local(route):
            url = urlparse(route.request.url)
            if url.netloc != "fleet.invalid":
                return route.abort()
            if url.path == "/":
                return route.fulfill(path=WEB / "index.html")
            if not url.path.startswith("/static/"):
                return route.abort()
            path = WEB / Path(url.path).name
            if path.name == "app.js":
                return route.fulfill(content_type="text/javascript", body=path.read_text().removesuffix("boot();\n"))
            route.fulfill(path=path)

        page.route("**/*", route_local)
        page.goto("https://fleet.invalid/")
        page.evaluate("""() => {
            state.auth.unlocked = true;
            syncAuthUI();
            state.slot = 14;
            state.clients = [{client:"Other client"}, {client:"Test Fleet", vehicleCount:3}];
            state.clientSearch = "test";
            state.settings.dry_run = true;
            window.calls = [];
            window.api = async (url, opts) => {
                calls.push(url.split("?")[0]);
                if (url.startsWith("/api/client/overview?")) return {
                    live_status:{live:3, total:3, running:2, idle:1, stopped:0, offline:0, low_network:0, vehicles:[]},
                    mapping:{}, alerts:[{id:"A"}]
                };
                if (url === "/api/client/snapshots/start") {
                    window.capturedClient = JSON.parse(opts.body).client;
                    return {job_id:"test"};
                }
                if (url.startsWith("/api/client/snapshots/status?")) {
                    const url="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#264659"/></svg>');
                    const items=Array.from({length:window.frameCount || 3}, (_,i)=>({
                        vehicle_number:"TEST-123456-"+i, channel:"ADAS", captured_at:"11:00 AM", image_url:url
                    }));
                    return {items, status:"done", composite:{image_url:url, loaded_count:items.length, total_opened:items.length}};
                }
                throw Error("Unexpected request " + url);
            };
            renderTopControls();
            renderClientList();
        }""")
        return page

    def test_dashboard_capture_and_card_navigation(self):
        page = self.open_workspace(1440, 810)
        page.click("#home-gallery")
        page.wait_for_selector("#camera-gallery[open]")
        self.assertEqual(page.evaluate("capturedClient"), "Test Fleet")
        self.assertEqual(page.inner_text("#gallery-client"), "Test Fleet")
        self.assertEqual(page.inner_text("#gallery-position"), "1 / 3")
        page.keyboard.press("ArrowLeft")
        self.assertEqual(page.inner_text("#gallery-position"), "3 / 3")
        page.click("#gallery-expand")
        self.assertTrue(page.is_hidden("#gallery-thumbs"))
        page.keyboard.press("Escape")
        page.locator(".snap-open").nth(1).click()
        self.assertEqual(page.inner_text("#gallery-position"), "2 / 3")
        page.click("#gallery-close")
        page.evaluate("state.snapshots=state.snapshots.slice(0,1);renderSnapshotGrid()")
        page.click("#open-gallery")
        self.assertTrue(page.is_hidden("#gallery-next"))
        page.evaluate("state.auth.unlocked=false;syncAuthUI()")
        page.wait_for_selector("#camera-gallery", state="hidden")
        page.wait_for_function("!document.querySelector('#gallery-image').hasAttribute('src')")
        self.assertEqual(page.evaluate("calls"), ["/api/client/overview", "/api/client/snapshots/start",
                                                   "/api/client/snapshots/status"])

    def test_mobile_gallery_wraps_and_swipes_through_fifty_cameras(self):
        page = self.open_workspace(360, 780, dark=True)
        page.evaluate("window.frameCount=50")
        page.click("#home-gallery")
        page.wait_for_selector("#camera-gallery[open]")
        self.assertTrue(page.locator("#camera-gallery").evaluate("el => el.scrollWidth <= el.clientWidth"))
        page.click("#gallery-previous")
        self.assertEqual(page.inner_text("#gallery-position"), "50 / 50")
        page.locator("#gallery-image").evaluate("""img=>{
            const touch=x=>new Touch({identifier:1,target:img,clientX:x,clientY:50});
            img.dispatchEvent(new TouchEvent("touchstart",{touches:[touch(260)]}));
            img.dispatchEvent(new TouchEvent("touchend",{changedTouches:[touch(80)]}));
        }""")
        self.assertEqual(page.inner_text("#gallery-position"), "1 / 50")
        page.set_viewport_size({"width": 640, "height": 690})
        page.keyboard.press("ArrowLeft")
        self.assertTrue(page.locator("#gallery-thumbs").evaluate("el=>el.scrollLeft>0"))

    def test_stalled_capture_shows_progress_then_retry_without_empty_preview(self):
        page = self.open_workspace(1366, 768)
        page.evaluate("""() => {
            const original = window.api;
            window.api = async (url, opts) => {
                if (url.startsWith("/api/client/snapshots/status?")) {
                    if (window.failScan) throw Error("Cautio stopped responding");
                    const previews = url.endsWith("&after=0") ? [{
                        plate:"TEST123", channel:"ADAS", dataUrl:document.createElement("canvas").toDataURL()
                    }] : [];
                    return {status:"running",previews,progress:{message:"Opening cameras",captured_count:1}};
                }
                return original(url, opts);
            };
        }""")
        page.click("#home-gallery")
        page.wait_for_selector("#btn-snap-stop-use")
        self.assertTrue(page.is_hidden("#snapshot-composite-wrap"))
        self.assertTrue(page.is_visible("#btn-snap-cancel"))
        page.wait_for_function("document.querySelector('#snap-progress-frames img')?.naturalWidth > 0")
        self.assertEqual(page.inner_text("#snap-progress-frames figcaption"), "TEST123 · ADAS")
        self.assertTrue(page.is_disabled("#btn-allclear-send"))
        page.evaluate("window.failScan=true")
        page.wait_for_selector("#btn-retry-snap-inline")
        self.assertEqual(page.locator("#snap-progress-frames img").count(), 0)
        self.assertTrue(page.is_hidden("#snapshot-composite-wrap"))
        self.assertTrue(page.is_disabled("#btn-allclear-send"))

    def test_switch_client_drops_incoming_frames_and_resets_capture_buttons(self):
        page = self.open_workspace(1366, 768)
        page.evaluate("""() => {
            const original = window.api;
            window.api = async (url, opts) => {
                if (url.startsWith("/api/client/snapshots/status?")) return {
                    status:"running", progress:{captured_count:1},
                    previews:[{plate:"TEST123",channel:"ADAS",dataUrl:document.createElement("canvas").toDataURL()}]
                };
                if (url.endsWith("/snapshots/stop")) { window.cancelled=JSON.parse(opts.body); return {ok:true}; }
                return original(url, opts);
            };
        }""")
        page.click("#home-gallery")
        page.wait_for_selector("#snap-progress-frames img")
        page.evaluate("selectClient('Other client')")
        self.assertTrue(page.evaluate("window.cancelled.cancel"))
        self.assertEqual(page.evaluate("state.snapshotPreviews.length"), 0)
        self.assertEqual(page.locator("#snap-progress-frames img").count(), 0)
        self.assertTrue(page.is_enabled("#btn-capture-snapshots"))
        self.assertTrue(page.is_hidden("#camera-gallery"))
