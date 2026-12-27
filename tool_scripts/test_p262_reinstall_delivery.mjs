// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { eligibleInstallerReinstall, inspectInstallerReinstall, installerRecoveryGuidance, shellQuote } from '../host-service/installer-recovery-guidance.mjs';

const realSpawnSync = childProcess.spawnSync;
childProcess.spawnSync = (command, ...args) => command === '/bin/launchctl'
  ? { status: 1, stdout: '', stderr: 'offline fixture has no loaded service' }
  : realSpawnSync(command, ...args);
syncBuiltinESMExports();

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const source = readFileSync(join(root, 'static/site_source/downloads/install.sh'), 'utf8');
const preflight = source.split("<<'REINSTALL_PREFLIGHT'\n")[1].split('\nREINSTALL_PREFLIGHT')[0];

test('both installer service inspections resolve the selected port with managed Node and no ambient Node', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oysterun-p262-status-node-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configDir = join(dir, '.oysterun');
  mkdirSync(configDir);
  const config = join(configDir, 'config.json');
  writeFileSync(config, '{"port":49362}');
  const before = readFileSync(config);
  const driver = join(dir, 'driver.mjs');
  // Exercise the actual common-script port resolver. Service/process queries
  // are absent: only the status transport and its read-only binding run here.
  writeFileSync(driver, `import {spawnSync} from 'node:child_process';
const result=spawnSync('/bin/bash',['--noprofile','--norc','-eu','-c',process.env.STATUS_FIXTURE],{env:process.env,encoding:'utf8'});
process.stdout.write(result.stdout);process.stderr.write(result.stderr);process.exit(result.status??1);`);
  const statusFixture = `source '${root}/tool_scripts/oysterun_service_common.sh'
resolve_command_path() { printf ''; }
STACK_NAME=production
configure_stack_runtime
printf 'url=%s\\nloaded=yes\\npid=123\\nhealth=yes\\n' "$HOST_URL"`;
  const allCommands = source.split('\n').filter(line => line.includes('staged_status=') && line.includes('service:status'));
  assert.equal(allCommands.length, 3, 'macOS standalone Core + initial and post-recovery npm/Linux inspections');
  const commands = allCommands.filter(line => line.includes('$driver_cli_module'));
  const macosCoreCommands = allCommands.filter(line => line.includes('$macos_standalone_launcher_bin'));
  assert.equal(commands.length, 2, 'initial and post-recovery driver inspections');
  assert.equal(macosCoreCommands.length, 1, 'P879 standalone macOS Core inspection');
  assert.match(macosCoreCommands[0], /OYSTERUN_MACOS_CORE_ROOT="\$macos_core_root"/);
  assert.match(macosCoreCommands[0], /OYSTERUN_NODE_BIN="\$node_bin"/);
  const run = command => spawnSync('/bin/bash', ['--noprofile', '--norc', '-eu', '-c',
    `capture_user() { "$@"; }\nfail() { printf '%s\\n' "$*" >&2; exit 1; }\nnode_bin="$FIXTURE_NODE"; driver_cli_module="$FIXTURE_DRIVER"; config_dir="$HOME/.oysterun";\n${command}\nprintf '%s' "$staged_status"`], {
    env: { PATH: '/usr/bin:/bin', HOME: dir, FIXTURE_NODE: process.execPath,
      FIXTURE_DRIVER: driver, STATUS_FIXTURE: statusFixture }, encoding: 'utf8',
  });
  for (const command of commands) {
    const missing = run(command.replace(' OYSTERUN_NODE_BIN="$node_bin"', ''));
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Node.js >=20.*Host (?:port|storage) resolution; node was not found/);
    const bound = run(command);
    assert.equal(bound.status, 0, bound.stderr);
    assert.match(bound.stdout, /url=http:\/\/localhost:49362/);
    assert.deepEqual(readFileSync(config), before, 'inspection must not rewrite config');
  }
  writeFileSync(config, '{"port":0}');
  for (const command of commands) assert.notEqual(run(command).status, 0, 'invalid target still refuses');
  assert.equal(readFileSync(config, 'utf8'), '{"port":0}');
});

test('guarded service status failure emits one contextual error on Bash 3.2', () => {
  const commands = source.split('\n').filter(line => line.includes('staged_status=') && line.includes('service:status') && line.includes('|| fail'));
  assert.equal(commands.length, 2, 'standalone macOS Core and driver guarded service status inspections');
  for (const command of commands) {
    const r = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `set -Eeuo pipefail
trap 'printf "INNER_ERR\\n" >&2; exit 1' ERR
capture_user(){ printf 'fixture: expected Host PID 18779, listeners 18779,95779\\n' >&2; return 1; }
fail(){ printf 'CONTEXTUAL_FAIL: %s\\n' "$*" >&2; exit 1; }
node_bin=/unused; driver_cli_module=/unused; config_dir=/unused; macos_core_root=/unused; macos_standalone_launcher_bin=/unused
${command}
printf 'UNREACHABLE\\n'`], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /listeners 18779,95779/);
    assert.equal((r.stderr.match(/CONTEXTUAL_FAIL:/g) || []).length, 1);
    assert.doesNotMatch(r.stderr, /INNER_ERR/);
    assert.doesNotMatch(r.stdout, /UNREACHABLE/);
  }
});

