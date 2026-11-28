import assert from "node:assert/strict";
import { test } from "node:test";
import { createCore } from "../src/core/core.js";
import { CONTRACT_VERSION } from "../src/contracts/types.js";
import { isCoreResponse } from "../src/contracts/validation.js";

const core = createCore();
const base = { contractVersion: CONTRACT_VERSION, requestId: "core-fixture" };

test("Core status reports only the implemented skeleton", () => {
  const response = core.handle({ ...base, operation: "core.status", payload: {} });
  assert.deepEqual(response, { ...base, ok: true, result: { state: "skeleton", persistence: "unavailable", capabilities: "unavailable" } });
  assert.equal(isCoreResponse(response), true);
});

test("protected requests stay unavailable, including claimed actor context", () => {
  for (const request of [
    { ...base, operation: "records.read", payload: { recordId: "fixture-record" } },
    { ...base, operation: "capability.invoke", payload: { capabilityId: "fixture.echo", input: {} } },
  ]) {
    const response = core.handle(request);
    assert.equal(response.ok, false);
    if (!response.ok) assert.equal(response.error.code, "UNAUTHENTICATED");
    assert.equal(isCoreResponse(response), true);
    const forged = core.handle({ ...request, context: { ownerId: "claimed-owner", authenticated: true } });
    assert.equal(forged.ok, false);
    if (!forged.ok) assert.equal(forged.error.code, "INVALID_REQUEST");
  }
});

test("Core rejects incompatible versions and malformed data without leaking it", () => {
  const secret = "synthetic-secret-canary";
  for (const request of [
    { ...base, operation: "records.read", payload: { recordId: secret, debug: secret } },
    { ...base, contractVersion: "2.0.0", operation: "capability.invoke", payload: { input: { secret } } },
  ]) {
    const response = core.handle(request);
    assert.equal(response.ok, false);
    assert.equal(JSON.stringify(response).includes(secret), false);
    assert.equal(isCoreResponse(response), true);
  }
});

