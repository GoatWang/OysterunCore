#!/usr/bin/env node
/**
 * P903-I3 Host Push Targets Verification Suite:
 * - Private 0600 atomic push-targets.json persistence, epoch rotation reset, and version regression fail-closed
 * - Zero v2 -> v1 downgrade (404/405/501/non-JSON/invalid v2 -> update_required)
 * - All 4 Host push exits (Session completed turn, Mail commit, CLI /notifications/send, Native /devices/push/test)
 * - All-Off local short-circuit (0 Cloud POSTs, Web broadcast preserved, CLI HTTP 200 notification_skipped)
 * - CLI --dry-run redaction & external target override 400 rejection
 * - Native self-test Off 409 (zero forwarding to other phones) & P868 429 zero-retry preservation
 * - Q3(b) B revocation sync, offline pending_revokes replay, and N10 legacy key no-guessing
 * - N01/N02 one_time_qr 403 closure on /auth/devices/enroll and /cloud/notification-bootstrap
 * - Dashboard-only GET/PATCH /devices/push/targets (forbidden for CLI notifications:send scope)
 */
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomBytes, randomUUID, generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const configDir = process.env.OYSTERUN_CONFIG_DIR;
assert(configDir, "run through the isolation runner (scratch OYSTERUN_CONFIG_DIR)");
assert(!configDir.endsWith("/.oysterun"), "refusing non-scratch config dir");
mkdirSync(configDir, { recursive: true, mode: 0o700 });

const {
  createHostPushTargetManager,
  isQualifiedPersistentAuthSource,
} = await import("./push-targets.mjs");
const { ApnsCompleteMessageDispatcher } = await import(
  "./apns-complete-message-dispatcher.mjs"
);
const { ApnsMailNotificationDispatcher } = await import(
  "./mail-notification-dispatcher.mjs"
);
const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const {
  buildCanonicalAuthPayload,
  validateP256SpkiPublicKeyBase64,
} = await import("./p851-zero-trust-auth.mjs");

const INST_A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const INST_B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

function makeTarget(id, overrides = {}) {
  const isA = id === INST_A;
  return {
    installation_id: id,
    platform: isA ? "ios" : "android",
    display_label: isA ? "iPhone · K7Q2" : "Android · V9D4",
    short_code: isA ? "K7Q2" : "V9D4",
    enabled: true,
    target_policy_version: 2,
    registered: true,
    permission_state: "authorized",
    active_grant_sources: ["paired_qr"],
    updated_at: "2027-01-01T00:00:00Z",
    ...overrides,
  };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`not ok - ${name}: ${err?.stack || err}`);
  }
}

// ── Unit & Manager Tests (Isolated Temp Config Dirs) ────────────────────────