test('onboarding starts durable active package and retains staged live update/repair driver', () => {
  const selection = source.split('stage="Oysterun onboarding"\n')[1].split('\nif $install_only;')[0];
  for (const [running, changed, usable, expected] of [
    ['false', 'true', 'false', '/active'],
    ['false', 'false', 'true', '/active'],
    ['true', 'false', 'true', '/active'],
    ['true', 'true', 'true', '/driver'],
    ['true', 'false', 'false', '/driver'],
  ]) {
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-eu', '-c',
      `driver_cli_module=/driver; active_cli_module=/active; service_running=${running}; package_changed=${changed}; active_cli_usable=${usable};\n${selection}\nprintf '%s' "$onboard_cli_module"`], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oysterun-p262-reinstall-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configDir = join(dir, '.oysterun');
  const active = join(dir, 'active');
  mkdirSync(join(configDir, 'run'), { recursive: true });
  mkdirSync(join(active, 'bin'), { recursive: true });
  writeFileSync(join(active, 'bin/oysterun.mjs'), 'console.log("fixture version")');
  writeFileSync(join(active, 'package.json'), JSON.stringify({ name: 'oysterun', version: '1.6.0-beta.13' }));
  const preload = join(dir, 'offline-service.mjs');
  writeFileSync(preload, `import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module';
const original=cp.spawnSync; cp.spawnSync=(command,...args)=>command==='/bin/launchctl'?{status:1,stdout:'',stderr:'offline fixture'}:original(command,...args); syncBuiltinESMExports();`);
  writeFileSync(join(configDir, 'config.json'), '{"port":49362}');
  const absentPid = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(join(configDir, 'config.debug.json'), '{"debug_host_preferences_beta_update_enabled":true}');
  const failure = { stage: 'full_preflight', check: 'target_render_equality', code: 'definition_mismatch',
    safe_message: 'fixture mismatch', observed_at: '2026-10-05T04:00:00.000Z' };
  const operation = { operation_id: 'fixture-operation', attempt_id: 'fixture-attempt', current_version: '1.6.0-beta.13',
    transaction_kind: 'update_beta_and_restart', requested_action: 'update_beta_and_restart',
    status: 'resolving_update', phase: 'Checking update readiness', running: true, lifecycle_owner_pid: absentPid,
    root_failure: failure, diagnostic_summary: { attempt_id: 'fixture-attempt', root_failure: failure } };
  const runtime = { config_dir: configDir, repo_root: active, stack_name: 'production',
    package_version: '1.6.0-beta.13', pid: absentPid };
  const save = () => {
    writeFileSync(join(configDir, 'run/host-runtime.json'), JSON.stringify(runtime));
    writeFileSync(join(configDir, 'update-operation-state.json'), JSON.stringify(operation));
  };
  save();
  const check = (version = '1.6.0-beta.13') => spawnSync(process.execPath, ['--import', preload, '--input-type=module', '-', root, active, configDir, version, 'beta', dir, String(process.getuid())], {
    input: preflight, env: { ...process.env, OYSTERUN_CONFIG_DIR: configDir }, encoding: 'utf8',
  });
  return { configDir, active, runtime, operation, save, check, userHome: dir, uid: String(process.getuid()), preload };
}

test('reinstall admits the known beta13 pre-mutation failure without changing it', t => {
  const f = fixture(t);
  const before = readFileSync(join(f.configDir, 'update-operation-state.json'));
  const result = f.check();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'fixture-operation');
  assert.deepEqual(readFileSync(join(f.configDir, 'update-operation-state.json')), before);
});

// P652: a live "Host" must be a server.mjs process; a PID reused by another program (this runner) is a stopped Host.
async function liveFakeHost(t) {
  const dir = mkdtempSync(join(tmpdir(), 'p262-fake-host-'));
  writeFileSync(join(dir, 'server.mjs'), 'setInterval(() => {}, 1000);\n');
  const child = spawn(process.execPath, [join(dir, 'server.mjs')], { cwd: dir, stdio: 'ignore' });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); });
  await once(child, 'spawn');
  return child.pid;
}

test('partial reinstall retry accepts a stopped prior runtime but never a live different version', async t => {
  const f = fixture(t); f.operation.status = 'update_check_failed'; f.operation.running = false; f.runtime.pid = await liveFakeHost(t); f.save();
  assert.notEqual(f.check('1.6.0-beta.16').status, 0);
  f.runtime.pid = process.pid; f.save();
  assert.equal(f.check('1.6.0-beta.16').status, 0, 'P652: a reused PID is a stopped prior runtime');
  const child = spawn(process.execPath, ['-e', 'process.exit(0)']); await once(child, 'exit');
  f.runtime.pid = child.pid; f.save();
  assert.equal(f.check('1.6.0-beta.16').status, 0);
});

