// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserRootProjectIndex } from "./browser-root-project-index.mjs";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";

const SOURCE_TIMEZONE = "Asia/Taipei";
const HOST_TIMEZONE = "UTC";
const FIXED_NOW = "2026-07-22T00:00:00.000Z";

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function setupSnapshot(provider) {
  return provider === "claude"
    ? {
        provider,
        model: "sonnet",
        permission_mode: "bypassPermissions",
      }
    : {
        provider,
        model: "gpt-5.5",
        reasoning_effort: "high",
        approval_policy: "never",
      };
}

function portableSchedule({ id, provider, rule, enabled = true }) {
  const snapshot = setupSnapshot(provider);
  return {
    id,
    agent_id: "portable-agent",
    command_text: `run ${id}`,
    enabled,
    status: enabled ? "active" : "paused",
    next_run_at:
      rule.type === "once" ? rule.at : "2026-07-22T03:30:00.000Z",
    timezone: SOURCE_TIMEZONE,
    schedule_rule: { ...rule, timezone: SOURCE_TIMEZONE },
    setup_snapshot: snapshot,
    metadata: {
      timezone: SOURCE_TIMEZONE,
      schedule_rule: { ...rule, timezone: SOURCE_TIMEZONE },
      target_binding: {
        kind: "setup_snapshot",
        agent_id: "portable-agent",
        setup_snapshot: snapshot,
      },
    },
    created_at: "2026-07-20T00:00:00.000Z",
    updated_at: "2026-07-20T00:00:00.000Z",
  };
}

function portablePayload() {
  return {
    version: 1,
    schedulers: [
      portableSchedule({
        id: "daily-codex",
        provider: "codex",
        rule: { type: "daily", time: "11:30" },
      }),
      portableSchedule({
        id: "weekly-claude",
        provider: "claude",
        rule: { type: "weekly", time: "09:15", weekdays: [1, 5] },
      }),
      portableSchedule({
        id: "monthly-codex",
        provider: "codex",
        enabled: false,
        rule: { type: "monthly", time: "18:45", day_of_month: 12 },
      }),
      portableSchedule({
        id: "once-claude",
        provider: "claude",
        rule: { type: "once", at: "2026-08-01T04:05:06.000Z" },
      }),
    ],
  };
}

function createPortableAgent(folder, payload = portablePayload()) {
  writeJson(join(folder, ".oysterun", "config.json"), {});
  writeJson(join(folder, ".oysterun", "schedulers.json"), payload);
}

function readPortableAgent(folder) {
  return JSON.parse(
    readFileSync(join(folder, ".oysterun", "schedulers.json"), "utf8")
  );
}

function assertNormalized(folder, before, message) {
  const after = readPortableAgent(folder);
  assert.equal(after.schedulers.length, before.schedulers.length, message);
  for (let index = 0; index < after.schedulers.length; index += 1) {
    const previous = before.schedulers[index];
    const current = after.schedulers[index];
    assert.equal(current.id, previous.id, message);
    assert.equal(current.command_text, previous.command_text, message);
    assert.equal(current.enabled, previous.enabled, message);
    assert.deepEqual(current.setup_snapshot, previous.setup_snapshot, message);
    assert.equal(current.timezone, HOST_TIMEZONE, message);
    assert.equal(current.schedule_rule.timezone, HOST_TIMEZONE, message);
    assert.equal(current.metadata.timezone, HOST_TIMEZONE, message);
    assert.equal(current.metadata.schedule_rule.timezone, HOST_TIMEZONE, message);
    assert.equal(current.schedule_rule.time, previous.schedule_rule.time, message);
    assert.deepEqual(
      current.schedule_rule.weekdays,
      previous.schedule_rule.weekdays,
      message
    );
    assert.equal(
      current.schedule_rule.day_of_month,
      previous.schedule_rule.day_of_month,
      message
    );
    assert.equal(current.schedule_rule.at, previous.schedule_rule.at, message);
    if (previous.schedule_rule.type === "once") {
      assert.equal(current.next_run_at, previous.next_run_at, message);
    }
  }
  return after;
}

