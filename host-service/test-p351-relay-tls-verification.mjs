// P351 R1: the Host's frpc verifies the Relay certificate chain and name
// against the operating system trust list, and refuses to connect otherwise.
// The real FRP 0.70.1 frpc/frps run behind a local TLS terminator that stands
// in for the Relay HAProxy edge (TLS ends there, frps sees plain WebSocket).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import tls from "node:tls";

import {
  FRP_ARTIFACTS,
  FRP_VERSION,
  FrpAgent,
  LINUX_SYSTEM_CA_BUNDLE_PATHS,
  MACOS_RELAY_TRUST_FILE_NAME,
  renderManagedFrpcToml,
  resolveRelayTrustedCaFile,
  validateManagedRoute,
} from "./frp-agent.mjs";

const ROUTE_TOKEN = "abcd2345efgh5672";
const HOST_ID = "11111111-2222-4333-8444-555555555555";
const tempRoot = mkdtempSync(path.join(os.tmpdir(), "p351-relay-tls-"));
test.after(() => rmSync(tempRoot, { recursive: true, force: true }));

function openssl(args) {
  execFileSync("openssl", args, { cwd: tempRoot, stdio: "pipe" });
}

function writeExtensions(name, lines) {
  const file = path.join(tempRoot, `${name}.ext`);
  writeFileSync(file, ["[v3]", ...lines, ""].join("\n"));
  return file;
}

function newKey(name) {
  openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", `${name}.key`]);
}

function selfSigned(name, subject, extensionLines) {
  newKey(name);
  openssl(["req", "-new", "-key", `${name}.key`, "-subj", subject, "-out", `${name}.csr`]);
  openssl([
    "x509", "-req", "-in", `${name}.csr`, "-signkey", `${name}.key`,
    "-days", "2", "-sha256", "-out", `${name}.pem`,
    "-extfile", writeExtensions(name, extensionLines), "-extensions", "v3",
  ]);
}

function signed(name, subject, issuer, extensionLines) {
  newKey(name);
  openssl(["req", "-new", "-key", `${name}.key`, "-subj", subject, "-out", `${name}.csr`]);
  openssl([
    "x509", "-req", "-in", `${name}.csr`, "-CA", `${issuer}.pem`,
    "-CAkey", `${issuer}.key`, "-set_serial", String(Date.now() + Math.floor(Math.random() * 1e6)),
    "-days", "2", "-sha256", "-out", `${name}.pem`,
    "-extfile", writeExtensions(name, extensionLines), "-extensions", "v3",
  ]);
}

const CA_EXTENSIONS = [
  "basicConstraints=critical,CA:TRUE",
  "keyUsage=critical,keyCertSign,cRLSign",
];
const leafExtensions = (dnsName) => [
  "basicConstraints=critical,CA:FALSE",
  "keyUsage=critical,digitalSignature",
  "extendedKeyUsage=serverAuth",
  `subjectAltName=DNS:${dnsName}`,
];

// Test PKI: one trusted root with two intermediates (current and renewed
// issuance), plus an untrusted self-signed Relay certificate.
selfSigned("root", "/CN=P351 Test Root", CA_EXTENSIONS);
signed("intermediate-a", "/CN=P351 Test Intermediate A", "root", CA_EXTENSIONS);
signed("intermediate-b", "/CN=P351 Test Intermediate B", "root", CA_EXTENSIONS);
signed("leaf-current", "/CN=localhost", "intermediate-a", leafExtensions("localhost"));
signed("leaf-renewed", "/CN=localhost", "intermediate-b", leafExtensions("localhost"));
signed("leaf-wrong-name", "/CN=other.p351.test", "intermediate-a", leafExtensions("other.p351.test"));
selfSigned("leaf-self-signed", "/CN=localhost", leafExtensions("localhost"));
const pem = (name) => readFileSync(path.join(tempRoot, `${name}.pem`), "utf8");
const testTrustFile = path.join(tempRoot, "test-trust.pem");
writeFileSync(testTrustFile, pem("root"));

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

