// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BROWSER_ROOT_PROJECT_RECONCILE_MS,
  BROWSER_ROOT_PROJECT_WATCH_DEBOUNCE_MS,
  BrowserRootProjectIndex,
  deriveBrowserRootProjectId,
  removeObsoleteAgentRegistry,
  scanBrowserRootProjects,
} from "./browser-root-project-index.mjs";

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const root = mkdtempSync(join(tmpdir(), "oysterun-browser-root-index-"));
try {
  assert.equal(deriveBrowserRootProjectId("My Agent"), "my-agent");
  assert.equal(deriveBrowserRootProjectId("!!!"), "agent");

  const obsoleteConfigDir = join(root, "obsolete-config");
  mkdirSync(obsoleteConfigDir);
  const obsoleteRegistryPath = join(obsoleteConfigDir, "agent-registry.json");
  writeJson(obsoleteRegistryPath, { ignored: true });
  assert.deepEqual(removeObsoleteAgentRegistry(obsoleteConfigDir), {
    path: obsoleteRegistryPath,
    removed: true,
  });
  assert.equal(existsSync(obsoleteRegistryPath), false);

  const ready = join(root, "Ready Project");
  mkdirSync(join(ready, ".oysterun", "site"), { recursive: true });
  writeJson(join(ready, ".oysterun", "config.json"), {
    project_id: "wrong-project-id",
    agent_id: "wrong-agent-id",
    agent_folder: "/wrong/folder",
    cwd: "/wrong/cwd",
    session_id: "wrong-session-id",
    session_name: "wrong-session-name",
    web: { enabled: true, root: ".oysterun/site", access: "owner_only" },
  });
  writeJson(join(ready, ".oysterun", "schedulers.json"), {
    version: 1,
    schedulers: [],
  });
  writeFileSync(join(ready, ".oysterun", "site", "index.html"), "ready\n");

  mkdirSync(join(root, "Ignored", "nested", ".oysterun"), { recursive: true });
  mkdirSync(join(root, "No Config"), { recursive: true });
  mkdirSync(join(root, "Nested", "No Config"), { recursive: true });
  const invalid = join(root, "Invalid Project");
  mkdirSync(join(invalid, ".oysterun"), { recursive: true });
  writeFileSync(join(invalid, ".oysterun", "config.json"), "{\n");

  const outside = mkdtempSync(join(tmpdir(), "oysterun-browser-root-outside-"));
  mkdirSync(join(outside, ".oysterun"), { recursive: true });
  symlinkSync(outside, join(root, "Escaping Link"));
  mkdirSync(join(root, "Marker Link"));
  symlinkSync(join(outside, ".oysterun"), join(root, "Marker Link", ".oysterun"));

  let snapshot = scanBrowserRootProjects(root);
  assert.deepEqual(
    snapshot.projects.map((project) => project.project_id),
    ["invalid-project", "ready-project"]
  );
  assert.equal(
    snapshot.projects.every(
      (project) => !Object.prototype.hasOwnProperty.call(project, "agent_id")
    ),
    true
  );
  assert.equal(
    snapshot.projects.find((project) => project.project_id === "ready-project")
      .markers.site.index_present,
    true
  );
  assert.equal(
    snapshot.projects.find((project) => project.project_id === "ready-project")
      .agent_folder,
    realpathSync(ready),
    "identity-like config keys must not override Browser Root authority"
  );
  assert.equal(
    snapshot.projects.find((project) => project.project_id === "invalid-project")
      .status,
    "invalid"
  );
  assert.equal(
    snapshot.diagnostics.some(
      (entry) => entry.code === "project_marker_symlink_ignored"
    ),
    true
  );

  const collision = join(root, "ready-project");
  mkdirSync(join(collision, ".oysterun"), { recursive: true });
  snapshot = scanBrowserRootProjects(root);
  assert.equal(
    snapshot.projects.filter((project) => project.project_id === "ready-project")
      .length,
    2
  );
  assert.equal(
    snapshot.diagnostics.some(
      (entry) => entry.code === "project_id_collision"
    ),
    true
  );
  const collisionWarnings = [];
  const collisionIndex = new BrowserRootProjectIndex({
    resolveRoot: () => root,
    logger: {
      error() {},
      warn(message) {
        collisionWarnings.push(message);
      },
    },
  });
  collisionIndex.refresh({ reason: "collision_test" });
  assert.throws(
    () => collisionIndex.resolveProject("ready-project"),
    (err) => err?.code === "browser_root_project_id_collision"
  );
  assert.equal(collisionWarnings.length, 1);
  collisionIndex.refresh({ reason: "collision_test_repeat" });
  assert.equal(collisionWarnings.length, 1);
  rmSync(collision, { recursive: true, force: true });
  collisionIndex.refresh({ reason: "collision_resolved" });
  assert.equal(
    collisionIndex.resolveProject("ready-project").agent_folder,
    realpathSync(ready)
  );
  assert.equal(
    collisionIndex.resolveProjectForFolder(ready).agent_folder,
    realpathSync(ready)
  );
  const initializable = collisionIndex.resolveWebsiteProjectForFolder(
    join(root, "No Config")
  );
  assert.equal(initializable.project_id, "no-config");
  assert.equal(
    Object.prototype.hasOwnProperty.call(initializable, "agent_id"),
    false
  );
  assert.equal(initializable.browser_root_initialized, false);
  assert.equal(initializable.browser_root_initializable, true);
  assert.equal(initializable.source, "browser_root_initializable");
  assert.throws(
    () =>
      collisionIndex.resolveWebsiteProjectForFolder(
        join(root, "Nested", "No Config")
      ),
    (err) => err?.code === "browser_root_project_not_found",
    "only a direct Browser Root child may be initialized"
  );
  assert.throws(
    () => collisionIndex.resolveProjectForFolder(join(root, "No Config")),
    (err) => err?.code === "browser_root_project_not_found"
  );
  assert.throws(
    () =>
      collisionIndex.resolveWebsiteProjectForFolder(
        join(root, "Escaping Link")
      ),
    (err) => err?.code === "browser_root_project_not_found"
  );
  const sameNameOutsideParent = mkdtempSync(
    join(tmpdir(), "oysterun-browser-root-same-name-")
  );
  const sameNameOutside = join(sameNameOutsideParent, "Ready Project");
  mkdirSync(join(sameNameOutside, ".oysterun"), { recursive: true });
  assert.throws(
    () => collisionIndex.resolveProjectForFolder(sameNameOutside),
    (err) => err?.code === "browser_root_project_not_found"
  );
  rmSync(sameNameOutsideParent, { recursive: true, force: true });
  assert.equal(
    collisionIndex
      .getSnapshot()
      .diagnostics.some((entry) => entry.code === "project_id_collision"),
    false
  );
  mkdirSync(collision, { recursive: true });
  assert.throws(
    () => collisionIndex.resolveWebsiteProjectForFolder(collision),
    (err) => err?.code === "browser_root_project_id_collision"
  );
  rmSync(collision, { recursive: true, force: true });
  mkdirSync(join(collision, ".oysterun"), { recursive: true });
  collisionIndex.refresh({ reason: "collision_reappeared" });
  assert.equal(collisionWarnings.length, 2);
  rmSync(collision, { recursive: true, force: true });

  const watchers = [];
  const timeouts = [];
  const intervals = [];
  const refreshNotifications = [];
  const refreshListenerErrors = [];
  let activeRoot = root;
  const index = new BrowserRootProjectIndex({
    resolveRoot: () => activeRoot,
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
      const timer = { callback, ms, cancelled: false, unref() {} };
      timeouts.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer) => {
      timer.cancelled = true;
    },
    setIntervalFn: (callback, ms) => {
      const timer = { callback, ms, unref() {} };
      intervals.push(timer);
      return timer;
    },
    clearIntervalFn: () => {},
    logger: {
      error(...args) {
        refreshListenerErrors.push(args);
      },
      warn() {},
    },
  });
  const unsubscribeRefresh = index.subscribeToRefresh((nextSnapshot) => {
    refreshNotifications.push({
      generation: nextSnapshot.generation,
      reason: nextSnapshot.refresh_reason,
    });
  });
  index.subscribeToRefresh(() => {
    throw new Error("isolated listener failure");
  });
  index.start();
  assert.deepEqual(refreshNotifications, [
    { generation: 1, reason: "startup" },
  ]);
  assert.equal(refreshListenerErrors.length, 1);
  assert.equal(index.getLifecycleState().refresh_listener_count, 2);
  assert.equal(index.getLifecycleState().debounce_ms, 1000);
  assert.equal(
    index.getLifecycleState().reconcile_interval_ms,
    60_000
  );
  assert.equal(BROWSER_ROOT_PROJECT_WATCH_DEBOUNCE_MS, 1000);
  assert.equal(BROWSER_ROOT_PROJECT_RECONCILE_MS, 60_000);
  assert.equal(intervals.length, 1);
  assert.equal(watchers.length >= 3, true);
  const startupWatchers = [...index.watchers];
  const startupGeneration = index.getLifecycleState().generation;
  watchers[0].callback();
  watchers[0].callback();
  assert.equal(timeouts.length, 2);
  assert.equal(timeouts[0].cancelled, true);
  assert.equal(timeouts[1].cancelled, false);
  assert.equal(timeouts.at(-1).ms, 1000);
  timeouts.at(-1).callback();
  assert.equal(index.getLifecycleState().generation, startupGeneration + 1);
  assert.deepEqual(refreshNotifications.at(-1), {
    generation: startupGeneration + 1,
    reason: "watcher",
  });
  assert.deepEqual(index.watchers, startupWatchers);
  assert.equal(startupWatchers.every((watcher) => !watcher.closed), true);
  assert.equal(watchers.length, startupWatchers.length);
  intervals[0].callback();
  assert.equal(timeouts.at(-1).ms, 1000);
  timeouts.at(-1).callback();
  assert.equal(index.getLifecycleState().generation, startupGeneration + 2);
  assert.deepEqual(refreshNotifications.at(-1), {
    generation: startupGeneration + 2,
    reason: "fallback_reconciliation",
  });
  assert.deepEqual(index.watchers, startupWatchers);
  assert.equal(startupWatchers.every((watcher) => !watcher.closed), true);
  assert.equal(watchers.length, startupWatchers.length);

  const replacementRoot = mkdtempSync(
    join(tmpdir(), "oysterun-browser-root-replacement-")
  );
  mkdirSync(join(replacementRoot, "Replacement Project", ".oysterun"), {
    recursive: true,
  });
  const oldWatchers = [...index.watchers];
  activeRoot = replacementRoot;
  index.refresh({ reason: "default_browse_path_changed", rebuildWatchers: true });
  assert.deepEqual(refreshNotifications.at(-1), {
    generation: startupGeneration + 3,
    reason: "default_browse_path_changed",
  });
  assert.deepEqual(
    index.listProjects().map((project) => project.project_id),
    ["replacement-project"]
  );
  assert.equal(oldWatchers.every((watcher) => watcher.closed), true);
  assert.equal(index.watchers.every((watcher) => !watcher.closed), true);
  const notificationCountBeforeUnsubscribe = refreshNotifications.length;
  unsubscribeRefresh();
  unsubscribeRefresh();
  assert.equal(index.getLifecycleState().refresh_listener_count, 1);
  index.refresh({ reason: "after_unsubscribe", rebuildWatchers: false });
  assert.equal(refreshNotifications.length, notificationCountBeforeUnsubscribe);
  rmSync(replacementRoot, { recursive: true, force: true });
  index.stop();
  assert.equal(watchers.every((watcher) => watcher.closed), true);
  assert.equal(index.getLifecycleState().watcher_count, 0);

  let failClosedScanCount = 0;
  const failClosedIndex = new BrowserRootProjectIndex({
    resolveRoot: () => root,
    scan: () => {
      failClosedScanCount += 1;
      if (failClosedScanCount > 1) throw new Error("root unavailable");
      return scanBrowserRootProjects(root);
    },
    logger: { error() {}, warn() {} },
  });
  failClosedIndex.refresh({ reason: "initial" });
  assert.equal(failClosedIndex.listProjects().length > 0, true);
  failClosedIndex.refresh({ reason: "root_removed" });
  assert.deepEqual(failClosedIndex.listProjects(), []);
  assert.equal(
    failClosedIndex.getSnapshot().diagnostics[0].code,
    "browser_root_refresh_failed"
  );

  let reentrantScanCount = 0;
  let reentrantIndex;
  reentrantIndex = new BrowserRootProjectIndex({
    resolveRoot: () => root,
    scan: (rootPath) => {
      reentrantScanCount += 1;
      reentrantIndex.refresh({ reason: "reentrant_attempt" });
      return scanBrowserRootProjects(rootPath);
    },
    logger: { error() {}, warn() {} },
  });
  reentrantIndex.refresh({ reason: "outer_refresh" });
  assert.equal(reentrantScanCount, 1);
  assert.equal(reentrantIndex.getLifecycleState().refresh_in_flight, false);

  rmSync(outside, { recursive: true, force: true });
  console.log("browser-root-project-index: ok");
} finally {
  rmSync(root, { recursive: true, force: true });
}
