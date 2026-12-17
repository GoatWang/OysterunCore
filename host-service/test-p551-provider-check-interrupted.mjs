#!/usr/bin/env node

// P551 (Release HP B23): the Plan limit tab lost its Grok card for 25+ s under heavy load. A version check that the
// machine interrupted (stopped by execFile's own time limit, which races the P531 bound, or not started for lack of
// memory) counted as a failed command, so P531's remembered result was forgotten and every later slow check answered
// "not installed". Such a check now keeps the remembered result like a timeout; a command that ran and failed is
// still "not installed" (P531 item 4), also when it crashed or was killed by a signal it did not get from Node.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { detectProviderInstallation } from "./provider-command-detection.mjs";

function executable(path, body = "exit 0") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`, "utf8");
  chmodSync(path, 0o755);
  return path;
}
const options = (command, versionProbeFn) => ({
  config: { grok_command: command, provider_command_intent: { xai: "manual" } },
  env: { HOME: dirname(command), PATH: "" },
  fallbackDirectories: [],
  versionProbeFn,
  timeoutMs: 5_000,
});
const timedOut = () => Promise.reject(Object.assign(new Error("fixture timed out"), { code: "provider_detection_timed_out" }));
// The error execFile reports when its own `timeout` kills the child, as probeProviderVersion passes it on.
const killedByTimeLimit = () =>
  Promise.reject(Object.assign(new Error("Command failed: grok --version"), { killed: true, signal: "SIGTERM", code: null }));
const noMemory = () => Promise.reject(Object.assign(new Error("spawn ENOMEM"), { code: "ENOMEM" }));
const ranAndFailed = () => Promise.reject(Object.assign(new Error("Command failed"), { code: 2, killed: false, signal: null }));

async function withGrok(run) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p551-"));
  try {
    await run(executable(join(root, "bin", "grok")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [name, interrupted] of [
  ["stopped by its own time limit", killedByTimeLimit],
  ["not started for lack of memory", noMemory],
]) {
  test(`P551 Grok stays installed when its check is ${name}, also for the slow checks after it`, () =>
    withGrok(async (grok) => {
      const first = await detectProviderInstallation("xai", options(grok, async () => "grok 1.0.30"));
      assert.equal(first.state, "installed");
      const interruptedCheck = await detectProviderInstallation("xai", options(grok, interrupted));
      assert.equal(interruptedCheck.state, "installed", `${name}: still installed`);
      const slowAfter = await detectProviderInstallation("xai", options(grok, timedOut));
      assert.equal(slowAfter.state, "installed", `${name}: the remembered result was kept`);
      assert.equal(slowAfter.version, "1.0.30");
    }));
}

test("P551 never seen installed and interrupted: still checking (detection_timed_out), not 'not found'", () =>
  withGrok(async (grok) => {
    const result = await detectProviderInstallation("xai", options(grok, killedByTimeLimit));
    assert.equal(result.state, "not_installed");
    assert.equal(result.reason, "detection_timed_out");
  }));

test("P551 a command that ran and failed is still not installed and forgets the remembered result (P531)", () =>
  withGrok(async (grok) => {
    await detectProviderInstallation("xai", options(grok, async () => "grok 1.0.30"));
    const failed = await detectProviderInstallation("xai", options(grok, ranAndFailed));
    assert.equal(failed.state, "not_installed");
    assert.equal(failed.reason, "version_check_failed");
    const slow = await detectProviderInstallation("xai", options(grok, timedOut));
    assert.equal(slow.reason, "detection_timed_out");
  }));

// Real `grok --version` runs (no fixture probe): the command crashes itself. It ran and failed.
async function withCrashingGrok(run) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p551-crash-"));
  try {
    await run(executable(join(root, "bin", "grok"), "kill -SEGV $$"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("P551 a Grok that crashes itself (SIGSEGV) is not installed: version_check_failed", () =>
  withCrashingGrok(async (grok) => {
    const result = await detectProviderInstallation("xai", options(grok, undefined));
    assert.equal(result.state, "not_installed");
    assert.equal(result.reason, "version_check_failed");
  }));

test("P551 a crash after an earlier success forgets the remembered result (P531 item 4)", () =>
  withCrashingGrok(async (grok) => {
    await detectProviderInstallation("xai", options(grok, async () => "grok 1.0.30"));
    const crashed = await detectProviderInstallation("xai", options(grok, undefined));
    assert.equal(crashed.state, "not_installed");
    assert.equal(crashed.reason, "version_check_failed");
    const slow = await detectProviderInstallation("xai", options(grok, timedOut));
    assert.equal(slow.reason, "detection_timed_out", "nothing remembered any more");
  }));

test("P551 a command killed by a signal that did not come from Node (SIGKILL for a bad code signature) failed", () =>
  withGrok(async (grok) => {
    await detectProviderInstallation("xai", options(grok, async () => "grok 1.0.30"));
    const killed = await detectProviderInstallation("xai", options(grok, () =>
      Promise.reject(Object.assign(new Error("Command failed: grok --version"), { killed: false, signal: "SIGKILL", code: null }))));
    assert.equal(killed.state, "not_installed");
    assert.equal(killed.reason, "version_check_failed");
  }));
