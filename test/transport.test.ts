import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createCoreHarness } from "../src/transport/injection.js";
import { CONTRACT_VERSION, LIMITS } from "../src/contracts/types.js";
import { isCoreResponse } from "../src/contracts/validation.js";

const statusRequest = { contractVersion: CONTRACT_VERSION, requestId: "transport-fixture", operation: "core.status", payload: {} };

test("in-process status request produces a validated response with no listener API", async () => {
  const app = createCoreHarness();
  try {
    assert.equal("listen" in app, false);
    assert.equal("server" in app, false);
    const response = await app.inject({ method: "POST", url: "/v1/requests", payload: statusRequest });
    assert.equal(response.statusCode, 200);
    assert.equal(isCoreResponse(response.json()), true);
    assert.equal(response.json<{ requestId: string }>().requestId, statusRequest.requestId);
    assert.equal(app.listening, false);
  } finally { await app.close(); }
});

test("malformed JSON, poison keys, excess bytes and unsupported media receive sanitized errors", async () => {
  const app = createCoreHarness();
  const secret = "synthetic-error-canary";
  const cases = [
    { raw: '{"invalid": "' + secret, status: 400, code: "INVALID_REQUEST", headers: { "content-type": "application/json" } },
    { raw: '{"__proto__":{"polluted":true}}', status: 400, code: "INVALID_REQUEST", headers: { "content-type": "application/json" } },
    { raw: JSON.stringify({ ...statusRequest, payload: { value: "x".repeat(LIMITS.bodyBytes) } }), status: 413, code: "PAYLOAD_TOO_LARGE", headers: { "content-type": "application/json" } },
    { raw: secret, status: 415, code: "UNSUPPORTED_MEDIA_TYPE", headers: { "content-type": "application/octet-stream" } },
    { raw: secret, status: 415, code: "UNSUPPORTED_MEDIA_TYPE", headers: { "content-type": "text/plain" } },
    { raw: JSON.stringify(statusRequest), status: 415, code: "UNSUPPORTED_MEDIA_TYPE", headers: { "content-type": "application/json", "content-encoding": "gzip" } },
  ];
  try {
    for (const item of cases) {
      const response = await app.inject({ method: "POST", url: "/v1/requests", payload: item.raw, headers: item.headers });
      assert.equal(response.statusCode, item.status);
      assert.equal(isCoreResponse(response.json()), true);
      assert.equal(response.json<{ error: { code: string } }>().error.code, item.code);
      assert.equal(response.body.includes(secret), false);
      assert.equal(response.body.includes("stack"), false);
    }
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
  } finally { await app.close(); }
});

test("incompatible contracts and spoofed headers cannot authorize protected operations", async () => {
  const app = createCoreHarness();
  try {
    for (const operation of ["records.read", "capability.invoke"]) {
      const payload = operation === "records.read" ? { recordId: "fixture-record" } : { capabilityId: "fixture.echo", input: {} };
      for (const headers of [{}, { authorization: "Bearer synthetic-token", "x-owner-id": "claimed-owner", "x-assistant-id": "claimed-assistant" }]) {
        const response = await app.inject({ method: "POST", url: "/v1/requests", headers, payload: { ...statusRequest, operation, payload } });
        assert.equal(response.statusCode, 401);
        assert.equal(response.json<{ error: { code: string } }>().error.code, "UNAUTHENTICATED");
      }
    }
    const incompatible = await app.inject({ method: "POST", url: "/v1/requests", payload: { ...statusRequest, contractVersion: "2.0.0" } });
    assert.equal(incompatible.statusCode, 409);
    assert.equal(incompatible.json<{ error: { code: string } }>().error.code, "UNSUPPORTED_CONTRACT_VERSION");
  } finally { await app.close(); }
});

test("unknown interfaces and incorrect methods return bounded contract errors", async () => {
  const app = createCoreHarness();
  try {
    for (const options of [{ method: "GET" as const, url: "/v1/requests" }, { method: "POST" as const, url: "/v2/requests", payload: statusRequest }, { method: "GET" as const, url: "/private-canary" }]) {
      const response = await app.inject(options);
      assert.equal(response.statusCode, 404);
      assert.equal(isCoreResponse(response.json()), true);
      assert.equal(response.body.includes("private-canary"), false);
    }
  } finally { await app.close(); }
});

test("a rejected batch has no persistence artifacts or native database loading", async () => {
  const fixtureRoot = resolve(".fixtures");
  mkdirSync(fixtureRoot, { recursive: true });
  const fixture = mkdtempSync(join(fixtureRoot, "m0-b-no-effects-"));
  const app = createCoreHarness();
  try {
    for (let i = 0; i < 20; i++) {
      const response = await app.inject({ method: "POST", url: "/v1/requests", payload: { ...statusRequest, operation: "records.read", payload: { recordId: "../" + fixture } } });
      assert.equal(response.statusCode, 400);
    }
    assert.deepEqual(readdirSync(fixture), []);
    assert.equal(Object.keys(createRequire(import.meta.url).cache).some(file => file.includes("better-sqlite3") || file.endsWith("win32-x64.node")), false);
    assert.equal(app.listening, false);
  } finally { await app.close(); }
});
