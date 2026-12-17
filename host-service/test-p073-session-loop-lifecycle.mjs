// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
import {
  SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT,
  SESSION_LOOP_LIFECYCLE_FILENAME,
} from "./session-loop-definitions.mjs";

class ControlledDeterministicProvider {
  constructor() {
    this.busy = false;
    this.appendByMessageId = new Map();
    this.dispatchAttempts = [];
    this.loseNextCommittedResponse = false;
  }

  beginBusyTurn() {
    this.busy = true;
  }

  completeTurn() {
    this.busy = false;
  }

  getSessionState() {
    return this.busy
      ? { available: true, busy: true, reason: "controlled_provider_busy" }
      : { available: true, busy: false, reason: null };
  }

  dispatchLoopMatrixEvent(payload) {
    this.dispatchAttempts.push(payload.messageId);
    let eventId = this.appendByMessageId.get(payload.messageId);
    if (!eventId) {
      eventId = `$p073_${this.appendByMessageId.size + 1}`;
      this.appendByMessageId.set(payload.messageId, eventId);
    }
    if (this.loseNextCommittedResponse) {
      this.loseNextCommittedResponse = false;
      throw new Error("controlled response loss after committed append");
    }
    return {
      delivered: true,
      message_id: payload.messageId,
      event_id: eventId,
      matrix_room_id: "!p073-controlled:oysterun.local",
    };
  }
}

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "oysterun-p073-loop-"));
  const configDir = join(root, "host-config");
  const agentFolder = join(root, "agent");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentFolder, { recursive: true });
  let now = "2026-08-02T00:00:00.000Z";
  const clock = () => new Date(now);
  const createService = () => {
    const store = new SchedulerStore({ configDir, clock });
    const service = new SchedulerService({ store, clock, recheckMs: 5000 });
    return { service, store };
  };
  try {
    await run({
      root,
      configDir,
      agentFolder,
      clock,
      createService,
      get now() {
        return now;
      },
      setNow(value) {
        now = value;
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("P073/P254 runtime reload preserves durable intent and fails visibly on lifecycle corruption", async () => {
  await withFixture(async ({ configDir, agentFolder, createService }) => {
    const first = createService();
    const created = first.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-durable",
      agentId: "p073-agent",
      agentFolder,
      interval: "1m",
      prompt: "P073_SECRET_PROMPT must not enter lifecycle authority",
    });
    assert.equal(created.schedule.enabled, false);
    assert.equal(created.schedule.status, "disabled");
    const enabled = first.service.updateSessionLoopScheduleForGui({
      hostSessionId: "p073-session-durable",
      agentId: "p073-agent",
      agentFolder,
      scheduleId: created.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    assert.equal(enabled.schedule.enabled, true);
    assert.equal(enabled.schedule.persisted_enabled_state, true);
    first.store.close();

    const lifecyclePath = join(configDir, SESSION_LOOP_LIFECYCLE_FILENAME);
    const lifecycleText = readFileSync(lifecyclePath, "utf8");
    assert.equal(statSync(lifecyclePath).mode & 0o777, 0o600);
    assert.equal(lifecycleText.includes("P073_SECRET_PROMPT"), false);

    const second = createService();
    const reloaded = second.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-durable",
      agentId: "p073-agent",
      agentFolder,
    });
    assert.equal(reloaded[0].enabled, true);
    assert.equal(reloaded[0].enabled_intent, true);
    assert.equal(reloaded[0].status, "active");
    assert.ok(reloaded[0].cadence_anchor_at);
    assert.ok(reloaded[0].next_run_at);
    assert.equal(reloaded[0].pending_occurrence, null);
    assert.equal(reloaded[0].suspension_reason, null);
    assert.equal(reloaded[0].runtime_state_owner, "host_config_session_loop_lifecycle_json");
    second.store.close();

    writeFileSync(lifecyclePath, "{not-json", { mode: 0o600 });
    chmodSync(lifecyclePath, 0o600);
    const corrupt = createService();
    assert.throws(
      () =>
        corrupt.service.listSessionLoopSchedulesForGui({
          hostSessionId: "p073-session-durable",
          agentId: "p073-agent",
          agentFolder,
        }),
      /lifecycle authority is corrupt/
    );
    corrupt.store.close();
  });
});

test("P073 busy retry is exactly once and legacy Host restart policy remains default off", async () => {
  await withFixture(async (fixture) => {
    const { agentFolder, createService, setNow } = fixture;
    const provider = new ControlledDeterministicProvider();
    const initial = createService();
    const loop = initial.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-retry",
      agentId: "p073-agent",
      agentFolder,
      interval: "1m",
      prompt: "P073_CONTROLLED_EXECUTION",
      enabled: true,
    });
    assert.equal(loop.schedule.next_run_at, "2026-08-02T00:01:00.000Z");

    setNow("2026-08-02T00:05:00.000Z");
    provider.beginBusyTurn();
    const busy = await initial.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(busy.skipped_count, 1);
    assert.equal(busy.runs[0].retry_at, "2026-08-02T00:05:05.000Z");
    const pendingOccurrenceId = busy.runs[0].occurrence_id;
    assert.match(pendingOccurrenceId, /^occ_/);

    setNow("2026-08-02T00:05:05.000Z");
    provider.completeTurn();
    const retried = await initial.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(retried.dispatched_count, 1);
    assert.equal(retried.runs[0].occurrence_id, pendingOccurrenceId);
    assert.equal(retried.runs[0].next_run_at, "2026-08-02T00:06:00.000Z");
    assert.equal(provider.appendByMessageId.size, 1);

    const duplicateTick = await initial.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(duplicateTick.due_count, 0);

    setNow("2026-08-02T00:06:00.000Z");
    provider.beginBusyTurn();
    const secondBusy = await initial.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(secondBusy.skipped_count, 1);
    const cancelledOccurrenceId = secondBusy.runs[0].occurrence_id;
    const restartSnapshot = initial.service.snapshotSessionLoopRestartState();
    initial.store.close();

    const restored = createService();
    const restore = restored.service.restoreSessionLoopRestartState(restartSnapshot, {
      restartId: "p073-supported-restart-default-off",
      restoredAt: "2026-08-02T00:06:05.000Z",
      restoredSessionIds: ["p073-session-retry"],
    });
    assert.equal(restore.restored.length, 0);
    assert.equal(restore.disabled.length, 1);
    assert.equal(restore.default_off, true);
    const rows = restored.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-retry",
      agentId: "p073-agent",
      agentFolder,
    });
    assert.equal(rows[0].enabled, false);
    assert.equal(rows[0].enabled_intent, false);
    assert.equal(rows[0].pending_occurrence, null);
    assert.equal(rows[0].cadence_anchor_at, null);
    assert.equal(rows[0].next_run_at, null);
    assert.equal(rows[0].pending_occurrence, null);
    provider.completeTurn();
    const afterRestart = await restored.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(afterRestart.due_count, 0);
    assert.equal(provider.appendByMessageId.size, 1);

    const reenabled = restored.service.updateSessionLoopScheduleForGui({
      hostSessionId: "p073-session-retry",
      agentId: "p073-agent",
      agentFolder,
      scheduleId: loop.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    assert.equal(reenabled.schedule.next_run_at, "2026-08-02T00:07:00.000Z");
    assert.equal(reenabled.schedule.pending_occurrence, null);
    setNow("2026-08-02T00:07:00.000Z");
    const fresh = await restored.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(fresh.dispatched_count, 1);
    assert.notEqual(fresh.runs[0].occurrence_id, cancelledOccurrenceId);
    assert.equal(provider.appendByMessageId.size, 2);
    restored.store.close();
  });
});

