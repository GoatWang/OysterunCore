// P340 with the real FRP 0.70.1: credential rotation keeps the same frpc and
// the Managed route keeps serving; after a Relay restart frpc's relogin with
// the replaced credential is rejected and the Host restarts frpc at once with
// the current one. A local Login plugin stands in for the Relay authority and
// accepts only the credential Cloud currently issued.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import tls from "node:tls";

import { FRP_ARTIFACTS, FRP_VERSION, FrpAgent } from "./frp-agent.mjs";

const HOST_ID = "11111111-2222-4333-8444-555555555340";
const ROUTE_TOKEN = "abcdefgh2345pqrs";
const tempRoot = mkdtempSync(path.join(os.tmpdir(), "p340-real-frp-"));
const children = new Set();
const servers = [];
const sockets = new Set();
let agent;
test.after(async () => {
  if (agent) {
    const child = agent.proc;
    await agent.stop();
    await stopChild(child);
  }
  for (const child of children) await stopChild(child);
  for (const socket of sockets) socket.destroy();
  for (const server of servers) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  rmSync(tempRoot, { recursive: true, force: true });
});

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

async function installFrp() {
  const architecture = process.arch === "x64" ? "amd64" : process.arch;
  const artifact = FRP_ARTIFACTS[`${process.platform}_${architecture}`];
  assert.ok(artifact, "no FRP artifact for this platform");
  const response = await fetch(artifact.mirrorUrl);
  assert.equal(response.ok, true, `FRP download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(archive).digest("hex"), artifact.sha256);
  const archivePath = path.join(tempRoot, "frp.tar.gz");
  writeFileSync(archivePath, archive);
  execFileSync("tar", ["-xzf", archivePath, "-C", tempRoot]);
  const root = path.join(tempRoot, `frp_${FRP_VERSION}_${process.platform}_${architecture}`);
  return { frpc: path.join(root, "frpc"), frps: path.join(root, "frps") };
}

const frp = await installFrp();
const controlPort = await availablePort();
const vhostPort = await availablePort();

// Relay authority stand-in: accept a Login only with the current credential.
let acceptedCredential = "credential-1";
const logins = [];
const plugin = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const payload = JSON.parse(body);
    const credential = payload.content?.metas?.connector_credential;
    logins.push({ credential, accepted: credential === acceptedCredential });
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        credential === acceptedCredential
          ? { reject: false, unchange: true }
          : { reject: true, reject_reason: "connectivity_credential_revoked" },
      ),
    );
  });
});
await new Promise((resolve) => plugin.listen(0, "127.0.0.1", resolve));
servers.push(plugin);

const frpsConfig = path.join(tempRoot, "frps.toml");
writeFileSync(
  frpsConfig,
  [
    'bindAddr = "127.0.0.1"',
    `bindPort = ${controlPort}`,
    `vhostHTTPPort = ${vhostPort}`,
    'subDomainHost = "tunnel.oysterun.com"',
    'auth.method = "token"',
    'auth.token = ""',
    "detailedErrorsToClient = false",
    "",
    "[[httpPlugins]]",
    'name = "p340-authority"',
    `addr = "127.0.0.1:${plugin.address().port}"`,
    'path = "/frp-auth"',
    'ops = ["Login"]',
    "",
  ].join("\n"),
);
let frps;
async function startFrps() {
  frps = spawn(frp.frps, ["-c", frpsConfig], { stdio: ["ignore", "ignore", "ignore"] });
  children.add(frps);
  await waitFor(
    () =>
      new Promise((resolve) => {
        const socket = net.createConnection({ host: "127.0.0.1", port: controlPort });
        socket.once("connect", () => (socket.destroy(), resolve(true)));
        socket.once("error", () => resolve(false));
      }),
    10_000,
    "frps",
  );
}
await startFrps();

// TLS edge in front of frps, like the Relay HAProxy Bootstrap terminator.
execFileSync("openssl", [
  "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
  "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
  "-keyout", path.join(tempRoot, "edge.key"),
  "-out", path.join(tempRoot, "edge.pem"),
], { stdio: "ignore" });
const edge = tls.createServer(
  { key: readFileSync(path.join(tempRoot, "edge.key")), cert: readFileSync(path.join(tempRoot, "edge.pem")) },
  (socket) => {
    const upstream = net.createConnection({ host: "127.0.0.1", port: controlPort });
    sockets.add(socket);
    sockets.add(upstream);
    socket.once("close", () => sockets.delete(socket));
    upstream.once("close", () => sockets.delete(upstream));
    socket.pipe(upstream).pipe(socket);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
  },
);
await new Promise((resolve) => edge.listen(0, "127.0.0.1", resolve));
servers.push(edge);

const localApp = http.createServer((_request, response) => response.end("P340_HOST_OK"));
await new Promise((resolve) => localApp.listen(0, "127.0.0.1", resolve));
servers.push(localApp);

function viaRelay() {
  return new Promise((resolve) => {
    const request = http.get(
      { host: "127.0.0.1", port: vhostPort, path: "/", agent: false, headers: { Host: `h-${ROUTE_TOKEN}.tunnel.oysterun.com` } },
      (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body }));
      },
    );
    request.once("error", (error) => resolve({ status: 0, body: error.message }));
  });
}

// Cloud stand-in: route, credential issuance (replaces the previous one), heartbeat.
let issued = 1;
const cloudCalls = [];
agent = new FrpAgent({
  deviceId: HOST_ID,
  backendUrl: "https://api.oysterun.com",
  bootstrapHost: "localhost",
  localPort: localApp.address().port,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
  configDir: path.join(tempRoot, "host-frp"),
  // With Relay certificate verification (P351), trust only this test edge.
  resolveTrustedCaFile: async () => path.join(tempRoot, "edge.pem"),
});
agent._ensureFrpcBinary = async () => frp.frpc;
agent._scheduleCredentialRefresh = () => {};
agent._requestJson = async (apiPath, { authorization }) => {
  cloudCalls.push({ apiPath, authorization });
  if (apiPath === "/api/connectivity/host/route") {
    return {
      host_id: HOST_ID,
      route_id: "route-p340",
      route_token: ROUTE_TOKEN,
      managed_endpoint: `https://h-${ROUTE_TOKEN}.tunnel.oysterun.com`,
      route_epoch: 1,
      status: "healthy",
      healthy: true,
    };
  }
  if (apiPath === "/api/connectivity/host/connector-credential") {
    if (agent.connectorCredential) issued += 1;
    acceptedCredential = `credential-${issued}`;
    return {
      credential_kind: "connector",
      credential: acceptedCredential,
      credential_id: `id-${issued}`,
      host_id: HOST_ID,
      route_id: "route-p340",
      route_epoch: 1,
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
  }
  if (apiPath === "/api/connectivity/connector/heartbeat") {
    return {
      host_id: HOST_ID,
      route_id: "route-p340",
      route_epoch: 1,
      status: "healthy",
      connector_last_seen_at: new Date().toISOString(),
    };
  }
  return { status: "unavailable", changed: true };
};
// The product always targets port 443; point the generated config at the edge.
const writeConfig = agent._writeConfig.bind(agent);
agent._writeConfig = async () => {
  await writeConfig();
  const configPath = path.join(tempRoot, "host-frp", "frpc.toml");
  writeFileSync(
    configPath,
    readFileSync(configPath, "utf8").replace(/^serverPort = 443$/m, `serverPort = ${edge.address().port}`),
  );
};
const { log, error } = console;
const agentLog = [];
console.log = (...args) => agentLog.push(args.join(" "));
console.error = (...args) => agentLog.push(args.join(" "));
test.after(() => {
  console.log = log;
  console.error = error;
});

