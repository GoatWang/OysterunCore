// P484 rehearsal canary F3: a claimed custom name took the Host off the Relay,
// because frps refuses customDomains under its own subDomainHost and no test
// ran a real frps. This test runs the real FRP 0.70.1 frps and frpc with the
// real Relay frp-auth plugin (operation/connectivity/bin/frp-auth-plugin.py)
// as its httpPlugin, a stand-in Cloud for JWKS and connector validation, and
// frpc configs rendered by the Host's renderManagedFrpcToml.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { FRP_ARTIFACTS, FRP_VERSION, renderManagedFrpcToml } from "./frp-agent.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = path.join(REPO_ROOT, "operation", "connectivity", "bin", "frp-auth-plugin.py");
const MANAGED_DOMAIN = "tunnel.oysterun.com";
const CLOUD_STAGE = "p484e2e";
const ROUTE_TOKEN = "abcd2345efgh5672";
const HOST_ID = "11111111-2222-4333-8444-555555555555";
const ROUTE_ID = "route-p484-e2e";
const tempRoot = mkdtempSync(path.join(os.tmpdir(), "p484-relay-frp-e2e-"));
test.after(() => rmSync(tempRoot, { recursive: true, force: true }));

function artifactKey() {
  const architecture = process.arch === "x64" ? "amd64" : process.arch;
  return `${process.platform}_${architecture}`;
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(check, label, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${typeof label === "function" ? label() : label}`);
}

const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

function spawnLogged(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  child.log = "";
  child.stdout.on("data", (chunk) => (child.log += chunk));
  child.stderr.on("data", (chunk) => (child.log += chunk));
  return child;
}

async function installFrp() {
  const artifact = FRP_ARTIFACTS[artifactKey()];
  assert.ok(artifact, `No FRP artifact for ${artifactKey()}`);
  const response = await fetch(artifact.mirrorUrl);
  assert.equal(response.ok, true, `FRP download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(archive).digest("hex"), artifact.sha256, "FRP archive checksum mismatch");
  const archivePath = path.join(tempRoot, "frp.tar.gz");
  writeFileSync(archivePath, archive);
  execFileSync("tar", ["-xzf", archivePath, "-C", tempRoot]);
  const architecture = process.arch === "x64" ? "amd64" : process.arch;
  const frpRoot = path.join(tempRoot, `frp_${FRP_VERSION}_${process.platform}_${architecture}`);
  return { frpc: path.join(frpRoot, "frpc"), frps: path.join(frpRoot, "frps") };
}

// Stand-in Cloud: the connector-credential signing key, JWKS, validate and disconnect.
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const KID = "p484-e2e-key";
const base64url = (value) => Buffer.from(value).toString("base64url");

function connectorCredential({ customHostname = null } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "oysterun-cloud-connectivity",
    aud: "oysterun-bootstrap-connector",
    sub: HOST_ID,
    jti: randomUUID(),
    credential_kind: "connector",
    cloud_stage: CLOUD_STAGE,
    host_id: HOST_ID,
    route_id: ROUTE_ID,
    route_token: ROUTE_TOKEN,
    route_epoch: 1,
    iat: now,
    nbf: now,
    exp: now + 600,
    ...(customHostname ? { custom_hostname: customHostname } : {}),
  };
  const signingInput = `${base64url(JSON.stringify({ alg: "ES256", kid: KID, typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
  const signature = sign("sha256", Buffer.from(signingInput), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${signingInput}.${signature.toString("base64url")}`;
}

const disconnects = [];
const cloud = http.createServer((request, response) => {
  const url = new URL(request.url, "http://cloud.invalid");
  const reply = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.method === "GET" && url.pathname === "/api/connectivity/authority/jwks") {
    return reply(200, { keys: [{ ...publicKey.export({ format: "jwk" }), alg: "ES256", kid: KID, use: "sig" }] });
  }
  const connector = /^\/api\/connectivity\/connector\/(validate|disconnect)$/.exec(url.pathname);
  if (request.method === "POST" && connector) {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (connector[1] === "disconnect") disconnects.push(JSON.parse(body).connection_id);
      reply(200, { status: "valid", host_id: HOST_ID, route_id: ROUTE_ID, route_epoch: 1 });
    });
    return undefined;
  }
  return reply(404, { detail: "not_found" });
});
await new Promise((resolve) => cloud.listen(0, "127.0.0.1", resolve));
test.after(() => new Promise((resolve) => cloud.close(resolve)));