test("P073 legacy Host restart remains default off without replay", async () => {
  await withFixture(async (fixture) => {
    const { agentFolder, createService, setNow } = fixture;
    const provider = new ControlledDeterministicProvider();
    const initial = createService();
    const loop = initial.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-not-restored",
      agentId: "p073-agent",
      agentFolder,
      interval: "1m",
      prompt: "P073_RESTART_SUSPENSION",
      enabled: true,
    });

    setNow("2026-08-02T00:01:00.000Z");
    provider.beginBusyTurn();
    const busy = await initial.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    const occurrenceId = busy.runs[0].occurrence_id;
    const restartSnapshot = initial.service.snapshotSessionLoopRestartState();
    initial.store.close();

    const restarted = createService();
    const restore = restarted.service.restoreSessionLoopRestartState(
      restartSnapshot,
      {
        restartId: "p073-session-restore-failed",
        restoredAt: "2026-08-02T00:01:05.000Z",
        restoredSessionIds: [],
      }
    );
    assert.equal(restore.restored.length, 0);
    assert.equal(restore.disabled.length, 1);
    assert.equal(restore.disabled[0].session_runtime_restored, false);

    const disabled = restarted.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-not-restored",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.equal(disabled.id, loop.schedule.id);
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.enabled_intent, false);
    assert.equal(disabled.status, "disabled");
    assert.equal(disabled.suspension_reason, "legacy_policy_default_off");
    assert.equal(disabled.pending_occurrence, null);
    assert.equal(disabled.cadence_anchor_at, null);
    assert.equal(disabled.next_run_at, null);
    assert.equal(disabled.pending_occurrence, null);

    setNow("2026-08-02T00:02:00.000Z");
    provider.completeTurn();
    const whileStopped = await restarted.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(whileStopped.due_count, 0);

    const resumed = restarted.service.resetSessionLoopRuntimeStateForLifecycle({
      hostSessionId: "p073-session-not-restored",
      agentId: "p073-agent",
      agentFolder,
      reason: "same_session_resume_default_off",
    });
    assert.equal(resumed.disabled_count, 0);
    assert.equal(resumed.idempotent, true);
    const afterResume = await restarted.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(afterResume.due_count, 0);
    assert.equal(provider.appendByMessageId.size, 0);
    restarted.store.close();
  });
});

