// Fixed, payload-free failure metadata. Never serialize error.message, stack,
// filenames, SQL, record content, caller credentials or arbitrary object fields.
export const BACKUP_STAGES = ["backup.capture", "backup.normalize", "backup.files", "backup.database-read", "backup.manifest.open", "backup.manifest.write", "backup.manifest.flush", "backup.manifest.close", "backup.verify.read", "backup.verify.open", "backup.verify.check", "backup.verify.files", "backup.verify.close", "backup.publish", "restore.manifest-read", "restore.verify-source.read", "restore.verify-source.open", "restore.verify-source.check", "restore.verify-source.files", "restore.verify-source.close", "restore.stage", "restore.verify-stage.read", "restore.verify-stage.open", "restore.verify-stage.check", "restore.verify-stage.files", "restore.verify-stage.close", "restore.publish"] as const;
export const PUBLICATION_STAGES = ["backup.publish.guard", "backup.publish.rename", "restore.publish.guard", "restore.publish.rename", "backup.publish.commit", "restore.publish.commit"] as const;
export type DiagnosticPhase = typeof BACKUP_STAGES[number] | typeof PUBLICATION_STAGES[number];
export interface PublicationState { workerPid: number; elapsedMs: number; before: { source: string; destination: string }; after: { source: string; destination: string } }
export function safeFailure(error: unknown): { name: string; code: string; syscall?: string; errno?: number } {
  const candidate: unknown = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const known = ["INVALID_REQUEST", "INCOMPATIBLE", "UNAUTHORIZED", "CONFLICT", "FAILED", "UNCERTAIN", "UNAVAILABLE", "RECOVERY_REQUIRED", "CANCELLED", "DEADLINE_EXCEEDED"];
  const code = typeof candidate === "string" && (/^(E[A-Z_]{1,40}|SQLITE_[A-Z_]{1,40})$/.test(candidate) || known.includes(candidate)) ? candidate : "UNCLASSIFIED";
  const name = error instanceof Error && ["Error", "SqliteError", "TypeError", "RangeError", "SyntaxError", "StorageError"].includes(error.name) ? error.name : "Unknown";
  const syscall = error && typeof error === "object" && "syscall" in error && typeof error.syscall === "string" && ["rename", "link", "unlink", "lstat", "stat", "open", "close", "fsync", "read", "write"].includes(error.syscall) ? error.syscall : undefined;
  const errno = error && typeof error === "object" && "errno" in error && typeof error.errno === "number" && Number.isSafeInteger(error.errno) ? error.errno : undefined;
  return { name, code, ...(syscall === undefined ? {} : { syscall }), ...(errno === undefined ? {} : { errno }) };
}
export function createFailureTracker() {
  let failures: ({ phase: DiagnosticPhase; publication?: PublicationState } & ReturnType<typeof safeFailure>)[] = [];
  const record = (phase: DiagnosticPhase, error: unknown, publication?: PublicationState): void => { if (failures.length < 4) failures.push({ phase, ...safeFailure(error), ...(publication ? { publication } : {}) }); };
  return {
    reset(): void { failures = []; },
    snapshot: () => failures.map(row => ({ ...row })),
    run<T>(phase: DiagnosticPhase, action: () => T, publication?: () => PublicationState): T { try { return action(); } catch (error) { record(phase, error, publication?.()); throw error; } },
    async runAsync<T>(phase: DiagnosticPhase, action: () => Promise<T>): Promise<T> { try { return await action(); } catch (error) { record(phase, error); throw error; } },
  };
}
