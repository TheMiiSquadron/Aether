import type { JSONSchemaType } from "ajv";
import {
  CONTRACT_VERSION, ERROR_MESSAGES, LIMITS,
  type CapabilityInvokeRequest, type Envelope, type ErrorCode, type ErrorResponse,
  type RecordReadRequest, type StatusRequest, type SuccessResponse,
} from "./types.js";

const identifier = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$", maxLength: LIMITS.identifierCharacters } as const;
const version = { type: "string", const: CONTRACT_VERSION } as const;
const common = { contractVersion: version, requestId: identifier } as const;
const dialect = "http://json-schema.org/draft-07/schema#";

// JSONSchemaType checks these schema/type counterparts during strict compilation.
// This module is the fixed schema admission list; callers cannot add schemas.
export const envelopeSchema: JSONSchemaType<Envelope> = {
  $schema: dialect,
  type: "object", additionalProperties: false,
  required: ["contractVersion", "requestId", "operation", "payload"],
  properties: {
    contractVersion: { type: "string", pattern: "^[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}$", maxLength: 11 },
    requestId: identifier,
    operation: { type: "string", enum: ["core.status", "records.read", "capability.invoke"] },
    payload: { type: "object", required: [], additionalProperties: true },
  },
};

export const statusRequestSchema: JSONSchemaType<StatusRequest> = {
  $schema: dialect, type: "object", additionalProperties: false,
  required: ["contractVersion", "requestId", "operation", "payload"],
  properties: { ...common, operation: { type: "string", const: "core.status" }, payload: { type: "object", required: [], additionalProperties: false } },
};

export const recordReadRequestSchema: JSONSchemaType<RecordReadRequest> = {
  $schema: dialect, type: "object", additionalProperties: false,
  required: ["contractVersion", "requestId", "operation", "payload"],
  properties: {
    ...common, operation: { type: "string", const: "records.read" },
    payload: { type: "object", additionalProperties: false, required: ["recordId"], properties: { recordId: identifier } },
  },
};

export const capabilityRequestSchema: JSONSchemaType<CapabilityInvokeRequest> = {
  $schema: dialect, type: "object", additionalProperties: false,
  required: ["contractVersion", "requestId", "operation", "payload"],
  properties: {
    ...common, operation: { type: "string", const: "capability.invoke" },
    payload: {
      type: "object", additionalProperties: false, required: ["capabilityId", "input"],
      properties: { capabilityId: identifier, input: { type: "object", required: [], additionalProperties: true } },
    },
  },
};

export const successResponseSchema: JSONSchemaType<SuccessResponse> = {
  $schema: dialect, type: "object", additionalProperties: false,
  required: ["contractVersion", "requestId", "ok", "result"],
  properties: {
    ...common, ok: { type: "boolean", const: true },
    result: {
      type: "object", additionalProperties: false, required: ["state", "persistence", "capabilities"],
      properties: { state: { type: "string", const: "skeleton" }, persistence: { type: "string", const: "unavailable" }, capabilities: { type: "string", const: "unavailable" } },
    },
  },
};

export const errorResponseSchema: JSONSchemaType<ErrorResponse> = {
  $schema: dialect, type: "object", additionalProperties: false,
  required: ["contractVersion", "requestId", "ok", "error"],
  properties: {
    ...common, ok: { type: "boolean", const: false },
    error: {
      type: "object", additionalProperties: false, required: ["code", "message"],
      properties: { code: { type: "string", enum: Object.keys(ERROR_MESSAGES) as ErrorCode[] }, message: { type: "string", minLength: 1, maxLength: 128 } },
    },
  },
};

function freezeSchema(value: unknown): void {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeSchema(child);
    Object.freeze(value);
  }
}
for (const schema of [envelopeSchema, statusRequestSchema, recordReadRequestSchema, capabilityRequestSchema, successResponseSchema, errorResponseSchema]) freezeSchema(schema);
