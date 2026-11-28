export const CONTRACT_VERSION = "1.0.0" as const;

export const LIMITS = Object.freeze({
  bodyBytes: 16_384,
  depth: 8,
  nodes: 256,
  collectionEntries: 32,
  stringBytes: 2_048,
  keyBytes: 64,
  identifierCharacters: 64,
});

export interface Envelope {
  readonly contractVersion: string;
  readonly requestId: string;
  readonly operation: "core.status" | "records.read" | "capability.invoke";
  readonly payload: Record<string, unknown>;
}

export interface StatusRequest extends Envelope {
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly operation: "core.status";
  readonly payload: Record<string, never>;
}

export interface RecordReadRequest extends Envelope {
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly operation: "records.read";
  readonly payload: { readonly recordId: string };
}

export interface CapabilityInvokeRequest extends Envelope {
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly operation: "capability.invoke";
  readonly payload: { readonly capabilityId: string; readonly input: Record<string, unknown> };
}

export type CoreRequest = StatusRequest | RecordReadRequest | CapabilityInvokeRequest;

export const ERROR_MESSAGES = Object.freeze({
  INVALID_REQUEST: "The request does not match the supported contract.",
  UNSUPPORTED_CONTRACT_VERSION: "The contract version is not supported.",
  UNAUTHENTICATED: "Protected operations require authenticated context and remain unavailable.",
  PAYLOAD_TOO_LARGE: "The request exceeds the payload limit.",
  UNSUPPORTED_MEDIA_TYPE: "Only uncompressed application/json requests are supported.",
  NOT_FOUND: "The requested interface is unavailable.",
  INTERNAL_ERROR: "The request could not be completed.",
});

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export interface StatusResult {
  readonly state: "skeleton";
  readonly persistence: "unavailable";
  readonly capabilities: "unavailable";
}

export interface SuccessResponse {
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly requestId: string;
  readonly ok: true;
  readonly result: StatusResult;
}

export interface ErrorResponse {
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly requestId: string;
  readonly ok: false;
  readonly error: { readonly code: ErrorCode; readonly message: string };
}

export type CoreResponse = SuccessResponse | ErrorResponse;
export type RequestValidation =
  | { readonly ok: true; readonly request: CoreRequest }
  | { readonly ok: false; readonly code: ErrorCode; readonly requestId?: string };
