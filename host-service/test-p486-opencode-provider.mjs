#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// P486 stage 2 (proposal 20261108_7 "決定彙整與第二階段範圍", Owner 2026-11-13):
// OpenCode as a provider over `opencode acp`, driven by a fake `opencode` with
// the recorded 1.19.5 shapes. This file selects its own temporary Host folder
// before loading any Host module.
const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const fileConfigRoot = mkdtempSync(join(tmpdir(), "oysterun-p486-config-"));
process.env.OYSTERUN_CONFIG_DIR = join(fileConfigRoot, "host");
test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  rmSync(fileConfigRoot, { recursive: true, force: true });
});

const {
  OpencodeAcpAdapter,
  OPENCODE_LAUNCH_PERMISSION,
  buildOpencodeAcpEnv,
  buildOpencodeAcpLaunchEnv,
  isOpencodeAuthenticationError,
  normalizeOpencodeSessionUpdate,
} = await import("./adapters/opencode-acp-adapter.mjs");
const {
  checkOpencodeExportShape,
  runOpencodeExport,
  opencodeAcpUsage,
  opencodeCallUsage,
  readOpencodeTurnCalls,
} = await import("./opencode-usage-export.mjs");
const {
  OPENCODE_VERIFIED_VERSION,
  parseOpencodeVersionOutput,
} = await import("./opencode-version.mjs");
const { readOpencodeAuthJsonProviders, opencodeAuthPath } = await import("./opencode-auth.mjs");
const { discoverOpencodeProviderModels, filterOpencodeModelOptions, opencodeEffortState } =
  await import("./opencode-acp-model-discovery.mjs");
const { normalizeUsage } = await import("./usage-normalization.mjs");
const { listProviders, getProviderCommandConfigKey } = await import("./provider-registry.mjs");
const { resolveProviderCommand, PROVIDER_COMMAND_IDS, detectProviderInstallation } =
  await import("./provider-command-detection.mjs");
const { normalizeProviderReasoningEffort, normalizeSessionDefaults, getDefaultProviderPermissionPolicy } =
  await import("./config.mjs");
const { oysterunProductSkillRoot } = await import("./provider-skill-roots.mjs");
const { buildProviderAuthRequiredPresentation } = await import("./session-manager.mjs");
const { ProviderAuthManager } = await import("./provider-auth.mjs");
const { runSchedulerAcpProviderCommand } = await import("./scheduler-acp-provider-runner.mjs");
const { buildRuntimeOverridesFromBody, assertExplicitSetupSnapshotRuntimeProof } =
  await import("./scheduler-setup-snapshot-contract.mjs");
const { PLAN_LIMIT_PROVIDERS } = await import("./plan-limit-service.mjs");
const { CROSS_SESSION_SEARCH_PROVIDERS } = await import("./cross-session-search.mjs");
const { sanitizeDesiredOpenSessionRecord } = await import("./desired-open-session-state.mjs");

const hostDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(hostDir, "fixtures", "p486-fake-opencode.mjs");

function waitFor(session, predicate, timeoutMs = 5_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      session.off("event", listener);
      rejectPromise(new Error("fake opencode event timeout"));
    }, timeoutMs);
    const listener = (event) => {
      if (!predicate(event)) return;
      clearTimeout(timer);
      session.off("event", listener);
      resolvePromise(event);
    };
    session.on("event", listener);
  });
}

function waitForExit(session, timeoutMs = 5_000) {
  if (!session.alive) return Promise.resolve();
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error("fake opencode exit timeout")), timeoutMs);
    session.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
}

