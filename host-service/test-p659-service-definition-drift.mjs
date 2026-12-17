// P659 (E4 row 1): service-definition drift across the lifecycle entry points.
// The definition holds only Oysterun-owned values; environment drift is
// rewritten once and audited; an Oysterun-owned field changed by someone else
// is refused with the field name and the file left untouched, and the printed
// fix (service:install) works while the Host is stopped and while it runs.
// Fixture HOME, stack and port; launchctl is a recording fake on PATH (and on
// the lifecycle PATH through a configured provider folder). No real launchd
// job, Host or provider is started.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// Namespace import: the same file also runs against an unmodified Beta to
// show which rows fail before P659 (missing exports fail per case, not at link).
import * as migration from "./service-definition-migration.mjs";
import { buildServiceRenderBundle } from "./lifecycle-service-render-bundle.mjs";
import { getNodeNpmRuntimeIdentityPath, resolveNodeNpmRuntimeIdentity, writeNodeNpmRuntimeIdentity } from "./node-npm-runtime-identity.mjs";
import { writeUpdateOperationState } from "./update-reminder-state.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const commonPath = join(root, "tool_scripts", "oysterun_service_common.sh");
const isMac = process.platform === "darwin";
const STACK = "p659drift";

const FAKE_LAUNCHCTL = `#!/bin/bash
# Recording fake: state lives in $P659_LAUNCHD_STATE.
state="\${P659_LAUNCHD_STATE:?}"
printf '%s\\n' "$*" >> "$state/calls.log"
case "$1" in
  list)
    if [[ -f "$state/running.pid" ]]; then printf '{\\n\\t"PID" = %s;\\n};\\n' "$(cat "$state/running.pid")"; exit 0; fi
    exit 113 ;;
  print)
    if [[ "$2" == */com.oysterun.* ]]; then [[ -f "$state/loaded" ]] && exit 0; exit 113; fi
    exit 0 ;;
  bootout) rm -f "$state/loaded"; exit 0 ;;
  bootstrap) touch "$state/loaded"; exit 0 ;;
  *) exit 0 ;;
esac
`;

function writeExecutable(path, source) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  chmodSync(path, 0o755);
}

async function freePort() {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "p659-drift-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const stacks = join(dir, "stacks");
  const configDir = join(stacks, STACK, "host");
  const fakebin = join(dir, "fakebin");
  const launchd = join(dir, "launchd");
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(launchd, { recursive: true });
  writeExecutable(join(fakebin, "launchctl"), FAKE_LAUNCHCTL);
  // A configured provider folder puts the fake launchctl on the lifecycle PATH too.
  writeExecutable(join(fakebin, "claude"), "#!/bin/sh\necho 2.0.0\n");
  const port = await freePort();
  const config = { port, claude_command: join(fakebin, "claude") };
  writeFileSync(join(configDir, "config.json"), `${JSON.stringify(config)}\n`);
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(configDir, identity);
  const plist = join(home, "Library", "LaunchAgents", `com.oysterun.host.${STACK}.plist`);
  const callerPath = `${fakebin}:${process.env.PATH}`;
  return { dir, home, stacks, configDir, fakebin, launchd, port, config, identity, plist, callerPath };
}

function env(fx, { path = fx.callerPath, extra = {} } = {}) {
  return {
    PATH: path,
    HOME: fx.home,
    TMPDIR: `${fx.dir}/`,
    LC_ALL: "C",
    USER: process.env.USER || "p659",
    COMMON_PATH: commonPath,
    OYSTERUN_STACKS_DIR: fx.stacks,
    OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath,
    P659_LAUNCHD_STATE: fx.launchd,
    ...extra,
  };
}

// Calls the shared functions directly, as every entry point does.
function bash(fx, body, options = {}) {
  const source = `set -euo pipefail
source "$COMMON_PATH"
STACK_NAME=${STACK}
HOST_PORT_OVERRIDE=${fx.port}
configure_stack_runtime
NODE_BIN="${fx.identity.node_path}"
NODE_NPM_BUNDLE_NODE_PATH="${fx.identity.node_path}"
NODE_NPM_BUNDLE_NPM_CLI_PATH="${fx.identity.npm_cli_path}"
IDENTITY_PATH="$(node_npm_runtime_identity_path)"
${body}`;
  return spawnSync("/bin/bash", ["-c", source], { cwd: root, encoding: "utf8", env: env(fx, options) });
}

