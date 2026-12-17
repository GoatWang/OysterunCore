// P369: `oysterun uninstall --confirm DELETE` retires the Host's Cloud
// registration through the unified self-retirement plan/confirm with the
// Host's own credential, before the service stops and the credential is
// deleted. --dry-run lists it without calling Cloud; --keep-config (also the
// install.sh --reinstall path) never retires; an unreachable or rejecting
// Cloud (including the Cloud before the P369 deploy) does not stop the
// uninstall and the result says the registration was not retired and why; an
// already retired identity is done.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { spawn } from "node:child_process";
import { constants, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { retireHostCloudRegistration } from "./cloud-self-retirement.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const authorized = process.env.P231_FIXTURE_ROOT;
assert.ok(authorized && resolve(authorized) === resolve(process.env.TMPDIR), "explicit private fixture root/TMPDIR binding required");
const base = mkdtempSync(join(authorized, "p369-uninstall-"));
after(() => rmSync(base, { recursive: true, force: true }));

const toolchain = join(base, "toolchain");
mkdirSync(join(toolchain, "bin"), { recursive: true });
mkdirSync(join(toolchain, "lib/node_modules/npm/bin"), { recursive: true });
const node = join(toolchain, "bin/node");
copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
const nodeLibrary = join(dirname(process.execPath), "../lib/libnode.127.dylib");
if (process.platform === "darwin" && existsSync(nodeLibrary)) symlinkSync(nodeLibrary, join(toolchain, "lib/libnode.127.dylib"));
// Synthetic npm boundary (same contract as test-p231-cli-boundary.mjs).
writeFileSync(join(toolchain, "lib/node_modules/npm/bin/npm-cli.js"), `const fs=require('fs'),p=require('path');
const a=process.argv.slice(2);if(a[0]==='--version'){console.log('10.9.7');process.exit(0)}
const prefix=a[a.indexOf('--prefix')+1];if(!prefix||!prefix.startsWith(${JSON.stringify(base + "/")}))throw Error('private prefix guard');
if(a[0]==='root'){console.log(p.join(prefix,'lib/node_modules'));process.exit(0)}
if(a[0]!=='uninstall'||a.at(-1)!=='oysterun')throw Error('unexpected synthetic npm operation');
fs.appendFileSync(process.env.P369_LEDGER,'npm:uninstall\\n');
fs.rmSync(p.join(prefix,'lib/node_modules/oysterun'),{recursive:true});fs.unlinkSync(p.join(prefix,'bin/oysterun'));
`);

const HOST_ID = "11111111-2222-4333-8444-555555555369";
const ROUTE = { route_id: "route-p369", managed_endpoint: "https://h-abcdefghijklmnop.tunnel.oysterun.com" };

// Fake Cloud. mode: unified (P369 Cloud), pre_deploy (current Beta Cloud:
// the unified request lacks task_ref -> FastAPI 422), already (confirm says
// already_deprovisioned), direct (no route).
async function fakeCloud(ledger, mode) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const url = new URL(req.url, "http://cloud");
      requests.push({ method: req.method, path: url.pathname, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      appendFileSync(ledger, `cloud:${req.method} ${url.pathname}\n`);
      const json = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (url.pathname === "/api/connectivity/host/route") {
        return mode === "direct" ? json(404, { detail: "route_not_found" }) : json(200, ROUTE);
      }
      if (url.pathname === "/api/deprovision/self/plan") {
        if (mode === "pre_deploy") {
          return json(422, { detail: [{ type: "missing", loc: ["body", "task_ref"], msg: "Field required" }] });
        }
        const route = mode === "direct" ? null : ROUTE;
        return json(200, {
          schema_version: "oysterun.host_deprovision_plan.v2",
          plan_id: "plan-p369",
          cloud_authority: "prod",
          host_id: HOST_ID,
          route_id: route ? route.route_id : null,
          managed_hostname: route ? new URL(route.managed_endpoint).hostname : null,
          task_ref: null,
          resource_kind: null,
          provider_vm_id: null,
          actor_kind: "self",
          binding_digest: "d".repeat(64),
          confirmation_token: "t".repeat(43),
          expires_at: "2026-10-24T12:00:00",
        });
      }
      if (url.pathname === "/api/deprovision/self/confirm") {
        const plan = requests.at(-1).body;
        return json(200, {
          schema_version: "oysterun.host_deprovision_result.v2",
          status: mode === "already" ? "already_deprovisioned" : "deprovisioned",
          cloud_authority: "prod",
          host_id: plan.host_id,
          route_id: plan.route_id,
          managed_hostname: plan.managed_hostname,
          task_ref: null,
          resource_kind: null,
          provider_vm_id: null,
          binding_digest: plan.binding_digest,
          deprovisioned_at: "2026-10-24T11:00:00",
        });
      }
      return json(404, { detail: "not_found" });
    });
  });
  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