test('post-uninstall recheck refuses a live Host or newly blocking operation', async t => {
  const f = fixture(t);
  const stopped = source.split("<<'REINSTALL_STOPPED'\n")[1].split('\nREINSTALL_STOPPED')[0];
  const check = () => spawnSync(process.execPath, ['--input-type=module', '-', root, f.active, f.configDir], {
    input: stopped, env: { ...process.env, OYSTERUN_CONFIG_DIR: f.configDir }, encoding: 'utf8',
  });
  f.operation.status = 'update_complete'; f.operation.running = false; f.runtime.pid = process.pid; f.save();
  assert.notEqual(check().status, 0);
  const child = spawn(process.execPath, ['-e', 'process.exit(0)']); await once(child, 'exit');
  f.runtime.pid = child.pid; f.save();
  assert.equal(check().status, 0);
  f.operation.status = 'resolving_update'; f.operation.running = true; f.operation.operation_id = 'new-operation'; f.save();
  assert.notEqual(check().status, 0);
});

test('reinstall refuses progressed operations and unrelated package/stack before uninstall', t => {
  for (const field of ['target_version', 'continuity_path', 'runner_pid', 'restart_attempted']) {
    const f = fixture(t); f.operation[field] = field === 'restart_attempted' ? true : field === 'runner_pid' ? process.pid : 'later'; f.save();
    assert.notEqual(f.check().status, 0, field);
  }
  const f = fixture(t); f.runtime.stack_name = 'staging'; f.save();
  assert.notEqual(f.check().status, 0);
  f.runtime.stack_name = 'production'; f.runtime.repo_root = root; f.save();
  assert.notEqual(f.check().status, 0);
  const disabled = fixture(t);
  writeFileSync(join(disabled.configDir, 'config.debug.json'), '{}');
  assert.notEqual(disabled.check().status, 0, 'reinstall is not a beta-opt-in bypass');
});

test('reinstall allows a terminal prior operation without asking offline reconciliation to rewrite it', t => {
  const f = fixture(t); f.operation.status = 'update_complete'; f.operation.running = false; f.save();
  const result = f.check();
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, '');
});

test('ordinary guidance suggests reinstall only for exact abandoned initial preflight', async t => {
  const f = fixture(t);
  writeFileSync(join(f.configDir, 'config.json'), '{"port":49362}');
  const args = { configDir: f.configDir, activePackage: f.active, installedVersion: '1.6.0-beta.13', selectedChannel: 'beta', userHome: f.userHome, uid: f.uid };
  f.runtime.pid = await liveFakeHost(t); f.save();
  assert.equal(eligibleInstallerReinstall(args), false, 'unproved live Host is not eligible');
  const child = spawn(process.execPath, ['-e', 'process.exit(0)']); await once(child, 'exit');
  f.runtime.pid = child.pid; f.operation.lifecycle_owner_pid = child.pid; f.save();
  const before = readFileSync(join(f.configDir, 'update-operation-state.json'));
  assert.equal(eligibleInstallerReinstall(args), true);
  assert.deepEqual(readFileSync(join(f.configDir, 'update-operation-state.json')), before);
  for (const field of ['prepared_version', 'activated_version', 'restart_attempted', 'continuity_path']) {
    f.operation[field] = field === 'restart_attempted' ? true : 'progressed'; f.save();
    assert.equal(eligibleInstallerReinstall(args), false, field);
    delete f.operation[field];
  }
  f.save();
  mkdirSync(join(f.configDir, 'operation_logs'));
  writeFileSync(join(f.configDir, 'operation_logs', 'continuity-fixture-operation.json'), '{}');
  assert.equal(eligibleInstallerReinstall(args), false, 'continuity evidence excludes reinstall');
});

