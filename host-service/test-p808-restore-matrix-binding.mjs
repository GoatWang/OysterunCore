// P808 regression: restoring a desired-open Session (manual POST /sessions/restore-previous
// or boot/restart restore) must materialize its Route C Matrix room binding before
// /sessions/previews reads it, while preserving any existing binding without duplication.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p808-restore-binding-"));
const configDir = join(root, "config");
const browseRoot = join(root, "agents");
const noBindingFolder = join(browseRoot, "no-binding-project");
const existingBindingFolder = join(browseRoot, "existing-binding-project");
const password = "p808-restore-binding-pass";
mkdirSync(noBindingFolder, { recursive: true });
mkdirSync(existingBindingFolder, { recursive: true });

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p808=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p808=${Date.now()}`
);
const { hostStoragePath } = await import(`./storage-layout.mjs?p808=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  debug_fixture_provider_enabled: true,
  restore_previous_sessions_after_restart: false,
  device_id: "p808-restore-binding-host",
  device_token: "p808-boundary-credential",
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

const reservePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });

const waitFor = async (label, read, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ""}`);
};

const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
let host = null;
let cookie = "";

async function request(pathname, { method = "GET", body } = {}) {
  const headers = { Origin: base };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, body: parsed, text };
}

async function startHost() {
  const logs = [];
  const child = spawn(process.execPath, [join(here, "server.mjs")], {
    cwd: here,
    env: {
      ...process.env,
      HOME: root,
      OYSTERUN_PORT: String(port),
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_STACK_NAME: "p808-restore-binding",
      OYSTERUN_BOUNDARY_TEST: "1",
      OYSTERUN_REPO_ROOT: join(here, ".."),
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix", "homeserver.db"),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(root, "matrix", "media"),
      OYSTERUN_DISABLE_MANAGED_TUNNEL: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => logs.push(d.toString()));
  child.stderr.on("data", (d) => logs.push(d.toString()));
  host = { child, logs };
  await waitFor("host /health", async () => {
    const r = await fetch(`${base}/health`);
    return r.status === 200;
  });
  const login = await request("/auth/login", { method: "POST", body: { password } });
  assert.equal(login.status, 200, "dashboard login must succeed");
  cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  assert.ok(cookie, "auth cookie required");
}

async function stopHost() {
  if (!host?.child) return;
  const child = host.child;
  host = null;
  if (child.exitCode === null && !child.killed) {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
        resolve();
      }, 5000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

function readBindings() {
  const bindingsPath = hostStoragePath(configDir, "routec-matrix-bindings.json");
  const raw = JSON.parse(readFileSync(bindingsPath, "utf-8"));
  if (Array.isArray(raw)) return raw;
  return raw && typeof raw === "object" ? Object.values(raw) : [];
}

test("P808 restore materializes missing Route C Matrix binding and preserves existing binding without duplication", async (t) => {
  t.after(async () => {
    await stopHost();
    rmSync(root, { recursive: true, force: true });
  });

  try {
    await startHost();

    // 1. Create a real Session first so it has an existing Matrix binding.
    const started = await request("/session/start", {
      method: "POST",
      body: {
        agent_id: "existing-binding-project",
        session_name: "existing-binding-session",
        agent_folder: existingBindingFolder,
        provider: "debug-fixture",
        model: "0.5s",
        permission_mode: "default",
      },
    });
    assert.equal(started.status, 200, `start session failed: ${started.text}`);
    const existingId = started.body.session_id || started.body.session?.session_id;
    assert.ok(existingId, "existing session id required");

    const bindingsBefore = readBindings();
    const existingBindingBefore = bindingsBefore.find((b) => b.host_session_id === existingId);
    assert.ok(existingBindingBefore?.matrix_room_id, "started session must have an initial Matrix binding");

    // 2. Seed a desired-open Session with NO pre-existing Matrix binding alongside the existing one.
    const noBindingId = "p808-no-binding-session";
    assert.equal(
      bindingsBefore.some((b) => b.host_session_id === noBindingId),
      false,
      "seeded session must start without any Matrix binding"
    );

    const desiredPath = hostStoragePath(configDir, "desired-open-sessions.json");
    const desiredNow = JSON.parse(readFileSync(desiredPath, "utf-8"));
    const nowIso = new Date().toISOString();
    desiredNow.sessions.push({
      session_id: noBindingId,
      session_name: "p808-no-binding-session",
      agent_id: "no-binding-project",
      agent_folder: noBindingFolder,
      provider: "debug-fixture",
      model: "0.5s",
      permission_mode: "default",
      started_at: nowIso,
      last_active_at: nowIso,
    });
    writeFileSync(desiredPath, JSON.stringify(desiredNow, null, 2) + "\n", { mode: 0o600 });

    // 3. Manual P808 single-session restore of the session that had NO Matrix binding.
    const restoreNoBinding = await request("/sessions/restore-previous", {
      method: "POST",
      body: { session_ids: [noBindingId] },
    });
    assert.equal(restoreNoBinding.status, 200, `manual restore failed: ${restoreNoBinding.text}`);
    assert.equal(restoreNoBinding.body.restore?.result?.failed?.length ?? 0, 0, "manual restore must have 0 failures");

    // 4. Immediately call /sessions/previews?include_session_switcher=1&unread_scope=live -> must be HTTP 200!
    const previewsAfterManual = await request("/sessions/previews?include_session_switcher=1&unread_scope=live");
    assert.equal(
      previewsAfterManual.status,
      200,
      `/sessions/previews must return 200 after manual restore (got ${previewsAfterManual.status}: ${previewsAfterManual.text})`
    );
    assert.equal(previewsAfterManual.body?.status, "session_list_previews");
    const previewRows = Array.isArray(previewsAfterManual.body?.previews)
      ? previewsAfterManual.body.previews
      : Object.values(previewsAfterManual.body?.previews || {});
    assert.equal(
      previewRows.some((p) => (p?.session_id || p?.sessionId) === noBindingId),
      true,
      `restored no-binding session must appear in /sessions/previews (${JSON.stringify(previewRows.map((p) => p?.session_id || p?.sessionId))})`
    );

    const bindingsAfterManual = readBindings();
    const materialized = bindingsAfterManual.filter((b) => b.host_session_id === noBindingId);
    assert.equal(materialized.length, 1, "exactly one Matrix binding must be materialized for restored session");
    assert.ok(materialized[0].matrix_room_id, "materialized binding must have matrix_room_id");

    // 5. Stop Host, enable boot restore, and restart to verify boot restore path preserves existing bindings without duplication.
    await stopHost();
    const hostCfgPath = hostStoragePath(configDir, "config.json");
    const hostCfg = JSON.parse(readFileSync(hostCfgPath, "utf-8"));
    hostCfg.restore_previous_sessions_after_restart = true;
    writeFileSync(hostCfgPath, JSON.stringify(hostCfg, null, 2) + "\n", { mode: 0o600 });

    await startHost();
    await waitFor("boot restore completes", async () => {
      const prefs = await request("/dev/preferences");
      const r = prefs.body?.desired_open_restore;
      return r && r.running === false && r.completed_at ? r : null;
    });

    const previewsAfterBoot = await request("/sessions/previews?include_session_switcher=1&unread_scope=live");
    assert.equal(
      previewsAfterBoot.status,
      200,
      `/sessions/previews must return 200 after boot restore (got ${previewsAfterBoot.status}: ${previewsAfterBoot.text})`
    );

    const bindingsAfterBoot = readBindings();
    const existingBindingsAfter = bindingsAfterBoot.filter((b) => b.host_session_id === existingId);
    assert.equal(existingBindingsAfter.length, 1, "existing Matrix binding must not be duplicated on restore");
    assert.equal(
      existingBindingsAfter[0].matrix_room_id,
      existingBindingBefore.matrix_room_id,
      "existing Matrix room ID must be preserved across restore"
    );
    const noBindingAfter = bindingsAfterBoot.filter((b) => b.host_session_id === noBindingId);
    assert.equal(noBindingAfter.length, 1, "materialized Matrix binding must not be duplicated on subsequent boot restore");
    assert.equal(
      noBindingAfter[0].matrix_room_id,
      materialized[0].matrix_room_id,
      "materialized Matrix room ID must be preserved on subsequent boot restore"
    );
  } catch (error) {
    error.message = `${error.message}\nHost logs:\n${(host?.logs || []).join("").slice(-4000)}`;
    throw error;
  }
});