let serial = 0;
function fixture({ identity = "registered" } = {}) {
  const root = join(base, String(++serial));
  const prefix = join(root, "prefix");
  const pkg = join(prefix, "lib/node_modules/oysterun");
  for (const dir of ["bin", "host-service/cli", "tool_scripts"]) mkdirSync(join(pkg, dir), { recursive: true });
  mkdirSync(join(prefix, "bin"), { recursive: true });
  copyFileSync(join(repo, "bin/oysterun.mjs"), join(pkg, "bin/oysterun.mjs"));
  for (const name of ["complete-cli-uninstall.mjs", "cloud-self-retirement.mjs", "node-npm-runtime-identity.mjs", "atomic-file.mjs", "storage-layout.mjs", "host-runtime-diagnostics.mjs", "setup-cli-args.mjs", "host-port-resolution.mjs", "host-process-identity.mjs", "installer-reinstall-bindings.mjs", "routec-matrix-storage-paths.mjs", "agy-background-work.mjs"]) {
    copyFileSync(join(repo, "host-service", name), join(pkg, "host-service", name));
  }
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "oysterun", version: "1.6.0-p369.20261024.1", type: "module", bin: { oysterun: "bin/oysterun.mjs" } }));
  symlinkSync("../lib/node_modules/oysterun/bin/oysterun.mjs", join(prefix, "bin/oysterun"));
  const config = join(root, "config/production");
  const data = join(root, "agent-data");
  mkdirSync(config, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(config, "config.json"), JSON.stringify({ port: 12369, default_browse_path: data, managed_endpoint: ROUTE.managed_endpoint }));
  const identities = {
    registered: { host_id: HOST_ID, host_credential: "host-credential-p369", cloud_registration_state: "registered" },
    retired: { host_id: HOST_ID, cloud_registration_state: "deprovisioned" },
    none: {},
  };
  writeFileSync(join(root, "identity.json"), JSON.stringify(identities[identity]));
  const ledger = join(root, "ledger");
  // Host config stub: Cloud identity and URL come from the fixture; marking the
  // identity retired is written to the ledger.
  writeFileSync(join(pkg, "host-service/config.mjs"), `import fs from 'node:fs';import {hostStoragePath} from './storage-layout.mjs';
export function getConfigDir(){return process.env.OYSTERUN_CONFIG_DIR}
export function getConfigPath(){return hostStoragePath(getConfigDir(),'config.json')}
export function readRawConfigSource(){return JSON.parse(fs.readFileSync(getConfigPath()))}
export function readConfig(){return readRawConfigSource()}
export function readDashboardCredentials(){return {}}
export function readDebugConfig(){return {}}
export function readCloudIdentity(){return JSON.parse(fs.readFileSync(${JSON.stringify(join(root, "identity.json"))}))}
export function resolveCloudBackendStage(){return 'prod'}
export function resolveCloudBackendUrl(){return process.env.P369_CLOUD_URL}
export function buildCloudApiUrl(base,path){return base+path}
export function markCloudIdentityDeprovisioned({expectedHostId}){fs.appendFileSync(process.env.P369_LEDGER,'identity:deprovisioned '+expectedHostId+'\\n')}`);
  writeFileSync(join(pkg, "host-service/cli/product-cli.mjs"), 'export const PRODUCT_CLI_MODULES=new Set();export function runProductCli(){throw Error("No product API fixture")};');
  writeFileSync(join(pkg, "tool_scripts/oysterun_service_common.sh"), `configure_stack_runtime(){
 case "$STACK_NAME" in production) CONFIG_DIR=${JSON.stringify(config)};; *) echo unsupported >&2;return 1;; esac
 HOST_LABEL="fixture.$STACK_NAME";HOST_PORT=12369;HOST_PID_FILE="$CONFIG_DIR/private.pid";HOST_ORIGIN_FILE="$CONFIG_DIR/private.origin";
}
is_macos(){ return 1; }
listener_pids_for_port(){ :; }
`);
  writeFileSync(join(pkg, "tool_scripts/oysterun_release_service.sh"), `#!/bin/bash
set -eu
[[ "$1" == uninstall ]] || exit 91
printf 'service:%s\\n' "$*" >> "$P369_LEDGER"
`);
  chmodSync(join(pkg, "tool_scripts/oysterun_release_service.sh"), 0o755);
  const env = Object.fromEntries(["HOME", "USER", "LOGNAME", "PATH", "TMPDIR"].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  Object.assign(env, { OYSTERUN_CONFIG_DIR: config, OYSTERUN_RELEASE_STACK: "production", OYSTERUN_STACK: "production", P369_LEDGER: ledger, P369_CLOUD_URL: "http://127.0.0.1:9" });
  return {
    root, pkg, config, data, ledger,
    async withCloud(mode) {
      const cloud = await fakeCloud(ledger, mode);
      env.P369_CLOUD_URL = cloud.url;
      return cloud;
    },
    run(args) {
      return new Promise((resolvePromise) => {
        const child = spawn(node, [join(pkg, "bin/oysterun.mjs"), ...args], { env, cwd: root });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("close", (status) => resolvePromise({ status, stdout, stderr }));
      });
    },
    calls() {
      return existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n") : [];
    },
  };
}

