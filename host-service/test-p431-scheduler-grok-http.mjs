// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "p431-scheduler-grok-http-"));
const configDir = join(root, "host");
const agentFolder = join(root, "grok-scheduler-agent");
mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
writeFileSync(join(agentFolder, ".oysterun", "config.json"), "{}\n");

process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import("./config.mjs");
const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const { writeProviderModelParams } = await import("./provider-model-params.mjs");

const port = await new Promise((resolve) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const selected = server.address().port;
    server.close(() => resolve(selected));
  });
});
const password = "p431-isolated-test";
writeConfig({
  port,
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  managed_tunnel_enabled: false,
  default_browse_path: root,
});
writeProviderModelParams({
  provider_models: {
    xai: {
      models: [
        {
          id: "grok-4.6",
          reasoningEffortOptions: ["high"],
          defaultReasoningEffort: "high",
        },
      ],
    },
  },
});

const env = {
  ...process.env,
  OYSTERUN_PORT: String(port),
  OYSTERUN_DEFAULT_BROWSE_PATH: root,
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(here, ".."),
};
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: here,
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", (buffer) => (logs += buffer));
child.stderr.on("data", (buffer) => (logs += buffer));
const origin = `http://127.0.0.1:${port}`;

async function jsonRequest(path, method = "GET", body, token) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const setupSnapshot = (overrides = {}) => ({
  provider: "xai",
  model: "grok-4.6",
  reasoning_effort: "high",
  approval_policy: "always-approve",
  agent_folder: agentFolder,
  cwd: agentFolder,
  ...overrides,
});
const scheduleBody = (snapshot) => ({
  command_text: "P431 scheduled Grok run",
  enabled: false,
  timezone: "UTC",
  rule: { type: "daily", time: "09:00", timezone: "UTC" },
  target: {
    kind: "setup_snapshot",
    agent_id: "grok-scheduler-agent",
    setup_snapshot: snapshot,
  },
});

try {
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      if ((await fetch(`${origin}/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, logs);
  const login = await jsonRequest("/auth/login", "POST", {
    username: "admin",
    password,
  });
  assert.equal(login.status, 200);
  const token = login.body.token;

  for (const rawBody of ["", "{not-json"]) {
    const response = await fetch(`${origin}/scheduler/schedules`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: rawBody,
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "Invalid JSON body");
  }

  const wrongField = await jsonRequest(
    "/scheduler/schedules",
    "POST",
    scheduleBody(
      setupSnapshot({
        permission_mode: "bypassPermissions",
      })
    ),
    token
  );
  assert.equal(wrongField.status, 400, JSON.stringify(wrongField.body));
  assert.equal(
    wrongField.body.reason,
    "scheduler_setup_snapshot_provider_permission_field_mismatch"
  );

  const nonDefault = await jsonRequest(
    "/scheduler/schedules",
    "POST",
    scheduleBody(setupSnapshot({ approval_policy: "default" })),
    token
  );
  assert.equal(nonDefault.status, 400, JSON.stringify(nonDefault.body));
  assert.equal(nonDefault.body.reason, "scheduler_provider_permission_rejected");

  const created = await jsonRequest(
    "/scheduler/schedules",
    "POST",
    scheduleBody(setupSnapshot()),
    token
  );
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.schedule.editable_target_binding.setup_snapshot.provider, "xai");
  assert.equal(
    created.body.schedule.editable_target_binding.setup_snapshot.approval_policy,
    "always-approve"
  );
  assert.equal(
    created.body.schedule.editable_target_binding.setup_snapshot.permission_mode,
    undefined
  );

  console.log(
    "P431 HTTP PASS: invalid JSON 400; xai setup validation and fixed permission policy"
  );
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) resolve();
    else child.once("exit", resolve);
  });
  rmSync(root, { recursive: true, force: true });
}
