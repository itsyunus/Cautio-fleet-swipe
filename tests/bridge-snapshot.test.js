import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const background = readFileSync(new URL("../chrome-bridge/background.js", import.meta.url), "utf8");

function bridge(setup, handle = () => null) {
  const calls = [];
  const events = { addListener() {} };
  const tab = {
    id: 5, autoDiscardable: true, windowId: 1, active: false, status: "complete",
    url: "https://ind-1.cautio.ai/fleet-live-monitoring/live-tracking?orgs=test:0",
  };
  const env = {
    importScripts() {}, URL, AbortController, setInterval() {}, clearInterval() {},
    // Leave the unrelated local-server polling loop pending.
    fetch: () => new Promise(() => {}), setTimeout, clearTimeout,
    chrome: {
      runtime: { onMessage: events, onStartup: events, onInstalled: events },
      alarms: { onAlarm: events },
      tabs: {
        query: async () => [tab],
        get: async () => tab,
        update: async (id, patch) => { calls.push({ ...patch }); return Object.assign(tab, patch); },
        captureVisibleTab: async () => calls.push("captureVisibleTab"),
        sendMessage: (id, msg, reply) => {
          assert.equal(id, tab.id);
          if (msg.type === "CAUTIO_CHECK_STATUS") return reply({ connected: true });
          if (msg.type === "CAUTIO_SCAN_LIVE_SETUP") return reply(setup);
          reply(handle(msg) || { ok: true });
        },
      },
      windows: {
        getLastFocused: async () => ({ id: tab.windowId }),
        get: async () => ({ state: "normal" }),
        update: async () => calls.push("updateWindow"),
      },
    },
  };
  runInNewContext(readFileSync(new URL("../chrome-bridge/snapshot-layout.js", import.meta.url), "utf8"), env);
  runInNewContext(background, env);
  // The real OffscreenCanvas renderer is covered in test_snapshots.py.
  env.buildCautioCompositePng = async () => "data:image/png;base64,dGVzdA==";
  return { calls, env, capture: (mode, vehicles = []) => env.executeSnapshotScanCore({ orgId: "test", mode, vehicles }) };
}

test("offline reports use the panel image without switching tabs or windows", async () => {
  const panelPng = "data:image/png;base64,dGVzdA==";
  for (const mode of ["offline", "offline_list"]) {
    const { capture, calls } = bridge({ ok: true, mode, panelPng, counts: { offline: 3 } });
    const result = await capture(mode);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.composite.image_url, panelPng);
    assert.equal(result.composite.counts.offline, 3);
    assert.deepEqual(calls, []);
  }
});

test("missing offline image never falls back to a visible tab screenshot", async () => {
  const { capture, calls } = bridge({ ok: true, mode: "offline", sideCrop: {} });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await capture("offline");
    assert.equal(result.ok, false);
    assert.match(result.error, /refresh/i);
    assert.deepEqual(calls, []);
  }
});

const targets = Array.from({ length: 7 }, (_, i) => ({ plate: "KA01TEST" + i, channel: "ADAS" }));
const vehicles = targets.map(({ plate }, i) => ({
  plate_number: plate, devices: [{ id: "camera-" + i, channels: [
    { name: "ADAS", index: 0 }, { name: "DMS", index: 1 },
  ] }],
}));
const jpeg = "data:image/jpeg;base64," + "A".repeat(600);
const live = { ok: true, mode: "live", sideCrop: {}, targets };