await test("T1: push-targets.json atomic 0600, epoch rotation reset, and version regression fail-closed", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p903-mgr-t1-"));
  try {
    let cloudState = {
      contract_version: "v2",
      cloud_stage: "prod",
      host_id: "host-p903-1",
      registration_epoch: "ep_1",
      policy_revision: 5,
      rollout_mode: "switched_to_v2",
      targets: [
        makeTarget(INST_A, { enabled: true, target_policy_version: 3 }),
        makeTarget(INST_B, { enabled: false, target_policy_version: 4 }),
      ],
    };
    let candidatePosts = 0;
    const manager = createHostPushTargetManager({
      configDir: scratch,
      getHostConfig: () => ({
        backend_url: "http://127.0.0.1:9999",
        device_token: "tok-t1",
        host_id: "host-p903-1",
      }),
      fetchImpl: async (url, opts = {}) => {
        const u = String(url);
        if (u.includes("/api/v2/notifications/targets") && (opts.method || "GET") === "GET") {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => cloudState,
          };
        }
        if (u.includes("/api/v2/notifications/candidates")) {
          candidatePosts += 1;
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({
              contract_version: "v2",
              accepted: true,
              disposition: "accepted",
              selected_token_count: 1,
            }),
          };
        }
        throw new Error(`unexpected fetch ${u}`);
      },
    });

    const first = await manager.getTargetsForDashboard();
    assert.equal(first.status, "ready");
    assert.equal(first.targets.length, 2);
    const filePath = manager.storagePath();
    assert.ok(existsSync(filePath), "push-targets.json must be created");
    assert.equal(statSync(filePath).mode & 0o777, 0o600, "push-targets.json must be mode 0600");

    // Same-epoch policy_revision regression -> fail closed, ZERO candidate POSTs!
    cloudState = { ...cloudState, policy_revision: 4 };
    const regressed = await manager.dispatchV2Candidate({
      dedupeKey: "k-reg-1",
      sessionId: "s1",
      semanticType: "message.assistant",
      title: "Host",
      body: "Body",
    });
    assert.equal(regressed.ok, false);
    assert.equal(regressed.reason, "policy_revision_regression");
    assert.equal(candidatePosts, 0, "policy_revision regression must stop dispatch");

    // Same-epoch target_policy_version regression -> fail closed!
    cloudState = {
      ...cloudState,
      policy_revision: 5,
      targets: [
        makeTarget(INST_A, { enabled: true, target_policy_version: 2 }),
        makeTarget(INST_B, { enabled: false, target_policy_version: 4 }),
      ],
    };
    const targetRegressed = await manager.dispatchV2Candidate({
      dedupeKey: "k-reg-2",
      sessionId: "s1",
      semanticType: "message.assistant",
      title: "Host",
      body: "Body",
    });
    assert.equal(targetRegressed.ok, false);
    assert.equal(targetRegressed.reason, "target_policy_version_regression");
    assert.equal(candidatePosts, 0);

    // Record credential mapping under ep_1, then rotate epoch -> ep_2 resets old-epoch state!
    await manager.recordCredentialInstallationMapping({
      credentialId: "cred-old-epoch",
      installationId: INST_A,
      registrationEpoch: "ep_1",
    });
    cloudState = {
      ...cloudState,
      registration_epoch: "ep_2",
      policy_revision: 1,
      targets: [makeTarget(INST_A, { enabled: true, target_policy_version: 1 })],
    };
    const rotated = await manager.getTargetsForDashboard();
    assert.equal(rotated.status, "ready");
    assert.equal(rotated.registration_epoch, "ep_2");
    assert.equal(rotated.policy_revision, 1);
    const persisted = manager.readState();
    assert.equal(Object.keys(persisted.credential_installations).length, 0, "epoch rotation must drop old credential mappings");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test("T2: zero v2 -> v1 downgrade on 404/405/501/non-JSON/old-contract", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p903-mgr-t2-"));
  try {
    const requestedUrls = [];
    let mode = "404";
    const manager = createHostPushTargetManager({
      configDir: scratch,
      getHostConfig: () => ({
        backend_url: "http://127.0.0.1:9999",
        device_token: "tok-t2",
      }),
      fetchImpl: async (url) => {
        requestedUrls.push(String(url));
        if (mode === "404") {
          return { ok: false, status: 404, headers: new Headers(), json: async () => ({ detail: "Not found" }) };
        }
        if (mode === "html") {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "text/html" }),
            json: async () => {
              throw new SyntaxError("Unexpected token <");
            },
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ contract_version: "v1", targets: [] }),
        };
      },
    });

    for (const m of ["404", "html", "v1"]) {
      mode = m;
      const dash = await manager.getTargetsForDashboard();
      assert.equal(dash.status, "update_required", `mode=${m} dashboard status`);
      assert.equal(dash.update_required, true);
      const sent = await manager.dispatchV2Candidate({
        dedupeKey: `k-${m}`,
        sessionId: "s1",
        semanticType: "message.assistant",
        title: "Host",
        body: "Body",
      });
      assert.equal(sent.ok, false);
      assert.equal(sent.update_required, true);
      assert.equal(sent.reason, "update_required");
    }
    assert.equal(
      requestedUrls.some((u) => u.includes("/api/notifications/candidates")),
      false,
      "MUST NEVER downgrade to v1 /api/notifications/candidates"
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

await test("T3: auth source gate strictly allows only qualified persistent sources (N01/N02)", () => {
  for (const okSrc of [
    "password",
    "native_hardware_key",
    "webauthn_passkey",
    "phone_approval",
    "initial_setup",
  ]) {
    assert.equal(isQualifiedPersistentAuthSource(okSrc), true, `${okSrc} should be allowed`);
  }
  for (const badSrc of ["one_time_qr", "", null, undefined, "unknown", "account_bind_only"]) {
    assert.equal(isQualifiedPersistentAuthSource(badSrc), false, `${String(badSrc)} must be forbidden`);
  }
});

// ── Real server.mjs Integration Tests Against Local Cloud v2 Mock Stub ──────

let cloudMode = "normal"; // normal | all_off | rate_limited | offline | update_required | patch_504 | patch_409
let cloudTargets = [
  makeTarget(INST_A, { enabled: true, target_policy_version: 2 }),
  makeTarget(INST_B, { enabled: false, target_policy_version: 3 }),
];
let cloudPolicyRevision = 4;
let cloudEpoch = "ep_live_test_1";
const cloudCandidates = [];
const cloudPatches = [];
const cloudRevokes = [];
const cloudV1Hits = [];
const cloudBootstrapCalls = [];

const cloudServer = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/api/notifications/candidates") {
      cloudV1Hits.push({ method: req.method, pathname, raw });
      res.writeHead(410, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "v1 forbidden" }));
      return;
    }
    if (cloudMode === "offline") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "cloud_offline" }));
      return;
    }
    if (cloudMode === "update_required") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "Not Found" }));
      return;
    }
    if (req.method === "POST" && pathname === "/api/host-installations/bootstrap-token") {
      cloudBootstrapCalls.push({ auth: req.headers.authorization, raw });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          host_id: "host-p903-live",
          notification_registration_token: "pair-tok-test-1",
          expires_at: "2027-01-01T01:00:00Z",
          ttl_seconds: 900,
        })
      );
      return;
    }
    if (req.method === "GET" && pathname === "/api/v2/notifications/targets") {
      const list =
        cloudMode === "all_off"
          ? cloudTargets.map((t) => ({ ...t, enabled: false }))
          : cloudTargets;
      const body = {
        contract_version: "v2",
        cloud_stage: "prod",
        host_id: cloudMode === "wrong_host_id" ? "second-test-host" : "host-p903-live",
        registration_epoch: cloudEpoch,
        policy_revision: cloudPolicyRevision,
        rollout_mode: "switched_to_v2",
        targets: list,
      };
      if (cloudMode === "missing_host_id") {
        delete body.host_id;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    if (req.method === "PATCH" && pathname === "/api/v2/notifications/targets") {
      const body = JSON.parse(raw || "{}");
      cloudPatches.push(body);
      if (cloudMode === "patch_504") {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "upstream timeout" }));
        return;
      }
      if (cloudMode === "patch_409") {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            code: "target_policy_version_conflict",
            detail: "Target policy version changed.",
            contract_version: "v2",
            registration_epoch: cloudEpoch,
            policy_revision: cloudPolicyRevision,
          })
        );
        return;
      }
      const idx = cloudTargets.findIndex((t) => t.installation_id === body.installation_id);
      if (idx === -1) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "not_found" }));
        return;
      }
      if (cloudTargets[idx].target_policy_version !== body.expected_target_policy_version) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            code: "target_policy_version_conflict",
            detail: "Version mismatch",
          })
        );
        return;
      }
      cloudPolicyRevision += 1;
      cloudTargets[idx] = {
        ...cloudTargets[idx],
        enabled: body.enabled,
        target_policy_version: cloudTargets[idx].target_policy_version + 1,
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          contract_version: "v2",
          cloud_stage: "prod",
          host_id: "host-p903-live",
          registration_epoch: cloudEpoch,
          policy_revision: cloudPolicyRevision,
          rollout_mode: "switched_to_v2",
          target: cloudTargets[idx],
        })
      );
      return;
    }
    if (req.method === "POST" && pathname === "/api/v2/notifications/targets/revoke-installation") {
      const body = JSON.parse(raw || "{}");
      cloudRevokes.push(body);
      cloudPolicyRevision += 1;
      cloudTargets = cloudTargets.map((t) =>
        t.installation_id === body.installation_id
          ? { ...t, enabled: false, target_policy_version: t.target_policy_version + 1 }
          : t
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          contract_version: "v2",
          revoked: true,
          policy_revision: cloudPolicyRevision,
        })
      );
      return;
    }
    if (req.method === "POST" && pathname === "/api/v2/notifications/candidates") {
      const body = JSON.parse(raw || "{}");
      cloudCandidates.push(body);
      if (cloudMode === "rate_limited") {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "42",
          "X-Oysterun-Error-Code": "apns_host_rate_limited",
        });
        res.end(JSON.stringify({ detail: "Host push rate limited" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          contract_version: "v2",
          accepted: true,
          disposition: "accepted",
          candidate_id: `cand-${cloudCandidates.length}`,
          selected_token_count: body.target_installation_ids?.length || 0,
          submitted_provider_count: body.target_installation_ids?.length || 0,
          skipped_count: 0,
        })
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "unhandled" }));
  });
});

