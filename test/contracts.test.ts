import assert from "node:assert/strict";
import { test } from "node:test";
import { makeError } from "../src/contracts/errors.js";
import { CONTRACT_VERSION, ERROR_MESSAGES, LIMITS, type CoreRequest } from "../src/contracts/types.js";
import { isBoundedJson, isCoreResponse, validateRequest } from "../src/contracts/validation.js";

const base = { contractVersion: CONTRACT_VERSION, requestId: "fixture-1" };
const valid: CoreRequest[] = [
  { ...base, operation: "core.status", payload: {} },
  { ...base, operation: "records.read", payload: { recordId: "synthetic-record" } },
  { ...base, operation: "capability.invoke", payload: { capabilityId: "fixture.echo", input: { nested: [1, true, null] } } },
];

test("all request variants pass with their exact version and preserve input", () => {
  for (const request of valid) {
    const before = JSON.stringify(request);
    const checked = validateRequest(request);
    assert.equal(checked.ok, true);
    assert.equal(JSON.stringify(request), before);
  }
});

test("unsupported versions are distinct from malformed envelopes", () => {
  for (const version of ["0.9.0", "1.0.1", "1.1.0", "2.0.0"]) {
    assert.deepEqual(validateRequest({ ...valid[0], contractVersion: version }), { ok: false, code: "UNSUPPORTED_CONTRACT_VERSION", requestId: "fixture-1" });
  }
  for (const version of [1, null, "1", "1.0.0-unreviewed", "9999.0.0"]) assert.equal(validateRequest({ ...valid[0], contractVersion: version }).ok, false);
});

test("missing, unknown, incorrectly typed and cross-operation fields fail without coercion or removal", () => {
  const cases: unknown[] = [
    null, [], "not an envelope", {},
    { ...valid[0], requestId: "" }, { ...valid[0], requestId: "x".repeat(65) },
    { ...valid[0], requestId: "../private" }, { ...valid[0], operation: "admin.execute" },
    { ...valid[0], payload: [] }, { ...valid[0], payload: { extra: true } },
    { ...valid[1], payload: {} }, { ...valid[1], payload: { recordId: 3 } },
    { ...valid[1], payload: { recordId: "fixture", ownerId: "forged-owner" } },
    { ...valid[2], payload: { capabilityId: "fixture.echo" } },
    { ...valid[2], payload: { capabilityId: "fixture.echo", input: [], schema: {} } },
    { ...valid[0], caller: { authenticated: true } },
  ];
  for (const input of cases) {
    const before = JSON.stringify(input);
    assert.equal(validateRequest(input).ok, false, before);
    assert.equal(JSON.stringify(input), before);
  }
});

test("JSON limits reject depth, node, width, key, string and byte overflows", () => {
  assert.equal(isBoundedJson("x".repeat(LIMITS.stringBytes)), true);
  assert.equal(isBoundedJson("x".repeat(LIMITS.stringBytes + 1)), false);
  assert.equal(isBoundedJson("🌙".repeat(513)), false);
  assert.equal(isBoundedJson(Array.from({ length: 33 }, () => 0)), false);
  assert.equal(isBoundedJson(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [String(i), i]))), false);
  assert.equal(isBoundedJson({ ["x".repeat(65)]: 1 }), false);
  let deep: unknown = 0;
  for (let i = 0; i < LIMITS.depth + 1; i++) deep = { child: deep };
  assert.equal(isBoundedJson(deep), false);
  assert.equal(isBoundedJson(Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => 0))), false);
  assert.equal(isBoundedJson(Array.from({ length: 9 }, () => "x".repeat(2_048))), false);
  assert.equal(isBoundedJson({ within: [0, false, null, "fixture"] }), true);
});

test("non-JSON values, cycles, accessors and pollution keys fail closed", () => {
  const cycle: { next?: unknown } = {}; cycle.next = cycle;
  let getterCalls = 0;
  const accessor = Object.defineProperty({}, "secret", { enumerable: true, get() { getterCalls++; return "not-read"; } });
  const sparse = new Array(3);
  for (const input of [undefined, NaN, Infinity, 1n, () => 1, new Date(), new Map(), cycle, accessor, sparse, { [Symbol("fixture")]: 1 }, JSON.parse('{"__proto__":{"polluted":true}}'), { constructor: {} }, { prototype: {} }]) {
    assert.equal(isBoundedJson(input), false);
  }
  assert.equal(getterCalls, 0);
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
});

test("only fixed reviewed response variants are valid", () => {
  for (const code of Object.keys(ERROR_MESSAGES) as (keyof typeof ERROR_MESSAGES)[]) assert.equal(isCoreResponse(makeError(code)), true);
  assert.equal(isCoreResponse({ ...makeError("INVALID_REQUEST"), debug: "secret-canary" }), false);
  assert.equal(isCoreResponse({ ...makeError("INVALID_REQUEST"), contractVersion: "2.0.0" }), false);
  assert.equal(isCoreResponse({ ...makeError("INVALID_REQUEST"), ok: true }), false);
  assert.equal(isCoreResponse({ ...makeError("INVALID_REQUEST"), error: { code: "UNREVIEWED", message: "fixture" } }), false);
});

test("request content cannot enter schema compilation", () => {
  assert.equal(validateRequest({ ...valid[0], $schema: "https://invalid.example/private-schema", $ref: "https://invalid.example/schema" }).ok, false);
  // Schema-shaped content inside a declared data field remains data, not a schema.
  assert.equal(validateRequest({ ...base, operation: "capability.invoke", payload: { capabilityId: "fixture.echo", input: { $ref: "https://invalid.example/schema", default: "not-applied" } } }).ok, true);
});
