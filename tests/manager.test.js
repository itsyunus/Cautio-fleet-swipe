import test from "node:test";
import assert from "node:assert/strict";
import { readManagerReport } from "../lib/manager.js";

process.env.BREAK_MANAGER_URL = "https://dashboard.example/";

test("reports use fixed read endpoints without Fleet credentials", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, "https://dashboard.example/api/breaks");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    assert.equal(options.method, undefined);
    return Response.json([{ name: "Test", empId: "E1", _sheetRow: 33, private: true }]);
  });
  for (const key of ["credentials", "sessions", "../other", "toString", ["breaks"]]) {
    assert.equal((await readManagerReport(key)).records, null);
  }
  assert.equal(fetch.mock.callCount(), 0);
  const { records } = await readManagerReport("breaks");
  assert.equal(records[0].empId, "E1");
  assert.ok(!("private" in records[0]) && !("_sheetRow" in records[0]));
  assert.equal(fetch.mock.callCount(), 1);
});

test("report projection excludes sensitive and internal fields", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    headers: ["Name", "Password", "SessionID", "ApiKey", "AccessToken", "_rowIndex"],
    data: [{ Name: "Test", Password: "example", ApiKey: "example" }],
  }));
  assert.deepEqual((await readManagerReport("shift_log")).records, [{ Name: "Test" }]);
});

test("distinguishes an empty result from a broken feed", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  assert.deepEqual((await readManagerReport("breaks")).records, []);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  const result = await readManagerReport("breaks");
  const { records } = result;
  assert.equal(records, null);
  assert.equal(result.configured, true);
  assert.ok(!("url" in result));
});
