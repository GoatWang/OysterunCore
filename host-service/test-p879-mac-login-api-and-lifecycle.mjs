#!/usr/bin/env node
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  applyMacLoginPreferenceUpdate,
  claimMacLoginStartupEvent,
  classifyLegacyMacLoginIntent,
  initializeFreshMacLoginPreference,
  markMacLoginServiceInstalled,
  parseStrictMacLoginPutBody,
  readCurrentMacBootAndGuiSessionIds,
  readMacLoginState,
  reconcileMacLoginAgents,
  recordManualHostStop,
  renderMacExecutionServicePlist,
  renderMacLoginTriggerPlist,
  sanitizeMacLoginErrorMessage,
} from "./macos-login-preference.mjs";
import {
  adoptOrRegisterHostCoreVersion,
  computeOpaqueHostId,
  getMacCoreLayoutPaths,
  getMacCoreVersionPaths,
} from "./macos-core-target.mjs";
import {
  createBoundMacCoreCandidate,
  saveBoundMacCoreCandidate,
} from "../tool_scripts/macos_core_update.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { issueSetupInitToken } from "./setup-init-token.mjs";
import { getNodeNpmRuntimeIdentityPath, resolveNodeNpmRuntimeIdentity, writeNodeNpmRuntimeIdentity } from "./node-npm-runtime-identity.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

async function pickFreePort() {
  return new Promise((resolvePort, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      s.close(() => resolvePort(addr.port));
    });
    s.on("error", reject);
  });
}

