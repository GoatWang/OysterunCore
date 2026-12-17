// HP40/AT01/AT03: a symlinked Host storage file is rejected through the existing
// request and start error flows, names the root-relative path, never follows
// the link or falls back, and does not terminate the running Host.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
// Inherited Session/Host variables must never select another Host's files.
for (const key of Object.keys(process.env)) if (key.startsWith("OYSTERUN_")) delete process.env[key];
const root = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p299-path-rejection-")));
const configDir = join(root, "host");
const jsonStoragePath = join(root, "matrix", "homeserver.db");
const browseRoot = join(root, "agents");
mkdirSync(browseRoot, { recursive: true });
mkdirSync(dirname(jsonStoragePath), { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = jsonStoragePath;

const { writeConfig } = await import(`./config.mjs?p299r=${Date.now()}`);
const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const { resolveHostStorage, HOST_STORAGE_PATH_REJECTED } = await import("./storage-layout.mjs");
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword("p299-rejection-password"),
  default_browse_path: browseRoot,
  device_id: "p299-rejection-host",
  device_token: "p299-rejection-device-token",
  cloud_registration_state: "registered",
});
assert.equal(resolveHostStorage(configDir).version, 2);
const credential = join(configDir, "credentials/dashboard.json");
assert.ok(lstatSync(credential).isFile());

// Unit: the layout names the rejected path relative to the Host root.
const outside = join(root, "outside-dashboard.json");
const redirect = () => {
  copyFileSync(credential, outside);
  renameSync(credential, `${credential}.regular`);
  symlinkSync(outside, credential);
};
redirect();
assert.throws(
  () => resolveHostStorage(configDir).path("credentials/dashboard.json"),
  (error) =>
    error.code === HOST_STORAGE_PATH_REJECTED &&
    error.storage_path === "credentials/dashboard.json" &&
    /unsupported type: credentials\/dashboard\.json$/.test(error.message)
);
const outsideBytes = readFileSync(outside);
rmSync(credential);
renameSync(`${credential}.regular`, credential);

// Start flow: the canonical config sync reports the path without a stack trace.
redirect();
const sync = spawnSync(process.execPath, ["tool_scripts/sync_host_stack_config.mjs"], {
  cwd: repoRoot,
  env: { ...process.env, HOME: root, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: "18797" },
  encoding: "utf8",
});
assert.equal(sync.status, 1, sync.stderr);
assert.match(sync.stderr, /\[oysterun-service\] error: Oysterun cannot use its Host storage\. Host storage path has an unsupported type: credentials\/dashboard\.json\./);
assert.doesNotMatch(sync.stderr, /\n\s+at /, "no stack trace in the start flow");
assert.ok(lstatSync(credential).isSymbolicLink(), "rejection must not replace the link");
assert.deepEqual(readFileSync(outside), outsideBytes, "rejection must not write through the link");
rmSync(credential);
renameSync(`${credential}.regular`, credential);

// Running Host: requests after the redirect return a readable 503 and the Host stays up.
async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}
const port = await reservePort();
const childEnv = { ...process.env };
Object.assign(childEnv, {
  HOME: root,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: jsonStoragePath,
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: repoRoot,
});
const logs = [];
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: join(repoRoot, "host-service"),
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
const login = () =>
  fetch(`http://127.0.0.1:${port}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "p299-rejection-password" }),
  });
try {
  const deadline = Date.now() + 20_000;
  let ready = false;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) { ready = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(ready, true, logs.join(""));
  assert.equal((await login()).status, 200, "baseline login works");

  redirect();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await login();
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.code, "host_storage_path_rejected");
    assert.equal(body.storage_path, "credentials/dashboard.json");
    assert.match(body.error, /unsupported type: credentials\/dashboard\.json/);
    assert.doesNotMatch(JSON.stringify(body), /p299-rejection|scrypt|\$/);
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(child.exitCode, null, `Host must keep running:\n${logs.join("")}`);
  assert.doesNotMatch(logs.join(""), /Fatal runtime/);
  assert.ok(lstatSync(credential).isSymbolicLink());
  assert.deepEqual(readFileSync(outside), outsideBytes);

  rmSync(credential);
  renameSync(`${credential}.regular`, credential);
  assert.equal((await login()).status, 200, "restored regular file works without restart");
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once("exit", resolve)));
  rmSync(root, { recursive: true, force: true });
}
assert.equal(existsSync(root), false);
console.log("p299 storage path rejection: start flow and running Host report the named path without crashing");
