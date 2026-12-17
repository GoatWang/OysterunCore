// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
// P555 (B30): a fresh Linux install has no node on PATH; the oysterun launcher
// runs its own Node by absolute path. The service scripts must use that Node.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const common = join(repoRoot, "tool_scripts", "oysterun_service_common.sh");
const NO_NODE_PATH = "/usr/bin:/bin";

function tempHome(t) {
  const home = mkdtempSync(join(tmpdir(), "p555-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function resolveStack(home, env) {
  const source = `source "$1"; STACK_NAME=production; configure_stack_runtime; printf '%s\\n%s\\n' "$CONFIG_PATH" "$HOST_PORT"`;
  return spawnSync("/bin/bash", ["--noprofile", "--norc", "-eu", "-c", source, "--", common], {
    encoding: "utf8",
    cwd: repoRoot,
    env: { PATH: NO_NODE_PATH, HOME: home, ...env },
  });
}

test("P555 the precondition holds: no node on the service PATH", () => {
  const found = spawnSync("/bin/bash", ["-c", "command -v node"], { encoding: "utf8", env: { PATH: NO_NODE_PATH } });
  assert.notEqual(found.status, 0, `node unexpectedly on ${NO_NODE_PATH}: ${found.stdout}`);
});

test("P555 the service scripts resolve the stack with the launcher's Node and no node on PATH", (t) => {
  const home = tempHome(t);
  const result = resolveStack(home, { OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /node was not found/);
  const [configPath, port] = result.stdout.trim().split("\n");
  assert.ok(configPath.startsWith(join(home, ".oysterun")), configPath);
  assert.equal(port, "8802");
});

test("P555 without the launcher's Node the old error stays explicit; a broken value is reported", (t) => {
  const home = tempHome(t);
  const missing = resolveStack(home, {});
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /node was not found/);
  const broken = resolveStack(home, { OYSTERUN_BOOTSTRAP_NODE_BIN: join(home, "no-such-node") });
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /OYSTERUN_BOOTSTRAP_NODE_BIN is set but is not an executable file/);
  // An explicit OYSTERUN_NODE_BIN still wins over the launcher's Node.
  const explicit = resolveStack(home, { OYSTERUN_NODE_BIN: process.execPath, OYSTERUN_BOOTSTRAP_NODE_BIN: join(home, "no-such-node") });
  assert.equal(explicit.status, 0, explicit.stderr);
});

// The real CLI runs; only its calls to the release service script are recorded
// instead of executed, so no service on this machine is read or changed.
function runCli(t, home, args) {
  const record = join(home, "service-calls.jsonl");
  const preload = join(home, "record-service.mjs");
  writeFileSync(preload, `import cp from "node:child_process"; import { appendFileSync } from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const original = cp.spawnSync;
cp.spawnSync = (command, args = [], options = {}) => {
  if (String(command).endsWith("/tool_scripts/oysterun_release_service.sh")) {
    appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args, bootstrap: options.env?.OYSTERUN_BOOTSTRAP_NODE_BIN ?? null }) + "\\n");
    return { status: 0, stdout: "", stderr: "" };
  }
  return original(command, args, options);
};
syncBuiltinESMExports();`);
  rmSync(record, { force: true });
  const result = spawnSync(process.execPath, ["--import", preload, join(repoRoot, "bin", "oysterun.mjs"), ...args], {
    encoding: "utf8",
    cwd: home,
    env: { PATH: NO_NODE_PATH, HOME: home, OYSTERUN_CONFIG_DIR: join(home, ".oysterun") },
  });
  const calls = existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  return { result, calls };
}

test("P555 every CLI path into the service script passes the launcher's Node", async (t) => {
  const home = tempHome(t);
  // A configured Host, written by the product's own config writer.
  process.env.OYSTERUN_CONFIG_DIR = join(home, ".oysterun");
  const { writeConfig } = await import(`../host-service/config.mjs?p555=${Date.now()}`);
  const { hashDashboardPassword } = await import(`../host-service/dashboard-password.mjs?p555=${Date.now()}`);
  writeConfig({
    port: 8802,
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword("p555-test-password"),
    managed_endpoint: "https://h-p555.example.invalid",
    device_id: "p555-host",
    device_token: "p555-device-token",
    cloud_registration_state: "registered",
  });
  const cases = [
    { args: ["service:status"], service: ["status"] },
    { args: ["service:lifecycle-status"], service: ["lifecycle-status"] },
    { args: [], service: ["status"] },
    { args: ["uninstall"], service: ["uninstall"] },
  ];
  for (const { args, service } of cases) {
    const { result, calls } = runCli(t, home, args);
    assert.equal(result.status, 0, `${args.join(" ") || "(no command)"}: ${result.stderr}`);
    assert.equal(calls.length, 1, `${args.join(" ") || "(no command)"}: ${JSON.stringify(calls)}`);
    assert.deepEqual(calls[0].args.slice(0, service.length), service);
    assert.equal(calls[0].bootstrap, process.execPath, args.join(" ") || "(no command)");
  }
});
