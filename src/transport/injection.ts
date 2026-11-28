import Fastify, { type InjectOptions, type LightMyRequestResponse } from "fastify";
import { createCore } from "../core/core.js";
import { makeError, statusForError } from "../contracts/errors.js";
import { LIMITS, type CoreResponse } from "../contracts/types.js";
import { isCoreResponse } from "../contracts/validation.js";

export interface CoreHarness {
  inject(options: InjectOptions): Promise<LightMyRequestResponse>;
  close(): Promise<void>;
  readonly listening: boolean;
}

/** Exposes injection/close only, with no listen() or underlying server handle. */
export function createCoreHarness(): CoreHarness {
  const core = createCore();
  // logger:false selects Fastify's null logger, including request logs.
  const app = Fastify({ logger: false, requestIdHeader: false, bodyLimit: LIMITS.bodyBytes, onProtoPoisoning: "error", onConstructorPoisoning: "error" });
  app.removeContentTypeParser("text/plain");
  app.addHook("onRequest", async (request, reply) => {
    const encoding = request.headers["content-encoding"];
    if (encoding !== undefined && encoding !== "identity") {
      const response = makeError("UNSUPPORTED_MEDIA_TYPE");
      await reply.code(415).send(response);
    }
  });
  app.setErrorHandler((failure, _request, reply) => {
    const errorCode: unknown = typeof failure === "object" && failure !== null && "code" in failure ? failure.code : undefined;
    const statusCode: unknown = typeof failure === "object" && failure !== null && "statusCode" in failure ? failure.statusCode : undefined;
    const code = errorCode === "FST_ERR_CTP_BODY_TOO_LARGE" ? "PAYLOAD_TOO_LARGE"
      : errorCode === "FST_ERR_CTP_INVALID_MEDIA_TYPE" ? "UNSUPPORTED_MEDIA_TYPE"
      : statusCode === 400 ? "INVALID_REQUEST" : "INTERNAL_ERROR";
    const response = makeError(code);
    void reply.code(statusForError(code)).send(response);
  });
  app.setNotFoundHandler((_request, reply) => {
    void reply.code(404).send(makeError("NOT_FOUND"));
  });
  app.post("/v1/requests", async (request, reply) => {
    const response: CoreResponse = core.handle(request.body);
    if (!isCoreResponse(response)) return reply.code(500).send(makeError("INTERNAL_ERROR"));
    return reply.code(response.ok ? 200 : statusForError(response.error.code)).send(response);
  });
  return Object.freeze({
    inject: async (options: InjectOptions): Promise<LightMyRequestResponse> => app.inject(options),
    close: async (): Promise<void> => app.close(),
    get listening(): boolean { return app.server.listening; },
  });
}
