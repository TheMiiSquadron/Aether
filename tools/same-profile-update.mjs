import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, basename, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = p => digest(fs.readFileSync(p));
const normalize = p => resolve(p).toLowerCase();
const exe = pkg => join(pkg.directory, 'Aether-win32-x64', 'Aether.exe');
const asar = pkg => join(pkg.directory, 'Aether-win32-x64', 'resources', 'app.asar');
const core = pkg => join(pkg.directory, 'core');
const helper = pkg => join(core(pkg), 'aether-local.exe');
const freshFile = (path, value) => {
    const fd = fs.openSync(path, 'wx');
    try {
        fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
        fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
};
function replace(path, value) {
    const pending = path + '.' + randomUUID() + '.pending';
    freshFile(pending, value);
    fs.renameSync(pending, path);
}
function plainPath(p) {
    assert.equal(normalize(fs.realpathSync(p)), normalize(p), 'Redirected path');
    assert.ok(!fs.lstatSync(p).isSymbolicLink(), 'Symbolic link');
}
function files(dir, base = dir, skip = () => false) {
    plainPath(dir);
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const path = join(dir, entry.name);
        if (skip(relative(base, path).replaceAll('\\', '/'))) return [];
        if (entry.isDirectory()) return files(path, base, skip);
        assert.ok(entry.isFile(), 'Unexpected filesystem entry');
        plainPath(path);
        return [relative(base, path).replaceAll('\\', '/')];
    }).sort();
}
export function inventory(directory) {
    return Object.fromEntries(['Aether-win32-x64', 'core'].flatMap(name =>
        files(join(directory, name), directory).map(path => [path, hash(join(directory, path))])));
}
function verify(pkg) {
    assert.equal(pkg.securityProfile, 3, 'Incompatible security profile');
    assert.equal(hash(pkg.inventory), pkg.inventorySha256, 'Inventory pin mismatch');
    const expected = read(pkg.inventory);
    assert.deepEqual(inventory(pkg.directory), expected, 'Package inventory mismatch');
    for (const path of ['Aether-win32-x64/Aether.exe', 'Aether-win32-x64/resources/app.asar',
        'core/core.cjs', 'core/node.exe', 'core/aether-local.exe', 'core/stop-enrollment-core.ps1']) assert.ok(expected[path]);
    return expected;
}
function compatible(previous, candidate) {
    const coreFiles = rows => Object.entries(rows).filter(([name]) => name.startsWith('core/'));
    assert.deepEqual(coreFiles(candidate), coreFiles(previous), 'Core compatibility requires separate qualification');
}
function safeEnvironment(root) {
    const env = { ...process.env, LOCALAPPDATA: dirname(root), TEMP: join(root, 'cache/tmp'), TMP: join(root, 'cache/tmp') };
    for (const key of Object.keys(env)) if (/^(NODE_|ELECTRON_|AETHER_|npm_config_)/i.test(key)) delete env[key];
    return env;
}
function windowAction(action, pkg, root, child) {
    const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-File',
        join(workspace, 'tools/same-profile-window.ps1'), action], {
        env: { ...safeEnvironment(root), AETHER_UPDATE_EXE: exe(pkg), AETHER_UPDATE_PID: String(child ?? '') },
        windowsHide: true, encoding: 'utf8', timeout: 15000
    });
    assert.equal(r.status, 0, r.stderr || String(r.error));
    assert.equal(r.stdout.trim(), action === 'close' ? 'CLOSED' : 'VISIBLE');
}
async function library(out, pkg) {
    const require = createRequire(join(workspace, 'homes/windows/package.json'));
    process.env.ESBUILD_BINARY_PATH = join(workspace, 'homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
    const output = join(out, 'deployment-library.cjs');
    await require('esbuild').build({
        stdin: { contents: ['trust', 'enrollment', 'enrollment-store', 'safety-store']
            .map(name => "export * from './homes/windows/src/" + name + ".ts';").join('\n'), resolveDir: workspace },
        bundle: true, platform: 'node', format: 'cjs', outfile: output, logLevel: 'warning'
    });
    return require(output);
}
function capture(root, pkg, lib) {
    const store = new lib.EnrollmentStore(root, helper(pkg));
    const trust = store.read();
    assert.ok(trust.state.version === 3 && !trust.state.revoked);
    const c = store.credentials();
    const safety = new lib.SafetyStore(root, helper(pkg), undefined, false).read();
    const immutable = {};
    const history = {};
    for (const name of ['data', 'home', 'security', 'snapshots', 'logs']) {
        if (!fs.existsSync(join(root, name))) continue;
        for (const file of files(join(root, name), root, path => path === 'home/chromium')) {
            if (['security/controls/boot.dpapi', 'logs/operational-audit/tail.json'].includes(file)) continue;
            const p = join(root, file);
            if (file.startsWith('logs/') && file.endsWith('.jsonl')) {
                history[file] = { bytes: fs.statSync(p).size, sha256: hash(p) };
            } else immutable[file] = hash(p);
        }
    }
    return { trust, identities: [c.installationId, c.ownerId, c.assistantId, c.core.fingerprint, c.home.fingerprint],
        safety, immutable, history };
}
function preserve(root, before, after) {
    for (const key of ['trust', 'identities', 'safety', 'immutable']) assert.deepEqual(after[key], before[key], key + ' preservation');
    for (const [file, prior] of Object.entries(before.history)) {
        const bytes = fs.readFileSync(join(root, file));
        assert.ok(bytes.length >= prior.bytes, 'Audit file shortened');
        assert.equal(digest(bytes.subarray(0, prior.bytes)), prior.sha256, 'Audit prefix changed');
    }
}
async function stop(root, pkg, lib, pins) {
    verify(pkg);
    windowAction('close', pkg, root);
    await lib.quiesceCore(root, core(pkg), join(core(pkg), 'stop-enrollment-core.ps1'), pins['core/stop-enrollment-core.ps1']);
}
async function launch(root, pkg, out, lib, before, checkpoint) {
    const discovery = join(root, 'run/core.json');
    const previousBoot = fs.existsSync(discovery) ? read(discovery).boot : null;
    const log = fs.openSync(join(out, 'home.log'), 'a');
    const start = performance.now();
    const child = spawn(exe(pkg), [], { env: safeEnvironment(root), detached: true, stdio: ['ignore', log, log] });
    fs.closeSync(log);
    child.unref();
    await new Promise((ok, fail) => { child.once('spawn', ok); child.once('error', fail); });
    checkpoint('launched');
    windowAction('probe', pkg, root, child.pid);
    const startupMs = performance.now() - start;
    assert.ok(startupMs <= 5000, 'Production startup missed deadline');
    const deadline = Date.now() + 7000;
    const dir = join(root, 'logs/operational-audit');
    const key = lib.native(helper(pkg), 'unprotect', fs.readFileSync(join(dir, 'integrity.dpapi')));
    try {
        while (Date.now() < deadline) {
            if (!fs.existsSync(discovery)) { await delay(100); continue; }
            const { boot, pid } = read(discovery);
            if (boot === previousBoot) { await delay(100); continue; }
            assert.match(boot, /^[a-f0-9]{64}$/);
            const expected = '"' + join(core(pkg), 'node.exe') + '" "' + join(core(pkg), 'core.cjs') + '" "' + root + '"';
            assert.ok(Number.isSafeInteger(pid) && pid > 0);
            const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
            const check = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
                "$p=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$env:AETHER_CORE_PID); if($p.CommandLine -ceq $env:AETHER_CORE_COMMAND -and $p.ExecutablePath -eq $env:AETHER_CORE_IMAGE -and (Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){'MATCH'}"],
            { env: { ...safeEnvironment(root), AETHER_CORE_PID: String(pid), AETHER_CORE_COMMAND: expected, AETHER_CORE_IMAGE: join(core(pkg), 'node.exe') },
                windowsHide: true, encoding: 'utf8', timeout: 5000 });
            assert.equal(check.stdout?.trim(), 'MATCH', 'Unexpected Core process identity');
            const rows = [];
            for (const name of fs.readdirSync(dir).filter(n => /^\d{8}\.jsonl$/.test(n)).sort()) {
                const bytes = fs.readFileSync(join(dir, name));
                const offset = before.history['logs/operational-audit/' + name]?.bytes ?? 0;
                const current = bytes.subarray(offset).toString();
                for (const line of current.slice(0, current.lastIndexOf('\n') + 1).split('\n').filter(Boolean)) {
                    const { mac, ...row } = JSON.parse(line);
                    assert.equal(mac, createHmac('sha256', key).update(JSON.stringify(row)).digest('hex'));
                    rows.push(row);
                }
            }
            if (rows.some(r => r.kind === 'status-open' && r.fields.boot === boot) &&
                rows.some(r => r.kind === 'authentication' && r.fields.operation === 'session.open' && r.fields.allowed)) {
                return { startupMs, authenticated: true };
            }
            await delay(100);
        }
    } finally { key.fill(0); }
    throw Error('Authenticated startup evidence missing');
}

