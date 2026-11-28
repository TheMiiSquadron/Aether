import { makeError } from "../contracts/errors.js";
import { CONTRACT_VERSION, type CoreResponse } from "../contracts/types.js";
import { isCoreResponse, validateRequest } from "../contracts/validation.js";

export interface Core {
  handle(input: unknown): CoreResponse;
}

/** M0-B deliberately has no backend composition or authenticated execution path. */
export function createCore(): Core {
  return Object.freeze({
    handle(input: unknown): CoreResponse {
      const checked = validateRequest(input);
      if (!checked.ok) return makeError(checked.code, checked.requestId);
      const request = checked.request;
      const response: CoreResponse = request.operation === "core.status"
        ? { contractVersion: CONTRACT_VERSION, requestId: request.requestId, ok: true, result: { state: "skeleton", persistence: "unavailable", capabilities: "unavailable" } }
        : makeError("UNAUTHENTICATED", request.requestId);
      return isCoreResponse(response) ? response : makeError("INTERNAL_ERROR");
    },
  });
}