test("capture seven feeds across batches without foreground screenshots, even when some need device stills", async () => {
  const requests = [], batches = [];
  const { capture, calls, env } = bridge(live, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") {
      batches.push(msg.payload.targets.length);
      const loaded = batches.length === 2 ? msg.payload.targets : [];
      return { ok: true, opened: loaded.map(t => ({ ...t, dataUrl: jpeg })) };
    }
    if (msg.type === "CAUTIO_API_BATCH") {
      requests.push(...msg.calls);
      return { ok: true, results: msg.calls.map(() => ({ ok: true, data: { data: { image: jpeg } } })) };
    }
    if (msg.type === "CAUTIO_HIGHLIGHT_PILLS") return { ok: true, panelPng: "panel" };
  });
  env.decodeImageBitmap = async url => {
    assert.equal(url, jpeg);
    return { width: 320, height: 180, close() {} };
  };
  const result = await capture("live", vehicles);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.side_panel_image, "panel");
  assert.deepEqual(Array.from(result.items, i => i.vehicle_number), targets.map(t => t.plate));
  assert.deepEqual(batches, [4, 3, 2, 2]);
  assert.deepEqual(requests.map(c => c.path), [0, 1, 2, 3].map(i => `/v2/organisations/test/devices/camera-${i}/snapshot`));
  assert.ok(requests.every(c => c.method === "POST" && c.params.channel_id === 0));
  assert.deepEqual(calls, [{ autoDiscardable: false }, { autoDiscardable: true }]);
});

test("reject failed stills and explain the last player state without showing Cautio", async () => {
  let attempts = 0;
  const { capture, calls } = bridge({ ...live, targets: targets.slice(0, 1) }, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") return { ok: true, opened: [], diag: { clicked: 1, mediaFound: 1 } };
    if (msg.type === "CAUTIO_API_BATCH") {
      attempts++;
      return { ok: true, results: [{ ok: false, status: 403 }] };
    }
  });
  const result = await capture("live", vehicles);
  assert.equal(result.ok, false);
  assert.match(result.error, /stalled before decoding/);
  assert.match(result.error, /HTTP 403/);
  assert.equal(attempts, 1);
  assert.deepEqual(calls, [{ autoDiscardable: false }, { autoDiscardable: true }]);
});

test("no device commands for ambiguous, disabled or mismatched cameras", async () => {
  const { env } = bridge(live);
  assert.equal(env.matchSnapshotTargetDevice(vehicles, { ...targets[0], channel: "REAR" }), null);
  assert.equal(env.matchSnapshotTargetDevice([...vehicles, vehicles[0]], targets[0]), null);
  const disabled = structuredClone(vehicles);
  disabled[0].devices[0].channels[0].enabled = false;
  assert.equal(env.matchSnapshotTargetDevice(disabled, targets[0]), null);
  disabled[0].devices[0].channels.splice(0, 1);
  assert.equal(env.matchSnapshotTargetDevice(disabled, targets[0]), null);
});

test("an unreadable device response never counts as a captured frame", async () => {
  const { env } = bridge(live, () => ({ ok: true, results: [{ ok: true, data: { image: jpeg } }] }));
  env.decodeImageBitmap = async () => { throw new Error("invalid jpeg"); };
  const diag = {};
  const frames = await env.fetchDeviceFallbackSnapshots("test", targets.slice(0, 1), vehicles, diag);
  assert.equal(frames.length, 0);
  assert.match(diag.deviceError, /unreadable/);
});

test("composer recipients never inherit an unrelated name or link from the client", async () => {
  const env = { URL };
  runInNewContext(readFileSync(new URL("../chrome-bridge/local_api.js", import.meta.url), "utf8"), env);
  env.getSettings = async () => ({ dry_run: false });
  env.getClientsMap = async () => ({ Fleet: { whatsapp_group: "Other", whatsapp_link: "https://chat.whatsapp.com/OLD" } });
  for (const [name, link] of [["Support", ""], ["", "https://chat.whatsapp.com/NEW"]]) {
    let staged;
    const result = await env.handleLocalApi("/api/whatsapp/send", "POST", {
      action: "stage", client: "Fleet", whatsapp_group: name, whatsapp_link: link, message: "test",
    }, { sendWaViaTab: async msg => { staged = msg; return { ok: true }; } });
    assert.equal(result.ok, true);
    assert.equal(staged.group_name, name);
    assert.equal(staged.group_link, link);
  }
});
