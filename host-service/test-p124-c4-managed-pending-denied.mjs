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

import { deriveManagedTunnelRuntimeStatus } from "./connectivity/managed-tunnel-runtime-status.mjs";
import { hostStoragePath } from "./storage-layout.mjs";
import { writeFakeCodexProvider } from "./test-fixtures/fake-codex-provider.mjs";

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

async function runSetup({
  configDir,
  backendUrl,
  browseRoot,
  serviceScript,
  serviceCallsPath,
  port,
}) {
  try {
    const result = await execFileAsync(
      process.execPath,
      [
        cliPath,
        "setup",
        "--enable-cloud",
        "--non-interactive",
        "--backend-url",
        backendUrl,
        "--port",
        String(port),
        "--setup-input-file",
        join(configDir, "setup-input"),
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
          OYSTERUN_SETUP_ROUTE_HEALTH_TIMEOUT_MS: "50",
          OYSTERUN_SETUP_ROUTE_HEALTH_POLL_MS: "10",
        },
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 10_000,
      }
    );
    return { ...result, code: 0 };
  } catch (error) {
    return {
      stdout: String(error.stdout || ""),
      stderr: String(error.stderr || ""),
      code: Number.isInteger(error.code) ? error.code : 1,
    };
  }
}

async function runScenario({ scenario, port, responseMode }) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "POST" && url.pathname === "/api/device/register") {
      const body = await readJson(request);
      requests.push({
        kind: "register",
        connection_mode: body.connection_mode,
        registration_request_id: body.registration_request_id,
        registration_request_credential: body.registration_request_credential,
      });
      if (responseMode === "denied") {
        respondJson(response, 403, { detail: "registration_denied" });
        return;
      }
      respondJson(response, 200, {
        device_id: body.registration_request_id,
        device_token: body.registration_request_credential,
        onboarding_token: `${scenario}-onboarding-token`,
        onboarding_url: `https://api.oysterun.com/onboard/${scenario}`,
        device_signing_public_key: `${scenario}-public-key`,
        device_signing_kid: `${scenario}-key-id`,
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
        route_id: `${scenario}-route`,
        route_token: `${scenario}-route-token`,
        managed_endpoint: `https://h-${scenario}.tunnel.oysterun.com`,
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
        host_id: `${scenario}-device`,
        route_id: `${scenario}-route`,
        route_token: `${scenario}-route-token`,
        managed_endpoint: `https://h-${scenario}.tunnel.oysterun.com`,
        status: "connecting",
        healthy: false,
      });
      return;
    }
    respondJson(response, 404, { detail: "not_found" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const backendUrl = `http://127.0.0.1:${address.port}`;
  const configDir = realpathSync(mkdtempSync(join(tmpdir(), `oysterun-${scenario}-`)));
  const browseRoot = join(configDir, "projects");
  const serviceScript = join(configDir, "fake-release-service.sh");
  const serviceCallsPath = join(configDir, "service-calls.log");
  mkdirSync(browseRoot, { recursive: true });
  writeFileSync(join(configDir, "boundary.mjs"), `import net from 'node:net';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';net.createServer=()=>{const s=new EventEmitter();s.listen=()=>queueMicrotask(()=>s.emit('listening'));s.close=cb=>cb();return s;};syncBuiltinESMExports();const real=global.fetch;global.fetch=(url,opt)=>{if(new URL(url).origin!==${JSON.stringify(backendUrl)})throw Error('external network forbidden');return real(url,opt);};`);
  writeFileSync(
    join(configDir, "setup-input"),
    `display_name=P124 C4 fixture\ndefault_browse_root=${browseRoot}\ndashboard_password=p124-c4-managed-password\ndaily_telemetry_enabled=false\n`,
    { mode: 0o600 }
  );
  writeFileSync(
    serviceScript,
    `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$OYSTERUN_SETUP_SERVICE_CALLS"
case "\${1:-}" in
  status)
    printf '%s\\n' 'loaded=no' 'pid=-' 'health=no' 'url=http://localhost:${port}'
    ;;
esac
`,
    "utf8"
  );
  chmodSync(serviceScript, 0o755);

  try {
    const setup = await runSetup({
      configDir,
      backendUrl,
      browseRoot,
      serviceScript,
      serviceCallsPath,
      port,
    });
    const config = JSON.parse(readFileSync(hostStoragePath(configDir, "config.json"), "utf8"));
    const identity = JSON.parse(
      readFileSync(hostStoragePath(configDir, "cloud_identity.json"), "utf8")
    );
    return {
      setup,
      config,
      identity,
      requests,
      serviceCalls: readFileSync(serviceCallsPath, "utf8").trim().split(/\r?\n/),
      browseRoot: realpathSync(browseRoot),
      configDir,
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const pending = await runScenario({
  scenario: "p124-c4-pending",
  port: 49125,
  responseMode: "pending",
});
const denied = await runScenario({
  scenario: "p124-c4-denied",
  port: 49126,
  responseMode: "denied",
});

try {
  assert.equal(pending.setup.code, 1);
  assert.match(pending.setup.stderr, /Connector will continue retrying/);
  // P296 (1c0d71c26): connection_mode and direct_host_url are retired and no longer written.
  assert.equal(pending.config.connection_mode, undefined);
  assert.equal(pending.config.managed_tunnel_enabled, true);
  assert.equal(pending.config.managed_tunnel_status, "pending");
  assert.equal(
    pending.config.managed_endpoint,
    "https://h-p124-c4-pending.tunnel.oysterun.com"
  );
  assert.equal(pending.config.direct_host_url, undefined);
  assert.equal(pending.config.default_browse_path, pending.browseRoot);
  assert.equal(pending.identity.cloud_registration_state, "registered");
  assert.equal(
    pending.requests.filter((entry) => entry.kind === "register").length,
    1
  );
  assert.equal(
    pending.requests.filter((entry) => entry.kind === "route_allocate").length,
    1
  );
  assert.ok(pending.requests.some((entry) => entry.kind === "route_health"));

  assert.equal(denied.setup.code, 1);
  assert.match(denied.setup.stderr, /Cloud registration failed \(403\)/);
  assert.match(denied.setup.stderr, /registration_denied/);
  assert.match(denied.setup.stderr, /its (Managed )?Tunnel URL is not reachable yet/);
  assert.equal(denied.config.connection_mode, undefined);
  assert.equal(denied.config.managed_tunnel_enabled, false);
  assert.equal(denied.config.managed_tunnel_status, "denied");
  assert.equal(denied.config.managed_endpoint, null);
  assert.equal(denied.config.direct_host_url, undefined);
  assert.equal(denied.config.default_browse_path, denied.browseRoot);
  assert.equal(denied.identity.cloud_registration_state, "denied");
  assert.equal(
    denied.requests.filter((entry) => entry.kind === "register").length,
    1
  );
  assert.equal(
    denied.requests.filter((entry) => entry.kind === "route_allocate").length,
    0
  );

  assert.deepEqual(
    deriveManagedTunnelRuntimeStatus({
      enabled: false,
      persistedStatus: "denied",
    }),
    {
      status: "denied",
      reason: "cloud_registration_denied",
      detail:
        "Managed registration was denied. This Host's Tunnel URL is not reachable until registration succeeds.",
      endpoint: null,
      persisted_status: "denied",
    }
  );

  const preferences = readFileSync(
    join(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );
  assert.ok(
    preferences.includes("managedStatus === 'denied'"),
    "Host Preferences payload must preserve denied status"
  );
  assert.ok(
    preferences.includes("? 'Denied'"),
    "Host Preferences must render denied status"
  );
  assert.ok(
    preferences.includes("Managed registration was denied. This Host's Tunnel URL is not reachable until registration succeeds."),
    "Host Preferences must explain denied status"
  );

  console.log(
    JSON.stringify(
      {
        schema_version: "oysterun.p124.c4.managed_pending_denied.v1",
        verdict: "PASS",
        pending: {
          registration_request_id:
            pending.requests.find((entry) => entry.kind === "register")
              ?.registration_request_id,
          managed_tunnel_status: pending.config.managed_tunnel_status,
          managed_endpoint: pending.config.managed_endpoint,
          service_hook_calls: pending.serviceCalls,
        },
        denied: {
          registration_request_id:
            denied.requests.find((entry) => entry.kind === "register")
              ?.registration_request_id,
          managed_tunnel_status: denied.config.managed_tunnel_status,
          managed_endpoint: denied.config.managed_endpoint,
          cloud_registration_state: denied.identity.cloud_registration_state,
          service_hook_calls: denied.serviceCalls,
        },
        cleanup: {
          pending_config_removed_after_assertions: true,
          denied_config_removed_after_assertions: true,
        },
      },
      null,
      2
    )
  );
} finally {
  rmSync(pending.configDir, { recursive: true, force: true });
  rmSync(denied.configDir, { recursive: true, force: true });
}