function createHarness(browserRoot, configDir) {
  const watchers = [];
  const timeouts = [];
  const intervals = [];
  const errors = [];
  const index = new BrowserRootProjectIndex({
    resolveRoot: () => browserRoot,
    watchFn: (path, callback) => {
      const watcher = {
        path,
        callback,
        closed: false,
        close() {
          this.closed = true;
        },
        on() {},
      };
      watchers.push(watcher);
      return watcher;
    },
    setTimeoutFn: (callback, ms) => {
      const timer = { callback, ms, cancelled: false, fired: false, unref() {} };
      timeouts.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer) => {
      timer.cancelled = true;
    },
    setIntervalFn: (callback, ms) => {
      const timer = { callback, ms, cancelled: false, unref() {} };
      intervals.push(timer);
      return timer;
    },
    clearIntervalFn: (timer) => {
      timer.cancelled = true;
    },
    logger: {
      error(...args) {
        errors.push(args);
      },
      warn() {},
    },
  });
  const scheduler = new SchedulerService({
    store: new SchedulerStore({ configDir, clock: () => new Date(FIXED_NOW) }),
    clock: () => new Date(FIXED_NOW),
    getBrowserRootProjects: () =>
      index
        .listProjects({ includeConflicts: false })
        .filter((project) => project.markers?.schedulers?.present === true)
        .map((project) => ({
          project_id: project.project_id,
          agent_folder: project.agent_folder,
        })),
    getProjectIndexGeneration: () => index.getLifecycleState().generation,
  });
  const reconciliations = [];
  index.subscribeToRefresh((snapshot) => {
    reconciliations.push(
      scheduler.reconcileBrowserRootPortableSchedulesForGeneration({
        generation: snapshot.generation,
        refreshReason: snapshot.refresh_reason,
        hostTimezone: HOST_TIMEZONE,
      })
    );
  });
  const runPendingDebounce = () => {
    const timer = [...timeouts]
      .reverse()
      .find((entry) => !entry.cancelled && !entry.fired);
    assert.ok(timer, "expected a pending Browser Root debounce timer");
    timer.fired = true;
    timer.callback();
  };
  const activeWatcher = (path) => {
    const realPath = realpathSync(path);
    const watcher = [...watchers]
      .reverse()
      .find((entry) => !entry.closed && realpathSync(entry.path) === realPath);
    assert.ok(watcher, `expected active watcher for ${path}`);
    return watcher;
  };
  return {
    index,
    scheduler,
    reconciliations,
    errors,
    intervals,
    runPendingDebounce,
    activeWatcher,
  };
}

