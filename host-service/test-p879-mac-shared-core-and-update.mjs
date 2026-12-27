#!/usr/bin/env node
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
  getMacCoreLayoutPaths,
  getMacCoreVersionPaths,
  inspectMacCoreUninstallCoexistence,
  isMacCoreRuntimePath,
  migratePreIdentityHostBinding,
  provisionStandaloneMacCore,
  readLocalHostIdFromConfigDir,
  readMacCoreCatalog,
  resolveHostCoreTarget,
  validateUnixSocketPath,
  verifyMacCoreVersionTree,
  writeMacCoreTransaction,
} from "./macos-core-target.mjs";
import {
  MACOS_CORE_RELEASE_INDEX_SCHEMA,
  computeMacCoreTreeDigest,
  createBoundMacCoreCandidate,
  createRealMacCoreLifecycleAdapters,
  detectRunningMacOsVersion,
  executeMacCoreUpdateTransaction,
  getSignedReleaseIndexPath,
  hasExactConfigDirBinding,
  readSignedMacCoreReleaseIndex,
  saveSignedMacCoreReleaseIndex,
  signMacCoreReleaseIndex,
  validateMacCoreReleaseCandidate,
  verifyMacCoreArtifactAndStagedTree,
  verifyMacCoreArtifactIntegrity,
  verifySignedMacCoreReleaseIndex,
  verifySignedReleaseIndexForBoundCandidate,
} from "../tool_scripts/macos_core_update.mjs";
import { executeCompleteUninstall, preflightCompleteUninstall } from "./complete-cli-uninstall.mjs";
import { npmRequiredPackagePaths, npmRequiredToolScripts } from "../tool_scripts/oysterun_npm_package_manifest.mjs";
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

    const verifyIdx = () => true;

    // Release index negative controls:
    // - omitted verifier rejected fail-closed (Finding 3)
    // - Stable channel rejects Beta prerelease even if entry.channel === "stable" (Finding 3)
    // - wrong channel, expired, sequence rollback, low macOS rejected
    assert.equal(
      validateMacCoreReleaseCandidate({ index: goodIndex, expectedChannel: "beta", currentCoreVersion: "1.6.0-beta.63" }).code,
      "index_signature_verifier_required"
    );
    const betaLabeledStableIndex = {
      ...goodIndex,
      releases: [{ ...goodIndex.releases[0], channel: "stable", version: "1.6.0-beta.64" }],
    };
    assert.equal(
      validateMacCoreReleaseCandidate({
        index: betaLabeledStableIndex,
        expectedChannel: "stable",
        currentCoreVersion: "1.6.0",
        verifyIndexSignature: verifyIdx,
      }).code,
      "channel_semver_mismatch",
      "Stable channel MUST reject prerelease 1.6.0-beta.64 even when labeled channel='stable'"
    );
    assert.equal(
      validateMacCoreReleaseCandidate({ index: goodIndex, expectedChannel: "stable", currentCoreVersion: "1.6.0-beta.63", verifyIndexSignature: verifyIdx }).code,
      "no_compatible_release"
    );
    assert.equal(
      validateMacCoreReleaseCandidate({ index: { ...goodIndex, expires_at: "2020-01-01T00:00:00Z" }, expectedChannel: "beta", currentCoreVersion: "1.6.0-beta.63", verifyIndexSignature: verifyIdx }).code,
      "expired_release_index"
    );
    assert.equal(
      validateMacCoreReleaseCandidate({ index: goodIndex, expectedChannel: "beta", currentCoreVersion: "1.6.0-beta.63", highestSeenSequence: 11, verifyIndexSignature: verifyIdx }).code,
      "sequence_rollback_rejected"
    );
    assert.equal(
      validateMacCoreReleaseCandidate({ index: goodIndex, expectedChannel: "beta", currentCoreVersion: "1.6.0-beta.63", macosVersion: "12.7", verifyIndexSignature: verifyIdx }).code,
      "os_version_unsupported"
    );

    const validated = validateMacCoreReleaseCandidate({
      index: goodIndex,
      expectedChannel: "beta",
      currentCoreVersion: "1.6.0-beta.63",
      verifyIndexSignature: verifyIdx,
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

    // Finding 3: Transaction MUST fail closed if artifactPath, verifySignature, or lifecycle adapters are omitted!
    await assert.rejects(
      () =>
        executeMacCoreUpdateTransaction({
          coreRoot,
          configDir: hostAConfig,
          localHostId: "host-a-id",
          boundCandidate: bound,
          channel: "beta",
          betaIntentGeneration: 1,
          stagedSourceDir: stagedV2Dir,
        }),
      (err) => err?.code === "artifact_verification_required"
    );
    await assert.rejects(
      () =>
        executeMacCoreUpdateTransaction({
          coreRoot,
          configDir: hostAConfig,
          localHostId: "host-a-id",
          boundCandidate: bound,
          channel: "beta",
          betaIntentGeneration: 1,
          stagedSourceDir: stagedV2Dir,
          artifactPath: artifactV2,
        }),
      (err) => err?.code === "signature_verification_required"
    );
    await assert.rejects(
      () =>
        executeMacCoreUpdateTransaction({
          coreRoot,
          configDir: hostAConfig,
          localHostId: "host-a-id",
          boundCandidate: bound,
          channel: "beta",
          betaIntentGeneration: 1,
          stagedSourceDir: stagedV2Dir,
          artifactPath: artifactV2,
          verifySignature: async () => ({ ok: true }),
        }),
      (err) => err?.code === "lifecycle_adapter_required"
    );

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
        version: "1.6.0-beta.64",
        remote_ready: false,
        remote_error: "tunnel_offline",
      }),
      startPreviousHost: async () => ({ ok: true }),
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
    assert.match(`${rForeign.stdout}\n${rForeign.stderr}`, /could not be verified.*It was not replaced\./);
    rmSync(validApp, { recursive: true, force: true });

    // 4d-2 (Finding 7): Dual Oysterun Host.app in BOTH /Applications and ~/Applications fails closed!
    const sysValidApp = join(sysAppsWritable, "Oysterun Host.app");
    mkdirSync(join(sysValidApp, "Contents"), { recursive: true });
    mkdirSync(join(validApp, "Contents"), { recursive: true });
    const validPlist = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.oysterun.host</string></dict></plist>\n`;
    writeFileSync(join(sysValidApp, "Contents", "Info.plist"), validPlist);
    writeFileSync(join(validApp, "Contents", "Info.plist"), validPlist);
    const rDual = runDry({ OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsWritable });
    assert.notEqual(rDual.status, 0, "Ambiguous dual /Applications + ~/Applications copies must fail closed");
    assert.match(`${rDual.stdout}\n${rDual.stderr}`, /Multiple Oysterun Host\.app copies exist/);
    rmSync(sysValidApp, { recursive: true, force: true });
    rmSync(validApp, { recursive: true, force: true });

    // 4d-3 (Finding 7): With codesign verification enabled, an unsigned or ad-hoc signed bundle
    // with CFBundleIdentifier=com.oysterun.host MUST be rejected (publisher Developer ID check)!
    mkdirSync(join(validApp, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(validApp, "Contents", "Info.plist"), validPlist);
    writeFileSync(join(validApp, "Contents", "MacOS", "OysterunHostApp"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(validApp, "Contents", "MacOS", "OysterunHostApp"), 0o755);
    spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", "com.oysterun.host", validApp], { encoding: "utf8" });
    const rAdhoc = runDry({
      OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR: sysAppsReadOnly,
      OYSTERUN_INSTALL_TEST_MACOS_SKIP_CODESIGN: "0",
    });
    assert.notEqual(rAdhoc.status, 0, "Ad-hoc signed bundle must fail publisher verification");
    assert.match(`${rAdhoc.stdout}\n${rAdhoc.stderr}`, /could not be verified.*It was not replaced\./);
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

test("5. P879 fix-r2 (Findings 1, 2, 6): Atomic first-install Core seeding, manifest packaging of macos_core_update.mjs, and locked standalone P855 uninstall without npm", async () => {
  // Finding 2: Manifest packages macos_core_update.mjs and standalone Core modules!
  assert.ok(npmRequiredToolScripts.includes("macos_core_update.mjs"));
  assert.ok(npmRequiredPackagePaths.includes("tool_scripts/macos_core_update.mjs"));
  assert.ok(npmRequiredPackagePaths.includes("host-service/macos-core-target.mjs"));
  assert.ok(npmRequiredPackagePaths.includes("host-service/macos-login-preference.mjs"));
  assert.ok(npmRequiredPackagePaths.includes("host-service/cli/provision-macos-core.mjs"));

  // Finding 1: OysterunHostApp/main.swift seeds Core and refuses silent embedded-runtime fallback!
  const swiftAppSrc = readFileSync(join(repoRoot, "desktop/macos/OysterunHostApp/main.swift"), "utf8");
  assert.match(swiftAppSrc, /provisionStandaloneCoreFromBundle/);
  assert.match(swiftAppSrc, /provision-macos-core\.mjs/);

  const scratch = mkdtempSync(join(tmpdir(), "p879-fixr2-seed-uninstall-"));
  try {
    const coreRoot = join(scratch, "Core");
    const seedSrc = join(scratch, "app-bundle-runtime");
    const seedLauncher = join(scratch, "bundled-launcher");
    const hostAConfig = join(scratch, "host-a");
    const hostBConfig = join(scratch, "host-b");
    const agentsDir = join(scratch, "LaunchAgents");
    mkdirSync(hostAConfig, { recursive: true, mode: 0o700 });
    mkdirSync(hostBConfig, { recursive: true, mode: 0o700 });
    mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(hostAConfig, "config.json"), JSON.stringify({ local_host_id: "host-a-uuid" }), { mode: 0o600 });
    writeFileSync(join(hostBConfig, "config.json"), JSON.stringify({ local_host_id: "host-b-uuid" }), { mode: 0o600 });

    // Build seedSrc using the exact Oysterun Host.app/Contents/Resources/runtime/ layout:
    // runtime/bin/node, runtime/lib/node_modules/npm/bin/npm-cli.js, runtime/app/...
    mkdirSync(join(seedSrc, "bin"), { recursive: true, mode: 0o700 });
    mkdirSync(join(seedSrc, "lib", "node_modules", "npm", "bin"), { recursive: true, mode: 0o700 });
    mkdirSync(join(seedSrc, "app", "bin"), { recursive: true, mode: 0o700 });
    mkdirSync(join(seedSrc, "app", "host-service"), { recursive: true, mode: 0o700 });
    writeFileSync(join(seedSrc, "bin", "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    chmodSync(join(seedSrc, "bin", "node"), 0o755);
    writeFileSync(join(seedSrc, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "// npm\n", { mode: 0o600 });
    writeFileSync(join(seedSrc, "app", "bin", "oysterun.mjs"), "// cli\n", { mode: 0o755 });
    writeFileSync(join(seedSrc, "app", "host-service", "server.mjs"), "// server\n", { mode: 0o600 });
    writeFileSync(
      join(seedSrc, "app", "package.json"),
      JSON.stringify({ name: "oysterun", version: "1.6.0-beta.65", bin: { oysterun: "bin/oysterun.mjs" } }, null, 2) + "\n",
      { mode: 0o600 }
    );
    writeFileSync(seedLauncher, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    chmodSync(seedLauncher, 0o755);

    // Seed Host A via the real CLI entrypoint (host-service/cli/provision-macos-core.mjs) used by OysterunHostApp & install.sh!
    const cliSeedA = spawnSync(
      process.execPath,
      [
        join(repoRoot, "host-service/cli/provision-macos-core.mjs"),
        "--core-root", coreRoot,
        "--source-runtime", seedSrc,
        "--source-launcher", seedLauncher,
        "--config-dir", hostAConfig,
      ],
      { encoding: "utf8" }
    );
    assert.equal(cliSeedA.status, 0, `provision-macos-core.mjs failed: ${cliSeedA.stderr}`);
    const cliSeedAJson = JSON.parse(cliSeedA.stdout);
    assert.equal(cliSeedAJson.ok, true);
    assert.equal(cliSeedAJson.provisioned, true);
    assert.ok(existsSync(getMacCoreLayoutPaths(coreRoot).catalogPath));
    assert.ok(existsSync(getMacCoreLayoutPaths(coreRoot).launcherBin));
    assert.ok(existsSync(cliSeedAJson.node_bin));
    assert.ok(existsSync(cliSeedAJson.cli_path));
    const seededA = {
      digest: cliSeedAJson.digest,
      versionPaths: getMacCoreVersionPaths(coreRoot, cliSeedAJson.digest),
    };

    const seededB = provisionStandaloneMacCore({
      coreRoot,
      sourceRuntimeDir: seedSrc,
      sourceLauncherBin: seedLauncher,
      configDir: hostBConfig,
    });
    assert.equal(seededB.ok, true);
    assert.equal(seededB.digest, seededA.digest);

    // Finding 6: Stale catalog generation fails closed BEFORE deleting config!
    const npmCalls = [];
    const fakeSpawn = (cmd, args) => {
      npmCalls.push([cmd, args]);
      return { status: 0, stdout: "", stderr: "" };
    };
    const stalePlan = {
      installMode: "macos_standalone_core",
      coreRoot,
      config: hostAConfig,
      root: seededA.versionPaths.appDir,
      cli: seededA.versionPaths.cliPath,
      bin: seededA.versionPaths.cliPath,
      prefix: coreRoot,
      services: [],
      launchers: [],
      user: { uid: process.getuid(), name: userInfo().username },
      childEnv: { ...process.env, OYSTERUN_MAC_LAUNCH_AGENTS_DIR: agentsDir, OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" },
      coreCoexistence: { catalogGeneration: 999999 },
    };
    const staleRes = await executeCompleteUninstall(stalePlan, {
      retireCloud: async () => ({ status: "not_registered" }),
      spawn: fakeSpawn,
      verifyServices: () => {},
      log: () => {},
    });
    assert.equal(staleRes.exitCode, 1);
    assert.equal(existsSync(hostAConfig), true, "Failed standalone uninstall MUST NOT delete config");
    assert.equal(npmCalls.length, 0, "Standalone uninstall MUST NEVER invoke npm");

    // Finding 6: Valid standalone uninstall of Host A with sibling Host B preserves shared Core version & launcher!
    const validPlanA = {
      ...stalePlan,
      coreCoexistence: { catalogGeneration: readMacCoreCatalog(coreRoot).generation },
    };
    const resA = await executeCompleteUninstall(validPlanA, {
      retireCloud: async () => ({ status: "not_registered" }),
      spawn: fakeSpawn,
      verifyServices: () => {},
      log: () => {},
    });
    assert.equal(resA.exitCode, 0, resA.error);
    assert.equal(npmCalls.length, 0, "Standalone uninstall MUST NEVER invoke npm uninstall");
    assert.equal(existsSync(hostAConfig), false, "Target Host A config removed");
    assert.equal(existsSync(hostBConfig), true, "Sibling Host B config preserved");
    assert.equal(resA.steps.cli, "retained_for_sibling_host");
    assert.equal(existsSync(seededA.versionPaths.versionDir), true, "Shared Core version retained for sibling Host B");
    assert.equal(existsSync(getMacCoreLayoutPaths(coreRoot).launcherBin), true, "Shared launcher retained for sibling Host B");

    // Removing the last Host (Host B) prunes the now-unreferenced Core version & launcher without calling npm!
    const validPlanB = {
      ...validPlanA,
      config: hostBConfig,
      coreCoexistence: { catalogGeneration: readMacCoreCatalog(coreRoot).generation },
    };
    const resB = await executeCompleteUninstall(validPlanB, {
      retireCloud: async () => ({ status: "not_registered" }),
      spawn: fakeSpawn,
      verifyServices: () => {},
      log: () => {},
    });
    assert.equal(resB.exitCode, 0, resB.error);
    assert.equal(npmCalls.length, 0, "Last-Host standalone uninstall MUST NEVER invoke npm uninstall");
    assert.equal(existsSync(hostBConfig), false);
    assert.equal(existsSync(seededA.versionPaths.versionDir), false, "Unreferenced Core version pruned after last Host removed");
    assert.equal(existsSync(getMacCoreLayoutPaths(coreRoot).launcherBin), false, "Shared launcher removed after last Host removed");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

async function pickFreePortForCoreTest() {
  return new Promise((resolvePort, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      s.close(() => resolvePort(addr.port));
    });
    s.on("error", reject);
  });
}

function makeRunnableMiniHostCoreTree(baseDir, { digest, version, channel = "beta", failHealth = false } = {}) {
  mkdirSync(join(baseDir, "runtime", "bin"), { recursive: true, mode: 0o700 });
  mkdirSync(join(baseDir, "app", "bin"), { recursive: true, mode: 0o700 });
  mkdirSync(join(baseDir, "app", "host-service"), { recursive: true, mode: 0o700 });

  // Wrapper delegating to real process.execPath so `runtime/bin/node -v` and real HTTP server work cleanly.
  const nodeBin = join(baseDir, "runtime", "bin", "node");
  writeFileSync(nodeBin, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o700 });
  chmodSync(nodeBin, 0o700);

  const serverScript = failHealth
    ? `process.stderr.write("intentional-candidate-crash\\n"); process.exit(1);\n`
    : `
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const port = Number(process.env.OYSTERUN_PORT || 8802);
const cfgDir = process.env.OYSTERUN_CONFIG_DIR;
const server = createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      status: "ok",
      version: ${JSON.stringify(version)},
      host_local_ready: true,
      local_host_id: "real-update-host-id",
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1", () => {
  mkdirSync(join(cfgDir, "runtime"), { recursive: true, mode: 0o700 });
  writeFileSync(join(cfgDir, "runtime", "desktop-host.pid"), JSON.stringify({ pid: process.pid, port, config_dir: cfgDir }), { mode: 0o600 });
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
process.on("SIGINT", () => server.close(() => process.exit(0)));
`;
  writeFileSync(join(baseDir, "app", "host-service", "server.mjs"), serverScript, { mode: 0o600 });

  const cliScript = `
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, "..", "host-service", "server.mjs");
const args = process.argv.slice(2);
if (args[0] === "start") {
  if (!args.includes("--direct") && process.env.OYSTERUN_EXECUTION_AGENT_DIRECT_START !== "1") {
    process.stderr.write("direct-start-flag-missing\\n");
    process.exit(2);
  }
  const child = spawn(process.execPath, [serverPath], {
    env: process.env,
    detached: true,
    stdio: "ignore",
  });
  let exited = null;
  child.on("exit", (code) => { exited = code; });
  child.unref();
  const port = Number(process.env.OYSTERUN_PORT || 8802);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (exited !== null) process.exit(1);
    try {
      const r = await fetch(\`http://127.0.0.1:\${port}/health\`);
      if (r.status === 200) process.exit(0);
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  process.exit(1);
}
process.exit(0);
`;
  writeFileSync(join(baseDir, "app", "bin", "oysterun.mjs"), cliScript, { mode: 0o700 });
  writeFileSync(
    join(baseDir, "app", "package.json"),
    JSON.stringify({
      name: "oysterun",
      version,
      type: "module",
      bin: { oysterun: "bin/oysterun.mjs" },
      oysterun_scheduler_schema_version: 1,
    }, null, 2) + "\n",
    { mode: 0o600 }
  );
  if (digest) {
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
  }
  return baseDir;
}

test("6. P879 fix-r3: >128KB launchctl pipe drain, pre-identity binding migration, Ed25519+tar real update/rollback, preflight --config-dir validation, and install.sh Core parity", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-fixr3-all-"));
  const spawnedChildren = [];
  try {
    // 6a. Real macOS version detection (never silently hardcoded 14.0 on Darwin; null fails closed)
    if (process.platform === "darwin") {
      const detected = detectRunningMacOsVersion({ env: {} });
      assert.ok(detected && /^\d+(?:\.\d+)*$/.test(detected), `Expected real sw_vers macOS version, got ${detected}`);
    }
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    // 6b. Real Ed25519 signature verification rejects arbitrary nonempty text & accepts genuine signature!
    const sampleIdx = {
      schema: MACOS_CORE_RELEASE_INDEX_SCHEMA,
      sequence: 42,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      releases: [],
      signature: "not-invalid-but-forged-plaintext",
    };
    assert.equal(verifySignedMacCoreReleaseIndex(sampleIdx, { publicKeyPem: pubPem }), false, "Forged plaintext signature MUST fail");
    sampleIdx.signature = signMacCoreReleaseIndex(sampleIdx, privPem);
    assert.equal(verifySignedMacCoreReleaseIndex(sampleIdx, { publicKeyPem: pubPem }), true, "Genuine Ed25519 signature must pass");
    assert.equal(
      verifySignedMacCoreReleaseIndex({ ...sampleIdx, sequence: 43 }, { publicKeyPem: pubPem }),
      false,
      "Tampered payload must fail Ed25519 verification"
    );

    // 6c. Port-only config/host.json stub + config.json local_host_id + pre-identity binding migration!
    const coreRoot = join(scratch, "Core");
    const cfgDir = join(scratch, "cfg-migrate");
    mkdirSync(join(cfgDir, "config"), { recursive: true, mode: 0o700 });
    const v1Digest = "11112222333344445555666677778888";
    const v1Paths = getMacCoreVersionPaths(coreRoot, v1Digest);
    makeRunnableMiniHostCoreTree(v1Paths.versionDir, { digest: v1Digest, version: "1.6.0-beta.63" });
    // Seed BEFORE local_host_id exists (pre-identity seed binding).
    const preSeed = adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir: cfgDir,
      localHostId: null,
      channel: "beta",
      candidateDigest: v1Digest,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
    });
    // Now create BOTH a port-only config/host.json stub AND config.json carrying real local_host_id!
    const livePort = await pickFreePortForCoreTest();
    writeFileSync(join(cfgDir, "config", "host.json"), JSON.stringify({ port: livePort }), { mode: 0o600 });
    writeFileSync(join(cfgDir, "config.json"), JSON.stringify({ local_host_id: "real-update-host-id" }), { mode: 0o600 });
    assert.equal(readLocalHostIdFromConfigDir(cfgDir), "real-update-host-id", "Port-only host.json stub must NOT shadow config.json local_host_id");
    const expectedRealOpaque = computeOpaqueHostId({ configDir: cfgDir, localHostId: "real-update-host-id" });
    assert.notEqual(expectedRealOpaque, preSeed.opaqueHostId);
    const resolvedBeforeMigrate = resolveHostCoreTarget({ coreRoot, configDir: cfgDir });
    assert.equal(resolvedBeforeMigrate.opaqueHostId, expectedRealOpaque, "resolveHostCoreTarget must return canonical real opaqueHostId");
    const migRes = migratePreIdentityHostBinding({ coreRoot, configDir: cfgDir });
    assert.equal(migRes.migrated, true);
    assert.equal(migRes.opaqueHostId, expectedRealOpaque);
    assert.equal(Object.keys(readMacCoreCatalog(coreRoot).hosts).length, 1, "Pre-identity key must be retired without duplicates");

    if (process.platform === "darwin") {
      // 6d. CoreLauncher: >180 KB launchctl stdout NEVER deadlocks, pre-identity resolve matches Node, and helper failure is NOT masked!
      const launcherBin = join(scratch, "oysterun-core-launcher");
      const buildL = spawnSync(
        "swiftc",
        ["-framework", "CryptoKit", "-framework", "Foundation", "-o", launcherBin, join(repoRoot, "desktop/macos/CoreLauncher/main.swift")],
        { encoding: "utf8" }
      );
      assert.equal(buildL.status, 0, buildL.stderr);

      const swiftResolve = spawnSync(launcherBin, ["resolve", "--config-dir", cfgDir], {
        encoding: "utf8",
        env: { ...process.env, OYSTERUN_MACOS_CORE_ROOT: coreRoot },
      });
      assert.equal(swiftResolve.status, 0, swiftResolve.stderr);
      assert.equal(JSON.parse(swiftResolve.stdout).opaque_host_id, expectedRealOpaque);

      // >180 KB stdout mock launchctl script (exceeds macOS 64 KB pipe buffer by ~3x!)
      const bigLaunchctl = join(scratch, "big-launchctl.sh");
      writeFileSync(
        bigLaunchctl,
        `#!/bin/sh\n"${process.execPath}" -e 'process.stdout.write("x".repeat(185000) + "\\n\\tasid = 100777\\n")'\n`,
        { mode: 0o755 }
      );
      chmodSync(bigLaunchctl, 0o755);
      // Run login-trigger with >180 KB launchctl output and missing login state -> should drain cleanly without deadlock!
      const trigRes = spawnSync(launcherBin, ["login-trigger", "--config-dir", cfgDir], {
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          OYSTERUN_MACOS_CORE_ROOT: coreRoot,
          OYSTERUN_LAUNCHCTL_BIN: bigLaunchctl,
          OYSTERUN_BOOT_ID: "TEST-BOOT-PIPE-1",
          OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1",
          OYSTERUN_SKIP_GUI_ATTACH: "1",
        },
      });
      // Claim helper cannot find host-service/macos-login-preference.mjs in mini tree -> MUST exit non-zero (NOT mask failure as exit 0)!
      assert.notEqual(trigRes.status, 0, "login-trigger must NOT mask claim helper failure as exit 0");
      assert.notEqual(trigRes.signal, "SIGTERM", "login-trigger must NOT deadlock on >180 KB launchctl pipe");
      assert.match(trigRes.stderr, /claim helper failed/i);
    }

    // 6e. Packaged macos_core_update.mjs CLI:
    //     (i) 40-byte inert payload MUST fail closed (zero commit)!
    //     (ii) Real signed Ed25519 index + real tar.gz archive + real live v1 Host -> REAL stop v1, launch v2, verify live /health, commit!
    //     (iii) Failing v3 candidate -> REAL rollback & restart of live v2 Host!
    const pubKeyPath = join(scratch, "release-pub.pem");
    writeFileSync(pubKeyPath, pubPem, { mode: 0o600 });
    const updaterCli = join(repoRoot, "tool_scripts", "macos_core_update.mjs");

    // Start live v1 Host on livePort (detached so it does not stay an unreaped zombie under spawnSync)
    const v1Proc = spawn(v1Paths.nodeBin, [v1Paths.serverPath], {
      env: { ...process.env, OYSTERUN_CONFIG_DIR: cfgDir, OYSTERUN_PORT: String(livePort) },
      detached: true,
      stdio: "ignore",
    });
    v1Proc.unref();
    spawnedChildren.push(v1Proc);
    let v1Up = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${livePort}/health`);
        if (r.status === 200) {
          v1Up = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(v1Up, true, "Live v1 mini-Host failed to start");

    // (i) 40-byte inert payload + non-runnable staged dir -> MUST reject with zero commit!
    const inertArt = join(scratch, "inert.bin");
    writeFileSync(inertArt, "synthetic-verified-macos-core-v2-payload");
    const inertSha = createHash("sha256").update(readFileSync(inertArt)).digest("hex");
    const inertStaged = join(scratch, "inert-staged");
    makeSyntheticCoreTree(inertStaged, { digest: inertSha.slice(0, 32), version: "1.6.0-beta.64" });
    const inertIdx = {
      schema: MACOS_CORE_RELEASE_INDEX_SCHEMA,
      sequence: 50,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      releases: [{
        channel: "beta",
        platform: "darwin",
        arch: process.arch,
        version: "1.6.0-beta.64",
        min_macos: "13.0",
        size_bytes: readFileSync(inertArt).length,
        sha256: inertSha,
      }],
    };
    inertIdx.signature = signMacCoreReleaseIndex(inertIdx, privPem);
    const inertIdxPath = join(scratch, "inert-index.json");
    writeFileSync(inertIdxPath, JSON.stringify(inertIdx));
    const checkInert = spawnSync(
      process.execPath,
      [updaterCli, "check", "--core-root", coreRoot, "--config-dir", cfgDir, "--channel", "beta", "--index-path", inertIdxPath, "--public-key-path", pubKeyPath, "--macos-version", "15.0"],
      { encoding: "utf8" }
    );
    assert.equal(checkInert.status, 0, checkInert.stderr);
    const applyInert = spawnSync(
      process.execPath,
      [updaterCli, "apply", "--core-root", coreRoot, "--config-dir", cfgDir, "--channel", "beta", "--index-path", inertIdxPath, "--artifact-path", inertArt, "--staged-source", inertStaged, "--public-key-path", pubKeyPath],
      { encoding: "utf8", env: { ...process.env, OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" } }
    );
    assert.notEqual(applyInert.status, 0, "40-byte inert payload MUST be rejected by CLI apply");
    assert.equal(resolveHostCoreTarget({ coreRoot, configDir: cfgDir }).digest, v1Digest, "Inert payload must NOT commit");

    // (ii) Real signed tar.gz v2 runnable candidate -> REAL stop v1, launch v2, verify live /health, commit!
    const v2StageSrc = join(scratch, "v2-src");
    makeRunnableMiniHostCoreTree(v2StageSrc, { version: "1.6.0-beta.64" });
    const v2TreeSha = computeMacCoreTreeDigest(v2StageSrc);
    const v2Tar = join(scratch, "core-v2.tar.gz");
    const tarRes = spawnSync("/usr/bin/tar", ["-czf", v2Tar, "-C", v2StageSrc, "."], { encoding: "utf8" });
    assert.equal(tarRes.status, 0, tarRes.stderr);
    const v2ArtSha = createHash("sha256").update(readFileSync(v2Tar)).digest("hex");
    const v2Digest = v2ArtSha.slice(0, 32);
    const v2Idx = {
      schema: MACOS_CORE_RELEASE_INDEX_SCHEMA,
      sequence: 51,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      releases: [{
        channel: "beta",
        platform: "darwin",
        arch: process.arch,
        version: "1.6.0-beta.64",
        min_macos: "13.0",
        size_bytes: readFileSync(v2Tar).length,
        sha256: v2ArtSha,
        tree_sha256: v2TreeSha,
      }],
    };
    v2Idx.signature = signMacCoreReleaseIndex(v2Idx, privPem);
    const v2IdxPath = join(scratch, "v2-index.json");
    writeFileSync(v2IdxPath, JSON.stringify(v2Idx));
    const checkV2 = spawnSync(
      process.execPath,
      [updaterCli, "check", "--core-root", coreRoot, "--config-dir", cfgDir, "--channel", "beta", "--index-path", v2IdxPath, "--public-key-path", pubKeyPath, "--macos-version", "15.0"],
      { encoding: "utf8" }
    );
    assert.equal(checkV2.status, 0, checkV2.stderr);
    const applyV2 = spawnSync(
      process.execPath,
      [updaterCli, "apply", "--core-root", coreRoot, "--config-dir", cfgDir, "--channel", "beta", "--index-path", v2IdxPath, "--artifact-path", v2Tar, "--public-key-path", pubKeyPath],
      { encoding: "utf8", env: { ...process.env, OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" } }
    );
    assert.equal(applyV2.status, 0, `Real CLI apply v2 failed: ${applyV2.stderr}\n${applyV2.stdout}`);
    const v2Receipt = JSON.parse(applyV2.stdout);
    assert.equal(v2Receipt.status, "committed");
    assert.equal(v2Receipt.active_digest, v2Digest);
    // Confirm live HTTP /health is ACTUALLY serving v2 (not v1)!
    const liveHealthV2 = await (await fetch(`http://127.0.0.1:${livePort}/health`)).json();
    assert.equal(liveHealthV2.version, "1.6.0-beta.64");

    // (iii) Failing v3 candidate -> REAL rollback back to live v2!
    const v3StageSrc = join(scratch, "v3-crash-src");
    makeRunnableMiniHostCoreTree(v3StageSrc, { version: "1.6.0-beta.65", failHealth: true });
    const v3TreeSha = computeMacCoreTreeDigest(v3StageSrc);
    const v3Tar = join(scratch, "core-v3.tar.gz");
    assert.equal(spawnSync("/usr/bin/tar", ["-czf", v3Tar, "-C", v3StageSrc, "."], { encoding: "utf8" }).status, 0);
    const v3ArtSha = createHash("sha256").update(readFileSync(v3Tar)).digest("hex");
    const v3Idx = {
      schema: MACOS_CORE_RELEASE_INDEX_SCHEMA,
      sequence: 52,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      releases: [{
        channel: "beta",
        platform: "darwin",
        arch: process.arch,
        version: "1.6.0-beta.65",
        min_macos: "13.0",
        size_bytes: readFileSync(v3Tar).length,
        sha256: v3ArtSha,
        tree_sha256: v3TreeSha,
      }],
    };
    v3Idx.signature = signMacCoreReleaseIndex(v3Idx, privPem);
    const v3IdxPath = join(scratch, "v3-index.json");
    writeFileSync(v3IdxPath, JSON.stringify(v3Idx));
    assert.equal(
      spawnSync(
        process.execPath,
        [updaterCli, "check", "--core-root", coreRoot, "--config-dir", cfgDir, "--channel", "beta", "--index-path", v3IdxPath, "--public-key-path", pubKeyPath, "--macos-version", "15.0"],
        { encoding: "utf8" }
      ).status,
      0
    );
    const applyV3 = spawnSync(
      process.execPath,
      [updaterCli, "apply", "--core-root", coreRoot, "--config-dir", cfgDir, "--channel", "beta", "--index-path", v3IdxPath, "--artifact-path", v3Tar, "--public-key-path", pubKeyPath],
      { encoding: "utf8", env: { ...process.env, OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" } }
    );
    assert.notEqual(applyV3.status, 0, "Rolled-back update should exit non-zero");
    const v3Receipt = JSON.parse(applyV3.stdout);
    assert.equal(v3Receipt.status, "rolled_back");
    assert.equal(v3Receipt.active_digest, v2Digest);
    const liveHealthAfterRollback = await (await fetch(`http://127.0.0.1:${livePort}/health`)).json();
    assert.equal(liveHealthAfterRollback.version, "1.6.0-beta.64", "Previous v2 Host must actually be restored and live after rollback");

    // Cleanly stop the live v2 Host spawned during the test
    try {
      const pidObj = JSON.parse(readFileSync(join(cfgDir, "runtime", "desktop-host.pid"), "utf8"));
      if (pidObj?.pid) process.kill(pidObj.pid, "SIGTERM");
    } catch {}

    // 6f. preflightCompleteUninstall rejects conflicting launcher --config-dir plist even when env matches!
    if (process.platform === "darwin") {
      const uninstScratch = join(scratch, "uninst-preflight");
      const uninstCore = join(uninstScratch, "Core");
      const uninstCfg = join(uninstScratch, "target-cfg");
      const otherCfg = join(uninstScratch, "other-cfg");
      mkdirSync(uninstCfg, { recursive: true, mode: 0o700 });
      mkdirSync(otherCfg, { recursive: true, mode: 0o700 });
      const uDigest = "99998888777766665555444433332222";
      const uPaths = getMacCoreVersionPaths(uninstCore, uDigest);
      makeSyntheticCoreTree(uPaths.versionDir, { digest: uDigest, version: "1.6.0-beta.65" });
      mkdirSync(getMacCoreLayoutPaths(uninstCore).launcherDir, { recursive: true, mode: 0o700 });
      const uLauncher = getMacCoreLayoutPaths(uninstCore).launcherBin;
      writeFileSync(uLauncher, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      adoptOrRegisterHostCoreVersion({
        coreRoot: uninstCore,
        configDir: uninstCfg,
        localHostId: "uninst-host-id",
        candidateDigest: uDigest,
        candidateMetadata: { version: "1.6.0-beta.65", channel: "beta" },
      });
      const fakePlistPath = join(uninstScratch, "com.oysterun.host.plist");
      writeFileSync(
        fakePlistPath,
        `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>com.oysterun.host</string><key>ProgramArguments</key><array><string>${uLauncher}</string><string>run-host</string><string>--config-dir</string><string>${otherCfg}</string></array><key>EnvironmentVariables</key><dict><key>OYSTERUN_CONFIG_DIR</key><string>${uninstCfg}</string></dict></dict></plist>\n`,
        { mode: 0o600 }
      );
      const fakeResolveServices = () => [
        { name: "production", label: "com.oysterun.host", config: uninstCfg, plist: fakePlistPath, pidFile: join(uninstCfg, "run/p.pid"), originFile: join(uninstCfg, "run/o.tsv"), pid: null },
      ];
      assert.throws(
        () =>
          preflightCompleteUninstall({
            cliPath: uPaths.cliPath,
            configDir: uninstCfg,
            stack: "production",
            env: {
              ...process.env,
              OYSTERUN_MACOS_CORE_ROOT: uninstCore,
              OYSTERUN_NODE_BIN: process.execPath,
              OYSTERUN_NPM_CLI: uPaths.npmCli,
            },
            resolveServices: fakeResolveServices,
          }),
        /Selected service definition belongs to another package\/config\/user/,
        "Conflicting launcher --config-dir plist MUST fail preflightCompleteUninstall"
      );

      // Matching --config-dir passes preflight!
      writeFileSync(
        fakePlistPath,
        `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>com.oysterun.host</string><key>ProgramArguments</key><array><string>${uLauncher}</string><string>run-host</string><string>--config-dir</string><string>${uninstCfg}</string></array><key>EnvironmentVariables</key><dict><key>OYSTERUN_CONFIG_DIR</key><string>${uninstCfg}</string></dict></dict></plist>\n`,
        { mode: 0o600 }
      );
      const okPlan = preflightCompleteUninstall({
        cliPath: uPaths.cliPath,
        configDir: uninstCfg,
        stack: "production",
        env: {
          ...process.env,
          OYSTERUN_MACOS_CORE_ROOT: uninstCore,
          OYSTERUN_NODE_BIN: process.execPath,
          OYSTERUN_NPM_CLI: uPaths.npmCli,
        },
        resolveServices: fakeResolveServices,
      });
      assert.equal(okPlan.installMode, "macos_standalone_core");
    }

    // 6g. install.sh parity check: standalone macOS Core routes service:install & onboard via standalone launcher!
    const installShSrc = readFileSync(join(repoRoot, "static/site_source/downloads/install.sh"), "utf8");
    assert.match(installShSrc, /"\$macos_standalone_launcher_bin" cli service:install --stack production/);
    assert.match(installShSrc, /"\$macos_standalone_launcher_bin" cli onboard --channel "\$selected_channel"/);
  } finally {
    for (const c of spawnedChildren) {
      try {
        if (c.exitCode === null) c.kill("SIGTERM");
      } catch {}
    }
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("7. P879 fix-r4: positive /health identity+version+listener ownership, verified per-PID stop continuity, and verify-before-extract/exec order", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-fixr4-safety-"));
  const spawned = [];
  const origKill = process.kill;
  try {
    // --- 7a. Fix 1a: Real lifecycle adapter MUST reject ID-only, version-only, neither, AND unrelated loopback listener ---
    const fakeCoreRoot = join(scratch, "core-health");
    const fakeCfgDir = join(scratch, "cfg-health");
    mkdirSync(fakeCoreRoot, { recursive: true, mode: 0o700 });
    mkdirSync(fakeCfgDir, { recursive: true, mode: 0o700 });
    const fakeCli = join(scratch, "noop-start.mjs");
    writeFileSync(fakeCli, 'if (process.argv.slice(2).join(" ") !== "start --direct") process.exit(2);\n', { mode: 0o700 });

    let healthFields = {};
    const unrelatedSrv = createHttpServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ status: "ok", host_local_ready: true, ...healthFields }));
    });
    await new Promise((ok) => unrelatedSrv.listen(0, "127.0.0.1", ok));
    const unrelatedPort = unrelatedSrv.address().port;
    try {
      const adapter = createRealMacCoreLifecycleAdapters({
        coreRoot: fakeCoreRoot,
        configDir: fakeCfgDir,
        localHostId: "fixture-879",
        env: { ...process.env, OYSTERUN_PORT: String(unrelatedPort), OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" },
        healthTimeoutMs: 1200,
        stopTimeoutMs: 500,
      });
      const cases = [
        { label: "unrelated-listener-matching-fields", fields: { local_host_id: "fixture-879", version: "1.6.0-beta.64" } },
        { label: "id-only-missing-version", fields: { local_host_id: "fixture-879" } },
        { label: "version-only-missing-id", fields: { version: "1.6.0-beta.64" } },
        { label: "neither-id-nor-version", fields: {} },
      ];
      for (const c of cases) {
        healthFields = c.fields;
        const res = await adapter.startAndVerifyCandidate({
          opaqueHostId: "opaque-fixture-879",
          versionPaths: { appDir: scratch, cliPath: fakeCli, nodeBin: process.execPath },
          targetVersion: "1.6.0-beta.64",
        });
        assert.equal(res.ok, false, `startAndVerifyCandidate MUST reject ${c.label}`);
        assert.equal(res.host_local_ready, false, `host_local_ready must be false for ${c.label}`);
      }
    } finally {
      await new Promise((ok) => unrelatedSrv.close(ok));
    }

    // --- 7b. Fix 1b: executeMacCoreUpdateTransaction MUST reject omitted/mismatched local_host_id or version (zero commit) ---
    const txCoreRoot = join(scratch, "core-tx");
    const txCfgDir = join(scratch, "cfg-tx");
    mkdirSync(txCfgDir, { recursive: true, mode: 0o700 });
    const v1Digest = "aaaabbbbccccdddd1111222233334444";
    makeSyntheticCoreTree(getMacCoreVersionPaths(txCoreRoot, v1Digest).versionDir, {
      digest: v1Digest,
      version: "1.6.0-beta.63",
    });
    adoptOrRegisterHostCoreVersion({
      coreRoot: txCoreRoot,
      configDir: txCfgDir,
      localHostId: "tx-host-879",
      channel: "beta",
      candidateDigest: v1Digest,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
    });
    const txArt = join(scratch, "tx-v2.bin");
    writeFileSync(txArt, "synthetic-tx-v2-artifact");
    const txArtSha = createHash("sha256").update(readFileSync(txArt)).digest("hex");
    const txStaged = join(scratch, "tx-staged-v2");
    makeSyntheticCoreTree(txStaged, { digest: txArtSha.slice(0, 32), version: "1.6.0-beta.64" });
    const txBound = createBoundMacCoreCandidate({
      uid: process.getuid(),
      opaqueHostId: computeOpaqueHostId({ configDir: txCfgDir, localHostId: "tx-host-879" }),
      sourceDigest: v1Digest,
      sourceVersion: "1.6.0-beta.63",
      channel: "beta",
      betaIntentGeneration: 1,
      sequence: 10,
      candidate: {
        version: "1.6.0-beta.64",
        sha256: txArtSha,
        size_bytes: readFileSync(txArt).length,
        arch: process.arch,
        min_macos: "13.0",
      },
    });
    for (const badHealth of [
      { ok: true, status: "ok", host_local_ready: true, local_host_id: "tx-host-879" }, // missing version
      { ok: true, status: "ok", host_local_ready: true, version: "1.6.0-beta.64" }, // missing local_host_id
      { ok: true, status: "ok", host_local_ready: true }, // neither
      { ok: true, status: "ok", host_local_ready: true, local_host_id: "tx-host-879", version: "1.6.0-beta.63" }, // wrong version
      { ok: true, status: "ok", host_local_ready: true, local_host_id: "wrong-host", version: "1.6.0-beta.64" }, // wrong ID
    ]) {
      const receipt = await executeMacCoreUpdateTransaction({
        coreRoot: txCoreRoot,
        configDir: txCfgDir,
        localHostId: "tx-host-879",
        boundCandidate: txBound,
        channel: "beta",
        betaIntentGeneration: 1,
        stagedSourceDir: txStaged,
        artifactPath: txArt,
        verifySignature: async () => ({ ok: true }),
        stopCurrentHost: async () => ({ stopped: true }),
        startAndVerifyCandidate: async () => badHealth,
        startPreviousHost: async () => ({ ok: true }),
      });
      assert.equal(receipt.status, "rolled_back", `Incomplete/mismatched health must NOT commit: ${JSON.stringify(badHealth)}`);
      assert.equal(
        resolveHostCoreTarget({ coreRoot: txCoreRoot, configDir: txCfgDir, localHostId: "tx-host-879" }).digest,
        v1Digest,
        "Active digest must remain v1 after rejected health"
      );
    }

    // --- 7c. Fix 2: Stale PID file pointing to unrelated /bin/sleep AND sibling-config Host -> ZERO signals sent! ---
    const stalePort = await pickFreePortForCoreTest();
    const staleCfgDir = join(scratch, "cfg-stale-pid");
    mkdirSync(join(staleCfgDir, "run"), { recursive: true, mode: 0o700 });
    const sleepChild = spawn("/bin/sleep", ["55"]);
    spawned.push(sleepChild);
    await once(sleepChild, "spawn");
    writeFileSync(join(staleCfgDir, "run", "oysterun-host.pid"), `${sleepChild.pid}\n`, { mode: 0o600 });

    // Also start a sibling mini-Host running with a DIFFERENT OYSTERUN_CONFIG_DIR and put its PID in desktop-host.pid!
    const siblingCfgDir = join(scratch, "cfg-sibling-other");
    mkdirSync(siblingCfgDir, { recursive: true, mode: 0o700 });
    const siblingPort = await pickFreePortForCoreTest();
    const siblingTree = join(scratch, "sibling-tree");
    makeRunnableMiniHostCoreTree(siblingTree, { digest: "eeeeeeee111122223333444455556666", version: "1.6.0-beta.63" });
    const siblingChild = spawn(join(siblingTree, "runtime", "bin", "node"), [join(siblingTree, "app", "host-service", "server.mjs")], {
      env: { ...process.env, OYSTERUN_CONFIG_DIR: siblingCfgDir, OYSTERUN_PORT: String(siblingPort) },
      stdio: "ignore",
    });
    spawned.push(siblingChild);
    await once(siblingChild, "spawn");
    let siblingReady = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${siblingPort}/health`);
        if (r.status === 200) {
          siblingReady = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(siblingReady, true, "Sibling mini-Host should come up");
    mkdirSync(join(staleCfgDir, "runtime"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(staleCfgDir, "runtime", "desktop-host.pid"),
      JSON.stringify({ pid: siblingChild.pid, port: stalePort, config_dir: staleCfgDir }),
      { mode: 0o600 }
    );

    const signalsSent = [];
    process.kill = (pid, sig) => {
      if (sig === 0) return origKill.call(process, pid, 0);
      signalsSent.push({ pid, sig });
      return true;
    };
    let stopResult;
    try {
      const stopAdapter = createRealMacCoreLifecycleAdapters({
        coreRoot: fakeCoreRoot,
        configDir: staleCfgDir,
        localHostId: "fixture-879",
        env: { ...process.env, OYSTERUN_PORT: String(stalePort), OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" },
        stopTimeoutMs: 850,
      });
      stopResult = await stopAdapter.stopCurrentHost({ opaqueHostId: "fixture-stale", currentTarget: { binding: {} } });
    } finally {
      process.kill = origKill;
    }
    assert.deepEqual(signalsSent, [], "Real stop adapter MUST send ZERO SIGTERM/SIGKILL signals to unrelated sleep or sibling Host");
    assert.equal(stopResult.stopped, true);
    assert.ok(stopResult.ignored_unowned_pids.includes(sleepChild.pid));
    assert.ok(stopResult.ignored_unowned_pids.includes(siblingChild.pid));
    assert.equal(sleepChild.exitCode, null, "Unrelated sleep process must remain alive untouched");
    assert.equal(sleepChild.signalCode, null, "Unrelated sleep process must remain unsignaled");
    assert.equal(siblingChild.exitCode, null, "Sibling Host process must remain alive untouched");

    // --- 7d. Fix 3: Strict cryptographic verification BEFORE extraction and BEFORE staged `node -v` execution ---
    const probeLog = join(scratch, "node-probe-invocations.log");
    const makeProbeTree = (dir, version = "1.6.0-beta.66") => {
      mkdirSync(join(dir, "runtime", "bin"), { recursive: true, mode: 0o700 });
      mkdirSync(join(dir, "app", "bin"), { recursive: true, mode: 0o700 });
      mkdirSync(join(dir, "app", "host-service"), { recursive: true, mode: 0o700 });
      writeFileSync(
        join(dir, "runtime", "bin", "node"),
        `#!/bin/sh\necho INVOKED >> "${probeLog}"\necho v22.23.3\n`,
        { mode: 0o700 }
      );
      chmodSync(join(dir, "runtime", "bin", "node"), 0o700);
      writeFileSync(join(dir, "app", "bin", "oysterun.mjs"), "// cli\n", { mode: 0o700 });
      writeFileSync(join(dir, "app", "host-service", "server.mjs"), "// server\n", { mode: 0o600 });
      writeFileSync(join(dir, "app", "package.json"), JSON.stringify({ name: "oysterun", version }), { mode: 0o600 });
      return dir;
    };

    const goodTree = makeProbeTree(join(scratch, "good-tree"));
    const goodTreeDigest = computeMacCoreTreeDigest(goodTree);
    const goodTar = join(scratch, "good-core.tar.gz");
    assert.equal(spawnSync("/usr/bin/tar", ["-czf", goodTar, "-C", goodTree, "."], { encoding: "utf8" }).status, 0);
    const goodTarBytes = readFileSync(goodTar);
    const goodTarSha = createHash("sha256").update(goodTarBytes).digest("hex");

    // Tampered staged tree (extra file changes tree digest) -> MUST reject BEFORE executing runtime/bin/node!
    const tamperedTree = makeProbeTree(join(scratch, "tampered-tree"));
    writeFileSync(join(tamperedTree, "app", "evil.txt"), "tampered\n");

    const rTreeMismatch = verifyMacCoreArtifactAndStagedTree({
      artifactPath: goodTar,
      stagedSourceDir: tamperedTree,
      boundCandidate: {
        size_bytes: goodTarBytes.length,
        target_sha256: goodTarSha,
        tree_sha256: goodTreeDigest,
      },
    });
    assert.equal(rTreeMismatch.ok, false);
    assert.equal(rTreeMismatch.code, "staged_tree_digest_mismatch");
    assert.equal(existsSync(probeLog), false, "Probe node binary MUST NOT be executed when tree_sha256 mismatches");

    const rArchiveMismatch = verifyMacCoreArtifactAndStagedTree({
      artifactPath: goodTar,
      stagedSourceDir: tamperedTree,
      boundCandidate: {
        size_bytes: goodTarBytes.length,
        target_sha256: goodTarSha,
      },
    });
    assert.equal(rArchiveMismatch.ok, false);
    assert.equal(rArchiveMismatch.code, "staged_tree_artifact_mismatch");
    assert.equal(existsSync(probeLog), false, "Probe node binary MUST NOT be executed when archive tree mismatches");

    const tamperedArt = join(scratch, "tampered-core.tar.gz");
    writeFileSync(tamperedArt, Buffer.concat([goodTarBytes.subarray(0, goodTarBytes.length - 1), Buffer.from([goodTarBytes[goodTarBytes.length - 1] ^ 0xff])]));
    const rArtMismatch = verifyMacCoreArtifactAndStagedTree({
      artifactPath: tamperedArt,
      stagedSourceDir: goodTree,
      boundCandidate: {
        size_bytes: goodTarBytes.length,
        target_sha256: goodTarSha,
        tree_sha256: goodTreeDigest,
      },
    });
    assert.equal(rArtMismatch.ok, false);
    assert.equal(rArtMismatch.code, "artifact_sha256_mismatch");
    assert.equal(existsSync(probeLog), false, "Probe node binary MUST NOT be executed when artifact SHA-256 mismatches");

    // Helper sanity: verifyMacCoreArtifactIntegrity rejects tampered artifact cleanly
    assert.equal(
      verifyMacCoreArtifactIntegrity({
        artifactPath: tamperedArt,
        boundCandidate: { size_bytes: goodTarBytes.length, target_sha256: goodTarSha },
      }).code,
      "artifact_sha256_mismatch"
    );

    // CLI apply with tampered archive (no --staged-source) MUST fail BEFORE creating any extraction temp dir or invoking tar!
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const cliPubPath = join(scratch, "cli-pub.pem");
    writeFileSync(cliPubPath, pubPem, { mode: 0o600 });
    const cliCoreRoot = join(scratch, "cli-order-core");
    const cliCfgDir = join(scratch, "cli-order-cfg");
    mkdirSync(cliCfgDir, { recursive: true, mode: 0o700 });
    const cliV1Digest = "12345678123456781234567812345678";
    makeSyntheticCoreTree(getMacCoreVersionPaths(cliCoreRoot, cliV1Digest).versionDir, {
      digest: cliV1Digest,
      version: "1.6.0-beta.63",
    });
    adoptOrRegisterHostCoreVersion({
      coreRoot: cliCoreRoot,
      configDir: cliCfgDir,
      localHostId: "cli-order-host",
      channel: "beta",
      candidateDigest: cliV1Digest,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
    });
    const cliIdx = {
      schema: MACOS_CORE_RELEASE_INDEX_SCHEMA,
      sequence: 70,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      releases: [{
        channel: "beta",
        platform: "darwin",
        arch: process.arch,
        version: "1.6.0-beta.66",
        min_macos: "13.0",
        size_bytes: goodTarBytes.length,
        sha256: goodTarSha,
        tree_sha256: goodTreeDigest,
      }],
    };
    cliIdx.signature = signMacCoreReleaseIndex(cliIdx, privPem);
    const cliIdxPath = join(scratch, "cli-order-index.json");
    writeFileSync(cliIdxPath, JSON.stringify(cliIdx));
    const updaterCli = join(repoRoot, "tool_scripts", "macos_core_update.mjs");
    const cliCheck = spawnSync(
      process.execPath,
      [updaterCli, "check", "--core-root", cliCoreRoot, "--config-dir", cliCfgDir, "--channel", "beta", "--index-path", cliIdxPath, "--public-key-path", cliPubPath, "--macos-version", "15.0"],
      { encoding: "utf8" }
    );
    assert.equal(cliCheck.status, 0, cliCheck.stderr);

    // Put a decoy invalid/tampered tar at tamperedArt and isolate TMPDIR to assert ZERO extraction attempts!
    const isolatedTmp = join(scratch, "isolated-tmp");
    mkdirSync(isolatedTmp, { recursive: true, mode: 0o700 });
    const cliApplyTampered = spawnSync(
      process.execPath,
      [updaterCli, "apply", "--core-root", cliCoreRoot, "--config-dir", cliCfgDir, "--channel", "beta", "--artifact-path", tamperedArt, "--index-path", cliIdxPath, "--public-key-path", cliPubPath],
      { encoding: "utf8", env: { ...process.env, TMPDIR: isolatedTmp, OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" } }
    );
    assert.notEqual(cliApplyTampered.status, 0, "Tampered artifact MUST fail CLI apply");
    assert.match(cliApplyTampered.stderr, /artifact_sha256_mismatch/);
    assert.deepEqual(readdirSync(isolatedTmp), [], "CLI apply MUST NOT create any extraction dir before verifying artifact SHA-256");

    // Tampered release index signature passed to CLI apply -> MUST fail BEFORE extraction even with valid archive!
    const badIdxPath = join(scratch, "cli-bad-index.json");
    writeFileSync(badIdxPath, JSON.stringify({ ...cliIdx, sequence: 71 }));
    const cliApplyBadIdx = spawnSync(
      process.execPath,
      [updaterCli, "apply", "--core-root", cliCoreRoot, "--config-dir", cliCfgDir, "--channel", "beta", "--artifact-path", goodTar, "--index-path", badIdxPath, "--public-key-path", cliPubPath],
      { encoding: "utf8", env: { ...process.env, TMPDIR: isolatedTmp, OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" } }
    );
    assert.notEqual(cliApplyBadIdx.status, 0, "Tampered release index signature MUST fail CLI apply");
    assert.match(cliApplyBadIdx.stderr, /invalid_index_signature/);
    assert.deepEqual(readdirSync(isolatedTmp), [], "CLI apply MUST NOT extract archive when release index signature fails");

    // Positive control: fully verified artifact + matching tree_sha256 DOES reach node -v probe!
    const rVerified = verifyMacCoreArtifactAndStagedTree({
      artifactPath: goodTar,
      stagedSourceDir: goodTree,
      boundCandidate: {
        size_bytes: goodTarBytes.length,
        target_sha256: goodTarSha,
        tree_sha256: goodTreeDigest,
      },
    });
    assert.equal(rVerified.ok, true);
    assert.equal(readFileSync(probeLog, "utf8").trim(), "INVOKED", "Verified tree should run staged node -v probe once");
  } finally {
    process.kill = origKill;
    for (const c of spawned) {
      try {
        if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
      } catch {}
    }
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("8. P879 fix-r5: space-suffix sibling config veto, mandatory signed release index revalidation before extraction, and server.mjs signed-index handoff", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-fixr5-safety-"));
  const spawned = [];
  const origKill = process.kill;
  try {
    // --- 8a. Fix 1: Controlled Node server with sibling config dir `<target> Backup` in BOTH env & --config-dir -> ZERO signals! ---
    const targetCfg = join(scratch, "cfg-target");
    const spaceSiblingCfg = `${targetCfg} Backup`;
    const coreRoot = join(scratch, "core-r5");
    mkdirSync(join(targetCfg, "run"), { recursive: true, mode: 0o700 });
    mkdirSync(spaceSiblingCfg, { recursive: true, mode: 0o700 });
    mkdirSync(coreRoot, { recursive: true, mode: 0o700 });

    const targetPort = await pickFreePortForCoreTest();
    const siblingPort = await pickFreePortForCoreTest();
    const siblingTree = join(scratch, "space-sibling-tree");
    makeRunnableMiniHostCoreTree(siblingTree, {
      digest: "ffffffff111122223333444455556666",
      version: "1.6.0-beta.63",
    });

    const siblingServerPath = join(siblingTree, "app", "host-service", "server.mjs");
    const spaceSiblingChild = spawn(
      join(siblingTree, "runtime", "bin", "node"),
      [siblingServerPath, "--config-dir", spaceSiblingCfg],
      {
        env: {
          ...process.env,
          OYSTERUN_CONFIG_DIR: spaceSiblingCfg,
          OYSTERUN_PORT: String(siblingPort),
        },
        stdio: "ignore",
      }
    );
    spawned.push(spaceSiblingChild);
    await once(spaceSiblingChild, "spawn");
    let siblingUp = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`http://127.0.0.1:${siblingPort}/health`);
        if (r.status === 200) {
          siblingUp = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(siblingUp, true, "Space-suffix sibling mini-Host should come up");

    // Stale PID file in targetCfg points to the `<targetCfg> Backup` sibling server!
    writeFileSync(join(targetCfg, "run", "oysterun-host.pid"), `${spaceSiblingChild.pid}\n`, { mode: 0o600 });

    const signalsSent = [];
    process.kill = (pid, sig) => {
      if (sig === 0) return origKill.call(process, pid, 0);
      signalsSent.push({ pid, sig });
      return true;
    };
    let stopResult;
    try {
      const stopAdapter = createRealMacCoreLifecycleAdapters({
        coreRoot,
        configDir: targetCfg,
        localHostId: "fixture-r5-target",
        env: { ...process.env, OYSTERUN_PORT: String(targetPort), OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" },
        stopTimeoutMs: 850,
      });
      stopResult = await stopAdapter.stopCurrentHost({
        opaqueHostId: "fixture-r5-target",
        currentTarget: { binding: {} },
      });
    } finally {
      process.kill = origKill;
    }

    assert.deepEqual(signalsSent, [], "Space-suffix sibling `<target> Backup` MUST receive ZERO SIGTERM/SIGKILL signals");
    assert.equal(stopResult.stopped, true);
    assert.ok(stopResult.ignored_unowned_pids.includes(spaceSiblingChild.pid));
    assert.equal(spaceSiblingChild.exitCode, null, "Space-suffix sibling process must remain alive");
    assert.equal(spaceSiblingChild.signalCode, null, "Space-suffix sibling process must remain unsignaled");

    // Direct unit checks on hasExactConfigDirBinding (env veto, conflict veto, unambiguous boundaries, space-containing target)
    const aliases = [targetCfg, `/private${targetCfg.startsWith("/private") ? targetCfg.slice("/private".length) : targetCfg}`];
    assert.equal(
      hasExactConfigDirBinding({
        command: `node ${siblingServerPath} --config-dir ${targetCfg}`,
        envDump: `node ${siblingServerPath} --config-dir ${targetCfg} OYSTERUN_CONFIG_DIR=${spaceSiblingCfg} PATH=/usr/bin`,
        configDirAliases: aliases,
      }),
      false,
      "Mismatching OYSTERUN_CONFIG_DIR env MUST veto matching --config-dir flag"
    );
    assert.equal(
      hasExactConfigDirBinding({
        command: `node ${siblingServerPath} --config-dir ${spaceSiblingCfg}`,
        envDump: "",
        configDirAliases: aliases,
      }),
      false,
      "Flattened --config-dir `<target> Backup` without env MUST be rejected"
    );
    assert.equal(
      hasExactConfigDirBinding({
        command: `node ${siblingServerPath} --config-dir ${spaceSiblingCfg}`,
        envDump: `node ${siblingServerPath} --config-dir ${spaceSiblingCfg} OYSTERUN_CONFIG_DIR=${targetCfg} PATH=/usr/bin`,
        configDirAliases: aliases,
      }),
      false,
      "Conflicting --config-dir flag MUST veto matching OYSTERUN_CONFIG_DIR env"
    );
    assert.equal(
      hasExactConfigDirBinding({
        command: `node ${siblingServerPath} --config-dir ${spaceSiblingCfg}`,
        envDump: `node ${siblingServerPath} --config-dir ${spaceSiblingCfg} OYSTERUN_CONFIG_DIR=${spaceSiblingCfg} PATH=/usr/bin`,
        configDirAliases: [spaceSiblingCfg],
      }),
      true,
      "Target config dir that ITSELF contains spaces must still match unambiguously"
    );

    // --- 8b. Fix 2: Mandatory signed release index revalidation STRICTLY BEFORE extraction dir or tar ---
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const pubPath = join(scratch, "r5-pub.pem");
    writeFileSync(pubPath, pubPem, { mode: 0o600 });

    const r5Core = join(scratch, "r5-apply-core");
    const r5Cfg = join(scratch, "r5-apply-cfg");
    mkdirSync(r5Cfg, { recursive: true, mode: 0o700 });
    const v1Digest = "777788889999aaaabbbbccccddddeeee";
    makeSyntheticCoreTree(getMacCoreVersionPaths(r5Core, v1Digest).versionDir, {
      digest: v1Digest,
      version: "1.6.0-beta.63",
    });
    const adopted = adoptOrRegisterHostCoreVersion({
      coreRoot: r5Core,
      configDir: r5Cfg,
      localHostId: "r5-apply-host",
      channel: "beta",
      candidateDigest: v1Digest,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
    });

    // Inert 40-byte file with valid SHA-256 so any premature extraction would reach mkdtempSync/tar!
    const inert40 = join(scratch, "inert-40.bin");
    writeFileSync(inert40, Buffer.alloc(40, 0x41));
    const inertSha = createHash("sha256").update(readFileSync(inert40)).digest("hex");
    const validReleaseEntry = {
      channel: "beta",
      platform: "darwin",
      arch: process.arch,
      version: "1.6.0-beta.66",
      min_macos: "13.0",
      size_bytes: 40,
      sha256: inertSha,
    };
    const validIdx = {
      schema: MACOS_CORE_RELEASE_INDEX_SCHEMA,
      sequence: 70,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      releases: [validReleaseEntry],
    };
    validIdx.signature = signMacCoreReleaseIndex(validIdx, privPem);
    const validIdxPath = join(scratch, "r5-valid-index.json");
    writeFileSync(validIdxPath, JSON.stringify(validIdx));

    const updaterCli = join(repoRoot, "tool_scripts", "macos_core_update.mjs");
    const checkRes = spawnSync(
      process.execPath,
      [
        updaterCli,
        "check",
        "--core-root", r5Core,
        "--config-dir", r5Cfg,
        "--channel", "beta",
        "--index-path", validIdxPath,
        "--public-key-path", pubPath,
        "--macos-version", "15.0",
      ],
      { encoding: "utf8" }
    );
    assert.equal(checkRes.status, 0, checkRes.stderr);

    const isolatedTmp = join(scratch, "r5-isolated-tmp");
    mkdirSync(isolatedTmp, { recursive: true, mode: 0o700 });
    const cleanApplyEnv = { ...process.env, TMPDIR: isolatedTmp, OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" };
    delete cleanApplyEnv.OYSTERUN_MACOS_CORE_RELEASE_INDEX_PATH;

    // (a) Omitted --index-path -> MUST reject BEFORE creating extraction dir or invoking tar!
    const resOmitted = spawnSync(
      process.execPath,
      [
        updaterCli,
        "apply",
        "--core-root", r5Core,
        "--config-dir", r5Cfg,
        "--channel", "beta",
        "--artifact-path", inert40,
        "--public-key-path", pubPath,
      ],
      { encoding: "utf8", env: cleanApplyEnv }
    );
    assert.notEqual(resOmitted.status, 0, "apply without --index-path MUST fail closed");
    assert.match(resOmitted.stderr, /release_index_required/);
    assert.deepEqual(readdirSync(isolatedTmp), [], "apply without --index-path must NOT create extraction dir");

    // (b) Genuinely signed EXPIRED index -> MUST reject BEFORE extraction dir or tar!
    const expiredIdx = {
      ...validIdx,
      expires_at: "2020-01-01T00:00:00.000Z",
    };
    expiredIdx.signature = signMacCoreReleaseIndex(expiredIdx, privPem);
    const expiredIdxPath = join(scratch, "r5-expired-index.json");
    writeFileSync(expiredIdxPath, JSON.stringify(expiredIdx));
    const resExpired = spawnSync(
      process.execPath,
      [
        updaterCli,
        "apply",
        "--core-root", r5Core,
        "--config-dir", r5Cfg,
        "--channel", "beta",
        "--index-path", expiredIdxPath,
        "--artifact-path", inert40,
        "--public-key-path", pubPath,
      ],
      { encoding: "utf8", env: cleanApplyEnv }
    );
    assert.notEqual(resExpired.status, 0, "apply with signed expired index MUST fail closed");
    assert.match(resExpired.stderr, /expired_release_index/);
    assert.deepEqual(readdirSync(isolatedTmp), [], "apply with signed expired index must NOT create extraction dir");

    // (c) Genuinely signed REGRESSED sequence (sequence=1 vs bound 70) -> MUST reject BEFORE extraction dir or tar!
    const regressedIdx = {
      ...validIdx,
      sequence: 1,
    };
    regressedIdx.signature = signMacCoreReleaseIndex(regressedIdx, privPem);
    const regressedIdxPath = join(scratch, "r5-regressed-index.json");
    writeFileSync(regressedIdxPath, JSON.stringify(regressedIdx));
    const resRegressed = spawnSync(
      process.execPath,
      [
        updaterCli,
        "apply",
        "--core-root", r5Core,
        "--config-dir", r5Cfg,
        "--channel", "beta",
        "--index-path", regressedIdxPath,
        "--artifact-path", inert40,
        "--public-key-path", pubPath,
      ],
      { encoding: "utf8", env: cleanApplyEnv }
    );
    assert.notEqual(resRegressed.status, 0, "apply with signed regressed sequence MUST fail closed");
    assert.match(resRegressed.stderr, /sequence_rollback_rejected/);
    assert.deepEqual(readdirSync(isolatedTmp), [], "apply with signed regressed sequence must NOT create extraction dir");

    // (d) Genuinely signed index with altered size_bytes or tree_sha256 -> MUST reject BEFORE extraction dir or tar!
    const mismatchTreeIdx = {
      ...validIdx,
      releases: [{ ...validReleaseEntry, tree_sha256: "a".repeat(64) }],
    };
    mismatchTreeIdx.signature = signMacCoreReleaseIndex(mismatchTreeIdx, privPem);
    const mismatchTreeIdxPath = join(scratch, "r5-mismatch-tree-index.json");
    writeFileSync(mismatchTreeIdxPath, JSON.stringify(mismatchTreeIdx));
    const resMismatchTree = spawnSync(
      process.execPath,
      [
        updaterCli,
        "apply",
        "--core-root", r5Core,
        "--config-dir", r5Cfg,
        "--channel", "beta",
        "--index-path", mismatchTreeIdxPath,
        "--artifact-path", inert40,
        "--public-key-path", pubPath,
      ],
      { encoding: "utf8", env: cleanApplyEnv }
    );
    assert.notEqual(resMismatchTree.status, 0, "apply with mismatched tree_sha256 in signed index MUST fail closed");
    assert.match(resMismatchTree.stderr, /candidate_index_mismatch/);
    assert.deepEqual(readdirSync(isolatedTmp), [], "apply with mismatched tree_sha256 must NOT create extraction dir");

    // (e) Signed index persistence & server.mjs URL-check-to-apply handoff verification
    const savedIdxPath = saveSignedMacCoreReleaseIndex(r5Core, adopted.opaqueHostId, validIdx);
    assert.equal(savedIdxPath, getSignedReleaseIndexPath(r5Core, adopted.opaqueHostId));
    assert.deepEqual(readSignedMacCoreReleaseIndex(r5Core, adopted.opaqueHostId), validIdx);
    const parsedCheck = JSON.parse(checkRes.stdout);
    const revalOk = verifySignedReleaseIndexForBoundCandidate({
      index: readSignedMacCoreReleaseIndex(r5Core, adopted.opaqueHostId),
      boundCandidate: parsedCheck.bound_candidate,
      expectedChannel: "beta",
      priorHighestSequence: 0,
      macosVersion: "15.0",
      publicKeyPem: pubPem,
    });
    assert.equal(revalOk.ok, true);

    const serverSrc = readFileSync(join(repoRoot, "host-service", "server.mjs"), "utf8");
    assert.match(serverSrc, /saveSignedMacCoreReleaseIndex\(coreRoot, target\.opaqueHostId, index\)/);
    assert.match(serverSrc, /verifySignedReleaseIndexForBoundCandidate\(/);
    assert.match(serverSrc, /"--index-path",\s*signedIndexPath/);
  } finally {
    process.kill = origKill;
    for (const c of spawned) {
      try {
        if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
      } catch {}
    }
    rmSync(scratch, { recursive: true, force: true });
  }
});
