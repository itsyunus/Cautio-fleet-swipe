"""Exercise both capture paths against local video streams without a fleet login."""
import base64
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from playwright.sync_api import sync_playwright

from src.cautio_client import CautioClient
from src.playwright_worker import PlaywrightWorker


TRACKING = """
<style>
aside { width: 320px; height: 450px }
article { height: 100px }
main { display:flex }
section { position:relative; width:320px; height:180px }
svg, .status { position:absolute; top:60px; left:10px }
</style>
<aside>
  <h2>Vehicle Status</h2>
  <input placeholder="Search for a vehicle">
  <div>All 8 Running 0 Idle 1 Offline 7</div>
  <article>TEST123<div>Idle since 10 min</div>
    <button>ADAS</button><button>DMS</button><button>Rear</button>
  </article>
</aside>
<div><button id="clear" hidden>Clear All Videos</button><main></main></div>
<script>
const grid = document.querySelector('main');
const clearBtn = document.querySelector('#clear');
clearBtn.onclick = () => {
  grid.replaceChildren();
  clearBtn.remove();
};
clearBtn.remove();
document.querySelector('aside').onclick = e => {
  if (e.target.tagName !== 'BUTTON') return;
  // Simulate the tracking dashboard re-rendering camera controls after each click.
  const card = e.target.closest('article');
  card.replaceWith(card.cloneNode(true));
  grid.before(clearBtn);
  clearBtn.hidden = false;
  const tile = document.createElement('section');
  tile.innerHTML = '<video muted autoplay></video><span>TEST123 ' + e.target.textContent +
    '</span><svg width="24" height="24" aria-label="Camera"></svg>' + (window.overlay || '');
  grid.append(tile);
  const source = document.createElement('canvas');
  source.width = 320;
  source.height = 180;
  const ctx = source.getContext('2d');
  const video = tile.querySelector('video');
  video.srcObject = source.captureStream(10);
  function paint() {
    if (!tile.isConnected) return;
    ctx.fillStyle = 'teal';
    ctx.fillRect(0, 0, 320, 180);
    requestAnimationFrame(paint);
  }
  paint();
};
</script>
"""


class SnapshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.page = self.browser.new_page()
        self.addCleanup(self.page.close)
        self.page.route("**/*", lambda route: route.fulfill(content_type="text/html", body=TRACKING))

    def install_bridge(self, overlay=""):
        self.page.goto("https://ind-1.cautio.ai/fleet-live-monitoring/live-tracking")
        self.page.evaluate("""overlay => {
            window.overlay = overlay;
            chrome.runtime = {onMessage: {addListener: fn => {
                window.send = (type, payload) => new Promise(done => fn({type, payload, calls: payload?.calls}, {}, done));
            }}};
        }""", overlay)
        self.page.add_script_tag(path=str(Path(__file__).parents[1] / "chrome-bridge/cautio_content.js"))

    def test_offline_image_uses_only_status_panel(self):
        self.install_bridge()
        self.page.evaluate("""() => {
            document.body.insertAdjacentHTML("beforeend", '<div style="position:fixed;inset:0;background:magenta"></div>');
            const panel = document.querySelector("aside");
            panel.style.backgroundColor = "white";
            panel.innerHTML = `
                <h2>Vehicle Status</h2>
                <input placeholder="Search for a vehicle">
                <div><button>All 1</button> Running 0 Idle 0 <button>Offline 1</button></div>
                <div style="height:100px;background:#008080;color:white">
                  TEST123 <span>Offline since 10 min</span>
                </div>
            `;
            panel.onclick = event => window.lastFilter = event.target.textContent;
            window.requestAnimationFrame = () => { throw Error("No foreground paint available"); };
        }""")
        for mode in ("offline", "offline_list", "live"):
            with self.subTest(mode=mode):
                result = self.page.evaluate("mode => send('CAUTIO_SCAN_LIVE_SETUP', {mode})", mode)
                self.assertTrue(result["ok"], result.get("error"))
                self.assertEqual(result["counts"]["offline"], 1)
                self.assertEqual(result["mode"], "offline_list" if mode == "offline_list" else "offline")
                if mode == "offline_list":
                    self.assertEqual(self.page.evaluate("window.lastFilter"), "All 1")
                image = Image.open(io.BytesIO(base64.b64decode(result["panelPng"].split(",")[1])))
                self.assertEqual(image.format, "PNG")
                self.assertLess(image.width, 400)
                colors = {color: count for count, color in image.convert("RGB").getcolors(100000)}
                self.assertGreater(colors.get((0, 128, 128), 0), 20000)
                self.assertGreater(colors.get((0, 0, 0), 0), 100)
                self.assertNotIn((255, 0, 255), colors)

    def bridge_batch(self, overlay=""):
        self.install_bridge(overlay)
        setup = self.page.evaluate("send('CAUTIO_SCAN_LIVE_SETUP', {channel:'ALL'})")
        self.assertTrue(setup["ok"], setup.get("error"))
        self.assertEqual(len(setup["targets"]), 3)
        result = self.page.evaluate("targets => send('CAUTIO_OPEN_BATCH', {targets, waitMs:1500})", setup["targets"])
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(self.page.locator("video").evaluate_all("vs => vs.filter(v => v.readyState >= 2).length"), 3)
        return result["opened"]

    def test_bridge_static_icons(self):
        opened = self.bridge_batch()
        self.assertEqual([i["channel"] for i in opened], ["ADAS", "DMS", "REAR"])
        self.assertTrue(all(i["dataUrl"].startswith("data:image/jpeg;base64,") for i in opened))

    def test_bridge_hidden_live_tracks(self):
        opened = self.bridge_batch("<style>video {display:none}</style>")
        self.assertEqual(len(opened), 3)

    def test_bridge_loading_overlays(self):
        for overlay in (
            '<div class="status">Connecting<span>...</span></div>',
            '<svg width="32" height="32" class="animate-spin"></svg>',
            '<div class="status" role="progressbar" style="width:30px;height:30px"></div>',
        ):
            with self.subTest(overlay=overlay):
                self.assertEqual(self.bridge_batch(overlay), [])

    def worker_capture(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        worker = PlaywrightWorker()
        run_batch = worker._run_headless_snapshot_batch

        def short_batch(*args, **kwargs):
            return run_batch(*args, **dict(kwargs, wait_ms=1500))

        with patch("src.playwright_worker.CACHE_DIR", tmp.name), \
                patch.object(worker, "get_cautio_page", return_value=self.page), \
                patch.object(worker, "_run_headless_snapshot_batch", short_batch):
            return worker.cautio_snapshot_view_capture("test", "ALL")

    def test_worker_static_icons(self):
        result = self.worker_capture()
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["composite"]["loaded_count"], 3)
        self.assertTrue(Path(result["composite"]["local_path"]).is_file())

    def test_worker_rejects_blocked_tiles_after_retry(self):
        self.page.add_init_script("""window.overlay = '<div class="status">Stream offline</div>';""")
        result = self.worker_capture()
        self.assertFalse(result["ok"])
        self.assertEqual(result["reason"], "no_live_frames")
        self.assertNotIn("composite", result)

    def test_binary_snapshot_response(self):
        self.install_bridge()
        self.page.evaluate("""() => {
            window.fetch = async url => String(url).includes("dpop-proof")
                ? Response.json({ accessToken: 'test', proofs: ['test'] })
                : new Response(new Uint8Array([0, 255, 128]), { headers: {'Content-Type':'image/jpeg'} });
        }""")
        path = "/v2/organisations/test/devices/1/snapshot"
        result = self.page.evaluate("""path => send("CAUTIO_API_BATCH",
            {calls: [{method: "POST", path}]})""", path)
        worker = PlaywrightWorker()
        with patch.object(worker, "get_cautio_page", return_value=self.page):
            backend = worker.cautio_api("POST", path)
        for response in (result["results"][0], backend):
            self.assertEqual(response["data"]["image"], "data:image/jpeg;base64,AP+A")


class DeviceFallbackTests(unittest.TestCase):
    def test_only_active_matching_devices_are_requested_and_images_must_decode(self):
        def vehicle(plate, state, channel):
            return {"plate_number": plate, "state": state, "devices": [
                {"id": plate, "channels": [{"index": 0, "name": channel}]}
            ]}

        vehicles = [
            vehicle("OFFLINE", 0, "ADAS"), vehicle("OTHER", 1, "DMS"),
            vehicle("UNKNOWN", None, "ADAS"), vehicle("RUNNING", 1, "ADAS"), vehicle("IDLE", "2", "ADAS"),
        ]
        data = io.BytesIO()
        Image.new("RGB", (320, 180), "teal").save(data, "JPEG")
        responses = [
            {"ok": False, "reason": "no_live_frames"},
            {"ok": True, "data": {"image": "A" * 600}},
            {"ok": True, "data": {"image": base64.b64encode(data.getvalue()).decode()}},
        ]
        with tempfile.TemporaryDirectory() as tmp, patch("src.cautio_client.CACHE_DIR", tmp), \
                patch("src.cautio_client.worker.submit", side_effect=responses) as submit:
            result = CautioClient().capture_vehicle_snapshots("test", vehicles, max_vehicles="all")
            self.assertEqual(submit.call_count, 3)
            self.assertEqual([i["vehicle_number"] for i in result["items"]], ["IDLE"])
            self.assertEqual(result["composite"]["attempted_count"], 2)
            self.assertTrue(Path(result["composite"]["local_path"]).is_file())
