import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const background = readFileSync(new URL("../chrome-bridge/background.js", import.meta.url), "utf8");

function bridge(setup) {
  const calls = [];
  const events = { addListener() {} };
  const tab = {
    id: 5, windowId: 1, active: false, status: "complete",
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
        update: async () => calls.push("updateTab"),
        captureVisibleTab: async () => calls.push("captureVisibleTab"),
        sendMessage: (id, msg, reply) => {
          assert.equal(id, tab.id);
          if (msg.type === "CAUTIO_CHECK_STATUS") return reply({ connected: true });
          if (msg.type === "CAUTIO_SCAN_LIVE_SETUP") return reply(setup);
          reply({ ok: true });
        },
      },
      windows: {
        getLastFocused: async () => ({ id: tab.windowId }),
        get: async () => ({ state: "normal" }),
        update: async () => calls.push("updateWindow"),
      },
    },
  };
  runInNewContext(background, env);
  return { calls, capture: mode => env.executeSnapshotScanCore({ orgId: "test", mode }) };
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
