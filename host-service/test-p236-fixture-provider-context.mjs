import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  resolveAgentRuntimeConfig,
  summarizeAgentConfig,
} from "./agent-config.mjs";
import { readConfig } from "./config.mjs";
import {
  HOST_SESSION_RESUME_IDENTITY_KIND,
  resolveAdapterResumeIdentityFromHistory,
} from "./provider-resume-contract.mjs";
import { SessionManager } from "./session-manager.mjs";

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

test("P236 debug fixture provider gate is retained for model and effort lookup", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p236-fixture-context-"));
  const hostDir = join(root, "host");
  const folder = join(root, "agent");
  const folderConfigDir = join(folder, ".oysterun");
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;

  try {
    mkdirSync(hostDir, { recursive: true });
    mkdirSync(folderConfigDir, { recursive: true });
    writeJson(join(hostDir, "config.json"), {
      port: 12236,
      default_browse_path: folder,
    });
    writeJson(join(hostDir, "config.debug.json"), {
      debug_fixture_provider_enabled: true,
    });
    writeJson(join(folderConfigDir, "config.json"), {
      interface: {
        type: "coding",
        provider: "debug-fixture",
        model: "fast-text",
      },
      permissions: { allowed_paths: ["."] },
    });

    process.env.OYSTERUN_CONFIG_DIR = hostDir;
    readConfig();

    const summary = summarizeAgentConfig(folder);
    assert.equal(summary.provider, "debug-fixture");
    assert.equal(summary.model, "fast-text");
    assert.equal(summary.reasoningEffort, null);
    assert.equal(summary.reasoningEffortSource, "default");
    assert.deepEqual(
      summary.providerInfo.models.find(({ id }) => id === "fast-text")
        ?.reasoningEffortOptions,
      []
    );

    const resolved = resolveAgentRuntimeConfig(folder);
    assert.equal(resolved.runtime.provider, "debug-fixture");
    assert.equal(resolved.runtime.model, "fast-text");
    assert.equal(resolved.runtime.reasoningEffort, null);
    assert.equal(resolved.runtime.reasoningEffortSource, "default");
    assert.deepEqual(
      resolved.runtime.providerInfo.models.find(({ id }) => id === "fast-text")
        ?.reasoningEffortOptions,
      []
    );
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("P236 Host restart snapshot retains fixture host-session Resume identity", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p236-fixture-restart-"));
  const hostDir = join(root, "host");
  const folder = join(root, "agent");
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const sessionId = "p236-fixture-restart-session";
  let manager;

  try {
    mkdirSync(hostDir, { recursive: true });
    mkdirSync(folder, { recursive: true });
    writeJson(join(hostDir, "config.json"), {
      port: 12236,
      default_browse_path: folder,
    });
    writeJson(join(hostDir, "config.debug.json"), {
      debug_fixture_provider_enabled: true,
    });
    process.env.OYSTERUN_CONFIG_DIR = hostDir;
    readConfig();

    manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      providerTrust: {
        getStatus: () => ({ trusted: true }),
        ensure: () => ({ trusted: true, wrote: false }),
      },
    });
    manager.start({
      sessionId,
      sessionName: "P236 fixture restart",
      agentId: "p236-fixture-restart",
      cwd: folder,
      provider: "debug-fixture",
      model: "fast-text",
    });

    const [snapshot] = manager.snapshotHostRestartState();
    assert.equal(snapshot.session_id, sessionId);
    assert.equal(snapshot.provider, "debug-fixture");
    // bd51f9d0e: a host-session identity carries no provider resume ID (lifecycle
    // continuity rejects one); restore derives it from the Session ID.
    assert.equal(snapshot.resume_identity_kind, HOST_SESSION_RESUME_IDENTITY_KIND);
    assert.equal(snapshot.provider_resume_id, null);
    assert.equal(
      resolveAdapterResumeIdentityFromHistory(manager.getAdapter("debug-fixture"), snapshot),
      sessionId
    );
    assert.equal(snapshot.provider_thread_id, null);
    assert.equal(snapshot.fixture_resume_generation, 0);
  } finally {
    if (manager?.getSession(sessionId)) {
      await manager.stopSession(sessionId);
    }
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});