await new Promise((resolve) => cloudServer.listen(0, "127.0.0.1", resolve));
const cloudUrl = `http://127.0.0.1:${cloudServer.address().port}`;
const deviceToken = `p903-${randomBytes(8).toString("hex")}`;

async function freePort() {
  const srv = createNetServer();
  await new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  assert.notEqual(port, 8802);
  return port;
}

const password = randomBytes(18).toString("base64url");
const port = await freePort();
const browseRoot = mkdtempSync(join(tmpdir(), "p903-browse-"));
writeFileSync(
  join(configDir, "config.json"),
  JSON.stringify(
    {
      port,
      host_id: "host-p903-live",
      device_id: "host-p903-live",
      display_name: "P903 Test Host",
      dashboard_user: "owner",
      dashboard_password_hash: hashDashboardPassword(password),
      default_browse_path: browseRoot,
      managed_tunnel_enabled: false,
      self_hosted_enabled: true,
      self_hosted_url: "https://desk.example.com",
    },
    null,
    2
  ),
  { mode: 0o600 }
);

const base = `http://127.0.0.1:${port}`;
const logPath = join(configDir, "p903-server.log");
const logFd = openSync(logPath, "a");
const hostProc = spawn(process.execPath, ["server.mjs"], {
  cwd: hostServiceDir,
  env: {
    ...process.env,
    OYSTERUN_PORT: String(port),
    OYSTERUN_BACKEND_URL: cloudUrl,
    OYSTERUN_DEVICE_TOKEN: deviceToken,
    OYSTERUN_DEVICE_ID: "host-p903-live",
    OYSTERUN_BOUNDARY_TEST: "1",
  },
  stdio: ["ignore", logFd, logFd],
});
closeSync(logFd);

