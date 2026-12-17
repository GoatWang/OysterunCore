// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { DEBUG_CONFIG_KEYS } from "./config-storage-shape.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyOysterunBetaVersion,
  compareOysterunSemver,
  isOysterunPrereleaseVersion,
  selectOysterunDisplayedNewestVersion,
  selectOysterunNewestVersion,
} from "./npm-update-policy.mjs";
import {
  HOST_RESTART_HANDOFF_SECONDS,
  createHostRestartHandoff,
  getHostRestartHandoffDelayMs,
} from "./host-restart-handoff.mjs";
import {
  activateHostRestartLoginGate,
  buildHostRestartLoginGateStatus,
  getHostRestartLoginGatePath,
  releaseHostRestartLoginGate,
} from "./host-restart-login-gate.mjs";
import {
  readUpdateOperationState,
  writeUpdateOperationState,
} from "./update-reminder-state.mjs";
import { verifyTargetConfigCompatibility } from "../tool_scripts/install_oysterun_update.mjs";
import { assertConfirmedUpdateTarget } from "./lifecycle-continuity.mjs";
import { HOST_STORAGE_FAMILIES } from "./storage-layout.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const readRoot = (path) => readFileSync(join(root, path), "utf-8");

assert.equal(compareOysterunSemver("1.5.0-beta.1", "1.4.7"), 1);
assert.equal(compareOysterunSemver("1.5.0-beta.1", "1.5.0"), -1);
assert.equal(compareOysterunSemver("1.5.0", "1.5.0-beta.12"), 1);
assert.equal(compareOysterunSemver("1.5.1", "1.5.0"), 1);
assert.equal(compareOysterunSemver("1.5.0-beta.10", "1.5.0-beta.2"), 1);
assert.equal(compareOysterunSemver("1.5.0-beta.2", "1.5.0-beta.2"), 0);
assert.equal(compareOysterunSemver("invalid", "1.5.0"), null);
assert.equal(isOysterunPrereleaseVersion("1.5.0-beta.1"), true);
assert.equal(isOysterunPrereleaseVersion("1.5.0"), false);
assert.equal(
  selectOysterunNewestVersion({
    currentVersion: "1.6.0-beta.59",
    candidates: ["1.6.0-beta.44"],
  }),
  null,
  "a cached check older than the running package is stale"
);
assert.equal(
  selectOysterunNewestVersion({
    currentVersion: "1.6.0-beta.59",
    candidates: ["1.6.0-beta.60", "1.6.0-beta.44"],
  }),
  "1.6.0-beta.60"
);
assert.equal(
  selectOysterunDisplayedNewestVersion({
    currentVersion: "1.6.0-beta.59",
    checkedVersion: "1.6.0-beta.44",
    cachedCandidates: ["1.6.0-beta.43"],
  }),
  "1.6.0-beta.59",
  "a fresh registry answer older than the running package displays the current version"
);
assert.equal(
  selectOysterunDisplayedNewestVersion({
    currentVersion: "1.6.0-beta.59",
    checkedVersion: null,
    cachedCandidates: ["1.6.0-beta.44"],
  }),
  "1.6.0-beta.59",
  "a cached registry answer older than the running package displays the current version"
);
assert.equal(
  selectOysterunDisplayedNewestVersion({
    currentVersion: "1.6.0-beta.59",
    checkedVersion: null,
    cachedCandidates: [],
  }),
  null,
  "no check result still prompts the user to check for updates"
);

const handoffStartMs = Date.parse("2026-07-17T03:04:05.000Z");
const restartHandoff = createHostRestartHandoff(handoffStartMs);
assert.deepEqual(restartHandoff, {
  handoff_started_at: "2026-07-17T03:04:05.000Z",
  execute_not_before: "2026-07-17T03:04:15.000Z",
  handoff_seconds: HOST_RESTART_HANDOFF_SECONDS,
});
assert.equal(
  getHostRestartHandoffDelayMs(restartHandoff.execute_not_before, handoffStartMs),
  10_000
);
assert.equal(
  getHostRestartHandoffDelayMs(
    restartHandoff.execute_not_before,
    handoffStartMs + 11_000
  ),
  0
);
assert.throws(
  () => getHostRestartHandoffDelayMs("not-a-date", handoffStartMs),
  /valid ISO timestamp/
);

