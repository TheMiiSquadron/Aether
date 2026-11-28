import { randomUUID } from "node:crypto";
import { CONTRACT_VERSION, ERROR_MESSAGES, type ErrorCode, type ErrorResponse } from "./types.js";

export function makeError(code: ErrorCode, requestId: string = randomUUID()): ErrorResponse {
  return { contractVersion: CONTRACT_VERSION, requestId, ok: false, error: { code, message: ERROR_MESSAGES[code] } };
}

export function statusForError(code: ErrorCode): number {
  switch (code) {
    case "INVALID_REQUEST": return 400;
    case "UNSUPPORTED_CONTRACT_VERSION": return 409;
    case "UNAUTHENTICATED": return 401;
    case "PAYLOAD_TOO_LARGE": return 413;
    case "UNSUPPORTED_MEDIA_TYPE": return 415;
    case "NOT_FOUND": return 404;
    case "INTERNAL_ERROR": return 500;
  }
}
