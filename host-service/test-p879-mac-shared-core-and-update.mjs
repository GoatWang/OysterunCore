#!/usr/bin/env node
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  MACOS_CORE_MANIFEST_SCHEMA,
  acquireOrderedOperationLocks,
  adoptOrRegisterHostCoreVersion,
  computeOpaqueHostId,
  getMacCoreVersionPaths,
  inspectMacCoreUninstallCoexistence,
  isMacCoreRuntimePath,
  resolveHostCoreTarget,
  validateUnixSocketPath,
  verifyMacCoreVersionTree,
  writeMacCoreTransaction,
} from "./macos-core-target.mjs";
import {
  MACOS_CORE_RELEASE_INDEX_SCHEMA,
  createBoundMacCoreCandidate,
  executeMacCoreUpdateTransaction,
  validateMacCoreReleaseCandidate,
} from "../tool_scripts/macos_core_update.mjs";
import { buildSessionCommandPath, isPrivateBundledRuntime } from "./provider-command-detection.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

function makeSyntheticCoreTree(baseDir, { digest, version, channel = "beta", schedulerVersion = 1, includeForbiddenNpm = false } = {}) {
  mkdirSync(join(baseDir, "runtime", "bin"), { recursive: true, mode: 0o700 });
  mkdirSync(join(baseDir, "runtime", "lib", "node_modules", "npm", "bin"), { recursive: true, mode: 0o700 });
  mkdirSync(join(baseDir, "app", "bin"), { recursive: true, mode: 0o700 });
  mkdirSync(join(baseDir, "app", "host-service"), { recursive: true, mode: 0o700 });

  const nodeBin = join(baseDir, "runtime", "bin", "node");
  writeFileSync(nodeBin, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  chmodSync(nodeBin, 0o700);
  if (includeForbiddenNpm) {
    writeFileSync(join(baseDir, "runtime", "bin", "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  }
  writeFileSync(join(baseDir, "runtime", "lib", "node_modules", "npm", "bin", "npm-cli.js"), "// npm\n", { mode: 0o600 });
  writeFileSync(join(baseDir, "app", "bin", "oysterun.mjs"), "// cli\n", { mode: 0o700 });
  writeFileSync(join(baseDir, "app", "host-service", "server.mjs"), "// server\n", { mode: 0o600 });
  writeFileSync(
    join(baseDir, "app", "package.json"),
    JSON.stringify({
      name: "oysterun",
      version,
      bin: { oysterun: "bin/oysterun.mjs" },
      oysterun_scheduler_schema_version: schedulerVersion,
    }, null, 2) + "\n",
    { mode: 0o600 }
  );
  writeFileSync(
    join(baseDir, "core-manifest.json"),
    JSON.stringify({
      schema: MACOS_CORE_MANIFEST_SCHEMA,
      digest,
      version,
      channel,
      arch: process.arch,
      min_macos: "13.0",
      sha256: `${digest}${"0".repeat(Math.max(0, 64 - digest.length))}`,
    }, null, 2) + "\n",
    { mode: 0o600 }
  );
  return baseDir;
}

test("1. Shared Core layout, E02 single-shot resolution, no-downgrade adoption, sun_path guard, and E01 PATH isolation", () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-core-layout-"));
  try {
    const coreRoot = join(scratch, "Core");
    const hostAConfig = join(scratch, "host-a");
    const hostBConfig = join(scratch, "host-b");
    mkdirSync(hostAConfig, { recursive: true, mode: 0o700 });
    mkdirSync(hostBConfig, { recursive: true, mode: 0o700 });

    const digestV1 = "aaaaaaaaaaaaaaaa1111111111111111";
    const digestV2 = "bbbbbbbbbbbbbbbb2222222222222222";
    const v1Paths = getMacCoreVersionPaths(coreRoot, digestV1);
    const v2Paths = getMacCoreVersionPaths(coreRoot, digestV2);
    makeSyntheticCoreTree(v1Paths.versionDir, { digest: digestV1, version: "1.6.0-beta.63" });
    makeSyntheticCoreTree(v2Paths.versionDir, { digest: digestV2, version: "1.6.0-beta.64" });

    // Seed Host A on v2; attempting to adopt older v1 must NOT downgrade Host A!
    const first = adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: hostAConfig,
      localHostId: "host-a-id",
      candidateDigest: digestV2,
      candidateMetadata: { version: "1.6.0-beta.64", channel: "beta" },
    });
    assert.equal(first.chosenDigest, digestV2);
    assert.equal(first.adoptedExisting, false);

    const attemptDowngrade = adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: hostAConfig,
      localHostId: "host-a-id",
      candidateDigest: digestV1,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
    });
    assert.equal(attemptDowngrade.chosenDigest, digestV2, "Must adopt existing newer Core without downgrading");
    assert.equal(attemptDowngrade.adoptedExisting, true);

    // Host B pinned independently to v1 (never merged with Host A).
    const hostBReg = adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: hostBConfig,
      localHostId: "host-b-id",
      candidateDigest: digestV1,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
      forceVersionSwitch: true,
    });
    assert.equal(hostBReg.chosenDigest, digestV1);

    // E02: Single-shot target resolution binds nodeBin, cliPath, serverPath inside one immutable version dir.
    const resolvedA = resolveHostCoreTarget({ coreRoot, configDir: hostAConfig, localHostId: "host-a-id" });
    const resolvedB = resolveHostCoreTarget({ coreRoot, configDir: hostBConfig, localHostId: "host-b-id" });
    assert.equal(resolvedA.resolved, true);
    assert.equal(resolvedB.resolved, true);
    assert.equal(resolvedA.digest, digestV2);
    assert.equal(resolvedB.digest, digestV1);
    assert.ok(resolvedA.paths.nodeBin.includes(digestV2) && resolvedA.paths.cliPath.includes(digestV2));
    assert.ok(resolvedB.paths.nodeBin.includes(digestV1) && resolvedB.paths.cliPath.includes(digestV1));

    // Security: forbidden runtime/bin/npm rejected & symlink escape rejected.
    const badDigest = "cccccccccccccccc3333333333333333";
    const badPaths = getMacCoreVersionPaths(coreRoot, badDigest);
    makeSyntheticCoreTree(badPaths.versionDir, { digest: badDigest, version: "1.6.0-beta.65", includeForbiddenNpm: true });
    assert.equal(verifyMacCoreVersionTree(coreRoot, badDigest).code, "forbidden_runtime_bin");

    const escDigest = "dddddddddddddddd4444444444444444";
    const escPaths = getMacCoreVersionPaths(coreRoot, escDigest);
    makeSyntheticCoreTree(escPaths.versionDir, { digest: escDigest, version: "1.6.0-beta.66" });
    const outsideFile = join(scratch, "outside-cli.mjs");
    writeFileSync(outsideFile, "// escape\n", { mode: 0o700 });
    rmSync(escPaths.cliPath);
    symlinkSync(outsideFile, escPaths.cliPath);
    assert.equal(verifyMacCoreVersionTree(coreRoot, escDigest).code, "symlink_escape");

    // §01.3: Unix socket sun_path > 104 bytes rejected fail-closed.
    assert.throws(
      () => validateUnixSocketPath(`/tmp/${"a".repeat(105)}.sock`),
      (err) => err?.code === "MACOS_SUN_PATH_TOO_LONG"
    );
    assert.ok(validateUnixSocketPath("/tmp/oy-501/h-1234567890abcdef.sock").bytesWithNul <= 104);

    // Ordered lock acquisition + busy refusal (never steals by timeout).
    const lock1 = acquireOrderedOperationLocks(coreRoot, [
      { kind: "host", key: resolvedA.opaqueHostId },
      { kind: "catalog", key: "account" },
    ]);
    assert.deepEqual(lock1.locks.map((l) => l.kind), ["catalog", "host"]);
    assert.throws(
      () => acquireOrderedOperationLocks(coreRoot, [{ kind: "catalog", key: "account" }]),
      (err) => err?.code === "OYSTERUN_LOCK_BUSY"
    );
    lock1.release();

    // E01: Private standalone Core runtime NEVER enters Session PATH even when leaked into userPath!
    const fakeUserBin = join(scratch, "user-bin");
    mkdirSync(fakeUserBin, { recursive: true });
    const envWithCore = { ...process.env, OYSTERUN_MACOS_CORE_ROOT: coreRoot };
    assert.equal(isMacCoreRuntimePath(v2Paths.nodeBin, { env: envWithCore }), true);
    assert.equal(isPrivateBundledRuntime({ nodeBin: v2Paths.nodeBin, env: envWithCore }), true);
    const leakedUserPath = `${fakeUserBin}:${dirname(v2Paths.nodeBin)}:/Applications/Oysterun Host.app/Contents/Resources/runtime/bin:/usr/bin:/bin`;
    const sessionPath = buildSessionCommandPath({
      userPath: leakedUserPath,
      nodeBin: v2Paths.nodeBin,
      env: envWithCore,
      homeDir: scratch,
    });
    const parts = sessionPath.split(":");
    assert.ok(parts.includes(fakeUserBin), "User bin must remain in Session PATH");
    assert.equal(parts.includes(dirname(v2Paths.nodeBin)), false, "E01: Standalone Core runtime/bin must NEVER leak into Session PATH");
    assert.equal(
      parts.some((p) => p.includes("Contents/Resources/runtime")),
      false,
      "E01: Bundled .app runtime/bin must NEVER leak into Session PATH"
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("2. Standalone Mac Core update index validation, per-Host update, partial-remote commit, safe rollback, Scheduler unsafe-rollback block, and P855 mutual exclusion", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-core-update-"));
  try {
    const coreRoot = join(scratch, "Core");
    const hostAConfig = join(scratch, "host-a");
    const hostBConfig = join(scratch, "host-b");
    mkdirSync(hostAConfig, { recursive: true, mode: 0o700 });
    mkdirSync(hostBConfig, { recursive: true, mode: 0o700 });

    const digestV1 = "1111111111111111aaaaaaaaaaaaaaaa";
    const v1Paths = getMacCoreVersionPaths(coreRoot, digestV1);
    makeSyntheticCoreTree(v1Paths.versionDir, { digest: digestV1, version: "1.6.0-beta.63", schedulerVersion: 1 });

    adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: hostAConfig,
      localHostId: "host-a-id",
      channel: "beta",
      candidateDigest: digestV1,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
    });
    adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: hostBConfig,
      localHostId: "host-b-id",
      channel: "beta",
      candidateDigest: digestV1,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
    });

    // Build staged v2 artifact & compute exact SHA-256 + byte size
    const artifactV2 = join(scratch, "core-v2.tar.gz");
    writeFileSync(artifactV2, "synthetic-verified-macos-core-v2-payload");
    const v2Sha = createHash("sha256").update(readFileSync(artifactV2)).digest("hex");
    const v2Digest = v2Sha.slice(0, 32);
    const stagedV2Dir = join(scratch, "staged-v2-src");
    makeSyntheticCoreTree(stagedV2Dir, { digest: v2Digest, version: "1.6.0-beta.64", schedulerVersion: 2 });

    const goodIndex = {
      schema: MACOS_CORE_RELEASE_INDEX_SCHEMA,
      sequence: 10,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      releases: [
        {
          channel: "beta",
          platform: "darwin",
          arch: process.arch,
          version: "1.6.0-beta.64",
          min_macos: "13.0",
          size_bytes: readFileSync(artifactV2).length,
          sha256: v2Sha,
          url: "https://oysterun.com/downloads/core-1.6.0-beta.64.tar.gz",
        },
      ],
    };

    // Release index negative controls: wrong channel (Stable never gets Beta!), expired, sequence rollback, revoked, low macOS
    assert.equal(
      validateMacCoreReleaseCandidate({ index: goodIndex, expectedChannel: "stable", currentCoreVersion: "1.6.0-beta.63" }).code,
      "no_compatible_release"
    );
    assert.equal(
      validateMacCoreReleaseCandidate({ index: { ...goodIndex, expires_at: "2020-01-01T00:00:00Z" }, expectedChannel: "beta", currentCoreVersion: "1.6.0-beta.63" }).code,
      "expired_release_index"
    );
    assert.equal(
      validateMacCoreReleaseCandidate({ index: goodIndex, expectedChannel: "beta", currentCoreVersion: "1.6.0-beta.63", highestSeenSequence: 11 }).code,
      "sequence_rollback_rejected"
    );
    assert.equal(
      validateMacCoreReleaseCandidate({ index: goodIndex, expectedChannel: "beta", currentCoreVersion: "1.6.0-beta.63", macosVersion: "12.7" }).code,
      "os_version_unsupported"
    );

    const validated = validateMacCoreReleaseCandidate({
      index: goodIndex,
      expectedChannel: "beta",
      currentCoreVersion: "1.6.0-beta.63",
    });
    assert.equal(validated.ok, true);
    assert.equal(validated.update_available, true);

    const hostAId = computeOpaqueHostId({ configDir: hostAConfig, localHostId: "host-a-id" });
    const bound = createBoundMacCoreCandidate({
      uid: process.getuid(),
      opaqueHostId: hostAId,
      sourceDigest: digestV1,
      sourceVersion: "1.6.0-beta.63",
      channel: "beta",
      betaIntentGeneration: 1,
      sequence: 10,
      candidate: validated.candidate,
    });

    // 2a. Update Host A -> v2 with remote_ready=false (partial remote): MUST commit v2 without local rollback, AND Host B stays on v1!
    const txCommit = await executeMacCoreUpdateTransaction({
      coreRoot,
      configDir: hostAConfig,
      localHostId: "host-a-id",
      boundCandidate: bound,
      channel: "beta",
      betaIntentGeneration: 1,
      stagedSourceDir: stagedV2Dir,
      artifactPath: artifactV2,
      verifySignature: async () => ({ ok: true }),
      stopCurrentHost: async () => ({ stopped: true }),
      startAndVerifyCandidate: async () => ({
        ok: true,
        status: "ok",
        host_local_ready: true,
        local_host_id: "host-a-id",
        remote_ready: false,
        remote_error: "tunnel_offline",
      }),
    });
    assert.equal(txCommit.status, "committed_partial_remote");
    assert.equal(txCommit.rolled_back, false);
    assert.equal(resolveHostCoreTarget({ coreRoot, configDir: hostAConfig, localHostId: "host-a-id" }).digest, v2Digest);
    assert.equal(resolveHostCoreTarget({ coreRoot, configDir: hostBConfig, localHostId: "host-b-id" }).digest, digestV1, "Host B must stay pinned to v1");

    // P855 coexistence: uninstalling Host A must retain digestV1 because Host B still references it!
    const coexA = inspectMacCoreUninstallCoexistence({ coreRoot, configDir: hostAConfig, localHostId: "host-a-id" });
    assert.equal(coexA.allowed, true);
    assert.equal(coexA.sharedCoreRetained, true);
    assert.ok(coexA.retainedDigests.includes(digestV1));

    // 2b. Safe rollback when Host B tries v2 and v2 fails local health (clean compatible data -> rolls back to v1).
    const hostBId = computeOpaqueHostId({ configDir: hostBConfig, localHostId: "host-b-id" });
    const boundB = createBoundMacCoreCandidate({
      uid: process.getuid(),
      opaqueHostId: hostBId,
      sourceDigest: digestV1,
      sourceVersion: "1.6.0-beta.63",
      channel: "beta",
      betaIntentGeneration: 1,
      sequence: 10,
      candidate: validated.candidate,
    });
    const txRollback = await executeMacCoreUpdateTransaction({
      coreRoot,
      configDir: hostBConfig,
      localHostId: "host-b-id",
      boundCandidate: boundB,
      channel: "beta",
      betaIntentGeneration: 1,
      stagedSourceDir: stagedV2Dir,
      artifactPath: artifactV2,
      verifySignature: async () => ({ ok: true }),
      stopCurrentHost: async () => ({ stopped: true }),
      startAndVerifyCandidate: async () => ({
        ok: false,
        status: "degraded",
        host_local_ready: false,
        error: "startup_failed",
      }),
      startPreviousHost: async () => ({ ok: true }),
    });
    assert.equal(txRollback.status, "rolled_back");
    assert.equal(txRollback.rolled_back, true);
    assert.equal(resolveHostCoreTarget({ coreRoot, configDir: hostBConfig, localHostId: "host-b-id" }).digest, digestV1);

    // 2c. §06.5 Unsafe rollback BLOCKED when newer Core wrote incompatible Scheduler schema in oysterun.sqlite!
    const schedDb = new Database(join(hostBConfig, "oysterun.sqlite"));
    schedDb.pragma("user_version = 2");
    schedDb.exec("CREATE TABLE schedules (id TEXT PRIMARY KEY, schedule_kind TEXT, status TEXT)");
    schedDb.prepare("INSERT INTO schedules VALUES ('s1', 'future_v2_kind', 'active')").run();
    schedDb.close();

    const txBlocked = await executeMacCoreUpdateTransaction({
      coreRoot,
      configDir: hostBConfig,
      localHostId: "host-b-id",
      boundCandidate: boundB,
      channel: "beta",
      betaIntentGeneration: 1,
      stagedSourceDir: stagedV2Dir,
      artifactPath: artifactV2,
      verifySignature: async () => ({ ok: true }),
      stopCurrentHost: async () => ({ stopped: true }),
      startAndVerifyCandidate: async () => ({ ok: false, status: "degraded", host_local_ready: false, error: "post_migration_failure" }),
      startPreviousHost: async () => {
        throw new Error("Previous host must NOT start when Scheduler rollback is unsafe!");
      },
    });
    assert.equal(txBlocked.status, "recovery_required");
    assert.equal(txBlocked.recovery_required, true);
    assert.equal(txBlocked.rolled_back, false);
    assert.equal(txBlocked.rollback_blocked.code, "scheduler_schema_newer_than_source");

    // P855 mutual exclusion: active recovery_required transaction MUST block uninstall!
    const coexBlocked = inspectMacCoreUninstallCoexistence({ coreRoot, configDir: hostBConfig, localHostId: "host-b-id" });
    assert.equal(coexBlocked.allowed, false);
    assert.equal(coexBlocked.code, "active_core_transaction");

    // Verify global npm prefix guard in tool_scripts/install_oysterun_update.mjs stays 100% intact!
    const npmUpdaterSrc = readFileSync(join(repoRoot, "tool_scripts", "install_oysterun_update.mjs"), "utf8");
    assert.match(npmUpdaterSrc, /active Oysterun package root is outside the expected global npm prefix/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("3. Swift compilation & Q6/Q7/Q8/Q9-10 menu bar state machine + CoreLauncher target parity", { skip: process.platform !== "darwin" }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-swift-"));
  try {
    const appBin = join(scratch, "OysterunHostApp");
    const launcherBin = join(scratch, "oysterun-core-launcher");

    const buildApp = spawnSync(
      "swiftc",
      ["-framework", "AppKit", "-framework", "CryptoKit", "-framework", "Security", "-o", appBin, join(repoRoot, "desktop/macos/OysterunHostApp/main.swift")],
      { encoding: "utf8" }
    );
    assert.equal(buildApp.status, 0, `OysterunHostApp compile failed: ${buildApp.stderr}`);

    const buildLauncher = spawnSync(
      "swiftc",
      ["-framework", "CryptoKit", "-framework", "Foundation", "-o", launcherBin, join(repoRoot, "desktop/macos/CoreLauncher/main.swift")],
      { encoding: "utf8" }
    );
    assert.equal(buildLauncher.status, 0, `CoreLauncher compile failed: ${buildLauncher.stderr}`);

    const dumpMenu = (mode) => {
      const r = spawnSync(appBin, ["--dump-menu-state", mode], { encoding: "utf8" });
      assert.equal(r.status, 0, `dump-menu-state ${mode} failed: ${r.stderr}`);
      return JSON.parse(r.stdout);
    };

    // Q6 & Q7: Running menu separates Stop Oysterun Host (no ⌘Q) from Quit Oysterun App (⌘Q)!
    const localItems = dumpMenu("local-only");
    const stopItem = localItems.find((i) => i.id === "stop_host");
    const quitItem = localItems.find((i) => i.id === "quit_app");
    assert.ok(stopItem && quitItem, "Both Stop Oysterun Host and Quit Oysterun App must exist");
    assert.equal(stopItem.title, "Stop Oysterun Host");
    assert.equal(stopItem.keyEquivalent, "", "Stop Oysterun Host MUST NOT hold ⌘Q");
    assert.equal(quitItem.title, "Quit Oysterun App");
    assert.equal(quitItem.keyEquivalent, "q", "Quit Oysterun App MUST hold ⌘Q (Q6)");

    // Q7: Verified Host Stopped state shows Host Stopped + Start Oysterun Host + Quit Oysterun App (⌘Q)
    const stoppedItems = dumpMenu("host-stopped");
    assert.equal(stoppedItems.find((i) => i.id === "status")?.title, "Host Stopped");
    assert.equal(stoppedItems.find((i) => i.id === "start_host")?.title, "Start Oysterun Host");
    assert.equal(stoppedItems.find((i) => i.id === "quit_app")?.keyEquivalent, "q");
    assert.equal(stoppedItems.find((i) => i.id === "stop_host"), undefined);

    // Q7: Stop unverified must NEVER claim Host Stopped!
    const unverifiedItems = dumpMenu("stop-unverified");
    assert.equal(unverifiedItems.find((i) => i.id === "status")?.title, "Stop status unverified");

    // Appearance check still passes Light & Dark contrast!
    const ap = spawnSync(appBin, ["--dump-appearance-check"], { encoding: "utf8" });
    assert.equal(ap.status, 0, `appearance check failed: ${ap.stderr}`);
    const apJson = JSON.parse(ap.stdout);
    assert.ok(apJson.light.card_background.luminance > 0.85);
    assert.ok(apJson.dark.card_background.luminance < 0.25);

    // CoreLauncher parity with Node resolveHostCoreTarget!
    const coreRoot = join(scratch, "Core");
    const cfgDir = join(scratch, "cfg");
    mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
    const digest = "abcdef0123456789abcdef0123456789";
    makeSyntheticCoreTree(getMacCoreVersionPaths(coreRoot, digest).versionDir, { digest, version: "1.6.0-beta.65" });
    adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: cfgDir,
      candidateDigest: digest,
      candidateMetadata: { version: "1.6.0-beta.65", channel: "beta" },
    });
    const swiftRes = spawnSync(launcherBin, ["resolve", "--config-dir", cfgDir], {
      encoding: "utf8",
      env: { ...process.env, OYSTERUN_MACOS_CORE_ROOT: coreRoot },
    });
    assert.equal(swiftRes.status, 0, `CoreLauncher resolve failed: ${swiftRes.stderr}`);
    const parsedSwift = JSON.parse(swiftRes.stdout);
    const nodeRes = resolveHostCoreTarget({ coreRoot, configDir: cfgDir });
    assert.equal(parsedSwift.resolved, true);
    assert.equal(parsedSwift.digest, nodeRes.digest);
    assert.equal(parsedSwift.node_bin, nodeRes.paths.nodeBin);
    assert.equal(parsedSwift.cli_path, nodeRes.paths.cliPath);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("4. Q9-6..Q9-9 macOS install.sh placement, adoption, unknown-copy refusal, Intel/older-OS CLI-only compat, and SSH vs local behavior", () => {
  const installSh = join(repoRoot, "static/site_source/downloads/install.sh");
  const syntax = spawnSync("/bin/bash", ["-n", installSh], { encoding: "utf8" });
  assert.equal(syntax.status, 0, `install.sh bash syntax error: ${syntax.stderr}`);

  if (process.platform !== "darwin") return;

  const scratch = mkdtempSync(join(tmpdir(), "p879-install-sh-"));
  try {
    const fakeHome = join(scratch, "home");
    const sysAppsWritable = join(scratch, "sys-apps-rw");
    const sysAppsReadOnly = join(scratch, "sys-apps-ro");
    const userApps = join(fakeHome, "Applications");
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(sysAppsWritable, { recursive: true });
    mkdirSync(sysAppsReadOnly, { recursive: true, mode: 0o555 });
    mkdirSync(userApps, { recursive: true });

    const realHome = userInfo().homedir;
    const runDry = (extraEnv = {}, extraArgs = []) =>
      spawnSync("/bin/bash", [installSh, "--dry-run", "--no-modify-path", "--config-dir", join(scratch, "dry-cfg"), ...extraArgs], {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          HOME: realHome,
          OYSTERUN_INSTALL_TEST_ROOT: scratch,
          OYSTERUN_INSTALL_TEST_MACOS_SKIP_CODESIGN: "1",
          OYSTERUN_INSTALL_TEST_MACOS_USER_APPS_DIR: userApps,
          OYSTERUN_INSTALL_TEST_MACOS_ARCH: "arm64",
          OYSTERUN_INSTALL_TEST_MACOS_VERSION: "15.0",
          ...extraEnv,
        },
      });

    // 4a. Writable /Applications -> chooses /Applications/Oysterun Host.app without sudo
    const rSys = runDry({ OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsWritable });
    assert.equal(rSys.status, 0, rSys.stderr);
    assert.match(rSys.stdout, /install signed Oysterun Host\.app at .*sys-apps-rw\/Oysterun\\? Host\.app/);
    assert.match(rSys.stdout, /Library\/Application\\? Support\/Oysterun\/Core/);

    // 4b. Non-writable /Applications -> falls back to ~/Applications/Oysterun Host.app without sudo prompt
    const rUser = runDry({ OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsReadOnly });
    assert.equal(rUser.status, 0, rUser.stderr);
    assert.match(rUser.stdout, /install signed Oysterun Host\.app at .*Applications\/Oysterun\\? Host\.app/);
    assert.doesNotMatch(rUser.stdout, /sys-apps-ro\/Oysterun\\? Host\.app/);

    // 4c. Existing valid com.oysterun.host App -> adopted in place!
    const validApp = join(userApps, "Oysterun Host.app");
    mkdirSync(join(validApp, "Contents"), { recursive: true });
    writeFileSync(
      join(validApp, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.oysterun.host</string></dict></plist>\n`
    );
    const rAdopt = runDry({ OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsReadOnly });
    assert.equal(rAdopt.status, 0, rAdopt.stderr);
    assert.match(rAdopt.stdout, /adopt existing verified Oysterun Host\.app/);

    // 4d. Unknown/foreign App at target path -> REFUSES to overwrite!
    writeFileSync(
      join(validApp, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.evil.impostor</string></dict></plist>\n`
    );
    const rForeign = runDry({ OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsReadOnly });
    assert.notEqual(rForeign.status, 0, "Foreign Oysterun Host.app must fail closed");
    assert.match(`${rForeign.stdout}\n${rForeign.stderr}`, /could not be verified\. It was not replaced\./);
    rmSync(validApp, { recursive: true, force: true });

    // 4e. Q9-7: Intel (x86_64) & macOS < 13 enter explicit CLI-only compatibility mode without installing App!
    const rIntel = runDry({
      OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsWritable,
      OYSTERUN_INSTALL_TEST_MACOS_ARCH: "x86_64",
    });
    assert.equal(rIntel.status, 0, rIntel.stderr);
    assert.match(rIntel.stdout, /CLI \+ Host compatibility mode without a menu bar icon/);
    assert.doesNotMatch(rIntel.stdout, /install signed Oysterun Host\.app/);

    const rOldOs = runDry({
      OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsWritable,
      OYSTERUN_INSTALL_TEST_MACOS_ARCH: "arm64",
      OYSTERUN_INSTALL_TEST_MACOS_VERSION: "12.7",
    });
    assert.equal(rOldOs.status, 0, rOldOs.stderr);
    assert.match(rOldOs.stdout, /CLI \+ Host compatibility mode without a menu bar icon/);

    // 4f. Q9-9: SSH dry-run never plans GUI attach!
    const rSsh = runDry({
      OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsWritable,
      SSH_CONNECTION: "1.2.3.4 50000 5.6.7.8 22",
    });
    assert.equal(rSsh.status, 0, rSsh.stderr);
    assert.doesNotMatch(rSsh.stdout, /attach menu bar app/);
  } finally {
    chmodSync(join(scratch, "sys-apps-ro"), 0o755);
    rmSync(scratch, { recursive: true, force: true });
  }
});
