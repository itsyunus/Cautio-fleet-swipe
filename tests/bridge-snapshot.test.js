import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const background = readFileSync(new URL("../chrome-bridge/background.js", import.meta.url), "utf8");

function bridge(setup, handle = () => null) {
  const calls = [];
  const events = { addListener() {} };
  let listener;
  const tab = {
    id: 5, autoDiscardable: true, windowId: 1, active: false, status: "complete",
    url: "https://ind-1.cautio.ai/fleet-live-monitoring/live-tracking?orgs=test:0",
  };
  const env = {
    importScripts() {}, URL, crypto, AbortController, setInterval() {}, clearInterval() {},
    // Leave the unrelated local-server polling loop pending.
    fetch: () => new Promise(() => {}), setTimeout, clearTimeout,
    chrome: {
      runtime: { onMessage: { addListener(fn) { listener = fn; } }, onStartup: events, onInstalled: events },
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
          const res = handle(msg);
          if (res instanceof Promise) res.then(reply);
          else reply(res || { ok: true });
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
  const send = (msg, id = tab.id) => new Promise(resolve => listener(msg, { tab: { id } }, resolve));
  return { calls, env, send, capture: (mode, vehicles = []) => env.executeSnapshotScanCore({ orgId: "test", mode, vehicles }) };
}

test("offline reports use the panel image without switching tabs or windows", async () => {
  const panelPng = "data:image/png;base64,dGVzdA==";
  for (const mode of ["offline", "offline_list"]) {
    const { capture, calls } = bridge({ ok: true, mode, panelPng, offline_count: 3, counts: { offline: 3 } });
    const result = await capture(mode);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.composite.image_url, panelPng);
    assert.equal(result.composite.counts.offline, 3);
    assert.equal(result.composite.offline_count, 3);
    assert.deepEqual(calls, []);
  }
});

test("offline capture rejects clipped or unverified images from stale tabs", async () => {
  for (const count of [undefined, 4, 49]) {
    const { capture } = bridge({ ok: true, mode: "offline_list", panelPng: "data:image/png;base64,dGVzdA==",
      offline_count: count, counts: { offline: 50 } });
    const result = await capture("offline_list");
    assert.equal(result.ok, false);
    assert.match(result.error, /full offline list/);
    assert.equal(result.composite, undefined);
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

const flush = () => new Promise(resolve => setImmediate(resolve));

test("Stop & Use returns partial frames from a stalled first batch and ignores late frames", async () => {
  let active, released, cancelled;
  const { env, send } = bridge(live, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") {
      active = msg.payload;
      return new Promise(resolve => { released = resolve; });
    }
    if (msg.type === "CAUTIO_STOP_BATCH") cancelled = msg.batchId;
  });
  const { job_id } = env.startSnapshotJob("test");
  await flush();
  const partial = {
    type: "CAUTIO_BATCH_FRAMES", jobId: job_id, batchId: active.batchId,
    opened: [{ ...targets[1], dataUrl: jpeg }],
  };
  assert.equal((await send(partial, 99)).ok, false);
  assert.equal((await send({ ...partial, batchId: "stale" })).ok, false);
  assert.equal((await send(partial)).ok, true);
  assert.equal(env.getSnapshotJobStatus(job_id).progress.captured_count, 1);
  const poll = after => send({ type: "LOCAL_API", path: "/api/client/snapshots/status?job_id=" + job_id + "&after=" + after });
  const preview = await poll(0);
  assert.equal(preview.previews[0].dataUrl, jpeg);
  assert.equal(preview.previews[0].plate, targets[1].plate);
  assert.equal((await poll(1)).previews.length, 0);
  const stop = await send({ type: "LOCAL_API", path: "/api/client/snapshots/stop", method: "POST", body: { job_id, cancel: false } });
  assert.equal(stop.ok, true);
  await flush();
  const result = env.getSnapshotJobStatus(job_id);
  assert.equal(cancelled, active.batchId);
  assert.equal(result.status, "done", result.error);
  assert.equal(result.composite.loaded_count, 1);
  assert.equal(result.composite.attempted_count, 7);
  assert.equal(result.items[0].vehicle_number, targets[1].plate);
  assert.equal((await send(partial)).ok, false);
  released({ ok: true, opened: [{ ...targets[0], dataUrl: jpeg }] });
  await flush();
  assert.equal(env.getSnapshotJobStatus(job_id).items.length, 1);
});

test("Stop & Use preserves completed device stills without waiting for the next device request", async () => {
  let commands = 0;
  const { env } = bridge(live, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") return { ok: true, opened: [] };
    if (msg.type === "CAUTIO_API_BATCH") {
      if (++commands > 1) return new Promise(() => {});
      return { ok: true, results: msg.calls.map(() => ({ ok: true, data: { image: jpeg } })) };
    }
  });
  env.decodeImageBitmap = async () => ({ width: 640, height: 360, close() {} });
  const { job_id } = env.startSnapshotJob("test", "ALL", "all", 9, "live", vehicles);
  await flush();
  assert.equal(commands, 2);
  assert.equal(env.getSnapshotJobStatus(job_id).progress.captured_count, 4);
  env.stopSnapshotJob(job_id, false);
  await flush();
  const result = env.getSnapshotJobStatus(job_id);
  assert.equal(result.status, "done");
  assert.equal(result.composite.loaded_count, 4);
});

test("cancel discards results and never turns a stalled job into a successful capture", async () => {
  const { env } = bridge(live, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") return new Promise(() => {});
  });
  const { job_id } = env.startSnapshotJob("test");
  await flush();
  assert.equal(env.stopSnapshotJob(job_id, false).ok, false);
  env.stopSnapshotJob(job_id, true);
  await flush();
  assert.equal(env.getSnapshotJobStatus(job_id).status, "cancelled");
  assert.equal(env.getSnapshotJobStatus(job_id).composite, undefined);
});

