// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { createPublicKey, generateKeyPairSync, sign, verify, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachHostListenerIdentity, listenerPin, localListenerBindingPath, LISTENER_AUDIENCE } from "./host-listener-identity.mjs";
import { linuxListeners, macListeners, ownedListeners } from "./cli/host-route.mjs";
import { runProductCli } from "./cli/product-cli.mjs";

// P698/P701/P702 (Owner 1A 2C 3C 4A). The CLI is pointed at a Host by its
// address; it reaches a same-machine Host over that Host's own loopback
// listener only after the listener proves the Host's Cloud-attested key on the
// connection that carries the request, otherwise over the Host's Tunnel. Each
// Host keeps its own terminal login. Every Host and the Cloud here are task
// fixtures on loopback; the Tunnel is simulated by forwarding plain HTTP.

const STAGE = "beta";
const roots = [];
process.on("exit", () => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const tempRoot = prefix => { const root = realpathSync(mkdtempSync(join(tmpdir(), prefix))); roots.push(root); return root; };
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const listen = (server, host = "127.0.0.1", port = 0) => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, host, () => resolve(server.address().port));
});
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });

// Cloud: issues listener attestations for registered Hosts and resolves names.
async function startCloud() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "p702-test", alg: "ES256", use: "sig" };
  const devices = new Map(); // device token -> { id, names }
  const names = new Map(); // hostname -> host id (active names only)
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://cloud");
    calls.push(url.pathname);
    assert.equal(url.searchParams.get("oysterun_stage"), STAGE);
    const send = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/api/connectivity/authority/jwks") return send(200, { keys: [jwk] });
    if (url.pathname.startsWith("/api/connectivity/listener-name/")) {
      const hostname = url.pathname.split("/").pop();
      const id = names.get(hostname);
      const device = [...devices.values()].find(d => d.id === id);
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
      if (!verify("sha256", Buffer.from(context), new X509Certificate(body.certificate).publicKey, Buffer.from(body.proof, "base64")))
        return send(422, { detail: "invalid_listener_proof" });
      const now = Math.floor(Date.now() / 1000);
      const head = b64({ alg: "ES256", kid: jwk.kid, typ: "JWT" });
      const claims = b64({ iss: "oysterun-cloud", aud: LISTENER_AUDIENCE, sub: device.id, stage: STAGE, iat: now, exp: now + 3600,
        spki_sha256: pin, origins: device.names.filter(name => names.get(new URL(name).hostname) === device.id) });
      const signature = sign("sha256", Buffer.from(`${head}.${claims}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
      return send(200, { identity: `${head}.${claims}.${signature.toString("base64url")}` });
    }
    send(404, {});
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, server, calls, devices, names,
    register(id, origins) { devices.set(`device-${id}`, { id, names: origins }); for (const o of origins) names.set(new URL(o).hostname, id); } };
}

// A Host fixture: one plain HTTP listener with the product listener identity.
async function startHost(cloud, { name, id = null, origins = [], root = tempRoot(`p702-${name}-`), port = 0, host = "127.0.0.1", health }) {
  const requests = [];
  let identity;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://host");
    let text = "";
    for await (const chunk of req) text += chunk;
    const entry = { path: url.pathname, method: req.method, auth: req.headers.authorization || null,
      runtime: req.headers["x-oysterun-capability-auth"] || null, encrypted: Boolean(req.socket.encrypted),
      remote: req.socket.remoteAddress, body: text ? JSON.parse(text) : null };
    if (url.pathname !== "/health") requests.push(entry);
    const send = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/health") {
      const base = health ? health() : { device_id: id, host_address: origins[0] || null, host_origins: origins };
      return send(200, { ...base, ...(url.searchParams.has("cli_identity") && !health ? { cli_listener: identity.describe() } : {}) });
    }
    if (url.pathname === "/auth/login") return entry.body?.password === `${name}-password` ? send(200, { token: `${name}-dashboard` }) : send(401, { error: "bad password" });
    const token = (entry.auth || "").replace(/^Bearer /, "");
    if (url.pathname === "/auth/status") return token.startsWith(`${name}-`) && !token.includes("revoked")
      ? send(200, { authenticated: true, user_id: "owner" }) : send(401, { error: "Authentication required" });
    if (!token.startsWith(`${name}-`) && !token.startsWith(`grant-${name}`)) return send(401, { error: "Authentication required" });
    return send(200, { host: name, sessions: [], session_id: url.searchParams.get("session_id") || entry.body?.session_id || null });
  });
  const listening = await listen(server, host, port);
  if (id) cloud.devices.has(`device-${id}`) || cloud.register(id, origins);
  identity = attachHostListenerIdentity(server, { root, port: listening, addresses: () => ({ host_origins: [...origins, `http://127.0.0.1:${listening}`] }),
    registration: () => id ? { backendUrl: cloud.url, backendStage: STAGE, deviceId: id, deviceToken: `device-${id}` } : null });
  for (let i = 0; id && origins.length && !identity.describe().identity; i++) {
    assert.ok(i < 200, `${name} attestation`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return { name, id, root, origins, port: listening, origin: `http://${host === "::1" ? "[::1]" : host}:${listening}`, server, identity, requests,
    credentialed: () => requests.filter(r => r.auth) };
}

// Simulated Tunnel: an https Managed address forwards to that Host's plain listener.
function network(hosts, calls = []) {
  return async (url, init = {}) => {
    const target = new URL(url);
    calls.push(target.origin + target.pathname);
    if (target.protocol === "https:") {
      const host = hosts().find(h => h.origins.includes(target.origin));
      if (!host) throw new TypeError("fetch failed");
      const response = await fetch(`http://127.0.0.1:${host.port}${target.pathname}${target.search}`, { ...init, redirect: "manual" });
      host.requests.filter(r => !r.encrypted).forEach(r => { r.via = "tunnel"; });
      return response;
    }
    return fetch(url, init);
  };
}

async function cli(argv, { env = {}, fetchFn, list }) {
  let out = "";
  const stream = { write: s => { out += s; } };
  const code = await runProductCli({ argv: [...argv, "--json"], env: { OYSTERUN_CLOUD_BACKEND_STAGE: STAGE, ...env }, fetchFn,
    stdout: stream, stderr: stream, transport: { list, backend: fetchFn.cloud, stage: STAGE } });
  return { code, out, json: (() => { try { return JSON.parse(out); } catch { return null; } })() };
}

const A_ORIGIN = "https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com";
const B_ORIGIN = "https://h-bbbbbbbbbbbbbbbb.tunnel.oysterun.com";
const B_ALIAS = "https://bee.tunnel.oysterun.com";

async function world() {
  const cloud = await startCloud();
  const a = await startHost(cloud, { name: "A", id: "host-a", origins: [A_ORIGIN] });
  const b = await startHost(cloud, { name: "B", id: "host-b", origins: [B_ORIGIN, B_ALIAS] });
  const hosts = [a, b];
  const calls = [];
  const fetchFn = network(() => hosts, calls);
  fetchFn.cloud = cloud.url;
  const stop = async () => { for (const h of hosts) await close(h.server); await close(cloud.server); };
  return { cloud, a, b, hosts, calls, fetchFn, stop };
}

function sessionEnv(host, extra = {}) {
  return { OYSTERUN_HOST_ORIGIN: `http://127.0.0.1:${host.port}`, OYSTERUN_CLI_HOST_BINDING: JSON.stringify(host.identity.binding()),
    OYSTERUN_CAPABILITY_TOKEN: `grant-${host.name}`, OYSTERUN_SESSION_ID: `session-${host.name}`, ...extra };
}

function loginStore(hosts) {
  const path = join(tempRoot("p702-login-"), "cli-profiles.json");
  writeFileSync(path, JSON.stringify({ version: 2, contract: "p86_cli_profile_0600_token_fallback_v1", profiles: {}, hosts }), { mode: 0o600 });
  return path;
}

test("Session on A reaches A over its verified loopback listener with its own grant; no Tunnel", async () => {
  const w = await world();
  try {
    const result = await cli(["sessions", "list"], { env: sessionEnv(w.a), fetchFn: w.fetchFn, list: async () => [] });
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(w.a.credentialed().map(r => [r.auth, r.runtime, r.encrypted, r.remote]),
      [["Bearer grant-A", "runtime", true, "127.0.0.1"]]);
    assert.equal(w.calls.filter(c => c.startsWith("https:")).length, 0, "no Tunnel request");
    assert.equal(w.cloud.calls.filter(c => c !== "/api/connectivity/host/listener-identity").length, 0, "no Cloud lookup");
    assert.equal(w.b.requests.length, 0);
  } finally { await w.stop(); }
});

test("Session on A naming B with only A's grant sends no credential to any Host", async () => {
  const w = await world();
  try {
    const result = await cli(["sessions", "list", "--host", B_ORIGIN], { env: sessionEnv(w.a), fetchFn: w.fetchFn, list: async () => [w.a.origin, w.b.origin] });
    assert.notEqual(result.code, 0);
    assert.match(result.out, /Dashboard token or scoped runtime capability token is required/);
    assert.equal(w.a.credentialed().length + w.b.credentialed().length, 0);
    assert.doesNotMatch(result.out, /grant-A/);
  } finally { await w.stop(); }
});

test("Session on A with B's separate login reaches same-machine B locally; an impostor of B gets nothing", async () => {
  const w = await world();
  // Reports B's address, certificate and attestation, but holds its own key.
  const impostor = await startHost(w.cloud, { name: "X", health: () => ({ host_origins: [B_ORIGIN], cli_listener: w.b.identity.describe() }) });
  w.hosts.push(impostor);
  try {
    const env = sessionEnv(w.a, { OYSTERUN_CLI_PROFILE_PATH: loginStore({ "host-b": { host_id: "host-b", origin: B_ORIGIN, origins: [B_ORIGIN], token: "B-dashboard" } }) });
    const list = async () => [w.a.origin, impostor.origin, w.b.origin];
    const result = await cli(["sessions", "list", "--host", B_ORIGIN], { env, fetchFn: w.fetchFn, list });
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(w.b.credentialed().map(r => [r.auth, r.runtime, r.encrypted]), [["Bearer B-dashboard", null, true]]);
    assert.equal(w.a.credentialed().length + impostor.requests.length, 0);
    assert.equal(w.calls.filter(c => c.startsWith("https:")).length, 0, "same-machine B needs no Tunnel");
    // A's current Session is never B's implicit target.
    const status = await cli(["sessions", "status", "--host", B_ORIGIN], { env, fetchFn: w.fetchFn, list });
    assert.notEqual(status.code, 0);
    assert.match(status.out, /session id or session ref is required/);
    assert.equal(w.b.credentialed().length, 1);
    // B's custom name maps to the same Host and login through the Cloud.
    const alias = await cli(["sessions", "list", "--host", B_ALIAS], { env, fetchFn: w.fetchFn, list });
    assert.equal(alias.code, 0, alias.out);
    assert.equal(w.b.credentialed().length, 2);
    // Without a same-machine B, the same login goes over B's Tunnel only.
    const remote = await cli(["sessions", "list", "--host", B_ORIGIN], { env, fetchFn: w.fetchFn, list: async () => [w.a.origin, impostor.origin] });
    assert.equal(remote.code, 0, remote.out);
    assert.deepEqual(w.b.credentialed().slice(-1).map(r => [r.auth, r.via]), [["Bearer B-dashboard", "tunnel"]]);
    assert.equal(w.a.credentialed().length + impostor.requests.length, 0);
  } finally { await w.stop(); }
});

test("B moves to another port: the next command finds it; A on B's old port receives nothing", async () => {
  const w = await world();
  try {
    const env = { OYSTERUN_CLI_PROFILE_PATH: loginStore({ "host-b": { host_id: "host-b", origin: B_ORIGIN, origins: [B_ORIGIN], token: "B-dashboard" } }) };
    const oldPort = w.b.port;
    await close(w.b.server);
    const moved = await startHost(w.cloud, { name: "B", id: "host-b", origins: [B_ORIGIN, B_ALIAS], root: w.b.root });
    const squatter = await startHost(w.cloud, { name: "A", id: "host-a", origins: [A_ORIGIN], root: w.a.root, port: oldPort });
    w.hosts.splice(0, w.hosts.length, w.a, moved, squatter);
    const result = await cli(["sessions", "list", "--host", B_ORIGIN], { env, fetchFn: w.fetchFn, list: async () => [squatter.origin, moved.origin] });
    assert.equal(result.code, 0, result.out);
    assert.equal(moved.credentialed().length, 1);
    assert.equal(moved.credentialed()[0].encrypted, true);
    assert.equal(squatter.requests.length, 0);
  } finally { await w.stop(); }
});

test("Terminal with B's Host folder selected uses B's listener; a stranger on that port gets nothing", async () => {
  const w = await world();
  try {
    const binding = JSON.parse(readFileSync(localListenerBindingPath(w.b.root), "utf8"));
    assert.equal(statSync(localListenerBindingPath(w.b.root)).mode & 0o777, 0o600);
    assert.equal(binding.port, w.b.port);
    const env = { OYSTERUN_CONFIG_DIR: w.b.root, OYSTERUN_CLI_PROFILE_PATH: loginStore({}) };
    const ok = await cli(["sessions", "list", "--token", "B-dashboard"], { env, fetchFn: w.fetchFn, list: async () => [] });
    assert.equal(ok.code, 0, ok.out);
    assert.deepEqual(w.b.credentialed().map(r => r.encrypted), [true]);
    // A different Host's address contradicts the selected folder.
    const conflict = await cli(["sessions", "list", "--host", A_ORIGIN, "--token", "A-dashboard"], { env, fetchFn: w.fetchFn, list: async () => [] });
    assert.notEqual(conflict.code, 0);
    assert.match(conflict.out, /conflicts with the requested Host/);
    // B stops; another program takes its port with a different key.
    const port = w.b.port;
    await close(w.b.server);
    const stranger = await startHost(w.cloud, { name: "B", port });
    w.hosts.push(stranger);
    const refused = await cli(["sessions", "list", "--token", "B-dashboard"], { env, fetchFn: w.fetchFn, list: async () => [] });
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, /does not match its listener/);
    assert.equal(stranger.requests.length + w.a.credentialed().length, 0);
  } finally { await w.stop(); }
});

test("Each Host keeps its own terminal login; a failed login keeps the others", async () => {
  const w = await world();
  try {
    const path = loginStore({});
    const env = { OYSTERUN_CLI_PROFILE_PATH: path };
    const run = (argv, list = async () => []) => cli(argv, { env, fetchFn: w.fetchFn, list });
    assert.equal((await run(["auth", "login", "--host", A_ORIGIN, "--password", "A-password"])).code, 0);
    const b = await run(["auth", "login", "--host", B_ALIAS, "--password", "B-password"], async () => [w.b.origin]);
    assert.equal(b.code, 0, b.out);
    assert.equal(b.json.result.host_id, "host-b");
    const bad = await run(["auth", "login", "--host", A_ORIGIN, "--password", "wrong"]);
    assert.notEqual(bad.code, 0);
    let store = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(Object.keys(store.hosts).sort(), ["host-a", "host-b"]);
    assert.equal(store.hosts["host-a"].token, "A-dashboard");
    assert.equal(store.hosts["host-b"].origin, B_ORIGIN);
    assert.equal(store.current_host, "host-b");
    // Without --host the terminal uses its last login (B); --host A uses A's own login.
    assert.equal((await run(["sessions", "list"])).code, 0);
    assert.equal((await run(["sessions", "list", "--host", A_ORIGIN])).code, 0);
    assert.deepEqual(w.b.credentialed().filter(r => r.path !== "/auth/login").map(r => r.auth), ["Bearer B-dashboard"]);
    assert.deepEqual(w.a.credentialed().filter(r => r.path !== "/auth/login").map(r => r.auth), ["Bearer A-dashboard"]);
    // Forgetting A leaves B usable.
    assert.equal((await run(["auth", "logout", "--host", A_ORIGIN, "--forget"])).code, 0);
    store = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(Object.keys(store.hosts), ["host-b"]);
    assert.equal((await run(["sessions", "list", "--host", B_ORIGIN])).code, 0);
    const forgotten = await run(["auth", "status", "--host", A_ORIGIN]);
    assert.notEqual(forgotten.code, 0);
    assert.doesNotMatch(JSON.stringify(w.hosts.flatMap(h => h.requests)), /B-dashboard.*"path":"\/auth\/status"/);
  } finally { await w.stop(); }
});

test("Old named profiles migrate once to the Host they verifiably reach; unprovable ones stay dormant", async () => {
  const w = await world();
  try {
    const path = loginStore({});
    const legacy = {
      default: { origin: A_ORIGIN, token: "A-dashboard-new", updated_at: "2026-11-20T00:00:00Z" },
      older: { origin: A_ORIGIN, token: "A-dashboard-old", updated_at: "2026-11-01T00:00:00Z" },
      alias: { origin: "https://renamed.tunnel.oysterun.com", token: "B-alias", updated_at: "2026-11-21T00:00:00Z" },
      revoked: { origin: B_ORIGIN, token: "B-revoked", updated_at: "2026-11-22T00:00:00Z" },
      lan: { origin: "http://192.168.1.9:8802", token: "lan" },
    };
    writeFileSync(path, JSON.stringify({ version: 1, default_profile: "older", profiles: legacy }), { mode: 0o600 });
    const env = { OYSTERUN_CLI_PROFILE_PATH: path };
    const first = await cli(["sessions", "list"], { env, fetchFn: w.fetchFn, list: async () => [] });
    assert.equal(first.code, 0, first.out);
    const store = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(store.version, 2);
    assert.deepEqual(Object.keys(store.hosts), ["host-a"]);
    assert.equal(store.hosts["host-a"].token, "A-dashboard-new");
    assert.equal(store.current_host, "host-a");
    assert.deepEqual(Object.keys(store.profiles).sort(), ["alias", "lan", "revoked"]);
    assert.ok(store.profiles.revoked.migration_rejected_at);
    assert.equal(store.profiles.alias.migration_rejected_at, undefined);
    assert.deepEqual(w.b.credentialed().map(r => r.auth), ["Bearer B-revoked"], "the revoked record was checked at B only");
    assert.equal(w.a.credentialed().slice(-1)[0].auth, "Bearer A-dashboard-new");
    // Settled: a later command checks no old record again.
    const before = w.a.credentialed().length + w.b.credentialed().length;
    assert.equal((await cli(["sessions", "list"], { env, fetchFn: w.fetchFn, list: async () => [] })).code, 0);
    assert.equal(w.a.credentialed().length + w.b.credentialed().length, before + 1);
    assert.equal(w.b.credentialed().length, 1);
  } finally { await w.stop(); }
});

for (const { name, defaultToken, firstArgs, firstHost } of [
  { name: "valid older default", defaultToken: "A-dashboard", firstArgs: [], firstHost: "B" },
  { name: "expired older default", defaultToken: "A-revoked", firstArgs: [], firstHost: "B" },
  { name: "explicit older Host", defaultToken: "A-dashboard", firstArgs: ["--host", A_ORIGIN], firstHost: "A" },
  { name: "read command with --dry-run", defaultToken: "A-dashboard", firstArgs: ["--dry-run"], firstHost: "B" },
]) {
  test(`First command on a v1 store selects the migrated or explicit Host: ${name}`, async () => {
    const w = await world();
    try {
      const path = loginStore({});
      writeFileSync(path, JSON.stringify({ version: 1, profiles: {
        default: { origin: A_ORIGIN, token: defaultToken, updated_at: "2026-11-01T01:00:00Z" },
        project: { origin: B_ORIGIN, token: "B-dashboard", updated_at: "2026-11-22T01:00:00Z" },
      } }));
      const env = { OYSTERUN_CLI_PROFILE_PATH: path };
      for (const [args, expected] of [[firstArgs, firstHost], [[], "B"]]) {
        for (const host of w.hosts) host.requests.length = 0;
        const result = await cli(["sessions", "list", ...args], { env, fetchFn: w.fetchFn, list: async () => [] });
        assert.equal(result.code, 0, result.out);
        assert.equal(result.json.result.host, expected);
        for (const host of w.hosts) {
          const requests = host.requests.filter(r => r.path === "/sessions");
          assert.deepEqual(requests.map(r => r.auth), host.name === expected ? [`Bearer ${expected}-dashboard`] : []);
        }
        const store = JSON.parse(readFileSync(path, "utf8"));
        assert.equal(store.version, 2);
        assert.equal(store.current_host, "host-b");
        assert.deepEqual(Object.keys(store.hosts).sort(), defaultToken === "A-revoked" ? ["host-b"] : ["host-a", "host-b"]);
      }
    } finally { await w.stop(); }
  });
}

test("A reassigned custom name never carries B's login to its new Host", async () => {
  const w = await world();
  try {
    const c = await startHost(w.cloud, { name: "C", id: "host-c", origins: ["https://h-cccccccccccccccc.tunnel.oysterun.com"] });
    w.hosts.push(c);
    const env = { OYSTERUN_CLI_PROFILE_PATH: loginStore({ "host-b": { host_id: "host-b", origin: B_ORIGIN, origins: [B_ORIGIN, B_ALIAS], token: "B-dashboard" } }) };
    w.cloud.names.set(new URL(B_ALIAS).hostname, "host-c");
    c.origins.push(B_ALIAS);
    const result = await cli(["sessions", "list", "--host", B_ALIAS], { env, fetchFn: w.fetchFn, list: async () => [] });
    assert.notEqual(result.code, 0);
    assert.match(result.out, /Dashboard token or scoped runtime capability token is required|different Host|changed ownership/);
    assert.equal(c.credentialed().length + w.b.credentialed().length, 0);
  } finally { await w.stop(); }
});

test("Legacy runtime environments keep only a verifiable Managed origin", async () => {
  const w = await world();
  try {
    const legacyLoopback = await cli(["sessions", "list"], { env: { OYSTERUN_HOST_ORIGIN: w.a.origin, OYSTERUN_CAPABILITY_TOKEN: "grant-A", OYSTERUN_SESSION_ID: "s" },
      fetchFn: w.fetchFn, list: async () => [] });
    assert.notEqual(legacyLoopback.code, 0);
    assert.match(legacyLoopback.out, /Resume the Session/);
    assert.equal(w.a.requests.length, 0);
    const legacyManaged = await cli(["sessions", "list"], { env: { OYSTERUN_HOST_ORIGIN: A_ORIGIN, OYSTERUN_CAPABILITY_TOKEN: "grant-A", OYSTERUN_SESSION_ID: "s" },
      fetchFn: w.fetchFn, list: async () => [] });
    assert.equal(legacyManaged.code, 0, legacyManaged.out);
    assert.deepEqual(w.a.credentialed().map(r => [r.auth, r.runtime, r.via]), [["Bearer grant-A", "runtime", "tunnel"]]);
  } finally { await w.stop(); }
});

test("IPv6-only loopback listener is verified and used", async () => {
  const cloud = await startCloud();
  const v6 = await startHost(cloud, { name: "A", id: "host-a", origins: [A_ORIGIN], host: "::1" });
  const fetchFn = network(() => [v6]);
  fetchFn.cloud = cloud.url;
  try {
    const binding = v6.identity.binding();
    const result = await cli(["sessions", "list"], { env: { OYSTERUN_HOST_ORIGIN: `http://127.0.0.1:${v6.port}`, OYSTERUN_CLI_HOST_BINDING: JSON.stringify(binding),
      OYSTERUN_CAPABILITY_TOKEN: "grant-A", OYSTERUN_SESSION_ID: "s" }, fetchFn, list: async () => [] });
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(v6.credentialed().map(r => [r.encrypted, r.remote]), [[true, "::1"]]);
  } finally { await close(v6.server); await close(cloud.server); }
});

test("listener lists keep this OS user's loopback and wildcard listeners only", () => {
  const uid = 501;
  const netstat = [
    "Active Internet connections (including servers)",
    "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options           gencnt    flags   flags1 usecnt rtncnt fltrs",
    "tcp4       0      0  127.0.0.1.8802         *.*                    LISTEN               0            0  131072  131072             node:111  00100 00000106 0000000003e25f8a 00000001 00000800      1      0 000000",
    "tcp46       0      0  *.9400                 *.*                    LISTEN               0            0  131072  131072             node:222  00100 00000106 0000000003e25f8a 00000001 00000800      1      0 000000",
    "tcp6       0      0  ::1.9500               *.*                    LISTEN               0            0  131072  131072             :111  00100 00000106 0000000003e25f8a 00000001 00000800      1      0 000000",
    "tcp4       0      0  192.168.1.9.9600       *.*                    LISTEN               0            0  131072  131072             node:111  00100 00000106 0000000003e25f8a 00000001 00000800      1      0 000000",
    "tcp4       0      0  127.0.0.1.9700         *.*                    LISTEN               0            0  131072  131072             node:333  00100 00000106 0000000003e25f8a 00000001 00000800      1      0 000000",
    "tcp4       0      0  127.0.0.1.9800         127.0.0.1.50000        ESTABLISHED          0            0  131072  131072             node:111  00100 00000106 0000000003e25f8a 00000001 00000800      1      0 000000",
  ].join("\n");
  const ps = "  111   501\n  222   501\n  333   502\n";
  assert.deepEqual(macListeners(netstat, ps, uid), ["http://127.0.0.1:8802", "http://127.0.0.1:9400", "http://[::1]:9400", "http://[::1]:9500"]);
  const tcp = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 0100007F:2262 00000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 1 1 0000000000000000 100 0 0 10 0",
    "   1: 00000000:24B8 00000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 2 1 0000000000000000 100 0 0 10 0",
    "   2: 0901A8C0:2580 00000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 3 1 0000000000000000 100 0 0 10 0",
    "   3: 0100007F:25E4 00000000:0000 0A 00000000:00000000 00:00000000 00000000   502        0 4 1 0000000000000000 100 0 0 10 0",
    "   4: 0100007F:2648 0100007F:C350 01 00000000:00000000 00:00000000 00000000   501        0 5 1 0000000000000000 100 0 0 10 0",
  ].join("\n");
  assert.deepEqual(linuxListeners(tcp, uid, 4), ["http://127.0.0.1:8802", "http://127.0.0.1:9400"]);
  const tcp6 = [
    "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 00000000000000000000000001000000:251C 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 6 1",
  ].join("\n");
  assert.deepEqual(linuxListeners(tcp6, uid, 6), ["http://[::1]:9500"]);
});

