import { Ajv } from "ajv";
import { isBoundedJson } from "../contracts/validation.js";
import { enumSchema, freezeSchema, integerSchema, objectSchema, uuidSchema } from "../control/contracts.js";

export const WORKER_LIMITS = Object.freeze({ workers: 4, startMs: 1000, graceMs: 400, exitMs: 1500, heartbeatMs: 300, lifetimeMs: 3000 });
export const PROFILES = ["complete", "wait", "crash", "ignore-stop", "malformed", "wrong-version", "wrong-binding", "replayed-event", "no-ready", "no-heartbeat", "false-complete"] as const;
export type FixtureProfile = typeof PROFILES[number];
export interface Binding { taskId: string; assignmentId: string; epoch: number }
export interface WorkerCommand extends Binding { version: "1.0.0"; sequence: number; command: "run" | "monitor" | "cancel" | "stop" }
export interface WorkerEvent extends Binding { version: "1.0.0"; sequence: number; pid: number; event: "ready" | "running" | "progress" | "cancel_ack" | "stop_ack" | "completed"; progress: number }
const common = { version: { const: "1.0.0", type: "string" }, taskId: uuidSchema, assignmentId: uuidSchema, epoch: { ...integerSchema, minimum: 1 }, sequence: { ...integerSchema, minimum: 1 } };
const commandSchema = objectSchema({ ...common, command: enumSchema(["run", "monitor", "cancel", "stop"]) });
const eventSchema = objectSchema({ ...common, pid: { ...integerSchema, minimum: 1 }, event: enumSchema(["ready", "running", "progress", "cancel_ack", "stop_ack", "completed"]), progress: { type: "integer", minimum: 0, maximum: 100 } });
freezeSchema(commandSchema); freezeSchema(eventSchema);
const ajv = new Ajv({ strict: true, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true });
const command = ajv.compile<WorkerCommand>(commandSchema), event = ajv.compile<WorkerEvent>(eventSchema);
export const isWorkerCommand = (input: unknown): input is WorkerCommand => isBoundedJson(input) && command(input);
export const isWorkerEvent = (input: unknown): input is WorkerEvent => isBoundedJson(input) && event(input);
export const sameBinding = (a: Binding, b: Binding): boolean => a.taskId === b.taskId && a.assignmentId === b.assignmentId && a.epoch === b.epoch;