// Entry point: tool_scripts/preflight_oysterun_restart.sh is what CLI restart,
// restart --restore-sessions, Host Preferences Restart, the update initial
// preflight (server runCompleteHostLifecyclePreflight) and Setup on a running
// Host run before they stop anything.
function restartPreflight(fx, { expectedPid = null, ...options } = {}) {
  const args = [join(root, "tool_scripts", "preflight_oysterun_restart.sh"), "--stack", STACK, "--port", String(fx.port)];
  if (expectedPid) args.push("--expected-host-pid", String(expectedPid));
  return spawnSync("/bin/bash", args, { cwd: root, encoding: "utf8", env: env(fx, options) });
}

// Entry point: service:install (tool_scripts/install_oysterun_launch_agents.sh).
function serviceInstall(fx, options = {}) {
  return spawnSync("/bin/bash", [join(root, "tool_scripts", "install_oysterun_launch_agents.sh"),
    "--stack", STACK, "--port", String(fx.port), "--no-start"], {
    cwd: root, encoding: "utf8", env: env(fx, { ...options, extra: { OYSTERUN_NODE_BIN: process.execPath, ...(options.extra || {}) } }),
  });
}

const install = (fx, options) =>
  bash(fx, `render_macos_launch_agent_definition "$(launch_agent_plist_path_for_label "$HOST_LABEL")" install "$(build_launch_path "$NODE_BIN" "$CONFIG_PATH")"`, options);
const preflight = (fx, options) =>
  bash(fx, `preflight_macos_launch_agent_definition "$NODE_BIN" "${fx.identity.npm_cli_path}" "$IDENTITY_PATH" "$(build_launch_path "$NODE_BIN" "$CONFIG_PATH")"`, options);
