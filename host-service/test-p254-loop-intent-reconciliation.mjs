// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  SessionLoopDefinitionService,
  SessionLoopDefinitionStore,
  SessionLoopLifecycleStore,
  SESSION_LOOP_LIFECYCLE_FILENAME,
} from "./session-loop-definitions.mjs";

const hostServiceDir = fileURLToPath(new URL(".", import.meta.url));

test("P254 reconciliation has no suspension notification delivery wiring", () => {
  const server = readFileSync(join(hostServiceDir, "server.mjs"), "utf8");
  const scheduler = readFileSync(join(hostServiceDir, "scheduler-service.mjs"), "utf8");
  assert.doesNotMatch(server, /session_loop_incident/);
  assert.doesNotMatch(server, /Loop needs attention/);
  assert.doesNotMatch(server, /oysterun-loop-reconciliation/);
  assert.doesNotMatch(scheduler, /onSessionLoopIncident/);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p254-"));
  const agentFolder = join(root, "agent");
  const configDir = join(root, "host");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  mkdirSync(configDir, { recursive: true });
  let now = Date.parse("2026-09-21T06:00:00.000Z");
  const clock = () => new Date(now);
  const incidents = [];
  const store = new SessionLoopDefinitionStore({ clock });
  const lifecycleStore = new SessionLoopLifecycleStore({ configDir, clock });
  const service = new SessionLoopDefinitionService({
    store,
    lifecycleStore,
    clock,
    unavailableGraceMs: 5_000,
  });
  return {
    root,
    agentFolder,
    configDir,
    clock,
    store,
    lifecycleStore,
    service,
    incidents,
    advance(ms) {
      now += ms;
    },
    identity(session) {
      return {
        hostSessionId: `p254-${session}`,
        agentId: `agent-${session}`,
        agentFolder,
      };
    },
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function createSharedEnabledLoop(f) {
  const created = f.service.createDefinitionForGui({
    ...f.identity("a"),
    interval: "1h",
    prompt: "P254 deterministic shared Loop",
    enabled: true,
  });
  f.service.listDefinitionsForGui(f.identity("b"));
  f.service.updateDefinitionForGui({
    ...f.identity("b"),
    scheduleId: created.schedule.id,
    enabled: true,
    runtimeOnly: true,
  });
  return {
    id: created.schedule.id,
    definition: f.store.readDefinitions(f.agentFolder).loops[0],
    revision: created.schedule.definition_revision,
  };
}

function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: "pipe" });
}

