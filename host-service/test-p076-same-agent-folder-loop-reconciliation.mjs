// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
import {
  SESSION_LOOP_LIFECYCLE_FILENAME,
  SESSION_LOOP_RECONCILIATION_ERROR_CODE,
  SessionLoopDefinitionService,
  SessionLoopDefinitionStore,
  SessionLoopLifecycleStore,
} from "./session-loop-definitions.mjs";

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "oysterun-p076-loop-"));
  const configDir = join(root, "host-config");
  const agentFolder = join(root, "shared-agent-folder");
  const agentFolderAlias = join(root, "shared-agent-folder-alias");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentFolder, { recursive: true });
  symlinkSync(agentFolder, agentFolderAlias, "dir");
  let now = "2026-08-02T16:00:00.000Z";
  const clock = () => new Date(now);
  const stores = [];
  const createService = ({ sessionLoopService = null } = {}) => {
    const store = new SchedulerStore({ configDir, clock });
    stores.push(store);
    return new SchedulerService({
      store,
      clock,
      recheckMs: 5000,
      sessionLoopService,
    });
  };
  const service = createService();
  try {
    await run({
      root,
      configDir,
      agentFolder,
      agentFolderAlias,
      clock,
      createService,
      service,
      get now() {
        return now;
      },
      setNow(value) {
        now = value;
      },
    });
  } finally {
    for (const store of stores) store.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("P076/P271 definition edits preserve each sibling enabled choice", async () => {
  await withFixture(async ({
    agentFolder,
    agentFolderAlias,
    configDir,
    service,
  }) => {
    const identity = {
      agentId: "p076-shared-agent",
      agentFolder,
    };
    const aliasIdentity = {
      agentId: "p076-shared-agent",
      agentFolder: agentFolderAlias,
    };

    assert.deepEqual(
      service.listSessionLoopSchedulesForGui({
        hostSessionId: "p076-session-a",
        ...identity,
      }),
      []
    );
    assert.deepEqual(
      service.listSessionLoopSchedulesForGui({
        hostSessionId: "p076-session-b",
        ...aliasIdentity,
      }),
      []
    );

    const created = service.createSessionLoopScheduleForGui({
      hostSessionId: "p076-session-a",
      ...identity,
      interval: "1m",
      prompt: "P076_SHARED_DEFINITION_X",
      enabled: false,
    });
    assert.equal(created.schedule.enabled, false);

    let sessionBRows = service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-session-b",
      ...aliasIdentity,
    });
    assert.equal(sessionBRows.length, 1);
    assert.equal(sessionBRows[0].id, created.schedule.id);
    assert.equal(sessionBRows[0].enabled, false);
    assert.equal(sessionBRows[0].enabled_intent, false);
    assert.equal(sessionBRows[0].status, "disabled");
    assert.equal(sessionBRows[0].cadence_anchor_at, null);
    assert.equal(sessionBRows[0].next_run_at, null);
    assert.equal(sessionBRows[0].pending_occurrence, null);

    const loopsPath = join(agentFolder, ".oysterun", "loops.json");
    const definitionsBeforeToggles = readFileSync(loopsPath, "utf8");
    service.updateSessionLoopScheduleForGui({
      hostSessionId: "p076-session-a",
      ...identity,
      scheduleId: created.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    sessionBRows = service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-session-b",
      ...aliasIdentity,
    });
    assert.equal(sessionBRows[0].enabled, false);
    assert.equal(readFileSync(loopsPath, "utf8"), definitionsBeforeToggles);

    service.updateSessionLoopScheduleForGui({
      hostSessionId: "p076-session-b",
      ...aliasIdentity,
      scheduleId: created.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    assert.equal(
      service.listSessionLoopSchedulesForGui({
        hostSessionId: "p076-session-a",
        ...identity,
      })[0].enabled,
      true
    );

    const createdY = service.createSessionLoopScheduleForGui({
      hostSessionId: "p076-session-b",
      ...aliasIdentity,
      interval: "2m",
      prompt: "P076_SHARED_DEFINITION_Y",
      enabled: true,
    });
    assert.equal(createdY.schedule.enabled, true);
    const sessionARowsAfterY = service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-session-a",
      ...identity,
    });
    assert.equal(sessionARowsAfterY.length, 2);
    assert.equal(
      sessionARowsAfterY.find((row) => row.id === createdY.schedule.id)?.enabled,
      false
    );

    const sessionBXBeforeEdit = service
      .listSessionLoopSchedulesForGui({
        hostSessionId: "p076-session-b",
        ...aliasIdentity,
      })
      .find((row) => row.id === created.schedule.id);
    const edited = service.updateSessionLoopScheduleForGui({
      hostSessionId: "p076-session-a",
      ...identity,
      scheduleId: created.schedule.id,
      interval: "3m",
      prompt: "P076_SHARED_DEFINITION_X_EDITED",
      startAt: null,
      endAt: null,
      enabled: true,
    });
    assert.equal(edited.status, "updated");
    assert.equal(edited.schedule.enabled_intent, true);
    assert.equal(edited.schedule.runnable, true);
    assert.equal(edited.schedule.status, "active");
    const sessionBXAfterEdit = service
      .listSessionLoopSchedulesForGui({
        hostSessionId: "p076-session-b",
        ...aliasIdentity,
      })
      .find((row) => row.id === created.schedule.id);
    assert.equal(sessionBXAfterEdit.enabled_intent, sessionBXBeforeEdit.enabled_intent);
    assert.equal(sessionBXAfterEdit.runnable, sessionBXBeforeEdit.enabled_intent);
    assert.notEqual(sessionBXAfterEdit.definition_revision, sessionBXBeforeEdit.definition_revision);
    assert.equal(sessionBXAfterEdit.candidate_definition_revision, null);
    assert.equal(sessionBXAfterEdit.suspension_reason, null);

    const idempotent = service.updateSessionLoopScheduleForGui({
      hostSessionId: "p076-session-a",
      ...identity,
      scheduleId: created.schedule.id,
      interval: "3m",
      prompt: "P076_SHARED_DEFINITION_X_EDITED",
      startAt: null,
      endAt: null,
      enabled: true,
    });
    assert.equal(idempotent.status, "unchanged");
    assert.equal(idempotent.idempotent, true);
    assert.equal(
      service
        .listSessionLoopSchedulesForGui({
          hostSessionId: "p076-session-b",
          ...aliasIdentity,
        })
        .find((row) => row.id === created.schedule.id)?.enabled,
      true
    );

    service.deleteSessionLoopScheduleForGui({
      hostSessionId: "p076-session-b",
      ...aliasIdentity,
      scheduleId: created.schedule.id,
    });
    for (const [hostSessionId, sessionIdentity] of [
      ["p076-session-a", identity],
      ["p076-session-b", aliasIdentity],
    ]) {
      const rows = service.listSessionLoopSchedulesForGui({
        hostSessionId,
        ...sessionIdentity,
      });
      assert.deepEqual(rows.map((row) => row.id), [createdY.schedule.id]);
    }

    const lazySessionRows = service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-session-c-lazy",
      ...identity,
    });
    assert.equal(lazySessionRows.length, 1);
    assert.equal(lazySessionRows[0].id, createdY.schedule.id);
    assert.equal(lazySessionRows[0].enabled, false);
    assert.equal(lazySessionRows[0].next_run_at, null);

    const lifecycleText = readFileSync(
      join(configDir, SESSION_LOOP_LIFECYCLE_FILENAME),
      "utf8"
    );
    assert.equal(lifecycleText.includes("P076_SHARED_DEFINITION_X"), false);
    assert.equal(lifecycleText.includes("P076_SHARED_DEFINITION_Y"), false);
    const lifecycle = JSON.parse(lifecycleText);
    for (const session of lifecycle.sessions.filter((entry) =>
      ["p076-session-a", "p076-session-b"].includes(entry.host_session_id)
    )) {
      assert.equal(
        session.terminal_evidence.some(
          (entry) =>
            entry.loop_id === created.schedule.id &&
            entry.reason === "shared_agent_folder_definition_removed"
        ),
        false
      );
    }
  });
});

