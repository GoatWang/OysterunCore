// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SessionLoopDefinitionService,
  SessionLoopDefinitionStore,
  SessionLoopLifecycleStore,
} from "./session-loop-definitions.mjs";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "p271-"));
  const agentFolder = join(root, "agent"),
    configDir = join(root, "host");
  mkdirSync(agentFolder);
  mkdirSync(configDir);
  let time = Date.parse("2026-10-04T00:00:00Z");
  const clock = () => new Date(time);
  const store = new SessionLoopDefinitionStore({ clock }),
    lifecycleStore = new SessionLoopLifecycleStore({ configDir, clock });
  const service = new SessionLoopDefinitionService({
    store,
    lifecycleStore,
    clock,
  });
  const schedulerStore = new SchedulerStore({ configDir, clock });
  const scheduler = new SchedulerService({
    store: schedulerStore,
    sessionLoopService: service,
    clock,
  });
  t.after(() => {
    schedulerStore.close();
    rmSync(root, { recursive: true, force: true });
  });
  const identity = (id = "a") => ({
    hostSessionId: id,
    agentId: "fixture-agent",
    agentFolder,
  });
  const create = () =>
    service.createDefinitionForGui({
      ...identity(),
      interval: "1m",
      prompt: "old",
      enabled: true,
    }).schedule.id;
  const row = (id = "a") => service.listDefinitionsForGui(identity(id))[0];
  return {
    root,
    agentFolder,
    configDir,
    clock,
    store,
    lifecycleStore,
    service,
    scheduler,
    identity,
    create,
    row,
    advance: (ms) => (time += ms),
  };
}
test("P271 valid edits adopt immediately and preserve independent enabled choices", (t) => {
  const f = fixture(t),
    id = f.create();
  f.row("b");
  const updated = f.service.updateDefinitionForGui({
    ...f.identity(),
    scheduleId: id,
    interval: "2m",
    prompt: "new",
  });
  assert.equal(updated.schedule.runnable, true);
  assert.equal(f.row().command_text, "new");
  assert.equal(f.row("b").enabled, false);
  assert.equal(f.row("b").definition_revision, f.row().definition_revision);
  assert.equal(f.row().active_incident, null);
  assert.equal(f.row().next_run_at, "2026-10-04T00:02:00.000Z");
  f.advance(120000);
  assert.equal(f.service.listDueLoops().length, 1);
});
test("P271 old suspended review records adopt latest valid revision without replay", (t) => {
  const f = fixture(t),
    id = f.create();
  const old = f.lifecycleStore.read().sessions[0];
  old.loops[0].status = "suspended";
  old.loops[0].availability_state = "changed_review";
  old.loops[0].suspension_reason = "definition_changed_requires_review";
  old.loops[0].next_run_at = null;
  f.lifecycleStore.replaceSession(old);
  f.store.updateDefinition({
    agentFolder: f.agentFolder,
    loopId: id,
    intervalToken: "2m",
    commandText: "current",
    source: "fixture",
  });
  f.advance(600000);
  const row = f.row();
  assert.equal(row.runnable, true);
  assert.equal(row.active_incident, null);
  assert.equal(row.candidate_definition_revision, null);
  assert.equal(row.next_run_at, "2026-10-04T00:12:00.000Z");
  assert.equal(f.service.listDueLoops().length, 0);
});
test("P271 captured due work and busy retries cannot dispatch an obsolete revision", async (t) => {
  const f = fixture(t),
    id = f.create();
  f.advance(60000);
  const stale = f.service.listDueLoops()[0];
  f.service.recordSkipped({
    ...stale,
    triggeredAt: f.clock().toISOString(),
    reason: "busy",
  });
  f.store.updateDefinition({
    agentFolder: f.agentFolder,
    loopId: id,
    intervalToken: "2m",
    commandText: "latest",
    source: "cli",
  });
  let dispatched = 0;
  const dispatcher = {
    getSessionState: () => ({ available: true, busy: false }),
    dispatchLoopMatrixEvent: async () => {
      dispatched++;
      return { id: "sent", event_id: "event" };
    },
  };
  const result = await f.scheduler.drainSingleSessionLoopDue(stale, {
    now: f.clock().toISOString(),
    dispatcher,
  });
  assert.equal(result.status, "skipped");
  assert.equal(dispatched, 0);
  assert.equal(f.row().command_text, "latest");
  assert.equal(f.row().next_run_at, "2026-10-04T00:03:00.000Z");
  f.advance(120000);
  const current = f.service.listDueLoops()[0];
  await f.scheduler.drainSingleSessionLoopDue(current, {
    now: f.clock().toISOString(),
    dispatcher,
  });
  assert.equal(dispatched, 1);
  await f.scheduler.drainSingleSessionLoopDue(current, {
    now: f.clock().toISOString(),
    dispatcher,
  });
  assert.equal(dispatched, 1);
});
test("P271 GUI disabled edit stays disabled and rapid external revisions use latest fresh cadence", (t) => {
  const f = fixture(t),
    id = f.create();
  f.service.updateDefinitionForGui({
    ...f.identity(),
    scheduleId: id,
    interval: "3m",
    prompt: "disabled",
    enabled: false,
  });
  assert.equal(f.row().enabled, false);
  f.service.updateDefinitionForGui({
    ...f.identity(),
    scheduleId: id,
    enabled: true,
    runtimeOnly: true,
  });
  for (const n of [4, 5])
    f.store.updateDefinition({
      agentFolder: f.agentFolder,
      loopId: id,
      intervalToken: `${n}m`,
      commandText: `revision${n}`,
      source: "cli",
    });
  assert.equal(f.row().command_text, "revision5");
  assert.equal(f.row().next_run_at, "2026-10-04T00:05:00.000Z");
});
test("P271 actual row renderer omits the unwanted panel and retains ordinary controls", () => {
  const source = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/surfaces/loop/LoopSurface.tsx",
      import.meta.url
    ),
    "utf8"
  );
  assert.doesNotMatch(
    source,
    /Definition changed|Use updated definition|Keep disabled|Copy diagnostic|data-loop-action="recover"/
  );
  assert.match(source, /role="switch"/);
  assert.match(source, /aria-label="Loop actions"/);
});
for (const succeeds of [true, false])
  test(`P271 late ${
    succeeds ? "success" : "failure"
  } cannot overwrite a newer pending occurrence`, async (t) => {
    const f = fixture(t),
      id = f.create();
    f.advance(60000);
    const old = f.service.listDueLoops()[0];
    let finish;
    const barrier = new Promise((resolve, reject) => {
      finish = succeeds ? resolve : () => reject(Error("old failure"));
    });
    const dispatcher = {
      getSessionState: () => ({ available: true, busy: false }),
      dispatchLoopMatrixEvent: () => barrier,
    };
    const pending = f.scheduler.drainSingleSessionLoopDue(old, {
      now: f.clock().toISOString(),
      dispatcher,
    });
    f.service.updateDefinitionForGui({
      ...f.identity(),
      scheduleId: id,
      interval: "2m",
      prompt: "replacement",
    });
    f.advance(120000);
    const current = f.service.listDueLoops()[0];
    const occurrence = current.state.pending_occurrence.occurrence_id;
    finish({ id: "old-sent", event_id: "old-event" });
    await pending;
    const row = f.row();
    assert.equal(row.command_text, "replacement");
    assert.equal(row.pending_occurrence.occurrence_id, occurrence);
    assert.equal(row.pending_occurrence.state, "due");
    assert.equal(row.next_run_at, "2026-10-04T00:03:00.000Z");
  });