test("1. Strict duplicate-key JSON validation & Q9-2/Q9-3/Q9-11 state transitions", () => {
  // Valid boolean payloads
  assert.deepEqual(parseStrictMacLoginPutBody('{"enabled":true}'), { ok: true, enabled: true });
  assert.deepEqual(parseStrictMacLoginPutBody('{ "enabled" : false }'), { ok: true, enabled: false });

  // Duplicate keys (including Unicode-escaped duplicates), extra fields, non-booleans, arrays, oversize
  assert.equal(parseStrictMacLoginPutBody('{"enabled":true,"enabled":false}').code, "duplicate_json_key");
  assert.equal(parseStrictMacLoginPutBody('{"enabled":true,"\\u0065nabled":false}').code, "duplicate_json_key");
  assert.equal(parseStrictMacLoginPutBody('{"enabled":true,"display_name":"hack"}').code, "unexpected_fields");
  assert.equal(parseStrictMacLoginPutBody('{"enabled":"true"}').code, "invalid_enabled_type");
  assert.equal(parseStrictMacLoginPutBody('{"enabled":1}').code, "invalid_enabled_type");
  assert.equal(parseStrictMacLoginPutBody('[true]').code, "invalid_body");
  assert.equal(parseStrictMacLoginPutBody(`{"enabled":true,"x":"${"a".repeat(5000)}"}`).code, "payload_too_large");

  // Q9-11: Legacy migration classification never infers from running state or fabricates fresh-install true
  assert.deepEqual(
    classifyLegacyMacLoginIntent({ servicePlistExists: true, serviceRunAtLoad: true, serviceDisabledOverride: false }),
    { enabled: true, source: "migrated_preserved", indeterminate: false }
  );
  assert.deepEqual(
    classifyLegacyMacLoginIntent({ servicePlistExists: true, serviceRunAtLoad: true, serviceDisabledOverride: true }),
    { enabled: false, source: "migrated_preserved", indeterminate: false }
  );
  assert.deepEqual(
    classifyLegacyMacLoginIntent({ servicePlistExists: true, serviceRunAtLoad: false }),
    { enabled: false, source: "migrated_preserved", indeterminate: false }
  );
  assert.deepEqual(
    classifyLegacyMacLoginIntent({ servicePlistExists: false }),
    { enabled: null, source: "unknown_legacy", indeterminate: true }
  );

  // Q9-2, Q9-3, Q9-5, service:uninstall lifecycle
  const scratch = mkdtempSync(join(tmpdir(), "p879-login-state-"));
  try {
    const cfg = join(scratch, "host-fresh");
    mkdirSync(cfg, { recursive: true, mode: 0o700 });
    const env = { ...process.env, OYSTERUN_MAC_LOGIN_SUPPORTED_OVERRIDE: "1", OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1" };

    // Fresh install defaults ON (Q9-2)
    const fresh = initializeFreshMacLoginPreference({ configDir: cfg, localHostId: "h1", env });
    assert.equal(fresh.enabled, true);
    assert.equal(fresh.source, "fresh");

    // User turns OFF -> adding a second entry / calling initializeFresh again MUST NOT reset to ON!
    const offRes = applyMacLoginPreferenceUpdate({
      configDir: cfg,
      localHostId: "h1",
      env,
      rawBody: '{"enabled":false}',
      ifMatch: fresh.etag,
      idempotencyKey: "k-off-1",
      systemAdapter: {
        apply: () => ({ applied: true }),
        observe: () => ({ registration: "not_registered", approval: "approved", effective: "inactive", reason: null, observed_generation: 1 }),
      },
    });
    assert.equal(offRes.status, 200);
    assert.equal(offRes.body.enabled, false);
    const afterSecondEntry = initializeFreshMacLoginPreference({ configDir: cfg, localHostId: "h1", env });
    assert.equal(afterSecondEntry.enabled, false, "Second entry must NEVER reset existing choice");

    // Turn back ON with OS reconcile failure -> saved=true, warning surfaced, effective=unknown (never falsely active!)
    const onFailOs = applyMacLoginPreferenceUpdate({
      configDir: cfg,
      localHostId: "h1",
      env,
      rawBody: '{"enabled":true}',
      ifMatch: offRes.etag,
      idempotencyKey: "k-on-osfail",
      systemAdapter: {
        apply: () => ({ applied: false, code: "launchctl_denied", error: "macOS denied background item registration." }),
        observe: () => ({ registration: "not_registered", approval: "denied", effective: "denied", reason: "launchctl_denied", observed_generation: 2 }),
      },
    });
    assert.equal(onFailOs.status, 200);
    assert.equal(onFailOs.body.enabled, true);
    assert.equal(onFailOs.body.saved, true);
    assert.equal(onFailOs.body.effective, "unknown");
    assert.match(onFailOs.body.warning, /macOS denied/);

    // Q9-3: Manual Stop suppresses delayed login trigger in SAME session, does NOT disable enabled, and NEW login session starts ONCE!
    recordManualHostStop({ configDir: cfg, localHostId: "h1", env, bootId: "boot-1", guiSessionId: "gui-1" });
    assert.equal(readMacLoginState({ configDir: cfg, localHostId: "h1", env }).enabled, true, "Manual stop must preserve enabled=true");
    const sameSessionClaim = claimMacLoginStartupEvent({ configDir: cfg, localHostId: "h1", env, bootId: "boot-1", guiSessionId: "gui-1" });
    assert.equal(sameSessionClaim.shouldStart, false);
    assert.equal(sameSessionClaim.reason, "manual_stop_same_session");

    const nextLoginClaim = claimMacLoginStartupEvent({ configDir: cfg, localHostId: "h1", env, bootId: "boot-1", guiSessionId: "gui-2" });
    assert.equal(nextLoginClaim.shouldStart, true);
    const dupNextLogin = claimMacLoginStartupEvent({ configDir: cfg, localHostId: "h1", env, bootId: "boot-1", guiSessionId: "gui-2" });
    assert.equal(dupNextLogin.shouldStart, false);
    assert.equal(dupNextLogin.reason, "already_claimed_session");

    // service:uninstall marks service_installed=false -> next login must NOT start!
    markMacLoginServiceInstalled({ configDir: cfg, localHostId: "h1", env, installed: false });
    const afterUninstallClaim = claimMacLoginStartupEvent({ configDir: cfg, localHostId: "h1", env, bootId: "boot-2", guiSessionId: "gui-3" });
    assert.equal(afterUninstallClaim.shouldStart, false);
    assert.equal(afterUninstallClaim.reason, "service_uninstalled");

    // Two-role LaunchAgent plist contract (§03.2)
    const execPlist = renderMacExecutionServicePlist({
      serviceLabel: "com.oysterun.host",
      launcherBin: "/Users/test/Library/Application Support/Oysterun/Core/launcher/oysterun-core-launcher",
      configDir: cfg,
      logPath: join(cfg, "logs", "host.log"),
    });
    assert.match(execPlist, /<key>RunAtLoad<\/key>\s*<false\/>/);
    assert.match(execPlist, /<key>KeepAlive<\/key>\s*<false\/>/);

    const trigPlist = renderMacLoginTriggerPlist({
      triggerLabel: "com.oysterun.host.login-trigger",
      launcherBin: "/Users/test/Library/Application Support/Oysterun/Core/launcher/oysterun-core-launcher",
      configDir: cfg,
      hostKey: fresh.host_key,
      logPath: join(cfg, "logs", "trigger.log"),
    });
    assert.match(trigPlist, /<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
    assert.match(trigPlist, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(trigPlist, /<key>KeepAlive<\/key>\s*<false\/>/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("2. Live isolated Host HTTP API: GET/PUT /dev/preferences/mac-login, CORS preflight, If-Match 412, Idempotency-Key, auth, and general PUT guard", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-live-mac-login-"));
  const coreRoot = join(scratch, "Core");
  const configDir = join(scratch, "config");
  const agentsDir = join(scratch, "LaunchAgents");
  const workspaceDir = join(scratch, "workspace");
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
  const launcherDir = getMacCoreLayoutPaths(coreRoot).launcherDir;
  const launcherBin = getMacCoreLayoutPaths(coreRoot).launcherBin;
  mkdirSync(launcherDir, { recursive: true, mode: 0o700 });
  writeFileSync(launcherBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(launcherBin, 0o755);

  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const password = "p879-isolated-host-password";
  mkdirSync(join(configDir, "config"), { recursive: true, mode: 0o700 });
  const cfgPayload = JSON.stringify({
    port,
    display_name: "P879 Test Mac",
    default_browse_path: workspaceDir,
    dashboard_user: "owner",
    dashboard_password_hash: hashDashboardPassword(password),
    managed_tunnel_enabled: false,
    daily_telemetry_enabled: false,
  }, null, 2) + "\n";
  writeFileSync(join(configDir, "config.json"), cfgPayload, { mode: 0o600 });
  const runtimeIdentity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(configDir, runtimeIdentity);

  let hostLog = "";
  const hostProc = spawn(process.execPath, [join(repoRoot, "host-service", "server.mjs")], {
    cwd: repoRoot,
    env: {
      ...process.env,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_NODE_BIN: runtimeIdentity.node_path,
      OYSTERUN_NPM_CLI: runtimeIdentity.npm_cli_path,
      OYSTERUN_NODE_NPM_IDENTITY_PATH: getNodeNpmRuntimeIdentityPath(configDir),
      OYSTERUN_PORT: String(port),
      OYSTERUN_BIND_HOST: "127.0.0.1",
      OYSTERUN_DEFAULT_BROWSE_PATH: workspaceDir,
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(scratch, "matrix", "homeserver.json"),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(scratch, "matrix", "media"),
      OYSTERUN_MANAGED_TUNNEL_ENABLED: "0",
      OYSTERUN_LOCAL_ONLY: "1",
      OYSTERUN_MAC_LOGIN_SUPPORTED_OVERRIDE: "1",
      OYSTERUN_MACOS_CORE_ROOT: coreRoot,
      OYSTERUN_MAC_LAUNCH_AGENTS_DIR: agentsDir,
      OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hostProc.stdout.on("data", (d) => { hostLog += d.toString(); });
  hostProc.stderr.on("data", (d) => { hostLog += d.toString(); });

  try {
    // Wait for /health ready
    let health = null;
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline && hostProc.exitCode === null) {
      try {
        const res = await fetch(`${baseUrl}/health`);
        if (res.status === 200) {
          health = await res.json();
          if (health.status === "ok" && health.host_local_ready === true) break;
        }
      } catch {
        // Booting
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(health?.host_local_ready, `Isolated Host failed to become ready (exit=${hostProc.exitCode}): ${hostLog.slice(-1500)}`);
    assert.ok(health.config_dir_key, "/health must expose opaque config_dir_key");

    // CORS preflight advertises If-Match, Idempotency-Key, and exposes ETag
    const preflight = await fetch(`${baseUrl}/dev/preferences/mac-login`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    const allowHeaders = preflight.headers.get("access-control-allow-headers") || "";
    assert.match(allowHeaders, /If-Match/i);
    assert.match(allowHeaders, /Idempotency-Key/i);
    assert.match(preflight.headers.get("access-control-expose-headers") || "", /ETag/i);

    // Unauthenticated GET & PUT fail with 401
    assert.equal((await fetch(`${baseUrl}/dev/preferences/mac-login`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/dev/preferences/mac-login`, { method: "PUT", body: '{"enabled":false}' })).status,
      401
    );

    // Sign in via Dashboard password
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    const authHeaders = { Authorization: `Bearer ${token}` };

    // GET /dev/preferences reports login_start_supported=true
    const prefsRes = await fetch(`${baseUrl}/dev/preferences`, { headers: authHeaders });
    assert.equal(prefsRes.status, 200);
    const prefsBody = await prefsRes.json();
    assert.equal(prefsBody.login_start_supported, true);

    // PUT /dev/preferences explicitly rejects mac_login fields with config_mutated=false!
    const badGeneralPut = await fetch(`${baseUrl}/dev/preferences`, {
      method: "PUT",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ mac_login_enabled: false }),
    });
    assert.equal(badGeneralPut.status, 400);
    const badGeneralPutJson = await badGeneralPut.json();
    assert.equal(badGeneralPutJson.code, "mac_login_dedicated_endpoint_required");
    assert.equal(badGeneralPutJson.config_mutated, false);

    // Regression (ROUND_20261227 walk hotfix): GET /dev/preferences/account?sync=1&require_eligibility=1
    // and GET /dev/setup/phone-pair/status MUST NEVER throw ReferenceError ('body is not defined') / HTTP 500.
    const accountSyncRes = await fetch(
      `${baseUrl}/dev/preferences/account?sync=1&require_eligibility=1`,
      { headers: authHeaders }
    );
    const accountSyncText = await accountSyncRes.text();
    assert.notEqual(
      accountSyncRes.status,
      500,
      `GET /dev/preferences/account?sync=1&require_eligibility=1 must not return 500: ${accountSyncText}`
    );
    assert.doesNotMatch(accountSyncText, /body is not defined/i);
    assert.equal(accountSyncRes.status, 200);
    const accountSyncJson = JSON.parse(accountSyncText);
    assert.ok(accountSyncJson && typeof accountSyncJson === "object" && "account" in accountSyncJson);

    const phonePairStatusRes = await fetch(
      `${baseUrl}/dev/setup/phone-pair/status?bind_code=r1227-hotfix-probe-code`,
      { headers: authHeaders }
    );
    const phonePairStatusText = await phonePairStatusRes.text();
    assert.notEqual(
      phonePairStatusRes.status,
      500,
      `GET /dev/setup/phone-pair/status must not return 500: ${phonePairStatusText}`
    );
    assert.doesNotMatch(phonePairStatusText, /body is not defined/i);

    // GET /dev/preferences/mac-login returns Cache-Control: no-store + ETag
    const get1 = await fetch(`${baseUrl}/dev/preferences/mac-login`, { headers: authHeaders });
    assert.equal(get1.status, 200);
    assert.equal(get1.headers.get("cache-control"), "no-store");
    const etag1 = get1.headers.get("etag");
    assert.ok(etag1);
    const body1 = await get1.json();
    assert.ok(body1.host_key);
    assert.equal(body1.enabled, null, "Pre-existing legacy config without login.json must stay null (unknown_legacy)");
    assert.equal(body1.source, "unknown_legacy");

    // Duplicate-key JSON rejected with 400
    const dupKeyPut = await fetch(`${baseUrl}/dev/preferences/mac-login`, {
      method: "PUT",
      headers: { ...authHeaders, "Content-Type": "application/json", "If-Match": etag1 },
      body: '{"enabled":true,"enabled":false}',
    });
    assert.equal(dupKeyPut.status, 400);
    assert.equal((await dupKeyPut.json()).code, "duplicate_json_key");

    // PUT enabled=true writes Aqua login trigger plist without restarting Core!
    const putOn = await fetch(`${baseUrl}/dev/preferences/mac-login`, {
      method: "PUT",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "If-Match": etag1,
        "Idempotency-Key": "idem-on-1",
      },
      body: '{"enabled":true}',
    });
    assert.equal(putOn.status, 200);
    const etagOn = putOn.headers.get("etag");
    const onJson = await putOn.json();
    assert.equal(onJson.enabled, true);
    assert.equal(onJson.registration, "registered");
    const plistFiles = (await import("node:fs")).readdirSync(agentsDir).filter((f) => f.endsWith(".login-trigger.plist"));
    const execPlistFiles = (await import("node:fs")).readdirSync(agentsDir).filter((f) => f.endsWith(".plist") && !f.endsWith(".login-trigger.plist"));
    assert.equal(plistFiles.length, 1, "Login trigger plist must be written when enabled=true");
    assert.equal(execPlistFiles.length, 1, "Execution service plist must also be installed (two-role LaunchAgents)");
    assert.match(readFileSync(join(agentsDir, plistFiles[0]), "utf8"), /LimitLoadToSessionType/);
    assert.match(readFileSync(join(agentsDir, execPlistFiles[0]), "utf8"), /<key>RunAtLoad<\/key>\s*<false\/>/);

    // Same Idempotency-Key + same value replays cleanly
    const replayOn = await fetch(`${baseUrl}/dev/preferences/mac-login`, {
      method: "PUT",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "If-Match": etag1,
        "Idempotency-Key": "idem-on-1",
      },
      body: '{"enabled":true}',
    });
    assert.equal(replayOn.status, 200);
    assert.equal((await replayOn.json()).idempotent_replay, true);

    // Same Idempotency-Key + DIFFERENT value -> 409 conflict
    const conflictIdem = await fetch(`${baseUrl}/dev/preferences/mac-login`, {
      method: "PUT",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "If-Match": etagOn,
        "Idempotency-Key": "idem-on-1",
      },
      body: '{"enabled":false}',
    });
    assert.equal(conflictIdem.status, 409);

    // Stale If-Match -> 412 with current readback
    const stalePut = await fetch(`${baseUrl}/dev/preferences/mac-login`, {
      method: "PUT",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "If-Match": '"maclogin:stale:0:0"',
        "Idempotency-Key": "idem-stale",
      },
      body: '{"enabled":false}',
    });
    assert.equal(stalePut.status, 412);
    assert.equal((await stalePut.json()).current.enabled, true);

    // PUT enabled=false removes trigger plist, keeps Core alive (same PID)!
    const putOff = await fetch(`${baseUrl}/dev/preferences/mac-login`, {
      method: "PUT",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "If-Match": etagOn,
        "Idempotency-Key": "idem-off-1",
      },
      body: '{"enabled":false}',
    });
    assert.equal(putOff.status, 200);
    assert.equal((await putOff.json()).enabled, false);
    assert.equal(existsSync(join(agentsDir, plistFiles[0])), false, "Login trigger plist must be removed when disabled");
    assert.equal(existsSync(join(agentsDir, execPlistFiles[0])), true, "Execution plist must stay intact when login trigger is disabled");
    assert.equal(hostProc.exitCode, null, "Core process must NOT exit or restart when toggling Mac login");

    // Finding 8: Live §07.1 startup_missing_cli conflict producer & clearing on revalidation!
    const execPlistPath = join(agentsDir, execPlistFiles[0]);
    const missingCliPath = join(scratch, "missing-cli-bin");
    writeFileSync(
      execPlistPath,
      renderMacExecutionServicePlist({
        serviceLabel: execPlistFiles[0].replace(/\.plist$/, ""),
        launcherBin: missingCliPath,
        configDir,
        logPath: join(configDir, "logs", "host.log"),
      }),
      { mode: 0o600 }
    );
    const conflictPrefs = await (await fetch(`${baseUrl}/dev/preferences`, { headers: authHeaders })).json();
    assert.equal(conflictPrefs.update?.update_conflict?.code, "startup_missing_cli");
    assert.match(conflictPrefs.update?.update_conflict?.message || "", /startup setting points to a missing CLI/);
    // Revalidate after restoring the executable -> conflict clears automatically!
    writeFileSync(missingCliPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const clearedPrefs = await (await fetch(`${baseUrl}/dev/preferences`, { headers: authHeaders })).json();
    assert.equal(clearedPrefs.update?.update_conflict, null, "Conflict must clear on revalidation once CLI exists");
  } finally {
    if (hostProc.exitCode === null) {
      hostProc.kill("SIGTERM");
      await new Promise((r) => hostProc.once("exit", r));
    }
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("3. P879 fix-r2 (Findings 4, 5, 8): Unified Host key across callers, real boot/GUI stop suppression, absent-launcher refusal, and raw OS error sanitization", () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-fixr2-unified-"));
  try {
    const coreRoot = join(scratch, "Core");
    const configDir = join(scratch, "cfg");
    const agentsDir = join(scratch, "LaunchAgents");
    mkdirSync(coreRoot, { recursive: true, mode: 0o700 });
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ local_host_id: "unified-host-id-123" }), { mode: 0o600 });

    const env = {
      ...process.env,
      OYSTERUN_MAC_LOGIN_SUPPORTED_OVERRIDE: "1",
      OYSTERUN_MACOS_CORE_ROOT: coreRoot,
      OYSTERUN_MAC_LAUNCH_AGENTS_DIR: agentsDir,
      OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1",
    };

    // Finding 4: Virgin fresh install persisted with forceFresh=true stays enabled=true even after config.json exists!
    const freshState = initializeFreshMacLoginPreference({
      configDir,
      localHostId: "unified-host-id-123",
      coreRoot,
      env,
      forceFresh: true,
    });
    assert.equal(freshState.enabled, true);
    assert.equal(freshState.source, "fresh");

    // Finding 5: Omitting localHostId (like CoreLauncher or CLI stop) resolves the EXACT SAME login.json path!
    const readWithoutExplicitId = readMacLoginState({ configDir, coreRoot, env });
    assert.equal(readWithoutExplicitId.state_path, freshState.state_path);
    assert.equal(readWithoutExplicitId.host_key, freshState.host_key);
    assert.equal(readWithoutExplicitId.enabled, true);

    // Finding 4: Refuses to write broken trigger plist when launcher binary is absent!
    const missingLauncherRec = reconcileMacLoginAgents({ state: freshState, configDir, coreRoot, env });
    assert.equal(missingLauncherRec.applied, false);
    assert.equal(missingLauncherRec.code, "launcher_binary_missing");
    assert.equal(existsSync(missingLauncherRec.triggerPlistPath), false, "Must NOT write broken trigger plist for missing launcher");

    // Finding 5: recordManualHostStop auto-captures real boot + GUI IDs (on macOS or env) and suppresses same-session auto-start!
    const realIds = readCurrentMacBootAndGuiSessionIds({
      env: { ...env, OYSTERUN_BOOT_ID: "BOOT-UUID-TEST-1", OYSTERUN_GUI_SESSION_ID: "asid:50101" },
    });
    assert.equal(realIds.bootId, "BOOT-UUID-TEST-1");
    assert.equal(realIds.guiSessionId, "asid:50101");

    const stopped = recordManualHostStop({
      configDir,
      coreRoot,
      env: { ...env, OYSTERUN_BOOT_ID: "BOOT-UUID-TEST-1", OYSTERUN_GUI_SESSION_ID: "asid:50101" },
    });
    assert.equal(stopped.enabled, true, "Stop must preserve enabled=true");
    assert.equal(stopped.manual_stop_record.boot_id, "BOOT-UUID-TEST-1");
    assert.equal(stopped.manual_stop_record.gui_session_id, "asid:50101");

    const sameSession = claimMacLoginStartupEvent({
      configDir,
      coreRoot,
      env,
      bootId: "BOOT-UUID-TEST-1",
      guiSessionId: "asid:50101",
    });
    assert.equal(sameSession.shouldStart, false);
    assert.equal(sameSession.reason, "manual_stop_same_session");

    const afterReboot = claimMacLoginStartupEvent({
      configDir,
      coreRoot,
      env,
      bootId: "BOOT-UUID-TEST-2",
      guiSessionId: "asid:50102",
    });
    assert.equal(afterReboot.shouldStart, true);
    assert.equal(afterReboot.reason, "claimed_new_login");

    // Finding 8: Raw EEXIST + absolute filesystem path sanitized completely!
    const eexistFile = join(scratch, "blocked-agents-file");
    writeFileSync(eexistFile, "not-a-dir");
    const launcherDir = getMacCoreLayoutPaths(coreRoot).launcherDir;
    const launcherBin = getMacCoreLayoutPaths(coreRoot).launcherBin;
    mkdirSync(launcherDir, { recursive: true, mode: 0o700 });
    writeFileSync(launcherBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    chmodSync(launcherBin, 0o755);

    const sanitizedMsg = sanitizeMacLoginErrorMessage(
      Object.assign(new Error("EEXIST: file already exists, mkdir '/private/var/folders/foo/LaunchAgents'"), { code: "EEXIST" })
    );
    assert.doesNotMatch(sanitizedMsg, /EEXIST|\/private\/var/);

    const failPut = applyMacLoginPreferenceUpdate({
      configDir,
      coreRoot,
      env: { ...env, OYSTERUN_MAC_LAUNCH_AGENTS_DIR: eexistFile },
      rawBody: '{"enabled":true}',
    });
    assert.equal(failPut.status, 200);
    assert.equal(failPut.body.saved, true);
    assert.ok(failPut.body.warning);
    assert.doesNotMatch(failPut.body.warning, /EEXIST|\/private\/|\/var\/|\/tmp\//, "Warning must never leak EEXIST or raw filesystem paths");

    // fix-r3: Sanitization MUST also scrub /Volumes, /etc, ~/, and unknown POSIX/fs errors!
    for (const badInput of [
      Object.assign(new Error("EIO: i/o error, open '/Volumes/ExternalDisk/secret/plist'"), { code: "EIO" }),
      "Permission check failed on /etc/oysterun/hosts",
      "Could not write ~/Library/LaunchAgents/com.oysterun.host.plist",
      Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" }),
      Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" }),
      Object.assign(new Error("EINVAL: invalid argument, rename '/System/Volumes/Data/foo'"), { code: "EINVAL" }),
    ]) {
      const clean = sanitizeMacLoginErrorMessage(badInput);
      assert.doesNotMatch(
        clean,
        /\/Volumes|\/etc|\/System|~\/Library|\bE(?:IO|XDEV|MFILE|INVAL)\b/,
        `Sanitizer leaked OS details for ${String(badInput)}: ${clean}`
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("4. P879 fix-r3: Virgin empty-config startup -> /setup/complete defaults Mac login enabled=true (fresh), while pre-existing legacy stays unknown_legacy + runtime requires_app_replacement producer", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p879-fixr3-virgin-"));
  const coreRoot = join(scratch, "Core");
  const configDir = join(scratch, "virgin-empty-config");
  const agentsDir = join(scratch, "LaunchAgents");
  const workspaceDir = join(scratch, "workspace");
  const roAppsDir = join(scratch, "readonly-apps");
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
  mkdirSync(roAppsDir, { recursive: true, mode: 0o555 });
  const launcherDir = getMacCoreLayoutPaths(coreRoot).launcherDir;
  const launcherBin = getMacCoreLayoutPaths(coreRoot).launcherBin;
  mkdirSync(launcherDir, { recursive: true, mode: 0o700 });
  writeFileSync(launcherBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(launcherBin, 0o755);

  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let hostLog = "";
  const hostProc = spawn(process.execPath, [join(repoRoot, "host-service", "server.mjs")], {
    cwd: repoRoot,
    env: {
      ...process.env,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_PORT: String(port),
      OYSTERUN_BIND_HOST: "127.0.0.1",
      OYSTERUN_DEFAULT_BROWSE_PATH: workspaceDir,
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(scratch, "matrix", "homeserver.json"),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(scratch, "matrix", "media"),
      OYSTERUN_MANAGED_TUNNEL_ENABLED: "0",
      OYSTERUN_LOCAL_ONLY: "1",
      OYSTERUN_MAC_LOGIN_SUPPORTED_OVERRIDE: "1",
      OYSTERUN_MACOS_CORE_ROOT: coreRoot,
      OYSTERUN_MAC_LAUNCH_AGENTS_DIR: agentsDir,
      OYSTERUN_MACOS_APP_BUNDLE_PATH: join(roAppsDir, "Oysterun Host.app"),
      OYSTERUN_DISABLE_LIVE_LAUNCHCTL: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hostProc.stdout.on("data", (d) => { hostLog += d.toString(); });
  hostProc.stderr.on("data", (d) => { hostLog += d.toString(); });

  try {
    let health = null;
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline && hostProc.exitCode === null) {
      try {
        const res = await fetch(`${baseUrl}/health`);
        if (res.status === 200) {
          health = await res.json();
          if (health.status === "ok" && health.host_local_ready === true) break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(health?.host_local_ready, `Virgin Host failed to boot: ${hostLog.slice(-1500)}`);
    assert.ok(typeof health.version === "string" && health.version.length > 0, "/health must report running version");
    assert.equal(health.setup_required, true);

    // Issue local setup init token & complete /setup/complete on virgin empty configDir!
    const { token: setupInitToken } = issueSetupInitToken({ configDir });
    const setupStatus = await (await fetch(`${baseUrl}/setup/status?init_token=${encodeURIComponent(setupInitToken)}`)).json();
    assert.equal(setupStatus.init_token_valid, true, "Expected valid setup init_token on virgin Host");
    const password = "virgin-mac-password-2026";
    const completeRes = await fetch(`${baseUrl}/setup/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        init_token: setupInitToken,
        display_name: "Virgin Mac Host",
        default_browse_path: workspaceDir,
        password,
        daily_telemetry_enabled: false,
      }),
    });
    assert.equal(completeRes.status, 200, await completeRes.clone().text());

    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    const authHeaders = { Authorization: `Bearer ${token}` };

    // Virgin first-run MUST persist enabled=true, source="fresh" (NOT null / unknown_legacy)!
    const macLoginRes = await fetch(`${baseUrl}/dev/preferences/mac-login`, { headers: authHeaders });
    assert.equal(macLoginRes.status, 200);
    const macLoginBody = await macLoginRes.json();
    assert.equal(macLoginBody.enabled, true, `Expected virgin Mac login default enabled=true, got ${JSON.stringify(macLoginBody)}`);
    assert.equal(macLoginBody.source, "fresh");

    // Normal runtime requires_app_replacement producer (WITHOUT OYSTERUN_MACOS_APP_REPLACEMENT_REQUIRED env var!):
    // Bind a Core candidate with requires_app_replacement: true against the read-only Apps folder.
    const digest = "abcdef0123456789abcdef0123456789";
    const vPaths = getMacCoreVersionPaths(coreRoot, digest);
    mkdirSync(join(vPaths.versionDir, "runtime", "bin"), { recursive: true, mode: 0o700 });
    mkdirSync(join(vPaths.versionDir, "app", "bin"), { recursive: true, mode: 0o700 });
    mkdirSync(join(vPaths.versionDir, "app", "host-service"), { recursive: true, mode: 0o700 });
    writeFileSync(vPaths.nodeBin, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    writeFileSync(vPaths.cliPath, "// cli\n", { mode: 0o700 });
    writeFileSync(vPaths.serverPath, "// server\n", { mode: 0o600 });
    writeFileSync(
      vPaths.manifestPath,
      JSON.stringify({ schema: "oysterun.macos_core_version_manifest.v1", digest, version: "1.6.0-beta.63", channel: "beta", arch: process.arch, min_macos: "13.0", sha256: `${digest}${"0".repeat(32)}` }),
      { mode: 0o600 }
    );
    const localId = health.local_host_id;
    adoptOrRegisterHostCoreVersion({
      coreRoot,
      configDir,
      localHostId: localId,
      candidateDigest: digest,
      candidateMetadata: { version: "1.6.0-beta.63", channel: "beta" },
      appBundlePath: join(roAppsDir, "Oysterun Host.app"),
    });
    const bound = createBoundMacCoreCandidate({
      uid: process.getuid(),
      opaqueHostId: computeOpaqueHostId({ configDir, localHostId: localId }),
      sourceDigest: digest,
      sourceVersion: "1.6.0-beta.63",
      channel: "beta",
      sequence: 99,
      candidate: {
        version: "1.6.0-beta.64",
        sha256: "f".repeat(64),
        size_bytes: 1024,
        arch: process.arch,
        requires_app_replacement: true,
      },
    });
    saveBoundMacCoreCandidate(coreRoot, bound);
    const prefsWithConflict = await (await fetch(`${baseUrl}/dev/preferences`, { headers: authHeaders })).json();
    assert.equal(prefsWithConflict.update?.update_conflict?.code, "app_replace_permission_denied");
    assert.equal(prefsWithConflict.update?.update_conflict?.requires_app_replacement, true);
  } finally {
    if (hostProc.exitCode === null) {
      hostProc.kill("SIGTERM");
      await new Promise((r) => hostProc.once("exit", r));
    }
    chmodSync(roAppsDir, 0o755);
    rmSync(scratch, { recursive: true, force: true });
  }
});