async function waitForPort(port) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const connected = await new Promise((resolve) => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
    if (connected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for local port ${port}`);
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
  const artifact = FRP_ARTIFACTS[artifactKey()];
  assert.ok(artifact, `No FRP artifact for ${artifactKey()}`);
  const response = await fetch(artifact.mirrorUrl);
  assert.equal(response.ok, true, `FRP download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  assert.equal(
    createHash("sha256").update(archive).digest("hex"),
    artifact.sha256,
    "FRP archive checksum mismatch",
  );
  const archivePath = path.join(tempRoot, "frp.tar.gz");
  writeFileSync(archivePath, archive);
  execFileSync("tar", ["-xzf", archivePath, "-C", tempRoot]);
  const architecture = process.arch === "x64" ? "amd64" : process.arch;
  const frpRoot = path.join(tempRoot, `frp_${FRP_VERSION}_${process.platform}_${architecture}`);
  return { frpc: path.join(frpRoot, "frpc"), frps: path.join(frpRoot, "frps") };
}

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
    'subDomainHost = "tunnel.oysterun.com"',
    'auth.method = "token"',
    'auth.token = ""',
    'log.level = "info"',
    "",
  ].join("\n"),
);
const frps = spawn(frp.frps, ["-c", frpsConfigPath], { stdio: ["ignore", "pipe", "pipe"] });
let frpsLog = "";
frps.stdout.on("data", (chunk) => (frpsLog += chunk));
frps.stderr.on("data", (chunk) => (frpsLog += chunk));
test.after(() => stopChild(frps));
await waitForPort(frpsControlPort);

const localApp = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/plain" });
  response.end("P351_LOCAL_HOST_OK");
});
await new Promise((resolve) => localApp.listen(0, "127.0.0.1", resolve));
const localAppPort = localApp.address().port;
test.after(() => new Promise((resolve) => localApp.close(resolve)));

// Stand-in for the Relay TLS edge: terminates TLS with the given chain and
// forwards the plain stream to frps, like HAProxy's Bootstrap terminator.
async function startRelayEdge(chainNames, keyName) {
  const stats = { handshakes: 0, forwardedBytes: 0 };
  const server = tls.createServer(
    {
      key: readFileSync(path.join(tempRoot, `${keyName}.key`)),
      cert: chainNames.map(pem).join(""),
    },
    (socket) => {
      stats.handshakes += 1;
      const upstream = net.createConnection({ host: "127.0.0.1", port: frpsControlPort });
      socket.on("data", (chunk) => (stats.forwardedBytes += chunk.length));
      socket.pipe(upstream).pipe(socket);
      socket.on("error", () => upstream.destroy());
      upstream.on("error", () => socket.destroy());
    },
  );
  server.on("tlsClientError", () => {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port, stats };
}

function writeFrpcConfig(name, { trustedCaFile, edgePort, customHostname = null, transform = (toml) => toml }) {
  // The product always targets port 443 of the Bootstrap hostname; the test
  // keeps every other generated line and points the port at the local edge.
  const generated = renderManagedFrpcToml({
    bootstrapHost: "localhost",
    deviceId: HOST_ID,
    localPort: localAppPort,
    connectorCredential: "header.payload.signature",
    connectorInstanceId: `p351-${name}`,
    routeToken: ROUTE_TOKEN,
    customHostname,
    trustedCaFile,
  });
  assert.match(generated, /^serverPort = 443$/m);
  const configPath = path.join(tempRoot, `frpc-${name}.toml`);
  writeFileSync(
    configPath,
    transform(generated.replace(/^serverPort = 443$/m, `serverPort = ${edgePort}`)),
  );
  return configPath;
}

async function runFrpc(configPath, { untilPattern, timeoutMs = 15_000 }) {
  const child = spawn(frp.frpc, ["-c", configPath], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const matched = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    const onData = (chunk) => {
      output += chunk;
      if (untilPattern.test(output)) {
        clearTimeout(timer);
        resolve(true);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(untilPattern.test(output));
    });
  });
  await stopChild(child);
  return { matched, output };
}

