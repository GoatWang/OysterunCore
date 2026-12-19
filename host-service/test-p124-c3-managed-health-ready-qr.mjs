// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { hostStoragePath } from "./storage-layout.mjs";
import { writeFakeCodexProvider } from "./test-fixtures/fake-codex-provider.mjs";

import {
  buildCompactDirectHostLoginQrPayload,
  buildDirectHostLoginQrPayload,
  HostLoginBootstrapTokenStore,
  HOST_LOGIN_BOOTSTRAP_COMPACT_QR_TYPE,
  selectHostLoginQrTarget,
} from "./host-login-bootstrap-tokens.mjs";

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OYSTERUN_|MATRIX_|SYNAPSE_|P262_)/.test(k) && !["NODE_OPTIONS", "NODE_ENV"].includes(k)));
const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = fileURLToPath(new URL("../bin/oysterun.mjs", import.meta.url));

function respondJson(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

const requests = [];
const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (request.method === "POST" && url.pathname === "/api/device/register") {
    const body = await readJson(request);
    requests.push({
      kind: "register",
      connection_mode: body.connection_mode,
      registration_request_id: body.registration_request_id,
    });
    respondJson(response, 200, {
      device_id: body.registration_request_id,
      device_token: body.registration_request_credential,
      onboarding_token: "p124-c3-onboarding-token",
      onboarding_url: "https://api.oysterun.com/onboard/p124-c3",
      device_signing_public_key: "p124-c3-public-key",
      device_signing_kid: "p124-c3-key-id",
    });
    return;
  }
  if (
    request.method === "POST" &&
    url.pathname === "/api/connectivity/host/route"
  ) {
    requests.push({
      kind: "route_allocate",
      authorization: request.headers.authorization,
    });
    respondJson(response, 200, {
      route_id: "p124-c3-route",
      route_token: "p124-c3-route-token",
      managed_endpoint: "https://h-p124-c3-ready.tunnel.oysterun.com",
    });
    return;
  }
  if (
    request.method === "GET" &&
    url.pathname === "/api/connectivity/host/route"
  ) {
    requests.push({
      kind: "route_health",
      authorization: request.headers.authorization,
    });
    respondJson(response, 200, {
      host_id: "p124-c3-device",
      route_id: "p124-c3-route",
      route_token: "p124-c3-route-token",
      managed_endpoint: "https://h-p124-c3-ready.tunnel.oysterun.com",
      route_epoch: 1,
      status: "healthy",
      healthy: true,
      connector_last_seen_at: new Date().toISOString(),
      stale_after_seconds: 90,
      transport_policy: {
        schema_version: "oysterun.connectivity.transport_policy.v1",
        rollout_mode: "public",
        rollout_cohort: "public",
        bootstrap_enabled: true,
        webrtc_enabled: true,
        turn_enabled: true,
        protocol_min_version: 1,
        protocol_max_version: 1,
      },
    });
    return;
  }
  respondJson(response, 404, { detail: "not_found" });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const backendUrl = `http://127.0.0.1:${address.port}`;
const configDir = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p124-c3-managed-")));
const browseRoot = join(configDir, "projects");
const serviceScript = join(configDir, "fake-release-service.sh");
const serviceCallsPath = join(configDir, "service-calls.log");
const setupInputPath = join(configDir, "setup-input");
mkdirSync(browseRoot, { recursive: true });
writeFileSync(join(configDir, "boundary.mjs"), `import net from 'node:net';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';net.createServer=()=>{const s=new EventEmitter();s.listen=()=>queueMicrotask(()=>s.emit('listening'));s.close=cb=>cb();return s;};syncBuiltinESMExports();const real=global.fetch;global.fetch=(url,opt)=>{if(new URL(url).origin!==${JSON.stringify(backendUrl)})throw Error('external network forbidden');return real(url,opt);};`);
writeFileSync(
  setupInputPath,
  `display_name=P124 C3 fixture\ndefault_browse_root=${browseRoot}\ndashboard_password=p124-c3-managed-password\ndaily_telemetry_enabled=false\n`,
  { mode: 0o600 }
);
writeFileSync(
  serviceScript,
  `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$OYSTERUN_SETUP_SERVICE_CALLS"
case "\${1:-}" in
  status)
    printf '%s\\n' 'loaded=no' 'pid=-' 'health=no' 'url=http://localhost:49124'
    ;;
esac
`,
  "utf8"
);
chmodSync(serviceScript, 0o755);

try {
  const setup = await execFileAsync(
    process.execPath,
    [
      cliPath,
      "setup",
      "--enable-cloud",
      "--non-interactive",
      "--backend-url",
      backendUrl,
      "--port",
      "49124",
      "--setup-input-file",
      setupInputPath,
      "--default-browse-root",
      browseRoot,
    ],
    {
      cwd: repoRoot,
      env: {
        ...cleanEnv,
        HOME: configDir,
        PATH: `${writeFakeCodexProvider(configDir)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        NODE_ENV: "test",
        NODE_OPTIONS: `--import=${join(configDir, "boundary.mjs")}`,
        OYSTERUN_CONFIG_DIR: configDir,
        OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix/db"),
        OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS: "",
        OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT: serviceScript,
        OYSTERUN_SETUP_SERVICE_CALLS: serviceCallsPath,
        OYSTERUN_SETUP_CLOUD_REQUEST_TIMEOUT_MS: "500",
        OYSTERUN_SETUP_CLOUD_RETRY_DELAYS_MS: "0,1,1",
        OYSTERUN_SETUP_ROUTE_HEALTH_TIMEOUT_MS: "1000",
        OYSTERUN_SETUP_ROUTE_HEALTH_POLL_MS: "10",
      },
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
      timeout: 10_000,
    }
  );

  assert.match(setup.stdout, /Managed Tunnel is ready/);
  // P848/P850: non-interactive fresh setup skips printing a terminal QR; `oysterun show-qr` prints it on demand.
  assert.match(setup.stdout, /Skipped phone QR output/);
  assert.doesNotMatch(setup.stdout, /Managed Host login QR/);

  const showQr = await execFileAsync(process.execPath, [cliPath, "show-qr"], {
    cwd: repoRoot,
    env: {
      ...cleanEnv,
      HOME: configDir,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      NODE_ENV: "test",
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix/db"),
    },
    encoding: "utf8",
    maxBuffer: 2 * 1024 * 1024,
    timeout: 10_000,
  });
  assert.match(showQr.stdout, /Managed Host login QR/);
  assert.match(
    showQr.stdout,
    /Managed Endpoint: https:\/\/h-p124-c3-ready\.tunnel\.oysterun\.com/
  );
  assert.match(showQr.stdout, /QR expires at:/);

  const config = JSON.parse(readFileSync(hostStoragePath(configDir, "config.json"), "utf8"));
  // P296 (1c0d71c26): connection_mode is retired and no longer written.
  assert.equal(config.connection_mode, undefined);
  assert.equal(config.managed_tunnel_enabled, true);
  assert.equal(config.managed_tunnel_status, "ready");
  assert.equal(
    config.managed_endpoint,
    "https://h-p124-c3-ready.tunnel.oysterun.com"
  );
  assert.equal(config.default_browse_path, realpathSync(browseRoot));

  assert.equal(requests.filter((entry) => entry.kind === "register").length, 1);
  assert.equal(
    requests.filter((entry) => entry.kind === "route_allocate").length,
    1
  );
  assert.ok(requests.some((entry) => entry.kind === "route_health"));
  assert.ok(readFileSync(serviceCallsPath, "utf8").includes("install"));

  const preferences = readFileSync(
    join(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );
  assert.ok(preferences.includes("managedStatus !== 'ready'"));
  // P810 (6c3461385) intentionally removed the redundant "QR will use Oysterun Managed Endpoint ..." banner text when ready.
  assert.ok(preferences.includes("const managedLoginQrReady = preferences?.managed_tunnel_enabled === true && managedStatus === 'ready' && Boolean(preferences?.managed_endpoint);"));
  assert.ok(preferences.includes('id="host-login-qr-btn"'));
  assert.ok(preferences.includes('className="host-login-qr-image"'));
  assert.ok(preferences.includes("qr.qr_payload_compact_text"));

  const target = selectHostLoginQrTarget({
    managedEndpoint: config.managed_endpoint,
    managedTunnelStatus: config.managed_tunnel_status,
  });
  assert.deepEqual(target, {
    endpoint_kind: "managed",
    host_url: "https://h-p124-c3-ready.tunnel.oysterun.com",
  });

  let nowMs = Date.UTC(2026, 7, 22, 0, 0, 0);
  const store = new HostLoginBootstrapTokenStore({
    dbPath: join(configDir, "p124-c3-login.sqlite"),
    clock: () => nowMs,
  });
  const bootstrap = store.createToken({ ttlMs: 60_000 });
  const qrHostId =
    config.host_id ||
    config.device_id ||
    requests.find((entry) => entry.kind === "register")?.registration_request_id;
  const verbose = buildDirectHostLoginQrPayload({
    hostId: qrHostId,
    directHostUrl: target.host_url,
    bootstrapToken: bootstrap.token,
    expiresAt: bootstrap.expires_at,
  });
  const compact = buildCompactDirectHostLoginQrPayload({
    hostId: verbose.host_id,
    directHostUrl: verbose.direct_host_url,
    bootstrapToken: verbose.bootstrap_token,
    expiresAt: verbose.expires_at,
  });
  assert.equal(compact.t, HOST_LOGIN_BOOTSTRAP_COMPACT_QR_TYPE);
  assert.equal(compact.u, "https://h-p124-c3-ready.tunnel.oysterun.com");
  assert.equal(compact.b, bootstrap.token);
  assert.equal(compact.e, Date.parse(bootstrap.expires_at) / 1000);
  assert.equal(store.consumeToken(bootstrap.token).ok, true);
  assert.equal(store.consumeToken(bootstrap.token).reason, "already_consumed");
  const expiring = store.createToken({ ttlMs: 1000 });
  nowMs += 2000;
  assert.equal(store.consumeToken(expiring.token).reason, "expired");

  console.log(
    JSON.stringify(
      {
        schema_version: "oysterun.p124.c3.managed_health_ready_qr.v1",
        verdict: "PASS",
        managed_endpoint: config.managed_endpoint,
        route_health_checks: requests.filter(
          (entry) => entry.kind === "route_health"
        ).length,
        service_hook_calls: readFileSync(serviceCallsPath, "utf8")
          .trim()
          .split(/\r?\n/),
        qr_payload_compact_text: JSON.stringify(compact),
        qr_expires_at: bootstrap.expires_at,
        bootstrap_expiry_reason: "expired",
      },
      null,
      2
    )
  );
} finally {
  await new Promise((resolve) => server.close(resolve));
  rmSync(configDir, { recursive: true, force: true });
}
