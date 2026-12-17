// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import { BrowserRootProjectIndex } from "./browser-root-project-index.mjs";

const root = "/tmp/p072-browser-root";
let projectPaths = ["/tmp/p072-browser-root/alpha/.oysterun"];
const createdWatchers = [];

function scan() {
  return {
    schema: "oysterun.browser_root_project_index.v1",
    root,
    generated_at: new Date().toISOString(),
    diagnostics: [],
    projects: projectPaths.map((oysterunDir, index) => ({
      project_id: `project-${index}`,
      oysterun_dir: oysterunDir,
    })),
  };
}

const index = new BrowserRootProjectIndex({
  resolveRoot: () => root,
  scan,
  watchFn(path) {
    const watcher = {
      path,
      closeCount: 0,
      close() {
        this.closeCount += 1;
      },
      on() {},
    };
    createdWatchers.push(watcher);
    return watcher;
  },
  setIntervalFn() {
    return { unref() {} };
  },
  clearIntervalFn() {},
  logger: { error() {}, warn() {} },
});

index.start();
const initialWatchers = [...index.watchers];
assert.equal(initialWatchers.length, 2);
assert.deepEqual(index.getLifecycleState().last_watcher_reconciliation, {
  desired_count: 2,
  retained_count: 0,
  added_count: 2,
  removed_count: 0,
  failed_count: 0,
  duration_ms:
    index.getLifecycleState().last_watcher_reconciliation.duration_ms,
});

index.refresh({ reason: "fallback_reconciliation", rebuildWatchers: true });
assert.deepEqual(index.watchers, initialWatchers);
assert.equal(
  initialWatchers.every((watcher) => watcher.closeCount === 0),
  true
);
assert.equal(createdWatchers.length, 2);
assert.deepEqual(
  {
    ...index.getLifecycleState().last_watcher_reconciliation,
    duration_ms: 0,
  },
  {
    desired_count: 2,
    retained_count: 2,
    added_count: 0,
    removed_count: 0,
    failed_count: 0,
    duration_ms: 0,
  }
);

projectPaths = [
  "/tmp/p072-browser-root/alpha/.oysterun",
  "/tmp/p072-browser-root/beta/.oysterun",
];
index.refresh({ reason: "watcher", rebuildWatchers: true });
assert.equal(createdWatchers.length, 3);
assert.equal(
  initialWatchers.every((watcher) => watcher.closeCount === 0),
  true
);
assert.deepEqual(
  {
    ...index.getLifecycleState().last_watcher_reconciliation,
    duration_ms: 0,
  },
  {
    desired_count: 3,
    retained_count: 2,
    added_count: 1,
    removed_count: 0,
    failed_count: 0,
    duration_ms: 0,
  }
);

projectPaths = ["/tmp/p072-browser-root/beta/.oysterun"];
index.refresh({ reason: "watcher", rebuildWatchers: true });
const alphaWatcher = createdWatchers.find((watcher) =>
  watcher.path.endsWith("/alpha/.oysterun")
);
const rootWatcher = createdWatchers.find((watcher) => watcher.path === root);
const betaWatcher = createdWatchers.find((watcher) =>
  watcher.path.endsWith("/beta/.oysterun")
);
assert.equal(alphaWatcher.closeCount, 1);
assert.equal(rootWatcher.closeCount, 0);
assert.equal(betaWatcher.closeCount, 0);
assert.deepEqual(
  {
    ...index.getLifecycleState().last_watcher_reconciliation,
    duration_ms: 0,
  },
  {
    desired_count: 2,
    retained_count: 2,
    added_count: 0,
    removed_count: 1,
    failed_count: 0,
    duration_ms: 0,
  }
);
assert.equal(index.getLifecycleState().watcher_reconcile_count, 4);

index.stop();
assert.equal(rootWatcher.closeCount, 1);
assert.equal(betaWatcher.closeCount, 1);

console.log("P072 differential watcher reconciliation checks passed");
