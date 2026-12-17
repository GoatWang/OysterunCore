#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";

// P423 stage 2b (proposal 20261027_5 "第二階段需求" items 1, 3 and 10): the
// Scheduler runs agy as one `agy -p` per run; web lists and labels name agy.
const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const fileRoot = mkdtempSync(join(tmpdir(), "oysterun-p423b-"));
process.env.OYSTERUN_CONFIG_DIR = join(fileRoot, "host");
// The fake agy is the only `agy` on PATH for this file.
const binDir = join(fileRoot, "bin");
mkdirSync(binDir, { recursive: true });
const hostDir = dirname(fileURLToPath(import.meta.url));
const fakePrint = join(hostDir, "fixtures", "p423-fake-agy-print.mjs");
writeFileSync(join(binDir, "agy"), `#!/bin/sh\nexec "${process.execPath}" "${fakePrint}" "$@"\n`);
chmodSync(join(binDir, "agy"), 0o755);
const inheritedPath = process.env.PATH;
process.env.PATH = `${binDir}:${inheritedPath || ""}`;
test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  process.env.PATH = inheritedPath;
  rmSync(fileRoot, { recursive: true, force: true });
});

const {
  AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY,
  agyPrintUsage,
  buildSchedulerDirectProviderCommandForTest,
  runSchedulerDirectProviderCommand,
} = await import("./scheduler-direct-provider-runner.mjs");
const { assertExplicitSetupSnapshotRuntimeProof } = await import("./scheduler-setup-snapshot-contract.mjs");
const { CROSS_SESSION_SEARCH_PROVIDERS } = await import("./cross-session-search.mjs");
const { normalizeUsage } = await import("./usage-normalization.mjs");
const { oysterunProductSkillRoot } = await import("./provider-skill-roots.mjs");

const require = createRequire(new URL("../dev/client/web-chat/package.json", import.meta.url));
const esbuild = require("esbuild");
const assets = await import("../dev/client/provider-avatars/provider-avatar-assets.mjs");
async function load(relative) {
  const source = (await esbuild.build({
    entryPoints: [new URL(relative, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    loader: { ".svg": "dataurl", ".png": "dataurl" },
    plugins: [assets.providerAvatarEsbuildPlugin()],
  })).outputFiles[0].text;
  const context = { module: { exports: {} }, exports: {}, TextEncoder, URL };
  vm.runInNewContext(source, context);
  return context.module.exports;
}

function runFake(scenario, extra = {}) {
  const root = mkdtempSync(join(fileRoot, `${scenario}-`));
  const logPath = join(root, "fake.log");
  const pidFile = join(root, "child.pid");
  const usage = [];
  const promise = runSchedulerDirectProviderCommand({
    runtime: { provider: "agy", model: "gemini-3.8-flash", reasoningEffort: "high", ...(extra.runtime || {}) },
    cwd: root,
    prompt: "run the schedule",
    messageId: `run-${scenario}`,
    onUsage: (event) => usage.push(event),
    env: { OYSTERUN_RUNTIME_PROBE: "granted", FAKE_AGY_PRINT_SCENARIO: scenario, FAKE_AGY_LOG: logPath, FAKE_AGY_CHILD_PID_FILE: pidFile },
    redactionValues: extra.redactionValues || [],
    timeoutMs: extra.timeoutMs ?? 10_000,
    gracefulExitMs: 1_000,
    forcedExitMs: 1_000,
  });
  return { root, logPath, pidFile, usage, promise };
}

const readLog = (path) => readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; } };

