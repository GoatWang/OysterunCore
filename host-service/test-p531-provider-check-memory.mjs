#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { detectProviderInstallation } from "./provider-command-detection.mjs";

function executable(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(path, 0o755);
  return path;
}

function timedOut() {
  const error = new Error("fixture version check timed out");
  error.code = "provider_detection_timed_out";
  return Promise.reject(error);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function agyOptions(command, versionProbeFn, timeoutMs = 5_000) {
  return {
    config: { agy_command: command, provider_command_intent: { agy: "manual" } },
    env: { HOME: dirname(command), PATH: "" },
    fallbackDirectories: [],
    versionProbeFn,
    timeoutMs,
  };
}

test("P531 a provider once seen installed stays installed when a later check times out", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p531-remember-"));
  try {
    const agy = executable(join(root, "bin", "agy"));
    const first = await detectProviderInstallation("agy", agyOptions(agy, async () => "1.30.0"));
    assert.equal(first.state, "installed");

    const slow = await detectProviderInstallation("agy", agyOptions(agy, timedOut));
    assert.equal(slow.state, "installed");
    assert.equal(slow.reason, null);
    assert.equal(slow.version, "1.30.0");
    assert.equal(slow.command_path, agy);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P531 a provider never seen installed reports detection_timed_out", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p531-never-"));
  try {
    const agy = executable(join(root, "bin", "agy"));
    const slow = await detectProviderInstallation("agy", agyOptions(agy, timedOut));
    assert.equal(slow.state, "not_installed");
    assert.equal(slow.reason, "detection_timed_out");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P531 a changed command path does not reuse the old result", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p531-path-"));
  try {
    const oldAgy = executable(join(root, "old", "agy"));
    const newAgy = executable(join(root, "new", "agy"));
    await detectProviderInstallation("agy", agyOptions(oldAgy, async () => "1.30.0"));

    const probed = [];
    const changed = await detectProviderInstallation(
      "agy",
      agyOptions(newAgy, (command) => {
        probed.push(command);
        return timedOut();
      })
    );
    assert.deepEqual(probed, [newAgy], "the new path must be checked again");
    assert.equal(changed.state, "not_installed");
    assert.equal(changed.reason, "detection_timed_out");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P531 a failed (not slow) check forgets the remembered result", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p531-failed-"));
  try {
    const agy = executable(join(root, "bin", "agy"));
    await detectProviderInstallation("agy", agyOptions(agy, async () => "1.30.0"));
    const failed = await detectProviderInstallation(
      "agy",
      agyOptions(agy, async () => {
        const error = new Error("fixture version failure");
        error.code = "EFAIL";
        throw error;
      })
    );
    assert.equal(failed.reason, "version_check_failed");
    const slow = await detectProviderInstallation("agy", agyOptions(agy, timedOut));
    assert.equal(slow.reason, "detection_timed_out");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P531 a cold first request joins the check started at Host start", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p531-warmup-"));
  try {
    const agy = executable(join(root, "bin", "agy"));
    let probes = 0;
    const coldProbe = async () => {
      probes += 1;
      await sleep(300);
      return "1.30.0";
    };
    // Host start: the warm-up request gives up after 50 ms, its check goes on.
    const warmUp = await detectProviderInstallation("agy", agyOptions(agy, coldProbe, 50));
    assert.equal(warmUp.reason, "detection_timed_out");

    // The first page asks while the cold check is still running.
    await sleep(150);
    const firstPage = await detectProviderInstallation("agy", agyOptions(agy, coldProbe, 250));
    assert.equal(firstPage.state, "installed");
    assert.equal(probes, 1, "the page request joins the running check");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P531 a timed-out check finishes in the background for the next request", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p531-background-"));
  try {
    const agy = executable(join(root, "bin", "agy"));
    const first = await detectProviderInstallation(
      "agy",
      agyOptions(agy, async () => {
        await sleep(150);
        return "1.30.0";
      }, 50)
    );
    assert.equal(first.reason, "detection_timed_out");
    await sleep(200);

    const next = await detectProviderInstallation("agy", agyOptions(agy, timedOut, 50));
    assert.equal(next.state, "installed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
