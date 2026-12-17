#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_NOTIFICATION_HISTORY,
  NotificationHistoryStore,
} from "./notification-history-store.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "oysterun-p816-"));
test.after(() => {
  rmSync(root, { recursive: true, force: true });
});

function ts(seconds) {
  return new Date(Date.UTC(2026, 11, 14, 10, 0, seconds)).toISOString();
}

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitFor(label, fn, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function requestJson(baseUrl, path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

test("P816 unit: NotificationHistoryStore persists newest 20 items, deduplicates by dedupe_key, and rejects empty message", () => {
  const unitDir = join(root, "unit");
  mkdirSync(unitDir, { recursive: true });
  const store = new NotificationHistoryStore({ configDir: unitDir });

  assert.equal(MAX_NOTIFICATION_HISTORY, 20);
  assert.deepEqual(store.list(), []);

  assert.throws(
    () => store.record({ message: "   " }),
    (err) => err.status === 400 && err.code === "notification_message_required"
  );

  // Write 25 distinct notifications -> only newest 20 retained, newest first.
  for (let i = 1; i <= 25; i += 1) {
    store.record({
      message: `Notice ${i}`,
      error: i % 3 === 0,
      created_at: ts(i),
      dedupe_key: `key-${i}`,
    });
  }
  const listed = store.list();
  assert.equal(listed.length, 20);
  assert.equal(listed[0].message, "Notice 25");
  assert.equal(listed[19].message, "Notice 6");
  assert.equal(listed.find((x) => x.message === "Notice 24").tone, "error");
  assert.equal(listed.find((x) => x.message === "Notice 25").tone, "notice");

  // Rapid repeated polling with same dedupe_key updates timestamp and promotes without flooding.
  const { items: afterDedupe } = store.record({
    message: "Notice 10 updated",
    title: "Polling warning",
    error: true,
    dedupe_key: "key-10",
    created_at: ts(99),
  });
  assert.equal(afterDedupe.length, 20);
  assert.equal(afterDedupe[0].dedupe_key, "key-10");
  assert.equal(afterDedupe[0].message, "Notice 10 updated");
  assert.equal(afterDedupe[0].title, "Polling warning");
  assert.equal(afterDedupe[0].tone, "error");
  assert.equal(
    afterDedupe.filter((item) => item.dedupe_key === "key-10").length,
    1
  );

  // Fresh store instance reads persisted file from disk.
  const reloaded = new NotificationHistoryStore({ configDir: unitDir }).list();
  assert.equal(reloaded.length, 20);
  assert.equal(reloaded[0].dedupe_key, "key-10");
});

test("P816 HTTP API: GET/POST /notifications/history requires dashboard auth, persists 20 items, and deduplicates", async () => {
  const configDir = join(root, "http-host");
  const agentsDir = join(root, "http-agents");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });

  const password = "p816-test-password";
  const port = await reservePort();
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      port,
      dashboard_user: "admin",
      dashboard_password_hash: hashDashboardPassword(password),
      default_browse_path: agentsDir,
      debug_fixture_provider_enabled: true,
      device_id: "p816-boundary-test",
      device_token: "p816-boundary-test-credential",
      cloud_registration_state: "registered",
    })
  );

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))
  );
  Object.assign(env, {
    HOME: root,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.json"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: join(__dirname, ".."),
  });

  const logs = [];
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitFor("P816 test Host health", async () => (await fetch(`${baseUrl}/health`)).ok);

    // Unauthenticated rejected.
    const unauth = await requestJson(baseUrl, "/notifications/history");
    assert.equal(unauth.status, 401);

    const login = await requestJson(baseUrl, "/auth/login", {
      method: "POST",
      body: { username: "admin", password },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const token = login.body.token;

    // Initial GET returns empty list with limit 20.
    const initial = await requestJson(baseUrl, "/notifications/history", { token });
    assert.equal(initial.status, 200);
    assert.equal(initial.body.limit, 20);
    assert.deepEqual(initial.body.items, []);

    // Empty message rejected with 400.
    const bad = await requestJson(baseUrl, "/notifications/history", {
      method: "POST",
      token,
      body: { message: "" },
    });
    assert.equal(bad.status, 400);

    // Record notice and error.
    const rec1 = await requestJson(baseUrl, "/notifications/history", {
      method: "POST",
      token,
      body: {
        message: "Saved Website settings.",
        error: false,
        dedupe_key: "notice:saved-web",
        created_at: ts(10),
      },
    });
    assert.equal(rec1.status, 200);
    assert.equal(rec1.body.item.tone, "notice");

    const rec2 = await requestJson(baseUrl, "/notifications/history", {
      method: "POST",
      token,
      body: {
        message: "Telegram bot conflict detected.",
        error: true,
        dedupe_key: "error:telegram-conflict",
        created_at: ts(20),
      },
    });
    assert.equal(rec2.status, 200);
    assert.equal(rec2.body.item.tone, "error");

    // Repeated polling with same dedupe_key updates timestamp instead of duplicating.
    const rec3 = await requestJson(baseUrl, "/notifications/history", {
      method: "POST",
      token,
      body: {
        message: "Telegram bot conflict detected.",
        error: true,
        dedupe_key: "error:telegram-conflict",
        created_at: ts(30),
      },
    });
    assert.equal(rec3.status, 200);
    assert.equal(rec3.body.items.length, 2);
    assert.equal(rec3.body.items[0].created_at, ts(30));

    // GET returns newest-first persisted items.
    const after = await requestJson(baseUrl, "/notifications/history", { token });
    assert.equal(after.status, 200);
    assert.deepEqual(
      after.body.items.map((item) => [item.tone, item.message]),
      [
        ["error", "Telegram bot conflict detected."],
        ["notice", "Saved Website settings."],
      ]
    );
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
      setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 5_000).unref();
    });
    if (child.exitCode && child.exitCode !== 0) {
      throw new Error(`P816 test Host failed:\n${logs.join("")}`);
    }
  }
});