async function fetchThroughVhost(hostname = `h-${ROUTE_TOKEN}.tunnel.oysterun.com`) {
  return new Promise((resolve, reject) => {
    const request = http.get(
      {
        host: "127.0.0.1",
        port: frpsVhostPort,
        path: "/",
        headers: { Host: hostname },
      },
      (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body }));
      },
    );
    request.once("error", reject);
  });
}

test("generated frpc config always names a trusted CA file", () => {
  const toml = renderManagedFrpcToml({
    deviceId: HOST_ID,
    localPort: 9903,
    connectorCredential: "header.payload.signature",
    connectorInstanceId: "connector-instance-p351",
    routeToken: ROUTE_TOKEN,
    trustedCaFile: "/etc/ssl/certs/ca-certificates.crt",
  });
  assert.match(toml, /^transport\.tls\.enable = true$/m);
  assert.match(toml, /^transport\.tls\.serverName = "bootstrap\.tunnel\.oysterun\.com"$/m);
  assert.match(toml, /^transport\.tls\.trustedCaFile = "\/etc\/ssl\/certs\/ca-certificates\.crt"$/m);
  assert.throws(
    () =>
      renderManagedFrpcToml({
        deviceId: HOST_ID,
        localPort: 9903,
        connectorCredential: "header.payload.signature",
        connectorInstanceId: "connector-instance-p351",
        routeToken: ROUTE_TOKEN,
      }),
    /trustedCaFile is required/,
  );
});

test("system trust list resolution per operating system, fail closed", async () => {
  const configDir = path.join(tempRoot, "resolve-darwin");
  mkdirSync(configDir);
  const darwinFile = await resolveRelayTrustedCaFile({
    platform: "darwin",
    configDir,
    exportMacosSystemRoots: async () => pem("root"),
  });
  assert.equal(darwinFile, path.join(configDir, MACOS_RELAY_TRUST_FILE_NAME));
  assert.equal(readFileSync(darwinFile, "utf8"), pem("root"));
  assert.equal(statSync(darwinFile).mode & 0o777, 0o600);
  await assert.rejects(
    resolveRelayTrustedCaFile({
      platform: "darwin",
      configDir,
      exportMacosSystemRoots: async () => "",
    }),
    /returned no certificates/,
  );

  const seen = [];
  const linuxFile = await resolveRelayTrustedCaFile({
    platform: "linux",
    fileExists: async (candidate) => {
      seen.push(candidate);
      return candidate === "/etc/pki/tls/certs/ca-bundle.crt";
    },
  });
  assert.equal(linuxFile, "/etc/pki/tls/certs/ca-bundle.crt");
  assert.deepEqual(seen, LINUX_SYSTEM_CA_BUNDLE_PATHS.slice(0, 2));
  await assert.rejects(
    resolveRelayTrustedCaFile({ platform: "linux", fileExists: async () => false }),
    /No system CA bundle found/,
  );
  await assert.rejects(
    resolveRelayTrustedCaFile({ platform: "win32" }),
    /not supported on platform win32/,
  );
});

test("this machine's real system trust list resolves to a certificate bundle", async () => {
  const configDir = path.join(tempRoot, "resolve-real");
  mkdirSync(configDir);
  const trustFile = await resolveRelayTrustedCaFile({ configDir });
  const bundle = readFileSync(trustFile, "utf8");
  const count = bundle.match(/-----BEGIN CERTIFICATE-----/g)?.length ?? 0;
  assert.ok(count >= 50, `system trust list has only ${count} certificates`);
  if (process.platform === "linux") {
    assert.ok(LINUX_SYSTEM_CA_BUNDLE_PATHS.includes(trustFile));
  }
});

