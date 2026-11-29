import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import type { PersistenceHarness } from "../persistence/supervisor.js";
import { StorageError } from "../persistence/protocol.js";
import type { TaskView } from "../control/contracts.js";
import { isWorkerEvent, PROFILES, sameBinding, WORKER_LIMITS, type Binding, type FixtureProfile, type WorkerCommand } from "./protocol.js";

export interface WorkerView extends Binding {
  pid: number | null;
  state: "starting" | "running" | "cancel_requested" | "stop_requested" | "completed" | "cancelled" | "stopped" | "failed" | "uncertain";
  exitConfirmed: boolean; progress: number; reason: "NONE" | "PROTOCOL" | "TIMEOUT" | "PROCESS_EXIT" | "UNVERIFIABLE" | "AUDIT_UNAVAILABLE";
}
export interface FixtureWorker {
  snapshot(): WorkerView;
  monitor(): WorkerView;
  requestCancel(): Promise<WorkerView>;
  requestStop(): Promise<WorkerView>;
  cancel(): Promise<WorkerView>;
  stop(): Promise<WorkerView>;
  wait(): Promise<WorkerView>;
}

/** Owned fixed fixtures only; adapted owned-child/observed-exit invariants from
 * Selene coreLifecycle, with durable claims/fencing and validated messages added. */
