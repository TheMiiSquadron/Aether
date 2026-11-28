import { Ajv } from "ajv";
import { capabilityRequestSchema, envelopeSchema, errorResponseSchema, recordReadRequestSchema, statusRequestSchema, successResponseSchema } from "./schemas.js";
import { CONTRACT_VERSION, LIMITS, type CoreResponse, type RequestValidation } from "./types.js";

// No loadSchema callback, schema registration API, custom keywords or remote refs.
const ajv = new Ajv({ strict: true, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true });
const envelope = ajv.compile(envelopeSchema);
const status = ajv.compile(statusRequestSchema);
const recordRead = ajv.compile(recordReadRequestSchema);
const capability = ajv.compile(capabilityRequestSchema);
const success = ajv.compile(successResponseSchema);
const error = ajv.compile(errorResponseSchema);

/** Bounds the JSON tree before schema validation. Accessors/cycles/exotic objects fail closed. */
export function isBoundedJson(input: unknown): boolean {
  const stack = [{ value: input, depth: 0 }];
  const seen = new WeakSet<object>();
  let nodes = 0;
  try {
    while (stack.length > 0) {
      const item = stack.pop();
      if (!item || ++nodes > LIMITS.nodes || item.depth > LIMITS.depth) return false;
      const { value, depth } = item;
      if (value === null || typeof value === "boolean") continue;
      if (typeof value === "string") { if (Buffer.byteLength(value, "utf8") > LIMITS.stringBytes) return false; continue; }
      if (typeof value === "number") { if (!Number.isFinite(value)) return false; continue; }
      if (typeof value !== "object" || seen.has(value) || Object.getOwnPropertySymbols(value).length > 0) return false;
      seen.add(value);
      const array = Array.isArray(value);
      if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
      if (array && value.length > LIMITS.collectionEntries) return false;
      const keys = Object.getOwnPropertyNames(value).filter(key => !(array && key === "length"));
      if (keys.length > LIMITS.collectionEntries || (array && keys.length !== value.length)) return false;
      for (const key of keys) {
        if (Buffer.byteLength(key, "utf8") > LIMITS.keyBytes || ["__proto__", "constructor", "prototype"].includes(key)) return false;
        if (array && !/^(0|[1-9][0-9]*)$/.test(key)) return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return false;
        stack.push({ value: descriptor.value as unknown, depth: depth + 1 });
      }
    }
    return Buffer.byteLength(JSON.stringify(input), "utf8") <= LIMITS.bodyBytes;
  } catch { return false; }
}

export function validateRequest(input: unknown): RequestValidation {
  if (!isBoundedJson(input) || !envelope(input)) return { ok: false, code: "INVALID_REQUEST" };
  if (input.contractVersion !== CONTRACT_VERSION) return { ok: false, code: "UNSUPPORTED_CONTRACT_VERSION", requestId: input.requestId };
  if (status(input) || recordRead(input) || capability(input)) return { ok: true, request: input };
  return { ok: false, code: "INVALID_REQUEST", requestId: input.requestId };
}

export function isCoreResponse(input: unknown): input is CoreResponse {
  return isBoundedJson(input) && (success(input) || error(input));
}