test("valid chain connects and serves the Host; renewed chain also connects", async () => {
  for (const [label, chain] of [
    ["current", ["leaf-current", "intermediate-a"]],
    ["renewed", ["leaf-renewed", "intermediate-b"]],
  ]) {
    const edge = await startRelayEdge(chain, chain[0]);
    try {
      const configPath = writeFrpcConfig(label, {
        trustedCaFile: testTrustFile,
        edgePort: edge.port,
      });
      const child = spawn(frp.frpc, ["-c", configPath], { stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      try {
        for (let attempt = 0; attempt < 150 && !/start proxy success/.test(output); attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert.match(output, /login to server success/, `${label}: ${output}`);
        assert.match(output, /start proxy success/, `${label}: ${output}`);
        const response = await fetchThroughVhost();
        assert.equal(response.status, 200);
        assert.equal(response.body, "P351_LOCAL_HOST_OK");
      } finally {
        await stopChild(child);
      }
    } finally {
      edge.server.close();
    }
  }
});

// P484 rehearsal canary: frps refuses a customDomains entry under its own
// subDomainHost, so a claimed custom name runs as a second "custom" proxy.
test("P484: with a claimed custom name the real frps serves the h-<token> name and the custom name", async () => {
  const edge = await startRelayEdge(["leaf-current", "intermediate-a"], "leaf-current");
  try {
    const configPath = writeFrpcConfig("p484-custom", {
      trustedCaFile: testTrustFile,
      edgePort: edge.port,
      customHostname: "my-mac.tunnel.oysterun.com",
    });
    const child = spawn(frp.frpc, ["-c", configPath], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    try {
      const bothStarted = () =>
        /\[bootstrap\] start proxy success/.test(output) && /\[custom\] start proxy success/.test(output);
      for (let attempt = 0; attempt < 150 && !bothStarted(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(bothStarted(), output);
      for (const hostname of [`h-${ROUTE_TOKEN}.tunnel.oysterun.com`, "my-mac.tunnel.oysterun.com"]) {
        const response = await fetchThroughVhost(hostname);
        assert.equal(response.status, 200, hostname);
        assert.equal(response.body, "P351_LOCAL_HOST_OK", hostname);
      }
      assert.equal((await fetchThroughVhost("other-name.tunnel.oysterun.com")).status, 404);
    } finally {
      await stopChild(child);
    }
  } finally {
    edge.server.close();
  }
});

test("P484: the earlier customDomains form is refused by the real frps", async () => {
  const edge = await startRelayEdge(["leaf-current", "intermediate-a"], "leaf-current");
  try {
    const configPath = writeFrpcConfig("p484-custom-domains", {
      trustedCaFile: testTrustFile,
      edgePort: edge.port,
      transform: (toml) => toml.replace(
        `subdomain = "h-${ROUTE_TOKEN}"\n`,
        `subdomain = "h-${ROUTE_TOKEN}"\ncustomDomains = ["my-mac.tunnel.oysterun.com"]\n`,
      ),
    });
    const { matched, output } = await runFrpc(configPath, { untilPattern: /start error/ });
    assert.ok(matched, output);
    assert.match(frpsLog, /custom domain \[my-mac\.tunnel\.oysterun\.com\] should not belong to subdomain host/);
  } finally {
    edge.server.close();
  }
});

test("self-signed and wrong-name Relay certificates are rejected before login", async () => {
  const systemTrustDir = path.join(tempRoot, "system-trust");
  mkdirSync(systemTrustDir);
  const systemTrustFile = await resolveRelayTrustedCaFile({ configDir: systemTrustDir });
  for (const [label, chain, trustedCaFile, reason] of [
    ["self-signed-test-trust", ["leaf-self-signed"], testTrustFile, /certificate signed by unknown authority/],
    ["self-signed-system-trust", ["leaf-self-signed"], systemTrustFile, /certificate signed by unknown authority/],
    ["wrong-name", ["leaf-wrong-name", "intermediate-a"], testTrustFile, /certificate is valid for other\.p351\.test, not localhost/],
  ]) {
    const edge = await startRelayEdge(chain, chain[0]);
    try {
      const configPath = writeFrpcConfig(label, { trustedCaFile, edgePort: edge.port });
      const { output } = await runFrpc(configPath, { untilPattern: /login to the server failed|login to server success/ });
      assert.match(output, reason, `${label}: ${output}`);
      assert.doesNotMatch(output, /login to server success/, label);
      assert.equal(edge.stats.handshakes, 0, `${label}: TLS handshake must not complete`);
      assert.equal(edge.stats.forwardedBytes, 0, `${label}: no login bytes may reach the Relay`);
    } finally {
      edge.server.close();
    }
  }
  assert.doesNotMatch(frpsLog, /p351-(self-signed|wrong-name)/);
});

test("Host agent reports the verification failure as its connection error", async () => {
  const edge = await startRelayEdge(["leaf-self-signed"], "leaf-self-signed");
  const agent = new FrpAgent({
    deviceId: HOST_ID,
    backendUrl: "https://api.oysterun.com",
    localPort: localAppPort,
    deviceToken: "device-token",
    configDir: path.join(tempRoot, "agent-failure"),
  });
  let restartScheduled = 0;
  agent._scheduleRestart = () => (restartScheduled += 1);
  agent._refreshCredential = async () => {};
  const originalError = console.error;
  const originalLog = console.log;
  console.error = () => {};
  console.log = () => {};
  try {
    const configPath = writeFrpcConfig("agent-failure", {
      trustedCaFile: testTrustFile,
      edgePort: edge.port,
    });
    const exited = new Promise((resolve) => agent.once("exit", resolve));
    await agent._spawnFrpc(frp.frpc, configPath);
    await Promise.race([
      exited,
      new Promise((_, reject) => setTimeout(() => reject(new Error("frpc did not exit")), 15_000)),
    ]);
  } finally {
    const child = agent.proc;
    agent._stopping = true;
    await stopChild(child);
    console.error = originalError;
    console.log = originalLog;
    edge.server.close();
  }
  const status = agent.status;
  assert.equal(status.alive, false);
  assert.equal(status.active_path, "disconnected");
  assert.match(
    status.recent_failures.join("\n"),
    /certificate signed by unknown authority/,
  );
  assert.ok(status.last_error);
  assert.equal(restartScheduled, 1, "the existing retry path runs; no insecure fallback");
});

test("Host start rewrites an older frpc config with verification on", async () => {
  const configDir = path.join(tempRoot, "agent-upgrade");
  mkdirSync(configDir, { recursive: true });
  const configPath = path.join(configDir, "frpc.toml");
  writeFileSync(
    configPath,
    'serverAddr = "bootstrap.tunnel.oysterun.com"\ntransport.tls.enable = true\n',
  );
  const agent = new FrpAgent({
    deviceId: HOST_ID,
    backendUrl: "https://api.oysterun.com",
    localPort: localAppPort,
    deviceToken: "device-token",
    configDir,
  });
  agent.route = { routeToken: ROUTE_TOKEN };
  agent.connectorCredential = "header.payload.signature";
  agent.connectorInstanceId = "p351-upgrade";
  await agent._writeConfig();
  const rewritten = readFileSync(configPath, "utf8");
  const match = rewritten.match(/^transport\.tls\.trustedCaFile = "([^"]+)"$/m);
  assert.ok(match, rewritten);
  const count = readFileSync(match[1], "utf8").match(/-----BEGIN CERTIFICATE-----/g)?.length ?? 0;
  assert.ok(count >= 50, `trusted CA file has only ${count} certificates`);
  if (process.platform === "darwin") {
    assert.equal(match[1], path.join(configDir, MACOS_RELAY_TRUST_FILE_NAME));
  }
});

const missingTrustList = async () => {
  throw new Error("No system CA bundle found for Relay TLS verification; checked (test)");
};
const testRoute = validateManagedRoute(
  {
    host_id: HOST_ID,
    route_id: "route-p351",
    route_token: ROUTE_TOKEN,
    managed_endpoint: `https://h-${ROUTE_TOKEN}.tunnel.oysterun.com`,
    route_epoch: 2,
    status: "healthy",
    healthy: true,
  },
  { deviceId: HOST_ID },
);

test("missing OS trust list at start: error reported, restart scheduled, no frpc", async () => {
  const configDir = path.join(tempRoot, "agent-no-trust-start");
  const agent = new FrpAgent({
    deviceId: HOST_ID,
    backendUrl: "https://api.oysterun.com",
    localPort: localAppPort,
    deviceToken: "device-token",
    configDir,
    resolveTrustedCaFile: missingTrustList,
  });
  agent._ensureAuthority = async () => {
    agent.route = testRoute;
    agent.connectorCredential = "header.payload.signature";
  };
  agent._ensureFrpcBinary = async () => frp.frpc;
  let commands = 0;
  let spawned = 0;
  let restarts = 0;
  const startErrors = [];
  agent._runCommand = async () => (commands += 1);
  agent._spawnFrpc = () => (spawned += 1);
  agent._scheduleRestart = () => (restarts += 1);
  agent.on("start_error", (error) => startErrors.push(error.message));
  await assert.rejects(agent.start(), /No system CA bundle found/);
  assert.match(agent.status.last_error, /No system CA bundle found/);
  assert.equal(startErrors.length, 1);
  assert.equal(restarts, 1, "the existing restart is scheduled");
  assert.equal(commands, 0, "frpc verify does not run");
  assert.equal(spawned, 0, "no frpc is spawned");
  assert.throws(() => statSync(path.join(configDir, "frpc.toml")), /ENOENT/);
});

test("missing OS trust list at credential refresh: retry scheduled, config never written without CA", async () => {
  const configDir = path.join(tempRoot, "agent-no-trust-refresh");
  mkdirSync(configDir, { recursive: true });
  const configPath = path.join(configDir, "frpc.toml");
  const previous = renderManagedFrpcToml({
    deviceId: HOST_ID,
    localPort: localAppPort,
    connectorCredential: "header.payload.old",
    connectorInstanceId: "p351-refresh",
    routeToken: ROUTE_TOKEN,
    trustedCaFile: testTrustFile,
  });
  writeFileSync(configPath, previous);
  const agent = new FrpAgent({
    deviceId: HOST_ID,
    backendUrl: "https://api.oysterun.com",
    localPort: localAppPort,
    deviceToken: "device-token",
    configDir,
    credentialRefreshRetryMs: 30_000,
    resolveTrustedCaFile: missingTrustList,
  });
  agent.route = testRoute;
  agent.connectorInstanceId = "p351-refresh";
  agent._requestJson = async (apiPath) => {
    assert.equal(apiPath, "/api/connectivity/host/connector-credential");
    return {
      credential: "header.payload.new",
      credential_id: "credential-p351",
      credential_kind: "connector",
      host_id: HOST_ID,
      route_id: "route-p351",
      route_epoch: 2,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    };
  };
  const retries = [];
  agent._scheduleCredentialRefresh = (delay = null) => retries.push(delay);
  let restarted = 0;
  agent._restartForCredentialRotation = async () => (restarted += 1);
  const refreshErrors = [];
  agent.on("credential_refresh_error", (error) => refreshErrors.push(error.message));
  await assert.rejects(agent._refreshCredential(), /No system CA bundle found/);
  assert.equal(refreshErrors.length, 1);
  assert.deepEqual(retries, [30_000], "the existing retry is scheduled");
  assert.equal(restarted, 0);
  assert.match(agent.status.last_error, /No system CA bundle found/);
  assert.equal(readFileSync(configPath, "utf8"), previous, "the config is not rewritten");
  assert.match(readFileSync(configPath, "utf8"), /^transport\.tls\.trustedCaFile = /m);
});