const workspace = mkdtempSync(join(tmpdir(), "oysterun-p031-reconcile-"));
try {
  const browserRoot = join(workspace, "BrowserRoot");
  const configDir = join(workspace, "host-config");
  mkdirSync(browserRoot, { recursive: true });

  const startupFolder = join(browserRoot, "startup-agent");
  const startupBefore = portablePayload();
  createPortableAgent(startupFolder, startupBefore);

  const harness = createHarness(browserRoot, configDir);
  harness.index.start();
  assert.deepEqual(harness.errors, []);
  assertNormalized(
    startupFolder,
    startupBefore,
    "startup reconciliation must preserve schedule semantics"
  );
  assert.equal(harness.reconciliations.at(-1).timezone_correction_count, 4);
  assert.equal(harness.reconciliations.at(-1).project_index_refresh_reason, "startup");

  const sourceRepo = join(workspace, "source-repo");
  createPortableAgent(sourceRepo);
  execFileSync("git", ["init", "--initial-branch=main", sourceRepo]);
  execFileSync("git", ["-C", sourceRepo, "config", "user.email", "p031@example.test"]);
  execFileSync("git", ["-C", sourceRepo, "config", "user.name", "P031 Test"]);
  execFileSync("git", ["-C", sourceRepo, "add", "."]);
  execFileSync("git", ["-C", sourceRepo, "commit", "-m", "portable agent"]);
  const clonedFolder = join(browserRoot, "cloned-agent");
  const clonedBefore = portablePayload();
  execFileSync("git", [
    "clone",
    "--depth",
    "1",
    pathToFileURL(sourceRepo).href,
    clonedFolder,
  ]);
  harness.activeWatcher(browserRoot).callback();
  harness.runPendingDebounce();
  assert.deepEqual(harness.errors, []);
  assertNormalized(
    clonedFolder,
    clonedBefore,
    "git clone watcher reconciliation must preserve schedule semantics"
  );
  assert.equal(harness.reconciliations.at(-1).timezone_correction_count, 4);
  assert.equal(harness.reconciliations.at(-1).project_index_refresh_reason, "watcher");

  const copiedFolder = join(browserRoot, "copied-agent");
  const copiedBefore = portablePayload();
  cpSync(sourceRepo, copiedFolder, {
    recursive: true,
    filter: (source) => !source.includes(`${join(sourceRepo, ".git")}`),
  });
  harness.activeWatcher(browserRoot).callback();
  harness.runPendingDebounce();
  assert.deepEqual(harness.errors, []);
  assertNormalized(
    copiedFolder,
    copiedBefore,
    "filesystem copy watcher reconciliation must preserve schedule semantics"
  );

  const editedBefore = readPortableAgent(clonedFolder);
  for (const schedule of editedBefore.schedulers) {
    schedule.timezone = "America/New_York";
    schedule.schedule_rule.timezone = "America/New_York";
    schedule.metadata.timezone = "America/New_York";
    schedule.metadata.schedule_rule.timezone = "America/New_York";
  }
  writeJson(join(clonedFolder, ".oysterun", "schedulers.json"), editedBefore);
  harness.activeWatcher(join(clonedFolder, ".oysterun")).callback();
  harness.runPendingDebounce();
  assert.deepEqual(harness.errors, []);
  assertNormalized(
    clonedFolder,
    editedBefore,
    "manual scheduler edit reconciliation must preserve schedule semantics"
  );

  const fallbackFolder = join(browserRoot, "fallback-agent");
  const fallbackBefore = portablePayload();
  createPortableAgent(fallbackFolder, fallbackBefore);
  assert.equal(harness.intervals.length, 1);
  harness.intervals[0].callback();
  harness.runPendingDebounce();
  assert.deepEqual(harness.errors, []);
  assertNormalized(
    fallbackFolder,
    fallbackBefore,
    "fallback reconciliation must preserve schedule semantics"
  );
  assert.equal(
    harness.reconciliations.at(-1).project_index_refresh_reason,
    "fallback_reconciliation"
  );

  const explicitSnapshot = harness.index.refresh({
    reason: "scheduler_owner_refresh",
    rebuildWatchers: true,
  });
  const explicitBytes = readFileSync(
    join(clonedFolder, ".oysterun", "schedulers.json"),
    "utf8"
  );
  const explicitResult =
    harness.scheduler.reconcileBrowserRootPortableSchedulesForGeneration({
      generation: explicitSnapshot.generation,
      refreshReason: explicitSnapshot.refresh_reason,
      hostTimezone: HOST_TIMEZONE,
    });
  assert.equal(explicitResult.reconciliation_performed, false);
  assert.equal(explicitResult.reconciliation_reused, true);
  assert.equal(explicitResult.timezone_correction_count, 0);
  assert.equal(
    readFileSync(join(clonedFolder, ".oysterun", "schedulers.json"), "utf8"),
    explicitBytes
  );

  const stableGeneration = harness.index.getLifecycleState().generation;
  harness.activeWatcher(join(clonedFolder, ".oysterun")).callback();
  harness.runPendingDebounce();
  assert.deepEqual(harness.errors, []);
  assert.equal(harness.index.getLifecycleState().generation, stableGeneration + 1);
  assert.equal(harness.reconciliations.at(-1).timezone_correction_count, 0);
  assert.equal(
    readFileSync(join(clonedFolder, ".oysterun", "schedulers.json"), "utf8"),
    explicitBytes,
    "normalization-triggered watcher generation must settle without another write"
  );
  const retainedCorrection =
    harness.scheduler.getBrowserRootTimezoneReconciliationState();
  assert.equal(retainedCorrection.timezone_correction_count, 4);
  assert.equal(retainedCorrection.retained_correction, true);
  assert.equal(
    retainedCorrection.latest_project_index_generation,
    harness.index.getLifecycleState().generation
  );
  const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(serverSource, /browserRootProjectIndex\.subscribeToRefresh/);
  assert.match(
    serverSource,
    /schedulerService\.reconcileBrowserRootPortableSchedulesForGeneration/
  );
  assert.match(serverSource, /timezone_reconciliation:/);
  harness.index.stop();
  harness.scheduler.close();
  console.log("p031-scheduler-browser-root-reconciliation: ok");
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