test("agy -p arguments: stream-json, full permission, catalog model and low|medium|high effort only", () => {
  const built = buildSchedulerDirectProviderCommandForTest({
    provider: "agy", runtime: { model: "gemini-4-argon", reasoningEffort: "medium" }, prompt: "-starts with a dash", cwd: "/x",
  });
  assert.equal(built.commandLabel, "agy -p");
  assert.equal(built.command, join(binDir, "agy"));
  assert.deepEqual(built.args, ["-p", "-starts with a dash", "--output-format", "stream-json",
    "--dangerously-skip-permissions", "--model", "gemini-4-argon", "--effort", "medium"]);
  assert.deepEqual(built.env, { AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  const noEffort = buildSchedulerDirectProviderCommandForTest({
    provider: "agy", runtime: { model: "gpt-oss-120b-medium", reasoningEffort: null }, prompt: "p", cwd: "/x",
  });
  assert.equal(noEffort.args.includes("--effort"), false);
  const max = buildSchedulerDirectProviderCommandForTest({
    provider: "agy", runtime: { model: "gemini-4-argon", reasoningEffort: "max" }, prompt: "p", cwd: "/x",
  });
  assert.equal(max.args.includes("--effort"), false, "xhigh/max never reach agy");
});

test("a successful run records agy's response, usage and the capability env", async () => {
  const run = runFake("success");
  const result = await run.promise;
  assert.equal(result.ok, true);
  assert.equal(result.provider, "agy");
  assert.equal(result.command_label, "agy -p");
  assert.equal(result.provider_response, "SCHEDULED OK\n");
  assert.equal(result.provider_conversation_id, "fake-print-1");
  assert.equal(result.log_summary, "agy -p completed; SCHEDULED OK");
  assert.match(result.stdout, /"event":"result"/);
  const [call] = readLog(run.logPath);
  assert.equal(call.no_auto_update, "true");
  assert.equal(call.capability, "granted");
  assert.deepEqual(call.argv.slice(0, 2), ["-p", "run the schedule"]);
  assert.equal(run.usage.length, 1);
  assert.equal(run.usage[0].key, "scheduler:run-success");
  assert.deepEqual(run.usage[0].usage, { inputTokens: 6937, outputTokens: 9, cachedReadTokens: 100, cachedWriteTokens: 0,
    thoughtTokens: 4, totalTokens: 7046 });
  assert.equal(run.usage[0].model, "gemini-3.8-flash");
  assert.equal(run.usage[0].model_is_real, true);
  const normalized = normalizeUsage("agy", run.usage[0].usage);
  assert.equal(normalized.output, 9, "agy -p output already includes its thinking");
  assert.equal(normalized.complete, true, "no cache-write field in agy -p is not partial usage");
});

test("not signed in: the run fails with the provider login reason", async () => {
  const run = runFake("auth");
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.equal(result.exit_code, 1);
  assert.equal(result.authentication_failed, true);
  assert.equal(result.error_summary, AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY);
  assert.match(result.error_summary, /^Provider login is required before this session can continue\./);
  assert.match(result.error_summary, /Run agy in a terminal/);
  const { buildSchedulerFailureMail } = await import("./scheduler-failure-mail.mjs");
  const notice = buildSchedulerFailureMail({
    schedule: { id: "agy-schedule", title: "Antigravity check" },
    run: { id: "auth", metadata: { provider_command: result.command_label, provider_exit_code: result.exit_code } },
    provider: result.provider, providerError: result.error_summary, reason: result.log_summary,
  });
  assert.equal(notice.summary, `${result.error_summary} No further run is scheduled.`);
  assert.equal(notice.bodyHtml.split(result.error_summary).length, 2);
  assert.match(notice.bodyHtml, /<code>agy -p exited with code 1<\/code>/);
});

test("another agy error is reported with agy's own error text", async () => {
  const run = runFake("error");
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.equal(result.authentication_failed, undefined);
  assert.equal(result.error_summary, "agy -p failed exit=1; model quota exceeded");
});

test("the response is redacted like the rest of the run output", async () => {
  const run = runFake("success", { redactionValues: ["SCHEDULED"] });
  const result = await run.promise;
  assert.equal(result.provider_response, "[redacted] OK\n");
  assert.equal(result.log_summary, "agy -p completed; [redacted] OK");
});

test("a timed-out run ends agy and the command it moved to its own session", async () => {
  const run = runFake("hang", { timeoutMs: 1_500 });
  const result = await run.promise;
  assert.equal(result.ok, false);
  assert.equal(result.error_summary, "scheduler_provider_run_timed_out");
  const childPid = Number(readFileSync(run.pidFile, "utf8"));
  const end = Date.now() + 5_000;
  while (isAlive(childPid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  assert.equal(isAlive(childPid), false);
});

test("agy -p usage conversion: cache write does not apply (0); a missing core field stays missing", () => {
  assert.deepEqual(agyPrintUsage({ input_tokens: 1, output_tokens: 2, thinking_tokens: 3, cache_read_tokens: 4, total_tokens: 7 }),
    { inputTokens: 1, outputTokens: 2, cachedReadTokens: 4, cachedWriteTokens: 0, thoughtTokens: 3, totalTokens: 7 });
  const missingOutput = agyPrintUsage({ input_tokens: 1, cache_read_tokens: 4, total_tokens: 5 });
  assert.equal("outputTokens" in missingOutput, false);
  assert.equal(normalizeUsage("agy", missingOutput).complete, false, "genuinely missing output stays partial");
  assert.equal(agyPrintUsage(null), null);
});

test("Scheduler setup snapshots accept agy without permission fields and GPT-OSS without effort", () => {
  const base = { provider: "agy", model: "gemini-4-argon", reasoning_effort: "high", agent_folder: "/a" };
  assert.doesNotThrow(() => assertExplicitSetupSnapshotRuntimeProof(base, { label: "t" }));
  assert.doesNotThrow(() => assertExplicitSetupSnapshotRuntimeProof({ ...base, model: "gpt-oss-120b-medium", reasoning_effort: null }, { label: "t" }));
  assert.throws(() => assertExplicitSetupSnapshotRuntimeProof({ ...base, approval_policy: "never" }, { label: "t" }),
    (error) => error.code === "scheduler_setup_snapshot_provider_permission_field_mismatch");
  assert.throws(() => assertExplicitSetupSnapshotRuntimeProof({ ...base, reasoning_effort: "max" }, { label: "t" }),
    (error) => error.code === "scheduler_setup_snapshot_reasoning_effort_invalid");
  assert.throws(() => assertExplicitSetupSnapshotRuntimeProof({ ...base, provider: "codex", reasoning_effort: null }, { label: "t" }),
    (error) => error.code === "scheduler_target_required_field_missing", "effort stays required for other providers");
});

test("search, skills, avatar and labels name agy", async () => {
  assert.ok(CROSS_SESSION_SEARCH_PROVIDERS.includes("agy"));
  assert.equal(oysterunProductSkillRoot("agy"), ".agents/skills/Oysterun");
  const avatars = await load("../dev/client/provider-avatars/provider-avatar.mjs");
  const avatar = avatars.getProviderAvatar("agy");
  assert.equal(avatar.label, "Antigravity");
  // P530: the official Antigravity icon replaced the "An" letter avatar.
  assert.equal(avatar.logo, true);
  assert.equal(avatar.background, "#FFF");
  const search = await load("../dev/client/web-chat/src/oysterun/surfaces/search/messageSearchState.ts");
  // The module runs in another realm, so compare by value.
  assert.equal(JSON.stringify(search.SEARCH_PROVIDER_OPTIONS.find(([id]) => id === "agy")), JSON.stringify(["agy", "Antigravity"]));
  for (const relative of [
    "../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx",
    "../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx",
    "../dev/client/web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx",
    "../dev/client/web-chat/src/oysterun/surfaces/usage/UsageSurface.tsx",
  ]) {
    const source = readFileSync(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /(?:'agy'|agy:)[^\n]*\n?[^\n]*'Antigravity'/, relative);
  }
});

test("Host Preferences and Session Setup carry agy without a permission control", () => {
  const prefs = readFileSync(new URL("../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx", import.meta.url), "utf8");
  // P486 added OpenCode after agy; P812 simplified Host Preferences provider blocks to Command path only.
  assert.match(prefs, /const PROVIDER_ORDER: ProviderId\[\] = \['claude', 'codex', 'xai', 'agy', 'opencode'\];/);
  assert.match(prefs, /host-preferences-provider-agy-section/);
  assert.match(prefs, /agy_command: draft\.agyCommand\.trim\(\) \|\| null/);
  assert.match(prefs, /const fullPermission = id === 'agy' \|\| id === 'opencode';/);
  const setup = readFileSync(new URL("../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx", import.meta.url), "utf8");
  assert.match(setup, /\{form\.provider !== 'agy' && form\.provider !== 'opencode' \? \(/);
  assert.ok(existsSync(fakePrint));
});
