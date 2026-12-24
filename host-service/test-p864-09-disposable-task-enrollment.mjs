// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";

async function getFreePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  return port;
}
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  TaskEnrollmentError,
  buildTaskEnrollmentConfigUpdates,
  resolveTaskEnvironmentRegistrationBinding,
} from "./task-enrollment.mjs";
import {
  getNodeNpmRuntimeIdentityPath,
  resolveNodeNpmRuntimeIdentity,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = resolve(__dirname, "..");

function runProc(cmd, args, opts = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", rejectPromise);
    child.on("close", (status) => resolvePromise({ status, stdout, stderr }));
  });
}

function readBodyJson(req) {
  return new Promise((res, rej) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const txt = Buffer.concat(chunks).toString("utf8");
        res(txt ? JSON.parse(txt) : {});
      } catch (e) {
        rej(e);
      }
    });
    req.on("error", rej);
  });
}

async function startFakeCloud() {
  const registered = new Map();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const body = req.method === "POST" ? await readBodyJson(req) : null;
    requests.push({ method: req.method, pathname: url.pathname, body });
    const json = (status, payload) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.method === "POST" && url.pathname === "/api/device/register") {
      const reqId = body.registration_request_id || `dev-${registered.size + 1}`;
      const reqCred = body.registration_request_credential || `tok_${"c".repeat(40)}`;
      const binding = {
        environment_lifecycle: body.environment_lifecycle ?? null,
        task_ref: body.task_ref ?? null,
        resource_kind: body.resource_kind ?? null,
        provider_vm_id: body.provider_vm_id ?? null,
      };
      if (registered.has(reqId)) {
        const existing = registered.get(reqId);
        if (JSON.stringify(existing.binding) !== JSON.stringify(binding)) {
          return json(409, { detail: "registration_request_environment_binding_mismatch" });
        }
        return json(200, existing.response);
      }
      const response = {
        device_id: reqId,
        host_id: reqId,
        device_token: reqCred,
        host_credential: reqCred,
        device_signing_public_key: "PUB",
        device_signing_kid: `${reqId}-v1`,
      };
      registered.set(reqId, { binding, response });
      return json(200, response);
    }
    if (req.method === "POST" && url.pathname === "/api/connectivity/host/route") {
      return json(403, { detail: "account_required_for_managed_tunnel" });
    }
    return json(404, { detail: "not_found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    registered,
    close: () => new Promise((c) => server.close(c)),
  };
}

async function makeCleanTempDir(t, prefix) {
  const base = process.platform === "darwin" ? "/private/tmp" : tmpdir();
  const dir = await mkdtemp(join(base, prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolveClose) => child.once("close", resolveClose));
  try {
    child.kill("SIGTERM");
  } catch {}
  await Promise.race([
    closed,
    new Promise((resolveTimer) =>
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        resolveTimer();
      }, 2000)
    ),
  ]);
  await closed;
}

async function writeSetupInput(taskRoot, displayName = "P864 Enrollment Host") {
  const inputPath = join(taskRoot, "setup-input.env");
  await writeFile(
    inputPath,
    `display_name=${displayName}\ndefault_browse_root=${taskRoot}\ndashboard_password=SyntheticPassword123!\ndaily_telemetry_enabled=true\n`,
    { mode: 0o600 }
  );
  return inputPath;
}

