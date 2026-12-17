import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P828 (Owner 2026-12-16): Prune expired (>= 60 min) non-live restore_failed
// entries from desired-open-sessions.json and desiredOpenRestoreOutcomes.
// Single condition A only (do NOT clear < 60m on restart); protect pending,
// live, P450 single auto-reconnect, and session-history.json.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "oysterun-p828-prune-"));
const configDir = join(root, "config");
const agentFolder = join(root, "agents", "workspace");
mkdirSync(configDir, { recursive: true });
mkdirSync(agentFolder, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
test.after(() => rmSync(root, { recursive: true, force: true }));

const {
  DESIRED_OPEN_RESTORE_FAILED_PRUNE_INTERVAL_MS,
  DESIRED_OPEN_RESTORE_FAILED_TTL_MS,
  DesiredOpenSessionStateOwner,
  isDesiredOpenRestoreFailureExpired,
} = await import("./desired-open-session-state.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { reattachConsumedRestartSessions } = await import(
  "./restart-reattach-candidates.mjs"
);
const { getSessionHistory, upsertSessionRecord } = await import(
  "./session-history.mjs"
);

function makeRecord(overrides = {}) {
  const id = overrides.session_id || "s-default";
  return {
    session_id: id,
    session_name: overrides.session_name || id,
    agent_id: overrides.agent_id || `${id}-agent`,
    agent_folder: overrides.agent_folder || agentFolder,
    provider: overrides.provider || "codex",
    started_at: "2026-12-01T00:00:00.000Z",
    last_active_at: "2026-12-01T00:05:00.000Z",
    runtime_capabilities: {},
    ...overrides,
  };
}

function createHarness(stackName, { clock, ttlMs } = {}) {
  const stackDir = join(root, stackName);
  mkdirSync(stackDir, { recursive: true });
  const store = new DesiredOpenSessionStateOwner({
    configDir: stackDir,
    stackName,
    clock: clock || (() => new Date()),
  });
  const manager = new SessionManager({
    userLoginShellPath: readyUserLoginShellPath(),
    desiredOpenStateOwner: store,
    desiredOpenClock: clock || (() => Date.now()),
    ...(ttlMs !== undefined ? { desiredOpenRestoreFailedTtlMs: ttlMs } : {}),
  });
  return { stackDir, store, manager };
}

test("P828 constants define 60-minute TTL and 10-minute periodic interval", () => {
  assert.equal(DESIRED_OPEN_RESTORE_FAILED_TTL_MS, 60 * 60 * 1000);
  assert.equal(DESIRED_OPEN_RESTORE_FAILED_PRUNE_INTERVAL_MS, 10 * 60 * 1000);
});

test("Case 1: <60 min failed entry stays retained across lazy reads and immediate Host restart without resetting restore_failed_at", () => {
  const t0 = Date.parse("2026-12-16T10:00:00.000Z");
  let nowMs = t0;
  const clock = () => nowMs;
  const { store, manager } = createHarness("p828-case1", { clock });

  store.upsert(makeRecord({ session_id: "fail-recent" }));
  manager.desiredOpenRestoreOutcomes.set("fail-recent", {
    session_id: "fail-recent",
    state: "restoring",
    reason: null,
  });
  const finalized = manager.finalizeDesiredOpenRestoreFailure("fail-recent", {
    reason: "provider_resume_metadata_missing",
  });
  const originalFailedAt = new Date(t0).toISOString();
  assert.equal(finalized.restore_failed_at, originalFailedAt);

  // At 59m 59.999s, still retained.
  nowMs = t0 + DESIRED_OPEN_RESTORE_FAILED_TTL_MS - 1;
  const beforeExpiry = manager.getDesiredOpenRestoreStatus();
  assert.equal(beforeExpiry.valid, true);
  assert.equal(beforeExpiry.sessions.length, 1);
  assert.equal(beforeExpiry.sessions[0].session_id, "fail-recent");
  assert.equal(beforeExpiry.sessions[0].state, "failed");
  assert.equal(beforeExpiry.sessions[0].reason, "provider_resume_metadata_missing");
  assert.equal(beforeExpiry.sessions[0].restore_failed_at, originalFailedAt);

  // Simulate immediate Host restart at t0 + 20m (condition B MUST NOT clear <60m entries
  // and boot restore MUST NOT overwrite original restore_failed_at).
  nowMs = t0 + 20 * 60 * 1000;
  const restarted = createHarness("p828-case1", { clock });
  const bootResult = restarted.manager.restoreDesiredOpenSessions({
    reconciliationId: "boot-after-20m",
  });
  assert.deepEqual(bootResult.restored, []);
  const afterRestart = restarted.manager.getDesiredOpenRestoreStatus();
  assert.equal(afterRestart.sessions.length, 1);
  assert.equal(afterRestart.sessions[0].session_id, "fail-recent");
  assert.equal(afterRestart.sessions[0].state, "failed");
  assert.equal(afterRestart.sessions[0].reason, "provider_resume_metadata_missing");
  assert.equal(afterRestart.sessions[0].restore_failed_at, originalFailedAt);
  assert.equal(
    restarted.store.read().state.sessions[0].restore_failed_at,
    originalFailedAt
  );
});

test("Case 2: >=60 min failed entry is pruned lazily on read, at startup before reconciliation, and by periodic background timer", async () => {
  const t0 = Date.parse("2026-12-16T10:00:00.000Z");
  let nowMs = t0;
  const clock = () => nowMs;

  // 2a. Lazy prune inside getDesiredOpenRestoreStatus at exact 60m boundary
  const lazy = createHarness("p828-case2-lazy", { clock });
  lazy.store.upsert(
    makeRecord({
      session_id: "fail-expire",
      restore_failed_reason: "provider_runtime_restore_failed",
      restore_failed_at: new Date(t0).toISOString(),
    })
  );
  lazy.manager.desiredOpenRestoreOutcomes.set("fail-expire", {
    session_id: "fail-expire",
    state: "failed",
    reason: "provider_runtime_restore_failed",
    restore_failed_at: new Date(t0).toISOString(),
  });
  nowMs = t0 + DESIRED_OPEN_RESTORE_FAILED_TTL_MS;
  const status = lazy.manager.getDesiredOpenRestoreStatus();
  assert.equal(status.valid, true);
  assert.deepEqual(status.sessions, []);
  assert.deepEqual(lazy.store.read().state.sessions, []);
  assert.equal(lazy.manager.getDesiredOpenRestoreOutcome("fail-expire"), null);

  // 2b. Startup prune before reconciliation removes offline >60m stale failures
  nowMs = t0 + 3 * 60 * 60 * 1000;
  const boot = createHarness("p828-case2-boot", { clock });
  boot.store.upsert(
    makeRecord({
      session_id: "stale-offline-failure",
      restore_failed_reason: "restore_timeout",
      restore_failed_at: new Date(t0).toISOString(),
    })
  );
  const bootResult = boot.manager.restoreDesiredOpenSessions({
    reconciliationId: "boot-after-3h",
  });
  assert.deepEqual(bootResult.restored, []);
  assert.deepEqual(boot.store.read().state.sessions, []);
  assert.equal(boot.manager.getDesiredOpenRestoreOutcome("stale-offline-failure"), null);

  // 2c. Periodic background prune timer removes expired entry without any status read
  nowMs = t0;
  const periodic = createHarness("p828-case2-timer", { clock });
  periodic.store.upsert(
    makeRecord({
      session_id: "fail-periodic",
      restore_failed_reason: "provider_runtime_exited_suspected_out_of_memory",
      restore_failed_at: new Date(t0).toISOString(),
    })
  );
  periodic.manager.startDesiredOpenRestoreFailurePruneTimer({ intervalMs: 20 });
  nowMs = t0 + DESIRED_OPEN_RESTORE_FAILED_TTL_MS + 1000;
  for (let i = 0; i < 25; i++) {
    if (periodic.store.read().state.sessions.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(periodic.store.read().state.sessions, []);
  await periodic.manager.stopAll();
  assert.equal(periodic.manager._desiredOpenRestoreFailurePruneTimer, null);
});

test("Case 3: pending entries (even days old) and live sessions are never pruned; telegram ownership preserved", () => {
  const t0 = Date.parse("2026-12-16T10:00:00.000Z");
  const fiveDaysLater = t0 + 5 * 24 * 60 * 60 * 1000;
  let nowMs = fiveDaysLater;
  const { store, manager } = createHarness("p828-case3", { clock: () => nowMs });

  store.upsert(
    makeRecord({
      session_id: "pending-5-days-old",
      started_at: new Date(t0).toISOString(),
      last_active_at: new Date(t0).toISOString(),
    })
  );
  store.upsert(
    makeRecord({
      session_id: "live-session",
      restore_failed_reason: "stale_reason",
      restore_failed_at: new Date(t0).toISOString(),
    })
  );
  store.upsert(
    makeRecord({
      session_id: "expired-failed",
      restore_failed_reason: "provider_runtime_restore_failed",
      restore_failed_at: new Date(t0).toISOString(),
    })
  );
  store.setTelegramOwnership(
    {
      schema: "oysterun_telegram_ownership_v1",
      owners: [
        {
          session_id: "pending-5-days-old",
          ownership_status: "claimed",
          ownership_kind: "session",
          adapter_kind: "telegram",
        },
      ],
    },
    "pending-5-days-old"
  );

  // Mark live-session as alive in SessionManager
  manager.sessions.set("live-session", { id: "live-session", alive: true, _ready: true });

  const status = manager.getDesiredOpenRestoreStatus();
  const remainingIds = status.sessions.map((entry) => entry.session_id).sort();
  assert.deepEqual(remainingIds, ["live-session", "pending-5-days-old"]);
  const fileState = store.read().state;
  assert.deepEqual(
    fileState.sessions.map((entry) => entry.session_id).sort(),
    ["live-session", "pending-5-days-old"]
  );
  assert.equal(fileState.telegram?.owners?.length, 1);
  assert.equal(fileState.telegram.owners[0].session_id, "pending-5-days-old");

  // Second prune with nothing expired does not rewrite the file unnecessarily
  const updatedAtBefore = fileState.updated_at;
  nowMs = fiveDaysLater + 5000;
  const second = manager.pruneExpiredDesiredOpenRestoreFailures();
  assert.deepEqual(second.pruned_session_ids, []);
  assert.equal(store.read().state.updated_at, updatedAtBefore);
});

test("Case 4: legacy failed entries missing or having invalid restore_failed_at are pruned cleanly; corrupt JSON fails safe", () => {
  const nowMs = Date.parse("2026-12-16T12:00:00.000Z");
  const { store, manager } = createHarness("p828-case4", { clock: () => nowMs });

  store.upsert(
    makeRecord({
      session_id: "legacy-no-timestamp",
      restore_failed_reason: "provider_resume_metadata_missing",
    })
  );
  store.upsert(
    makeRecord({
      session_id: "legacy-invalid-timestamp",
      restore_failed_reason: "provider_runtime_restore_failed",
      restore_failed_at: "not-a-valid-iso-date",
    })
  );
  store.upsert(
    makeRecord({
      session_id: "valid-recent-failure",
      restore_failed_reason: "restore_timeout",
      restore_failed_at: new Date(nowMs - 10 * 60 * 1000).toISOString(),
    })
  );
  store.upsert(makeRecord({ session_id: "pending-keep" }));

  assert.equal(
    isDesiredOpenRestoreFailureExpired({ restore_failed_reason: "x" }, { nowMs }),
    true
  );
  assert.equal(
    isDesiredOpenRestoreFailureExpired(
      { restore_failed_reason: "x", restore_failed_at: "bogus" },
      { nowMs }
    ),
    true
  );
  assert.equal(
    isDesiredOpenRestoreFailureExpired({ session_id: "pending-only" }, { nowMs }),
    false
  );

  const status = manager.getDesiredOpenRestoreStatus();
  assert.deepEqual(
    status.sessions.map((entry) => entry.session_id).sort(),
    ["pending-keep", "valid-recent-failure"]
  );
  assert.deepEqual(
    store.read().state.sessions.map((entry) => entry.session_id).sort(),
    ["pending-keep", "valid-recent-failure"]
  );

  // Corrupt JSON fails safe without throwing or overwriting
  const corrupt = createHarness("p828-case4-corrupt", { clock: () => nowMs });
  writeFileSync(corrupt.store.path, "{corrupt json", "utf8");
  const pruneResult = corrupt.manager.pruneExpiredDesiredOpenRestoreFailures();
  assert.equal(pruneResult.valid, false);
  assert.equal(pruneResult.status, "corrupt_json");
  assert.equal(readFileSync(corrupt.store.path, "utf8"), "{corrupt json");
});

test("Case 5: History stays intact after pruning, P450 single auto-reconnect is protected and resets TTL from final failure, and server.mjs wires startup + periodic triggers", async () => {
  const t0 = Date.parse("2026-12-16T10:00:00.000Z");
  let nowMs = t0;
  const clock = () => nowMs;
  const { store, manager } = createHarness("p828-case5", { clock });

  // 5a. Persist to both session-history.json and desired-open-sessions.json
  const expiredId = "p828-history-kept";
  const historyEntry = {
    session_id: expiredId,
    session_name: "History Preserved",
    agent_id: "agent-history",
    agent_folder: agentFolder,
    provider: "codex",
    status: "stopped",
    restore_failed_reason: "provider_resume_metadata_missing",
    restore_failed_at: new Date(t0).toISOString(),
  };
  upsertSessionRecord(expiredId, historyEntry, () => historyEntry);
  store.upsert(
    makeRecord({
      session_id: expiredId,
      restore_failed_reason: "provider_resume_metadata_missing",
      restore_failed_at: new Date(t0).toISOString(),
    })
  );

  nowMs = t0 + DESIRED_OPEN_RESTORE_FAILED_TTL_MS + 1000;
  assert.deepEqual(manager.getDesiredOpenRestoreStatus().sessions, []);
  assert.deepEqual(store.read().state.sessions, []);
  const historyRow = getSessionHistory().find((row) => row.session_id === expiredId);
  assert.ok(historyRow, "session-history.json record must remain intact after desired-open prune");
  assert.equal(historyRow.restore_failed_reason, "provider_resume_metadata_missing");

  // 5b. P450 single auto-reconnect protection: candidate is not pruned while P450 retry is in flight,
  // and 60-minute TTL counts from the final restore_failed_at after P450 retry finishes.
  const p450Id = "p828-p450-retry";
  nowMs = t0;
  store.upsert(
    makeRecord({
      session_id: p450Id,
      restore_failed_reason: "provider_runtime_exited",
      restore_failed_at: new Date(t0 - 2 * 60 * 60 * 1000).toISOString(),
    })
  );
  manager.desiredOpenRestoreOutcomes.set(p450Id, {
    session_id: p450Id,
    state: "failed",
    reason: "provider_runtime_exited",
    restore_failed_at: new Date(t0 - 2 * 60 * 60 * 1000).toISOString(),
  });

  const retryFinishTime = t0 + 5 * 60 * 1000;
  const result = await reattachConsumedRestartSessions({
    state: {
      runtime_snapshot: {
        sessions: [
          {
            session_id: p450Id,
            session_name: "P450 Retry",
            provider: "codex",
            alive_before_restart: true,
            ready_before_restart: true,
          },
        ],
      },
      restore_result: { session_restore: { failed: [] } },
    },
    sessionManager: manager,
    getSessionHistory: () => [],
    totalMs: 1000,
    clock: { now: () => 0, sleep: async () => {} },
    record: () => {},
    restore: async (candidates) => {
      assert.equal(candidates.length, 1);
      // Even if a lazy/periodic prune fires mid-retry, the candidate is protected!
      const midPrune = manager.pruneExpiredDesiredOpenRestoreFailures({
        now: t0 + 10 * 60 * 60 * 1000,
      });
      assert.ok(!midPrune.pruned_session_ids.includes(p450Id));
      nowMs = retryFinishTime;
      return {
        restored: [],
        skipped: [],
        failed: [{ session_id: p450Id, reason: "provider_runtime_restore_failed" }],
      };
    },
  });
  assert.equal(result.still_failed.length, 1);

  // Final failure timestamp must be retryFinishTime -> kept at +59m, pruned at +60m.
  const savedAfterP450 = store.read().state.sessions.find((row) => row.session_id === p450Id);
  assert.equal(savedAfterP450?.restore_failed_at, new Date(retryFinishTime).toISOString());

  nowMs = retryFinishTime + 59 * 60 * 1000;
  assert.equal(manager.getDesiredOpenRestoreStatus().sessions.length, 1);

  nowMs = retryFinishTime + DESIRED_OPEN_RESTORE_FAILED_TTL_MS;
  assert.deepEqual(manager.getDesiredOpenRestoreStatus().sessions, []);
  assert.deepEqual(store.read().state.sessions, []);

  // 5c. server.mjs wires both startup prune triggers and the periodic prune timer
  const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(
    serverSource,
    /async function executeDesiredOpenReconciliation\([\s\S]{0,400}sessionManager\.pruneExpiredDesiredOpenRestoreFailures\(\);/
  );
  assert.match(
    serverSource,
    /async function reconcileHostRestartRestoreOnBoot\(\)\s*\{[\s\S]{0,250}sessionManager\.pruneExpiredDesiredOpenRestoreFailures\(\);/
  );
  assert.match(serverSource, /sessionManager\.startDesiredOpenRestoreFailurePruneTimer\(\);/);
});