function readLog(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

const runFixture = (args, options) => spawn(process.execPath, [fixturePath, ...args], options);

function startFake(scenario, options = {}) {
  const root = mkdtempSync(join(tmpdir(), `oysterun-p486-${scenario}-`));
  const logPath = join(root, "fake-opencode.log");
  const statePath = join(root, "fake-opencode-state.json");
  const captures = [];
  const events = [];
  const warnings = [];
  const fakeEnv = {
    FAKE_OPENCODE_SCENARIO: scenario,
    FAKE_OPENCODE_LOG: logPath,
    FAKE_OPENCODE_STATE: statePath,
    ...(options.fakeEnv || {}),
  };
  const adapter = new OpencodeAcpAdapter({
    command: "/fake/opencode",
    spawnFn(command, args, spawnOptions) {
      captures.push({ command, args: [...args], env: spawnOptions.env, cwd: spawnOptions.cwd });
      return runFixture(args, spawnOptions);
    },
    spawnExportFn: (command, args, spawnOptions) => runFixture(args, spawnOptions),
    versionProbe: () => ({ status: "detected", version: options.version || "1.19.5" }),
    logWarn: (line) => warnings.push(line),
    readinessTimeoutMs: 5_000,
    ...(options.adapterOptions || {}),
  });
  const session = adapter.startSession({
    sessionId: options.sessionId || `host-${scenario}`,
    agentId: "fake-agent",
    cwd: root,
    model: options.model === undefined ? "openai/gpt-6-luna" : options.model,
    reasoningEffort: options.reasoningEffort === undefined ? "high" : options.reasoningEffort,
    // P645: an old saved Background subagents value may still arrive; it is ignored.
    ...(options.backgroundSubagents === true ? { backgroundSubagents: true } : {}),
    resumeSessionId: options.resumeSessionId,
    runtimeEnv: { ...fakeEnv, OYSTERUN_RUNTIME_PROBE: "granted" },
  });
  session.on("event", (event) => events.push(event));
  return { adapter, session, root, logPath, statePath, captures, events, warnings };
}

async function cleanup(value) {
  value.session.stop();
  await waitForExit(value.session);
  rmSync(value.root, { recursive: true, force: true });
}

const usageRecords = (events) => events.filter((event) => event.type === "usage.record" && event.finalized === true);

test("registry, commands, config, permission, skills and lists include OpenCode", () => {
  const provider = listProviders({ includeDebugFixtureProvider: false }).find((entry) => entry.id === "opencode");
  assert.ok(provider, "OpenCode is a product provider");
  assert.equal(provider.label, "OpenCode");
  assert.equal(provider.controls.approvalPolicy, false, "Q2: no permission setting");
  assert.equal(provider.controls.reasoningEffort, true, "QU3: effort per model");
  assert.equal(getProviderCommandConfigKey("opencode"), "opencode_command");
  assert.ok(PROVIDER_COMMAND_IDS.includes("opencode"));
  assert.equal(getDefaultProviderPermissionPolicy("opencode"), null);
  assert.equal(normalizeProviderReasoningEffort("opencode", "XHigh"), "xhigh");
  assert.equal(normalizeProviderReasoningEffort("opencode", "bad value"), null);
  const defaults = normalizeSessionDefaults({ default_provider: "opencode" });
  assert.equal(defaults.default_provider, "opencode");
  // P645: no Background subagents default; an old saved value stays as saved (obsolete, never used).
  assert.equal("background_subagents" in defaults.opencode, false, "no Background subagents default");
  assert.equal(normalizeSessionDefaults({ opencode: { background_subagents: true } }).opencode.background_subagents, true,
    "an old saved value is kept as saved, not rewritten");
  assert.equal(oysterunProductSkillRoot("opencode"), ".agents/skills/Oysterun");
  assert.ok(PLAN_LIMIT_PROVIDERS.includes("opencode"), "Plan limit lists OpenCode (No data)");
  assert.ok(CROSS_SESSION_SEARCH_PROVIDERS.includes("opencode"));
  assert.equal(buildRuntimeOverridesFromBody({ provider: "opencode", background_subagents: true }).backgroundSubagents, undefined,
    "P645: a Scheduler setup value is ignored");
  // Scheduler setup snapshots: no permission field, a model without effort allowed.
  assert.doesNotThrow(() => assertExplicitSetupSnapshotRuntimeProof(
    { provider: "opencode", model: "openai/gpt-5.4-mini", agent_folder: "/tmp/x" }, { label: "t" }));
  assert.throws(() => assertExplicitSetupSnapshotRuntimeProof(
    { provider: "opencode", model: "openai/gpt-6-luna", reasoning_effort: "high", approval_policy: "default",
      agent_folder: "/tmp/x" }, { label: "t" }), /permission fields are not valid for opencode/);
});

test("P645: an old saved Background subagents value on a restore record is carried through unchanged", () => {
  const record = sanitizeDesiredOpenSessionRecord({
    session_id: "s", session_name: "n", agent_id: "a", agent_folder: "/f", provider: "opencode",
    model: "openai/gpt-6-luna", background_subagents: true,
  });
  assert.equal(record.background_subagents, true);
});

test("the official installer folder ~/.opencode/bin is searched", () => {
  const home = mkdtempSync(join(tmpdir(), "oysterun-p486-home-"));
  try {
    const bin = join(home, ".opencode", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "opencode"), "#!/bin/sh\necho 1.19.5\n");
    chmodSync(join(bin, "opencode"), 0o755);
    const resolved = resolveProviderCommand("opencode", { config: {}, env: { PATH: "/nonexistent" }, homeDir: home });
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.command, join(bin, "opencode"));
    assert.equal(resolved.source, "opencode_install_bin");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("version line and detection (P645: no Background subagents flag)", async () => {
  assert.equal(OPENCODE_VERIFIED_VERSION, "1.19.5");
  assert.deepEqual(parseOpencodeVersionOutput("1.19.5\n").version, "1.19.5");
  assert.deepEqual(parseOpencodeVersionOutput("opencode v2.3.2\n").version, "2.3.2", "P643: the 2.x line");
  assert.equal(parseOpencodeVersionOutput("opencode-ai 2.3.2"), null);
  const home = mkdtempSync(join(tmpdir(), "oysterun-p486-detect-"));
  try {
    const command = join(home, "opencode");
    writeFileSync(command, "#!/bin/sh\necho 1.19.5\n");
    chmodSync(command, 0o755);
    const detected = await detectProviderInstallation("opencode", { config: { opencode_command: command } });
    assert.equal(detected.state, "installed");
    assert.equal(detected.version, "1.19.5");
    assert.equal("background_subagents_supported" in detected, false);
    writeFileSync(command, "#!/bin/sh\necho opencode v2.3.2\n");
    const newer = await detectProviderInstallation("opencode", { config: { opencode_command: command } });
    assert.equal(newer.version, "2.3.2");
    assert.equal("background_subagents_supported" in newer, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("OpenCode 1.x sign-in list reads only auth.json provider names", async () => {
  const home = mkdtempSync(join(tmpdir(), "oysterun-p486-auth-"));
  try {
    const env = { HOME: home };
    assert.equal(opencodeAuthPath(env), join(home, ".local", "share", "opencode", "auth.json"));
    assert.deepEqual(readOpencodeAuthJsonProviders({ env }), { status: "not_signed_in", providers: [] });
    mkdirSync(join(home, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(opencodeAuthPath(env), JSON.stringify({ openai: { type: "oauth", refresh: "SECRET" }, github: { key: "SECRET2" } }));
    const read = readOpencodeAuthJsonProviders({ env });
    assert.deepEqual(read, { status: "signed_in", providers: ["github", "openai"] });
    assert.ok(!JSON.stringify(read).includes("SECRET"), "no credential value is read out");
    assert.equal(opencodeAuthPath({ HOME: home, XDG_DATA_HOME: "/x/data" }), "/x/data/opencode/auth.json");
    const status = await new ProviderAuthManager({
      getCurrentConfig: () => ({ opencode_command: process.execPath }),
      readOpencodeSignedInFn: () => ({ status: "signed_in", providers: ["openai"] }),
    }).getStatus("opencode");
    assert.equal(status.state, "authenticated");
    assert.equal(status.canStartLogin, false, "Q1: no Oysterun login flow");
    assert.deepEqual(status.signedInProviders, ["openai"]);
    assert.match(status.message, /opencode auth login/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const presentation = buildProviderAuthRequiredPresentation("opencode");
  assert.match(presentation.message, /opencode auth login/);
  assert.equal(presentation.errorScope, "provider_authentication");
});

test("model list: signed-in providers only, never the free default; effort per model", async () => {
  const filtered = filterOpencodeModelOptions(
    { options: [{ value: "opencode/big-pickle", name: "Big Pickle" }, { value: "openai/gpt-6-luna", name: "GPT-6 Luna" }] },
    ["openai"]
  );
  assert.deepEqual(filtered.map((entry) => entry.id), ["openai/gpt-6-luna"]);
  assert.deepEqual(opencodeEffortState([{ id: "effort", currentValue: "none",
    options: ["none", "high", "default"].map((value) => ({ value })) }]), { options: ["none", "high"], defaultValue: "none" });
  const root = mkdtempSync(join(tmpdir(), "oysterun-p486-discovery-"));
  try {
    // A real executable, so the probe runs through the guarded discovery launch and its cleanup.
    const command = join(root, "opencode");
    writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${fixturePath}" "$@"\n`);
    chmodSync(command, 0o755);
    const discovery = await discoverOpencodeProviderModels({
      config: { opencode_command: command },
      configDir: root,
      cwd: root,
      env: { FAKE_OPENCODE_LOG: join(root, "log") },
      readSignedInFn: () => ({ status: "signed_in", providers: ["openai"] }),
    });
    assert.equal(discovery.process_cleanup.guardian_reaped, true, "the probe process is ended");
    assert.deepEqual(discovery.models.map((model) => model.id),
      ["openai/gpt-5.3-codex-spark", "openai/gpt-6-luna", "openai/gpt-6-sol", "openai/gpt-5.4-mini"],
      "every model of the signed-in provider stays selectable");
    // Default model (Owner A, 2026-11-13): OpenCode's configured default is its free model, which is not
    // listed, so no model is the default (never the first listed one).
    assert.deepEqual(discovery.models.filter((model) => model.isDefault).map((model) => model.id), []);
    const luna = discovery.models.find((model) => model.id === "openai/gpt-6-luna");
    assert.deepEqual(luna.reasoningEffortOptions, ["none", "low", "medium", "high", "xhigh", "max"]);
    assert.equal(luna.defaultReasoningEffort, "none");
    assert.deepEqual(discovery.models.find((model) => model.id === "openai/gpt-5.4-mini").reasoningEffortOptions, []);
    assert.equal(discovery.opencode_version, "1.19.5");
    const env = readLog(join(root, "log")).find((entry) => entry.env)?.env;
    const discoveryPermission = JSON.parse(env.OPENCODE_CONFIG_CONTENT).permission;
    assert.equal(discoveryPermission["*"], "allow");
    assert.equal(discoveryPermission.task, "deny", "P645: the model list probe runs without subagents too");
    assert.equal(env.OPENCODE_PERMISSION, null);
    assert.ok(readLog(join(root, "log")).some((entry) => entry.method === "session/close"), "the probe conversation is closed");
    // OpenCode's own configured default wins.
    const configured = await discoverOpencodeProviderModels({
      config: { opencode_command: command },
      configDir: root,
      cwd: root,
      env: { FAKE_OPENCODE_CONFIGURED_MODEL: "openai/gpt-6-sol" },
      readSignedInFn: () => ({ status: "signed_in", providers: ["openai"] }),
    });
    assert.deepEqual(configured.models.filter((model) => model.isDefault).map((model) => model.id), ["openai/gpt-6-sol"]);
    await assert.rejects(() => discoverOpencodeProviderModels({
      config: { opencode_command: process.execPath },
      readSignedInFn: () => ({ status: "not_signed_in", providers: [] }),
    }), { code: "opencode_authentication_required" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Session sets model then effort, runs with full permission and records each model call", async () => {
  const fake = startFake("normal");
  try {
    const ready = await fake.session.waitUntilReady();
    assert.equal(ready.provider, "opencode");
    assert.equal(ready.reasoning_effort, "high");
    assert.equal("background_subagents" in ready.runtime, false);
    const env = fake.captures[0].env;
    assert.deepEqual(fake.captures[0].args, ["acp"]);
    // P645: full permission through OPENCODE_CONFIG_CONTENT, the task (subagent) tool denied.
    const permission = JSON.parse(env.OPENCODE_CONFIG_CONTENT).permission;
    for (const key of ["*", "bash", "edit", "external_directory", "read"]) assert.equal(permission[key], "allow");
    assert.equal(permission.task, "deny");
    assert.equal(env.OPENCODE_PERMISSION, undefined);
    assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
    assert.equal(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, undefined);
    const sent = readLog(fake.logPath).filter((entry) => entry.method === "session/set_config_option").map((entry) => entry.params);
    assert.deepEqual(sent.map((entry) => [entry.configId, entry.value]), [["model", "openai/gpt-6-luna"], ["effort", "high"]]);
    assert.ok(!readLog(fake.logPath).some((entry) => entry.method === "authenticate"), "Q1: never ACP authenticate");

    fake.adapter.sendMessage(fake.session, { text: "hello", messageId: "m1" });
    const done = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(done.status, "completed");
    assert.ok(fake.events.some((event) => event.type === "message.assistant" && event.text === "REPLY-1" && event.delta !== true));
    const records = usageRecords(fake.events);
    assert.equal(records.length, 1);
    assert.equal(records[0].key, `${ready.provider_session_id}:m1`);
    assert.equal(records[0].model, "openai/gpt-6-luna");
    const normalized = normalizeUsage("opencode", records[0].usage);
    assert.equal(normalized.complete, true);
    assert.equal(normalized.provider_total, 4857);
    // The usage is recorded before the turn ends (the Scheduler disposes the run at turn end).
    assert.ok(fake.events.indexOf(records[0]) < fake.events.indexOf(done));
  } finally {
    await cleanup(fake);
  }
});

test("a turn with tools and subagents records every call once (QU1-A)", async () => {
  const fake = startFake("normal");
  try {
    const ready = await fake.session.waitUntilReady();
    fake.adapter.sendMessage(fake.session, { text: "TOOLS", messageId: "t1" });
    await waitFor(fake.session, (event) => event.type === "turn.completed");
    let records = usageRecords(fake.events);
    assert.equal(records.length, 2, "two model calls, two rows");
    assert.equal(records[0].key, `${ready.provider_session_id}:t1`);
    assert.equal(records[0].turn_count, undefined, "the turn row counts the turn");
    assert.equal(records[1].turn_count, 0);
    assert.match(records[1].key, /:call:msg_/);
    const second = normalizeUsage("opencode", records[1].usage);
    assert.equal(second.output, 7, "output includes reasoning");
    assert.equal(second.reasoning, 2);
    assert.equal(second.complete, true);

    fake.events.length = 0;
    fake.adapter.sendMessage(fake.session, { text: "SUBAGENT", messageId: "s1" });
    await waitFor(fake.session, (event) => event.type === "turn.completed");
    records = usageRecords(fake.events);
    assert.equal(records.length, 3, "two main calls and one subagent call");
    assert.deepEqual(records.map((record) => record.model).sort(),
      ["openai/gpt-6-luna", "openai/gpt-6-luna", "openai/gpt-6-sol"]);
    assert.ok(fake.events.some((event) => event.type === "tool.call" && event.name === "task"), "the subagent shows as a task card");
    assert.ok(readLog(fake.logPath).some((entry) => entry.export === "ses_child_fg"), "the subagent Session is exported");
  } finally {
    await cleanup(fake);
  }
});

test("a changed export format is never guessed: ACP numbers marked partial and one diagnostic line", async () => {
  const fake = startFake("export-mismatch");
  try {
    await fake.session.waitUntilReady();
    fake.adapter.sendMessage(fake.session, { text: "TOOLS", messageId: "x1" });
    await waitFor(fake.session, (event) => event.type === "turn.completed");
    const records = usageRecords(fake.events);
    assert.equal(records.length, 1);
    assert.equal(records[0].usage.usageIsIncomplete, true);
    assert.equal(normalizeUsage("opencode", records[0].usage).complete, false, "shown as partial usage");
    assert.equal(fake.warnings.length, 1);
    assert.match(fake.warnings[0], /^\[opencode-usage\] export_format_mismatch opencode_version=1\.19\.5 /);
    assert.match(fake.warnings[0], /tokens\.cache\.read/);
  } finally {
    await cleanup(fake);
  }
  assert.deepEqual(checkOpencodeExportShape({ info: { id: "s" }, messages: [{ info: { role: "assistant" }, parts: [] }] }).slice(0, 2),
    ["messages[0].info.id", "messages[0].info.modelID"]);
  assert.deepEqual(opencodeAcpUsage({ inputTokens: 10, outputTokens: 3, thoughtTokens: 2, totalTokens: 15 }),
    { inputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 5, thoughtTokens: 2, totalTokens: 15 });
  assert.deepEqual(opencodeCallUsage({ input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } }).totalTokens, 15);
  await assert.rejects(() => readOpencodeTurnCalls({ sessionId: "s", sinceMs: 0, exportFn: async () => ({ info: {}, messages: [] }) }),
    { code: "opencode_export_format_mismatch" });
});

test("sign-in detection: a model missing from the list, and a revoked sign-in", async () => {
  const signedOut = startFake("signed-out");
  try {
    const failed = await waitFor(signedOut.session, (event) => event.type === "runtime.error");
    assert.equal(failed.error.code, "opencode_authentication_required");
    assert.equal(failed.error_scope, "provider_authentication");
    assert.match(failed.error.message, /not signed in to openai.*opencode auth login/);
    await assert.rejects(signedOut.session.waitUntilReady());
  } finally {
    await cleanup(signedOut);
  }
  const noModel = startFake("normal", { model: "" });
  try {
    const failed = await waitFor(noModel.session, (event) => event.type === "runtime.error");
    assert.equal(failed.error.code, "opencode_model_required", "Q1: OpenCode's free default is never used");
  } finally {
    await cleanup(noModel);
  }
  const revoked = startFake("token-refresh-failed");
  try {
    await revoked.session.waitUntilReady();
    revoked.adapter.sendMessage(revoked.session, { text: "hi", messageId: "r1" });
    const done = await waitFor(revoked.session, (event) => event.type === "turn.completed");
    assert.equal(done.status, "error");
    assert.equal(done.error.authentication_failed, true);
    assert.equal(done.error.error_scope, "provider_authentication");
    assert.equal(isOpencodeAuthenticationError({ message: "Internal error: Token refresh failed: 401" }), true);
  } finally {
    await cleanup(revoked);
  }
});

test("P650: an offered effort OpenCode does not apply starts the Session on the model default and the Chat says so", async () => {
  const fake = startFake("effort-not-applied", { model: "openai/gpt-6-sol", reasoningEffort: "low" });
  try {
    const ready = await fake.session.waitUntilReady();
    assert.equal(ready.reasoning_effort, "medium");
    assert.deepEqual(ready.reasoning_effort_fallback, { requested: "low", used: "medium", reason: "not_applied" });
    assert.ok(fake.warnings.some((line) => /\[opencode\] reasoning_effort_unapplied model=openai\/gpt-6-sol requested=low read_back=medium/.test(line)),
      "the Host log records it");
    assert.ok(readLog(fake.logPath).some((entry) => entry.method === "session/set_config_option" &&
      entry.params.configId === "effort" && entry.params.value === "low"), "the effort was asked for");
    fake.adapter.sendMessage(fake.session, { text: "hi", messageId: "n1" });
    const done = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(done.status, "completed");
    assert.match(done.display_text,
      /OpenCode did not apply effort low for model openai\/gpt-6-sol; this Session uses the model's default \(medium\)\. Choose another effort to change it\./);
  } finally {
    await cleanup(fake);
  }
});

test("QU3: an effort the model does not offer uses the model default and the Chat says so", async () => {
  const fake = startFake("normal", { model: "openai/gpt-6-sol", reasoningEffort: "none" });
  try {
    const ready = await fake.session.waitUntilReady();
    assert.equal(ready.reasoning_effort, "medium");
    assert.deepEqual(ready.reasoning_effort_fallback, { requested: "none", used: "medium", reason: "not_offered" });
    assert.ok(!readLog(fake.logPath).some((entry) => entry.method === "session/set_config_option" && entry.params.configId === "effort"));
    fake.adapter.sendMessage(fake.session, { text: "hi", messageId: "e1" });
    const done = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.match(done.display_text, /does not offer effort none; this Session uses the model's default \(medium\)/);
    fake.adapter.sendMessage(fake.session, { text: "again", messageId: "e2" });
    const next = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(next.display_text, undefined, "shown once");
  } finally {
    await cleanup(fake);
  }
});

test("P516 live model switch: model and effort on the same conversation; failure restores the previous selection", async () => {
  const fake = startFake("normal");
  try {
    await fake.session.waitUntilReady();
    assert.equal(typeof fake.session.applyLiveModelSwitch, "function");
    const switched = await fake.session.applyLiveModelSwitch({ model: "openai/gpt-6-sol", reasoningEffort: "low" });
    assert.deepEqual(switched, { model: "openai/gpt-6-sol", reasoningEffort: "low" });
    const fallback = await fake.session.applyLiveModelSwitch({ model: "openai/gpt-6-sol", reasoningEffort: "none" });
    assert.deepEqual(fallback, { model: "openai/gpt-6-sol", reasoningEffort: "medium" }, "a model without the effort uses its default");
    await assert.rejects(fake.session.applyLiveModelSwitch({ model: "openai/not-listed", reasoningEffort: "low" }),
      { code: "opencode_authentication_required" });
    assert.equal(fake.session.model, "openai/gpt-6-sol", "the previous selection is kept");
    const models = readLog(fake.logPath)
      .filter((entry) => entry.method === "session/set_config_option" && entry.params.configId === "model")
      .map((entry) => entry.params.value);
    assert.equal(models.includes("openai/not-listed"), false, "a model missing from the list is never sent");
    assert.equal(models.at(-1), "openai/gpt-6-sol", "the previous model is selected again");
    fake.adapter.sendMessage(fake.session, { text: "after switch", messageId: "sw1" });
    await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(readLog(fake.logPath).filter((entry) => entry.prompt !== undefined).at(-1).model, "openai/gpt-6-sol");
  } finally {
    await cleanup(fake);
  }
});

test("Q4: a message sent during a turn waits; Stop cancels; a silent turn ends after the inactivity limit", async () => {
  const fake = startFake("normal", { adapterOptions: { promptInactivityTimeoutMs: 0 } });
  try {
    await fake.session.waitUntilReady();
    fake.adapter.sendMessage(fake.session, { text: "WAIT", messageId: "w1" });
    await waitFor(fake.session, (event) => event.type === "tool.call");
    fake.adapter.sendMessage(fake.session, { text: "second", messageId: "w2" });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
    assert.equal(readLog(fake.logPath).filter((entry) => entry.prompt !== undefined).length, 1, "OpenCode never gets a second prompt mid-turn");
    const interrupt = fake.adapter.interruptSession(fake.session);
    assert.equal(interrupt.accepted, true);
    const stopped = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(stopped.status, "interrupted");
    const next = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(next.status, "completed");
    assert.deepEqual(readLog(fake.logPath).filter((entry) => entry.prompt !== undefined).map((entry) => entry.prompt), ["WAIT", "second"]);
  } finally {
    await cleanup(fake);
  }
  const silent = startFake("normal", { adapterOptions: { promptInactivityTimeoutMs: 300 } });
  try {
    await silent.session.waitUntilReady();
    silent.adapter.sendMessage(silent.session, { text: "HANG", messageId: "h1" });
    const done = await waitFor(silent.session, (event) => event.type === "turn.completed");
    assert.equal(done.status, "error");
    assert.equal(done.error.code, "opencode_acp_prompt_inactive");
  } finally {
    await cleanup(silent);
  }
});

test("P645: OpenCode runs without subagents: task denied, OPENCODE_PERMISSION never set, old toggle ignored", async () => {
  assert.equal(OPENCODE_LAUNCH_PERMISSION.task, "deny");
  assert.equal(OPENCODE_LAUNCH_PERMISSION["*"], "allow");
  assert.deepEqual(Object.keys(buildOpencodeAcpEnv()).sort(), ["OPENCODE_CONFIG_CONTENT", "OPENCODE_DISABLE_AUTOUPDATE"]);
  // A Host that inherited the retired variables: on 1.x OPENCODE_PERMISSION is applied last and would allow task again.
  const inherited = buildOpencodeAcpLaunchEnv({
    PATH: "/bin", OPENCODE_PERMISSION: JSON.stringify({ task: "allow" }), OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: "1",
  });
  assert.equal(inherited.PATH, "/bin");
  assert.equal(inherited.OPENCODE_PERMISSION, undefined);
  assert.equal(inherited.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, undefined);
  assert.equal(JSON.parse(inherited.OPENCODE_CONFIG_CONTENT).permission.task, "deny");
  // An old saved "on" (Session, folder or Host Preferences) changes nothing.
  const fake = startFake("normal", {
    backgroundSubagents: true,
    fakeEnv: { OPENCODE_PERMISSION: JSON.stringify({ task: "allow" }), OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: "1" },
  });
  try {
    const ready = await fake.session.waitUntilReady();
    const env = fake.captures[0].env;
    assert.equal(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, undefined);
    assert.equal(env.OPENCODE_PERMISSION, undefined);
    assert.equal(JSON.parse(env.OPENCODE_CONFIG_CONTENT).permission.task, "deny");
    assert.equal("background_subagents" in ready.runtime, false);
    const work = fake.session.getClaudeBackgroundWork();
    assert.deepEqual({ tasks: work.tasks, still_working: work.still_working, blocks_next_message: work.blocks_next_message },
      { tasks: [], still_working: false, blocks_next_message: false }, "no subagent rows");
  } finally {
    await cleanup(fake);
  }
});

test("P645 Stop: OpenCode's own server stays, the turn's tool commands end, the next message is answered", async () => {
  // OpenCode 2.x `opencode acp` starts `opencode serve` before the Session is ready; tool commands run under it.
  const SERVE = 990001;
  const SHELL = 990002;
  const COMMAND = 990003;
  let phase = "launch";
  const signals = [];
  let fake;
  const processTableFn = () => {
    const root = fake?.session?.proc?.pid;
    if (!root) return "";
    const rows = [`${root} 1`, `${SERVE} ${root}`];
    if (phase === "turn") rows.push(`${SHELL} ${SERVE}`, `${COMMAND} ${SHELL}`);
    return rows.join("\n");
  };
  fake = startFake("normal", {
    adapterOptions: { processTableFn, killFn: (pid, signal) => signals.push([pid, signal]), graceMs: 60_000 },
  });
  try {
    await fake.session.waitUntilReady();
    phase = "turn";
    fake.adapter.sendMessage(fake.session, { text: "WAIT", messageId: "p645-stop" });
    await waitFor(fake.session, (event) => event.type === "tool.call");
    const interrupt = fake.adapter.interruptSession(fake.session);
    assert.equal(interrupt.accepted, true);
    assert.equal(interrupt.tool_processes_terminated, 2);
    assert.deepEqual(signals.filter(([, signal]) => signal === "SIGTERM").map(([pid]) => pid).sort(), [SHELL, COMMAND].sort(),
      "the tool commands end");
    assert.ok(!signals.some(([pid]) => pid === SERVE), "OpenCode's own server is never signalled on Stop");
    const stopped = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(stopped.status, "interrupted");
    assert.equal(fake.session.alive, true, "the OpenCode Session stays");
    fake.adapter.sendMessage(fake.session, { text: "hello", messageId: "p645-next" });
    const next = await waitFor(fake.session, (event) => event.type === "turn.completed");
    assert.equal(next.status, "completed");
    // No turn: Stop has nothing to stop (no subagents to stop either).
    assert.equal(fake.adapter.interruptSession(fake.session).status, "no_active_prompt");
  } finally {
    phase = "launch";
    await cleanup(fake);
  }
  // OpenCode 1.x (real 1.19.6, 2026-11-23): `opencode acp` has no child when the Session is ready and runs the
  // tool command directly under itself, so Stop still ends every descendant, as before.
  const v1Signals = [];
  let v1Phase = "launch";
  let v1;
  const v1Table = () => {
    const root = v1?.session?.proc?.pid;
    if (!root) return "";
    return [`${root} 1`, ...(v1Phase === "turn" ? [`${SHELL} ${root}`, `${COMMAND} ${SHELL}`] : [])].join("\n");
  };
  v1 = startFake("normal", {
    adapterOptions: { processTableFn: v1Table, killFn: (pid, signal) => v1Signals.push([pid, signal]), graceMs: 60_000 },
  });
  try {
    await v1.session.waitUntilReady();
    v1Phase = "turn";
    v1.adapter.sendMessage(v1.session, { text: "WAIT", messageId: "p645-v1" });
    await waitFor(v1.session, (event) => event.type === "tool.call");
    assert.equal(v1.adapter.interruptSession(v1.session).tool_processes_terminated, 2);
    assert.deepEqual(v1Signals.filter(([, signal]) => signal === "SIGTERM").map(([pid]) => pid).sort(), [SHELL, COMMAND].sort());
    await waitFor(v1.session, (event) => event.type === "turn.completed");
  } finally {
    v1Phase = "launch";
    await cleanup(v1);
  }
});

test("the Host's Scheduler dispatch sends OpenCode schedules to the ACP runner (VM 2026-11-13)", () => {
  const server = readFileSync(join(hostDir, "server.mjs"), "utf8");
  assert.match(server, /runtime\.provider !== "claude" && runtime\.provider !== "xai" && runtime\.provider !== "opencode"\) \{\n\s+throw new Error\(\n\s+`Scheduler transient ACP dispatch does not support/);
  const service = readFileSync(join(hostDir, "scheduler-service.mjs"), "utf8");
  assert.match(service, /provider === "claude" \|\| provider === "xai" \|\| provider === "opencode"/);
});

test("Scheduler (Q3-A): one transient `opencode acp` run, foreground, usage before the run ends", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p486-scheduler-"));
  const logPath = join(root, "log");
  const usages = [];
  try {
    const result = await runSchedulerAcpProviderCommand({
      runtime: { provider: "opencode", model: "openai/gpt-6-luna", reasoningEffort: "low" },
      cwd: root,
      prompt: "SUBAGENT",
      messageId: "sched-1",
      env: { FAKE_OPENCODE_LOG: logPath, FAKE_OPENCODE_STATE: join(root, "state.json") },
      onUsage: (event) => usages.push(event),
      adapterFactory: () => new OpencodeAcpAdapter({
        command: "/fake/opencode",
        spawnFn: (command, args, options) => runFixture(args, options),
        spawnExportFn: (command, args, options) => runFixture(args, options),
      }),
      timeoutMs: 10_000,
    });
    assert.equal(result.ok, true, result.stderr);
    assert.equal(result.command_label, "opencode acp transient");
    assert.equal(usages.filter((event) => event.finalized === true).length, 3, "every call recorded before the run is disposed");
    const env = readLog(logPath).find((entry) => entry.env).env;
    // P645: a Scheduler run gets the same launch permission (live Session and Scheduler share it).
    assert.equal(JSON.parse(env.OPENCODE_CONFIG_CONTENT).permission.task, "deny");
    assert.equal(env.OPENCODE_PERMISSION, null);
    assert.equal(env.OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, null);
    assert.ok(result.stdout.includes("SUB-OK"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("session updates map to text and tool cards; thought chunks are not shown", () => {
  const params = (update) => ({ sessionId: "s", update });
  assert.deepEqual(normalizeOpencodeSessionUpdate(params({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "x" } })), []);
  // Real 1.19.5 order: the card opens with only {cwd}; the input comes in the first update.
  const cards = new Map();
  assert.deepEqual(normalizeOpencodeSessionUpdate(params({ sessionUpdate: "tool_call", toolCallId: "c", title: "bash",
    kind: "execute", status: "pending", rawInput: { cwd: "/w" } }), cards), [], "held until the input is known");
  const [call] = normalizeOpencodeSessionUpdate(params({ sessionUpdate: "tool_call_update", toolCallId: "c",
    status: "in_progress", title: "echo out", rawInput: { command: "echo out", cwd: "/w" } }), cards);
  assert.equal(call.type, "tool.call");
  assert.equal(call.name, "bash", "the card keeps the tool's own name");
  assert.deepEqual(call.input, { command: "echo out", cwd: "/w" });
  const [card] = normalizeOpencodeSessionUpdate(params({ sessionUpdate: "tool_call_update", toolCallId: "c", status: "completed",
    title: "echo out", content: [{ type: "content", content: { type: "text", text: "out" } }],
    rawOutput: { output: "out", metadata: { exit: 0 } } }), cards);
  assert.equal(card.type, "tool.result");
  assert.equal(card.output, "out");
  assert.deepEqual(card.content, { output: "out", exit_code: 0, status: "completed" }, "stored as an object, not ACP's content array");
  // A card that ends before any input still gets its call first.
  const quick = normalizeOpencodeSessionUpdate(params({ sessionUpdate: "tool_call_update", toolCallId: "q", status: "failed",
    title: "x", rawOutput: { output: "" } }), new Map());
  assert.deepEqual(quick.map((event) => event.type), ["tool.call", "tool.result"]);
  assert.deepEqual(Object.keys(buildOpencodeAcpEnv()).sort(), ["OPENCODE_CONFIG_CONTENT", "OPENCODE_DISABLE_AUTOUPDATE"]);
});