test("P076/P271 interrupted definition commits converge through provisional availability", async () => {
  await withFixture(async ({
    agentFolder,
    clock,
    configDir,
    service,
  }) => {
    const identity = {
      hostSessionId: "p076-interrupted-session",
      agentId: "p076-interrupted-agent",
      agentFolder,
    };
    assert.deepEqual(service.listSessionLoopSchedulesForGui(identity), []);

    const definitionStore = new SessionLoopDefinitionStore({ clock });
    const committedDefinition = definitionStore.createDefinition({
      agentFolder,
      intervalToken: "1m",
      commandText: "P076_INTERRUPTED_CREATE_SECRET",
      source: "p076_interruption_fixture",
    });
    let rows = service.listSessionLoopSchedulesForGui(identity);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].enabled_intent, false);
    assert.equal(rows[0].runnable, false);
    assert.equal(
      rows[0].suspension_reason,
      "shared_agent_folder_definition_discovered_default_off"
    );
    const firstRevision = rows[0].definition_revision;

    service.updateSessionLoopScheduleForGui({
      ...identity,
      scheduleId: committedDefinition.definition.id,
      enabled: true,
      runtimeOnly: true,
    });
    definitionStore.updateDefinition({
      agentFolder,
      loopId: committedDefinition.definition.id,
      intervalToken: "2m",
      commandText: "P076_INTERRUPTED_EDIT_SECRET",
      source: "p076_interruption_fixture",
    });
    rows = service.listSessionLoopSchedulesForGui(identity);
    assert.equal(rows[0].enabled_intent, true);
    assert.equal(rows[0].runnable, true);
    assert.equal(rows[0].pending_occurrence, null);
    assert.ok(rows[0].next_run_at);
    assert.notEqual(rows[0].definition_revision, firstRevision);
    assert.equal(rows[0].candidate_definition_revision, null);

    definitionStore.deleteDefinition({
      agentFolder,
      loopId: committedDefinition.definition.id,
    });
    rows = service.listSessionLoopSchedulesForGui(identity);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].definition_availability, "provisional");
    assert.equal(rows[0].enabled_intent, true);
    assert.equal(
      service.sessionLoopService.listDueLoops({
        now: "2026-08-02T18:00:00.000Z",
      }).length,
      0
    );
    const lifecycleText = readFileSync(
      join(configDir, SESSION_LOOP_LIFECYCLE_FILENAME),
      "utf8"
    );
    assert.equal(lifecycleText.includes("P076_INTERRUPTED"), false);
  });
});

