import type { CONTRACT_VERSION } from "./contracts/types.js";

/** Interface only: a future trusted authentication boundary must establish this context.
 * A matching object/type is not proof of authentication. No HTTP payload supplies it. */
export interface AuthenticatedCallerContext {
  readonly installationId: string;
  readonly ownerId: string;
  readonly assistantId: string;
  readonly sessionId: string;
  readonly taskId: string;
}

export interface PortRequest<T> {
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly requestId: string;
  readonly context: AuthenticatedCallerContext;
  readonly payload: T;
}

export type PortResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: "UNAVAILABLE" | "UNAUTHORIZED" | "CONFLICT" | "FAILED" | "UNCERTAIN" };

export interface DomainRecord {
  readonly id: string;
  readonly revision: number;
  readonly data: Readonly<Record<string, unknown>>;
  readonly file?: ManagedFileReference | null;
}

export interface ManagedFileReference {
  readonly id: string;
  readonly sha256: string;
  readonly size: number;
}

/** No SQL handles, database drivers or synchronous database work cross this port. */
export interface PersistencePort {
  readonly contractVersion: typeof CONTRACT_VERSION;
  read(request: PortRequest<{ readonly recordId: string }>): Promise<PortResult<DomainRecord>>;
  write(request: PortRequest<{ readonly record: DomainRecord }>): Promise<PortResult<DomainRecord>>;
}

/** No provider is registered, started or connected by defining this interface. */
export interface CapabilityProviderPort {
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly providerId: string;
  execute(request: PortRequest<{ readonly capabilityId: string; readonly input: Readonly<Record<string, unknown>> }>): Promise<PortResult<Readonly<Record<string, unknown>>>>;
}

export interface CorePorts {
  readonly persistence: PersistencePort;
  readonly capabilities: CapabilityProviderPort;
}
