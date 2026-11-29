import { isWorkerCommand, PROFILES, sameBinding, WORKER_LIMITS, type Binding, type FixtureProfile, type WorkerEvent } from "./protocol.js";
import { randomUUID } from "node:crypto";

// Fixed trusted fixture: timers and counters only. No driver, record access,
// configurable executable/code, tools, file/network operations or descendants.
let parsed: unknown;
try { parsed = JSON.parse(process.argv[2] ?? "null") as unknown; } catch { process.exit(2); }
if (!parsed || typeof parsed !== "object" || !isWorkerCommand({ ...parsed, version: "1.0.0", sequence: 1, command: "run" }) || !process.send) process.exit(2);
const binding = parsed as Binding, profile = process.argv[3] as FixtureProfile;
if (!PROFILES.includes(profile)) process.exit(2);
let sequence = 0, commandSequence = 0, progress = 0, running = false;
let heartbeat: ReturnType<typeof setInterval> | undefined;
const lifetime = setTimeout(() => process.exit(9), WORKER_LIMITS.lifetimeMs);
function send(event: WorkerEvent["event"], exit = false): void {
  process.send?.({ ...binding, version: "1.0.0", sequence: ++sequence, pid: process.pid, event, progress }, error => { if (error) process.exit(3); if (exit) process.exit(0); });
}
process.on("message", (input: unknown) => {
  if (!isWorkerCommand(input) || !sameBinding(binding, input) || input.sequence <= commandSequence) process.exit(4);
  commandSequence = input.sequence;
  if (input.command === "run") {
    if (running) process.exit(4);
    running = true; send("running");
    if (profile === "crash") { setTimeout(() => process.exit(7), 20); return; }
    if (profile === "malformed") { process.send?.({ invalid: "synthetic-message-canary" }); return; }
    if (profile === "wrong-version") { process.send?.({ ...binding, version: "9.0.0", sequence: ++sequence, pid: process.pid, event: "progress", progress: 1 }); return; }
    if (profile === "wrong-binding") { process.send?.({ ...binding, assignmentId: randomUUID(), version: "1.0.0", sequence: ++sequence, pid: process.pid, event: "progress", progress: 1 }); return; }
    if (profile === "replayed-event") { process.send?.({ ...binding, version: "1.0.0", sequence, pid: process.pid, event: "progress", progress: 1 }); return; }
    if (profile !== "no-heartbeat") heartbeat = setInterval(() => { progress = Math.min(progress + 1, 90); send("progress"); }, 25);
    if (profile === "complete" || profile === "false-complete") setTimeout(() => {
      progress = 100;
      if (profile === "complete" && heartbeat) clearInterval(heartbeat);
      send("completed", profile === "complete");
    }, 80);
  } else if (input.command === "monitor") { if (!running) process.exit(4); send("progress"); }
  else {
    send(input.command === "cancel" ? "cancel_ack" : "stop_ack", profile !== "ignore-stop");
  }
});
process.on("disconnect", () => { clearTimeout(lifetime); if (heartbeat) clearInterval(heartbeat); process.exit(0); });
if (profile !== "no-ready") send("ready");