test('published offline reconciliation requires owner death and preserves original failure evidence', { timeout: 8000 }, async t => {
  const f = fixture(t);
  const child = spawn(process.execPath, ['-e', 'console.log("ready");setInterval(()=>{},1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  await once(child.stdout, 'data');
  f.runtime.pid = child.pid; f.operation.lifecycle_owner_pid = child.pid; f.save();
  const command = () => spawnSync(process.execPath, [join(root, 'host-service/cli/reconcile-initial-preflight.mjs'),
    '--config-dir', f.configDir, '--operation-id', f.operation.operation_id], {
    env: { ...process.env, OYSTERUN_CONFIG_DIR: f.configDir }, encoding: 'utf8',
  });
  assert.notEqual(command().status, 0, 'cannot reconcile a live owner');
  const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited;
  const result = command(); assert.equal(result.status, 0, result.stderr);
  const after = JSON.parse(readFileSync(join(f.configDir, 'update-operation-state.json')));
  assert.equal(after.status, 'update_check_failed'); assert.equal(after.running, false);
  assert.deepEqual(after.root_failure, f.operation.root_failure);
  assert.equal(after.operation_id, f.operation.operation_id);
});

test('reinstall ordering preserves config and restores service from active exact package', () => {
  const stage = source.indexOf('stage="verified package staging"');
  const check = source.indexOf('stage="preserve-config reinstall preflight"');
  const macosUninstall = source.indexOf('uninstall --stack production --keep-config');
  const uninstall = source.indexOf('uninstall --stack production --keep-config', check);
  const reconcile = source.indexOf('stage="reconcile stopped initial-preflight failure"');
  const install = source.indexOf('stage="active package installation"');
  const service = source.indexOf('stage="restore installed Host service"');
  const onboard = source.indexOf('stage="Oysterun onboarding"');
  assert.ok(macosUninstall > 0 && macosUninstall < stage, 'P879 standalone macOS Core reinstall preserves config');
  assert.ok(stage < check && check < uninstall && uninstall < reconcile && reconcile < install && install < service && service < onboard);
  assert.match(source, /"\$active_cli_module" service:install --stack production/);
  assert.match(source, /if ! \$reinstall && \[\[ "\$package_changed" == true \]\]/);
  assert.doesNotMatch(source, /--confirm DELETE|npm uninstall/);
});

test('real bash reinstall block completes once and stops before replacement when reconciliation fails', async t => {
  const f = fixture(t);
  const exitedChild = spawn(process.execPath, ['-e', 'process.exit(0)']);
  await once(exitedChild, 'exit');
  f.runtime.pid = exitedChild.pid; f.operation.lifecycle_owner_pid = exitedChild.pid; f.save();
  const tempRoot = resolve(f.active, '..');
  const driverPrefix = join(tempRoot, 'driver');
  mkdirSync(join(driverPrefix, 'lib/node_modules'), { recursive: true });
  symlinkSync(root, join(driverPrefix, 'lib/node_modules/oysterun'));
  writeFileSync(join(f.active, 'bin/oysterun.mjs'), 'console.log("fixture version")');
  writeFileSync(join(f.configDir, 'config.json'), '{"port":49362,"preserved":"config"}');
  writeFileSync(join(f.configDir, 'cloud_identity.json'), '{"preserved":"identity"}');
  const reinstallStart = source.indexOf('if $reinstall; then\n  stage="preserve-config reinstall preflight"');
  const restoreStart = source.indexOf('\nif $reinstall; then\n  stage="restore installed Host service"');
  assert.ok(reinstallStart > 0 && restoreStart > reinstallStart);
  // Strip the single closing `fi` of the enclosing P879 standalone-vs-npm `if/else` block right before restoreStart.
  const preRestoreBlock = source.slice(reinstallStart, restoreStart).replace(/\nfi\s*$/, '\n');
  const restoreBlock = source.slice(restoreStart, source.indexOf('stage="command launcher"'));
  const fragment = `${preRestoreBlock}${restoreBlock}`;
  const log = join(tempRoot, 'calls');
  const q = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const script = `set -Eeuo pipefail
reinstall=true; dry_run=false; active_cli_usable=true
platform=Linux; macos_core_provisioned=false; macos_standalone_launcher_bin=""
export NODE_OPTIONS=${q(`--import=${f.preload}`)}
SETUP_CONFIG_PATH=${q(join(f.configDir, "config.json"))}
node_bin=${q(process.execPath)}; config_dir=${q(f.configDir)}; active_package_root=${q(f.active)}
active_cli_module=${q(join(f.active, 'bin/oysterun.mjs'))}; driver_prefix=${q(driverPrefix)}
installed_version=1.6.0-beta.13; selected_version=1.6.0-beta.16; selected_channel=beta
managed_runtime_path=/usr/bin:/bin; npm_prefix=${q(join(tempRoot, 'npm'))}; npm_cli=fixture-npm
canonical_home=${q(tempRoot)}; target_uid=${f.uid}
package_install_spec=oysterun@1.6.0-beta.16; service_running=true; service_healthy=true
fail() { printf '%s\\n' "$1" >&2; exit 1; }
capture_user() {
  if [[ "$*" == *--input-type=module* ]]; then "$@"; return; fi
  printf 'capture %s\\n' "$*" >> ${q(log)}
  if [[ "$*" == *' -p '* ]]; then printf '%s' "$selected_version"; fi
}
run_user() {
  printf 'run %s\\n' "$*" >> ${q(log)}
  if [[ "$*" == *reconcile-initial-preflight.mjs* ]]; then
    if [[ "\${FIXTURE_FAIL_RECONCILE:-}" == true ]]; then return 91; fi
    "$@"
  fi
}
${fragment}
[[ "\${#onboard_mode[@]}" == 0 ]]
`;
  const run = failReconcile => spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', script], {
    env: { ...process.env, OYSTERUN_CONFIG_DIR: f.configDir, FIXTURE_FAIL_RECONCILE: String(failReconcile) }, encoding: 'utf8',
  });
  const pass = run(false); assert.equal(pass.status, 0, pass.stderr);
  const calls = readFileSync(log, 'utf8');
  assert.equal(calls.match(/uninstall --stack production --keep-config/g)?.length, 1);
  assert.equal(calls.match(/service:install --stack production/g)?.length, 1);
  assert.ok(calls.indexOf('uninstall --stack') < calls.indexOf('reconcile-initial-preflight.mjs'));
  assert.ok(calls.indexOf('reconcile-initial-preflight.mjs') < calls.indexOf('fixture-npm install -g'));
  assert.ok(calls.indexOf('fixture-npm install -g') < calls.indexOf('service:install'));
  assert.equal(readFileSync(join(f.configDir, 'config.json'), 'utf8'), '{"port":49362,"preserved":"config"}');
  assert.equal(readFileSync(join(f.configDir, 'cloud_identity.json'), 'utf8'), '{"preserved":"identity"}');
  f.save(); writeFileSync(log, '');
  assert.equal(run(true).status, 91);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /fixture-npm install -g|service:install/);
});