export async function deploy(config, action, hook = () => {}) {
    assert.ok(['update', 'rollback', 'recover'].includes(action));
    assert.equal(process.env.COMPUTERNAME?.toUpperCase(), 'NOVA');
    const root = resolve(config.root);
    plainPath(root);
    assert.equal(basename(root), 'Aether');
    const personal = normalize(root) === normalize(join(process.env.LOCALAPPDATA, 'Aether'));
    const personalPointer = join(workspace, '.cache/m1/personal-home-current.json');
    assert.equal(personal, normalize(config.pointer) === normalize(personalPointer), 'Root and pointer scope mismatch');
    if (!personal) assert.ok(normalize(root).startsWith(normalize(join(workspace, '.fixtures')) + '\\'));
    plainPath(dirname(config.pointer));
    plainPath(config.evidence);
    plainPath(config.retention);
    const journal = config.pointer + '.update.json';
    const lock = config.pointer + '.update.lock';
    // An interrupted operator must confirm the old updater has exited before clearing its lock.
    const fd = fs.openSync(lock, 'wx');
    try {
        fs.writeFileSync(fd, String(process.pid));
        fs.fsyncSync(fd);
        const current = read(config.pointer);
        assert.equal(current.securityProfile, 3);
        assert.equal(current.existingInstallationOnly, true);
        if (!personal || current.existingRoot) assert.equal(normalize(current.existingRoot), normalize(root));
        const out = fs.mkdtempSync(join(config.evidence, action + '-'));
        let tx;
        if (action === 'recover') {
            tx = read(journal);
            assert.equal(normalize(tx.root), normalize(root));
            assert.ok([tx.from, tx.target].some(p => normalize(exe(p)) === normalize(current.executable)), 'Unrecognized active launch record');
        } else {
            assert.ok(!fs.existsSync(journal), 'An interrupted update requires recovery');
            const from = action === 'rollback' ? current.package : (current.package ?? config.previous);
            const source = action === 'rollback' ? current.rollback : config.candidate;
            const fromPins = verify(from);
            const toPins = verify(source);
            assert.equal(normalize(exe(from)), normalize(current.executable));
            assert.equal(normalize(core(from)), normalize(current.coreDirectory));
            assert.equal(hash(exe(from)), current.exeSha256);
            assert.equal(hash(asar(from)), current.asarSha256);
            compatible(fromPins, toPins);
            const target = action === 'rollback' ? source : { ...source, directory: fs.mkdtempSync(join(config.retention, 'profile3-')) };
            if (action !== 'rollback') {
                for (const dir of ['Aether-win32-x64', 'core']) fs.cpSync(join(source.directory, dir),
                    join(target.directory, dir), { recursive: true, errorOnExist: true, force: false });
            }
            verify(target);
            fs.copyFileSync(config.pointer, join(out, 'previous-launch.json'), fs.constants.COPYFILE_EXCL);
            tx = { root, from, target, action };
        }
        const { from, target } = tx;
        const fromPins = verify(from);
        const targetPins = verify(target);
        compatible(fromPins, targetPins);
        const lib = await library(out, from);
        const selected = action === 'recover' && normalize(current.executable) === normalize(exe(from)) ? from : target;
        const before = action === 'recover' ? tx.before : capture(root, from, lib);
        const checkpoint = phase => {
            replace(journal, { ...tx, before, phase });
            hook(phase);
        };
        if (action === 'recover') {
            preserve(root, before, capture(root, selected, lib));
            await stop(root, target, lib, targetPins);
        } else checkpoint('prepared');
        await stop(root, from, lib, fromPins);
        checkpoint('quiesced');
        preserve(root, before, capture(root, selected, lib));
        const auth = await launch(root, selected, out, lib, before, checkpoint);
        preserve(root, before, capture(root, selected, lib));
        verify(selected);
        const result = { action, ...auth, profile: 3, paused: before.safety.state.paused,
            restrictionsPreserved: true, identityAndTrustPreserved: true, priorAuditPreserved: true };
        const verification = join(out, 'verified.json');
        freshFile(verification, result);
        if (action !== 'recover') {
            const manifest = join(out, 'deployment-manifest.json');
            freshFile(manifest, { coreDirectory: core(target), qualificationRoot: '', qualificationInspector: false,
                existingInstallationOnly: true, coreSha: targetPins['core/core.cjs'], helperSha: targetPins['core/aether-local.exe'],
                nodeSha: targetPins['core/node.exe'], quiesceSha: targetPins['core/stop-enrollment-core.ps1'],
                ownerHelperSha: targetPins['core/owner-verifier.exe'], operationsEnabled: true,
                operationsWorkerSha: targetPins['core/operations-worker.cjs'] });
            replace(config.pointer, { ...current, at: new Date().toISOString(), existingRoot: root,
                executable: exe(target), exeSha256: hash(exe(target)), asarSha256: hash(asar(target)),
                coreDirectory: core(target), manifest, verification, package: target, rollback: from });
        }
        checkpoint('published');
        fs.copyFileSync(journal, join(out, 'transaction.json'), fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(journal);
        return { ...result, evidence: out };
    } finally {
        fs.closeSync(fd);
        fs.unlinkSync(lock);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const [action, configFile] = process.argv.slice(2);
    assert.ok(['update', 'rollback', 'recover'].includes(action) && configFile, 'Expected update|rollback|recover and trusted local configuration path');
    console.log(JSON.stringify(await deploy(read(configFile), action)));
}