// The real Relay frp-auth plugin, in the Cloud backend's Python environment.
const pluginPort = await availablePort();
const plugin = spawnLogged("uv", ["run", "--quiet", "--project", path.join(REPO_ROOT, "backend"), "python", PLUGIN], {
  env: {
    ...process.env,
    OYSTERUN_CONNECTIVITY_CONTROL_PLANE_URL: `http://127.0.0.1:${cloud.address().port}`,
    OYSTERUN_CONNECTIVITY_CLOUD_STAGE: CLOUD_STAGE,
    OYSTERUN_CONNECTIVITY_MANAGED_DOMAIN: MANAGED_DOMAIN,
    OYSTERUN_CONNECTIVITY_AUTH_PLUGIN_HOST: "127.0.0.1",
    OYSTERUN_CONNECTIVITY_AUTH_PLUGIN_PORT: String(pluginPort),
  },
});
test.after(() => stopChild(plugin));
await waitFor(() => portOpen(pluginPort), () => `frp-auth plugin (${plugin.log})`, 1200);

// The real frps with the production subDomainHost rule and the plugin wired in.
const frp = await installFrp();
const frpsControlPort = await availablePort();
const frpsVhostPort = await availablePort();
const frpsConfigPath = path.join(tempRoot, "frps.toml");
writeFileSync(
  frpsConfigPath,
  [
    'bindAddr = "127.0.0.1"',
    `bindPort = ${frpsControlPort}`,
    `vhostHTTPPort = ${frpsVhostPort}`,
    `subDomainHost = "${MANAGED_DOMAIN}"`,
    'log.level = "info"',
    "",
    "[[httpPlugins]]",
    'name = "oysterun-connector-authority"',
    `addr = "127.0.0.1:${pluginPort}"`,
    'path = "/frp-auth"',
    'ops = ["Login", "NewProxy", "CloseProxy"]',
    "",
  ].join("\n"),
);
const frps = spawnLogged(frp.frps, ["-c", frpsConfigPath]);
test.after(() => stopChild(frps));
await waitFor(() => portOpen(frpsControlPort), "frps");

const localApp = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/plain" });
  response.end("P484_LOCAL_HOST_OK");
});
await new Promise((resolve) => localApp.listen(0, "127.0.0.1", resolve));
test.after(() => new Promise((resolve) => localApp.close(resolve)));

// frpc config exactly as the Host renders it; only the transport is swapped
// from wss-to-443 (the Relay HAProxy TLS edge) to plain WebSocket on the
// local frps, which P351's test covers. Proxy sections stay byte-for-byte.
function startFrpc(name, { credential, customHostname = null, transform = (toml) => toml }) {
  const rendered = renderManagedFrpcToml({
    bootstrapHost: "localhost",
    deviceId: HOST_ID,
    localPort: localApp.address().port,
    connectorCredential: credential,
    connectorInstanceId: `p484-e2e-${name}`,
    routeToken: ROUTE_TOKEN,
    customHostname,
    trustedCaFile: "/unused/in/this/test.pem",
  });
  const local = rendered
    .replace(/^serverPort = 443$/m, `serverPort = ${frpsControlPort}`)
    .replace(/^serverAddr = .*$/m, 'serverAddr = "127.0.0.1"')
    .replace(/^transport\.protocol = "wss"$/m, 'transport.protocol = "websocket"')
    .replace(/^transport\.tls\.enable = true$/m, "transport.tls.enable = false")
    .replace(/^transport\.tls\.(serverName|trustedCaFile) = .*\n/gm, "");
  assert.notEqual(local, rendered);
  const configPath = path.join(tempRoot, `frpc-${name}.toml`);
  writeFileSync(configPath, transform(local));
  return spawnLogged(frp.frpc, ["-c", configPath]);
}

