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
                window.send = (type, payload) => new Promise(done => fn({
                    type, payload, calls: payload?.calls, batchId: payload?.batchId
                }, {}, done));
            }}};
        }""", overlay)
        bridge = Path(__file__).parents[1] / "chrome-bridge"
        self.page.add_script_tag(path=str(bridge / "offline-snapshot.js"))
        self.page.add_script_tag(path=str(bridge / "cautio_content.js"))

    def assert_offline_panel(self, image, count):
        self.assertEqual(image.format, "PNG")
        self.assertEqual(image.size, (280, 169 + 99 * count))
        gray = image.convert("L")
        titles = set()
        for i in range(count):
            y = 169 + i * 99
            title = gray.crop((14, y + 6, 128, y + 31))
            status = gray.crop((24, y + 32, 152, y + 56))
            self.assertLess(title.getextrema()[0], 110, f"Missing plate on row {i + 1}")
            self.assertLess(status.getextrema()[0], 140, f"Missing status on row {i + 1}")
            titles.add(title.tobytes())
        self.assertEqual(len(titles), count, "Repeated vehicle titles in offline export")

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
                with Image.open(io.BytesIO(base64.b64decode(result["panelPng"].split(",")[1]))) as image:
                    self.assert_offline_panel(image, 1)
                    colors = image.convert("RGB").getcolors(image.width * image.height)
                    self.assertNotIn((255, 0, 255), {color for _, color in colors})

    def virtual_offline_fleet(self, count, missing=0):
        # At most four rows exist in the DOM. Scrolling replaces those rows.
        self.page.evaluate("""([count, missing]) => {
            const panel = document.querySelector("aside");
            panel.innerHTML = `
              <h2>Vehicle Status</h2><span>Test Fleet</span>
              <input placeholder="Search for a vehicle">
              <div><button id="all">All ${count + 2}</button> Running 0 Idle 1
                Stopped 1 <button id="offline">Offline ${count}</button> Low network 0</div>
              <div id="list" style="overflow-y:auto;height:297px"><div style="position:relative"></div></div>`;
            const list = panel.querySelector("#list");
            const spacer = list.firstElementChild;
            const offline = Array.from({length:count - missing}, (_,i) =>
                ["TEST" + String(i + 1).padStart(4, "0"), "Offline since 2 hours"]);
            const all = [["IDLE123", "Idle since 1 hour"], ["PARK123", "Stopped since 2 days"], ...offline];
            let rows = all;
            const render = () => {
                const first = Math.floor(list.scrollTop / 99);
                spacer.style.height = rows.length * 99 + "px";
                spacer.innerHTML = rows.slice(first, first + 4).map(([plate, status], i) => `
                  <div style="position:absolute;top:${(first+i)*99}px;width:260px;height:89px">
                    <strong>${plate}</strong> <span>Test Fleet</span><div>${status}</div>
                    <button disabled>ADAS</button><button disabled>DMS</button><button disabled>Passenger</button>
                  </div>`).join("");
            };
            window.filters = [];
            panel.onclick = event => {
                filters.push(event.target.id);
                rows = event.target.id === "offline" ? offline : all;
                list.scrollTop = 0;
                render();
            };
            list.onscroll = render;
            render();
        }""", [count, missing])

    def test_offline_list_includes_all_50_virtualized_vehicles(self):
        self.install_bridge()
        self.virtual_offline_fleet(50)
        self.page.evaluate("""() => {
            window.labels = [];
            const prototype = CanvasRenderingContext2D.prototype;
            const draw = prototype.fillText;
            prototype.fillText = function(text, ...args) {
                labels.push(text);
                return draw.call(this, text, ...args);
            };
        }""")
        result = self.page.evaluate("send('CAUTIO_SCAN_LIVE_SETUP', {mode:'offline_list'})")
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["offline_count"], 50)
        self.assertEqual(result["counts"]["all"], 52)
        self.assertEqual(result["targets"], [])
        self.assertEqual(self.page.evaluate("filters"), ["offline", "all"])
        labels = self.page.evaluate("labels")
        self.assertEqual([s for s in labels if s.startswith("TEST")], [f"TEST{i:04}" for i in range(1, 51)])
        self.assertEqual(labels.count("Offline since 2 hours"), 50)
        self.assertEqual(labels.count("Passenger"), 50)
        self.assertNotIn("IDLE123", labels)
        self.assertNotIn("PARK123", labels)
        with Image.open(io.BytesIO(base64.b64decode(result["panelPng"].split(",")[1]))) as image:
            self.assert_offline_panel(image, 50)

        # Both offline previews must keep a readable width and scroll to the last vehicle.
        web = Path(__file__).parents[1] / "web"
        app = (web / "app.js").read_text()
        self.page.add_style_tag(path=str(web / "styles.css"))
        self.page.add_script_tag(content="const withApiBase = s => s;\n" +
                                 app[app.index("function showOfflinePreview"):app.index("function renderOfflineSnapshotBox")])
        for container in ("offline-snap-wrap", "snapshot-composite-wrap"):
            preview = self.page.evaluate("""async ([id, src]) => {
                const panel = document.body.appendChild(document.createElement("div"));
                panel.id = id === "offline-snap-wrap" ? "panel-offline" : "panel-snapshots";
                const wrap = panel.appendChild(document.createElement("div"));
                wrap.id = id;
                const meta = wrap.appendChild(document.createElement("span"));
                const img = wrap.appendChild(document.createElement("img"));
                img.style.cssText = "display:block;width:100%;max-height:460px";
                const snapshot = {image_url:src, offline_count:50};
                showOfflinePreview(img, meta, snapshot);
                await img.decode();
                wrap.scrollTop = wrap.scrollHeight;
                const bottom = wrap.scrollTop > 0 && wrap.scrollTop + wrap.clientHeight === wrap.scrollHeight;
                img.removeAttribute("src");
                showOfflinePreview(img, meta, snapshot);
                await img.decode();
                return [img.width, img.height, bottom, wrap.scrollTop, meta.textContent];
            }""", [container, result["panelPng"]])
            self.assertEqual(preview, [280, 5119, True, 0, "Vehicle Status · 50 offline"])

    def test_offline_list_collects_paginated_vehicles_and_restores_page(self):
        self.install_bridge()
        self.page.evaluate("""() => {
            const panel = document.querySelector('aside');
            let page = 0;
            window.pageVisits = [];
            function render() {
                panel.innerHTML = `
                  <h2>Vehicle Status</h2><input placeholder="Search for a vehicle">
                  <div><button>All 13</button> Running 0 Idle 0 Stopped 0
                    <button>Offline 13</button> Low network 0</div>
                  <div id="list" style="overflow-y:auto;height:297px"></div>
                  <button aria-label="Previous page" ${page === 0 ? 'disabled' : ''}>Previous</button>
                  <button aria-label="Next page" ${page === 1 ? 'disabled' : ''}>Next</button>`;
                const list = panel.querySelector('#list');
                const start = page * 10;
                list.innerHTML = Array.from({length:Math.min(10, 13-start)}, (_,i) => `
                  <div style="width:260px;height:89px"><strong>TEST${String(start+i+1).padStart(4,'0')}</strong>
                    <span>Test Fleet</span><div>Offline since 2 hours</div><button>ADAS</button></div>`).join('');
                panel.querySelector('[aria-label="Next page"]').onclick = () => { page++; pageVisits.push(page); render(); };
                panel.querySelector('[aria-label="Previous page"]').onclick = () => { page--; pageVisits.push(page); render(); };
            }
            render();
        }""")
        result = self.page.evaluate("send('CAUTIO_SCAN_LIVE_SETUP', {mode:'offline_list'})")
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["offline_count"], 13)
        self.assertEqual(self.page.evaluate("pageVisits"), [1, 0])

    def test_offline_list_waits_for_next_page_at_bottom(self):
        self.install_bridge()
        self.virtual_offline_fleet(24)
        self.page.evaluate("""() => {
            const list = document.querySelector('#list');
            const spacer = list.firstElementChild;
            const render = list.onscroll;
            const fullHeight = spacer.style.height;
            let loaded = false, loading = false;
            const constrain = () => { if (!loaded) spacer.style.height = '396px'; };
            list.onscroll = () => {
                render();
                constrain();
                if (!loaded && !loading && list.scrollTop + list.clientHeight >= list.scrollHeight - 1) {
                    loading = true;
                    setTimeout(() => {
                        loaded = true;
                        spacer.style.height = fullHeight;
                        render();
                    }, 700);
                }
            };
            constrain();
        }""")
        result = self.page.evaluate("send('CAUTIO_SCAN_LIVE_SETUP', {mode:'offline_list'})")
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["offline_count"], 24)

    def test_offline_list_rejects_missing_rows_and_restores_filter(self):
        self.install_bridge()
        self.virtual_offline_fleet(5, missing=1)
        result = self.page.evaluate("send('CAUTIO_SCAN_LIVE_SETUP', {mode:'offline_list'})")
        self.assertFalse(result["ok"])
        self.assertFalse(result.get("panelPng"))
        self.assertIn("offline", result["error"].lower())
        self.assertEqual(self.page.evaluate("filters.at(-1)"), "all")

    def test_worker_offline_list_includes_rows_below_fold(self):
        self.page.goto("https://ind-1.cautio.ai/fleet-live-monitoring/live-tracking")
        self.virtual_offline_fleet(8)
        counts = {"all": 10, "running": 0, "idle": 1, "stopped": 1, "offline": 8, "low_network": 0}
        with tempfile.TemporaryDirectory() as tmp:
            result = PlaywrightWorker()._capture_offline_side_panel(self.page, "test", "offline_list", counts, tmp, 1)
            self.assertTrue(result["ok"], result.get("error"))
            with Image.open(result["composite"]["local_path"]) as image:
                self.assert_offline_panel(image, 8)

    def bridge_batch(self, overlay=""):
        self.install_bridge(overlay)
        setup = self.page.evaluate("send('CAUTIO_SCAN_LIVE_SETUP', {channel:'ALL'})")
        self.assertTrue(setup["ok"], setup.get("error"))
        self.assertEqual(len(setup["targets"]), 3)
        result = self.page.evaluate("targets => send('CAUTIO_OPEN_BATCH', {targets, waitMs:1500})", setup["targets"])
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(self.page.locator("video").evaluate_all("vs => vs.filter(v => v.readyState >= 2).length"), 3)
        return result["opened"]

    def test_bridge_matches_adjacent_badges_in_reordered_players(self):
        self.install_bridge()
        self.page.evaluate("""() => {
            const panel = document.querySelector('aside');
            const open = panel.onclick;
            panel.onclick = e => {
                open(e);
                const tile = grid.lastElementChild;
                tile.querySelector('span').outerHTML =
                    '<span>' + e.target.textContent + '</span><span>TEST123</span>';
                grid.prepend(tile);
            };
        }""")
        result = self.page.evaluate("""async () => {
            const {targets} = await send("CAUTIO_SCAN_LIVE_SETUP", {channel:"ALL"});
            return send("CAUTIO_OPEN_BATCH", {targets, waitMs:1500, allowCrop:false});
        }""")
        self.assertEqual([item["channel"] for item in result["opened"]], ["ADAS", "DMS", "REAR"])

    def test_bridge_static_icons(self):
        opened = self.bridge_batch()
        self.assertEqual([i["channel"] for i in opened], ["ADAS", "DMS", "REAR"])
        self.assertTrue(all(i["dataUrl"].startswith("data:image/jpeg;base64,") for i in opened))

    def test_bridge_hidden_live_tracks(self):
        opened = self.bridge_batch("<style>video {display:none}</style>")
        self.assertEqual(len(opened), 3)

    def test_stop_button_during_first_batch(self):
        self.install_bridge()
        self.page.evaluate("""async () => {
            const {targets} = await send("CAUTIO_SCAN_LIVE_SETUP", {channel:"ALL"});
            const panel = document.querySelector('aside');
            const open = panel.onclick;
            panel.onclick = e => {
                window.overlay = e.target.textContent === "DMS" ? '<div class="status">Connecting...</div>' : "";
                open(e);
            };
            window.reported = [];
            chrome.runtime.sendMessage = async msg => {
                if (msg.type === "CAUTIO_BATCH_FRAMES") reported.push(...msg.opened.map(f => f.channel));
                return {ok:true};
            };
            send("CAUTIO_OPEN_BATCH", {jobId:"case", batchId:"case:1", targets, waitMs:14000})
                .then(result => window.finished = result);
        }""")
        self.page.wait_for_function("reported.length === 2", timeout=4000)
        self.assertCountEqual(self.page.evaluate("reported"), ["ADAS", "REAR"])
        app = (Path(__file__).parents[1] / "web/app.js").read_text()
        self.page.add_script_tag(content="""
            const $ = id => document.getElementById(id);
            const state = {snapshotJobId:"case", snapshotProgress:{captured_count:1}};
            const api = async (path, opts) => {
                window.stopBody = JSON.parse(opts.body);
                return send("CAUTIO_STOP_BATCH", {batchId:"case:1"});
            };
            const progressGrid = document.body.appendChild(document.createElement("div"));
        """ + app[app.index("function renderSnapshotProgress"):app.index("function renderSnapshotGrid")])
        self.page.evaluate("renderSnapshotProgress(progressGrid)")
        stop = self.page.locator("#btn-snap-stop-use")
        stop.hover()
        self.page.mouse.down()
        self.page.evaluate("state.snapshotProgress.captured_count = 2; renderSnapshotProgress(progressGrid)")
        self.page.mouse.up()
        self.page.wait_for_function("window.finished?.ok", timeout=2000)
        self.assertEqual(self.page.evaluate("stopBody"), {"job_id": "case", "cancel": False})
        self.assertTrue(stop.is_disabled())
        self.assertEqual(self.page.evaluate("finished.opened.length"), 0)  # already acknowledged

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

    def test_snapshot_layout_and_trim(self):
        self.install_bridge()
        root = Path(__file__).parents[1]
        self.page.add_script_tag(path=str(root / "chrome-bridge/snapshot-layout.js"))
        setup = self.page.evaluate("send('CAUTIO_SCAN_LIVE_SETUP', {channel:'ALL'})")
        self.assertEqual(setup["cards"][0]["status"], "Idle since 10 min")
        result = self.page.evaluate("""async () => {
            const cards = Array.from({length: 15}, (_, i) => ({
                plate: "TEST100" + i, isRunning: i === 0, channels: ["ADAS", "DMS", "PASSENGER"],
                status: i === 0 ? "In-trip since 3 minutes" : "Idle since 4 hours",
            }));
            const counts = {all: 30, running: 1, idle: 14, stopped: 0, offline: 15, low_network: 0};
            const panel = {cards, organisation: "Test Travels"};
            const frames = cards.slice(0, 12).map(c => ({plate:c.plate, channel:"DMS"}));
            frames.splice(3, 0, {plate: cards[2].plate, channel: "PASSENGER"});
            frames.push({plate: cards[11].plate, channel: "PASSENGER"});
            const {height, sideW} = SnapshotLayout.geometry(frames.length, true);
            const {panelPng} = await send("CAUTIO_HIGHLIGHT_PILLS", {frames, panelHeight:height, panelWidth:sideW});
            const items = frames.map(({plate, channel}, i) => {
                const frame = document.createElement("canvas");
                frame.width = 640;
                frame.height = 360;
                const ctx = frame.getContext("2d");
                ctx.fillStyle = `rgb(${20 + i * 10}, 90, 102)`;
                ctx.fillRect(0, 0, 640, 360);
                return {vehicle_number: plate, channel, image_url: frame.toDataURL(),
                    playback: {currentTime: 42, duration: 84, muted: true}};
            });
            const load = async src => createImageBitmap(await (await fetch(src)).blob());
            const side = await load(panelPng);
            const canvas = await SnapshotLayout.render(new OffscreenCanvas(1, 1), side, items, counts, "ALL", load, panel);
            const image = await new Promise(done => {
                const reader = new FileReader();
                reader.onload = () => done(reader.result);
                canvas.convertToBlob().then(blob => reader.readAsDataURL(blob));
            });
            return {image, items, panelPng, panel, counts};
        }""")

        def decode(url):
            return Image.open(io.BytesIO(base64.b64decode(url.split(",")[1]))).convert("RGB")

        def check_compact(image):
            self.assertEqual(image.size, (1374, 793))
            for i in range(14):
                x, y = (195 + i % 4 * 294, 42 + i // 4 * 165) if i < 12 else (195 + i % 2 * 588, 538)
                self.assertEqual(image.getpixel((x + 140, y + 70)), (20 + i * 10, 90, 102))
                self.assertEqual(image.getpixel((x - 3, y + 70)), (255, 255, 255))
            self.assertEqual(image.getpixel((225, 640)), (255, 255, 255))  # centered final pair
            self.assertEqual(image.getpixel((230, 187)), (255, 255, 255))  # progress
            self.assertNotEqual(image.getpixel((433, 187)), (255, 255, 255))

        full = decode(result["image"])
        check_compact(full)
        self.assertEqual(full.getpixel((56, 236)), (29, 29, 29))  # DMS selected
        self.assertEqual(full.getpixel((14, 235)), (255, 255, 255))  # ADAS unselected
        app = (root / "web/app.js").read_text()
        self.page.add_script_tag(content="""
            const withApiBase = url => url, renderSnapshotGrid = () => {}, nowClockTime = () => "";
            const $ = id => document.getElementById(id);
            const state = {snapshotSeq: 0, snapshotChannel: "ALL", allCapturedSnapshots: []};
        """ + app[app.index("async function loadHtmlImage"):app.index("function removeSnapshotFeed")])
        trimmed = self.page.evaluate("""async ({items, panelPng, panel, counts}) => {
            state.snapshotSidePanelUrl = panelPng;
            state.snapshotSidePanelModel = panel;
            state.snapshotComposite = {counts};
            state.allCapturedSnapshots = items;
            state.snapshots = items.slice(0, 9);
            await rebuildSnapshotComposite();
            const nine = state.snapshotComposite.image_url;
            state.snapshots = items;
            await rebuildSnapshotComposite();
            return {nine, restored:state.snapshotComposite.image_url};
        }""", {k: v for k, v in result.items() if k != "image"})
        check_compact(decode(trimmed["restored"]))
        nine = decode(trimmed["nine"])
        self.assertEqual(nine.size, (1750, 897))
        for i in range(9):
            x, y = 308 + i % 3 * 483, 81 + i // 3 * 272
            self.assertEqual(nine.getpixel((x + 200, y + 130)), (20 + i * 10, 90, 102))
        with tempfile.TemporaryDirectory() as tmp:
            from src.playwright_worker import build_cautio_composite_png
            path = Path(tmp)
            decode(result["panelPng"]).save(path / "panel.png")
            for item in result["items"]:
                item["raw_bytes"] = base64.b64decode(item["image_url"].split(",")[1])
            build_cautio_composite_png(path / "panel.png", result["items"], {}, "ALL", path / "view.png")
            with Image.open(path / "view.png") as image:
                check_compact(image)

    def test_signer_failure_recovery_and_no_blind_write_replay(self):
        self.install_bridge()
        result = self.page.evaluate("""async () => {
            const timer = window.setTimeout;
            window.setTimeout = (fn, ms) => timer(fn, ms >= 15000 ? 15 : ms);
            const run = async (mode, count=1) => {
                let proofs=0, writes=0;
                window.fetch = async (url, opts) => {
                    if (String(url).includes('dpop-proof')) {
                        proofs++;
                        if (mode === 'expired') return new Response('', {status:401});
                        if (mode === 'down' || (mode === 'slow' && proofs === 1)) {
                            return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason)));
                        }
                        if (mode === 'busy' && proofs===1) return new Response('',{status:503});
                        return Response.json({accessToken:'test', proofs:['test']});
                    }
                    writes++;
                    if (mode === 'write-timeout') throw new DOMException('timeout','AbortError');
                    return Response.json({ok:true});
                };
                const calls=Array.from({length:count},()=>({method:'POST',path:'/test'}));
                const {results}=await send('CAUTIO_API_BATCH',{calls});
                return [proofs,writes,results.length,results[0].ok,results[0].status,!!results[0].signingFailed];
            };
            return [await run('slow'),await run('busy'),await run('expired'),await run('down',31),await run('write-timeout')];
        }""")
        self.assertEqual(result, [[2,1,1,True,200,False], [2,1,1,True,200,False],
                                  [1,0,1,False,401,True], [2,0,31,False,0,True],
                                  [1,1,1,False,0,False]])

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
