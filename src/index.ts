export { createCore, type Core } from "./core/core.js";
export { createCoreHarness, type CoreHarness } from "./transport/injection.js";
export { CONTRACT_VERSION, LIMITS, type CoreRequest, type CoreResponse, type ErrorCode } from "./contracts/types.js";
export type { AuthenticatedCallerContext, CapabilityProviderPort, CorePorts, DomainRecord, PersistencePort, PortRequest, PortResult } from "./ports.js";