const fetchAs = (hostname) =>
  new Promise((resolve, reject) => {
    const request = http.get(
      { host: "127.0.0.1", port: frpsVhostPort, path: "/", headers: { Host: hostname } },
      (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body }));
      },
    );
    request.once("error", reject);
  });

const H_NAME = `h-${ROUTE_TOKEN}.${MANAGED_DOMAIN}`;
const started = (frpc, proxy) => () => new RegExp(`\\[${proxy}\\] start proxy success`).test(frpc.log);
const refused = (frpc, proxy) => () => new RegExp(`\\[${proxy}\\] start error`).test(frpc.log);

test("a claimed custom name: the plugin accepts both proxies and frps serves both names", async () => {
  const frpc = startFrpc("claimed", {
    credential: connectorCredential({ customHostname: `my-mac.${MANAGED_DOMAIN}` }),
    customHostname: `my-mac.${MANAGED_DOMAIN}`,
  });
  try {
    await waitFor(started(frpc, "bootstrap"), () => `bootstrap proxy (${frpc.log})`);
    await waitFor(started(frpc, "custom"), () => `custom proxy (${frpc.log})`);
    for (const hostname of [H_NAME, `my-mac.${MANAGED_DOMAIN}`]) {
      const response = await fetchAs(hostname);
      assert.equal(response.status, 200, hostname);
      assert.equal(response.body, "P484_LOCAL_HOST_OK", hostname);
    }
    assert.equal((await fetchAs(`other-name.${MANAGED_DOMAIN}`)).status, 404);
  } finally {
    await stopChild(frpc);
  }
  // frps closes both proxies; only the h- (bootstrap) close is a Host disconnect.
  await waitFor(() => disconnects.includes("p484-e2e-claimed"), "the bootstrap close reaching Cloud");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(disconnects.filter((id) => id === "p484-e2e-claimed"), ["p484-e2e-claimed"]);
});

test("a custom proxy with a label the credential does not carry is refused; h- keeps serving", async () => {
  const frpc = startFrpc("wrong-label", {
    credential: connectorCredential({ customHostname: `my-mac.${MANAGED_DOMAIN}` }),
    customHostname: `wrong-lab.${MANAGED_DOMAIN}`,
  });
  try {
    await waitFor(started(frpc, "bootstrap"), () => `bootstrap proxy (${frpc.log})`);
    await waitFor(refused(frpc, "custom"), () => `custom proxy refusal (${frpc.log})`);
    assert.match(frpc.log, /\[custom\] start error.*proxy_route_mismatch/);
    assert.equal((await fetchAs(H_NAME)).status, 200);
    assert.equal((await fetchAs(`wrong-lab.${MANAGED_DOMAIN}`)).status, 404);
  } finally {
    await stopChild(frpc);
  }
});

test("without a claimed name a custom proxy is refused; h- keeps serving", async () => {
  const frpc = startFrpc("no-claim", {
    credential: connectorCredential(),
    customHostname: `my-mac.${MANAGED_DOMAIN}`,
  });
  try {
    await waitFor(started(frpc, "bootstrap"), () => `bootstrap proxy (${frpc.log})`);
    await waitFor(refused(frpc, "custom"), () => `custom proxy refusal (${frpc.log})`);
    assert.equal((await fetchAs(H_NAME)).status, 200);
  } finally {
    await stopChild(frpc);
  }
});

test("the earlier form (customDomains on the bootstrap proxy) is refused", async () => {
  const frpc = startFrpc("v1-form", {
    credential: connectorCredential({ customHostname: `my-mac.${MANAGED_DOMAIN}` }),
    transform: (toml) =>
      toml.replace(
        `subdomain = "h-${ROUTE_TOKEN}"\n`,
        `subdomain = "h-${ROUTE_TOKEN}"\ncustomDomains = ["my-mac.${MANAGED_DOMAIN}"]\n`,
      ),
  });
  try {
    await waitFor(refused(frpc, "bootstrap"), () => `bootstrap refusal (${frpc.log})`);
    assert.equal((await fetchAs(H_NAME)).status, 404);
  } finally {
    await stopChild(frpc);
  }
});
