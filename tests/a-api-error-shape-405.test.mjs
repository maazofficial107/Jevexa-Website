import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

const env = { JEVEXA_ENVIRONMENT: "production" };

async function call(path, method, body) {
  return worker.fetch(new Request(`https://jevexaai.com${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  }), env);
}

test("405 responses carry Allow and unified error shape", async () => {
  const cases = [
    ["/api/contact", "GET", "POST, OPTIONS"],
    ["/api/chat", "GET", "POST, OPTIONS"],
    ["/api/guest/status", "POST", "GET, HEAD, OPTIONS"],
    ["/api/credits/pricing", "POST", "GET, HEAD"],
    ["/api/billing/status", "POST", "GET, HEAD"],
    ["/api/admin/contacts", "POST", "GET, HEAD"],
    ["/api/telemetry/event", "GET", "POST, OPTIONS"],
    ["/api/health", "POST", "GET, HEAD"]
  ];
  for (const [path, method, allow] of cases) {
    const res = await call(path, method, method === "POST" ? {} : undefined);
    assert.equal(res.status, 405, `${method} ${path}`);
    assert.equal(res.headers.get("Allow"), allow, `${method} ${path} Allow`);
    const body = await res.json();
    assert.deepEqual(
      { ok: body.ok, code: body.code, error: body.error },
      { ok: false, code: "method_not_allowed", error: "Method not allowed." },
      `${method} ${path} shape`
    );
  }
});

test("config.js 405 carries Allow", async () => {
  const res = await call("/config.js", "POST", {});
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("Allow"), "GET, HEAD");
});

test("non-405 API errors use unified ok/code/error shape", async () => {
  const bad = await call("/api/contact", "POST", { name: "", email: "bad", message: "" });
  assert.equal(bad.status, 400);
  const badBody = await bad.json();
  assert.equal(badBody.ok, false);
  assert.equal(badBody.code, "bad_request");
  assert.equal(typeof badBody.error, "string");
  assert.ok(badBody.error.length > 0);

  const missing = await call("/api/does-not-exist", "GET");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), {
    ok: false,
    code: "not_found",
    error: "API endpoint not found"
  });
});

test("no bare 405 JSON responses remain in worker/modules", async () => {
  for (const file of ["worker.js", "files-storage.mjs", "telemetry.mjs", "webhooks.mjs"]) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /json\(\{ error: "Method not allowed\." \}, 405\)/, file);
    assert.match(source, /Allow/, file);
  }
  const polar = await readFile(new URL("../polar.mjs", import.meta.url), "utf8");
  assert.match(polar, /res\.headers\.set\("Allow", allowedMethod\)/);
});