test('stopped version mismatch advice and actual preflight agree without rewriting retained failure', async t => {
  const f = fixture(t);
  const args = { configDir: f.configDir, activePackage: f.active, installedVersion: '1.6.0-beta.16', selectedChannel: 'beta', userHome: f.userHome, uid: f.uid, retryCommand: 'fixture-installer' };
  const before = readFileSync(join(f.configDir, 'update-operation-state.json'));
  assert.equal(f.check(args.installedVersion).status, 0);
  assert.equal(eligibleInstallerReinstall(args), true);
  assert.match(installerRecoveryGuidance(args), /Next: fixture-installer --reinstall/);
  assert.deepEqual(readFileSync(join(f.configDir, 'update-operation-state.json')), before);
  f.runtime.pid = await liveFakeHost(t); f.save();
  assert.notEqual(f.check(args.installedVersion).status, 0);
  assert.equal(eligibleInstallerReinstall(args), false);
});

test('advice and execution refuse beta opt-in, invalid port, wrong ownership and progressed state identically', t => {
  const f = fixture(t);
  const args = { configDir: f.configDir, activePackage: f.active, installedVersion: '1.6.0-beta.13', selectedChannel: 'beta', userHome: f.userHome, uid: f.uid, retryCommand: 'fixture-installer' };
  writeFileSync(join(f.configDir, 'config.debug.json'), '{}');
  assert.notEqual(f.check().status, 0);
  assert.equal(eligibleInstallerReinstall(args), false);
  assert.match(installerRecoveryGuidance(args), /Enable Beta updates in Host Preferences/);
  assert.doesNotMatch(installerRecoveryGuidance(args), /Next: fixture-installer/);
  writeFileSync(join(f.configDir, 'config.debug.json'), '{"debug_host_preferences_beta_update_enabled":true}');
  writeFileSync(join(f.configDir, 'config.json'), '{"port":0}');
  assert.notEqual(f.check().status, 0);
  assert.equal(eligibleInstallerReinstall(args), false);
  writeFileSync(join(f.configDir, 'config.json'), '{"port":49362}');
  assert.throws(() => inspectInstallerReinstall({ ...args, uid: String(Number(f.uid) + 1) }), /owned by/);
  assert.throws(() => inspectInstallerReinstall({ ...args, userHome: f.active }), /default user Host/);
  f.operation.next_safe_action = 'restore_and_restart'; f.operation.status = 'rollback_failed'; f.save();
  assert.notEqual(f.check().status, 0);
  assert.equal(eligibleInstallerReinstall(args), false);
  const guidance = installerRecoveryGuidance({ ...args, reinstall: true });
  assert.match(guidance, /Retained lifecycle state: rollback_failed/);
  assert.match(guidance, /progressed beyond initial preflight/);
  assert.doesNotMatch(guidance, /Next: fixture-installer/);
});