test("P073 unknown committed outcome retries only inside the uninterrupted live runtime", async () => {
  await withFixture(async (fixture) => {
    const { agentFolder, createService, setNow } = fixture;
    const provider = new ControlledDeterministicProvider();
    const active = createService();
    active.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-unknown-commit",
      agentId: "p073-agent",
      agentFolder,
      interval: "1m",
      prompt: "P073_UNKNOWN_COMMIT",
      enabled: true,
    });
    setNow("2026-08-02T00:01:00.000Z");
    provider.loseNextCommittedResponse = true;
    const unknown = await active.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(unknown.failed_count, 1);
    assert.equal(provider.appendByMessageId.size, 1);
    const failedOccurrenceId = unknown.runs[0].occurrence_id;
    const failedMessageId = provider.dispatchAttempts[0];

    setNow("2026-08-02T00:01:05.000Z");
    const reconciled = await active.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(reconciled.dispatched_count, 1);
    assert.equal(reconciled.runs[0].occurrence_id, failedOccurrenceId);
    assert.equal(provider.dispatchAttempts.at(-1), failedMessageId);
    assert.equal(provider.appendByMessageId.size, 1);
    assert.equal(
      reconciled.runs[0].next_run_at,
      "2026-08-02T00:02:00.000Z"
    );

    setNow("2026-08-02T00:02:00.000Z");
    provider.loseNextCommittedResponse = true;
    const secondUnknown = await active.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(secondUnknown.failed_count, 1);
    const cancelledOccurrenceId = secondUnknown.runs[0].occurrence_id;
    const restartSnapshot = active.service.snapshotSessionLoopRestartState();
    active.store.close();

    const recovered = createService();
    const restore = recovered.service.restoreSessionLoopRestartState(
      restartSnapshot,
      {
        restartId: "p073-unknown-default-off",
        restoredAt: "2026-08-02T00:02:05.000Z",
        restoredSessionIds: ["p073-session-unknown-commit"],
      }
    );
    assert.equal(restore.disabled.length, 1);
    setNow("2026-08-02T00:02:05.000Z");
    const noLifecycleRetry = await recovered.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(noLifecycleRetry.due_count, 0);
    assert.equal(provider.appendByMessageId.size, 2);
    const disabledRow = recovered.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-unknown-commit",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.equal(disabledRow.enabled_intent, false);
    assert.equal(disabledRow.pending_occurrence, null);
    assert.equal(disabledRow.pending_occurrence, null);
    recovered.store.close();
  });
});

