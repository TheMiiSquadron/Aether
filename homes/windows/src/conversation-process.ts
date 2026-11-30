import { spawn, type ChildProcess } from "node:child_process";
import { checkHelper, plain } from "./trust.js";
import type { ConversationOperation } from "../../../src/conversations/link.js";

/** One live request at a time. Child loss never retries a submitted command. */
export class ConversationProcess {
  private child: ChildProcess | null = null;
  private busy = false;
  private closing = false;
  constructor(private readonly entry: string, private readonly root: string, private readonly entryHash: string) {}
  private start(): ChildProcess {
    checkHelper(this.entry, this.entryHash);
    const child = spawn(process.execPath, [this.entry, this.root], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NODE_|ELECTRON_|AETHER_|npm_config_)/i.test(name))),
    });
    this.child = child;
    child.on("error", () => { if (child.exitCode === null) child.kill(); });
    child.once("exit", () => { if (this.child === child) this.child = null; });
    return child;
  }
  async call(operation: ConversationOperation, payload: Record<string, unknown>, deadline: number, trust: string): Promise<unknown> {
    if (this.closing || this.busy) throw Error("CONVERSATION_STORAGE_BUSY");
    if (Date.now() >= deadline) throw Error("COMMAND_DEADLINE_NOT_SUBMITTED");
    this.busy = true;
    try {
      const child = this.child ?? this.start();
      return await new Promise<unknown>((yes, no) => {
        const done = (error?: Error, result?: unknown) => {
          clearTimeout(timer);
          child.off("message", onMessage);
          child.off("disconnect", onLost);
          child.off("exit", onLost);
          error ? no(error) : yes(result);
        };
        const onLost = () => done(Error("CONVERSATION_OUTCOME_UNCERTAIN"));
        const onMessage = (value: unknown) => {
          if (!plain(value) || typeof value.ok !== "boolean") {
            child.kill();
            done(Error("CONVERSATION_OUTCOME_UNCERTAIN"));
          } else if (value.ok && plain(value.result)) done(undefined, value.result);
          else if (!value.ok && typeof value.error === "string" && /^[A-Z_]+$/.test(value.error)) done(Error(value.error));
          else { child.kill(); done(Error("CONVERSATION_OUTCOME_UNCERTAIN")); }
        };
        const timer = setTimeout(() => {
          child.kill();
          done(Error("CONVERSATION_OUTCOME_UNCERTAIN"));
        }, Math.max(1, deadline - Date.now()));
        child.on("message", onMessage);
        child.once("disconnect", onLost);
        child.once("exit", onLost);
        child.send({ operation, payload, deadline, trust }, error => { if (error) { child.kill(); onLost(); } });
      });
    } finally { this.busy = false; }
  }
  async close(): Promise<void> {
    this.closing = true;
    const child = this.child;
    if (!child) return;
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((yes, no) => {
      const timer = setTimeout(() => {
        child.kill();
        no(Error("CONVERSATION_WORKER_NOT_QUIESCENT"));
      }, 1500);
      child.once("exit", code => { clearTimeout(timer); code === 0 ? yes() : no(Error("CONVERSATION_WORKER_NOT_QUIESCENT")); });
      child.send({ close: true }, error => { if (error) child.kill(); });
    });
  }
  interrupt(): void {
    if (this.busy) this.child?.kill();
  }
}