test("rotation keeps the same frpc and the route keeps serving; relogin after a Relay restart uses the current credential at once", async () => {
  await agent.start();
  await waitFor(() => agent.alive && agentLog.some((line) => line.includes("Managed endpoint ready")), 15_000, "first ready");
  assert.equal((await viaRelay()).body, "P340_HOST_OK");
  const firstPid = agent.proc.pid;

  // Scheduled rotation: Cloud issues credential-2 and revokes credential-1.
  await agent._refreshCredential();
  assert.equal(agent.connectorCredential, "credential-2");
  assert.equal(agent.proc.pid, firstPid, "rotation keeps the running frpc");
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await viaRelay()).body, "P340_HOST_OK", "Managed requests keep working after rotation");
  }

  // Relay restart: frpc loses its control connection and logs in again with
  // credential-1, which the authority now rejects.
  await stopChild(frps);
  children.delete(frps);
  const restartedAt = Date.now();
  await startFrps();
  await waitFor(
    () => agent.alive && agent.proc && agent.proc.pid !== firstPid && logins.at(-1)?.credential === "credential-2" && logins.at(-1)?.accepted,
    15_000,
    "frpc restarted with the current credential",
  );
  await waitFor(async () => (await viaRelay()).body === "P340_HOST_OK", 10_000, "route serving again");
  const recoveredMs = Date.now() - restartedAt;
  assert.ok(
    logins.some((login) => login.credential === "credential-1" && !login.accepted),
    "the replaced credential was rejected on relogin",
  );
  assert.ok(agentLog.some((line) => line.includes("restarting the Connector with the current one")));
  assert.equal(
    cloudCalls.filter((call) => call.apiPath === "/api/connectivity/host/connector-credential").length,
    2,
    "recovery reuses the current credential instead of issuing another",
  );
  assert.ok(recoveredMs < 12_000, `recovered in ${recoveredMs} ms`);
});
