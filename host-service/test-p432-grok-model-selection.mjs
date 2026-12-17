#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const configRoot = mkdtempSync(join(tmpdir(), "oysterun-p432-config-"));
process.env.OYSTERUN_CONFIG_DIR = join(configRoot, "host");
test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  rmSync(configRoot, { recursive: true, force: true });
});

const { GrokAcpAdapter } = await import("./adapters/grok-acp-adapter.mjs");
const {
  buildGrokModelUnavailableResponse,
  isGrokModelUnavailableError,
} = await import("./provider-startup-preflight.mjs");
const hostDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(
  hostDir,
  "fixtures",
  "p204-grok-acp-1.0.25-fixture.mjs"
);
const versionStatus = Object.freeze({
  status: "supported",
  supported: true,
  update_required: false,
  version: "1.0.70",
  minimum_version: "1.0.25",
  notice: null,
});

function waitForExit(session, timeoutMs = 3_000) {
  if (!session.alive) return Promise.resolve();
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(
      () => rejectPromise(new Error("fixture process cleanup timeout")),
      timeoutMs
    );
    session.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
}

function startFixture(
  scenario,
  { resumeSessionId = "", extraPaths = false } = {}
) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p432-grok-"));
  const adapter = new GrokAcpAdapter({
    command: "/fixture/official-grok",
    leaderSocket: join(root, "grok.sock"),
    versionProbe: () => versionStatus,
    spawnFn(_command, _args, options) {
      return spawn(process.execPath, [fixturePath, scenario], options);
    },
    readinessTimeoutMs: 3_000,
  });
  const session = adapter.startSession({
    sessionId: `p432-${scenario}-${resumeSessionId ? "load" : "new"}`,
    agentId: "p432-fixture-agent",
    cwd: root,
    model: "grok-fixture",
    reasoningEffort: "high",
    approvalPolicy: "always-approve",
    resumeSessionId,
    ...(extraPaths
      ? {
          workspacePolicy: { allowedPaths: ["/tmp/p432-workspace-extra"] },
          assetReadablePaths: ["/tmp/p432-asset-extra"],
        }
      : {}),
  });
  return { adapter, root, session };
}

async function cleanupFixture(value) {
  value.session.stop();
  await waitForExit(value.session);
  rmSync(value.root, { recursive: true, force: true });
}

test("new Session omits additionalDirectories and acknowledges the requested model", async () => {
  const value = startFixture("normal", { extraPaths: true });
  const ready = await value.session.waitUntilReady();
  assert.equal(
    ready.runtime.readiness_stage_timings["session/set_config_option"]?.success,
    true
  );
  assert.equal(ready.model, "grok-fixture");
  await cleanupFixture(value);
});

test("loaded Session re-applies and acknowledges the requested model", async () => {
  const value = startFixture("normal", {
    resumeSessionId: "fixture-grok-session",
    extraPaths: true,
  });
  const ready = await value.session.waitUntilReady();
  assert.equal(ready.provider_resume_id, "fixture-grok-session");
  assert.equal(
    ready.runtime.readiness_stage_timings["session/set_config_option"]?.success,
    true
  );
  await cleanupFixture(value);
});

for (const scenario of [
  "unknown_model",
  "model_mismatch",
  "model_missing_ack",
]) {
  for (const resumeSessionId of ["", "fixture-grok-session"]) {
    test(`${scenario} fails ${
      resumeSessionId ? "load" : "new"
    } without a fallback model`, async () => {
      const value = startFixture(scenario, { resumeSessionId });
      await assert.rejects(
        value.session.waitUntilReady(),
        (error) =>
          error.code === "grok_model_unavailable" &&
          error.provider === "xai" &&
          error.model === "grok-fixture" &&
          error.message === "Grok does not currently provide model grok-fixture"
      );
      await waitForExit(value.session);
      rmSync(value.root, { recursive: true, force: true });
    });
  }
}

test("a process exit while setting the model preserves the provider failure", async () => {
  const value = startFixture("set_model_process_exit");
  await assert.rejects(
    value.session.waitUntilReady(),
    (error) =>
      error.code !== "grok_model_unavailable" &&
      /Grok ACP (?:process closed|provider exited before readiness)/.test(
        error.message
      )
  );
  await waitForExit(value.session);
  rmSync(value.root, { recursive: true, force: true });
});

test("Grok unavailable-model readiness failures keep the exact Setup response", () => {
  const error = Object.assign(
    new Error("Grok does not currently provide model grok-stale-p432"),
    {
      code: "grok_model_unavailable",
      provider: "xai",
      model: "grok-stale-p432",
    }
  );
  assert.equal(isGrokModelUnavailableError(error), true);
  assert.deepEqual(buildGrokModelUnavailableResponse({ error }), {
    error: "Grok does not currently provide model grok-stale-p432",
    code: "grok_model_unavailable",
    provider: "xai",
    model: "grok-stale-p432",
    history_written: false,
    ready: false,
  });

  const serverSource = readFileSync(join(hostDir, "server.mjs"), "utf8");
  assert.equal(
    serverSource.match(/if \(isGrokModelUnavailableError\(err\)\)/g)?.length,
    3,
    "start, restart, and resume must all serialize the exact Grok model error"
  );
});
