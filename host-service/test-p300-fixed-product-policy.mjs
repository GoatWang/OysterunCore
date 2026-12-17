// P300: provider permission policy and Allowed Path are fixed product policy.
// Ordinary mode ignores old stored values and no longer writes them; only the
// dedicated provider_permission Debug switch enables legal non-default values.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST = new URL(".", import.meta.url).href;

// Each scenario runs in its own process with an isolated Host config dir and
// no inherited OYSTERUN_* variables.
function scenario(t, body) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p300-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "agent"), { recursive: true });
  const script = `
    import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
    import { dirname, join } from "node:path";
    const config = await import(${JSON.stringify(HOST + "config.mjs")});
    const { writeProviderModelParams } = await import(${JSON.stringify(HOST + "provider-model-params.mjs")});
    writeProviderModelParams({ provider_models: { codex: { models: [{ id: "gpt-5.5", reasoningEffortOptions: ["low", "medium", "high"], defaultReasoningEffort: "medium" }] } } });
    const agent = await import(${JSON.stringify(HOST + "agent-config.mjs")});
    const scheduler = await import(${JSON.stringify(HOST + "scheduler-setup-snapshot-contract.mjs")});
    const ROOT = ${JSON.stringify(root)};
    const folder = join(ROOT, "agent");
    const writeJson = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value, null, 2)); };
    const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
    const debugPath = () => config.getDebugConfigPath();
    const setDebug = (enabled) => config.writeDebugConfig({ provider_permission: { debug_mode_dropdown_enable: enabled } });
    const profile = (iface) => writeJson(agent.getAgentConfigPaths(folder).configPath, { interface: iface });
    const out = {};
    ${body}
    process.stdout.write(JSON.stringify(out));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { PATH: process.env.PATH, HOME: join(root, "home"), TMPDIR: join(root, "") ,
      OYSTERUN_CONFIG_DIR: join(root, "host") },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const OLD_SESSION_DEFAULTS = {
  claude: { permission_mode: "default" },
  codex: { model: "gpt-5.5", approval_policy: "on-request", sandbox_mode: "workspace-write" },
  xai: { approval_policy: "default" },
};

test("P300 ordinary mode ignores old stored session defaults and Session Profile values for all three providers", (t) => {
  const out = scenario(t, `
    config.writeConfig({});
    const raw = readJson(config.getConfigPath());
    raw.session_defaults = ${JSON.stringify(OLD_SESSION_DEFAULTS)};
    writeJson(config.getConfigPath(), raw);
    const sd = config.readConfig().session_defaults;
    out.defaults = [sd.claude.permission_mode, sd.codex.approval_policy, sd.codex.sandbox_mode, sd.xai.approval_policy];
    profile({ provider: "claude", permission_mode: "plan" });
    out.claude = agent.resolveAgentRuntimeConfig(folder).runtime.permissionMode;
    profile({ provider: "codex", approval_policy: "on-request", sandbox_mode: "read-only" });
    const codex = agent.resolveAgentRuntimeConfig(folder).runtime;
    out.codex = [codex.approvalPolicy, codex.sandboxMode];
    profile({ provider: "xai", approval_policy: "default" });
    out.xai = agent.resolveAgentRuntimeConfig(folder).runtime.approvalPolicy;
    out.codexRestoreOverride = agent.resolveAgentRuntimeConfig(folder, { provider: "codex", sandboxMode: "workspace-write", approvalPolicy: "on-request" }).runtime.sandboxMode;
  `);
  assert.deepEqual(out.defaults, ["bypassPermissions", "never", "danger-full-access", "always-approve"]);
  assert.equal(out.claude, "bypassPermissions");
  assert.deepEqual(out.codex, ["never", "danger-full-access"]);
  assert.equal(out.xai, "always-approve");
  assert.equal(out.codexRestoreOverride, "danger-full-access");
});

test("P300 the dedicated Debug switch enables the same legal non-default stored values", (t) => {
  const out = scenario(t, `
    config.writeConfig({});
    setDebug(true);
    const raw = readJson(config.getConfigPath());
    raw.session_defaults = ${JSON.stringify(OLD_SESSION_DEFAULTS)};
    writeJson(config.getConfigPath(), raw);
    const sd = config.readConfig().session_defaults;
    out.defaults = [sd.claude.permission_mode, sd.codex.approval_policy, sd.codex.sandbox_mode, sd.xai.approval_policy];
    profile({ provider: "claude", permission_mode: "plan" });
    out.claude = agent.resolveAgentRuntimeConfig(folder).runtime.permissionMode;
    profile({ provider: "codex", approval_policy: "on-request", sandbox_mode: "read-only" });
    const codex = agent.resolveAgentRuntimeConfig(folder).runtime;
    out.codex = [codex.approvalPolicy, codex.sandboxMode];
    profile({ provider: "xai", approval_policy: "default" });
    out.xai = agent.resolveAgentRuntimeConfig(folder).runtime.approvalPolicy;
  `);
  assert.deepEqual(out.defaults, ["default", "on-request", "workspace-write", "default"]);
  assert.equal(out.claude, "plan");
  assert.equal(out.codex[0], "on-request"); // sandbox keeps its pre-existing Debug-mode rules
  assert.equal(out.xai, "default");
});

test("P300 ordinary saves no longer write session-default permission fields; Debug mode keeps them", (t) => {
  const out = scenario(t, `
    config.writeConfig({ session_defaults: ${JSON.stringify(OLD_SESSION_DEFAULTS)} });
    const off = readJson(config.getConfigPath()).session_defaults;
    out.off = [off.claude.permission_mode ?? null, off.codex.approval_policy ?? null, off.codex.sandbox_mode ?? null, off.xai.approval_policy ?? null, off.codex.model];
    setDebug(true);
    config.writeConfig({ session_defaults: ${JSON.stringify(OLD_SESSION_DEFAULTS)} });
    const on = readJson(config.getConfigPath()).session_defaults;
    out.on = [on.claude.permission_mode, on.codex.approval_policy, on.codex.sandbox_mode, on.xai.approval_policy];
  `);
  assert.deepEqual(out.off.slice(0, 4), [null, null, null, null]);
  assert.ok(out.off[4], "other session defaults are still written");
  assert.deepEqual(out.on, ["default", "on-request", "workspace-write", "default"]);
});

test("P300 Allowed Path restriction is product policy: a legacy disabled=false value is ignored and not written", (t) => {
  const out = scenario(t, `
    config.writeConfig({});
    writeJson(debugPath(), { allowed_path: { disabled: false, debug_ui_enabled: true } });
    out.debug = config.readDebugConfig().allowed_path;
    out.runtime = config.readConfig().allowed_path;
    out.workspace = agent.resolveWorkspacePolicy(folder, { allowed_path_policy: { disabled: false } }).allowedPathPolicy;
    setDebug(false);
    out.written = readJson(debugPath()).allowed_path || null;
  `);
  assert.deepEqual(out.debug, { debug_ui_enabled: true });
  assert.equal(Object.hasOwn(out.runtime, "disabled"), false);
  assert.equal(out.workspace.disabled, true);
  assert.equal(out.written === null || !Object.hasOwn(out.written, "disabled"), true);
});

test("P300 an old Scheduler snapshot with a non-default value runs the fixed policy in ordinary mode, and keeps it in Debug mode", (t) => {
  const out = scenario(t, `
    config.writeConfig({});
    profile({ provider: "codex" });
    const run = () => scheduler.completeSchedulerSessionSetupPayloadForRuntime({ agentFolder: folder,
      sessionPayload: { provider: "codex", agent_folder: folder, approval_policy: "on-request" }, label: "setup_snapshot" });
    const off = run();
    out.off = [off.sessionPayload.approval_policy, off.runtimeResolution.resolved.runtime.approvalPolicy, off.runtimeResolution.resolved.runtime.sandboxMode];
    setDebug(true);
    const on = run();
    out.on = [on.sessionPayload.approval_policy, on.runtimeResolution.resolved.runtime.approvalPolicy];
  `);
  assert.deepEqual(out.off, ["never", "never", "danger-full-access"]);
  assert.deepEqual(out.on, ["on-request", "on-request"]);
});

test("P300 the provider permission confirmation is gone from the Host, GUI and CLI; requests are validated before start or write", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const cli = readFileSync(new URL("./cli/product-cli.mjs", import.meta.url), "utf8");
  const setup = readFileSync(new URL("../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx", import.meta.url), "utf8");
  const profile = readFileSync(new URL("../dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx", import.meta.url), "utf8");
  for (const source of [server, cli, setup, profile]) {
    assert.doesNotMatch(source, /confirm_beta_provider_permission_mode|confirmBetaProviderPermissionMode/);
  }
  assert.match(server, /ordinary mode uses the fixed \$\{providerId\} permission policy/);
  assert.match(server, /function validateSchedulerTargetProviderPermissionRequest\(targetBinding\)/);
  assert.equal((server.match(/validateSchedulerTargetProviderPermissionRequest\(target\.targetBinding\);/g) || []).length, 2);
  assert.match(server, /function omitStoredProviderPermissionPolicy\(configObject\)/);
});

test("P300 a Host-restart restore applies the fixed policy in ordinary mode and keeps recorded values only with the Debug switch", async () => {
  const { resolveRestoredProviderPermission } = await import("./session-manager.mjs");
  const record = { permission_mode: "default", approval_policy: "on-request", sandbox_mode: "workspace-write" };
  assert.deepEqual(resolveRestoredProviderPermission("claude", record, false),
    { permissionMode: "bypassPermissions", approvalPolicy: undefined, sandboxMode: undefined });
  assert.deepEqual(resolveRestoredProviderPermission("codex", record, false),
    { permissionMode: undefined, approvalPolicy: "never", sandboxMode: "danger-full-access" });
  assert.deepEqual(resolveRestoredProviderPermission("xai", { approval_policy: "default", permission_mode: "default" }, false),
    { permissionMode: undefined, approvalPolicy: "always-approve", sandboxMode: undefined });
  assert.deepEqual(resolveRestoredProviderPermission("codex", record, true),
    { permissionMode: "default", approvalPolicy: "on-request", sandboxMode: "workspace-write" });
  const source = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  assert.match(source, /\.\.\.resolveRestoredProviderPermission\(\s*provider,\s*record,\s*isProviderPermissionDebugModeEnabled\(readConfig\(\)\)\s*\)/);
});
