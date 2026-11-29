import { createPersistenceHarness } from "../../src/persistence/supervisor.js";
import { createFixtureWorkerManager } from "../../src/workers/supervisor.js";

const root = process.argv[2];
if (!root || !process.send) process.exit(2);
const persistence = await createPersistenceHarness({ root });
const session = await persistence.session();
await persistence.admin({ kind: "task.state", taskId: session.context.taskId, state: "active", resume: true });
const manager = createFixtureWorkerManager(persistence);
const worker = await manager.start(session.context.taskId, "wait");
if (process.argv[3] === "stopped") await persistence.admin({ kind: "task.state", taskId: session.context.taskId, state: "stopped", resume: false });
if (process.argv[3] === "paused") await persistence.admin({ kind: "task.state", taskId: session.context.taskId, state: "paused", resume: false });
if (process.argv[3] === "uncertain") await persistence.admin({ kind: "assignment.finish", taskId: session.context.taskId, assignmentId: worker.snapshot().assignmentId, epoch: worker.snapshot().epoch, outcome: "uncertain" });
process.send(worker.snapshot());
process.on("message", input => { if (input === "crash") process.exit(87); });