export function createFixtureWorkerManager(persistence: PersistenceHarness) {
  const workers = new Map<string, FixtureWorker>(), starting = new Set<string>();
  let closed = false;
  async function getTask(taskId: string): Promise<TaskView> {
    const result = await persistence.admin({ kind: "task.get", taskId });
    if (result.kind !== "task") throw new StorageError("UNAVAILABLE");
    return result.task;
  }
  async function start(taskId: string, profile: FixtureProfile = "complete"): Promise<FixtureWorker> {
    if (closed || !PROFILES.includes(profile) || workers.size + starting.size >= WORKER_LIMITS.workers || workers.has(taskId) || starting.has(taskId)) throw new StorageError("CONFLICT");
    starting.add(taskId);
    let task: TaskView;
    try {
      const claimed = await persistence.admin({ kind: "assignment.claim", taskId });
      if (claimed.kind !== "task" || !claimed.task.assignmentId) throw new StorageError("UNAVAILABLE");
      task = claimed.task;
    } catch (error) { starting.delete(taskId); throw error; }
    if (closed) { starting.delete(taskId); await persistence.admin({ kind: "assignment.reconcile", taskId }); throw new StorageError("UNAVAILABLE"); }
    const binding: Binding = { taskId, assignmentId: task.assignmentId!, epoch: task.epoch };
    const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const runtime = join(workspace, ".tools/node-v26.13.1-win-x64/node.exe");
    if (process.version !== "v26.13.1" || process.execPath.toLowerCase() !== runtime.toLowerCase()) { starting.delete(taskId); throw new StorageError("INCOMPATIBLE"); }
    const child = fork(fileURLToPath(new URL("./fixture.js", import.meta.url)), [JSON.stringify(binding), profile], { execPath: runtime, execArgv: [], windowsHide: true, serialization: "json", stdio: ["ignore", "ignore", "ignore", "ipc"], env: { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", PATH: dirname(runtime), TEMP: join(workspace, ".cache/tmp"), TMP: join(workspace, ".cache/tmp"), NODE_COMPILE_CACHE: join(workspace, ".cache/node-compile") } });
    let view: WorkerView = { ...binding, pid: child.pid ?? null, state: "starting", exitConfirmed: false, progress: 0, reason: "NONE" };
    let eventSequence = 0, commandSequence = 0, readySeen = false, reportedComplete = false, startedOk = false, readyDelivered = false;
    let lastEvent = Date.now(), requested: "cancelled" | "stopped" | undefined;
    let finishResolve: (view: WorkerView) => void = () => undefined;
    const finished = new Promise<WorkerView>(resolve => { finishResolve = resolve; });
    let readyResolve: () => void = () => undefined, readyReject: (error: Error) => void = () => undefined;
    const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    let grace: ReturnType<typeof setTimeout> | undefined, exitDeadline: ReturnType<typeof setTimeout> | undefined;
    const snapshot = (): WorkerView => Object.freeze({ ...view });
    const clearTimers = (): void => { clearTimeout(startTimer); clearInterval(monitorTimer); if (grace) clearTimeout(grace); if (exitDeadline) clearTimeout(exitDeadline); };
    function send(command: WorkerCommand["command"]): void {
      if (!child.connected || view.exitConfirmed) return;
      child.send({ ...binding, version: "1.0.0", sequence: ++commandSequence, command }, error => { if (error) failOwned("PROCESS_EXIT"); });
    }
    function scheduleTermination(): void {
      if (!grace) grace = setTimeout(() => { child.kill(); }, WORKER_LIMITS.graceMs);
      if (!exitDeadline) exitDeadline = setTimeout(() => {
        view = { ...view, state: "uncertain", reason: "UNVERIFIABLE" };
        readyReject(new StorageError("UNCERTAIN")); finishResolve(snapshot());
        void persistence.admin({ kind: "assignment.finish", ...binding, outcome: "uncertain" }).catch(() => undefined);
      }, WORKER_LIMITS.exitMs);
    }
    function failOwned(reason: WorkerView["reason"]): void {
      if (view.exitConfirmed) return;
      view = { ...view, reason };
      readyReject(new StorageError("UNAVAILABLE"));
      scheduleTermination(); child.kill();
    }
    const startTimer = setTimeout(() => failOwned("TIMEOUT"), WORKER_LIMITS.startMs);
    const monitorTimer = setInterval(() => {
      if (startedOk && !view.exitConfirmed && Date.now() - lastEvent > WORKER_LIMITS.heartbeatMs) failOwned("TIMEOUT");
    }, 50);
    child.on("message", (input: unknown) => {
      if (view.exitConfirmed) return;
      if (!isWorkerEvent(input) || !sameBinding(input, binding) || input.pid !== child.pid || input.sequence <= eventSequence) { failOwned("PROTOCOL"); return; }
      eventSequence = input.sequence; lastEvent = Date.now();
      view = { ...view, progress: input.progress };
      if (input.event === "ready") {
        if (readySeen || startedOk) { failOwned("PROTOCOL"); return; }
        readySeen = true;
        void (async () => {
          if (child.pid === undefined) throw new StorageError("UNAVAILABLE");
          await persistence.admin({ kind: "assignment.bind", ...binding, pid: child.pid });
          const current = await getTask(taskId);
          if (current.state !== "active" || current.assignmentId !== binding.assignmentId || current.epoch !== binding.epoch) throw new StorageError("UNAUTHORIZED");
          send("run");
        })().catch(() => failOwned("UNVERIFIABLE"));
      } else if (input.event === "running") {
        if (!readySeen || startedOk) { failOwned("PROTOCOL"); return; }
        startedOk = true;
        void persistence.admin({ kind: "assignment.running", ...binding }).then(() => {
          if (view.exitConfirmed || view.reason !== "NONE" || requested) return;
          clearTimeout(startTimer); view = { ...view, state: "running" }; readyDelivered = true; readyResolve();
        }).catch(() => failOwned("UNVERIFIABLE"));
      } else if (!startedOk) failOwned("PROTOCOL");
      else if ((input.event === "cancel_ack" && requested !== "cancelled") || (input.event === "stop_ack" && requested !== "stopped")) failOwned("PROTOCOL");
      else if (input.event === "completed") { reportedComplete = true; scheduleTermination(); }
      // cancel_ack/stop_ack never confirms exit or a terminal state.
    });
    child.once("error", () => failOwned("PROCESS_EXIT"));
    child.once("exit", (code, signal) => {
      clearTimers();
      const outcome = reportedComplete && code === 0 && signal === null && view.reason === "NONE" ? "completed" : requested ?? "failed";
      view = { ...view, exitConfirmed: true, state: outcome, reason: outcome === "failed" && view.reason === "NONE" ? "PROCESS_EXIT" : view.reason };
      if (!readyDelivered) readyReject(new StorageError("UNAVAILABLE"));
      void (async () => {
        try { await persistence.admin({ kind: "assignment.finish", ...binding, outcome }); }
        catch { view = { ...view, state: "uncertain", reason: view.reason === "AUDIT_UNAVAILABLE" ? "AUDIT_UNAVAILABLE" : "UNVERIFIABLE" }; }
        workers.delete(taskId); starting.delete(taskId);
        finishResolve(snapshot());
      })();
    });
    async function requestTermination(outcome: "cancelled" | "stopped"): Promise<WorkerView> {
      if (view.exitConfirmed) return snapshot();
      let stopped = outcome === "stopped" || requested === "stopped";
      try {
        const current = await getTask(taskId);
        if (view.exitConfirmed) return snapshot();
        stopped = stopped || current.state === "stopped";
        const control = await persistence.admin({ kind: "task.state", taskId, state: stopped ? "stopped" : "paused", resume: false });
        if (control.kind === "restricted") view = { ...view, reason: "AUDIT_UNAVAILABLE" };
      } catch {
        // Always control the owned child even when intent/final audit cannot persist.
        view = { ...view, reason: "UNVERIFIABLE" };
      }
      if (view.exitConfirmed) return snapshot();
      requested = stopped ? "stopped" : "cancelled";
      view = { ...view, state: stopped ? "stop_requested" : "cancel_requested" };
      send(stopped ? "stop" : "cancel"); scheduleTermination();
      return snapshot();
    }
    const handle: FixtureWorker = Object.freeze({ snapshot, monitor: () => { send("monitor"); return snapshot(); }, requestCancel: () => requestTermination("cancelled"), requestStop: () => requestTermination("stopped"), cancel: async () => { await requestTermination("cancelled"); return finished; }, stop: async () => { await requestTermination("stopped"); return finished; }, wait: () => finished });
    workers.set(taskId, handle); starting.delete(taskId);
    try { await ready; return handle; }
    catch (error) { await finished; throw error; }
  }
  return Object.freeze({
    start,
    getTask,
    async pause(taskId: string) { const worker = workers.get(taskId); return worker ? worker.cancel() : persistence.admin({ kind: "task.state", taskId, state: "paused", resume: false }); },
    async stop(taskId: string) { const worker = workers.get(taskId); return worker ? worker.stop() : persistence.admin({ kind: "task.state", taskId, state: "stopped", resume: false }); },
    async resume(taskId: string): Promise<void> { await persistence.admin({ kind: "task.state", taskId, state: "active", resume: true }); },
    async reconcile(taskId: string): Promise<TaskView> { const result = await persistence.admin({ kind: "assignment.reconcile", taskId }); if (result.kind !== "task") throw new StorageError("UNAVAILABLE"); return result.task; },
    async close(): Promise<void> { closed = true; const results = await Promise.all([...workers.values()].map(worker => worker.cancel())); if (results.some(result => !result.exitConfirmed || result.state === "uncertain")) throw new StorageError("UNCERTAIN"); },
  });
}