test('CLI gives an exact channel/config recovery command, including explicit reinstall failures', t => {
  const f = fixture(t);
  const result = spawnSync(process.execPath, ['--import', f.preload, join(root, 'host-service/cli/installer-recovery-guidance.mjs'),
    f.configDir, f.active, '1.6.0-beta.16', 'beta', f.userHome, f.uid, 'true'], {
    env: { ...process.env, OYSTERUN_CONFIG_DIR: '/not-the-selected-config' }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /curl -fsSL https:\/\/oysterun.com\/install.sh \| bash -s -- --config-dir '.*' --channel beta --reinstall/);
  assert.match(result.stdout, /running Sessions will stop/);
  assert.doesNotMatch(result.stdout, /not-the-selected-config/);
});

test('actual Bash 3.2 failure and signal handlers print stage and safe next command without running signal diagnostics', t => {
  const f = fixture(t);
  const driverPrefix = join(f.userHome, 'driver');
  mkdirSync(join(driverPrefix, 'lib/node_modules'), { recursive: true });
  symlinkSync(root, join(driverPrefix, 'lib/node_modules/oysterun'));
  const handler = source.slice(source.indexOf('print_recovery_inspection() {'), source.indexOf('\nwhile [[ $# -gt 0 ]]'));
  const q = value => "'" + value.replaceAll("'", "'\\''") + "'";
  for (const [action, expected] of [['kill -INT $$', 130], ['kill -TERM $$', 143], ['false', 1]]) {
    const calls = join(f.userHome, `diagnostic-${expected}`);
    const script = `set -Eeuo pipefail
stage='preserve-config reinstall preflight'; reinstall=true; canonical_home=${q(f.userHome)}; target_uid=${f.uid}
target_home=${q(f.userHome)}; target_user=fixture-user; platform=Darwin
node_bin=${q(process.execPath)}; driver_prefix=${q(driverPrefix)}; config_dir=${q(f.configDir)}
active_package_root=${q(f.active)}; installed_version=1.6.0-beta.13; selected_channel=beta
cleanup() { :; }
capture_user() { printf 'diagnostic\\n' >> ${q(calls)}; "$@"; }
${handler}
${action}
exit 99`;
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', script], { env: { PATH: '/usr/bin:/bin', NODE_OPTIONS: `--import=${f.preload}` }, encoding: 'utf8' });
    assert.equal(result.status, expected, result.stderr);
    assert.match(result.stderr, /during preserve-config reinstall preflight/);
    assert.match(result.stderr, /Next \(read-only recovery inspection\):/);
    assert.match(result.stderr, /installer-recovery-guidance.mjs/);
    if (expected !== 1) {
      assert.match(result.stderr, /completion and running Host readiness are unproved/);
      assert.equal(existsSync(calls), false, 'signal handler must not invoke Node/runtime diagnostics');
    } else {
      assert.match(result.stderr, /Exact initial-preflight failure/);
      assert.match(result.stderr, /--channel beta --reinstall/);
      assert.equal(readFileSync(calls, 'utf8'), 'diagnostic\n');
    }
  }
});


test('unusable active CLI never receives a reinstall recommendation that preflight rejects', t => {
  const f = fixture(t);
  writeFileSync(join(f.active, 'bin/oysterun.mjs'), 'process.exit(23)');
  const args = { configDir: f.configDir, activePackage: f.active, installedVersion: '1.6.0-beta.13', selectedChannel: 'beta', userHome: f.userHome, uid: f.uid, reinstall: true, retryCommand: 'fixture-installer' };
  assert.notEqual(f.check().status, 0);
  assert.equal(eligibleInstallerReinstall(args), false);
  const guidance = installerRecoveryGuidance(args);
  assert.match(guidance, /requires the existing usable CLI/);
  assert.doesNotMatch(guidance, /Next: fixture-installer/);
});


test('printed recovery command shell-quotes config paths without evaluating their contents', () => {
  const path = "/isolated/space and 'quote'/$(printf wrong)/.oysterun";
  const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `printf '%s' ${shellQuote(path)}`], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, path);
});


function transitionFixture(t) {
  const f = fixture(t);
  mkdirSync(join(f.active, 'host-service'));
  // All process/service observations are fixture-only, including the live PID's
  // command/cwd. No launchctl, lsof, ps or Host endpoint is queried physically.
  writeFileSync(f.preload, readFileSync(f.preload, 'utf8') + `
const fixturePid=${process.pid}, fixtureDir=${JSON.stringify(join(f.active, 'host-service'))};
cp.execFileSync=(command,args)=>{
  if (command==='/bin/ps' && args[1]===String(fixturePid)) return fixtureDir+'/server.mjs';
  if (command==='/usr/sbin/lsof' && args[args.indexOf('-p')+1]===String(fixturePid)) return 'n'+fixtureDir+'\\n';
  if (command==='/usr/bin/readlink' && args[0]==='/proc/'+fixturePid+'/cwd') return fixtureDir;
  throw new Error('Unexpected physical process inspection: '+command);
}; syncBuiltinESMExports();`);
  const transition = (version = '1.6.0-beta.16') => {
    writeFileSync(join(f.active, 'package.json'), JSON.stringify({ name: 'oysterun', version }));
    Object.assign(f.runtime, { repo_root: f.active, config_dir: f.configDir, stack_name: 'production', pid: process.pid, port: 49362, host_dir: join(f.active, 'host-service'), package_version: version });
    Object.assign(f.operation, { status: 'update_complete', phase: 'Update complete', running: false, lifecycle_owner_pid: null, next_safe_action: null });
    f.save();
  };
  return { ...f, transition };
}