async function waitForFile(path, timeoutMs = 5_000) {
  const started = Date.now();
  while (!existsSync(path)) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${path}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("P254 exact git merge --ff-only --autostash window retains enabled intent", async () => {
  const f = fixture();
  try {
    f.store.writeDefinitions(f.agentFolder, []);
    writeFileSync(join(f.agentFolder, "fixture.txt"), "baseline\n", "utf8");
    run("git", ["init", "-q"], f.agentFolder);
    run("git", ["config", "user.name", "P254 Fixture"], f.agentFolder);
    run("git", ["config", "user.email", "p254@example.invalid"], f.agentFolder);
    run("git", ["add", "."], f.agentFolder);
    run("git", ["commit", "-qm", "baseline"], f.agentFolder);
    const baseBranch = run("git", ["branch", "--show-current"], f.agentFolder).trim();
    run("git", ["checkout", "-qb", "fixture/update"], f.agentFolder);
    writeFileSync(join(f.agentFolder, "fixture.txt"), "updated\n", "utf8");
    run("git", ["add", "fixture.txt"], f.agentFolder);
    run("git", ["commit", "-qm", "fixture update"], f.agentFolder);
    run("git", ["checkout", "-q", baseBranch], f.agentFolder);

    const loop = createSharedEnabledLoop(f);
    const windowOpen = join(f.root, "autostash-window-open");
    const release = join(f.root, "autostash-window-release");
    const hook = join(f.agentFolder, ".git", "hooks", "post-merge");
    writeFileSync(
      hook,
      `#!/bin/sh\ntouch '${windowOpen}'\nwhile [ ! -f '${release}' ]; do sleep 0.02; done\n`,
      "utf8"
    );
    chmodSync(hook, 0o755);
    const merge = spawn("git", ["merge", "--ff-only", "--autostash", "fixture/update"], {
      cwd: f.agentFolder,
      stdio: "pipe",
    });
    const mergeDone = new Promise((resolve, reject) => {
      let stderr = "";
      merge.stderr.on("data", (chunk) => { stderr += chunk; });
      merge.on("error", reject);
      merge.on("exit", (code) => code === 0 ? resolve() : reject(new Error(stderr)));
    });
    await waitForFile(windowOpen);
    const during = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(during.definition_availability, "provisional");
    assert.equal(during.enabled_intent, true);
    writeFileSync(release, "release\n", "utf8");
    await mergeDone;
    const afterA = f.service.listDefinitionsForGui(f.identity("a"))[0];
    const afterB = f.service.listDefinitionsForGui(f.identity("b"))[0];
    assert.equal(afterA.definition_revision, loop.revision);
    assert.equal(afterA.enabled_intent, true);
    assert.equal(afterA.runnable, true);
    assert.equal(afterB.enabled_intent, true);
    assert.equal(f.incidents.length, 0);
  } finally {
    f.close();
  }
});

test("P254 transient autostash snapshot preserves two Session intents and emits no incident", async () => {
  const f = fixture();
  try {
    const loop = createSharedEnabledLoop(f);
    f.store.writeDefinitions(f.agentFolder, []);
    let a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    let b = f.service.listDefinitionsForGui(f.identity("b"))[0];
    assert.equal(a.enabled_intent, true);
    assert.equal(b.enabled_intent, true);
    assert.equal(a.definition_availability, "provisional");
    assert.equal(a.suspension_reason, "checking_definition_availability");
    assert.equal(f.incidents.length, 0);

    f.advance(4_999);
    f.store.writeDefinitions(f.agentFolder, [loop.definition]);
    a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    b = f.service.listDefinitionsForGui(f.identity("b"))[0];
    assert.equal(a.enabled, true);
    assert.equal(a.runnable, true);
    assert.equal(b.enabled, true);
    assert.equal(b.runnable, true);
    assert.equal(a.definition_revision, loop.revision);
    assert.equal(f.incidents.length, 0);
    assert.equal(f.service.listDueLoops({ now: f.clock().toISOString() }).length, 0);
  } finally {
    f.close();
  }
});

test("P521 brief disappearance preserves a two-hour cadence anchor and due time", () => {
  const f = fixture();
  try {
    const created = f.service.createDefinitionForGui({
      ...f.identity("a"),
      interval: "2h",
      prompt: "P521 long cadence",
      enabled: true,
    });
    const original = created.schedule;
    assert.equal(original.cadence_anchor_at, "2026-09-21T06:00:00.000Z");
    assert.equal(original.next_run_at, "2026-09-21T08:00:00.000Z");
    const definition = f.store.readDefinitions(f.agentFolder).loops[0];
    f.advance(30 * 60_000);
    f.store.writeDefinitions(f.agentFolder, []);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(4_999);
    f.store.writeDefinitions(f.agentFolder, [definition]);
    const recovered = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(recovered.cadence_anchor_at, original.cadence_anchor_at);
    assert.equal(recovered.next_run_at, original.next_run_at);
    assert.equal(recovered.status, "active");
  } finally {
    f.close();
  }
});

test("P521 confirmed disappearance skips a missed long-cadence boundary without rebasing", () => {
  const f = fixture();
  try {
    const created = f.service.createDefinitionForGui({
      ...f.identity("a"),
      interval: "2h",
      prompt: "P521 no replay",
      enabled: true,
    });
    const definition = f.store.readDefinitions(f.agentFolder).loops[0];
    f.store.writeDefinitions(f.agentFolder, []);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(5_000);
    assert.equal(f.service.listDefinitionsForGui(f.identity("a"))[0].status, "suspended");
    f.advance(2 * 60 * 60_000 + 25 * 60_000);
    f.store.writeDefinitions(f.agentFolder, [definition]);
    const recovered = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(recovered.cadence_anchor_at, created.schedule.cadence_anchor_at);
    assert.equal(recovered.next_run_at, "2026-09-21T10:00:00.000Z");
    assert.equal(f.service.listDueLoops({ now: f.clock().toISOString() }).length, 0);
  } finally {
    f.close();
  }
});

test("P521 future one-time window returns to start_at instead of moving beyond end_at", () => {
  const f = fixture();
  try {
    const startAt = "2026-09-28T06:00:00.000Z";
    const endAt = "2026-09-28T08:00:00.000Z";
    const created = f.service.createDefinitionForGui({
      ...f.identity("a"),
      interval: "7d",
      prompt: "P521 one-time window",
      startAt,
      endAt,
      enabled: true,
    });
    assert.equal(created.schedule.next_run_at, startAt);
    const definition = f.store.readDefinitions(f.agentFolder).loops[0];
    f.store.writeDefinitions(f.agentFolder, []);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(5_000);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(12 * 60 * 60_000);
    f.store.writeDefinitions(f.agentFolder, [definition]);
    const recovered = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(recovered.cadence_anchor_at, startAt);
    assert.equal(recovered.next_run_at, startAt);
    assert.ok(Date.parse(recovered.next_run_at) < Date.parse(endAt));
  } finally {
    f.close();
  }
});

test("P521 one-time window expires instead of scheduling beyond end_at after its start was missed", () => {
  const f = fixture();
  try {
    const startAt = "2026-09-21T07:00:00.000Z";
    const endAt = "2026-09-21T09:00:00.000Z";
    f.service.createDefinitionForGui({
      ...f.identity("a"),
      interval: "7d",
      prompt: "P521 missed one-time window",
      startAt,
      endAt,
      enabled: true,
    });
    const definition = f.store.readDefinitions(f.agentFolder).loops[0];
    f.store.writeDefinitions(f.agentFolder, []);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(5_000);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(2 * 60 * 60_000);
    f.store.writeDefinitions(f.agentFolder, [definition]);
    const recovered = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(recovered.status, "expired");
    assert.equal(recovered.enabled_intent, false);
    assert.equal(recovered.next_run_at, null);
    assert.equal(recovered.cadence_anchor_at, null);
  } finally {
    f.close();
  }
});

test("P254 confirmed deletion suspends independently without notification and same revision preserves cadence", async () => {
  const f = fixture();
  try {
    const loop = createSharedEnabledLoop(f);
    f.store.writeDefinitions(f.agentFolder, []);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(5_000);
    let a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    let b = f.service.listDefinitionsForGui(f.identity("b"))[0];
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(a.status, "suspended");
    assert.equal(b.status, "suspended");
    assert.equal(a.enabled_intent, true);
    assert.equal(b.enabled_intent, true);
    assert.equal(f.incidents.length, 0);

    f.advance(10_000);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.service.listDefinitionsForGui(f.identity("b"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.incidents.length, 0);

    f.store.writeDefinitions(f.agentFolder, [loop.definition]);
    a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    b = f.service.listDefinitionsForGui(f.identity("b"))[0];
    assert.equal(a.status, "active");
    assert.equal(b.status, "active");
    assert.ok(Date.parse(a.next_run_at) > f.clock().getTime());
    assert.equal(f.service.listDueLoops({ now: f.clock().toISOString() }).length, 0);
    assert.equal(a.active_incident, null);
  } finally {
    f.close();
  }
});

test("P254/P271 changed command adopts while stale generations cannot override Owner disable", () => {
  const f = fixture();
  try {
    const loop = createSharedEnabledLoop(f);
    f.store.updateDefinition({
      agentFolder: f.agentFolder,
      loopId: loop.id,
      intervalToken: "1h",
      commandText: "P271 changed command adopts automatically",
      source: "p254-regression",
    });
    let a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    let b = f.service.listDefinitionsForGui(f.identity("b"))[0];
    assert.equal(a.status, "active");
    assert.equal(b.status, "active");
    assert.equal(a.enabled_intent, true);
    assert.notEqual(a.definition_revision, loop.revision);
    assert.equal(a.candidate_definition_revision, null);
    assert.equal(f.service.listDueLoops({ now: f.clock().toISOString() }).length, 0);
    f.service.updateDefinitionForGui({
      ...f.identity("b"), scheduleId: loop.id, enabled: false, runtimeOnly: true,
    });
    a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    b = f.service.listDefinitionsForGui(f.identity("b"))[0];
    assert.equal(a.enabled_intent, true);
    assert.equal(a.status, "active");
    assert.equal(b.enabled_intent, false);
    assert.equal(b.suspension_reason, "owner_disabled");

    const acceptedDefinition = f.store.readDefinitions(f.agentFolder).loops[0];
    f.store.writeDefinitions(f.agentFolder, []);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(5_000);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.store.writeDefinitions(f.agentFolder, [acceptedDefinition]);
    b = f.service.listDefinitionsForGui(f.identity("b"))[0];
    assert.equal(b.enabled_intent, false);
  } finally {
    f.close();
  }
});

test("P254 stop, lazy reconstruction, and restore-aware Host restart preserve intent without replay", () => {
  const f = fixture();
  try {
    const loop = createSharedEnabledLoop(f);
    const snapshot = f.service.snapshotHostRestartRuntimeState();
    assert.equal(snapshot.runtime_sessions[0].loops[0].definition_revision, loop.revision);
    const stopped = f.service.clearRuntimeSession({
      hostSessionId: f.identity("a").hostSessionId,
      reason: "stop_session_action",
    });
    assert.equal(stopped.lifecycle_mutated, true);
    const stoppedAgain = f.service.clearRuntimeSession({
      hostSessionId: f.identity("a").hostSessionId,
      reason: "stop_session_action",
    });
    assert.equal(stoppedAgain.idempotent, true);
    assert.equal(stoppedAgain.lifecycle_mutated, false);
    f.advance(2_000);
    let a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(a.enabled_intent, true);
    assert.equal(a.status, "active");
    assert.ok(Date.parse(a.next_run_at) > f.clock().getTime());

    const restoredService = new SessionLoopDefinitionService({
      store: f.store,
      lifecycleStore: f.lifecycleStore,
      clock: f.clock,
      unavailableGraceMs: 5_000,
    });
    f.advance(2_000);
    const restored = restoredService.restoreHostRestartRuntimeState(snapshot, {
      restartId: "p254-restart",
      restoredAt: f.clock().toISOString(),
      restoredSessionIds: [f.identity("a").hostSessionId, f.identity("b").hostSessionId],
      loopRestorePolicy: "restore_enabled_with_fresh_cadence",
    });
    assert.equal(restored.restored.length, 2);
    assert.equal(restored.default_off, false);
    a = restoredService.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(a.enabled_intent, true);
    assert.equal(restoredService.listDueLoops({ now: f.clock().toISOString() }).length, 0);
  } finally {
    f.close();
  }
});

test("P254 invalid JSON fails closed without notification and repeated reads isolate failure", async () => {
  const f = fixture();
  try {
    createSharedEnabledLoop(f);
    writeFileSync(join(f.agentFolder, ".oysterun", "loops.json"), "{partial", "utf8");
    let a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(a.definition_availability, "provisional");
    assert.match(a.last_error, /JSON/);
    assert.equal(f.service.listDueLoops({ now: f.clock().toISOString() }).length, 0);
    f.advance(5_000);
    a = f.service.listDefinitionsForGui(f.identity("a"))[0];
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(a.status, "suspended");
    assert.equal(a.enabled_intent, true);
    assert.equal(f.incidents.length, 0);
  } finally {
    f.close();
  }
});

test("P254 explicit Owner delete is final and does not create an unexpected-loss incident", async () => {
  const f = fixture();
  try {
    const loop = createSharedEnabledLoop(f);
    const result = f.service.deleteDefinitionForGui({
      ...f.identity("a"),
      scheduleId: loop.id,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(result.status, "deleted");
    assert.deepEqual(f.service.listDefinitionsForGui(f.identity("a")), []);
    assert.deepEqual(f.service.listDefinitionsForGui(f.identity("b")), []);
    assert.equal(f.incidents.length, 0);
    const lifecycle = f.lifecycleStore.read();
    for (const session of lifecycle.sessions) {
      assert.ok(
        session.terminal_evidence.some(
          (entry) => entry.loop_id === loop.id && entry.reason === "deleted_by_owner"
        )
      );
    }
  } finally {
    f.close();
  }
});

test("P254 keep-disabled recovery remains final while the definition is still unavailable", async () => {
  const f = fixture();
  try {
    const created = createSharedEnabledLoop(f);
    const loopsPath = join(f.agentFolder, ".oysterun", "loops.json");
    const originalDefinitions = readFileSync(loopsPath, "utf8");
    rmSync(loopsPath);
    f.service.listDefinitionsForGui(f.identity("a"));
    f.advance(5_001);
    let row = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(row.status, "suspended");
    assert.equal(row.enabled_intent, true);
    f.service.resolveIncidentForGui({
      ...f.identity("a"),
      scheduleId: created.id,
      action: "keep_disabled",
    });
    f.advance(5_001);
    row = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(row.enabled_intent, false);
    assert.equal(row.status, "disabled");
    assert.equal(row.suspension_reason, "owner_disabled");
    assert.equal(row.active_incident, null);
    writeFileSync(loopsPath, originalDefinitions, "utf8");
    row = f.service.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(row.enabled_intent, false);
    assert.equal(row.status, "disabled");
    assert.equal(row.suspension_reason, "owner_disabled");
  } finally {
    f.close();
  }
});

test("P254 CLI bare enabled payload and GUI toggle converge on runtime-only service mutation", () => {
  const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(
    serverSource,
    /typeof desiredEnabled === "boolean" && !definitionFieldsPresent/
  );
  assert.match(serverSource, /runtimeOnly,/);
  const f = fixture();
  try {
    const created = f.service.createDefinitionForGui({
      ...f.identity("a"),
      interval: "3h",
      prompt: "P254 CLI GUI parity",
      enabled: false,
    });
    const cliShape = f.service.updateDefinitionForGui({
      ...f.identity("a"),
      scheduleId: created.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    const guiShape = f.service.updateDefinitionForGui({
      ...f.identity("a"),
      scheduleId: created.schedule.id,
      enabled: false,
      runtimeOnly: true,
    });
    assert.equal(cliShape.schedule.enabled_intent, true);
    assert.equal(guiShape.schedule.enabled_intent, false);
    assert.equal(cliShape.schedule.definition_revision, guiShape.schedule.definition_revision);
    assert.equal(cliShape.file_mutated, false);
    assert.equal(guiShape.file_mutated, false);
  } finally {
    f.close();
  }
});

test("P254 lifecycle write failure retains the previous durable intent authority", () => {
  const f = fixture();
  try {
    const loop = createSharedEnabledLoop(f);
    const durableBefore = f.lifecycleStore.read().sessions
      .find((entry) => entry.host_session_id === f.identity("a").hostSessionId)
      .loops.find((state) => state.id === loop.id);
    const originalWrite = f.lifecycleStore.writeSessions.bind(f.lifecycleStore);
    f.lifecycleStore.writeSessions = () => {
      throw new Error("p254 injected lifecycle write failure");
    };
    assert.throws(
      () => f.service.updateDefinitionForGui({
        ...f.identity("a"),
        scheduleId: loop.id,
        enabled: false,
        runtimeOnly: true,
      }),
      /p254 injected lifecycle write failure/
    );
    f.lifecycleStore.writeSessions = originalWrite;
    const durableAfter = f.lifecycleStore.read().sessions
      .find((entry) => entry.host_session_id === f.identity("a").hostSessionId)
      .loops.find((state) => state.id === loop.id);
    assert.equal(durableBefore.enabled, true);
    assert.equal(durableAfter.enabled, true);
    const reconstructed = new SessionLoopDefinitionService({
      store: f.store,
      lifecycleStore: f.lifecycleStore,
      clock: f.clock,
      unavailableGraceMs: 5_000,
    }).listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(reconstructed.enabled_intent, true);
  } finally {
    f.close();
  }
});

test("P254 legacy stranded lifecycle evidence migrates once without guessing enabled intent", async () => {
  const f = fixture();
  try {
    const created = f.service.createDefinitionForGui({
      ...f.identity("a"),
      interval: "2h",
      prompt: "P254 legacy stranded Loop",
      enabled: false,
    });
    const lifecyclePath = join(f.configDir, SESSION_LOOP_LIFECYCLE_FILENAME);
    const lifecycle = JSON.parse(readFileSync(lifecyclePath, "utf8"));
    const session = lifecycle.sessions.find(
      (entry) => entry.host_session_id === f.identity("a").hostSessionId
    );
    session.terminal_evidence.push({
      transition: "cancelled",
      recorded_at: "2026-09-21T05:59:00.000Z",
      loop_id: created.schedule.id,
      occurrence_id: null,
      reason: "shared_agent_folder_definition_removed",
      append_identity_sha256: null,
    });
    writeFileSync(lifecyclePath, `${JSON.stringify(lifecycle, null, 2)}\n`, { mode: 0o600 });
    const migrated = new SessionLoopDefinitionService({
      store: f.store,
      lifecycleStore: f.lifecycleStore,
      clock: f.clock,
      unavailableGraceMs: 5_000,
    });
    let row = migrated.listDefinitionsForGui(f.identity("a"))[0];
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(row.suspension_reason, "legacy_reconciliation_intent_loss");
    assert.equal(row.enabled_intent, false);
    assert.ok(row.recovery_options.includes("restore_previous_enabled_state"));
    assert.equal(f.incidents.length, 0);
    row = migrated.listDefinitionsForGui(f.identity("a"))[0];
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.incidents.length, 0);
    migrated.resolveIncidentForGui({
      ...f.identity("a"),
      scheduleId: created.schedule.id,
      action: "restore_previous_enabled_state",
    });
    row = migrated.listDefinitionsForGui(f.identity("a"))[0];
    assert.equal(row.enabled_intent, true);
    assert.equal(row.status, "active");
  } finally {
    f.close();
  }
});