test("P076 sibling delete during dispatch appends once and retains bounded terminal evidence", async () => {
  await withFixture(async ({
    agentFolder,
    configDir,
    service,
    setNow,
    now,
  }) => {
    const identity = {
      agentId: "p076-delete-dispatch-agent",
      agentFolder,
    };
    const created = service.createSessionLoopScheduleForGui({
      hostSessionId: "p076-delete-dispatch-a",
      ...identity,
      interval: "1m",
      prompt: "P076_DELETE_DURING_DISPATCH_SECRET",
      enabled: true,
    });
    service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-delete-dispatch-b",
      ...identity,
    });
    setNow("2026-08-02T16:01:00.000Z");
    let releaseDispatch;
    const barrier = new Promise((resolve) => {
      releaseDispatch = resolve;
    });
    const appendedMessageIds = [];
    const drain = service.drainDueSchedules({
      now: "2026-08-02T16:01:00.000Z",
      dispatcher: {
        getSessionState() {
          return { available: true, busy: false, reason: null };
        },
        async dispatchLoopMatrixEvent(payload) {
          appendedMessageIds.push(payload.messageId);
          await barrier;
          return {
            delivered: true,
            message_id: payload.messageId,
            event_id: "$p076_delete_during_dispatch",
            matrix_room_id: "!p076:oysterun.local",
          };
        },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    service.deleteSessionLoopScheduleForGui({
      hostSessionId: "p076-delete-dispatch-b",
      ...identity,
      scheduleId: created.schedule.id,
    });
    releaseDispatch();
    const completed = await drain;
    assert.equal(completed.dispatched_count, 1);
    assert.equal(appendedMessageIds.length, 1);
    assert.deepEqual(
      service.listSessionLoopSchedulesForGui({
        hostSessionId: "p076-delete-dispatch-a",
        ...identity,
      }),
      []
    );
    assert.equal(
      service.sessionLoopService.listDueLoops({ now }).length,
      0
    );
    const lifecycleText = readFileSync(
      join(configDir, SESSION_LOOP_LIFECYCLE_FILENAME),
      "utf8"
    );
    assert.equal(lifecycleText.includes("P076_DELETE_DURING_DISPATCH_SECRET"), false);
    const lifecycle = JSON.parse(lifecycleText);
    const sessionA = lifecycle.sessions.find(
      (entry) => entry.host_session_id === "p076-delete-dispatch-a"
    );
    assert.equal(
      sessionA.terminal_evidence.some(
        (entry) =>
          entry.loop_id === created.schedule.id &&
          entry.transition === "succeeded" &&
          entry.reason ===
            "matrix_append_committed_after_shared_definition_removed"
      ),
      true
    );
  });
});

test("P076/P254 existing lifecycle revisions migrate durable intent with fresh cadence", async () => {
  await withFixture(async ({
    agentFolder,
    configDir,
    createService,
    service,
  }) => {
    const identity = {
      hostSessionId: "p076-p073-migration-session",
      agentId: "p076-p073-migration-agent",
      agentFolder,
    };
    const created = service.createSessionLoopScheduleForGui({
      ...identity,
      interval: "1m",
      prompt: "P076_P073_MIGRATION_SECRET",
      enabled: true,
    });
    const lifecyclePath = join(configDir, SESSION_LOOP_LIFECYCLE_FILENAME);
    const lifecycle = JSON.parse(readFileSync(lifecyclePath, "utf8"));
    const state = lifecycle.sessions
      .find((entry) => entry.host_session_id === identity.hostSessionId)
      .loops.find((entry) => entry.id === created.schedule.id);
    delete state.definition_revision;
    state.enabled = true;
    state.status = "active";
    state.cadence_anchor_at = "2026-08-02T15:00:00.000Z";
    state.next_run_at = "2026-08-02T15:01:00.000Z";
    writeFileSync(lifecyclePath, `${JSON.stringify(lifecycle, null, 2)}\n`, {
      mode: 0o600,
    });

    const migratedService = createService();
    const migrated = migratedService.listSessionLoopSchedulesForGui(identity)[0];
    assert.match(migrated.definition_revision, /^[a-f0-9]{64}$/);
    assert.equal(migrated.enabled, true);
    assert.equal(migrated.enabled_intent, true);
    assert.ok(migrated.cadence_anchor_at);
    assert.ok(migrated.next_run_at);
    assert.equal(migrated.pending_occurrence, null);
    assert.equal(
      migrated.suspension_reason,
      null
    );
    assert.equal(
      migratedService.sessionLoopService.listDueLoops({
        now: migrated.cadence_anchor_at,
      }).length,
      0
    );
    assert.equal(
      readFileSync(lifecyclePath, "utf8").includes(
        "P076_P073_MIGRATION_SECRET"
      ),
      false
    );
  });
});

test("P076 distinct and duplicate creates serialize without lost definitions", async () => {
  await withFixture(async ({ agentFolder, service }) => {
    const identity = {
      agentId: "p076-concurrency-agent",
      agentFolder,
    };
    service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-concurrency-a",
      ...identity,
    });
    service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-concurrency-b",
      ...identity,
    });
    const first = service.createSessionLoopScheduleForGui({
      hostSessionId: "p076-concurrency-a",
      ...identity,
      interval: "1m",
      prompt: "P076_CONCURRENT_ONE",
    });
    const second = service.createSessionLoopScheduleForGui({
      hostSessionId: "p076-concurrency-b",
      ...identity,
      interval: "2m",
      prompt: "P076_CONCURRENT_TWO",
    });
    const duplicate = service.createSessionLoopScheduleForGui({
      hostSessionId: "p076-concurrency-b",
      ...identity,
      interval: "1m",
      prompt: "P076_CONCURRENT_ONE",
    });
    assert.equal(duplicate.status, "already_exists");
    assert.equal(duplicate.duplicate_prevented, true);
    const rows = service.listSessionLoopSchedulesForGui({
      hostSessionId: "p076-concurrency-a",
      ...identity,
    });
    assert.deepEqual(
      new Set(rows.map((row) => row.id)),
      new Set([first.schedule.id, second.schedule.id])
    );

    service.updateSessionLoopScheduleForGui({
      hostSessionId: "p076-concurrency-a",
      ...identity,
      scheduleId: first.schedule.id,
      interval: "3m",
      prompt: "P076_CONCURRENT_EDIT_WINNER",
      enabled: false,
    });
    service.deleteSessionLoopScheduleForGui({
      hostSessionId: "p076-concurrency-b",
      ...identity,
      scheduleId: first.schedule.id,
    });
    assert.throws(
      () =>
        service.updateSessionLoopScheduleForGui({
          hostSessionId: "p076-concurrency-a",
          ...identity,
          scheduleId: first.schedule.id,
          interval: "4m",
          prompt: "P076_CONCURRENT_LATE_EDIT",
          enabled: false,
        }),
      /not found/
    );
  });
});