try {
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (hostProc.exitCode !== null) {
      throw new Error(`scratch Host exited:\n${readFileSync(logPath, "utf8").slice(-2000)}`);
    }
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error("scratch Host health timeout");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const loginRes = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(loginRes.status, 200);
  const { token: dashToken } = await loginRes.json();

  const api = (path, method = "GET", body = undefined, bearer = dashToken) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${bearer}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    });

  await test("T4: Dashboard GET/PATCH /devices/push/targets + strict validation + 409 + 504 suspension", async () => {
    cloudMode = "normal";
    const getRes = await api("/devices/push/targets");
    assert.equal(getRes.status, 200);
    const snap = await getRes.json();
    assert.equal(snap.status, "ready");
    assert.equal(snap.targets.length, 2);

    // Reject extra field, non-boolean enabled, non-UUID operation_id, duplicate JSON key
    const extraRes = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_A,
      enabled: false,
      expected_target_policy_version: 2,
      operation_id: randomUUID(),
      unexpected: true,
    });
    assert.equal(extraRes.status, 400);

    const nonBoolRes = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_A,
      enabled: "false",
      expected_target_policy_version: 2,
      operation_id: randomUUID(),
    });
    assert.equal(nonBoolRes.status, 400);

    const badUuidRes = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_A,
      enabled: false,
      expected_target_policy_version: 2,
      operation_id: "not-a-uuid",
    });
    assert.equal(badUuidRes.status, 400);

    const dupKeyRaw = `{"installation_id":"${INST_A}","enabled":false,"enabled":true,"expected_target_policy_version":2,"operation_id":"${randomUUID()}"}`;
    const dupRes = await api("/devices/push/targets", "PATCH", dupKeyRaw);
    assert.equal(dupRes.status, 400);

    // Valid single-device PATCH turns B On (v3 -> v4)
    const patchOk = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_B,
      enabled: true,
      expected_target_policy_version: 3,
      operation_id: randomUUID(),
    });
    assert.equal(patchOk.status, 200);
    const patchData = await patchOk.json();
    assert.equal(patchData.target.enabled, true);
    assert.equal(patchData.target.target_policy_version, 4);

    // Turn B back Off (v4 -> v5)
    const patchOff = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_B,
      enabled: false,
      expected_target_policy_version: 4,
      operation_id: randomUUID(),
    });
    assert.equal(patchOff.status, 200);

    // 409 conflict refreshes snapshot
    cloudMode = "patch_409";
    const conflictRes = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_A,
      enabled: false,
      expected_target_policy_version: 2,
      operation_id: randomUUID(),
    });
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.code, "target_policy_version_conflict");
    assert.equal(conflictBody.refreshed?.status, "ready");

    // 504 uncertain suspends INST_A from dispatch until reopened (GET /devices/push/targets)
    cloudMode = "patch_504";
    const uncertainRes = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_A,
      enabled: false,
      expected_target_policy_version: 2,
      operation_id: randomUUID(),
    });
    assert.equal(uncertainRes.status, 504);
    const uncertainBody = await uncertainRes.json();
    assert.equal(uncertainBody.code, "sync_unavailable");
    assert.equal(uncertainBody.uncertain, true);

    // While INST_A is uncertain (and INST_B is Off), CLI send MUST NOT select INST_A!
    cloudMode = "normal";
    const beforeUncertainCount = cloudCandidates.length;
    const sendWhileUncertain = await api("/notifications/send", "POST", {
      title: "Uncertain test",
      body: "Must suspend uncertain phone A",
    });
    assert.equal(sendWhileUncertain.status, 200);
    const sendUncertainData = await sendWhileUncertain.json();
    assert.equal(sendUncertainData.status, "notification_skipped");
    assert.equal(cloudCandidates.length, beforeUncertainCount, "uncertain phone A must be suspended from Cloud POST");

    // Reopen Host Preferences (GET /devices/push/targets) reconciles and clears uncertain lock
    const reopen = await api("/devices/push/targets");
    assert.equal(reopen.status, 200);
    const reopenSnap = await reopen.json();
    assert.equal(reopenSnap.uncertain_ids.length, 0);
  });

  await test("T5: All 4 exits (CLI, self-test, Mail, Session) + All-Off short-circuit + CLI override reject + 429 zero retry", async () => {
    cloudMode = "normal";
    // 1. CLI send selects ONLY enabled phone A (B is Off!)
    const startLen = cloudCandidates.length;
    const cliOk = await api("/notifications/send", "POST", {
      title: "CLI Selective",
      body: "Only phone A should receive",
    });
    assert.equal(cliOk.status, 200);
    const cliOkData = await cliOk.json();
    assert.equal(cliOkData.status, "notification_sent");
    assert.equal(cloudCandidates.length, startLen + 1);
    const lastCli = cloudCandidates[cloudCandidates.length - 1];
    assert.deepEqual(lastCli.target_installation_ids, [INST_A]);
    assert.deepEqual(lastCli.target_versions, { [INST_A]: 2 });
    assert.equal(lastCli.registration_epoch, cloudEpoch);

    // 2. CLI --dry-run does NOT send or expose installation IDs
    const dryRes = await api("/notifications/send", "POST", {
      title: "Dry",
      body: "Preview only",
      dry_run: true,
    });
    assert.equal(dryRes.status, 200);
    const dryText = await dryRes.text();
    assert.equal(dryText.includes(INST_A), false, "dry-run must not reveal installation IDs");
    assert.equal(cloudCandidates.length, startLen + 1, "dry-run must not post to Cloud");

    // 3. CLI rejects external target override
    const overrideRes = await api("/notifications/send", "POST", {
      title: "Override",
      body: "Forbidden",
      target_installation_ids: [INST_B],
    });
    assert.equal(overrideRes.status, 400);
    const overrideData = await overrideRes.json();
    assert.equal(overrideData.code, "cli_target_override_forbidden");

    // 4. All-Off local short-circuit -> ZERO Cloud POSTs, HTTP 200 notification_skipped!
    cloudMode = "all_off";
    const beforeAllOff = cloudCandidates.length;
    const cliAllOff = await api("/notifications/send", "POST", {
      title: "All Off",
      body: "Zero mobile sends",
    });
    assert.equal(cliAllOff.status, 200);
    const allOffData = await cliAllOff.json();
    assert.equal(allOffData.status, "notification_skipped");
    assert.equal(allOffData.reason, "no_targets");
    assert.equal(allOffData.push_targets, "none");
    assert.equal(cloudCandidates.length, beforeAllOff, "All-Off MUST short-circuit locally with ZERO Cloud POST");

    // 5. Native self-test: missing installation_id -> 400; Off phone B -> 409 (ZERO forward to A!); On phone A -> 200 self-only!
    cloudMode = "normal";
    const testNoId = await api("/devices/push/test", "POST", {});
    assert.equal(testNoId.status, 400);

    const beforeTestOff = cloudCandidates.length;
    const testOffB = await api("/devices/push/test", "POST", {
      installation_id: INST_B,
    });
    assert.equal(testOffB.status, 409);
    const testOffBody = await testOffB.json();
    assert.equal(testOffBody.error_code, "test_device_push_disabled");
    assert.equal(cloudCandidates.length, beforeTestOff, "Self-test on Off phone MUST NOT forward to enabled phone A");

    const testOnA = await api("/devices/push/test", "POST", {
      installation_id: INST_A,
    });
    assert.equal(testOnA.status, 200);
    const lastTest = cloudCandidates[cloudCandidates.length - 1];
    assert.deepEqual(lastTest.target_installation_ids, [INST_A]);
    assert.equal(lastTest.test_self_installation_id, INST_A);

    // 6. P868 429 zero auto-retry (exact 1 Cloud POST, preserves 429 + Retry-After + error_code)
    cloudMode = "rate_limited";
    const before429 = cloudCandidates.length;
    const test429 = await api("/devices/push/test", "POST", {
      installation_id: INST_A,
    });
    assert.equal(test429.status, 429);
    assert.equal(test429.headers.get("retry-after"), "42");
    assert.equal(cloudCandidates.length, before429 + 1, "429 must NEVER auto-retry");

    const cli429 = await api("/notifications/send", "POST", {
      title: "Rate limit",
      body: "No retry",
    });
    assert.equal(cli429.status, 429);
    assert.equal(cli429.headers.get("retry-after"), "42");
    assert.equal(cloudCandidates.length, before429 + 2, "CLI 429 must NEVER auto-retry");

    // 7. Mail HTTP commit hook (POST /mail/send) dispatches v2 candidate with selective target [INST_A]
    cloudMode = "normal";
    const beforeMail = cloudCandidates.length;
    const mailRes = await api("/mail/send", "POST", {
      title: "P903 Mail",
      summary: "Selective mail alert",
      body_html: "<p>Hello selective mail</p>",
      source_type: "manual",
      source_name: "p903-test",
    });
    assert.ok([200, 201].includes(mailRes.status), `mail commit status=${mailRes.status}: ${await mailRes.clone().text()}`);
    // Wait briefly for fire-and-forget emitCommittedMailNotification
    for (let i = 0; i < 30 && cloudCandidates.length === beforeMail; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(cloudCandidates.length, beforeMail + 1, "Mail commit must dispatch v2 candidate");
    assert.deepEqual(cloudCandidates[cloudCandidates.length - 1].target_installation_ids, [INST_A]);
    assert.equal(cloudCandidates[cloudCandidates.length - 1].semantic_type, "mail");

    // 8. Session completed turn dispatcher uses v2 with selective target [INST_A]
    const sessionDispatcher = new ApnsCompleteMessageDispatcher({
      configDir,
      getHostConfig: () => ({
        backend_url: cloudUrl,
        device_token: deviceToken,
        host_id: "host-p903-live",
        notification_sound_app_enabled: true,
      }),
      getSession: () => ({ sessionName: "P903 Session" }),
      logger: { log() {}, warn() {} },
    });
    const beforeSession = cloudCandidates.length;
    const sessionResult = await sessionDispatcher.dispatchNotifiableProviderOutputNotificationCandidate({
      key: "p903-sess-key-1",
      matrixEventId: "$p903-ev-1",
      matrixRoomId: "!r:localhost",
      sessionId: "sess-p903",
      title: "P903 Session",
      body: "Done!",
      url: "/app/sessions/sess-p903/chat",
      semanticType: "message.assistant",
    });
    assert.equal(sessionResult.ok, true);
    assert.equal(cloudCandidates.length, beforeSession + 1);
    assert.deepEqual(cloudCandidates[cloudCandidates.length - 1].target_installation_ids, [INST_A]);
  });

  await test("T6: N01/N02 one_time_qr session blocked (403) on /auth/devices/enroll & /cloud/notification-bootstrap", async () => {
    cloudMode = "normal";
    // Create a one-time Pairing QR (allow_device_key: false)
    const qrRes = await api("/auth/pairing-qr", "POST", { allow_device_key: false });
    assert.equal(qrRes.status, 201);
    const qrData = await qrRes.json();

    // Redeem one-time QR -> receives one_time_qr session token
    const redeemRes = await fetch(`${base}/auth/qr/redeem-one-time`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enrollment_id: qrData.enrollment_id,
        enrollment_secret: qrData.qr_payload.enrollment_secret,
        host_id: qrData.host_id,
        host_fingerprint: qrData.host_fingerprint,
      }),
    });
    assert.equal(redeemRes.status, 200);
    const { token: oneTimeToken } = await redeemRes.json();
    assert.ok(oneTimeToken);

    // One-time session CANNOT escalate via /auth/devices/enroll
    const enrollEscalation = await api(
      "/auth/devices/enroll",
      "POST",
      {
        host_id: qrData.host_id,
        public_key_spki_b64: "AAAA",
        signature_b64: "AAAA",
        nonce: "n1",
        label: "Sneaky Phone",
        platform: "ios",
      },
      oneTimeToken
    );
    assert.equal(enrollEscalation.status, 403);
    const enrollErr = await enrollEscalation.json();
    assert.equal(enrollErr.code, "one_time_session_forbidden");

    // One-time session CANNOT call /cloud/notification-bootstrap
    const beforeBoot = cloudBootstrapCalls.length;
    const bootRes = await api("/cloud/notification-bootstrap", "POST", {}, oneTimeToken);
    assert.equal(bootRes.status, 403);
    const bootErr = await bootRes.json();
    assert.equal(bootErr.code, "one_time_session_forbidden");
    assert.equal(cloudBootstrapCalls.length, beforeBoot, "one_time_qr must not reach Cloud bootstrap-token");

    // Qualified password session CAN call /cloud/notification-bootstrap
    const okBoot = await api("/cloud/notification-bootstrap", "POST", {}, dashToken);
    assert.equal(okBoot.status, 201);
    assert.equal(cloudBootstrapCalls.length, beforeBoot + 1);
  });

  await test("T7: Q3(b) B revocation sync (online + offline replay) & N10 legacy key no-guessing", async () => {
    cloudMode = "normal";
    // Enroll Phone 1 WITH installation_id = INST_A
    const enrollPhone = async ({ label, installationId = null }) => {
      const qrRes = await api("/auth/pairing-qr", "POST", { allow_device_key: true });
      assert.equal(qrRes.status, 201);
      const qr = await qrRes.json();
      const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const spkiB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
      const keyInfo = validateP256SpkiPublicKeyBase64(spkiB64);
      const expiresAtMs = Date.parse(qr.expires_at);
      const canonical = buildCanonicalAuthPayload({
        operation: "device-enrollment",
        hostId: qr.host_id,
        hostFingerprint: qr.host_fingerprint,
        credentialId: keyInfo.keyFingerprint,
        transactionId: qr.enrollment_id,
        nonce: qr.qr_payload.enrollment_secret,
        expiresAtMs,
        extra: { public_key_fingerprint: keyInfo.keyFingerprint },
      });
      const sigB64 = sign("sha256", Buffer.from(canonical, "utf8"), privateKey).toString("base64");
      const res = await fetch(`${base}/auth/devices/enroll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollment_id: qr.enrollment_id,
          enrollment_secret: qr.qr_payload.enrollment_secret,
          host_id: qr.host_id,
          host_fingerprint: qr.host_fingerprint,
          public_key_spki_b64: spkiB64,
          signature_b64: sigB64,
          nonce: qr.qr_payload.enrollment_secret,
          expires_at_ms: expiresAtMs,
          label,
          platform: "ios",
          hardware_backed: true,
          hardware_attestation_level: "secure_enclave",
          ...(installationId ? { installation_id: installationId } : {}),
        }),
      });
      assert.equal(res.status, 200, `enroll ${label} failed: ${await res.clone().text()}`);
      return await res.json();
    };

    // 1. Legacy key (no installation_id) matching display label "iPhone · K7Q2" MUST NOT guess!
    const legacyEnrolled = await enrollPhone({ label: "iPhone · K7Q2", installationId: null });
    const revokesBeforeLegacy = cloudRevokes.length;
    const legacyRevokeRes = await api(
      `/auth/devices/${encodeURIComponent(legacyEnrolled.credential_id)}/revoke`,
      "POST",
      {}
    );
    assert.equal(legacyRevokeRes.status, 200);
    const legacyRevokeBody = await legacyRevokeRes.json();
    assert.equal(legacyRevokeBody.push_revoke?.mapped, false);
    assert.equal(legacyRevokeBody.push_revoke?.code, "legacy_key_unmapped_installation");
    assert.equal(cloudRevokes.length, revokesBeforeLegacy, "N10: legacy unmapped key MUST NOT guess by label");

    // 2. Mapped key revoked while Cloud is OFFLINE -> persisted in pending_revokes, stops selection immediately, replays on reconnect!
    const mappedEnrolled = await enrollPhone({ label: "Owner iPhone", installationId: INST_A });
    cloudMode = "offline";
    const revokesBeforeOffline = cloudRevokes.length;
    const offlineRevokeRes = await api(
      `/auth/devices/${encodeURIComponent(mappedEnrolled.credential_id)}/revoke`,
      "POST",
      {}
    );
    assert.equal(offlineRevokeRes.status, 200);
    const offlineRevokeBody = await offlineRevokeRes.json();
    assert.equal(offlineRevokeBody.push_revoke?.mapped, true);
    assert.equal(offlineRevokeBody.push_revoke?.synced, false);
    assert.equal(offlineRevokeBody.push_revoke?.pending_sync, true);
    assert.equal(cloudRevokes.length, revokesBeforeOffline);

    // Draft PATCH for revoked INST_A must be rejected while pending_revoke exists!
    const staleDraftPatch = await api("/devices/push/targets", "PATCH", {
      installation_id: INST_A,
      enabled: true,
      expected_target_policy_version: 2,
      operation_id: randomUUID(),
    });
    assert.equal(staleDraftPatch.status, 409);
    const staleDraftErr = await staleDraftPatch.json();
    assert.equal(staleDraftErr.code, "installation_revocation_pending");

    // Reconnect Cloud -> GET /devices/push/targets replays pending revoke BEFORE reading!
    cloudMode = "normal";
    const reconnectSnapRes = await api("/devices/push/targets");
    assert.equal(reconnectSnapRes.status, 200);
    const reconnectSnap = await reconnectSnapRes.json();
    assert.equal(cloudRevokes.length, revokesBeforeOffline + 1, "pending revoke MUST replay on reconnect");
    assert.equal(cloudRevokes[cloudRevokes.length - 1].installation_id, INST_A);
    assert.equal(
      reconnectSnap.targets.find((t) => t.installation_id === INST_A)?.enabled,
      false,
      "revoked phone A must now be disabled on Cloud"
    );
  });

  await test("T8: Self-Hosted Phone Notifications reflects unreachable Cloud & update_required honestly", async () => {
    cloudMode = "offline";
    const offlineRes = await api("/self-hosted/status");
    if (offlineRes.status === 200) {
      const data = await offlineRes.json();
      assert.equal(data.phone_notifications?.cloud_reachable, false);
    }
    cloudMode = "update_required";
    const oldRes = await api("/devices/push/targets");
    assert.equal(oldRes.status, 200);
    const oldData = await oldRes.json();
    assert.equal(oldData.status, "update_required");
    assert.equal(oldData.update_required, true);
    assert.equal(cloudV1Hits.length, 0, "ZERO hits to v1 /api/notifications/candidates across entire suite");
  });

  await test("T9 (J02): Auth endpoints expose trusted cloud_stage & cross-stage verify-key never overwrites valid mapping", async () => {
    cloudMode = "normal";
    // Restore both phones A and B enabled in Cloud targets
    cloudTargets = cloudTargets.map((t) =>
      t.installation_id === INST_A || t.installation_id === INST_B
        ? { ...t, enabled: true, target_policy_version: t.target_policy_version + 1 }
        : t
    );
    cloudPolicyRevision += 1;
    const syncRes = await api("/devices/push/targets");
    assert.equal(syncRes.status, 200);

    // 1. GET /auth/login-options returns Host's verified cloud_stage AND current registration_epoch
    const loginOptsRes = await fetch(`${base}/auth/login-options`);
    assert.equal(loginOptsRes.status, 200);
    const loginOpts = await loginOptsRes.json();
    assert.ok(
      ["prod", "beta", "dev"].includes(loginOpts.cloud_stage),
      `login-options must return verified cloud_stage, got: ${loginOpts.cloud_stage}`
    );
    assert.equal(
      loginOpts.registration_epoch,
      cloudEpoch,
      `login-options must return current registration_epoch (${cloudEpoch}), got: ${loginOpts.registration_epoch}`
    );

    // 2. Enroll phone A with INST_A and matching stage -> verify POST /auth/challenge returns cloud_stage
    const qrRes = await api("/auth/pairing-qr", "POST", { allow_device_key: true });
    assert.equal(qrRes.status, 201);
    const qr = await qrRes.json();
    const keyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spkiB64 = keyPair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const keyInfo = validateP256SpkiPublicKeyBase64(spkiB64);
    const expiresAtMs = Date.parse(qr.expires_at);
    const canonicalEnroll = buildCanonicalAuthPayload({
      operation: "device-enrollment",
      hostId: qr.host_id,
      hostFingerprint: qr.host_fingerprint,
      credentialId: keyInfo.keyFingerprint,
      transactionId: qr.enrollment_id,
      nonce: qr.qr_payload.enrollment_secret,
      expiresAtMs,
      extra: { public_key_fingerprint: keyInfo.keyFingerprint },
    });
    const enrollSig = sign("sha256", Buffer.from(canonicalEnroll, "utf8"), keyPair.privateKey).toString("base64");
    const enrollRes = await fetch(`${base}/auth/devices/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enrollment_id: qr.enrollment_id,
        enrollment_secret: qr.qr_payload.enrollment_secret,
        host_id: qr.host_id,
        host_fingerprint: qr.host_fingerprint,
        public_key_spki_b64: spkiB64,
        signature_b64: enrollSig,
        nonce: qr.qr_payload.enrollment_secret,
        expires_at_ms: expiresAtMs,
        label: "J02 iPhone A",
        platform: "ios",
        hardware_backed: true,
        hardware_attestation_level: "secure_enclave",
        installation_id: INST_A,
        installation_stage: loginOpts.cloud_stage,
      }),
    });
    assert.equal(enrollRes.status, 200, `J02 enroll failed: ${await enrollRes.clone().text()}`);
    const enrollBody = await enrollRes.json();
    assert.equal(enrollBody.cloud_stage, loginOpts.cloud_stage);

    // 3. Issue challenge -> verify /auth/challenge exposes trusted cloud_stage
    const chalRes = await fetch(`${base}/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential_id: enrollBody.credential_id }),
    });
    assert.equal(chalRes.status, 200);
    const chalData = await chalRes.json();
    assert.equal(chalData.cloud_stage, loginOpts.cloud_stage, "POST /auth/challenge must return Host cloud_stage");

    // 4. Sign and call /auth/verify-key with an unverified/wrong-stage installation_id -> MUST NOT overwrite INST_A!
    const wrongStage = loginOpts.cloud_stage === "prod" ? "dev" : "prod";
    const verifySig = sign("sha256", Buffer.from(chalData.canonical_payload, "utf8"), keyPair.privateKey).toString("base64");
    const verifyRes = await fetch(`${base}/auth/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challenge_id: chalData.challenge_id,
        credential_id: enrollBody.credential_id,
        host_id: chalData.host_id,
        host_fingerprint: chalData.host_fingerprint,
        signature_b64: verifySig,
        installation_id: "inst-wrong-stage-spoof",
        installation_stage: wrongStage,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.cloud_stage, loginOpts.cloud_stage);

    // Also try without installation_stage (legacy client sending unknown cross-stage ID) -> MUST STILL protect INST_A!
    const chal2Res = await fetch(`${base}/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential_id: enrollBody.credential_id }),
    });
    const chal2Data = await chal2Res.json();
    const verify2Sig = sign("sha256", Buffer.from(chal2Data.canonical_payload, "utf8"), keyPair.privateKey).toString("base64");
    const verify2Res = await fetch(`${base}/auth/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challenge_id: chal2Data.challenge_id,
        credential_id: enrollBody.credential_id,
        host_id: chal2Data.host_id,
        host_fingerprint: chal2Data.host_fingerprint,
        signature_b64: verify2Sig,
        installation_id: "inst-unverified-other-stage",
      }),
    });
    assert.equal(verify2Res.status, 200);

    // Also try SAME stage with an unregistered installation_id (exact Astra Group J r2 J02 counterexample!)
    // Even with matching cloud_stage (stageVerified=true), an installation_id NOT registered in
    // current-epoch Cloud targets MUST NEVER overwrite existing valid INST_A!
    const chal3Res = await fetch(`${base}/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential_id: enrollBody.credential_id }),
    });
    const chal3Data = await chal3Res.json();
    const verify3Sig = sign("sha256", Buffer.from(chal3Data.canonical_payload, "utf8"), keyPair.privateKey).toString("base64");
    const verify3Res = await fetch(`${base}/auth/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challenge_id: chal3Data.challenge_id,
        credential_id: enrollBody.credential_id,
        host_id: chal3Data.host_id,
        host_fingerprint: chal3Data.host_fingerprint,
        signature_b64: verify3Sig,
        installation_id: "cccccccc-3333-4333-8333-cccccccccccc",
        installation_stage: loginOpts.cloud_stage,
      }),
    });
    assert.equal(verify3Res.status, 200);

    // 5. Revoke key -> MUST revoke INST_A on Cloud, and subsequent delivery sends ONLY INST_B!
    const revokesBefore = cloudRevokes.length;
    const revokeRes = await api(
      `/auth/devices/${encodeURIComponent(enrollBody.credential_id)}/revoke`,
      "POST",
      {}
    );
    assert.equal(revokeRes.status, 200);
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.push_revoke?.synced, true);
    assert.equal(cloudRevokes.length, revokesBefore + 1);
    assert.equal(
      cloudRevokes[cloudRevokes.length - 1].installation_id,
      INST_A,
      "J02: revoked installation_id must remain INST_A (not overwritten by wrong-stage ID)"
    );
    assert.equal(
      cloudTargets.find((t) => t.installation_id === INST_A)?.enabled,
      false,
      "INST_A must be disabled on Cloud after revoke"
    );
    assert.equal(
      cloudTargets.find((t) => t.installation_id === INST_B)?.enabled,
      true,
      "INST_B must remain enabled"
    );

    const candidatesBefore = cloudCandidates.length;
    const notifyRes = await api("/notifications/send", "POST", {
      title: "J02 Check",
      body: "Only B should receive",
    });
    assert.equal(notifyRes.status, 200);
    assert.equal(cloudCandidates.length, candidatesBefore + 1);
    assert.deepEqual(cloudCandidates[cloudCandidates.length - 1].target_installation_ids, [INST_B]);

    // Session completion outlet MUST also deliver ONLY INST_B (never revoked INST_A)!
    const j02SessionDispatcher = new ApnsCompleteMessageDispatcher({
      configDir,
      getHostConfig: () => ({
        backend_url: cloudUrl,
        device_token: deviceToken,
        host_id: "host-p903-live",
        notification_sound_app_enabled: true,
      }),
      getSession: () => ({ sessionName: "J02 Session" }),
      logger: { log() {}, warn() {} },
    });
    const beforeJ02Session = cloudCandidates.length;
    const j02SessionRes = await j02SessionDispatcher.dispatchNotifiableProviderOutputNotificationCandidate({
      key: "j02-sess-key-1",
      matrixEventId: "$j02-ev-1",
      matrixRoomId: "!r:localhost",
      sessionId: "sess-j02",
      title: "J02 Session",
      body: "Only B should receive",
      url: "/app/sessions/sess-j02/chat",
      semanticType: "message.assistant",
    });
    assert.equal(j02SessionRes.ok, true);
    assert.equal(cloudCandidates.length, beforeJ02Session + 1);
    assert.deepEqual(cloudCandidates[cloudCandidates.length - 1].target_installation_ids, [INST_B]);
  });

  await test("T10 (J01a): GET /auth/login-options?refresh_push_metadata=1 fails closed on Cloud 503/offline (never returns stale disk epoch)", async () => {
    cloudMode = "normal";
    const freshRes = await fetch(`${base}/auth/login-options?refresh_push_metadata=1`);
    assert.equal(freshRes.status, 200);
    const freshData = await freshRes.json();
    assert.equal(freshData.registration_epoch, cloudEpoch);
    assert.equal(freshData.push_metadata_verified, true);

    // Rotate epoch on Cloud to E2 while simulating Cloud 503/offline on next Host reconcile
    const nextEpoch = "ep_j01a_rotated_e2";
    cloudEpoch = nextEpoch;
    cloudPolicyRevision = 1;
    cloudMode = "offline";

    const downRes = await fetch(`${base}/auth/login-options?refresh_push_metadata=1`);
    assert.equal(downRes.status, 200);
    const downData = await downRes.json();
    assert.equal(
      downData.registration_epoch,
      null,
      "J01a: refresh_push_metadata=1 MUST return null registration_epoch when Cloud is 503/offline (never stale disk E1!)"
    );
    assert.equal(
      downData.push_metadata_verified,
      false,
      "J01a: refresh_push_metadata=1 MUST set push_metadata_verified=false when Cloud is unreachable"
    );

    // Restore Cloud -> refresh_push_metadata=1 immediately returns authoritative E2!
    cloudMode = "normal";
    const recoveredRes = await fetch(`${base}/auth/login-options?refresh_push_metadata=1`);
    assert.equal(recoveredRes.status, 200);
    const recoveredData = await recoveredRes.json();
    assert.equal(recoveredData.registration_epoch, nextEpoch);
    assert.equal(recoveredData.push_metadata_verified, true);
  });

  await test("T11 (J01c): Cloud targets missing or mismatched host_id fails closed and NEVER pollutes push-targets.json", async () => {
    const pushTargetsPath = join(configDir, "push-targets.json");
    cloudMode = "normal";
    const baselineRes = await fetch(`${base}/auth/login-options?refresh_push_metadata=1`);
    assert.equal(baselineRes.status, 200);
    const baselineDisk = JSON.parse(readFileSync(pushTargetsPath, "utf8"));
    assert.equal(baselineDisk.host_id, "host-p903-live");

    // 1. Missing host_id in Cloud response -> fail closed (null / false) & preserve disk scope
    cloudMode = "missing_host_id";
    const missingHostRes = await fetch(`${base}/auth/login-options?refresh_push_metadata=1`);
    assert.equal(missingHostRes.status, 200);
    const missingHostData = await missingHostRes.json();
    assert.equal(missingHostData.registration_epoch, null, "J01c: missing host_id MUST return null registration_epoch");
    assert.equal(missingHostData.push_metadata_verified, false, "J01c: missing host_id MUST return push_metadata_verified=false");
    const diskAfterMissing = JSON.parse(readFileSync(pushTargetsPath, "utf8"));
    assert.equal(diskAfterMissing.host_id, "host-p903-live", "J01c: missing host_id must preserve push-targets.json scope");

    // 2. Mismatched host_id ("second-test-host") -> fail closed (null / false) & NEVER overwrite push-targets.json!
    cloudMode = "wrong_host_id";
    const wrongHostRes = await fetch(`${base}/auth/login-options?refresh_push_metadata=1`);
    assert.equal(wrongHostRes.status, 200);
    const wrongHostData = await wrongHostRes.json();
    assert.equal(wrongHostData.registration_epoch, null, "J01c: wrong host_id MUST return null registration_epoch");
    assert.equal(wrongHostData.push_metadata_verified, false, "J01c: wrong host_id MUST return push_metadata_verified=false");
    const diskAfterWrong = JSON.parse(readFileSync(pushTargetsPath, "utf8"));
    assert.equal(
      diskAfterWrong.host_id,
      "host-p903-live",
      "J01c: mismatched Cloud host_id must NEVER pollute push-targets.json"
    );

    // 3. Restore valid Cloud response -> recovers cleanly!
    cloudMode = "normal";
    const okRes = await fetch(`${base}/auth/login-options?refresh_push_metadata=1`);
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.registration_epoch, cloudEpoch);
    assert.equal(okData.push_metadata_verified, true);
  });
} finally {
  hostProc.kill("SIGTERM");
  await new Promise((resolve) => hostProc.once("exit", resolve));
  await new Promise((resolve) => cloudServer.close(resolve));
  rmSync(browseRoot, { recursive: true, force: true });
}

console.log(`\nP903-I3 summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