function isolatedEnv(baseDir, cfgDir, cloudOrigin, extra = {}) {
  return {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: join(baseDir, "home"),
    TMPDIR: baseDir,
    OYSTERUN_CONFIG_DIR: cfgDir,
    OYSTERUN_BACKEND_URL: cloudOrigin,
    OYSTERUN_EXPECTED_CLOUD_URL: cloudOrigin,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(cfgDir, "matrix.sqlite"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(cfgDir, "media"),
    ...extra,
  };
}

async function runDeferredRegistrationHelper(env) {
  const bindingUrl = pathToFileURL(join(CORE_ROOT, "host-service", "host-account-binding.mjs")).href;
  return await runProc(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { ensureLocalCloudDeviceRegistration } from ${JSON.stringify(bindingUrl)};
try {
  const out = await ensureLocalCloudDeviceRegistration();
  process.stdout.write(JSON.stringify({ ok: true, out }));
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, code: err.code || null, message: err.message }));
}`,
    ],
    { encoding: "utf8", env }
  );
}

test("P864 #9 unit: shared resolver handles ordinary, local_mac, provider_vm, missing, invalid, and conflicting bindings", () => {
  // 1. Ordinary user Host -> {}
  assert.deepEqual(
    resolveTaskEnvironmentRegistrationBinding({ config: { environment_lifecycle: null }, env: {} }),
    {}
  );
  assert.deepEqual(buildTaskEnrollmentConfigUpdates({}), {});

  // 2. Valid local_mac from env -> builds exact persisted update
  const macEnv = resolveTaskEnvironmentRegistrationBinding({
    config: {},
    env: {
      OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-mac",
      OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
    },
  });
  assert.deepEqual(macEnv, {
    environment_lifecycle: "disposable_task",
    task_ref: "ROUND_20261219-mac",
    resource_kind: "local_mac",
    provider_vm_id: null,
  });
  assert.deepEqual(buildTaskEnrollmentConfigUpdates(macEnv), {
    environment_lifecycle: "disposable_task",
    task_enrollment: macEnv,
  });

  // 3. Valid provider_vm from persisted config with NO env vars
  const vmPersisted = resolveTaskEnvironmentRegistrationBinding({
    config: {
      environment_lifecycle: "disposable_task",
      task_enrollment: {
        environment_lifecycle: "disposable_task",
        task_ref: "ROUND_20261219-vm",
        resource_kind: "provider_vm",
        provider_vm_id: "vm-55501",
      },
    },
    env: {},
  });
  assert.deepEqual(vmPersisted, {
    environment_lifecycle: "disposable_task",
    task_ref: "ROUND_20261219-vm",
    resource_kind: "provider_vm",
    provider_vm_id: "vm-55501",
  });

  // 4. Matching persisted + env succeeds
  assert.deepEqual(
    resolveTaskEnvironmentRegistrationBinding({
      config: { environment_lifecycle: "disposable_task", task_enrollment: vmPersisted },
      env: {
        OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-vm",
        OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "provider_vm",
        OYSTERUN_TEST_ENVIRONMENT_PROVIDER_VM_ID: "vm-55501",
      },
    }),
    vmPersisted
  );

  // 5. Fail-closed cases: missing binding, invalid resource/vm combinations, conflicts, corrupted persisted object
  assert.throws(
    () =>
      resolveTaskEnvironmentRegistrationBinding({
        config: { environment_lifecycle: "disposable_task" },
        env: {},
      }),
    (err) => err instanceof TaskEnrollmentError && err.code === "disposable_task_registration_binding_missing"
  );
  assert.throws(
    () =>
      resolveTaskEnvironmentRegistrationBinding({
        config: {
          environment_lifecycle: "disposable_task",
          task_enrollment: { environment_lifecycle: "disposable_task", task_ref: "T1", resource_kind: "provider_vm" },
        },
        env: {},
      }),
    (err) => err instanceof TaskEnrollmentError && err.code === "disposable_task_registration_binding_invalid"
  );
  assert.throws(
    () =>
      resolveTaskEnvironmentRegistrationBinding({
        config: {
          environment_lifecycle: "disposable_task",
          task_enrollment: {
            environment_lifecycle: "disposable_task",
            task_ref: "T1",
            resource_kind: "local_mac",
            provider_vm_id: "vm-forbidden",
          },
        },
        env: {},
      }),
    (err) => err instanceof TaskEnrollmentError && err.code === "disposable_task_registration_binding_invalid"
  );
  assert.throws(
    () =>
      resolveTaskEnvironmentRegistrationBinding({
        config: { environment_lifecycle: "disposable_task", task_enrollment: "corrupted" },
        env: {},
      }),
    (err) => err instanceof TaskEnrollmentError && err.code === "disposable_task_registration_binding_invalid"
  );
  assert.throws(
    () =>
      resolveTaskEnvironmentRegistrationBinding({
        config: { environment_lifecycle: null, task_enrollment: macEnv },
        env: {},
      }),
    (err) => err instanceof TaskEnrollmentError && err.code === "disposable_task_registration_binding_conflict"
  );
  assert.throws(
    () =>
      resolveTaskEnvironmentRegistrationBinding({
        config: { environment_lifecycle: "disposable_task", task_enrollment: macEnv },
        env: {
          OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-other",
          OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
        },
      }),
    (err) => err instanceof TaskEnrollmentError && err.code === "disposable_task_registration_binding_conflict"
  );
});

test("P864 #9 E2E: ordinary unpinned user setup & deferred registration remain unchanged (zero task_enrollment persisted or sent)", async (t) => {
  const cloud = await startFakeCloud();
  t.after(() => cloud.close());
  const dir = await makeCleanTempDir(t, "p864-09-ordinary-");
  const cfgDir = join(dir, "host");
  await mkdir(join(dir, "home"), { recursive: true, mode: 0o700 });
  await mkdir(cfgDir, { recursive: true, mode: 0o700 });
  const inputPath = await writeSetupInput(dir, "Ordinary User Host");
  const env = isolatedEnv(dir, cfgDir, cloud.origin);

  const setup = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", "19741", "--service-stack", "r1219-ordinary", "--setup-input-file", inputPath,
    ],
    { encoding: "utf8", env }
  );
  assert.equal(setup.status, 0, setup.stderr);
  const hostJson = JSON.parse(await readFile(join(cfgDir, "config", "host.json"), "utf8"));
  assert.equal(hostJson.environment_lifecycle, null);
  assert.equal(Object.prototype.hasOwnProperty.call(hostJson, "task_enrollment"), false);

  const deferred = await runDeferredRegistrationHelper(env);
  assert.equal(deferred.status, 0, deferred.stderr);
  const parsed = JSON.parse(deferred.stdout);
  assert.equal(parsed.ok, true, deferred.stdout);
  assert.equal(parsed.out.registered, true);
  const regReq = cloud.requests.find((r) => r.pathname === "/api/device/register");
  assert.equal(regReq.body.environment_lifecycle, undefined);
  assert.equal(regReq.body.task_ref, undefined);
  assert.equal(regReq.body.resource_kind, undefined);
  assert.equal(regReq.body.provider_vm_id, undefined);

  // Re-calling deferred registration reuses existing identity without calling Cloud again.
  const callsBeforeReuse = cloud.requests.length;
  const reuse = await runDeferredRegistrationHelper(env);
  assert.equal(reuse.status, 0, reuse.stderr);
  assert.equal(JSON.parse(reuse.stdout).out.reused, true);
  assert.equal(cloud.requests.length, callsBeforeReuse);
});

test("P864 #9 E2E: local_mac & provider_vm persist through local-first setup, writeConfig, deferred registration, crash-retry, and explicit --enable-cloud", async (t) => {
  const cloud = await startFakeCloud();
  t.after(() => cloud.close());

  // Part A: local_mac local-first setup -> writeConfig update -> crash-retry with same registration_request_id -> deferred registration with NO ambient env vars!
  const macDir = await makeCleanTempDir(t, "p864-09-mac-");
  const macCfg = join(macDir, "host");
  await mkdir(join(macDir, "home"), { recursive: true, mode: 0o700 });
  await mkdir(macCfg, { recursive: true, mode: 0o700 });
  const macInput = await writeSetupInput(macDir, "Mac Task Host");

  const macSetup = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", "19742", "--service-stack", "r1219-mac", "--setup-input-file", macInput,
    ],
    {
      encoding: "utf8",
      env: isolatedEnv(macDir, macCfg, cloud.origin, {
        OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-mac-task",
        OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
      }),
    }
  );
  assert.equal(macSetup.status, 0, macSetup.stderr);
  const macHostJson = JSON.parse(await readFile(join(macCfg, "config", "host.json"), "utf8"));
  assert.equal(macHostJson.environment_lifecycle, "disposable_task");
  assert.deepEqual(macHostJson.task_enrollment, {
    environment_lifecycle: "disposable_task",
    task_ref: "ROUND_20261219-mac-task",
    resource_kind: "local_mac",
    provider_vm_id: null,
  });

  // Simulate later config write + pre-crash pending registration_request_id recorded on Cloud with the exact disposable grant.
  const configUrl = pathToFileURL(join(CORE_ROOT, "host-service", "config.mjs")).href;
  const prepRetry = await runProc(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { writeConfig, ensureCloudRegistrationRequest } from ${JSON.stringify(configUrl)};
writeConfig({ display_name: "Mac Task Host Updated" });
const req = ensureCloudRegistrationRequest();
process.stdout.write(JSON.stringify(req));`,
    ],
    { encoding: "utf8", env: isolatedEnv(macDir, macCfg, cloud.origin) }
  );
  assert.equal(prepRetry.status, 0, prepRetry.stderr);
  const pendingReq = JSON.parse(prepRetry.stdout);

  // Confirm writeConfig preserved sticky task_enrollment!
  const afterUpdateHostJson = JSON.parse(await readFile(join(macCfg, "config", "host.json"), "utf8"));
  assert.deepEqual(afterUpdateHostJson.task_enrollment, macHostJson.task_enrollment);

  // Seed fake Cloud with attempt #1 using the same registration_request_id + exact disposable grant (simulating crash before local save).
  const seedResp = await fetch(`${cloud.origin}/api/device/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...pendingReq,
      environment_lifecycle: "disposable_task",
      task_ref: "ROUND_20261219-mac-task",
      resource_kind: "local_mac",
      provider_vm_id: null,
    }),
  });
  assert.equal(seedResp.status, 200);

  // Deferred registration retry with NO ambient test env vars MUST match exact 4-tuple and succeed (200, zero 409 mismatch)!
  const macRetry = await runDeferredRegistrationHelper(isolatedEnv(macDir, macCfg, cloud.origin));
  assert.equal(macRetry.status, 0, macRetry.stderr);
  const macRetryOut = JSON.parse(macRetry.stdout);
  assert.equal(macRetryOut.ok, true, macRetry.stdout);
  assert.equal(macRetryOut.out.registered, true);
  assert.equal(macRetryOut.out.host_id, pendingReq.registration_request_id);

  // Part B: provider_vm via local-first setup -> deferred registration with NO env vars!
  const vmDir = await makeCleanTempDir(t, "p864-09-vm-");
  const vmCfg = join(vmDir, "host");
  await mkdir(join(vmDir, "home"), { recursive: true, mode: 0o700 });
  await mkdir(vmCfg, { recursive: true, mode: 0o700 });
  const vmInput = await writeSetupInput(vmDir, "VM Task Host");

  const vmSetup = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", "19743", "--service-stack", "r1219-vm", "--setup-input-file", vmInput,
    ],
    {
      encoding: "utf8",
      env: isolatedEnv(vmDir, vmCfg, cloud.origin, {
        OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-vm-task",
        OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "provider_vm",
        OYSTERUN_TEST_ENVIRONMENT_PROVIDER_VM_ID: "do-vm-8801",
      }),
    }
  );
  assert.equal(vmSetup.status, 0, vmSetup.stderr);
  const vmDeferred = await runDeferredRegistrationHelper(isolatedEnv(vmDir, vmCfg, cloud.origin));
  assert.equal(vmDeferred.status, 0, vmDeferred.stderr);
  assert.equal(JSON.parse(vmDeferred.stdout).ok, true, vmDeferred.stdout);
  const vmRegReq = cloud.requests.filter((r) => r.pathname === "/api/device/register").at(-1);
  assert.equal(vmRegReq.body.environment_lifecycle, "disposable_task");
  assert.equal(vmRegReq.body.task_ref, "ROUND_20261219-vm-task");
  assert.equal(vmRegReq.body.resource_kind, "provider_vm");
  assert.equal(vmRegReq.body.provider_vm_id, "do-vm-8801");

  // Part C: Explicit --enable-cloud Setup also persists task_enrollment before registration (without broadening --enable-cloud behavior).
  const cloudSetupDir = await makeCleanTempDir(t, "p864-09-enable-cloud-");
  const cloudSetupCfg = join(cloudSetupDir, "host");
  await mkdir(join(cloudSetupDir, "home"), { recursive: true, mode: 0o700 });
  await mkdir(cloudSetupCfg, { recursive: true, mode: 0o700 });
  const cloudInput = await writeSetupInput(cloudSetupDir, "Explicit Cloud Task Host");
  await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation", "--enable-cloud",
      "--port", "19744", "--service-stack", "r1219-cloud", "--setup-input-file", cloudInput,
    ],
    {
      encoding: "utf8",
      env: isolatedEnv(cloudSetupDir, cloudSetupCfg, cloud.origin, {
        OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-cloud-task",
        OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "provider_vm",
        OYSTERUN_TEST_ENVIRONMENT_PROVIDER_VM_ID: "do-vm-8802",
      }),
    }
  );
  const cloudSetupHostJson = JSON.parse(await readFile(join(cloudSetupCfg, "config", "host.json"), "utf8"));
  assert.deepEqual(cloudSetupHostJson.task_enrollment, {
    environment_lifecycle: "disposable_task",
    task_ref: "ROUND_20261219-cloud-task",
    resource_kind: "provider_vm",
    provider_vm_id: "do-vm-8802",
  });
});

test("P864 #9 E2E: live server.mjs ensureHostCloudRegistration preserves persisted disposable_task binding with no env vars and fails closed on incomplete/conflicting records", async (t) => {
  const cloud = await startFakeCloud();
  t.after(() => cloud.close());

  // 1. Positive: local-first setup -> launch real server.mjs with MANAGED_TUNNEL_ENABLED=true and ZERO test env vars -> background ensureHostCloudRegistration sends exact persisted disposable_task grant!
  const okDir = await makeCleanTempDir(t, "p864-09-srv-ok-");
  const okCfg = join(okDir, "host");
  await mkdir(join(okDir, "home"), { recursive: true, mode: 0o700 });
  await mkdir(okCfg, { recursive: true, mode: 0o700 });
  const okInput = await writeSetupInput(okDir, "Server Deferred Host");
  const okPort = await getFreePort();
  const okSetup = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", String(okPort), "--service-stack", "r1219-srv-ok", "--setup-input-file", okInput,
    ],
    {
      encoding: "utf8",
      env: isolatedEnv(okDir, okCfg, cloud.origin, {
        OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-srv-task",
        OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
      }),
    }
  );
  assert.equal(okSetup.status, 0, okSetup.stderr);
  const runtimeIdentity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(okCfg, runtimeIdentity);
  const runtimeEnvFor = (cfgDir) => ({
    OYSTERUN_NODE_BIN: runtimeIdentity.node_path,
    OYSTERUN_NPM_CLI: runtimeIdentity.npm_cli_path,
    OYSTERUN_NODE_NPM_IDENTITY_PATH: getNodeNpmRuntimeIdentityPath(cfgDir),
    OYSTERUN_NODE_NPM_IDENTITY_DIGEST: runtimeIdentity.toolchain_identity_digest,
  });

  let srvOkLogs = "";
  const srvOk = spawn(process.execPath, [join(CORE_ROOT, "host-service", "server.mjs")], {
    cwd: join(CORE_ROOT, "host-service"),
    stdio: ["ignore", "pipe", "pipe"],
    env: isolatedEnv(okDir, okCfg, cloud.origin, {
      ...runtimeEnvFor(okCfg),
      OYSTERUN_PORT: String(okPort),
      OYSTERUN_MANAGED_TUNNEL_ENABLED: "true",
      OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
      OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
    }),
  });
  srvOk.stdout.on("data", (d) => { srvOkLogs += d.toString("utf8"); });
  srvOk.stderr.on("data", (d) => { srvOkLogs += d.toString("utf8"); });
  t.after(async () => {
    await stopChild(srvOk);
  });
  const deadline = Date.now() + 8000;
  let observedReg = null;
  while (Date.now() < deadline) {
    observedReg = cloud.requests.find(
      (r) => r.pathname === "/api/device/register" && r.body?.task_ref === "ROUND_20261219-srv-task"
    );
    if (observedReg) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await stopChild(srvOk);
  assert.ok(observedReg, `server.mjs ensureHostCloudRegistration must send persisted disposable_task grant. logs:\n${srvOkLogs}`);
  assert.equal(observedReg.body.environment_lifecycle, "disposable_task");
  assert.equal(observedReg.body.resource_kind, "local_mac");
  assert.equal(observedReg.body.provider_vm_id, null);

  // 2. Negative: server.mjs on disposable_task Host missing task_enrollment MUST fail closed with ZERO /api/device/register calls!
  const badDir = await makeCleanTempDir(t, "p864-09-srv-bad-");
  const badCfg = join(badDir, "host");
  await mkdir(join(badDir, "home"), { recursive: true, mode: 0o700 });
  await mkdir(badCfg, { recursive: true, mode: 0o700 });
  const badInput = await writeSetupInput(badDir, "Server Missing Binding");
  const badPort = await getFreePort();
  const badSetup = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", String(badPort), "--service-stack", "r1219-srv-bad", "--setup-input-file", badInput,
    ],
    { encoding: "utf8", env: isolatedEnv(badDir, badCfg, cloud.origin) }
  );
  assert.equal(badSetup.status, 0, badSetup.stderr);
  const badHostPath = join(badCfg, "config", "host.json");
  const badHostJson = JSON.parse(await readFile(badHostPath, "utf8"));
  badHostJson.environment_lifecycle = "disposable_task";
  await writeFile(badHostPath, `${JSON.stringify(badHostJson, null, 2)}\n`, { mode: 0o600 });
  writeNodeNpmRuntimeIdentity(badCfg, runtimeIdentity);

  const regCountBefore = cloud.requests.filter((r) => r.pathname === "/api/device/register").length;
  let srvBadLogs = "";
  const srvBad = spawn(process.execPath, [join(CORE_ROOT, "host-service", "server.mjs")], {
    cwd: join(CORE_ROOT, "host-service"),
    stdio: ["ignore", "pipe", "pipe"],
    env: isolatedEnv(badDir, badCfg, cloud.origin, {
      ...runtimeEnvFor(badCfg),
      OYSTERUN_PORT: String(badPort),
      OYSTERUN_MANAGED_TUNNEL_ENABLED: "true",
      OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST: "bootstrap.rehearsal.invalid",
      OYSTERUN_MANAGED_TUNNEL_DOMAIN: "rehearsal.invalid",
    }),
  });
  srvBad.stdout.on("data", (d) => { srvBadLogs += d.toString("utf8"); });
  srvBad.stderr.on("data", (d) => { srvBadLogs += d.toString("utf8"); });
  t.after(async () => {
    await stopChild(srvBad);
  });
  const badDeadline = Date.now() + 8000;
  while (Date.now() < badDeadline) {
    if (srvBadLogs.includes("disposable_task_registration_binding_missing")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await stopChild(srvBad);
  assert.match(srvBadLogs, /disposable_task_registration_binding_missing/);
  assert.equal(
    cloud.requests.filter((r) => r.pathname === "/api/device/register").length,
    regCountBefore,
    "server.mjs must make ZERO /api/device/register calls when disposable_task binding is missing"
  );

  // 3. Negative: conflicting ambient env vars on re-setup of disposable Host fails closed before config mutation.
  const conflictSetup = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", String(okPort), "--service-stack", "r1219-srv-ok", "--setup-input-file", okInput,
    ],
    {
      encoding: "utf8",
      env: isolatedEnv(okDir, okCfg, cloud.origin, {
        OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-conflict-other",
        OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
      }),
    }
  );
  assert.notEqual(conflictSetup.status, 0, "conflicting task_ref on re-setup must fail closed");
  assert.match(conflictSetup.stderr + conflictSetup.stdout, /disagree with persisted config task_enrollment/);
});

test("P864 #9 B1/B2/B3: existing-identity reclassification guards (E1a/E1b/E2) and legacy registered disposable re-setup (E3) with controls", async (t) => {
  const cloud = await startFakeCloud();
  t.after(() => cloud.close());

  async function seedExistingHost(name, { lifecycle = null, registered = true } = {}) {
    const dir = await makeCleanTempDir(t, `p864-09-${name}-`);
    const cfg = join(dir, "host");
    await mkdir(join(dir, "home"), { recursive: true, mode: 0o700 });
    await mkdir(cfg, { recursive: true, mode: 0o700 });
    const input = await writeSetupInput(dir, `Host ${name}`);
    const port = await getFreePort();
    const env = isolatedEnv(dir, cfg, cloud.origin);
    const init = await runProc(
      process.execPath,
      [
        join(CORE_ROOT, "host-service", "setup.mjs"),
        "--release-setup", "--non-interactive", "--defer-service-activation",
        "--port", String(port), "--service-stack", `r1219-${name}`, "--setup-input-file", input,
      ],
      { encoding: "utf8", env }
    );
    assert.equal(init.status, 0, init.stderr);
    const hostPath = join(cfg, "config", "host.json");
    if (lifecycle !== null) {
      const hj = JSON.parse(await readFile(hostPath, "utf8"));
      hj.environment_lifecycle = lifecycle;
      await writeFile(hostPath, `${JSON.stringify(hj, null, 2)}\n`, { mode: 0o600 });
    }
    const idPath = join(cfg, "credentials", "cloud_identity.json");
    if (registered) {
      await mkdir(join(cfg, "credentials"), { recursive: true, mode: 0o700 });
      await writeFile(
        idPath,
        `${JSON.stringify({
          version: 1,
          device_id: `dev-${name}`,
          host_id: `dev-${name}`,
          device_token: `tok_${"e".repeat(40)}`,
          host_credential: `tok_${"e".repeat(40)}`,
          cloud_registration_state: "registered",
          backend_url: cloud.origin,
        }, null, 2)}\n`,
        { mode: 0o600 }
      );
    }
    return { dir, cfg, input, port, hostPath, idPath, env };
  }

  // E1a (B1): Local-first re-setup on already-registered ordinary Host (null AND explicit "standard") with ambient task env MUST fail closed with zero writes & zero Cloud calls.
  for (const lifecycle of [null, "standard"]) {
    const h = await seedExistingHost(`e1a-${lifecycle ?? "null"}`, { lifecycle, registered: true });
    const beforeHostBytes = await readFile(h.hostPath, "utf8");
    const beforeIdBytes = await readFile(h.idPath, "utf8");
    const beforeReqs = cloud.requests.length;
    const altPort = await getFreePort();

    const res = await runProc(
      process.execPath,
      [
        join(CORE_ROOT, "host-service", "setup.mjs"),
        "--release-setup", "--non-interactive", "--defer-service-activation",
        "--port", String(altPort), "--service-stack", `r1219-e1a-${lifecycle ?? "null"}`, "--setup-input-file", h.input,
      ],
      {
        encoding: "utf8",
        env: {
          ...h.env,
          OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-rogue-e1a",
          OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
        },
      }
    );
    assert.notEqual(res.status, 0, `E1a (${lifecycle}) must refuse reclassification`);
    assert.match(res.stderr + res.stdout, /already-registered non-disposable Host identity/);
    assert.equal(await readFile(h.hostPath, "utf8"), beforeHostBytes, "E1a must not mutate host.json");
    assert.equal(await readFile(h.idPath, "utf8"), beforeIdBytes, "E1a must not mutate cloud_identity.json");
    assert.equal(cloud.requests.length, beforeReqs, "E1a must make zero Cloud calls");
  }

  // E1b (B1): Explicit --enable-cloud re-setup on already-registered ordinary Host with ambient task env MUST fail closed BEFORE any writeConfig, registration, or route call.
  for (const lifecycle of [null, "standard"]) {
    const h = await seedExistingHost(`e1b-${lifecycle ?? "null"}`, { lifecycle, registered: true });
    const beforeHostBytes = await readFile(h.hostPath, "utf8");
    const beforeIdBytes = await readFile(h.idPath, "utf8");
    const beforeReqs = cloud.requests.length;
    const altPort = await getFreePort();

    const res = await runProc(
      process.execPath,
      [
        join(CORE_ROOT, "host-service", "setup.mjs"),
        "--release-setup", "--non-interactive", "--defer-service-activation", "--enable-cloud",
        "--port", String(altPort), "--service-stack", `r1219-e1b-${lifecycle ?? "null"}`, "--setup-input-file", h.input,
      ],
      {
        encoding: "utf8",
        env: {
          ...h.env,
          OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-rogue-e1b",
          OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
        },
      }
    );
    assert.notEqual(res.status, 0, `E1b (${lifecycle}) must refuse reclassification`);
    assert.match(res.stderr + res.stdout, /already-registered non-disposable Host identity/);
    assert.equal(await readFile(h.hostPath, "utf8"), beforeHostBytes, "E1b must not mutate host.json");
    assert.equal(await readFile(h.idPath, "utf8"), beforeIdBytes, "E1b must not mutate cloud_identity.json");
    assert.equal(cloud.requests.length, beforeReqs, "E1b must make zero Cloud register/route calls");
  }

  // E2 (B2): writeConfig({ task_enrollment }) and writeConfig({ environment_lifecycle: "disposable_task" }) on explicit "standard" Host MUST fail closed leaving disk untouched.
  const e2 = await seedExistingHost("e2-std", { lifecycle: "standard", registered: false });
  const beforeE2Bytes = await readFile(e2.hostPath, "utf8");
  const configUrl = pathToFileURL(join(CORE_ROOT, "host-service", "config.mjs")).href;
  for (const payload of [
    { task_enrollment: { environment_lifecycle: "disposable_task", task_ref: "ROGUE-E2", resource_kind: "local_mac", provider_vm_id: null } },
    { environment_lifecycle: "disposable_task" },
  ]) {
    const r2 = await runProc(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { writeConfig } from ${JSON.stringify(configUrl)};
try {
  writeConfig(${JSON.stringify(payload)});
  process.stdout.write(JSON.stringify({ threw: false }));
} catch (err) {
  process.stdout.write(JSON.stringify({ threw: true, code: err.code || null, message: err.message }));
}`,
      ],
      { encoding: "utf8", env: e2.env }
    );
    assert.equal(r2.status, 0, r2.stderr);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.threw, true, "E2 writeConfig must throw on standard -> disposable_task");
    assert.equal(out2.code, "disposable_task_registration_binding_conflict");
    assert.equal(await readFile(e2.hostPath, "utf8"), beforeE2Bytes, "E2 must leave host.json untouched on disk");
  }

  // E3 (B3): Local-first re-setup on already-registered legacy disposable_task Host (no task_enrollment, no ambient env) SUCCEEDS, preserves lifecycle, fabricates NO task_enrollment, and makes ZERO Cloud calls.
  const e3 = await seedExistingHost("e3-legacy", { lifecycle: "disposable_task", registered: true });
  const beforeE3IdBytes = await readFile(e3.idPath, "utf8");
  const beforeE3Reqs = cloud.requests.length;
  const updatedInput = await writeSetupInput(e3.dir, "Legacy Disposable Reconfigured");
  const r3 = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--display-name", "Legacy Disposable Reconfigured",
      "--port", String(e3.port), "--service-stack", "r1219-e3-legacy", "--setup-input-file", updatedInput,
    ],
    { encoding: "utf8", env: e3.env }
  );
  assert.equal(r3.status, 0, `E3 legacy registered disposable re-setup must succeed: ${r3.stderr}`);
  const afterE3Host = JSON.parse(await readFile(e3.hostPath, "utf8"));
  assert.equal(afterE3Host.display_name, "Legacy Disposable Reconfigured");
  assert.equal(afterE3Host.environment_lifecycle, "disposable_task");
  assert.equal(Object.prototype.hasOwnProperty.call(afterE3Host, "task_enrollment"), false, "E3 must not fabricate task_enrollment");
  assert.equal(await readFile(e3.idPath, "utf8"), beforeE3IdBytes, "E3 must preserve existing cloud_identity.json");
  assert.equal(cloud.requests.length, beforeE3Reqs, "E3 must make zero Cloud registration calls");

  // E3 negative control 1: already-registered legacy disposable_task Host WITH ambient task env refuses retroactive binding fabrication.
  const beforeE3AmbHost = await readFile(e3.hostPath, "utf8");
  const r3Amb = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", String(e3.port), "--service-stack", "r1219-e3-legacy", "--setup-input-file", updatedInput,
    ],
    {
      encoding: "utf8",
      env: {
        ...e3.env,
        OYSTERUN_TEST_ENVIRONMENT_TASK_REF: "ROUND_20261219-retroactive",
        OYSTERUN_TEST_ENVIRONMENT_RESOURCE_KIND: "local_mac",
      },
    }
  );
  assert.notEqual(r3Amb.status, 0, "Retroactive ambient task env on legacy registered disposable Host must refuse");
  assert.match(r3Amb.stderr + r3Amb.stdout, /already-registered legacy disposable_task/);
  assert.equal(await readFile(e3.hostPath, "utf8"), beforeE3AmbHost);

  // E3 negative control 2: UNREGISTERED legacy disposable_task Host (registration still needed!) STILL fails closed on setup and deferred registration.
  const e3Unreg = await seedExistingHost("e3-unreg", { lifecycle: "disposable_task", registered: false });
  const beforeUnregHost = await readFile(e3Unreg.hostPath, "utf8");
  const beforeUnregReqs = cloud.requests.length;
  const r3UnregSetup = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", String(e3Unreg.port), "--service-stack", "r1219-e3-unreg", "--setup-input-file", e3Unreg.input,
    ],
    { encoding: "utf8", env: e3Unreg.env }
  );
  assert.notEqual(r3UnregSetup.status, 0, "Unregistered disposable_task Host missing task_enrollment must still refuse setup");
  assert.equal(await readFile(e3Unreg.hostPath, "utf8"), beforeUnregHost);
  const r3UnregDeferred = await runDeferredRegistrationHelper(e3Unreg.env);
  assert.equal(JSON.parse(r3UnregDeferred.stdout).ok, false);
  assert.equal(JSON.parse(r3UnregDeferred.stdout).code, "disposable_task_registration_binding_missing");
  assert.equal(cloud.requests.length, beforeUnregReqs, "Unregistered missing-binding refusal must make zero Cloud calls");

  // E3 negative control 3: DEPROVISIONED terminal legacy disposable_task Host is NOT reusable and STILL fails closed.
  const e3Deprov = await seedExistingHost("e3-deprov", { lifecycle: "disposable_task", registered: true });
  const deprovId = JSON.parse(await readFile(e3Deprov.idPath, "utf8"));
  deprovId.cloud_registration_state = "deprovisioned";
  await writeFile(e3Deprov.idPath, `${JSON.stringify(deprovId, null, 2)}\n`, { mode: 0o600 });
  const beforeDeprovHost = await readFile(e3Deprov.hostPath, "utf8");
  const r3Deprov = await runProc(
    process.execPath,
    [
      join(CORE_ROOT, "host-service", "setup.mjs"),
      "--release-setup", "--non-interactive", "--defer-service-activation",
      "--port", String(e3Deprov.port), "--service-stack", "r1219-e3-deprov", "--setup-input-file", e3Deprov.input,
    ],
    { encoding: "utf8", env: e3Deprov.env }
  );
  assert.notEqual(r3Deprov.status, 0, "Deprovisioned disposable_task Host without task_enrollment must still fail closed");
  assert.equal(await readFile(e3Deprov.hostPath, "utf8"), beforeDeprovHost);
});