test("P076 corrupt definitions lifecycle identity and persistence stay typed fail-closed", async () => {
  await withFixture(async ({
    agentFolder,
    configDir,
    clock,
    createService,
    service,
  }) => {
    const identity = {
      hostSessionId: "p076-corruption-session",
      agentId: "p076-corruption-agent",
      agentFolder,
    };
    mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
    const loopsPath = join(agentFolder, ".oysterun", "loops.json");
    writeFileSync(loopsPath, "{not-json\n");
    assert.deepEqual(service.listSessionLoopSchedulesForGui(identity), []);

    writeFileSync(
      loopsPath,
      `${JSON.stringify({ version: 1, loops: [] }, null, 2)}\n`
    );
    assert.deepEqual(service.listSessionLoopSchedulesForGui(identity), []);
    const lifecyclePath = join(configDir, SESSION_LOOP_LIFECYCLE_FILENAME);
    writeFileSync(lifecyclePath, "{not-json\n", { mode: 0o600 });
    assert.throws(
      () => service.listSessionLoopSchedulesForGui(identity),
      (err) => err.code === SESSION_LOOP_RECONCILIATION_ERROR_CODE
    );

    const cleanLifecycleStore = new SessionLoopLifecycleStore({
      configDir,
      clock,
    });
    cleanLifecycleStore.writeSessions([]);
    const identityService = createService();
    identityService.listSessionLoopSchedulesForGui(identity);
    const identityDrift = JSON.parse(readFileSync(lifecyclePath, "utf8"));
    identityDrift.sessions[0].agent_id = "p076-wrong-agent";
    writeFileSync(
      lifecyclePath,
      `${JSON.stringify(identityDrift, null, 2)}\n`,
      { mode: 0o600 }
    );
    assert.throws(
      () => identityService.listSessionLoopSchedulesForGui(identity),
      (err) =>
        err.code === SESSION_LOOP_RECONCILIATION_ERROR_CODE &&
        err.loopReconciliation?.prompt_content_included === false
    );

    cleanLifecycleStore.writeSessions([]);
    const definitionStore = new SessionLoopDefinitionStore({ clock });
    const baselineService = new SessionLoopDefinitionService({
      store: definitionStore,
      lifecycleStore: cleanLifecycleStore,
      clock,
    });
    baselineService.listDefinitionsForGui(identity);
    definitionStore.createDefinition({
      agentFolder,
      intervalToken: "1m",
      commandText: "P076_PERSISTENCE_FAILURE_SECRET",
      source: "p076_persistence_failure_fixture",
    });
    class FailingLifecycleStore extends SessionLoopLifecycleStore {
      writeSessions() {
        throw new Error("controlled lifecycle persistence failure");
      }
    }
    const failingService = new SessionLoopDefinitionService({
      store: definitionStore,
      lifecycleStore: new FailingLifecycleStore({ configDir, clock }),
      clock,
    });
    assert.throws(
      () => failingService.listDefinitionsForGui(identity),
      (err) =>
        err.code === SESSION_LOOP_RECONCILIATION_ERROR_CODE &&
        err.statusCode === 500 &&
        err.loopReconciliation?.prompt_content_included === false
    );
    assert.equal(
      readFileSync(lifecyclePath, "utf8").includes(
        "P076_PERSISTENCE_FAILURE_SECRET"
      ),
      false
    );
  });
});

