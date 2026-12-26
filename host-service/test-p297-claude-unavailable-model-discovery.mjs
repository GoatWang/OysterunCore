// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverClaudeAcpProviderModels } from "./claude-acp-model-discovery.mjs";
import {
  CLAUDE_MODEL_PROBE_CATEGORIES,
  CLAUDE_MODEL_PROBE_RULES,
  classifyClaudeModelProbeError,
  sanitizeProviderErrorText,
} from "./claude-acp-model-error-classification.mjs";
import { normalizeProviderModelParams, readProviderModelParams } from "./provider-model-params.mjs";
import { ProviderModelRefreshRunner } from "./provider-model-refresh-runner.mjs";
import { initializeFirstSetupProviderModels } from "./setup-provider-model-defaults.mjs";

// The real provider shape observed on the Owner's account (claude-fable-5).
const USAGE_CREDITS_ERROR = {
  code: -32603,
  message: "Internal error",
  data: { details: "API error: 429 Usage credits are required for this model · model not changed" },
};
const SEED_IDS = ["opus", "sonnet", "haiku", "claude-opus-4-20250514", "claude-sonnet-4-20250514", "claude-haiku-4-5-20251001"];
const RUNNER = { runner_path: "fake-claude-acp", runner_source: "test", package_name: "fake", package_version: "0" };
const CLI = { configured_command_present: true, resolved_command: "/usr/bin/true" };

function modelOption(currentValue, ids) {
  return {
    id: "model", name: "Model", category: "model", type: "select",
    ...(currentValue === undefined ? {} : { currentValue }),
    options: ids.map((id) => ({ value: id, name: `Name ${id}` })),
  };
}
function effortOption(model) {
  // Each model reports its own effort list so a reused setting is detectable.
  const byModel = { default: ["low", "high"], sonnet: ["low", "medium"], haiku: ["low"], "claude-fable-5": ["max"] };
  return { id: "effort", category: "thought_level", currentValue: (byModel[model] || ["low"])[0], options: byModel[model] || ["low"] };
}