test("P073/P254 stop and Resume preserve intent while disable deletion reset and evidence remain truthful", async () => {
  await withFixture(async (fixture) => {
    const { configDir, agentFolder, createService, setNow } = fixture;
    const provider = new ControlledDeterministicProvider();
    const active = createService();
    const created = active.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
      interval: "1m",
      prompt: "P073_BOUNDED_RETRY",
      endAt: "2026-08-02T01:00:00.000Z",
      enabled: true,
    });
    setNow("2026-08-02T00:02:00.000Z");
    provider.beginBusyTurn();
    for (let index = 0; index < 80; index += 1) {
      await active.service.drainDueSchedules({ now: fixture.now, dispatcher: provider });
      const next = new Date(Date.parse(fixture.now) + 5000).toISOString();
      setNow(next);
    }
    const bounded = active.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.ok(bounded.lifecycle_evidence.length <= SESSION_LOOP_LIFECYCLE_EVIDENCE_LIMIT);
    assert.equal(JSON.stringify(bounded.lifecycle_evidence).includes("P073_BOUNDED_RETRY"), false);

    const stopped = active.service.clearSessionLoopRuntimeState({
      hostSessionId: "p073-session-lifecycle",
      reason: "stop_session_action",
    });
    assert.equal(stopped.status, "intent_preserved_runtime_suspended");
    assert.equal(stopped.disabled_count, 0);
    assert.equal(stopped.cancelled_count, 1);
    const stoppedRow = active.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.equal(stoppedRow.enabled, true);
    assert.equal(stoppedRow.enabled_intent, true);
    assert.equal(stoppedRow.status, "active");
    assert.equal(stoppedRow.pending_occurrence, null);
    assert.ok(stoppedRow.cadence_anchor_at);
    assert.ok(stoppedRow.next_run_at);
    assert.equal(active.service.sessionLoopService.listDueLoops({ now: fixture.now }).length, 0);

    const resumed = active.service.resetSessionLoopRuntimeStateForLifecycle({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
      reason: "same_session_resume_default_off",
    });
    assert.equal(resumed.disabled_count, 0);
    assert.equal(resumed.enabled_intent_preserved_count, 1);
    provider.completeTurn();
    const noCatchUp = await active.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: provider,
    });
    assert.equal(noCatchUp.due_count, 0);

    const freshDueAt = new Date(Date.parse(fixture.now) + 60_000).toISOString();
    const reenabled = active.service.updateSessionLoopScheduleForGui({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
      scheduleId: created.schedule.id,
      enabled: true,
      runtimeOnly: true,
    });
    assert.equal(reenabled.schedule.next_run_at, freshDueAt);
    assert.equal(reenabled.schedule.pending_occurrence, null);

    const disabled = active.service.updateSessionLoopScheduleForGui({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
      scheduleId: created.schedule.id,
      enabled: false,
      runtimeOnly: true,
    });
    assert.equal(disabled.schedule.enabled_intent, false);
    active.store.close();

    const afterRestart = createService();
    const disabledAfterRestart = afterRestart.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.equal(disabledAfterRestart.enabled, false);
    assert.equal(disabledAfterRestart.enabled_intent, false);
    assert.equal(afterRestart.service.sessionLoopService.listDueLoops({ now: fixture.now }).length, 0);

    afterRestart.service.deleteSessionLoopScheduleForGui({
      hostSessionId: "p073-session-lifecycle",
      agentId: "p073-agent",
      agentFolder,
      scheduleId: created.schedule.id,
    });
    assert.equal(
      afterRestart.service.listSessionLoopSchedulesForGui({
        hostSessionId: "p073-session-lifecycle",
        agentId: "p073-agent",
        agentFolder,
      }).length,
      0
    );
    const reset = afterRestart.service.cancelAllSessionLoopRuntimeAuthority({
      reason: "intentional_destructive_reset",
      destructiveReset: true,
    });
    assert.equal(reset.destructive_reset, true);
    assert.equal(readFileSync(join(agentFolder, ".oysterun", "loops.json"), "utf8").includes('"loops": []'), true);
    assert.throws(
      () => readFileSync(join(configDir, SESSION_LOOP_LIFECYCLE_FILENAME), "utf8"),
      /ENOENT/
    );
    afterRestart.store.close();
  });
});

test("P073 expiry and uninstall cancellation suppress restart resurrection", async () => {
  await withFixture(async (fixture) => {
    const { agentFolder, createService, setNow } = fixture;
    const active = createService();
    const expiredLoop = active.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-terminal",
      agentId: "p073-agent",
      agentFolder,
      interval: "1m",
      prompt: "P073_EXPIRY",
      endAt: "2026-08-02T00:00:30.000Z",
      enabled: true,
    });
    setNow("2026-08-02T00:01:00.000Z");
    assert.equal(
      active.service.sessionLoopService.listDueLoops({ now: fixture.now }).length,
      0
    );
    const expired = active.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-terminal",
      agentId: "p073-agent",
      agentFolder,
    }).find((row) => row.id === expiredLoop.schedule.id);
    assert.equal(expired.status, "expired");
    assert.equal(expired.enabled_intent, false);

    const uninstallLoop = active.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-terminal",
      agentId: "p073-agent",
      agentFolder,
      interval: "2m",
      prompt: "P073_UNINSTALL",
      enabled: true,
    });
    const cancelled = active.service.cancelAllSessionLoopRuntimeAuthority({
      reason: "product_uninstall",
    });
    assert.ok(cancelled.cancelled_count >= 1);
    active.store.close();

    const reinstalled = createService();
    const rowsAfterInstall = reinstalled.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-terminal",
      agentId: "p073-agent",
      agentFolder,
    });
    const uninstallRow = rowsAfterInstall.find(
      (row) => row.id === uninstallLoop.schedule.id
    );
    assert.equal(uninstallRow.status, "cancelled");
    assert.equal(uninstallRow.enabled, false);
    assert.equal(uninstallRow.enabled_intent, false);
    assert.equal(
      reinstalled.service.sessionLoopService.listDueLoops({ now: fixture.now }).length,
      0
    );
    reinstalled.store.close();
  });
});

