import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const action = process.argv[2];
if (!["build", "typecheck", "test", "verify", "qualify"].includes(action)) {
  console.error("Use build, typecheck, test, verify, or qualify.");
  process.exit(2);
}
const runtime = join(root, ".tools", "node-v26.13.1-win-x64");
const node = join(runtime, "node.exe");
const compiler = join(root, "node_modules", "typescript", "bin", "tsc");
if (process.platform !== "win32" || !existsSync(node) || !existsSync(compiler)) {
  console.error("The qualified Windows x64 runtime and locked dependencies are required. Nothing was installed.");
  process.exit(2);
}
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.toLowerCase().startsWith("npm_config_") || ["NODE_OPTIONS", "NODE_PATH", "NODE_COMPILE_CACHE"].includes(key)) delete env[key];
}
Object.assign(env, {
  PATH: runtime + ";" + (env.PATH ?? env.Path ?? ""),
  TEMP: join(root, ".cache", "tmp"), TMP: join(root, ".cache", "tmp"),
  NODE_COMPILE_CACHE: join(root, ".cache", "node-compile"),
  NPM_CONFIG_CACHE: join(root, ".cache", "npm"),
  NPM_CONFIG_USERCONFIG: join(root, ".cache", "npm-user.npmrc"),
  NPM_CONFIG_GLOBALCONFIG: join(root, ".cache", "npm-global.npmrc"),
  CI: "true", AETHER_QUALIFY_FINAL: "1",
});
const evidence = join(root, ".evidence", "m0-final");
mkdirSync(evidence, { recursive: true });
mkdirSync(env.TEMP, { recursive: true });
function run(name, args) {
  const started = new Date().toISOString();
  const result = spawnSync(node, args, { cwd: root, env, encoding: "utf8", timeout: name === "test" ? 180_000 : 60_000, maxBuffer: 8 * 1024 * 1024 });
  const record = { action, name, started, finished: new Date().toISOString(), executable: node, args, exitCode: result.status, signal: result.signal, error: result.error?.message ?? null, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  appendFileSync(join(evidence, "commands.jsonl"), JSON.stringify(record) + "\n");
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error || result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout.trim();
}
if (run("runtime-version", ["--version"]) !== "v26.13.1") {
  console.error("Runtime version differs from the qualified pin.");
  process.exit(2);
}
if (JSON.parse(readFileSync(join(root, "node_modules", "typescript", "package.json"), "utf8")).version !== "7.0.2") {
  console.error("Compiler version differs from the qualified pin.");
  process.exit(2);
}
const compile = noEmit => run(noEmit ? "typecheck" : "build", [compiler, "--project", "tsconfig.json", "--pretty", "false", ...(noEmit ? ["--noEmit"] : [])]);
if (["typecheck", "verify", "qualify"].includes(action)) compile(true);
if (["build", "test", "verify", "qualify"].includes(action)) compile(false);
if (["test", "verify", "qualify"].includes(action)) {
  const directory = join(root, "dist", "test");
  const files = readdirSync(directory).filter(name => name.endsWith(".test.js") && (action !== "qualify" || ["persistence.test.js", "qualification.test.js"].includes(name))).sort().map(name => join(directory, name));
  if (files.length === 0) { console.error("No compiled tests found."); process.exit(2); }
  run("test", ["--test", "--test-reporter=tap", "--test-timeout=10000", "--test-concurrency=1", ...files]);
}