test("P076 canonical folder mutation guard rejects reentry without losing the outer create", async () => {
  await withFixture(async ({ agentFolder, configDir, clock }) => {
    class ReentrantDefinitionStore extends SessionLoopDefinitionStore {
      createDefinition(options) {
        this.onCreate?.();
        return super.createDefinition(options);
      }
    }
    const definitionStore = new ReentrantDefinitionStore({ clock });
    const lifecycleStore = new SessionLoopLifecycleStore({ configDir, clock });
    const service = new SessionLoopDefinitionService({
      store: definitionStore,
      lifecycleStore,
      clock,
    });
    const identity = {
      hostSessionId: "p076-reentrant-session",
      agentId: "p076-reentrant-agent",
      agentFolder,
    };
    service.listDefinitionsForGui(identity);
    let conflict = null;
    definitionStore.onCreate = () => {
      try {
        service.createDefinitionForGui({
          ...identity,
          interval: "2m",
          prompt: "P076_REENTRANT_INNER",
        });
      } catch (err) {
        conflict = err;
      }
    };
    const outer = service.createDefinitionForGui({
      ...identity,
      interval: "1m",
      prompt: "P076_REENTRANT_OUTER",
    });
    assert.equal(conflict?.code, SESSION_LOOP_RECONCILIATION_ERROR_CODE);
    assert.equal(conflict?.statusCode, 409);
    assert.equal(conflict?.loopReconciliation?.category, "folder_mutation_conflict");
    assert.deepEqual(
      service.listDefinitionsForGui(identity).map((row) => row.id),
      [outer.schedule.id]
    );
  });
});
