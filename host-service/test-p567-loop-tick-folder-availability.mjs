// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SchedulerRunner } from "./scheduler-runner.mjs";
import {
  SessionLoopDefinitionService,
  SessionLoopDefinitionStore,
  SessionLoopLifecycleStore,
} from "./session-loop-definitions.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p567-"));
  const agentFolder = join(root, "agent");
  const missingFolder = join(root, "agent-missing");
  const configDir = join(root, "host");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  mkdirSync(configDir, { recursive: true });
  let now = Date.parse("2026-11-14T00:00:00.000Z");
  const clock = () => new Date(now);
  const warnings = [];
  const infos = [];
  const logger = {
    warn: (...args) => warnings.push(args),
    info: (...args) => infos.push(args),
  };
  const service = new SessionLoopDefinitionService({
    store: new SessionLoopDefinitionStore({ clock }),
    lifecycleStore: new SessionLoopLifecycleStore({ configDir, clock }),
    clock,
    logger,
  });
  const identity = {
    hostSessionId: "p567-session",
    agentId: "p567-agent",
    agentFolder,
  };
  service.createDefinitionForGui({
    ...identity,
    interval: "1h",
    prompt: "P567 quiet missing folder Loop",
    enabled: true,
  });
  return {
    root,
    agentFolder,
    missingFolder,
    service,
    warnings,
    infos,
    advance(ms) {
      now += ms;
    },
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("P567 missing AgentFolder logs once, stays quiet, and resumes Loop reads", () => {
  const f = fixture();
  try {
    renameSync(f.agentFolder, f.missingFolder);
    assert.doesNotThrow(() => f.service.listDueLoops());
    assert.doesNotThrow(() => f.service.listDueLoops());
    assert.doesNotThrow(() => f.service.listDueLoops());
    assert.equal(f.warnings.length, 1);
    assert.match(String(f.warnings[0][0]), /AgentFolder unavailable/);
    assert.doesNotMatch(String(f.warnings[0][0]), /ENOENT|\n\s+at /);

    renameSync(f.missingFolder, f.agentFolder);
    f.advance(60 * 60 * 1000);
    assert.equal(f.service.listDueLoops().length, 1);
    assert.equal(f.infos.length, 1);
    assert.match(String(f.infos[0][0]), /available again/);
  } finally {
    f.close();
  }
});

test("P567 re-registering a removed runtime starts with fresh folder availability", () => {
  const f = fixture();
  try {
    renameSync(f.agentFolder, f.missingFolder);
    assert.doesNotThrow(() => f.service.listDueLoops());
    assert.equal(f.warnings.length, 1);

    const runtime = f.service.sessions.get("p567-session");
    assert.ok(runtime);
    f.service.resetRuntimeAuthorityForLifecycle({
      runtime,
      reason: "test_runtime_removed",
    });

    renameSync(f.missingFolder, f.agentFolder);
    f.service.ensureRuntimeSession({
      hostSessionId: "p567-session",
      agentId: "p567-agent",
      agentFolder: f.agentFolder,
    });
    assert.doesNotThrow(() => f.service.listDueLoops());
    assert.equal(f.infos.length, 0, "a new runtime must not inherit a stale recovery transition");

    renameSync(f.agentFolder, f.missingFolder);
    assert.doesNotThrow(() => f.service.listDueLoops());
    assert.equal(f.warnings.length, 2, "the new runtime must warn on its first missing tick");
  } finally {
    f.close();
  }
});

test("P567 non-missing folder errors still reach the scheduler logger", async () => {
  const f = fixture();
  try {
    const realError = Object.assign(new Error("AgentFolder permission denied"), {
      code: "EACCES",
    });
    f.service.readAgentFolderAvailability = () => ({
      available: false,
      reason: "agent_folder_unreadable",
      error: realError,
    });
    const errors = [];
    const runner = new SchedulerRunner({
      service: {
        drainDueSchedules: () => f.service.listDueLoops(),
      },
      sessionDispatcher: {},
      clock: () => new Date("2026-11-14T00:00:00.000Z"),
      logger: { error: (...args) => errors.push(args) },
    });
    await assert.rejects(runner.tick(), (error) => error === realError);
    assert.equal(errors.length, 1);
    assert.equal(errors[0][0], "[scheduler-runner] tick failed");
    assert.equal(errors[0][1], realError);
    assert.equal(f.warnings.length, 0);
  } finally {
    f.close();
  }
});