test("all 1–50 camera layouts fit without overlap or missing last-row tiles", () => {
  const { env } = bridge(live);
  for (let n = 1; n <= 50; n++) {
    const { tiles, width, height, sideW } = env.SnapshotLayout.geometry(n, true);
    assert.equal(tiles.length, n);
    for (const [i, tile] of tiles.entries()) {
      assert.ok(tile.x > sideW && tile.x + tile.w <= width && tile.y + tile.h <= height);
      if (i) {
        const prev = tiles[i - 1];
        assert.ok(prev.y === tile.y ? tile.x > prev.x + prev.w : tile.y > prev.y + prev.h);
      }
    }
    const rightInset = width - tiles.at(-1).x - tiles.at(-1).w;
    assert.ok(rightInset >= 4 && rightInset <= 8);
    if (n === 3) assert.deepEqual([width, height, tiles[2].y, tiles[2].h], [1045, 576, 289, 282]);
    if (n === 14) assert.deepEqual([width, height, tiles[12].y, tiles[12].h], [1374, 793, 538, 250]);
  }
});

function accelerateTimeouts(env) {
  const realTimer = env.setTimeout;
  env.setTimeout = (fn, ms) => realTimer(fn, ms >= 350 ? 5 : ms);
}

test("a missing clear reply cannot trap captured frames in Building snapshot", async () => {
  const { env, capture } = bridge({ ...live, targets: targets.slice(0, 1) }, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") return { ok:true, opened:[{ ...targets[0], dataUrl:jpeg }] };
    if (msg.type === "CAUTIO_CLEAR_VIDEOS") return new Promise(() => {});
  });
  accelerateTimeouts(env);
  const result = await capture("live");
  assert.equal(result.composite.loaded_count, 1);
});

test("an unresponsive player batch returns verified partial frames without more clicks", async () => {
  let batch, opens = 0, stops = 0;
  const { env, send } = bridge(live, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") {
      batch = msg.payload;
      opens++;
      return new Promise(() => {});
    }
    if (msg.type === "CAUTIO_STOP_BATCH") stops++;
  });
  accelerateTimeouts(env);
  const { job_id } = env.startSnapshotJob("test");
  await flush();
  await send({type:"CAUTIO_BATCH_FRAMES", jobId:job_id, batchId:batch.batchId,
    opened:[{ ...targets[0], dataUrl:jpeg }]});
  await new Promise(resolve => setTimeout(resolve, 50));
  const r = env.getSnapshotJobStatus(job_id);
  assert.equal(r.status, "done");
  assert.equal(r.composite.loaded_count, 1);
  assert.equal(r.composite.attempted_count, 7);
  assert.deepEqual([opens, stops], [1, 1]);
});

test("failed DPoP signing stops the fallback instead of retrying each chunk", async () => {
  let attempts = 0;
  const { capture } = bridge(live, msg => {
    if (msg.type === "CAUTIO_OPEN_BATCH") return {ok:true, opened:[]};
    if (msg.type === "CAUTIO_API_BATCH") {
      attempts++;
      return {ok:true, results:msg.calls.map(() => ({ok:false, signingFailed:true, status:0, error:"DPoP signing timed out twice."}))};
    }
  });
  const result = await capture("live", vehicles);
  assert.equal(result.ok, false);
  assert.equal(attempts, 1);
  assert.match(result.error, /DPoP signing timed out twice/);
});
