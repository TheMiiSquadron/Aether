import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const node = join(root, ".tools/node-v26.13.1-win-x64/node.exe");
if (process.platform !== "win32" || process.execPath.toLowerCase() !== node.toLowerCase() || process.version !== "v26.13.1") throw new Error("Qualified isolated runtime required");
const evidence = resolve(".evidence/m0-e/q0-07-follow-up");
mkdirSync(evidence, { recursive: true });
const env = { ...process.env, TEMP: resolve(".cache/tmp"), TMP: resolve(".cache/tmp"), NODE_COMPILE_CACHE: resolve(".cache/node-compile"), PATH: join(root, ".tools/node-v26.13.1-win-x64") + ";" + process.env.PATH };
delete env.NODE_OPTIONS; delete env.NODE_PATH;
function run(name, args) {
  const started = new Date().toISOString();
  const result = spawnSync(node, args, { cwd: root, env, windowsHide: true, timeout: 90000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  appendFileSync(join(evidence, "commands.jsonl"), JSON.stringify({ name, executable: node, args, started, finished: new Date().toISOString(), exitCode: result.status, signal: result.signal, error: result.error?.message, stdout: result.stdout, stderr: result.stderr }) + "\n");
  if (result.stdout) process.stdout.write(result.stdout); if (result.stderr) process.stderr.write(result.stderr);
  if (result.error || result.status !== 0) process.exit(result.status ?? 1);
}
const compiler = resolve("node_modules/typescript/bin/tsc");
run("strict-typecheck", [compiler, "--project", "tsconfig.json", "--pretty", "false", "--noEmit"]);
run("build", [compiler, "--project", "tsconfig.json", "--pretty", "false"]);
run("focused-q0-07", ["--test", "--test-reporter=tap", "--test-timeout=20000", "--test-concurrency=1", "--test-name-pattern=backup|restore|Q0-07", "dist/test/backup-publication.test.js", "dist/test/persistence.test.js"]);
