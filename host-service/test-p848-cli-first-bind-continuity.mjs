// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { generateKeyPairSync, sign, verify, X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachHostListenerIdentity, listenerPin, localListenerBindingPath, LISTENER_AUDIENCE } from "./host-listener-identity.mjs";
import { runProductCli } from "./cli/product-cli.mjs";

// P848/P849 (c-18 / R-04): CLI listener continuity across Local-only -> first Cloud bind,
// unbind, and same-account / different-account rebind, strictly gated by positive
// same-listener evidence (verified TLS SPKI pin + canonical local-<pin> promotion).

const STAGE = "beta";
const roots = [];
process.on("exit", () => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const tempRoot = (prefix) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
};
async function withDefaultConfigDir(dir, fn) {
  const prev = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = dir;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prev;
  }
}
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const listen = (server, host = "127.0.0.1", port = 0) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server.address().port));
  });
const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

async function startCloud() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "p848-c18-test", alg: "ES256", use: "sig" };
  const devices = new Map();
  const names = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://cloud");
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/connectivity/authority/jwks") return send(200, { keys: [jwk] });
    if (url.pathname.startsWith("/api/connectivity/listener-name/")) {
      const hostname = url.pathname.split("/").pop();
      const id = names.get(hostname);
      const device = [...devices.values()].find((d) => d.id === id);
      return id ? send(200, { host_id: id, origin: device.names[0] }) : send(404, { detail: "listener_name_not_found" });
    }
    if (url.pathname === "/api/connectivity/host/listener-identity" && req.method === "POST") {
      const device = devices.get((req.headers.authorization || "").replace(/^Bearer /, ""));
      if (!device) return send(401, {});
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      const pin = listenerPin(body.certificate);
      const context = [LISTENER_AUDIENCE, STAGE, device.id, pin].join("\n");
      if (!verify("sha256", Buffer.from(context), new X509Certificate(body.certificate).publicKey, Buffer.from(body.proof, "base64"))) {
        return send(422, { detail: "invalid_listener_proof" });
      }
      const now = Math.floor(Date.now() / 1000);
      const head = b64({ alg: "ES256", kid: jwk.kid, typ: "JWT" });
      const claims = b64({
        iss: "oysterun-cloud",
        aud: LISTENER_AUDIENCE,
        sub: device.id,
        stage: STAGE,
        iat: now,
        exp: now + 3600,
        spki_sha256: pin,
        origins: device.names.filter((name) => names.get(new URL(name).hostname) === device.id),
      });
      const signature = sign("sha256", Buffer.from(`${head}.${claims}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
      return send(200, { identity: `${head}.${claims}.${signature.toString("base64url")}` });
    }
    send(404, {});
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    server,
    devices,
    names,
    register(id, origins) {
      devices.set(`device-${id}`, { id, names: [...origins] });
      for (const o of origins) names.set(new URL(o).hostname, id);
    },
  };
}

async function startLifecycleHost(cloud, { name, homeRoot = tempRoot(`p848-c18-home-${name}-`), configSubdir = ".oysterun", port = 0 }) {
  const root = join(homeRoot, configSubdir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const requests = [];
  let registrationState = null;
  let managedOrigins = [];
  let loginSeq = 0;
  const validLocalTokens = new Set();
  const validAccountTokens = new Set();
  let failLogoutStatus = 0;
  let onLogoutRequest = null;
  let identity;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://host");
    let text = "";
    for await (const chunk of req) text += chunk;
    const entry = {
      path: url.pathname,
      method: req.method,
      auth: req.headers.authorization || null,
      runtime: req.headers["x-oysterun-capability-auth"] || null,
      encrypted: Boolean(req.socket.encrypted),
      remote: req.socket.remoteAddress,
      body: text ? JSON.parse(text) : null,
    };
    if (url.pathname !== "/health") requests.push(entry);
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/health") {
      return send(200, {
        device_id: registrationState?.deviceId || null,
        host_address: managedOrigins[0] || null,
        host_origins: [...managedOrigins],
        ...(url.searchParams.has("cli_identity") ? { cli_listener: identity.describe() } : {}),
      });
    }
    if (url.pathname === "/auth/login") {
      if (entry.body?.password !== `${name}-password`) return send(401, { error: "bad password" });
      loginSeq += 1;
      const token = `${name}-local-token-${loginSeq}`;
      validLocalTokens.add(token);
      return send(200, { token });
    }
    const token = (entry.auth || "").replace(/^Bearer /, "");
    if (url.pathname === "/auth/logout") {
      if (typeof onLogoutRequest === "function") await onLogoutRequest({ token, entry });
      if (failLogoutStatus) return send(failLogoutStatus, { error: "forced logout failure" });
      if (!validLocalTokens.has(token) && !validAccountTokens.has(token)) {
        return send(401, { error: "Authentication required" });
      }
      validLocalTokens.delete(token);
      validAccountTokens.delete(token);
      return send(200, { logged_out: true });
    }
    if (url.pathname === "/auth/status") {
      if (validLocalTokens.has(token) || validAccountTokens.has(token)) {
        return send(200, { authenticated: true, user_id: "owner" });
      }
      return send(401, { error: "Authentication required" });
    }
    const isRuntimeGrant = entry.runtime === "runtime" && token.startsWith(`grant-${name}`);
    if (url.pathname === "/telegram/status" && isRuntimeGrant) {
      return send(403, { error: "Runtime capability cannot access host-wide /telegram/status" });
    }
    if (!validLocalTokens.has(token) && !validAccountTokens.has(token) && !isRuntimeGrant) {
      return send(401, { error: "Authentication required" });
    }
    return send(200, {
      host: name,
      device_id: registrationState?.deviceId || null,
      sessions: [],
      session_id: url.searchParams.get("session_id") || entry.body?.session_id || null,
      ...(url.pathname === "/session/status" ? { telegram: { enabled: true }, telegram_runtime: {} } : {}),
    });
  });

  const listening = await listen(server, "127.0.0.1", port);
  identity = attachHostListenerIdentity(server, {
    root,
    port: listening,
    addresses: () => ({ host_origins: [...managedOrigins, `http://127.0.0.1:${listening}`] }),
    registration: () => registrationState,
  });

  async function syncCloudIdentityFile(summary) {
    writeFileSync(join(root, "cloud_identity.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
  }

  async function bindToCloud({ deviceId, origins, accountOwner, waitAttestation = true }) {
    managedOrigins = [...origins];
    registrationState = {
      backendUrl: cloud.url,
      backendStage: STAGE,
      deviceId,
      deviceToken: `device-${deviceId}`,
    };
    cloud.register(deviceId, origins);
    await syncCloudIdentityFile({
      host_id: deviceId,
      device_id: deviceId,
      device_token: `device-${deviceId}`,
      bound: true,
      account_owner: accountOwner,
    });
    identity.describe();
    if (waitAttestation && origins.length) {
      for (let i = 0; !identity.describe().identity; i += 1) {
        assert.ok(i < 200, `${name} attestation`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
  }

  async function unbindFromCloud({ revokeAccountTokens = true } = {}) {
    managedOrigins = [];
    if (revokeAccountTokens) validAccountTokens.clear();
    if (registrationState) {
      await syncCloudIdentityFile({
        host_id: registrationState.deviceId,
        device_id: registrationState.deviceId,
        device_token: registrationState.deviceToken,
        bound: false,
      });
    }
    identity.describe();
  }

  return {
    name,
    homeRoot,
    root,
    port: listening,
    origin: `http://127.0.0.1:${listening}`,
    server,
    identity,
    requests,
    validLocalTokens,
    validAccountTokens,
    get origins() {
      return [...managedOrigins];
    },
    credentialed: () => requests.filter((r) => r.auth),
    bindToCloud,
    unbindFromCloud,
    setFailLogoutStatus(code) { failLogoutStatus = code; },
    setOnLogoutRequest(fn) { onLogoutRequest = fn; },
  };
}

function makeNetwork(hostsRef, calls = []) {
  const fetchFn = async (url, init = {}) => {
    const target = new URL(url);
    calls.push(target.origin + target.pathname);
    if (target.protocol === "https:") {
      const host = hostsRef().find((h) => h.origins.includes(target.origin));
      if (!host) throw new TypeError("fetch failed");
      const response = await fetch(`http://127.0.0.1:${host.port}${target.pathname}${target.search}`, {
        ...init,
        redirect: "manual",
      });
      host.requests.filter((r) => !r.encrypted).forEach((r) => {
        r.via = "tunnel";
      });
      return response;
    }
    return fetch(url, init);
  };
  return fetchFn;
}

function makeProfileStore(hosts = {}, currentHost = undefined) {
  const path = join(tempRoot("p848-c18-store-"), "cli-profiles.json");
  const payload = {
    version: 2,
    contract: "p86_cli_profile_0600_token_fallback_v1",
    ...(currentHost ? { current_host: currentHost } : {}),
    profiles: {},
    hosts,
  };
  writeFileSync(path, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return path;
}

async function runCli(argv, { env = {}, fetchFn, cloudUrl, list = async () => [] }) {
  let out = "";
  const stream = {
    write: (chunk) => {
      out += chunk;
    },
  };
  const code = await runProductCli({
    argv: [...argv, "--json"],
    env: { OYSTERUN_CLOUD_BACKEND_STAGE: STAGE, ...env },
    fetchFn,
    stdout: stream,
    stderr: stream,
    transport: { list, backend: cloudUrl, stage: STAGE, restartWaitMs: 300, restartRetryMs: 50 },
  });
  let json = null;
  try {
    json = JSON.parse(out);
  } catch {
    json = null;
  }
  return { code, out, json };
}

const A_MANAGED_1 = "https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com";
const A_MANAGED_2 = "https://h-bbbbbbbbbbbbbbbb.tunnel.oysterun.com";
const B_MANAGED = "https://h-cccccccccccccccc.tunnel.oysterun.com";

test("First bind continuity: implicit/explicit terminal CLI, auth status, auth login recovery, and auth logout", async () => {
  const cloud = await startCloud();
  const hostA = await startLifecycleHost(cloud, { name: "A" });
  const hosts = [hostA];
  const calls = [];
  const fetchFn = makeNetwork(() => hosts, calls);
  try {
    await withDefaultConfigDir(hostA.root, async () => {
    const localBinding = hostA.identity.binding();
    const expectedLocalId = `local-${localBinding.pin}`;
    assert.equal(localBinding.host_id, expectedLocalId);
    assert.equal(localBinding.local_host_id, expectedLocalId);

    const profilePath = makeProfileStore({});
    const baseEnv = { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: profilePath };

    // 1. Pre-bind login in Local-only mode saves local-<pin>.
    const preLogin = await runCli(["auth", "login", "--host", hostA.origin, "--password", "A-password"], {
      env: baseEnv,
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(preLogin.code, 0, preLogin.out);
    assert.equal(preLogin.json.result.host_id, expectedLocalId);
    let store = JSON.parse(readFileSync(profilePath, "utf8"));
    assert.equal(store.current_host, expectedLocalId);
    assert.ok(store.hosts[expectedLocalId]?.token);
    const preBindToken = store.hosts[expectedLocalId].token;

    // Pre-bind sessions list works.
    const preList = await runCli(["sessions", "list"], { env: baseEnv, fetchFn, cloudUrl: cloud.url });
    assert.equal(preList.code, 0, preList.out);
    assert.equal(hostA.credentialed().slice(-1)[0].encrypted, true);

    // 2. First Cloud bind (Account A): host_id transitions local-<pin> -> dev-host-1 with same pin.
    await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_1], accountOwner: "acct-A" });
    const boundBinding = JSON.parse(readFileSync(localListenerBindingPath(hostA.root), "utf8"));
    assert.equal(boundBinding.host_id, "dev-host-1");
    assert.equal(boundBinding.local_host_id, expectedLocalId);
    assert.equal(boundBinding.pin, localBinding.pin);

    // 2a. Implicit CLI WITHOUT OYSTERUN_CONFIG_DIR continues without re-login over verified local TLS.
    const beforeCalls = calls.filter((c) => c.startsWith("https:")).length;
    const implicitDefault = await runCli(["sessions", "list"], { env: baseEnv, fetchFn, cloudUrl: cloud.url });
    assert.equal(implicitDefault.code, 0, `implicit default failed: ${implicitDefault.out}`);
    assert.equal(hostA.credentialed().slice(-1)[0].auth, `Bearer ${preBindToken}`);
    assert.equal(hostA.credentialed().slice(-1)[0].encrypted, true);

    // 2b. Implicit CLI WITH OYSTERUN_CONFIG_DIR continues without re-login.
    const implicitConfigDir = await runCli(["sessions", "list"], {
      env: { ...baseEnv, OYSTERUN_CONFIG_DIR: hostA.root },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(implicitConfigDir.code, 0, `implicit OYSTERUN_CONFIG_DIR failed: ${implicitConfigDir.out}`);
    assert.equal(hostA.credentialed().slice(-1)[0].auth, `Bearer ${preBindToken}`);
    assert.equal(hostA.credentialed().slice(-1)[0].encrypted, true);

    // 2c. Explicit loopback --host http://127.0.0.1:<port> continues without re-login.
    const explicitLoopback = await runCli(["sessions", "list", "--host", hostA.origin], {
      env: baseEnv,
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(explicitLoopback.code, 0, `explicit loopback failed: ${explicitLoopback.out}`);
    assert.equal(hostA.credentialed().slice(-1)[0].auth, `Bearer ${preBindToken}`);
    assert.equal(hostA.credentialed().slice(-1)[0].encrypted, true);

    // 2d. Explicit permanent Managed --host https://h-... (both WITH and WITHOUT OYSTERUN_CONFIG_DIR).
    const explicitManagedCfg = await runCli(["sessions", "list", "--host", A_MANAGED_1], {
      env: { ...baseEnv, OYSTERUN_CONFIG_DIR: hostA.root },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(explicitManagedCfg.code, 0, `explicit managed w/ config dir failed: ${explicitManagedCfg.out}`);
    assert.equal(hostA.credentialed().slice(-1)[0].auth, `Bearer ${preBindToken}`);
    assert.equal(hostA.credentialed().slice(-1)[0].encrypted, true);

    const explicitManagedDefault = await runCli(["sessions", "list", "--host", A_MANAGED_1], {
      env: baseEnv,
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(explicitManagedDefault.code, 0, `explicit managed default failed: ${explicitManagedDefault.out}`);
    assert.equal(hostA.credentialed().slice(-1)[0].auth, `Bearer ${preBindToken}`);
    assert.equal(hostA.credentialed().slice(-1)[0].encrypted, true);

    // Zero remote HTTPS Tunnel traffic was used for any of the promoted local calls.
    assert.equal(calls.filter((c) => c.startsWith("https:")).length, beforeCalls, "promoted local CLI must never use Tunnel");

    // 2e. auth status reports authenticated and promoted host_id.
    const authStatus = await runCli(["auth", "status", "--host", hostA.origin], {
      env: baseEnv,
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(authStatus.code, 0, authStatus.out);
    assert.equal(authStatus.json.result.authenticated, true);
    assert.equal(authStatus.json.result.host_id, "dev-host-1");

    // 3. Legitimate `auth login` recovery succeeds even if pre-bind token was revoked,
    // promotes store key to dev-host-1, retires local-<pin>, and never copies untrusted origins.
    const badPw = await runCli(["auth", "login", "--host", hostA.origin, "--password", "wrong-password"], {
      env: baseEnv,
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(badPw.code, 0);
    store = JSON.parse(readFileSync(profilePath, "utf8"));
    assert.equal(store.current_host, expectedLocalId, "failed recovery login must leave existing store unchanged");

    // Inject a tampered origin into superseded local-<pin> and revoke its token to prove clean recovery.
    store.hosts[expectedLocalId].origins.push("https://h-untrustedvictim00.tunnel.oysterun.com");
    writeFileSync(profilePath, JSON.stringify(store, null, 2), { mode: 0o600 });
    hostA.validLocalTokens.delete(preBindToken);

    const recoveryLogin = await runCli(["auth", "login", "--host", hostA.origin, "--password", "A-password"], {
      env: baseEnv,
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(recoveryLogin.code, 0, `auth login recovery failed: ${recoveryLogin.out}`);
    assert.equal(recoveryLogin.json.result.host_id, "dev-host-1");
    store = JSON.parse(readFileSync(profilePath, "utf8"));
    assert.equal(store.current_host, "dev-host-1");
    assert.deepEqual(Object.keys(store.hosts), ["dev-host-1"]);
    assert.equal(store.hosts[expectedLocalId], undefined, "superseded local-<pin> entry must be retired on login recovery");
    assert.ok(store.hosts["dev-host-1"].origins.includes(A_MANAGED_1));
    assert.ok(store.hosts["dev-host-1"].origins.includes(hostA.origin));
    assert.equal(
      store.hosts["dev-host-1"].origins.includes("https://h-untrustedvictim00.tunnel.oysterun.com"),
      false,
      "recovery login must never copy untrusted origins from superseded local-<pin>"
    );
    const postBindToken = store.hosts["dev-host-1"].token;
    assert.notEqual(postBindToken, preBindToken);
    // Re-add preBindToken solely for the separate pre-bind logout sub-check below.
    hostA.validLocalTokens.add(preBindToken);

    const afterRecovery = await runCli(["sessions", "list"], { env: baseEnv, fetchFn, cloudUrl: cloud.url });
    assert.equal(afterRecovery.code, 0, afterRecovery.out);
    assert.equal(hostA.credentialed().slice(-1)[0].auth, `Bearer ${postBindToken}`);

    // 4. auth logout works cleanly both on upgraded post-bind profile and on an un-upgraded pre-bind profile.
    const logoutPost = await runCli(["auth", "logout", "--host", hostA.origin, "--forget"], {
      env: baseEnv,
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(logoutPost.code, 0, logoutPost.out);
    store = JSON.parse(readFileSync(profilePath, "utf8"));
    assert.deepEqual(Object.keys(store.hosts), []);

    // Pre-bind profile logout after promotion:
    const preOnlyPath = makeProfileStore(
      {
        [expectedLocalId]: {
          host_id: expectedLocalId,
          origin: hostA.origin,
          origins: [hostA.origin],
          token: preBindToken,
        },
      },
      expectedLocalId
    );
    const logoutPre = await runCli(["auth", "logout", "--host", A_MANAGED_1, "--forget"], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: preOnlyPath },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(logoutPre.code, 0, logoutPre.out);
    const preOnlyAfter = JSON.parse(readFileSync(preOnlyPath, "utf8"));
    assert.deepEqual(Object.keys(preOnlyAfter.hosts), []);
    });
  } finally {
    await close(hostA.server);
    await close(cloud.server);
  }
});

test("Running Session, Agent, and Scheduler continuity + terminal unbind/rebind + account revocation preserved", async () => {
  const cloud = await startCloud();
  const hostA = await startLifecycleHost(cloud, { name: "A" });
  const hosts = [hostA];
  const calls = [];
  const fetchFn = makeNetwork(() => hosts, calls);
  try {
    await withDefaultConfigDir(hostA.root, async () => {
    const preBindBinding = hostA.identity.binding();
    const expectedLocalId = `local-${preBindBinding.pin}`;
    assert.equal(preBindBinding.host_id, expectedLocalId);

    // Terminal store has a distinct password token; runtime callers must NEVER use it (canUseStore isolation).
    const terminalLoginPath = makeProfileStore({});
    const terminalEnv = { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: terminalLoginPath };
    assert.equal(
      (await runCli(["auth", "login", "--host", hostA.origin, "--password", "A-password"], { env: terminalEnv, fetchFn, cloudUrl: cloud.url })).code,
      0
    );
    const terminalLocalToken = JSON.parse(readFileSync(terminalLoginPath, "utf8")).hosts[expectedLocalId].token;

    // Also create a separate account-sourced terminal profile to verify revocation behavior is untouched.
    const acctToken = "A-account-session-token";
    hostA.validAccountTokens.add(acctToken);
    const acctProfilePath = makeProfileStore(
      {
        [expectedLocalId]: {
          host_id: expectedLocalId,
          origin: hostA.origin,
          origins: [hostA.origin],
          token: acctToken,
        },
      },
      expectedLocalId
    );

    const sessionEnv = {
      HOME: hostA.homeRoot,
      OYSTERUN_CLI_PROFILE_PATH: terminalLoginPath,
      OYSTERUN_HOST_ORIGIN: hostA.origin,
      OYSTERUN_CLI_HOST_BINDING: JSON.stringify(preBindBinding),
      OYSTERUN_CAPABILITY_TOKEN: "grant-A-session",
      OYSTERUN_SESSION_ID: "sess-1",
    };
    const agentEnv = {
      HOME: hostA.homeRoot,
      OYSTERUN_CLI_PROFILE_PATH: terminalLoginPath,
      OYSTERUN_HOST_ORIGIN: hostA.origin,
      OYSTERUN_CLI_HOST_BINDING: JSON.stringify(preBindBinding),
      OYSTERUN_CAPABILITY_TOKEN: "grant-A-agent",
      OYSTERUN_SESSION_ID: "sess-agent-1",
      OYSTERUN_AGENT_ID: "agent-1",
    };
    const schedulerEnv = {
      HOME: hostA.homeRoot,
      OYSTERUN_CLI_PROFILE_PATH: terminalLoginPath,
      OYSTERUN_HOST_ORIGIN: hostA.origin,
      OYSTERUN_CLI_HOST_BINDING: JSON.stringify(preBindBinding),
      OYSTERUN_CAPABILITY_TOKEN: "grant-A-scheduler",
      OYSTERUN_SCHEDULE_RUN_ID: "run-1",
      OYSTERUN_AGENT_ID: "agent-sched-1",
    };

    async function assertRuntimeContinuity(phaseLabel, boundManagedOrigin = null) {
      // Session implicit & explicit loopback
      for (const argv of [["sessions", "list"], ["sessions", "list", "--host", hostA.origin]]) {
        const res = await runCli(argv, { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
        assert.equal(res.code, 0, `${phaseLabel} session ${argv.join(" ")}: ${res.out}`);
        const req = hostA.credentialed().slice(-1)[0];
        assert.equal(req.auth, "Bearer grant-A-session", `${phaseLabel}: must use session grant, not terminal store`);
        assert.equal(req.runtime, "runtime");
        assert.equal(req.encrypted, true);
      }
      if (boundManagedOrigin) {
        const resOwnManaged = await runCli(["sessions", "list", "--host", boundManagedOrigin], {
          env: sessionEnv,
          fetchFn,
          cloudUrl: cloud.url,
        });
        assert.equal(resOwnManaged.code, 0, `${phaseLabel} session explicit own managed: ${resOwnManaged.out}`);
        const req = hostA.credentialed().slice(-1)[0];
        assert.equal(req.auth, "Bearer grant-A-session");
        assert.equal(req.runtime, "runtime");
        assert.equal(req.encrypted, true);
      }
      // Agent
      const agentRes = await runCli(["sessions", "status"], { env: agentEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(agentRes.code, 0, `${phaseLabel} agent: ${agentRes.out}`);
      assert.equal(agentRes.json.result.session_id, "sess-agent-1");
      const agentReq = hostA.credentialed().slice(-1)[0];
      assert.equal(agentReq.auth, "Bearer grant-A-agent");
      assert.equal(agentReq.runtime, "runtime");
      assert.equal(agentReq.encrypted, true);
      // Scheduler
      const schedRes = await runCli(["sessions", "list"], { env: schedulerEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(schedRes.code, 0, `${phaseLabel} scheduler: ${schedRes.out}`);
      const schedReq = hostA.credentialed().slice(-1)[0];
      assert.equal(schedReq.auth, "Bearer grant-A-scheduler");
      assert.equal(schedReq.runtime, "runtime");
      assert.equal(schedReq.encrypted, true);
      // Terminal local-password login continuity
      const termRes = await runCli(["sessions", "list"], { env: terminalEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(termRes.code, 0, `${phaseLabel} terminal local login: ${termRes.out}`);
      assert.equal(hostA.credentialed().slice(-1)[0].auth, `Bearer ${terminalLocalToken}`);
      assert.equal(hostA.credentialed().slice(-1)[0].runtime, null);
    }

    // Phase 1: Local-only (pre-bind)
    await assertRuntimeContinuity("local-only");

    // Phase 2: First bind to Account A
    await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_1], accountOwner: "acct-A" });
    await assertRuntimeContinuity("first-bind-A", A_MANAGED_1);

    // Account-sourced token still works while bound to Account A
    const acctBoundOk = await runCli(["sessions", "list"], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: acctProfilePath },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(acctBoundOk.code, 0, acctBoundOk.out);

    // Phase 3: Unbind back to Local-only (revokes account-sourced token, preserves local password + runtime grants)
    await hostA.unbindFromCloud({ revokeAccountTokens: true });
    await assertRuntimeContinuity("unbound");
    const acctAfterUnbind = await runCli(["sessions", "list"], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: acctProfilePath },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(acctAfterUnbind.code, 0, "revoked account token must still fail with 401 after unbind");
    assert.match(acctAfterUnbind.out, /401|Authentication required/);

    // Phase 4: Same-account rebind (Account A)
    await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_1], accountOwner: "acct-A" });
    await assertRuntimeContinuity("rebind-same-account-A", A_MANAGED_1);

    // Phase 5: Different-account rebind (Account B, new permanent Managed origin, account tokens revoked)
    await hostA.unbindFromCloud({ revokeAccountTokens: true });
    await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_2], accountOwner: "acct-B" });
    await assertRuntimeContinuity("rebind-different-account-B", A_MANAGED_2);

    // Zero remote HTTPS Tunnel traffic across the entire lifecycle.
    assert.equal(calls.filter((c) => c.startsWith("https:")).length, 0);
    });
  } finally {
    await close(hostA.server);
    await close(cloud.server);
  }
});

test("Negative identity controls fail closed with zero credential leakage", async () => {
  const cloud = await startCloud();
  const hostA = await startLifecycleHost(cloud, { name: "A" });
  const hostB = await startLifecycleHost(cloud, { name: "B" });
  const hosts = [hostA, hostB];
  const calls = [];
  const fetchFn = makeNetwork(() => hosts, calls);
  try {
    await withDefaultConfigDir(hostA.root, async () => {
    const localBindingA = hostA.identity.binding();
    const localIdA = `local-${localBindingA.pin}`;
    const otherPin = "f".repeat(64);
    assert.notEqual(otherPin, localBindingA.pin);

    await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_1], accountOwner: "acct-A" });
    await hostB.bindToCloud({ deviceId: "dev-host-2", origins: [B_MANAGED], accountOwner: "acct-B" });
    hostA.requests.length = 0;
    hostB.requests.length = 0;

    // N1: Arbitrary local_host_id alias in binding.json is rejected by bindingAt.
    const bindingPath = localListenerBindingPath(hostA.root);
    const validBindingJson = readFileSync(bindingPath, "utf8");
    const parsedBinding = JSON.parse(validBindingJson);
    for (const badAlias of ["local-arbitrary", `local-${otherPin}`, "dev-host-2", ""]) {
      writeFileSync(bindingPath, JSON.stringify({ ...parsedBinding, local_host_id: badAlias }), { mode: 0o600 });
      const res = await runCli(["sessions", "list", "--host", hostA.origin], {
        env: {
          HOME: hostA.homeRoot,
          OYSTERUN_CONFIG_DIR: hostA.root,
          OYSTERUN_CLI_PROFILE_PATH: makeProfileStore({
            [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-local-token-n1" },
          }, localIdA),
        },
        fetchFn,
        cloudUrl: cloud.url,
      });
      assert.notEqual(res.code, 0, `arbitrary alias ${badAlias} must fail`);
      assert.match(res.out, /Invalid local Host binding/);
    }
    writeFileSync(bindingPath, validBindingJson, { mode: 0o600 });
    assert.equal(hostA.credentialed().length + hostB.credentialed().length, 0);

    // N2: Saved profile belonging to a different Host/device_id at same loopback origin fails closed.
    const diffDeviceStore = makeProfileStore(
      {
        "dev-other": { host_id: "dev-other", origin: hostA.origin, origins: [hostA.origin], token: "other-token" },
      },
      "dev-other"
    );
    const n2 = await runCli(["sessions", "list", "--host", hostA.origin], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: diffDeviceStore },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n2.code, 0);
    assert.match(n2.out, /Host login belongs to a different Host|conflicts with saved login|does not match/);
    assert.equal(hostA.credentialed().length, 0);

    // N3: Injected runtime binding with different device_id (even with same pin!) fails closed.
    const n3 = await runCli(["sessions", "list"], {
      env: {
        HOME: hostA.homeRoot,
        OYSTERUN_HOST_ORIGIN: hostA.origin,
        OYSTERUN_CLI_HOST_BINDING: JSON.stringify({ ...parsedBinding, host_id: "dev-other" }),
        OYSTERUN_CAPABILITY_TOKEN: "grant-A-other",
        OYSTERUN_SESSION_ID: "sess-n3",
      },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n3.code, 0);
    assert.match(n3.out, /Host listener binding changed/);
    assert.equal(hostA.credentialed().length, 0);

    // N4: Injected runtime binding with wrong pin (or local-<other-pin>) fails closed.
    for (const badInjected of [
      { ...localBindingA, pin: otherPin, host_id: `local-${otherPin}`, local_host_id: `local-${otherPin}` },
      { ...localBindingA, host_id: `local-${otherPin}` },
      { ...localBindingA, local_host_id: "local-tampered" },
    ]) {
      const n4 = await runCli(["sessions", "list"], {
        env: {
          HOME: hostA.homeRoot,
          OYSTERUN_HOST_ORIGIN: hostA.origin,
          OYSTERUN_CLI_HOST_BINDING: JSON.stringify(badInjected),
          OYSTERUN_CAPABILITY_TOKEN: "grant-A-badpin",
          OYSTERUN_SESSION_ID: "sess-n4",
        },
        fetchFn,
        cloudUrl: cloud.url,
      });
      assert.notEqual(n4.code, 0);
      assert.match(n4.out, /Host listener binding changed/);
    }
    assert.equal(hostA.credentialed().length, 0);

    // N5: Saved profile with local-<other-pin> at same loopback port fails closed.
    const wrongPinStore = makeProfileStore(
      {
        [`local-${otherPin}`]: {
          host_id: `local-${otherPin}`,
          origin: hostA.origin,
          origins: [hostA.origin],
          token: "wrong-pin-token",
        },
      },
      `local-${otherPin}`
    );
    const n5 = await runCli(["sessions", "list", "--host", hostA.origin], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: wrongPinStore },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n5.code, 0);
    assert.match(n5.out, /Host login belongs to a different Host|conflicts with saved login|does not match/);
    assert.equal(hostA.credentialed().length, 0);

    // N6: Remote route (binding === null) NEVER falls back to local-<pin>, even if tampered origins include remote URL.
    const localOnlyStore = makeProfileStore(
      {
        [localIdA]: {
          host_id: localIdA,
          origin: hostA.origin,
          origins: [hostA.origin],
          token: "A-secret-local-token",
        },
      },
      localIdA
    );
    const n6a = await runCli(["sessions", "list", "--host", B_MANAGED], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: localOnlyStore },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n6a.code, 0);
    assert.match(n6a.out, /Dashboard token or scoped runtime capability token is required/);
    assert.equal(hostB.credentialed().length, 0);

    const tamperedRemoteLocalStore = makeProfileStore(
      {
        [localIdA]: {
          host_id: localIdA,
          origin: B_MANAGED,
          origins: [B_MANAGED, hostA.origin],
          token: "A-secret-local-token",
        },
      },
      localIdA
    );
    const n6b = await runCli(["sessions", "list", "--host", B_MANAGED], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: tamperedRemoteLocalStore },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n6b.code, 0);
    assert.match(n6b.out, /Host login belongs to a different Host/);
    assert.equal(hostB.credentialed().length, 0);

    // N7: Stale local-<pin> credential is NEVER used when a post-bind store.hosts[deviceId] entry exists.
    hostA.validLocalTokens.add("A-fresh-postbind-token");
    hostA.validLocalTokens.add("A-stale-prebind-token");
    const dualStore = makeProfileStore(
      {
        // Deliberately insert stale local-<pin> FIRST to defeat naive savedAt() order!
        [localIdA]: {
          host_id: localIdA,
          origin: hostA.origin,
          origins: [hostA.origin],
          token: "A-stale-prebind-token",
        },
        "dev-host-1": {
          host_id: "dev-host-1",
          origin: A_MANAGED_1,
          origins: [A_MANAGED_1],
          token: "A-fresh-postbind-token",
        },
      },
      localIdA
    );
    const n7a = await runCli(["sessions", "list", "--host", hostA.origin], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: dualStore },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.equal(n7a.code, 0, n7a.out);
    assert.equal(hostA.credentialed().slice(-1)[0].auth, "Bearer A-fresh-postbind-token", "must use post-bind profile, never stale local-<pin>");

    // N7b: Logged-out post-bind profile (no token) must NOT fall back to stale local-<pin> token.
    const loggedOutPostBindStore = makeProfileStore(
      {
        [localIdA]: {
          host_id: localIdA,
          origin: hostA.origin,
          origins: [hostA.origin],
          token: "A-stale-prebind-token",
        },
        "dev-host-1": {
          host_id: "dev-host-1",
          origin: A_MANAGED_1,
          origins: [A_MANAGED_1],
        },
      },
      "dev-host-1"
    );
    const reqsBeforeN7b = hostA.credentialed().length;
    const n7b = await runCli(["sessions", "list", "--host", hostA.origin], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: loggedOutPostBindStore },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n7b.code, 0);
    assert.match(n7b.out, /Dashboard token or scoped runtime capability token is required/);
    assert.equal(hostA.credentialed().length, reqsBeforeN7b, "stale local-<pin> token must never be sent after post-bind logout");

    // N8: Pre-bind runtime Session on A targeting remote Host B sends zero credentials to A or B.
    const reqsBeforeN8 = hostA.credentialed().length + hostB.credentialed().length;
    const n8 = await runCli(["sessions", "list", "--host", B_MANAGED], {
      env: {
        HOME: hostA.homeRoot,
        OYSTERUN_HOST_ORIGIN: hostA.origin,
        OYSTERUN_CLI_HOST_BINDING: JSON.stringify(localBindingA),
        OYSTERUN_CAPABILITY_TOKEN: "grant-A-session",
        OYSTERUN_SESSION_ID: "sess-n8",
      },
      fetchFn,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n8.code, 0);
    assert.match(n8.out, /Dashboard token or scoped runtime capability token is required/);
    assert.equal(hostA.credentialed().length + hostB.credentialed().length, reqsBeforeN8);

    // N9: Downgrade (injected dev-host-1 vs binding.json local-<pin>) fails closed.
    const hostC = await startLifecycleHost(cloud, { name: "C" });
    hosts.push(hostC);
    try {
      const localC = hostC.identity.binding();
      const n9 = await runCli(["sessions", "list"], {
        env: {
          HOME: hostC.homeRoot,
          OYSTERUN_HOST_ORIGIN: hostC.origin,
          OYSTERUN_CLI_HOST_BINDING: JSON.stringify({ ...localC, host_id: "dev-host-c" }),
          OYSTERUN_CAPABILITY_TOKEN: "grant-C",
          OYSTERUN_SESSION_ID: "sess-n9",
        },
        fetchFn,
        cloudUrl: cloud.url,
      });
      assert.notEqual(n9.code, 0);
      assert.match(n9.out, /Host listener binding changed/);
      assert.equal(hostC.credentialed().length, 0);
    } finally {
      await close(hostC.server);
    }

    // N10: Local Host A stopped -> explicit --host https://h-aaaa... with ONLY local-<pin> must NOT fall back over remote Tunnel!
    const hostAPort = hostA.port;
    await close(hostA.server);
    let tunnelSawLocalToken = false;
    const spyFetch = async (url, init = {}) => {
      const auth = new Headers(init.headers).get("Authorization") || "";
      if (new URL(url).protocol === "https:" && auth.includes("A-secret-local-token")) {
        tunnelSawLocalToken = true;
      }
      if (new URL(url).protocol === "https:") {
        return Response.json({ sessions: [] }, { status: 200 });
      }
      return fetch(url, init);
    };
    const n10 = await runCli(["sessions", "list", "--host", A_MANAGED_1], {
      env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: localOnlyStore },
      fetchFn: spyFetch,
      cloudUrl: cloud.url,
    });
    assert.notEqual(n10.code, 0, "stopped local Host must never send local-<pin> token over remote Tunnel");
    assert.equal(tunnelSawLocalToken, false, "pre-bind local-<pin> token must never leak to remote Tunnel");

    // N11: Stranger with a different key taking Host A's old port receives zero credentials.
    const stranger = await startLifecycleHost(cloud, { name: "Stranger", port: hostAPort });
    hosts.push(stranger);
    try {
      const n11 = await runCli(["sessions", "list", "--host", hostA.origin], {
        env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: localOnlyStore },
        fetchFn,
        cloudUrl: cloud.url,
      });
      assert.notEqual(n11.code, 0);
      assert.match(n11.out, /does not match its listener/);
      assert.equal(stranger.credentialed().length, 0);
    } finally {
      await close(stranger.server);
    }
    });
  } finally {
    await close(hostA.server).catch(() => {});
    await close(hostB.server);
    await close(cloud.server);
  }
});

const A_CUSTOM = "https://mybox-c18.tunnel.oysterun.com";
const B_CUSTOM = "https://otherbox-c18.tunnel.oysterun.com";

test("B1 dual-store logout/--forget prevents stale local-<pin> resurrection while preserving races, unrelated Hosts, token mismatch, and failed logout", async () => {
  const cloud = await startCloud();
  const hostA = await startLifecycleHost(cloud, { name: "A" });
  const hostB = await startLifecycleHost(cloud, { name: "B" });
  const hosts = [hostA, hostB];
  const fetchFn = makeNetwork(() => hosts, []);
  try {
    await withDefaultConfigDir(hostA.root, async () => {
      const localA = hostA.identity.binding();
      const localIdA = `local-${localA.pin}`;
      await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_1], accountOwner: "acct-A" });
      await hostB.bindToCloud({ deviceId: "dev-host-2", origins: [B_MANAGED], accountOwner: "acct-B" });

      // 1a. auth logout --forget on dual store retires BOTH dev-host-1 and stale local-<pin>, preserves unrelated dev-host-2
      hostA.validLocalTokens.add("A-post-tok-1");
      hostA.validLocalTokens.add("A-stale-pre-tok-1");
      const forgetStore = makeProfileStore(
        {
          [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-stale-pre-tok-1" },
          "dev-host-1": { host_id: "dev-host-1", origin: A_MANAGED_1, origins: [A_MANAGED_1, hostA.origin], token: "A-post-tok-1" },
          "dev-host-2": { host_id: "dev-host-2", origin: B_MANAGED, origins: [B_MANAGED], token: "B-unrelated-tok" },
        },
        "dev-host-1"
      );
      const envForget = { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: forgetStore };
      const outForget = await runCli(["auth", "logout", "--host", hostA.origin, "--forget"], { env: envForget, fetchFn, cloudUrl: cloud.url });
      assert.equal(outForget.code, 0, outForget.out);
      const afterForget = JSON.parse(readFileSync(forgetStore, "utf8"));
      assert.deepEqual(Object.keys(afterForget.hosts), ["dev-host-2"]);
      assert.equal(afterForget.current_host, undefined);
      hostA.requests.length = 0;
      const nextAfterForget = await runCli(["sessions", "list", "--host", hostA.origin], { env: envForget, fetchFn, cloudUrl: cloud.url });
      assert.notEqual(nextAfterForget.code, 0, "stale local-<pin> token must NEVER resurrect after auth logout --forget");
      assert.equal(hostA.credentialed().length, 0);

      // 1b. auth logout (without --forget) on dual store clears dev-host-1 token, retires stale local-<pin>, keeps current_host on dev-host-1
      hostA.validLocalTokens.add("A-post-tok-2");
      hostA.validLocalTokens.add("A-stale-pre-tok-2");
      const softStore = makeProfileStore(
        {
          [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-stale-pre-tok-2" },
          "dev-host-1": { host_id: "dev-host-1", origin: A_MANAGED_1, origins: [A_MANAGED_1, hostA.origin], token: "A-post-tok-2" },
          "dev-host-2": { host_id: "dev-host-2", origin: B_MANAGED, origins: [B_MANAGED], token: "B-unrelated-tok" },
        },
        localIdA
      );
      const envSoft = { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: softStore };
      const outSoft = await runCli(["auth", "logout", "--host", hostA.origin], { env: envSoft, fetchFn, cloudUrl: cloud.url });
      assert.equal(outSoft.code, 0, outSoft.out);
      const afterSoft = JSON.parse(readFileSync(softStore, "utf8"));
      assert.deepEqual(Object.keys(afterSoft.hosts).sort(), ["dev-host-1", "dev-host-2"]);
      assert.equal(afterSoft.hosts["dev-host-1"].token, undefined);
      assert.equal(afterSoft.current_host, "dev-host-1");

      // 1c. Explicit --token mismatch preserves saved dev-host-1 and local-<pin>
      hostA.validLocalTokens.add("A-explicit-other-tok");
      hostA.validLocalTokens.add("A-post-tok-3");
      const mismatchStore = makeProfileStore(
        {
          [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-stale-pre-tok-3" },
          "dev-host-1": { host_id: "dev-host-1", origin: A_MANAGED_1, origins: [A_MANAGED_1, hostA.origin], token: "A-post-tok-3" },
        },
        "dev-host-1"
      );
      const outMismatch = await runCli(
        ["auth", "logout", "--host", hostA.origin, "--token", "A-explicit-other-tok", "--forget"],
        { env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: mismatchStore }, fetchFn, cloudUrl: cloud.url }
      );
      assert.equal(outMismatch.code, 0, outMismatch.out);
      const afterMismatch = JSON.parse(readFileSync(mismatchStore, "utf8"));
      assert.equal(afterMismatch.hosts["dev-host-1"].token, "A-post-tok-3");
      assert.equal(afterMismatch.hosts[localIdA].token, "A-stale-pre-tok-3");

      // 1d. Failed logout (Host 500) preserves store untouched
      hostA.setFailLogoutStatus(500);
      const outFailed = await runCli(["auth", "logout", "--host", hostA.origin, "--forget"], {
        env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: mismatchStore },
        fetchFn,
        cloudUrl: cloud.url,
      });
      hostA.setFailLogoutStatus(0);
      assert.notEqual(outFailed.code, 0);
      const afterFailed = JSON.parse(readFileSync(mismatchStore, "utf8"));
      assert.equal(afterFailed.hosts["dev-host-1"].token, "A-post-tok-3");
      assert.equal(afterFailed.hosts[localIdA].token, "A-stale-pre-tok-3");

      // 1e. Concurrent newer login while logout is in flight is preserved (older logout never erases newer login!)
      hostA.validLocalTokens.add("A-post-tok-race-old");
      const raceStore = makeProfileStore(
        {
          [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-stale-race" },
          "dev-host-1": { host_id: "dev-host-1", origin: A_MANAGED_1, origins: [A_MANAGED_1, hostA.origin], token: "A-post-tok-race-old" },
        },
        "dev-host-1"
      );
      hostA.setOnLogoutRequest(() => {
        const cur = JSON.parse(readFileSync(raceStore, "utf8"));
        cur.hosts["dev-host-1"].token = "A-post-tok-race-NEW";
        delete cur.hosts[localIdA];
        writeFileSync(raceStore, JSON.stringify(cur, null, 2), { mode: 0o600 });
      });
      const outRace = await runCli(["auth", "logout", "--host", hostA.origin, "--forget"], {
        env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: raceStore },
        fetchFn,
        cloudUrl: cloud.url,
      });
      hostA.setOnLogoutRequest(null);
      assert.equal(outRace.code, 0, outRace.out);
      const afterRace = JSON.parse(readFileSync(raceStore, "utf8"));
      assert.equal(afterRace.hosts["dev-host-1"]?.token, "A-post-tok-race-NEW");

      // 1f. Logout on unrelated Host B never touches Host A's local-<pin> or dev-host-1; and
      // concurrent login promoting local-<pin> -> dev-host-1 during a local-<pin> logout preserves the new dev-host-1 login.
      hostA.validLocalTokens.add("A-keep-local");
      hostA.validLocalTokens.add("A-keep-bound");
      hostB.validLocalTokens.add("B-logout-only-tok");
      const crossHostStore = makeProfileStore(
        {
          [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-keep-local" },
          "dev-host-1": { host_id: "dev-host-1", origin: A_MANAGED_1, origins: [A_MANAGED_1, hostA.origin], token: "A-keep-bound" },
          "dev-host-2": { host_id: "dev-host-2", origin: B_MANAGED, origins: [B_MANAGED], token: "B-logout-only-tok" },
        },
        "dev-host-1"
      );
      const outLogoutB = await runCli(["auth", "logout", "--host", B_MANAGED, "--forget"], {
        env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: crossHostStore },
        fetchFn,
        cloudUrl: cloud.url,
      });
      assert.equal(outLogoutB.code, 0, outLogoutB.out);
      const afterLogoutB = JSON.parse(readFileSync(crossHostStore, "utf8"));
      assert.equal(afterLogoutB.hosts["dev-host-2"], undefined);
      assert.equal(afterLogoutB.hosts["dev-host-1"]?.token, "A-keep-bound");
      assert.equal(afterLogoutB.hosts[localIdA]?.token, "A-keep-local");
      assert.equal(afterLogoutB.current_host, "dev-host-1");

      hostA.validLocalTokens.add("A-pre-race-logout");
      const promoteRaceStore = makeProfileStore(
        { [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-pre-race-logout" } },
        localIdA
      );
      hostA.setOnLogoutRequest(() => {
        const cur = JSON.parse(readFileSync(promoteRaceStore, "utf8"));
        delete cur.hosts[localIdA];
        cur.hosts["dev-host-1"] = { host_id: "dev-host-1", origin: A_MANAGED_1, origins: [A_MANAGED_1, hostA.origin], token: "A-promoted-NEW" };
        cur.current_host = "dev-host-1";
        writeFileSync(promoteRaceStore, JSON.stringify(cur, null, 2), { mode: 0o600 });
      });
      const outPromoteRace = await runCli(["auth", "logout", "--host", hostA.origin, "--forget"], {
        env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: promoteRaceStore },
        fetchFn,
        cloudUrl: cloud.url,
      });
      hostA.setOnLogoutRequest(null);
      assert.equal(outPromoteRace.code, 0, outPromoteRace.out);
      const afterPromoteRace = JSON.parse(readFileSync(promoteRaceStore, "utf8"));
      assert.equal(afterPromoteRace.hosts["dev-host-1"]?.token, "A-promoted-NEW");
      assert.equal(afterPromoteRace.current_host, "dev-host-1");
    });
  } finally {
    await close(hostA.server);
    await close(hostB.server);
    await close(cloud.server);
  }
});

test("B2 consistent verified own-host scope for Session Telegram status, Scheduler, --dry-run, and unconfirmed previews without network/profile mutation", async () => {
  const cloud = await startCloud();
  const hostA = await startLifecycleHost(cloud, { name: "A" });
  const hostB = await startLifecycleHost(cloud, { name: "B" });
  const hosts = [hostA, hostB];
  const calls = [];
  const fetchFn = makeNetwork(() => hosts, calls);
  try {
    await withDefaultConfigDir(hostA.root, async () => {
      const preBindA = hostA.identity.binding();
      await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_1, A_CUSTOM], accountOwner: "acct-A" });
      await hostB.bindToCloud({ deviceId: "dev-host-2", origins: [B_MANAGED], accountOwner: "acct-B" });
      hostB.validLocalTokens.add("B-legacy-v1-tok");

      const legacyStorePath = join(tempRoot("p848-b2-legacy-"), "cli-profiles.json");
      const legacyRaw = JSON.stringify(
        {
          version: 1,
          profiles: {
            legacy_b: { origin: B_MANAGED, host_id: "dev-host-2", token: "B-legacy-v1-tok", updated_at: "2026-12-22T00:00:00.000Z" },
          },
          hosts: {},
        },
        null,
        2
      );
      writeFileSync(legacyStorePath, legacyRaw, { mode: 0o600 });

      const sessionEnv = {
        HOME: hostA.homeRoot,
        OYSTERUN_CLI_PROFILE_PATH: legacyStorePath,
        OYSTERUN_HOST_ORIGIN: hostA.origin,
        OYSTERUN_CLI_HOST_BINDING: JSON.stringify(preBindA),
        OYSTERUN_CAPABILITY_TOKEN: "grant-A-session",
        OYSTERUN_SESSION_ID: "sess-b2",
        OYSTERUN_AGENT_ID: "agent-b2",
      };
      const schedEnv = {
        HOME: hostA.homeRoot,
        OYSTERUN_CLI_PROFILE_PATH: legacyStorePath,
        OYSTERUN_HOST_ORIGIN: hostA.origin,
        OYSTERUN_CLI_HOST_BINDING: JSON.stringify(preBindA),
        OYSTERUN_CAPABILITY_TOKEN: "grant-A-scheduler",
        OYSTERUN_SCHEDULE_ID: "sched-b2",
        OYSTERUN_SCHEDULE_RUN_ID: "run-b2",
        OYSTERUN_AGENT_ID: "agent-b2",
      };

      // 2a. Pre-bind Session `telegram status --host <own newly-bound A_MANAGED_1>` routes to /session/status (NOT /telegram/status!)
      hostA.requests.length = 0;
      const tgOwn = await runCli(["telegram", "status", "--host", A_MANAGED_1], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(tgOwn.code, 0, tgOwn.out);
      assert.equal(hostA.credentialed().slice(-1)[0].path, "/session/status");
      assert.equal(hostA.credentialed().slice(-1)[0].runtime, "runtime");
      assert.equal(readFileSync(legacyStorePath, "utf8"), legacyRaw, "own-host runtime call must never mutate/migrate profile store");
      assert.equal(hostB.requests.length, 0);

      // 2b. Pre-bind Session `--dry-run` & unconfirmed dangerous previews on own newly-bound A_MANAGED_1 keep own scope with ZERO requests & ZERO profile mutation
      const reqsBeforePreview = hostA.requests.length + hostB.requests.length;
      const callsBeforePreview = calls.length;
      const dryStopOwn = await runCli(["sessions", "stop", "--host", A_MANAGED_1, "--dry-run"], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(dryStopOwn.code, 0, dryStopOwn.out);
      assert.equal(dryStopOwn.json.result.dry_run, true);
      assert.equal(dryStopOwn.json.result.request.body.session_id, "sess-b2");
      const unconfirmedStopOwn = await runCli(["sessions", "stop", "--host", A_MANAGED_1], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(unconfirmedStopOwn.code, 2, unconfirmedStopOwn.out);
      assert.match(unconfirmedStopOwn.out, /sessions stop requires --confirm/);
      const unconfirmedLoopDeleteOwn = await runCli(["chat", "loop", "delete", "--id", "loop-1", "--host", A_MANAGED_1], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(unconfirmedLoopDeleteOwn.code, 2, unconfirmedLoopDeleteOwn.out);
      assert.match(unconfirmedLoopDeleteOwn.out, /chat loop delete requires --confirm/);
      const dryWebsiteOwn = await runCli(["website", "password", "set", "--host", A_MANAGED_1, "--password", "pw123", "--dry-run"], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(dryWebsiteOwn.code, 0, dryWebsiteOwn.out);
      const drySchedOwn = await runCli(
        ["scheduler", "update", "--id", "sched-b2", "--inherit-current-run-setup", "--host", A_MANAGED_1, "--dry-run"],
        { env: schedEnv, fetchFn, cloudUrl: cloud.url }
      );
      assert.equal(drySchedOwn.code, 0, drySchedOwn.out);
      assert.equal(drySchedOwn.json.result.dry_run, true);
      assert.equal(drySchedOwn.json.result.request.body.inherit_current_run_setup, true);
      const unconfirmedSchedDisableOwn = await runCli(["scheduler", "disable", "--id", "sched-b2", "--host", A_MANAGED_1], { env: schedEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(unconfirmedSchedDisableOwn.code, 2, unconfirmedSchedDisableOwn.out);
      assert.match(unconfirmedSchedDisableOwn.out, /scheduler disable requires --confirm/);
      assert.equal(hostA.requests.length + hostB.requests.length, reqsBeforePreview, "previews must send zero Host requests");
      assert.equal(calls.length, callsBeforePreview, "previews must make zero network calls");
      assert.equal(readFileSync(legacyStorePath, "utf8"), legacyRaw, "previews must never mutate profile store");

      // 2c. Pre-bind Scheduler ordinary command targeting own newly-bound A_MANAGED_1
      const schedOwn = await runCli(["sessions", "list", "--host", A_MANAGED_1], { env: schedEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(schedOwn.code, 0, schedOwn.out);
      assert.equal(hostA.credentialed().slice(-1)[0].auth, "Bearer grant-A-scheduler");
      assert.equal(hostA.credentialed().slice(-1)[0].runtime, "runtime");

      // 2d. Unrelated Host B preview MUST still wipe own Session/Scheduler env vars and fail closed with zero requests
      const dryOther = await runCli(["sessions", "stop", "--host", B_MANAGED, "--dry-run"], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.notEqual(dryOther.code, 0);
      assert.match(dryOther.out, /session id or session ref is required/);
      const dryOtherSched = await runCli(
        ["scheduler", "update", "--id", "sched-b2", "--inherit-current-run-setup", "--host", B_MANAGED, "--dry-run"],
        { env: schedEnv, fetchFn, cloudUrl: cloud.url }
      );
      assert.notEqual(dryOtherSched.code, 0);
      assert.match(dryOtherSched.out, /requires an authenticated Scheduler run/);
      assert.equal(hostB.requests.length, 0);

      // 2e. Tampered/changed pin during --dry-run fails closed with zero requests
      const badPinEnv = { ...sessionEnv, OYSTERUN_CLI_HOST_BINDING: JSON.stringify({ ...preBindA, pin: "0".repeat(64) }) };
      const dryBadPin = await runCli(["sessions", "stop", "--host", A_MANAGED_1, "--dry-run"], { env: badPinEnv, fetchFn, cloudUrl: cloud.url });
      assert.notEqual(dryBadPin.code, 0);
      assert.match(dryBadPin.out, /Host listener binding changed/);

      // 2f. Unrelated Host B with explicit profile store never receives Host A's runtime grant (ordinary or telegram status)
      const otherWithStore = await runCli(["sessions", "list", "--host", B_MANAGED], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(otherWithStore.code, 0, otherWithStore.out);
      assert.equal(hostB.requests.some((r) => r.runtime === "runtime" || (r.auth || "").includes("grant-A")), false);
      const tgOther = await runCli(["telegram", "status", "--host", B_MANAGED], { env: sessionEnv, fetchFn, cloudUrl: cloud.url });
      assert.equal(tgOther.code, 0, tgOther.out);
      assert.equal(hostB.credentialed().slice(-1)[0].path, "/telegram/status");
      assert.equal(hostB.requests.some((r) => r.runtime === "runtime" || (r.auth || "").includes("grant-A")), false);
    });
  } finally {
    await close(hostA.server);
    await close(hostB.server);
    await close(cloud.server);
  }
});

test("B3 verified local first-bind login for own active custom address requires Cloud owner match AND same listener proof (fail-closed on reassigned/wrong-pin/stopped/unavailable)", async () => {
  const cloud = await startCloud();
  const hostA = await startLifecycleHost(cloud, { name: "A" });
  const hostB = await startLifecycleHost(cloud, { name: "B" });
  const hosts = [hostA, hostB];
  const calls = [];
  const fetchFn = makeNetwork(() => hosts, calls);
  try {
    await withDefaultConfigDir(hostA.root, async () => {
      const localA = hostA.identity.binding();
      const localIdA = `local-${localA.pin}`;
      await hostA.bindToCloud({ deviceId: "dev-host-1", origins: [A_MANAGED_1, A_CUSTOM], accountOwner: "acct-A" });
      await hostB.bindToCloud({ deviceId: "dev-host-2", origins: [B_MANAGED, B_CUSTOM], accountOwner: "acct-B" });
      hostA.validLocalTokens.add("A-prebind-custom-tok");
      const preStore = makeProfileStore(
        {
          [localIdA]: { host_id: localIdA, origin: hostA.origin, origins: [hostA.origin], token: "A-prebind-custom-tok" },
        },
        localIdA
      );
      const envPre = { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: preStore };

      // 3a. Positive: pre-bind local-<pin> reaches own active custom address over pinned local TLS after Cloud owner match (0 Tunnel traffic)
      const httpsBefore = calls.filter((c) => c.startsWith("https:")).length;
      const okCustom = await runCli(["sessions", "list", "--host", A_CUSTOM], { env: envPre, fetchFn, cloudUrl: cloud.url });
      assert.equal(okCustom.code, 0, okCustom.out);
      assert.equal(hostA.credentialed().slice(-1)[0].auth, "Bearer A-prebind-custom-tok");
      assert.equal(hostA.credentialed().slice(-1)[0].encrypted, true);
      assert.equal(calls.filter((c) => c.startsWith("https:")).length, httpsBefore, "custom address promotion must never use remote Tunnel");

      // 3b. Negative: Cloud lookup unavailable (503 / 404) fails closed with zero credentials sent (never bypasses Cloud!)
      const reqsBeforeCloudDown = hostA.credentialed().length;
      const fail503Fetch = async (url, init = {}) => {
        if (String(url).includes("/api/connectivity/listener-name/")) return Response.json({ error: "unavailable" }, { status: 503 });
        return fetchFn(url, init);
      };
      const res503 = await runCli(["sessions", "list", "--host", A_CUSTOM], { env: envPre, fetchFn: fail503Fetch, cloudUrl: cloud.url });
      assert.notEqual(res503.code, 0);
      assert.equal(hostA.credentialed().length, reqsBeforeCloudDown);

      // 3c. Negative: Reassigned custom alias (Cloud now maps A_CUSTOM -> dev-host-2 while Host A binding still lists A_CUSTOM) fails closed!
      cloud.names.set(new URL(A_CUSTOM).hostname, "dev-host-2");
      const reqsBeforeReassign = hostA.credentialed().length + hostB.credentialed().length;
      const resReassigned = await runCli(["sessions", "list", "--host", A_CUSTOM], { env: envPre, fetchFn, cloudUrl: cloud.url });
      assert.notEqual(resReassigned.code, 0);
      assert.match(resReassigned.out, /changed ownership/);
      assert.equal(hostA.credentialed().length + hostB.credentialed().length, reqsBeforeReassign);
      cloud.names.set(new URL(A_CUSTOM).hostname, "dev-host-1");

      // 3d. Negative: Unrelated Host B custom alias fails closed with zero credentials sent
      const resOtherCustom = await runCli(["sessions", "list", "--host", B_CUSTOM], { env: envPre, fetchFn, cloudUrl: cloud.url });
      assert.notEqual(resOtherCustom.code, 0);
      assert.equal(hostB.credentialed().length, 0);

      // 3e. Negative: Wrong-pin local-<other-pin> profile targeting A_CUSTOM fails closed with zero credentials sent
      const wrongPin = "e".repeat(64);
      const wrongPinCustomStore = makeProfileStore(
        { [`local-${wrongPin}`]: { host_id: `local-${wrongPin}`, origin: A_CUSTOM, origins: [A_CUSTOM], token: "wrong-pin-tok" } },
        `local-${wrongPin}`
      );
      const reqsBeforeWrongPin = hostA.credentialed().length;
      const resWrongPin = await runCli(["sessions", "list", "--host", A_CUSTOM], {
        env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: wrongPinCustomStore },
        fetchFn,
        cloudUrl: cloud.url,
      });
      assert.notEqual(resWrongPin.code, 0);
      assert.equal(hostA.credentialed().length, reqsBeforeWrongPin);

      // 3f. P5 non-blocking check: world-readable or corrupt local binding.json leaks 0 pre-bind tokens and preserves unrelated Host B access
      const bindingPath = localListenerBindingPath(hostA.root);
      const savedBindingRaw = readFileSync(bindingPath, "utf8");
      chmodSync(bindingPath, 0o644);
      hostB.validLocalTokens.add("B-remote-p5-tok");
      const storeB = makeProfileStore({ "dev-host-2": { host_id: "dev-host-2", origin: B_MANAGED, origins: [B_MANAGED], token: "B-remote-p5-tok" } }, "dev-host-2");
      try {
        const res0644Pre = await runCli(["sessions", "list", "--host", A_CUSTOM], { env: envPre, fetchFn, cloudUrl: cloud.url });
        assert.notEqual(res0644Pre.code, 0);
        const res0644RemoteB = await runCli(["sessions", "list", "--host", B_MANAGED], {
          env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: storeB },
          fetchFn,
          cloudUrl: cloud.url,
        });
        assert.equal(res0644RemoteB.code, 0, res0644RemoteB.out);

        chmodSync(bindingPath, 0o600);
        writeFileSync(bindingPath, "{not-valid-json", { mode: 0o600 });
        const resCorruptPre = await runCli(["sessions", "list", "--host", A_CUSTOM], { env: envPre, fetchFn, cloudUrl: cloud.url });
        assert.notEqual(resCorruptPre.code, 0);
        const resCorruptRemoteB = await runCli(["sessions", "list", "--host", B_MANAGED], {
          env: { HOME: hostA.homeRoot, OYSTERUN_CLI_PROFILE_PATH: storeB },
          fetchFn,
          cloudUrl: cloud.url,
        });
        assert.equal(resCorruptRemoteB.code, 0, resCorruptRemoteB.out);
      } finally {
        writeFileSync(bindingPath, savedBindingRaw, { mode: 0o600 });
        chmodSync(bindingPath, 0o600);
      }

      // 3g. Negative: Wrong-pin stranger listener on Host A's bound port targeting A_CUSTOM fails closed with 0 credentials sent (no Tunnel fallback!)
      const savedPortBinding = JSON.parse(readFileSync(bindingPath, "utf8"));
      let strangerLeakedToTunnel = false;
      const spyStrangerFetch = async (url, init = {}) => {
        if (new URL(url).protocol === "https:") {
          if ((new Headers(init.headers).get("authorization") || "").includes("A-prebind-custom-tok")) strangerLeakedToTunnel = true;
          return Response.json({ sessions: [] }, { status: 200 });
        }
        return fetchFn(url, init);
      };
      const hostBCredBeforeStranger = hostB.credentialed().length;
      writeFileSync(bindingPath, JSON.stringify({ ...savedPortBinding, port: hostB.port }, null, 2), { mode: 0o600 });
      try {
        const resStrangerPort = await runCli(["sessions", "list", "--host", A_CUSTOM], { env: envPre, fetchFn: spyStrangerFetch, cloudUrl: cloud.url });
        assert.notEqual(resStrangerPort.code, 0);
        assert.match(resStrangerPort.out, /does not match its listener/);
        assert.equal(hostB.credentialed().length, hostBCredBeforeStranger, "stranger listener must receive zero credentials");
        assert.equal(strangerLeakedToTunnel, false, "wrong-pin listener failure must never fall back over remote Tunnel");
      } finally {
        writeFileSync(bindingPath, JSON.stringify(savedPortBinding, null, 2), { mode: 0o600 });
      }

      // 3h. Negative: Stopped local Host A with A_CUSTOM + pre-bind local-<pin> NEVER falls back over remote Tunnel!
      await close(hostA.server);
      let leakedToTunnel = false;
      const spyTunnelFetch = async (url, init = {}) => {
        if (new URL(url).protocol === "https:") {
          if ((new Headers(init.headers).get("authorization") || "").includes("A-prebind-custom-tok")) leakedToTunnel = true;
          return Response.json({ sessions: [] }, { status: 200 });
        }
        return fetchFn(url, init);
      };
      const resStopped = await runCli(["sessions", "list", "--host", A_CUSTOM], { env: envPre, fetchFn: spyTunnelFetch, cloudUrl: cloud.url });
      assert.notEqual(resStopped.code, 0);
      assert.equal(leakedToTunnel, false, "pre-bind local-<pin> token must never leak over remote Tunnel on custom address");
    });
  } finally {
    await close(hostA.server).catch(() => {});
    await close(hostB.server);
    await close(cloud.server);
  }
});