const launchPath = (fx, options) => bash(fx, `build_launch_path "$NODE_BIN" "$CONFIG_PATH"`, options);
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const plistJson = (path) => JSON.parse(spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" }).stdout);
const plutil = (...args) => assert.equal(spawnSync("/usr/bin/plutil", args, { encoding: "utf8" }).status, 0);
const output = (result) => `${result.stdout}\n${result.stderr}`;
const definitionCode = (result) =>
  (/check=service_definition_fields result=[a-z]+ code=([a-z_]+)/.exec(output(result)) || [])[1] || null;
const definitionFields = (result) =>
  (/check=service_definition_fields result=[a-z]+ code=[a-z_]+ fields=([^\s]+)/.exec(output(result)) || [])[1] || null;
const auditLog = (fx) => join(fx.stacks, STACK, "logs", "service-control.jsonl");
const audits = (fx, action) => existsSync(auditLog(fx))
  ? readFileSync(auditLog(fx), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.action === action)
  : [];
const { renderServiceDefinition } = migration;
const compareServiceDefinitionFields = (...args) => migration.compareServiceDefinitionFields(...args);
const serviceDefinitionLaunchPathEntries = (nodePath) => migration.serviceDefinitionLaunchPathEntries
  ? migration.serviceDefinitionLaunchPathEntries(nodePath)
  : [...new Set([dirname(nodePath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])];
const expectedDefinitionPath = (fx) => serviceDefinitionLaunchPathEntries(fx.identity.node_path).join(":");

function addProvider(fx, folder, name) {
  const bin = join(fx.home, folder);
  writeExecutable(join(bin, name), "#!/bin/sh\necho 1.0.0\n");
  return bin;
}

// The definition the releases before P659 wrote: provider folders frozen in.
function freezeOldProviderPath(fx, extraFolders) {
  const oldPath = [dirname(fx.identity.node_path), ...extraFolders,
    "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  plutil("-replace", "EnvironmentVariables.PATH", "-string", oldPath, fx.plist);
  return oldPath;
}

// A stand-in Host process: cwd is this package's host-service folder (as the
// real Host's is), its command line names server.mjs, and it listens on the
// stack port, so the process and listener identity checks see a running Host.
async function startFakeHost(t, fx) {
  const script = join(fx.dir, "fake-host", "server.mjs");
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, `import { createServer } from "node:http";
createServer((req, res) => { res.writeHead(200); res.end("ok"); }).listen(${fx.port}, "127.0.0.1");\n`);
  const child = spawn(process.execPath, [script], { cwd: join(root, "host-service"), stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });
  for (let attempt = 0; attempt < 100; attempt++) {
    const probe = spawnSync("/usr/sbin/lsof", ["-nP", `-iTCP:${fx.port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
    if (probe.stdout.trim()) break;
    await new Promise((done) => setTimeout(done, 50));
  }
  writeFileSync(join(fx.launchd, "running.pid"), `${child.pid}\n`);
  writeFileSync(join(fx.launchd, "loaded"), "");
  return child;
}

test("P659 field comparison: environment-derived PATH only, owned fields named, values never printed", () => {
  const base = { Label: "a", ProgramArguments: ["x", "--stack", "s"], EnvironmentVariables: { PATH: "/n:/usr/bin", OYSTERUN_NODE_BIN: "/n/node" } };
  assert.deepEqual(compareServiceDefinitionFields(base, structuredClone(base)).kind, "equal");
  const pathOnly = compareServiceDefinitionFields({ ...base, EnvironmentVariables: { ...base.EnvironmentVariables, PATH: "/old" } }, base);
  assert.equal(pathOnly.kind, "environment_drift");
  assert.deepEqual(pathOnly.changed_fields, ["EnvironmentVariables.PATH"]);
  const owned = compareServiceDefinitionFields({ ...base, Disabled: true, Label: "b" }, base);
  assert.equal(owned.kind, "owned_field_changed");
  assert.deepEqual(owned.owned_fields, ["Disabled", "Label"]);
  const missingEnv = compareServiceDefinitionFields({ ...base, EnvironmentVariables: { PATH: "/n:/usr/bin" } }, base);
  assert.deepEqual(missingEnv.owned_fields, ["EnvironmentVariables.OYSTERUN_NODE_BIN"]);
  const extraDerived = compareServiceDefinitionFields(
    { ...base, EnvironmentVariables: { ...base.EnvironmentVariables, OYSTERUN_NODE_BIN: "/m/node" } }, base,
    { environmentDerived: ["EnvironmentVariables.PATH", "EnvironmentVariables.OYSTERUN_NODE_BIN"] });
  assert.equal(extraDerived.kind, "environment_drift");
  assert.equal(JSON.stringify(owned).includes("/n/node"), false);
});

test("P659 renderers: definition PATH is the Node folder plus system folders, from both bundle builders", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p659-bundle-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configDir = join(dir, "stacks", STACK, "host");
  mkdirSync(configDir, { recursive: true });
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  const bundle = buildServiceRenderBundle({
    toolchain: identity, stackName: STACK, registry: { source: "installed_package", override_active: false },
    packageRoot: root, packageVersion: "0.0.0-p659", configDir, configPath: join(configDir, "config.json"), port: 17659,
    environment: { USER: "p659", PATH: `${dir}/provider-bin:/usr/bin` }, homeDir: join(dir, "home"),
  });
  assert.deepEqual(bundle.provider_resolution.path_entries, serviceDefinitionLaunchPathEntries(identity.node_path));
  const rendered = renderServiceDefinition(bundle, { compatibility: false });
  assert.equal(rendered.definition.EnvironmentVariables.PATH, serviceDefinitionLaunchPathEntries(identity.node_path).join(":"));
  // An older builder that still passes provider folders renders the same PATH.
  const legacy = renderServiceDefinition({ ...bundle, provider_resolution: { path_entries: ["/frozen/provider", "/usr/bin"], environment: {} } }, { compatibility: false });
  assert.equal(legacy.sha256, rendered.sha256);
});

test("S1-S10 + H37 through the shared definition preflight", { skip: !isMac && "macOS service definition" }, async (t) => {
  await t.test("S1 no drift: exact_match", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(install(fx).status, 0);
    const result = preflight(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(definitionCode(result), "exact_match");
    assert.equal(plistJson(fx.plist).EnvironmentVariables.PATH, expectedDefinitionPath(fx));
  });
  await t.test("S2/D1 H37: OpenCode appears in ~/.opencode/bin after install", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(install(fx).status, 0);
    const before = sha(fx.plist);
    const opencode = addProvider(fx, ".opencode/bin", "opencode");
    assert.ok(launchPath(fx).stdout.split(":").includes(opencode), "the Host still resolves OpenCode at launch");
    const result = preflight(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(definitionCode(result), "exact_match");
    assert.equal(sha(fx.plist), before);
  });
  await t.test("S3 old definition with frozen provider folders (8802 today) is rewritten once and audited", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(install(fx).status, 0);
    const opencode = addProvider(fx, ".opencode/bin", "opencode");
    freezeOldProviderPath(fx, [join(fx.home, ".local/bin"), opencode]);
    const before = sha(fx.plist);
    const first = preflight(fx);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(definitionCode(first), "environment_drift_rewritten");
    assert.equal(definitionFields(first), "EnvironmentVariables.PATH");
    assert.notEqual(sha(fx.plist), before);
    assert.equal(plistJson(fx.plist).EnvironmentVariables.PATH, expectedDefinitionPath(fx));
    const [audit] = audits(fx, "service_definition_refresh");
    assert.match(audit.detail, new RegExp(`old_sha256=${before};new_sha256=${sha(fx.plist)};fields=EnvironmentVariables.PATH`));
    const second = preflight(fx);
    assert.equal(definitionCode(second), "exact_match");
  });
  await t.test("S4/D4 caller PATH differs (Terminal vs Host)", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(install(fx).status, 0);
    const terminal = preflight(fx, { path: `${fx.fakebin}:/usr/bin:/bin` });
    assert.equal(definitionCode(terminal), "exact_match", terminal.stderr);
  });
  for (const [name, mutate, field] of [
    ["S5 ProgramArguments stack", (p) => plutil("-replace", "ProgramArguments.2", "-string", "other", p), "ProgramArguments"],
    ["S6 Label", (p) => plutil("-replace", "Label", "-string", "com.example.other", p), "Label"],
    ["S7 WorkingDirectory", (p) => plutil("-replace", "WorkingDirectory", "-string", "/tmp", p), "WorkingDirectory"],
    ["S8 foreign key Disabled", (p) => plutil("-insert", "Disabled", "-bool", "true", p), "Disabled"],
    ["S9 OYSTERUN_NODE_BIN", (p) => plutil("-replace", "EnvironmentVariables.OYSTERUN_NODE_BIN", "-string", "/tmp/decoy-node", p), "EnvironmentVariables.OYSTERUN_NODE_BIN"],
    ["S10 wrong stack plus old PATH", (p) => {
      plutil("-replace", "ProgramArguments.2", "-string", "other", p);
      plutil("-replace", "EnvironmentVariables.PATH", "-string", "/tmp/old:/usr/bin:/bin:/usr/sbin:/sbin", p);
    }, "ProgramArguments"],
  ]) {
    await t.test(`${name}: refused with the field named, file untouched`, async (tt) => {
      const fx = await fixture(tt);
      assert.equal(install(fx).status, 0);
      mutate(fx.plist);
      const before = sha(fx.plist);
      const result = preflight(fx);
      assert.notEqual(result.status, 0);
      assert.equal(definitionCode(result), "owned_field_changed");
      assert.ok(definitionFields(result).split(",").includes(field), definitionFields(result));
      assert.equal(definitionFields(result).includes("EnvironmentVariables.PATH"), false, "PATH is never an owned field");
      assert.match(result.stderr, /fix: run 'oysterun service:install'/);
      assert.equal(result.stderr.includes("/tmp/decoy-node"), false, "values are never printed");
      assert.equal(sha(fx.plist), before);
    });
  }
});

test("D1-D4, D11, D12, D18 through the restart/update preflight entry point", { skip: !isMac && "macOS service definition" }, async (t) => {
  await t.test("D1 old definition + OpenCode appears: rewritten before stop, then exact", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const opencode = addProvider(fx, ".opencode/bin", "opencode");
    freezeOldProviderPath(fx, [opencode]);
    const first = restartPreflight(fx);
    assert.equal(first.status, 0, output(first));
    assert.equal(definitionCode(first), "environment_drift_rewritten");
    assert.match(first.stdout, /lifecycle preflight passed/);
    const second = restartPreflight(fx);
    assert.equal(definitionCode(second), "exact_match", output(second));
  });
  await t.test("D2 provider CLI moved or removed", async (tt) => {
    const fx = await fixture(tt);
    const opencode = addProvider(fx, ".opencode/bin", "opencode");
    assert.equal(serviceInstall(fx).status, 0);
    const before = sha(fx.plist);
    rmSync(opencode, { recursive: true, force: true });
    addProvider(fx, ".local/bin", "opencode");
    const result = restartPreflight(fx);
    assert.equal(definitionCode(result), "exact_match", output(result));
    assert.equal(sha(fx.plist), before);
  });
  await t.test("D3 provider command changed in config", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const before = sha(fx.plist);
    const moved = addProvider(fx, "other-bin", "claude");
    writeFileSync(join(fx.configDir, "config.json"), `${JSON.stringify({ ...fx.config, claude_command: join(moved, "claude"), codex_command: join(moved, "claude") })}\n`);
    writeExecutable(join(moved, "launchctl"), FAKE_LAUNCHCTL);
    const result = restartPreflight(fx);
    assert.equal(definitionCode(result), "exact_match", output(result));
    assert.equal(sha(fx.plist), before);
  });
  await t.test("D4 Terminal vs Host caller PATH and npm prefix give the same result", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const extra = addProvider(fx, "npm-prefix/bin", "codex");
    writeFileSync(join(fx.home, ".npmrc"), `prefix=${join(fx.home, "npm-prefix")}\n`);
    const terminal = restartPreflight(fx, { path: `${fx.fakebin}:${extra}:/usr/bin:/bin`, extra: { NPM_CONFIG_PREFIX: join(fx.home, "npm-prefix") } });
    const host = restartPreflight(fx);
    assert.equal(definitionCode(terminal), "exact_match", output(terminal));
    assert.equal(definitionCode(host), "exact_match", output(host));
  });
  await t.test("D11 shortened caller PATH without /usr/sbin", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const result = restartPreflight(fx, { path: `${fx.fakebin}:/usr/bin:/bin` });
    assert.equal(result.status, 0, output(result));
    assert.equal(definitionCode(result), "exact_match");
  });
  await t.test("D12 owned field edited: refused, then the printed fix works while stopped", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    plutil("-replace", "WorkingDirectory", "-string", "/tmp", fx.plist);
    const before = sha(fx.plist);
    const refused = restartPreflight(fx);
    assert.notEqual(refused.status, 0);
    assert.equal(definitionCode(refused), "owned_field_changed");
    assert.equal(definitionFields(refused), "WorkingDirectory");
    assert.equal(sha(fx.plist), before);
    const fixed = serviceInstall(fx);
    assert.equal(fixed.status, 0, output(fixed));
    assert.equal(definitionCode(restartPreflight(fx)), "exact_match");
  });
  await t.test("D18 loaded label but no definition under this HOME: refused the same from both entry points", async (tt) => {
    const fx = await fixture(tt);
    writeFileSync(join(fx.launchd, "running.pid"), "999999\n");
    const viaScript = restartPreflight(fx);
    const viaFunction = preflight(fx);
    for (const result of [viaScript, viaFunction]) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no readable exact service definition/);
    }
    unlinkSync(join(fx.launchd, "running.pid"));
  });
});

test("Install on a running Host and restart preflight with the running Host", { skip: !isMac && "macOS service definition" }, async (t) => {
  await t.test("running Host, owned field edited: restart refuses (Host untouched), service:install fixes it", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const host = await startFakeHost(tt, fx);
    plutil("-replace", "ProgramArguments.2", "-string", "other", fx.plist);
    const refused = restartPreflight(fx, { expectedPid: host.pid });
    assert.notEqual(refused.status, 0);
    assert.equal(definitionCode(refused), "owned_field_changed", output(refused));
    assert.equal(spawnSync("/bin/kill", ["-0", String(host.pid)]).status, 0, "the running Host is untouched");
    const fixed = serviceInstall(fx);
    assert.equal(fixed.status, 0, output(fixed));
    assert.match(fixed.stdout, /check=service_definition result=skipped code=install_rewrites_definition/);
    assert.match(fixed.stdout, /check=process_and_listener_identity result=passed/);
    assert.equal(plistJson(fx.plist).ProgramArguments[2], STACK);
    const passes = restartPreflight(fx, { expectedPid: host.pid });
    assert.equal(passes.status, 0, output(passes));
    assert.equal(definitionCode(passes), "exact_match");
  });
  await t.test("running Host, old definition with frozen provider folders: restart preflight rewrites it and passes", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const host = await startFakeHost(tt, fx);
    freezeOldProviderPath(fx, [addProvider(fx, ".opencode/bin", "opencode")]);
    const result = restartPreflight(fx, { expectedPid: host.pid });
    assert.equal(result.status, 0, output(result));
    assert.equal(definitionCode(result), "environment_drift_rewritten");
    assert.equal(audits(fx, "service_definition_refresh").length, 1);
  });
  await t.test("P659 correction 2: operation stuck past the time limit + definition missing: service:install recreates it", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const host = await startFakeHost(tt, fx);
    const stuck = { operation_id: "p659-stuck", status: "update_recovery_required", running: false,
      transaction_kind: "update_and_restart", requested_at: new Date(Date.now() - 3600_000).toISOString(),
      updated_at: new Date(Date.now() - 3600_000).toISOString(), current_version: "1.6.0-beta.47", target_version: "1.6.0-beta.48" };
    writeUpdateOperationState(stuck, { configDir: fx.configDir });
    // With the definition present the operation still blocks install (its digest problem closes by the time limit).
    const blocked = serviceInstall(fx);
    assert.notEqual(blocked.status, 0);
    assert.match(output(blocked), /Blocking operation p659-stuck/);
    unlinkSync(fx.plist);
    // Not yet past the time limit: still refused.
    writeUpdateOperationState({ ...stuck, requested_at: new Date().toISOString() }, { configDir: fx.configDir });
    assert.notEqual(serviceInstall(fx).status, 0);
    assert.equal(existsSync(fx.plist), false);
    writeUpdateOperationState(stuck, { configDir: fx.configDir });
    const fixed = serviceInstall(fx);
    assert.equal(fixed.status, 0, output(fixed));
    assert.match(fixed.stdout, /past the time limit and the service definition is missing/);
    assert.match(fixed.stdout, /check=process_and_listener_identity result=passed/);
    assert.equal(existsSync(fx.plist), true, "the definition is recreated");
    assert.equal(plistJson(fx.plist).ProgramArguments[2], STACK);
    void host;
  });
  await t.test("correction 3 D5: a decoy newer node launching the CLI does not replace the recorded Node at install", async (tt) => {
    const fx = await fixture(tt);
    assert.equal(serviceInstall(fx).status, 0);
    const host = await startFakeHost(tt, fx);
    void host;
    const marker = join(fx.dir, "decoy-used");
    const decoyDir = join(fx.dir, "decoy-bin");
    writeExecutable(join(decoyDir, "node"), `#!/bin/sh\nprintf used >> ${JSON.stringify(marker)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
    const identityFile = getNodeNpmRuntimeIdentityPath(fx.configDir);
    const before = JSON.parse(readFileSync(identityFile, "utf8")).node_path;
    // As bin/oysterun.mjs does: OYSTERUN_BOOTSTRAP_NODE_BIN = the node that ran the CLI; no OYSTERUN_NODE_BIN.
    const result = spawnSync("/bin/bash", [join(root, "tool_scripts", "install_oysterun_launch_agents.sh"),
      "--stack", STACK, "--port", String(fx.port), "--no-start"], {
      cwd: root, encoding: "utf8",
      env: env(fx, { path: `${decoyDir}:${fx.callerPath}`, extra: { OYSTERUN_BOOTSTRAP_NODE_BIN: join(decoyDir, "node") } }),
    });
    assert.equal(result.status, 0, output(result));
    assert.equal(JSON.parse(readFileSync(identityFile, "utf8")).node_path, before, "the recorded Node is kept");
    assert.equal(plistJson(fx.plist).EnvironmentVariables.OYSTERUN_NODE_BIN, before);
  });
  await t.test("correction 3 finding 6: first install records the node path the user configured, not the resolved version folder", async (tt) => {
    const fx = await fixture(tt);
    rmSync(getNodeNpmRuntimeIdentityPath(fx.configDir), { force: true });
    const stable = join(fx.dir, "node-current");
    symlinkSync(dirname(dirname(process.execPath)), stable);
    const result = spawnSync("/bin/bash", [join(root, "tool_scripts", "install_oysterun_launch_agents.sh"),
      "--stack", STACK, "--port", String(fx.port), "--no-start"], {
      cwd: root, encoding: "utf8",
      env: env(fx, { path: `${join(stable, "bin")}:${fx.callerPath}`, extra: { OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath } }),
    });
    assert.equal(result.status, 0, output(result));
    const recorded = JSON.parse(readFileSync(getNodeNpmRuntimeIdentityPath(fx.configDir), "utf8"));
    assert.equal(recorded.node_path, join(stable, "bin", "node"));
  });
});
