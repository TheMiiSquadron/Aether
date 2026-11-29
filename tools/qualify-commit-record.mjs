import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
const root = resolve("."), node = resolve(".tools/node-v26.13.1-win-x64/node.exe"), evidence = resolve(".evidence/m0-e-commit-record");
if (process.version !== "v26.13.1" || process.execPath.toLowerCase() !== node.toLowerCase()) throw new Error("Qualified runtime required");
const env = { ...process.env, AETHER_QUALIFY_COMMIT: "1", TEMP: resolve(".cache/tmp"), TMP: resolve(".cache/tmp"), NODE_COMPILE_CACHE: resolve(".cache/node-compile"), PATH: join(root, ".tools/node-v26.13.1-win-x64") + ";" + process.env.PATH };
delete env.NODE_OPTIONS; delete env.NODE_PATH;
function run(name, args) {
  const started = new Date().toISOString();
  const result = spawnSync(node, args, { cwd: root, env, windowsHide: true, timeout: name === "tests" ? 180000 : 60000, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  appendFileSync(join(evidence, "commands.jsonl"), JSON.stringify({ name, executable: node, args, started, ended: new Date().toISOString(), exitCode: result.status, signal: result.signal, error: result.error?.message, stdout: result.stdout, stderr: result.stderr }) + "\n");
  process.stdout.write(result.stdout ?? ""); process.stderr.write(result.stderr ?? "");
  if (result.error || result.status !== 0) process.exit(result.status ?? 1);
}
const compiler = resolve("node_modules/typescript/bin/tsc");
run("typecheck", [compiler, "-p", "tsconfig.json", "--pretty", "false", "--noEmit"]);
run("build", [compiler, "-p", "tsconfig.json", "--pretty", "false"]);
if (!process.argv.includes("--compile-only")) {
  const files = readdirSync(resolve("dist/test")).filter(name => name.endsWith(".test.js") && (process.argv.includes("--full") || name === "commit-record.test.js")).sort().map(name => resolve("dist/test", name));
  run("tests", ["--test", "--test-reporter=tap", "--test-concurrency=1", "--test-timeout=20000", ...(process.argv.includes("--native-only") ? ["--test-name-pattern=native held child"] : []), ...files]);
}