test("the listener key and certificate stay private and stable across restarts", async () => {
  const cloud = await startCloud();
  const first = await startHost(cloud, { name: "A", id: "host-a", origins: [A_ORIGIN] });
  const pin = first.identity.binding().pin;
  await close(first.server);
  const second = await startHost(cloud, { name: "A", id: "host-a", origins: [A_ORIGIN], root: first.root });
  try {
    assert.equal(second.identity.binding().pin, pin);
    assert.notEqual(second.port, first.port);
    assert.equal(JSON.parse(readFileSync(localListenerBindingPath(first.root), "utf8")).port, second.port);
    for (const file of ["key.pem", "listener.pem"]) assert.equal(statSync(join(first.root, "listener-identity", file)).mode & 0o777, 0o600);
    const cert = new X509Certificate(readFileSync(join(first.root, "listener-identity", "listener.pem")));
    assert.equal(cert.subject, "CN=oysterun-listener");
    assert.ok(Date.parse(cert.validTo) > Date.now() + 365 * 86400_000);
    assert.equal(listenerPin(cert.raw), pin);
    assert.equal(cert.publicKey.asymmetricKeyDetails.namedCurve, "prime256v1");
  } finally { await close(second.server); await close(cloud.server); }
});

test("this OS lists a task listener it owns, on loopback only", async () => {
  const server = http.createServer((req, res) => res.end());
  const port = await listen(server);
  try {
    const listed = await ownedListeners();
    assert.ok(listed.includes(`http://127.0.0.1:${port}`), JSON.stringify(listed.slice(0, 20)));
    assert.ok(listed.every(origin => /^http:\/\/(127\.0\.0\.1|\[::1\]):\d+$/.test(origin)));
  } finally { await close(server); }
});