const handoffStateRoot = mkdtempSync(
  join(tmpdir(), "oysterun-p021-restart-handoff-state-")
);
try {
  writeUpdateOperationState(
    {
      status: "update_restart_scheduled",
      phase: "Waiting to start...",
      running: true,
      ...restartHandoff,
      channel: "beta",
      target_version: "1.5.0-beta.1",
    },
    { configDir: handoffStateRoot }
  );
  const persistedHandoff = readUpdateOperationState({
    configDir: handoffStateRoot,
  });
  assert.deepEqual(
    {
      handoff_started_at: persistedHandoff.handoff_started_at,
      execute_not_before: persistedHandoff.execute_not_before,
      handoff_seconds: persistedHandoff.handoff_seconds,
    },
    restartHandoff
  );
} finally {
  rmSync(handoffStateRoot, { recursive: true, force: true });
}

const loginGateRoot = mkdtempSync(
  join(tmpdir(), "oysterun-p021-restart-login-gate-")
);
try {
  const activated = activateHostRestartLoginGate({
    configDir: loginGateRoot,
    restartId: "restart-test",
    operationId: "operation-test",
    mode: "beta",
    handoffStartedAt: restartHandoff.handoff_started_at,
    executeNotBefore: restartHandoff.execute_not_before,
    clock: () => new Date("2026-07-17T03:04:05.000Z"),
  });
  assert.equal(activated.state, "blocked");
  assert.deepEqual(
    buildHostRestartLoginGateStatus({ configDir: loginGateRoot }),
    {
      status: "restart_in_progress",
      login_blocked: true,
      code: "host_restart_in_progress",
      gate_id: activated.gate_id,
      restart_id: "restart-test",
      mode: "beta",
      handoff_started_at: restartHandoff.handoff_started_at,
      execute_not_before: restartHandoff.execute_not_before,
      released_at: null,
      release_reason: null,
      retry_after_seconds: 1,
      secret_material_exposed: false,
    }
  );
  assert.equal(
    releaseHostRestartLoginGate({
      configDir: loginGateRoot,
      gateId: "different-gate",
      reason: "must_not_release",
    }).released,
    false
  );
  const released = releaseHostRestartLoginGate({
    configDir: loginGateRoot,
    gateId: activated.gate_id,
    reason: "replacement_host_listening",
    clock: () => new Date("2026-07-17T03:04:35.000Z"),
  });
  assert.equal(released.released, true);
  assert.equal(
    buildHostRestartLoginGateStatus({ configDir: loginGateRoot }).login_blocked,
    false
  );
  writeFileSync(getHostRestartLoginGatePath(loginGateRoot), "{}\n");
  assert.throws(
    () => buildHostRestartLoginGateStatus({ configDir: loginGateRoot }),
    /schema is unsupported/
  );
} finally {
  rmSync(loginGateRoot, { recursive: true, force: true });
}

assert.deepEqual(
  classifyOysterunBetaVersion({
    currentVersion: "1.4.7",
    betaVersion: "1.3.0-beta.5",
  }),
  { relation: "older", install_available: false }
);
assert.deepEqual(
  classifyOysterunBetaVersion({
    currentVersion: "1.4.7",
    betaVersion: "1.5.0-beta.1",
  }),
  { relation: "newer", install_available: true }
);
assert.deepEqual(
  classifyOysterunBetaVersion({
    currentVersion: "1.5.0-beta.1",
    betaVersion: "1.5.0-beta.1",
  }),
  { relation: "installed", install_available: false }
);
assert.deepEqual(
  classifyOysterunBetaVersion({
    currentVersion: "1.4.7",
    betaVersion: "1.5.0",
  }),
  { relation: "invalid", install_available: false }
);

const configSource = readRoot("host-service/config.mjs");
assert.match(
  configSource,
  /debug_host_preferences_beta_update_enabled:\s*false/
);
assert.ok(DEBUG_CONFIG_KEYS.includes("debug_host_preferences_beta_update_enabled"));