const UNINSTALLED = ["service:uninstall --stack production", "npm:uninstall"];

test("complete uninstall retires the registration with the unified request before the service stops", async () => {
  const f = fixture();
  const cloud = await f.withCloud("unified");
  const result = await f.run(["uninstall", "--confirm", "DELETE"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(f.calls(), [
    "cloud:GET /api/connectivity/host/route",
    "cloud:POST /api/deprovision/self/plan",
    "cloud:POST /api/deprovision/self/confirm",
    `identity:deprovisioned ${HOST_ID}`,
    ...UNINSTALLED,
  ]);
  for (const request of cloud.requests) assert.equal(request.auth, "Bearer host-credential-p369");
  assert.deepEqual(cloud.requests[1].body, {
    expected_route_id: ROUTE.route_id,
    expected_managed_hostname: "h-abcdefghijklmnop.tunnel.oysterun.com",
  }, "the unified request carries no task, resource kind or provider identity");
  assert.match(result.stdout, /Cloud registration: retire Host 11111111-2222-4333-8444-555555555369 \(Managed URL https:\/\/h-abcdefghijklmnop\.tunnel\.oysterun\.com\)/);
  assert.match(result.stdout, /Cloud registration: retired \(Host 11111111/);
  assert.match(result.stdout, /Complete uninstall succeeded: .* Cloud registration: retired/);
  assert.equal(existsSync(f.config), false);
  assert.equal(existsSync(join(f.data, "..", "agent-data")), true, "user data preserved");
});

test("a direct-only Host retires with no route binding", async () => {
  const f = fixture();
  const cloud = await f.withCloud("direct");
  const result = await f.run(["uninstall", "--confirm", "DELETE"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(cloud.requests[1].body, { expected_route_id: null, expected_managed_hostname: null });
  assert.match(result.stdout, /Cloud registration: retired/);
});

test("before the P369 Cloud deploy the uninstall completes and says the registration was not retired", async () => {
  const f = fixture();
  await f.withCloud("pre_deploy");
  const result = await f.run(["uninstall", "--confirm", "DELETE"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(f.calls(), [
    "cloud:GET /api/connectivity/host/route",
    "cloud:POST /api/deprovision/self/plan",
    ...UNINSTALLED,
  ]);
  assert.match(result.stdout, /Cloud registration not retired: Cloud rejected the request \(HTTP 422\)/);
  assert.match(result.stdout, /Complete uninstall succeeded: .* Cloud registration not retired: Cloud rejected the request \(HTTP 422\)/);
  assert.equal(existsSync(f.config), false);
});

test("an unreachable Cloud does not stop the uninstall and the reason is reported", async () => {
  const f = fixture();
  const result = await f.run(["uninstall", "--confirm", "DELETE"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(f.calls(), UNINSTALLED);
  assert.match(result.stdout, /Cloud registration not retired: Cloud could not be reached/);
});

test("--dry-run lists the retirement and calls no Cloud; --keep-config and the reinstall path never retire", async () => {
  const dry = fixture();
  const dryCloud = await dry.withCloud("unified");
  const plan = await dry.run(["uninstall", "--confirm", "DELETE", "--dry-run"]);
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  assert.match(plan.stdout, /Cloud registration: retire Host 11111111-2222-4333-8444-555555555369 \(Managed URL https:\/\/h-abcdefghijklmnop\.tunnel\.oysterun\.com\)/);
  assert.match(plan.stdout, /Dry run complete: no Cloud, service, config or CLI changes were made/);
  assert.deepEqual(dryCloud.requests, []);
  assert.deepEqual(dry.calls(), []);
  assert.equal(existsSync(dry.config), true);

  const installSource = readFileSync(join(repo, "static/site_source/downloads/install.sh"), "utf8");
  const reinstallLine = installSource.split("\n").find((line) => line.includes('"$active_cli_module" uninstall --stack production --keep-config'));
  assert.ok(reinstallLine, "install.sh --reinstall uses uninstall --keep-config");
  const keep = fixture();
  const keepCloud = await keep.withCloud("unified");
  const kept = await keep.run(["uninstall", "--stack", "production", "--keep-config"]);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.deepEqual(keepCloud.requests, []);
  assert.deepEqual(keep.calls(), ["service:uninstall --stack production"]);
  assert.equal(existsSync(keep.config), true);
});

test("an identity already retired (for example by the team cleanup tool) is done without calling Cloud", async () => {
  const f = fixture({ identity: "retired" });
  const cloud = await f.withCloud("unified");
  const result = await f.run(["uninstall", "--confirm", "DELETE"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(cloud.requests, []);
  assert.deepEqual(f.calls(), UNINSTALLED);
  assert.match(result.stdout, /Cloud registration: already retired/);

  const unregistered = fixture({ identity: "none" });
  const none = await unregistered.withCloud("unified");
  const plain = await unregistered.run(["uninstall", "--confirm", "DELETE"]);
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.deepEqual(none.requests, []);
  assert.match(plain.stdout, /Cloud registration: none \(this Host was not registered\)/);
});

test("Cloud answering already_deprovisioned counts as retired, without an error", async () => {
  const f = fixture();
  await f.withCloud("already");
  const result = await f.run(["uninstall", "--confirm", "DELETE"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Cloud registration: already retired/);
  assert.equal(f.calls().includes(`identity:deprovisioned ${HOST_ID}`), true);
});

test("a plan for another Host or route is not confirmed", async () => {
  const marked = [];
  const hostConfig = {
    readCloudIdentity: () => ({ host_id: HOST_ID, host_credential: "c", cloud_registration_state: "registered" }),
    readConfig: () => ({}),
    resolveCloudBackendStage: () => "prod",
    resolveCloudBackendUrl: () => "https://cloud.invalid",
    buildCloudApiUrl: (base, path) => base + path,
    markCloudIdentityDeprovisioned: (value) => marked.push(value),
  };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(new URL(url).pathname);
    if (url.endsWith("/route")) return Response.json(ROUTE);
    return Response.json({ schema_version: "oysterun.host_deprovision_plan.v2", host_id: "another-host", route_id: ROUTE.route_id, managed_hostname: "h-abcdefghijklmnop.tunnel.oysterun.com" });
  };
  const result = await retireHostCloudRegistration({ hostConfig, fetchImpl });
  assert.equal(result.status, "not_retired");
  assert.match(result.reason, /different Host or route/);
  assert.deepEqual(calls, ["/api/connectivity/host/route", "/api/deprovision/self/plan"]);
  assert.deepEqual(marked, []);
});
