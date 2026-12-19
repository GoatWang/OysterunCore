// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { writeFakeCodexProvider } from "./test-fixtures/fake-codex-provider.mjs";

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OYSTERUN_|MATRIX_|SYNAPSE_|P262_)/.test(k) && !["NODE_OPTIONS", "NODE_ENV"].includes(k)));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = fileURLToPath(new URL("../bin/oysterun.mjs", import.meta.url));
const execFileAsync = promisify(execFile);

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
  routeHealthTimeoutMs = "2000",
  extraArgs = [],
}) {
  try {
    const result = await execFileAsync(
      process.execPath,
      [
        cliPath,
        "setup",
        "--enable-cloud",
        "--non-interactive",
        "--release-setup",
        "--setup-input-file",
        join(configDir, "setup-input"),
        "--backend-url",
        backendUrl,
        "--port",
        "49037",
        "--default-browse-root",
        browseRoot,
        ...extraArgs,
      ],
      {
        cwd: repoRoot,
        env: {
          ...cleanEnv,
          HOME: configDir,
          PATH: `${writeFakeCodexProvider(configDir)}:/usr/bin:/bin:/usr/sbin:/sbin`,
          OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix/db"),
          OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS: "",
          NODE_ENV: "test",
          NODE_OPTIONS: `--import=${join(configDir,"boundary.mjs")}`,
          OYSTERUN_CONFIG_DIR: configDir,
          OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT: serviceScript,
          OYSTERUN_SETUP_SERVICE_CALLS: serviceCallsPath,
          OYSTERUN_SETUP_CLOUD_REQUEST_TIMEOUT_MS: "500",
          OYSTERUN_SETUP_CLOUD_RETRY_DELAYS_MS: "0,1,1",
          OYSTERUN_SETUP_ROUTE_HEALTH_TIMEOUT_MS: routeHealthTimeoutMs,
          OYSTERUN_SETUP_ROUTE_HEALTH_POLL_MS: "10",
        },
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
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

async function runShowQr({ configDir }) {
  return execFileAsync(process.execPath, [cliPath, "show-qr"], {
    cwd: repoRoot,
    env: {
      ...cleanEnv,
      HOME: configDir,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix/db"),
      NODE_ENV: "test",
      OYSTERUN_CONFIG_DIR: configDir,
    },
    encoding: "utf8",
    maxBuffer: 2 * 1024 * 1024,
  });
}

async function readScenarioConfig(configDir, cacheKey) {
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const configModule = await import(`./config.mjs?${cacheKey}`);
  return {
    config: configModule.readConfig(),
    identity: configModule.readCloudIdentity(),
  };
}

const requests = [];
let registrationFailureRemaining = 3;
let routeFailureRemaining = 3;
let routeHealthChecks = 0;
let routeHealthMode = "recover";
const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (
    request.method === "POST" &&
    url.pathname === "/api/device/register"
  ) {
    const body = await readJson(request);
    requests.push({
      kind: "register",
      registrationRequestId: body.registration_request_id,
      registrationRequestCredential:
        body.registration_request_credential,
      connectionMode: body.connection_mode,
    });
    if (registrationFailureRemaining > 0) {
      registrationFailureRemaining -= 1;
      respondJson(response, 503, { detail: "cloud_temporarily_unavailable" });
      return;
    }
    respondJson(response, 200, {
      device_id: body.registration_request_id,
      device_token: body.registration_request_credential,
      onboarding_token: "p037-onboarding-token",
      onboarding_url: "https://api.oysterun.com/onboard/p037",
      device_signing_public_key: "p037-public-key",
      device_signing_kid: "p037-key-id",
    });
    return;
  }
  if (
    request.method === "POST" &&
    url.pathname === "/api/connectivity/host/route"
  ) {
    requests.push({
      kind: "route",
      authorization: request.headers.authorization,
    });
    if (routeFailureRemaining > 0) {
      routeFailureRemaining -= 1;
      respondJson(response, 503, { detail: "route_temporarily_unavailable" });
      return;
    }
    respondJson(response, 200, {
      route_id: "p037-route",
      route_token: "p037-route-token",
      managed_endpoint:
        "https://h-p037setupretry.tunnel.oysterun.com",
    });
    return;
  }
  if (
    request.method === "GET" &&
    url.pathname === "/api/connectivity/host/route"
  ) {
    routeHealthChecks += 1;
    requests.push({
      kind: "route_health",
      authorization: request.headers.authorization,
    });
    const healthy =
      routeHealthMode === "healthy" ||
      (routeHealthMode === "recover" && routeHealthChecks >= 2);
    respondJson(response, 200, {
      host_id: "p037-device",
      route_id: "p037-route",
      route_token: "p037-route-token",
      managed_endpoint:
        "https://h-p037setupretry.tunnel.oysterun.com",
      route_epoch: 1,
      status: healthy ? "healthy" : "connecting",
      healthy,
      connector_last_seen_at: healthy
        ? new Date().toISOString()
        : null,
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
const configDir = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p037-setup-")));
const browseRoot = join(configDir, "projects");
const serviceScript = join(configDir, "fake-release-service.sh");
const serviceCallsPath = join(configDir, "service-calls.log");
const pendingConfigDir = realpathSync(mkdtempSync(
  join(tmpdir(), "oysterun-p037-setup-pending-")
));
const pendingBrowseRoot = join(pendingConfigDir, "projects");
const directConfigDir = realpathSync(mkdtempSync(
  join(tmpdir(), "oysterun-p037-setup-direct-")
));
const directBrowseRoot = join(directConfigDir, "projects");
const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;

try {
  mkdirSync(browseRoot);
  mkdirSync(pendingBrowseRoot);
  mkdirSync(directBrowseRoot);
  for (const [dir, root] of [[configDir,browseRoot],[pendingConfigDir,pendingBrowseRoot],[directConfigDir,directBrowseRoot]]) {
    writeFileSync(join(dir,"boundary.mjs"), `import net from 'node:net';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';net.createServer=()=>{const s=new EventEmitter();s.listen=()=>queueMicrotask(()=>s.emit('listening'));s.close=cb=>cb();return s;};syncBuiltinESMExports();const real=global.fetch;global.fetch=(url,opt)=>{if(new URL(url).origin!==${JSON.stringify(backendUrl)})throw Error('external network forbidden');return real(url,opt);};`);
    writeFileSync(join(dir,"setup-input"), `display_name=P037 fixture\ndefault_browse_root=${root}\ndashboard_password=p037-setup-password\ndaily_telemetry_enabled=false\n`, {mode:0o600});
  }
  writeFileSync(
    serviceScript,
    `#!/bin/sh
set -eu
printf '%s\n' "$*" >> "$OYSTERUN_SETUP_SERVICE_CALLS"
case "\${1:-}" in
  status)
    printf '%s\n' 'loaded=no' 'pid=-' 'health=no' 'url=http://localhost:49037'
    ;;
esac
`,
    "utf8"
  );
  chmodSync(serviceScript, 0o755);

  const setupArgs = {
    configDir,
    backendUrl,
    browseRoot,
    serviceScript,
    serviceCallsPath,
  };
  const registrationFailure = await runSetup(setupArgs);
  assert.equal(registrationFailure.code, 1);
  assert.match(registrationFailure.stderr, /Cloud registration failed/);
  const first = await readScenarioConfig(configDir, "registration-failure");
  assert.equal(first.config.managed_tunnel_status, "pending");
  assert.equal(first.config.managed_tunnel_enabled, false);
  assert.equal(first.config.managed_endpoint, null);
  // P296 (1c0d71c26): connection_mode and direct_host_url are retired and no longer written.
  assert.equal(first.config.connection_mode, undefined);
  assert.equal(first.config.direct_host_url, undefined);
  assert.equal(first.config.dashboard_user, "admin");
  assert.ok(first.config.dashboard_password_hash);
  assert.equal(first.config.default_browse_path, realpathSync(browseRoot));
  assert.equal(first.identity.cloud_registration_state, "pending");

  const routeFailure = await runSetup(setupArgs);
  assert.equal(routeFailure.code, 1);
  assert.match(routeFailure.stderr, /Managed Endpoint allocation failed/);
  const second = await readScenarioConfig(configDir, "route-failure");
  assert.equal(second.config.connection_mode, undefined);
  assert.equal(second.config.managed_tunnel_status, "pending");
  assert.equal(second.config.managed_tunnel_enabled, false);
  assert.equal(second.config.managed_endpoint, null);
  assert.equal(second.config.direct_host_url, undefined);
  assert.equal(second.identity.cloud_registration_state, "registered");

  const ready = await runSetup(setupArgs);
  assert.equal(ready.code, 0, ready.stderr);
  assert.match(ready.stdout, /Managed Tunnel is ready/);
  assert.match(ready.stdout, /Managed Host login QR/);
  assert.match(ready.stdout, /Scan the JSON login QR above/);
  assert.match(
    ready.stdout,
    /Managed Endpoint: https:\/\/h-p037setupretry\.tunnel\.oysterun\.com/
  );
  assert.match(ready.stdout, /QR expires at:/);
  const third = await readScenarioConfig(configDir, "route-ready");
  assert.equal(third.config.connection_mode, undefined);
  assert.equal(third.config.managed_tunnel_status, "ready");
  assert.equal(third.config.managed_tunnel_enabled, true);
  assert.equal(
    third.config.managed_endpoint,
    "https://h-p037setupretry.tunnel.oysterun.com"
  );
  assert.equal(third.identity.device_id, second.identity.device_id);
  assert.equal(third.identity.device_token, second.identity.device_token);

  const stable = await runSetup(setupArgs);
  assert.equal(stable.code, 0, stable.stderr);
  assert.match(stable.stdout, /Reusing existing Host identity/);
  assert.match(stable.stdout, /Managed Host login QR/);
  assert.match(stable.stdout, /Scan the JSON login QR above/);

  const reshownQr = await runShowQr({ configDir });
  assert.match(reshownQr.stdout, /Managed Host login QR/);
  assert.match(
    reshownQr.stdout,
    /Managed Endpoint: https:\/\/h-p037setupretry\.tunnel\.oysterun\.com/
  );
  assert.match(reshownQr.stdout, /QR expires at:/);

  const registrationCalls = requests.filter(
    (request) => request.kind === "register"
  );
  const routeCalls = requests.filter((request) => request.kind === "route");
  const routeHealthCalls = requests.filter(
    (request) => request.kind === "route_health"
  );
  assert.equal(registrationCalls.length, 4);
  assert.ok(
    registrationCalls.every(
      (request) => request.connectionMode === undefined
    )
  );
  assert.equal(routeCalls.length, 4);
  assert.ok(routeHealthCalls.length >= 3);
  assert.ok(
    registrationCalls.every(
      (request) =>
        request.registrationRequestId ===
          registrationCalls[0].registrationRequestId &&
        request.registrationRequestCredential ===
          registrationCalls[0].registrationRequestCredential
    )
  );
  assert.equal(
    routeCalls[0].authorization,
    `Bearer ${registrationCalls[0].registrationRequestCredential}`
  );
  assert.ok(
    routeCalls.every(
      (request) => request.authorization === routeCalls[0].authorization
    )
  );
  assert.ok(
    routeHealthCalls.every(
      (request) => request.authorization === routeCalls[0].authorization
    )
  );

  const serviceCalls = readFileSync(serviceCallsPath, "utf8")
    .trim()
    .split(/\r?\n/);
  assert.ok(serviceCalls.includes("status"));
  assert.ok(serviceCalls.includes("install"));

  routeHealthMode = "never";
  const pending = await runSetup({
    ...setupArgs,
    configDir: pendingConfigDir,
    browseRoot: pendingBrowseRoot,
    routeHealthTimeoutMs: "50",
  });
  assert.equal(pending.code, 1);
  assert.match(pending.stderr, /Connector will continue retrying/);
  const pendingState = await readScenarioConfig(
    pendingConfigDir,
    "route-health-pending"
  );
  assert.equal(pendingState.config.connection_mode, undefined);
  assert.equal(pendingState.config.managed_tunnel_enabled, true);
  assert.equal(pendingState.config.managed_tunnel_status, "pending");
  assert.equal(
    pendingState.config.managed_endpoint,
    "https://h-p037setupretry.tunnel.oysterun.com"
  );
  assert.equal(pendingState.config.direct_host_url, undefined);

  routeHealthMode = "healthy";
  const beforeContinuation = requests.length;
  const continued = await runSetup({...setupArgs, configDir:pendingConfigDir, browseRoot:pendingBrowseRoot});
  assert.equal(continued.code,0,continued.stderr);
  assert.match(continued.stdout,/Managed Tunnel is ready/);
  const resumed = await readScenarioConfig(pendingConfigDir,"same-route-resumed");
  assert.deepEqual(resumed.identity,pendingState.identity);
  for (const key of ["managed_endpoint","dashboard_password_hash","daily_telemetry_enabled","daily_telemetry_consent_recorded_at","default_browse_path","port"]) assert.deepEqual(resumed.config[key],pendingState.config[key]);
  assert.equal(resumed.config.managed_tunnel_status,"ready");
  assert.equal(resumed.config.daily_telemetry_enabled,false);
  assert.ok(requests.slice(beforeContinuation).every(r=>r.kind==="route_health"));
  // P296 removed the Direct setup route: its flags refuse before any Cloud request.
  const beforeDirect = requests.length;
  const explicitDirect = await runSetup({
    ...setupArgs,
    configDir: directConfigDir,
    browseRoot: directBrowseRoot,
    extraArgs: [
      "--enable-cloud-direct",
      "--direct-host-url",
      "http://127.0.0.1:49037",
    ],
  });
  assert.equal(explicitDirect.code, 1, explicitDirect.stderr);
  assert.match(explicitDirect.stderr, /--enable-cloud-direct.*remote access uses Oysterun Managed Tunnel/);
  assert.equal(requests.length, beforeDirect);

  if(process.env.P262_RECEIPT_DIR)writeFileSync(join(process.env.P262_RECEIPT_DIR,"pending-route-receipt.json"),JSON.stringify({scope:"offline official setup HTTP client + synthetic route/native service",pending_exit:pending.code,resume_exit:continued.code,same_identity_endpoint_credential:true,new_registration_or_allocation_on_resume:false,false_consent_and_protected_inputs_preserved:true,route_id:"p037-route",continuation_requests:requests.slice(beforeContinuation).filter(r=>r.kind==="route_health").length}));
  console.log("P037 managed tunnel product setup journey: PASS");
} finally {
  await new Promise((resolve) => server.close(resolve));
  if (previousConfigDir === undefined) {
    delete process.env.OYSTERUN_CONFIG_DIR;
  } else {
    process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
  }
  rmSync(configDir, { recursive: true, force: true });
  rmSync(pendingConfigDir, { recursive: true, force: true });
  rmSync(directConfigDir, { recursive: true, force: true });
}