const serverSource = readRoot("host-service/server.mjs");
assert.doesNotMatch(serverSource, /compareVersionStrings/);
assert.ok(
  (
    serverSource.match(
      /compareOysterunSemver\(newestVersion, currentVersion\) === 1/g
    ) || []
  ).length >= 2,
  "production update status and registry checks must use the canonical semver comparator"
);
const betaCheckStart = serverSource.indexOf(
  "async function checkOysterunNpmBetaUpdate()"
);
const betaCheckEnd = serverSource.indexOf(
  "function resolveOysterunUpdateRestartRunner",
  betaCheckStart
);
const betaCheckBody = serverSource.slice(betaCheckStart, betaCheckEnd);
assert.ok(betaCheckStart >= 0 && betaCheckEnd > betaCheckStart);
assert.match(betaCheckBody, /metadata\?\.\["dist-tags"\]\?\.\[OYSTERUN_UPDATE_CHANNEL_BETA\]/);
assert.doesNotMatch(betaCheckBody, /updateReminderState/);
assert.doesNotMatch(betaCheckBody, /markUpdateVersionNoticed/);
assert.doesNotMatch(betaCheckBody, /lastOysterunUpdateStatus/);

const betaCheckRouteStart = serverSource.indexOf(
  'path === "/admin/update-beta-check"'
);
const betaRunRouteStart = serverSource.indexOf(
  'path === "/admin/update-beta-run"'
);
const betaRouteEnd = serverSource.indexOf(
  "// ── Authenticated Mail dashboard APIs",
  betaRunRouteStart
);
const betaRoutes = serverSource.slice(betaCheckRouteStart, betaRouteEnd);
assert.ok(
  betaCheckRouteStart >= 0 &&
    betaRunRouteStart > betaCheckRouteStart &&
    betaRouteEnd > betaRunRouteStart
);
assert.match(
  betaRoutes,
  /scheduleHostLifecycleTransaction\(\{\s*kind: "update_beta_and_restart"/
);
assert.doesNotMatch(betaRoutes, /body\.(channel|version|package_spec|registry)/);

assert.match(serverSource, /assertHostPreferencesBetaUpdateEnabled\(\)/);
assert.match(serverSource, /assertNoOysterunUpdateOperationBlocking\(\)/);
assert.match(serverSource, /install_oysterun_update\.mjs/);
assert.match(serverSource, /"--config-dir"/);
assert.match(serverSource, /prepareHostRestartRestore\(\{/);
assert.match(serverSource, /channel: resolvedChannel/);
assert.match(serverSource, /restartHandoff = createHostRestartHandoff\(\)/);
assert.match(serverSource, /restartHandoff = createHostRestartHandoff\(\)/);
assert.ok(
  (serverSource.match(/getHostRestartHandoffDelayMs\(/g) || []).length >= 2,
  "plain restart and update restart must both obey the server-owned handoff deadline"
);
assert.match(
  serverSource,
  /phase: repairRequested \? "Preparing repair" : "Preparing update"/
);
assert.match(serverSource, /phase: "Ready to restart"/);
assert.match(serverSource, /execute_not_before: operation\.execute_not_before/);
assert.match(serverSource, /assertConfirmedUpdateTarget\(\{/);
for (const targetVersion of ["1.6.0-beta.2", "1.6.0-beta.1"]) {
  assert.throws(() => assertConfirmedUpdateTarget({ currentVersion: "1.6.0-beta.2", targetVersion,
    expectedCurrentVersion: "1.6.0-beta.2", expectedTargetVersion: targetVersion, source: "host_preferences" }),
  /No newer Oysterun version/);
}
assert.ok(
  (serverSource.match(/activateHostRestartLoginGate\(\{/g) || []).length >= 2,
  "plain restart and the shared latest/beta updater must activate one persistent login gate"
);
assert.match(
  serverSource,
  /mode: repairRequested \? "repair" : betaUpdate \? "beta" : "latest"/
);
assert.match(serverSource, /mode: "restart"/);
assert.match(serverSource, /path === "\/auth\/restart-status"/);
assert.match(serverSource, /code: "host_restart_state_unavailable"/);
assert.match(serverSource, /restartLoginGate\.login_blocked/);
assert.match(serverSource, /loadActiveHostLifecycleToolchainBundle/);
assert.match(serverSource, /login_gate_activated: false/);
assert.match(serverSource, /restart_runner_spawn_failed/);
assert.match(serverSource, /reason: "replacement_host_listening"/);

const installerSource = readRoot("tool_scripts/install_oysterun_update.mjs");
const targetCompatibilityCall = installerSource.indexOf(
  "verifyTargetConfigCompatibility({"
);
const packageActivation = installerSource.indexOf(
  "renameSync(activePackageRoot, previousPackageRoot)"
);
assert.ok(
  targetCompatibilityCall >= 0 && packageActivation > targetCompatibilityCall,
  "target config compatibility must run before global package activation"
);
assert.match(installerSource, /OYSTERUN_CONFIG_DIR: validationConfigDir/);
// P349: the compatibility sandbox snapshots only the files the target readConfig() reads, including debug config.
assert.match(installerSource, /snapshotHostConfigForCompatibility\(resolvedConfigDir, validationConfigDir\)/);
assert.doesNotMatch(installerSource, /snapshotHostStorage\(/);
assert.equal(HOST_STORAGE_FAMILIES["config.debug.json"], "config/debug.json");
assert.match(installerSource, /OYSTERUN_UPDATE_MIN_FREE_BYTES/);
assert.match(installerSource, /assertSufficientUpdateDiskSpace/);
assert.match(installerSource, /OYSTERUN_UPDATE_INSUFFICIENT_DISK_SPACE/);
assert.match(installerSource, /if \(\(!activePackageMoved \|\| rollbackCompleted\) && !args\.continuity_path\)/);
assert.match(
  installerSource,
  /cleanupOperationRoot\(operationRoot\)/
);
assert.match(serverSource, /function releaseHostRestartLoginGateSafely/);
assert.match(
  serverSource,
  /restart login gate release failed/
);

const compatibilityTestRoot = mkdtempSync(
  join(tmpdir(), "oysterun-p021-config-compatibility-")
);
try {
  const activeConfigDir = join(compatibilityTestRoot, "active-config");
  const operationRoot = join(compatibilityTestRoot, "operation");
  const compatiblePackageRoot = join(compatibilityTestRoot, "compatible");
  const incompatiblePackageRoot = join(compatibilityTestRoot, "incompatible");
  for (const path of [
    activeConfigDir,
    operationRoot,
    join(compatiblePackageRoot, "host-service"),
    join(incompatiblePackageRoot, "host-service"),
  ]) {
    mkdirSync(path, { recursive: true });
  }
  const activeConfigPath = join(activeConfigDir, "config.json");
  const activeDebugConfigPath = join(activeConfigDir, "config.debug.json");
  const activeConfigSource = '{"preserved":"active-host-config"}\n';
  writeFileSync(activeConfigPath, activeConfigSource);
  writeFileSync(
    activeDebugConfigPath,
    '{"debug_host_preferences_beta_update_enabled":true}\n'
  );

  const buildFakeConfigModule = ({ acceptBetaFlag }) => `
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    export function getConfigPath() {
      return join(process.env.OYSTERUN_CONFIG_DIR, "config.json");
    }
    export function readConfig() {
      const configPath = getConfigPath();
      const debugPath = join(process.env.OYSTERUN_CONFIG_DIR, "config.debug.json");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      const debug = existsSync(debugPath)
        ? JSON.parse(readFileSync(debugPath, "utf8"))
        : {};
      if (
        ${acceptBetaFlag ? "false" : "true"} &&
        Object.hasOwn(debug, "debug_host_preferences_beta_update_enabled")
      ) {
        throw new Error(
          "Unsupported config.debug.json key: debug_host_preferences_beta_update_enabled"
        );
      }
      writeFileSync(
        configPath,
        JSON.stringify({ ...config, target_backfill: true }) + "\\n"
      );
      return config;
    }
  `;
  writeFileSync(
    join(compatiblePackageRoot, "host-service", "config.mjs"),
    buildFakeConfigModule({ acceptBetaFlag: true })
  );
  writeFileSync(
    join(incompatiblePackageRoot, "host-service", "config.mjs"),
    buildFakeConfigModule({ acceptBetaFlag: false })
  );

  verifyTargetConfigCompatibility({
    nodeBin: process.execPath,
    packageRoot: compatiblePackageRoot,
    activeConfigDir,
    operationRoot,
  });
  assert.equal(
    readFileSync(activeConfigPath, "utf8"),
    activeConfigSource,
    "target config normalization must mutate only the compatibility snapshot"
  );
  assert.throws(
    () =>
      verifyTargetConfigCompatibility({
        nodeBin: process.execPath,
        packageRoot: incompatiblePackageRoot,
        activeConfigDir,
        operationRoot,
      }),
    /Unsupported config\.debug\.json key: debug_host_preferences_beta_update_enabled/
  );
  assert.equal(
    readFileSync(activeConfigPath, "utf8"),
    activeConfigSource,
    "an incompatible target must leave active Host config unchanged"
  );
} finally {
  rmSync(compatibilityTestRoot, { recursive: true, force: true });
}

console.log("P021 Host Preferences beta update contracts passed.");