test('late inspection binds new live runtime to current package instead of initial version snapshot', t => {
  const f = transitionFixture(t);
  f.transition();
  const result = spawnSync(process.execPath, ['--import', f.preload, join(root, 'host-service/cli/installer-recovery-guidance.mjs'),
    f.configDir, f.active, '1.6.0-beta.13', 'beta', f.userHome, f.uid, 'true'], { env: { ...process.env }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Reinstall is not currently eligible/);
  assert.match(result.stdout, /Exact reinstall target passed inspection/);
});

const diagnosticHandlers = source.slice(source.indexOf('print_recovery_inspection() {'), source.indexOf('\nwhile [[ $# -gt 0 ]]'));
const actualCaptureUser = source.slice(source.indexOf('capture_user() {'), source.indexOf('\nif [[ -z "$config_dir" ]]'));
const retainedFiles = f => ['config.json', 'config.debug.json', 'update-operation-state.json', 'run/host-runtime.json']
  .map(path => [join(f.configDir, path), readFileSync(join(f.configDir, path))]);

for (const context of [
  { name: 'normal target user', platform: 'Darwin', invokingUid: process.getuid(), channel: 'latest', transport: null },
  { name: 'macOS root via sudo', platform: 'Darwin', invokingUid: 0, channel: 'beta', transport: 'sudo' },
  { name: 'Ubuntu root via runuser', platform: 'Linux', invokingUid: 0, channel: 'exact:1.6.0-beta.16', transport: 'runuser' },
]) test(`late fail/signals and executed deferred commands use current facts: ${context.name}`, t => {
  for (const [action, exitCode] of [['false', 1], ['kill -INT $$', 130], ['kill -TERM $$', 143]]) {
    const f = transitionFixture(t);
    const fakeBin = join(f.userHome, 'fake-bin'); mkdirSync(fakeBin);
    const transportLog = join(f.userHome, 'transport.log');
    // Only privilege transport is simulated. Its exact emitted argv and the
    // target environment are exercised; real sudo/runuser are never invoked.
    writeFileSync(join(fakeBin, 'id'), `#!/bin/sh\nprintf '%s' ${context.invokingUid}\n`, { mode: 0o755 });
    for (const name of ['sudo', 'runuser']) {
      const prefix = name === 'sudo' ? '[ "$1" = -H ] && [ "$2" = -u ] && [ "$3" = fixture-user ] || exit 87; shift 3'
        : '[ "$1" = -u ] && [ "$2" = fixture-user ] && [ "$3" = -- ] || exit 87; shift 3';
      writeFileSync(join(fakeBin, name), `#!/bin/sh\n${prefix}\nprintf '%s\\n' ${shellQuote(name)} >> ${shellQuote(transportLog)}\nexec "$@"\n`, { mode: 0o755 });
    }
    // --version runs in the environment actually established by capture_user
    // and by the printed command, so a missing root-to-user route fails proof.
    writeFileSync(join(f.active, 'bin/oysterun.mjs'), `if(process.env.HOME!==${JSON.stringify(f.userHome)}||process.env.USER!=='fixture-user'||process.env.LOGNAME!=='fixture-user')process.exit(88); console.log('fixture version');`);
    writeFileSync(join(f.configDir, 'config.json'), JSON.stringify({ port: 49362, oysterun_update_channel: context.channel }));
    const driverPrefix = join(f.userHome, 'driver');
    mkdirSync(join(driverPrefix, 'lib/node_modules'), { recursive: true });
    symlinkSync(root, join(driverPrefix, 'lib/node_modules/oysterun'));
    if (exitCode === 1) f.transition(); // late failure after replacement/start
    const before = retainedFiles(f);
    const script = `set -Eeuo pipefail
stage='command launcher'; reinstall=true
canonical_home=${shellQuote(f.userHome)}; target_home=${shellQuote(f.userHome)}; target_user=fixture-user; target_uid=${f.uid}
platform=${context.platform}; P262_OFFLINE_INVOKING_UID=${context.invokingUid}
node_bin=${shellQuote(process.execPath)}; driver_prefix=${shellQuote(driverPrefix)}; config_dir=${shellQuote(f.configDir)}
active_package_root=${shellQuote(f.active)}; installed_version=1.6.0-beta.13; selected_channel=${shellQuote(context.channel)}
cleanup() { printf 'initial decision version=%s\\n' "$installed_version"; }
${actualCaptureUser}
${diagnosticHandlers.replaceAll('$EUID', '$P262_OFFLINE_INVOKING_UID')}
${action}`;
    const env = { PATH: `${fakeBin}:/usr/bin:/bin`, NODE_OPTIONS: `--import=${f.preload}` };
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', script], { env, encoding: 'utf8' });
    assert.equal(result.status, exitCode, result.stderr);
    assert.match(result.stdout, /initial decision version=1.6.0-beta.13/);
    for (const [path, bytes] of before) assert.deepEqual(readFileSync(path), bytes, 'handler/diagnostic cannot write retained state');
    if (exitCode === 1) {
      assert.match(result.stderr, /Active package version at inspection: 1.6.0-beta.16/);
      assert.match(result.stderr, /Exact reinstall target passed inspection/);
      assert.doesNotMatch(result.stderr, /Reinstall is not currently eligible/);
    } else {
      assert.doesNotMatch(result.stderr, /Active package version at inspection/);
      assert.equal(existsSync(transportLog), false, 'signal handler is print-only, including privilege transport');
      f.transition(); // interrupted child finishes before deferred inspection
    }
    const line = result.stderr.split('\n').find(line => line.startsWith('Next (read-only recovery inspection):'));
    assert.ok(line, result.stderr);
    const command = line.slice('Next (read-only recovery inspection):'.length);
    const deferredBefore = retainedFiles(f);
    const deferred = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', command], { env, encoding: 'utf8' });
    assert.equal(deferred.status, 0, deferred.stderr);
    assert.match(deferred.stdout, /Active package version at inspection: 1.6.0-beta.16/);
    assert.match(deferred.stdout, /Exact reinstall target passed inspection/);
    assert.doesNotMatch(deferred.stdout, /Reinstall is not currently eligible/);
    if (context.channel.startsWith('exact:')) {
      assert.doesNotMatch(deferred.stdout, /--channel (latest|beta)/, 'public CLI already resolves the retained exact channel from config');
      const releaseResolutionStart = source.indexOf('stage="release resolution"');
      assert.ok(releaseResolutionStart > 0);
      const selection = source.slice(
        source.indexOf('if [[ -n "$requested_channel_override" ]]', releaseResolutionStart),
        source.indexOf('\nif [[ -n "${OYSTERUN_INSTALL_TEST_PACKAGE:-}" ]]', releaseResolutionStart)
      );
      const recorded = JSON.parse(readFileSync(join(f.configDir, 'config.json'), 'utf8')).oysterun_update_channel;
      const resolved = spawnSync('/bin/bash', ['--noprofile', '--norc', '-eu', '-c', `recorded_channel=${shellQuote(recorded)}; requested_channel_override=''; fail() { exit 1; };\n${selection}\nprintf '%s' "$selected_channel"`], { env, encoding: 'utf8' });
      assert.equal(resolved.status, 0, resolved.stderr);
      assert.equal(resolved.stdout, context.channel);
    } else assert.ok(deferred.stdout.includes(`--channel ${context.channel} --reinstall`));
    if (context.transport) assert.ok(readFileSync(transportLog, 'utf8').split('\n').filter(Boolean).every(value => value === context.transport));
    else assert.equal(existsSync(transportLog), false);
    for (const [path, bytes] of deferredBefore) assert.deepEqual(readFileSync(path), bytes, 'executed deferred command cannot write retained state');
  }
});

test('current-package diagnostics retain real live mismatch, unrelated target and restore-required refusals', async t => {
  const f = transitionFixture(t); f.transition();
  const unrelatedOwner = spawn(process.execPath, ['-e', 'console.log("ready");setInterval(()=>{},1000)']);
  t.after(async () => {
    if (unrelatedOwner.exitCode === null) {
      const exited = once(unrelatedOwner, 'exit'); unrelatedOwner.kill('SIGTERM'); await exited;
    }
  });
  await once(unrelatedOwner.stdout, 'data');
  const diagnose = () => spawnSync(process.execPath, ['--import', f.preload, join(root, 'host-service/cli/installer-recovery-guidance.mjs'),
    f.configDir, f.active, '1.6.0-beta.13', 'beta', f.userHome, f.uid, 'true'], { env: { ...process.env }, encoding: 'utf8' });
  for (const patch of [
    { runtime: { package_version: '1.6.0-beta.17' }, reason: /cannot bind/ },
    { runtime: { repo_root: f.userHome }, reason: /cannot bind/ },
    { operation: { status: 'rollback_failed', next_safe_action: 'restore_and_restart', lifecycle_owner_pid: process.pid }, reason: /progressed beyond initial preflight/ },
    { operation: { status: 'resolving_update', running: true, lifecycle_owner_pid: unrelatedOwner.pid }, reason: /separate live lifecycle owner/ },
  ]) {
    f.transition(); Object.assign(f.runtime, patch.runtime); Object.assign(f.operation, patch.operation); f.save();
    const before = retainedFiles(f);
    const result = diagnose();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Reinstall is not currently eligible/);
    assert.match(result.stdout, patch.reason);
    assert.doesNotMatch(result.stdout, /Next: curl/);
    for (const [path, bytes] of before) assert.deepEqual(readFileSync(path), bytes);
  }
  f.transition();
  writeFileSync(join(f.active, 'package.json'), '{}');
  const before = retainedFiles(f);
  const result = diagnose();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exact active package has no installed version/);
  assert.doesNotMatch(result.stdout, /Next: curl/);
  for (const [path, bytes] of before) assert.deepEqual(readFileSync(path), bytes);
});