test("P271 unchanged accepted revision retires historical review and restart preserves enabled intent", (t) => {
  const f = fixture(t);
  f.create();
  const session = f.lifecycleStore.read().sessions[0],
    state = session.loops[0];
  state.status = "suspended";
  state.availability_state = "changed_review";
  state.suspension_reason = "definition_changed_requires_review";
  state.next_run_at = null;
  state.incidents = [
    {
      id: "legacy-review",
      generation: 1,
      reason: "definition_changed_requires_review",
      definition_revision: state.definition_revision,
      candidate_revision: state.definition_revision,
      created_at: f.clock().toISOString(),
      resolved_at: null,
      recovery_options: ["use_updated_definition", "keep_disabled"],
      notification_key: "fixture-review",
    },
  ];
  f.lifecycleStore.replaceSession(session);
  assert.equal(f.row().runnable, true);
  assert.equal(f.row().active_incident, null);
  const snapshot = f.service.snapshotHostRestartRuntimeState();
  f.service.clearRuntimeSession({
    hostSessionId: "a",
    reason: "stop_session_action",
  });
  f.service.restoreHostRestartRuntimeState(snapshot, {
    restartId: "p271",
    restoredSessionIds: ["a"],
    loopRestorePolicy: "restore_enabled_with_fresh_cadence",
  });
  assert.equal(f.row().runnable, true);
  assert.equal(f.service.listDueLoops().length, 0);
});