// behaviours[modelId]: "ok" | { error } | "hang" | "exit"; restore: same, for the final switch back.
function fakeAcp({ currentValue = "default", ids = ["default", "sonnet", "claude-fable-5", "haiku"], behaviours = {}, restore = "ok" } = {}) {
  const requests = [];
  let restoring = false;
  let probed = 0;
  const spawnFn = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = {
      writable: true,
      write(text) {
        const message = JSON.parse(text);
        if (message.id === undefined) return true;
        requests.push(message);
        const reply = (body) => setTimeout(() => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body })}\n`), 0);
        if (message.method === "initialize") return reply({ result: { protocolVersion: 1 } }), true;
        if (message.method === "session/new") {
          return reply({ result: { sessionId: "p297-session", configOptions: [modelOption(currentValue, ids), effortOption(currentValue)] } }), true;
        }
        if (message.method === "session/set_config_option") {
          const model = message.params.value;
          probed += 1;
          const isRestore = model === currentValue && probed > 1;
          const behaviour = isRestore ? restore : behaviours[model] || "ok";
          if (isRestore) restoring = true;
          if (behaviour === "hang") return true;
          if (behaviour === "exit") return setTimeout(() => proc.emit("exit", 1, null), 0), true;
          if (behaviour !== "ok") return reply({ error: behaviour.error }), true;
          return reply({ result: { configOptions: [modelOption(model, ids), effortOption(model)] } }), true;
        }
        reply({ result: {} });
        return true;
      },
      end() {},
    };
    proc.kill = () => {};
    return proc;
  };
  return { spawnFn, requests, sets: () => requests.filter((r) => r.method === "session/set_config_option").map((r) => r.params.value), wasRestoring: () => restoring };
}

function discover(fake, extra = {}) {
  return discoverClaudeAcpProviderModels({ config: {}, runnerResolution: RUNNER, claudeCliResolution: CLI, spawnFn: fake.spawnFn, timeoutMs: 500, ...extra });
}
function rpcError(details, message = "Internal error", code = -32603) {
  return { error: { code, message, data: { details } } };
}

test("P297 explicit single-model rejection excludes only that model and never reuses its setting", async () => {
  const fake = fakeAcp({ behaviours: { "claude-fable-5": { error: USAGE_CREDITS_ERROR } } });
  const result = await discover(fake);
  const ids = result.models.map((m) => m.id);
  assert.ok(!ids.includes("claude-fable-5"), `excluded model stayed: ${ids}`);
  assert.deepEqual(result.proven_model_ids, ["default", "sonnet", "haiku"]);
  assert.equal(result.excluded_models.length, 1);
  assert.equal(result.excluded_models[0].id, "claude-fable-5");
  assert.equal(result.excluded_models[0].reason, "usage_credits_required");
  assert.equal(result.excluded_models[0].category, "model_local_unavailable");
  assert.match(result.excluded_models[0].details, /Usage credits are required for this model · model not changed/);
  // One discovery Session: no prompt, no second session/new.
  assert.deepEqual(fake.requests.map((r) => r.method).filter((m) => m !== "session/set_config_option"), ["initialize", "session/new"]);
  assert.ok(!fake.requests.some((r) => r.method === "session/prompt"));
  // After the rejection the next model is still switched to; the original model is restored last.
  assert.deepEqual(fake.sets(), ["sonnet", "claude-fable-5", "haiku", "default"]);
  // Each proven model keeps its own effort list; the rejected model's "max" is never borrowed.
  const efforts = (id) => result.models.find((m) => m.id === id).reasoningEffortOptions;
  assert.ok(efforts("sonnet").includes("medium") && !efforts("sonnet").includes("max"), JSON.stringify(efforts("sonnet")));
  assert.ok(!efforts("haiku").includes("medium") && !efforts("haiku").includes("max"), JSON.stringify(efforts("haiku")));
});

test("P297 a rejected last model leaves activeModel on the previous success and restores the original", async () => {
  const fake = fakeAcp({ ids: ["default", "sonnet", "claude-fable-5"], behaviours: { "claude-fable-5": { error: USAGE_CREDITS_ERROR } } });
  const result = await discover(fake);
  assert.deepEqual(fake.sets(), ["sonnet", "claude-fable-5", "default"]);
  assert.deepEqual(result.proven_model_ids, ["default", "sonnet"]);
  // Only a rejection after the original: activeModel never moved, so no restore request.
  const onlyRejected = fakeAcp({ ids: ["default", "claude-fable-5"], behaviours: { "claude-fable-5": { error: USAGE_CREDITS_ERROR } } });
  const second = await discover(onlyRejected);
  assert.deepEqual(onlyRejected.sets(), ["claude-fable-5"]);
  assert.deepEqual(second.proven_model_ids, ["default"]);
});

test("P297 the same model-local rejection on a non-Fable model is excluded (not name-based)", async () => {
  const fake = fakeAcp({ behaviours: { sonnet: { error: USAGE_CREDITS_ERROR } } });
  const result = await discover(fake);
  assert.deepEqual(result.excluded_models.map((e) => e.id), ["sonnet"]);
  assert.ok(result.models.some((m) => m.id === "claude-fable-5"));
  // The seed alias "sonnet" is not re-added for an excluded id.
  assert.ok(!result.models.some((m) => m.id === "sonnet"));
});

test("P297 zero successful models is an explicit failure with the provider reasons", async () => {
  const fake = fakeAcp({ currentValue: undefined, ids: ["claude-fable-5", "opus"], behaviours: { "claude-fable-5": { error: USAGE_CREDITS_ERROR }, opus: { error: USAGE_CREDITS_ERROR } } });
  await assert.rejects(discover(fake), (error) => {
    assert.equal(error.code, "claude_acp_no_accessible_models");
    assert.match(error.message, /claude-fable-5 \(API error: 429 Usage credits/);
    assert.match(error.message, /opus \(API error: 429 Usage credits/);
    assert.deepEqual(error.details.excluded_models.map((e) => e.id), ["claude-fable-5", "opus"]);
    return true;
  });
});

const STOP_CASES = [
  ["general 429 without model-local wording", rpcError("API error: 429 rate limit exceeded, please slow down"), "rate_limit"],
  ["usage credits without 'model not changed'", rpcError("API error: 429 Usage credits are required for this model"), "rate_limit"],
  ["'model not changed' alone", rpcError("model not changed"), "unknown"],
  ["authentication", rpcError("API error: 401 Invalid API key · Please run /login"), "provider_auth"],
  ["overloaded 529", rpcError("API error: 529 Overloaded"), "rate_limit"],
  ["unknown", rpcError("Unexpected provider state"), "unknown"],
  ["transport message", rpcError("fetch failed: ECONNRESET"), "transport"],
];
for (const [name, behaviour, category] of STOP_CASES) {
  test(`P297 ${name} stops the discovery (${category})`, async () => {
    const fake = fakeAcp({ behaviours: { sonnet: behaviour } });
    await assert.rejects(discover(fake), (error) => {
      assert.equal(error.code, `claude_acp_model_probe_${category}`);
      assert.equal(error.details.model_id, "sonnet");
      assert.equal(error.details.probe_category, category);
      assert.match(error.message, new RegExp(behaviour.error.data.details.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      return true;
    });
    // Stopped at sonnet: no later model is probed and no list is produced.
    assert.deepEqual(fake.sets(), ["sonnet"]);
  });
}

test("P297 runner exit and timeout during a probe stop the discovery as transport failures", async () => {
  await assert.rejects(discover(fakeAcp({ behaviours: { sonnet: "exit" } })), (error) => {
    assert.equal(error.code, "claude_acp_model_probe_transport");
    assert.equal(error.details.cause_code, "claude_acp_runner_exit");
    return true;
  });
  // The discovery timer is unref'd (the Host keeps the loop alive); keep this test process alive too.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(discover(fakeAcp({ behaviours: { sonnet: "hang" } }), { timeoutMs: 50 }), (error) => {
      assert.equal(error.code, "claude_acp_model_probe_transport");
      assert.equal(error.details.cause_code, "claude_acp_discovery_timeout");
      return true;
    });
  } finally {
    clearInterval(keepAlive);
  }
});

test("P297 mixed failures: an excluded model followed by an auth failure stops with both recorded", async () => {
  const fake = fakeAcp({ ids: ["default", "claude-fable-5", "sonnet", "haiku"], behaviours: { "claude-fable-5": { error: USAGE_CREDITS_ERROR }, sonnet: rpcError("authentication_error: OAuth token has expired") } });
  await assert.rejects(discover(fake), (error) => {
    assert.equal(error.code, "claude_acp_model_probe_provider_auth");
    assert.deepEqual(error.details.excluded_models.map((e) => e.id), ["claude-fable-5"]);
    return true;
  });
  assert.deepEqual(fake.sets(), ["claude-fable-5", "sonnet"]);
});

test("P297 a failed restoration of the original model is never reported as success", async () => {
  const fake = fakeAcp({ behaviours: { "claude-fable-5": { error: USAGE_CREDITS_ERROR } }, restore: rpcError("Unexpected restore failure") });
  await assert.rejects(discover(fake), (error) => {
    assert.equal(error.code, "claude_acp_model_probe_unknown");
    assert.equal(error.details.probe_stage, "restore_original_model");
    assert.equal(error.details.model_id, "default");
    return true;
  });
  assert.ok(fake.wasRestoring());
});

test("P297 provider error text is sanitized before it is kept", async () => {
  const leaky = rpcError("API error: 429 Usage credits are required for this model · model not changed token=abc123secret sk-ant-api03-ABCDEFGHIJKLMNOP /Users/someone/private/file.txt Bearer abcdefghijklmnop");
  const result = await discover(fakeAcp({ behaviours: { "claude-fable-5": leaky } }));
  const kept = JSON.stringify(result.excluded_models);
  for (const secret of ["abc123secret", "sk-ant-api03-ABCDEFGHIJKLMNOP", "/Users/someone", "abcdefghijklmnop"]) {
    assert.ok(!kept.includes(secret), `kept ${secret}: ${kept}`);
  }
  assert.equal(sanitizeProviderErrorText("x".repeat(1000)).length, 300);
});

test("P297 classifier is extensible by rules without changing the discovery loop", () => {
  const error = { code: "claude_acp_runner_rpc_error", details: { rpc_message: "Internal error", rpc_details: "Model is not enabled for this organization" } };
  assert.equal(classifyClaudeModelProbeError(error).category, CLAUDE_MODEL_PROBE_CATEGORIES.UNKNOWN);
  const rules = [{ id: "org_disabled", category: CLAUDE_MODEL_PROBE_CATEGORIES.MODEL_LOCAL_UNAVAILABLE, match: ({ details }) => /not enabled for this organization/.test(details) }, ...CLAUDE_MODEL_PROBE_RULES];
  const extended = classifyClaudeModelProbeError(error, rules);
  assert.equal(extended.action, "exclude_model");
  assert.equal(extended.rule, "org_disabled");
});

test("P297 stored exclusions are not re-added by seed normalization or old-list merge", () => {
  const params = normalizeProviderModelParams({
    provider_models: { claude: { source: "claude_acp_config_options", models: [{ id: "default" }, { id: "opus" }], excluded_models: [{ id: "opus", reason: "usage_credits_required" }], proven_model_ids: ["default"] } },
  });
  const ids = params.provider_models.claude.models.map((m) => m.id);
  assert.ok(!ids.includes("opus"), `opus re-added: ${ids}`);
  assert.deepEqual(ids, ["default"]);
  // P370: even without exclusions, no static seeds are added.
  const plain = normalizeProviderModelParams({ provider_models: { claude: { models: [] } } });
  assert.deepEqual(plain.provider_models.claude.models.map((m) => m.id), []);
});

function withConfigDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "p297-params-"));
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}
function runnerFor(configDir, discoverFn, extra = {}) {
  return new ProviderModelRefreshRunner({
    configDir,
    readConfigFn: () => ({ claude_command: "/usr/bin/true" }),
    backgroundRefreshEnabled: false,
    logger: { warn() {}, info() {}, error() {} },
    discoverClaudeAcpProviderModelsFn: discoverFn,
    assertProviderAvailableFn: () => {},
    appendOperationLogFn: () => {},
    ...extra,
  });
}

test("P297 refresh: success commits the filtered list; a later failure keeps the last list and shows the real error", async () => {
  await withConfigDir(async (configDir) => {
    let mode = "success";
    const operationLogs = [];
    const runner = runnerFor(
      configDir,
      async () => {
        if (mode === "fail") {
          const error = new Error(
            "Claude model discovery stopped at sonnet (provider_auth): API error: 401 Invalid API key token=secret123 /Users/someone/private/key.txt"
          );
          error.code = "claude_acp_model_probe_provider_auth";
          error.details = { excluded_models: [{ id: "claude-fable-5", reason: "usage_credits_required" }] };
          throw error;
        }
        return discoverClaudeAcpProviderModels({ config: {}, runnerResolution: RUNNER, claudeCliResolution: CLI, spawnFn: fakeAcp({ behaviours: { "claude-fable-5": { error: USAGE_CREDITS_ERROR } } }).spawnFn, timeoutMs: 500 });
      },
      { appendOperationLogFn: (row) => operationLogs.push(row) }
    );
    runner.assertProviderAvailable = () => {};
    const ok = await runner.refreshProvider("claude", { source: "manual_session_setup" });
    const okOutcome = ok.providers.find((p) => p.provider === "claude");
    assert.equal(okOutcome.status, "success");
    assert.deepEqual(okOutcome.excluded_models.map((e) => e.id), ["claude-fable-5"]);
    const stored = readProviderModelParams({ configDir }).params.provider_models.claude;
    const storedIds = stored.models.map((m) => m.id);
    assert.ok(!storedIds.includes("claude-fable-5"));
    assert.deepEqual(stored.proven_model_ids, ["default", "sonnet", "haiku"]);

    mode = "fail";
    const failed = await runner.refreshProvider("claude", { source: "manual_session_setup" });
    const failedOutcome = failed.providers.find((p) => p.provider === "claude");
    const expectedSignInMessage =
      "Claude Code is not signed in on this Host. Run `claude /login` in Host Terminal, then retry.";
    assert.equal(failedOutcome.status, "error");
    assert.equal(failedOutcome.error, expectedSignInMessage);
    const after = readProviderModelParams({ configDir }).params;
    assert.deepEqual(after.provider_models.claude.models.map((m) => m.id), storedIds, "failed refresh changed the list");
    assert.equal(after.provider_runtime.claude.probe_status, "error");
    assert.equal(after.provider_runtime.claude.last_error, expectedSignInMessage);
    const failedLog = operationLogs.at(-1);
    assert.equal(failedLog?.status, "error");
    assert.match(failedLog?.error || "", /\(provider_auth\): API error: 401 Invalid API key/);
    for (const leaked of ["secret123", "/Users/someone"]) {
      assert.ok(!failedOutcome.error.includes(leaked));
      assert.ok(!after.provider_runtime.claude.last_error.includes(leaked));
      assert.ok(!(failedLog?.error || "").includes(leaked));
    }
  });
});

test("P297 refresh keeps busy/reentry protection for overlapping manual refreshes", async () => {
  await withConfigDir(async (configDir) => {
    let release;
    let calls = 0;
    const runner = runnerFor(configDir, () => {
      calls += 1;
      return new Promise((resolve) => { release = () => resolve({ models: [{ id: "default" }], excluded_models: [], proven_model_ids: ["default"], runner_available: true, claude_cli_available: true, acp_config_discovery_supported: true }); });
    });
    runner.assertProviderAvailable = () => {};
    const first = runner.refreshProvider("claude", { source: "manual_session_setup" });
    const second = await runner.refreshProvider("claude", { source: "manual_session_setup" });
    assert.equal(second.providers.find((p) => p.provider === "claude").reason, "refresh_already_running");
    release();
    await first;
    assert.equal(calls, 1);
  });
});

test("P297 first setup picks the initial default only from proven models", async () => {
  const params = normalizeProviderModelParams({
    provider_models: { claude: { models: [{ id: "default", reasoning_effort_options: ["low", "high"], default_reasoning_effort: "high" }], excluded_models: [{ id: "claude-fable-5" }], proven_model_ids: ["default"] } },
  });
  assert.equal(params.provider_models.claude.models[0].id, "default", "P370 keeps only provider-returned models");
  const result = await initializeFirstSetupProviderModels({
    config: { claude_command: "/usr/bin/true" },
    refreshProvider: async () => ({ status: "refreshed", params, providers: [{ provider: "claude", status: "success", model_count: params.provider_models.claude.models.length }] }),
  });
  assert.equal(result.updates.session_defaults.claude.model, "default");
});

// Real child process: cleanup, cancel and timeout are proved against an actual runner PID.
function writeRunnerScript(dir, mode) {
  const path = join(dir, `runner-${mode}.mjs`);
  writeFileSync(path, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(process.env.P297_PID_FILE, String(process.pid));
const ids = ["default", "sonnet", "claude-fable-5"];
const opt = (cur) => [{ id: "model", category: "model", currentValue: cur, options: ids.map((value) => ({ value })) }];
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ id: m.id, result: {} });
  if (m.method === "session/new") return send({ id: m.id, result: { sessionId: "s", configOptions: opt("default") } });
  if (m.method === "session/set_config_option") {
    if (${JSON.stringify(mode)} === "hang" && m.params.value === "sonnet") return;
    if (m.params.value === "claude-fable-5") return send({ id: m.id, error: ${JSON.stringify(USAGE_CREDITS_ERROR)} });
    return send({ id: m.id, result: { configOptions: opt(m.params.value) } });
  }
  send({ id: m.id, result: {} });
});
`);
  chmodSync(path, 0o755);
  return path;
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function runReal(mode, extra = {}) {
  const keepAlive = setInterval(() => {}, 1000);
  const dir = mkdtempSync(join(tmpdir(), "p297-runner-"));
  const pidFile = join(dir, "pid");
  try {
    const runnerPath = writeRunnerScript(dir, mode);
    let outcome;
    try {
      outcome = { result: await discoverClaudeAcpProviderModels({ config: {}, runnerResolution: { ...RUNNER, runner_path: runnerPath }, claudeCliResolution: CLI, env: { P297_PID_FILE: pidFile }, cwd: dir, timeoutMs: 2000, ...extra(dir) }) };
    } catch (error) { outcome = { error }; }
    assert.ok(existsSync(pidFile), `runner never started: ${outcome.error?.message}`);
    const pid = Number(readFileSync(pidFile, "utf8"));
    let alive = pidAlive(pid);
    for (let i = 0; alive && i < 40; i += 1) { await new Promise((r) => setTimeout(r, 50)); alive = pidAlive(pid); }
    return { ...outcome, pid, alive };
  } finally {
    clearInterval(keepAlive);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("P297 real runner: success with an exclusion and the child process is gone afterwards", async () => {
  const run = await runReal("ok", () => ({}));
  assert.ok(run.result, run.error?.message);
  assert.deepEqual(run.result.excluded_models.map((e) => e.id), ["claude-fable-5"]);
  assert.equal(run.alive, false, `runner ${run.pid} survived`);
});

test("P297 real runner: probe timeout stops discovery and the child process is gone", async () => {
  const run = await runReal("hang", () => ({ timeoutMs: 1500 }));
  assert.equal(run.error?.code, "claude_acp_model_probe_transport", run.error?.message);
  assert.equal(run.error.details.cause_code, "claude_acp_discovery_timeout");
  assert.equal(run.alive, false, `runner ${run.pid} survived`);
});

test("P297 real runner: cancel during a probe stops discovery and the child process is gone", async () => {
  const controller = new AbortController();
  const run = await runReal("hang", () => {
    setTimeout(() => controller.abort(), 400);
    return { signal: controller.signal, timeoutMs: 5000 };
  });
  assert.ok(run.error, "cancel reported success");
  assert.match(run.error.message, /abort/i);
  assert.equal(run.alive, false, `runner ${run.pid} survived`);
});

test("P297 an explicitly excluded model is refused at Session start; other models still start", async () => {
  // Writes provider params: requires an explicit scratch OYSTERUN_CONFIG_DIR, never the real user's ~/.oysterun.
  const { userInfo } = await import("node:os");
  const { resolve } = await import("node:path");
  assert.ok(process.env.OYSTERUN_CONFIG_DIR, "requires an explicit scratch OYSTERUN_CONFIG_DIR (isolated suite runner)");
  assert.notEqual(resolve(process.env.OYSTERUN_CONFIG_DIR), resolve(userInfo().homedir, ".oysterun"), "refuses the real production config folder");
  const { getConfigDir } = await import("./config.mjs");
  const { writeProviderModelParams } = await import("./provider-model-params.mjs");
  const { resolveAgentRuntimeConfig } = await import("./agent-config.mjs");
  const folder = mkdtempSync(join(tmpdir(), "p297-agent-"));
  try {
    writeProviderModelParams({ provider_models: { claude: { source: "claude_acp_config_options", models: [{ id: "default" }, { id: "haiku" }], excluded_models: [{ id: "sonnet", reason: "usage_credits_required" }], proven_model_ids: ["default", "haiku"] } } }, { configDir: getConfigDir() });
    assert.throws(() => resolveAgentRuntimeConfig(folder, { provider: "claude", model: "sonnet" }), /Model "sonnet" is not in the current Claude provider catalog/);
    assert.equal(resolveAgentRuntimeConfig(folder, { provider: "claude", model: "haiku" }).runtime.model, "haiku");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