// Correction 2 (team-verifier recheck): a legacy record that failed only
// temporarily stays and is tried on the next pass, even when an older record
// of the same Host was migrated meanwhile; the newest valid record wins.
for (const olderExpires of [false, true]) {
  test(`a temporarily failing newer legacy login is tried later and wins (older ${olderExpires ? "expires" : "stays valid"})`, async () => {
    const w = await world();
    try {
      const path = loginStore({});
      const older = { origin: A_ORIGIN, token: "A-older", updated_at: "2026-11-01T01:00:00Z" };
      const newer = { origin: A_ORIGIN, token: "A-newer", updated_at: "2026-11-22T01:00:00Z" };
      writeFileSync(path, JSON.stringify({ version: 1, profiles: { default: older, project: newer } }), { mode: 0o600 });
      let hold = true;
      const fetchFn = async (url, init = {}) => {
        const auth = new Headers(init.headers).get("Authorization");
        if (hold && new URL(url).pathname === "/auth/status" && auth === `Bearer ${newer.token}`)
          return Response.json({ error: "temporarily unavailable" }, { status: 503 });
        if (!hold && olderExpires && auth === `Bearer ${older.token}`)
          return Response.json({ error: "Dashboard login expired" }, { status: 401 });
        return w.fetchFn(url, init);
      };
      fetchFn.cloud = w.cloud.url;
      const run = async () => {
        const before = w.a.requests.length;
        const result = await cli(["sessions", "list"], { env: { OYSTERUN_CLI_PROFILE_PATH: path }, fetchFn, list: async () => [] });
        const store = JSON.parse(readFileSync(path, "utf8"));
        return { code: result.code, out: result.out, token: store.hosts["host-a"]?.token, pending: Object.keys(store.profiles),
          calls: w.a.requests.slice(before).map(r => `${r.path} ${r.auth}`) };
      };
      const first = await run();
      assert.equal(first.code, 0, first.out);
      assert.equal(first.token, "A-older");
      assert.deepEqual(first.pending, ["project"]);
      hold = false;
      const second = await run();
      assert.equal(second.code, 0, second.out);
      assert.equal(second.token, "A-newer");
      assert.deepEqual(second.pending, []);
      assert.deepEqual(second.calls.filter(c => c.startsWith("/sessions")), ["/sessions Bearer A-newer"]);
      const third = await run();
      assert.equal(third.code, 0, third.out);
      assert.deepEqual(third.calls, ["/sessions Bearer A-newer"], "settled: no record is checked again");
      // No record was ever sent to another Host.
      assert.equal(w.b.credentialed().length, 0);
    } finally { await w.stop(); }
  });
}