test("P073/P254 lifecycle reconstruction during an already-started append commits once without retry", async () => {
  await withFixture(async (fixture) => {
    const { agentFolder, createService, setNow } = fixture;
    const active = createService();
    active.service.createSessionLoopScheduleForGui({
      hostSessionId: "p073-session-concurrent-disable",
      agentId: "p073-agent",
      agentFolder,
      interval: "1m",
      prompt: "P073_DISABLE_DURING_DISPATCH",
      enabled: true,
    });
    setNow("2026-08-02T00:01:00.000Z");
    let releaseDispatch;
    const dispatchBarrier = new Promise((resolve) => {
      releaseDispatch = resolve;
    });
    const drain = active.service.drainDueSchedules({
      now: fixture.now,
      dispatcher: {
        getSessionState() {
          return { available: true, busy: false };
        },
        async dispatchLoopMatrixEvent(payload) {
          await dispatchBarrier;
          return {
            delivered: true,
            message_id: payload.messageId,
            event_id: "$p073_concurrent_disable",
            matrix_room_id: "!p073:oysterun.local",
          };
        },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    const dispatching = active.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-concurrent-disable",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.equal(dispatching.pending_occurrence.state, "dispatching");
    const disabled = active.service.resetSessionLoopRuntimeStateForLifecycle({
      hostSessionId: "p073-session-concurrent-disable",
      agentId: "p073-agent",
      agentFolder,
      reason: "session_restart_default_off",
    });
    assert.equal(disabled.disabled_count, 0);
    const resetRow = active.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-concurrent-disable",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.equal(resetRow.enabled_intent, true);
    assert.equal(resetRow.pending_occurrence, null);
    assert.ok(resetRow.next_run_at);
    releaseDispatch();
    const completed = await drain;
    assert.equal(completed.dispatched_count, 1);
    assert.ok(completed.runs[0].next_run_at);
    const terminal = active.service.listSessionLoopSchedulesForGui({
      hostSessionId: "p073-session-concurrent-disable",
      agentId: "p073-agent",
      agentFolder,
    })[0];
    assert.equal(terminal.enabled, true);
    assert.equal(terminal.enabled_intent, true);
    assert.equal(terminal.pending_occurrence, null);
    assert.ok(terminal.next_run_at);
    assert.equal(terminal.run_count, 1);
    assert.equal(terminal.last_status, "dispatched-after-lifecycle-reconstruction");
    active.store.close();
  });
});

test("P073 Host scheduler binds the constructed Route C Matrix facade", () => {
  const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(serverSource, /\bgetMatrixFacade\s*\(/);
  assert.match(
    serverSource,
    /createSchedulerSessionDispatcher\(\s*sessionManager,\s*\{[\s\S]*?matrixFacade:\s*routeCMatrixFacade[\s\S]*?\}\s*\)/
  );
  assert.match(
    serverSource,
    /typeof matrixFacade\.deliverLoopExecutionFromScheduler !== "function"/
  );
  assert.match(
    serverSource,
    /restoredSessionIds:\s*sessionRestore\.restored\.map\(\s*\(entry\) => entry\.session_id\s*\)/
  );
  assert.doesNotMatch(serverSource, /resumeSessionLoopRuntimeState/);
  assert.match(
    serverSource,
    /resetSessionLoopRuntimeStateForLifecycle\(\{[\s\S]*?reason:\s*"session_restart_default_off"[\s\S]*?\}\)[\s\S]*?sessionManager\.restartSession\(/
  );
  assert.match(
    serverSource,
    /resetSessionLoopRuntimeStateForLifecycle\(\{[\s\S]*?reason:\s*"same_session_resume_default_off"/
  );
});
