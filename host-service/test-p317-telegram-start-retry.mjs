// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TelegramBotApiAdapter } from "./telegram-adapter.mjs";
import {
  TELEGRAM_START_RETRY_DELAYS_MS,
  classifyTelegramStartFailure,
  createTelegramBridgeManager,
} from "./telegram-bridge.mjs";

const TOKEN = "1234567890:AAP317FakeTokenForTestsOnlyNotReal0";
const OTHER_TOKEN = "1234567891:AAP317OtherFakeTokenForTestsOnly00";

const networkError = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
const httpError = (status, retryAfter = null) =>
  Object.assign(new Error(`Telegram getMe failed ${status}`), {
    telegramHttpStatus: status,
    telegramRetryAfterSeconds: retryAfter,
  });

// Scripted getMe outcomes; getUpdates answers an empty poll.
class ScriptedAdapter {
  constructor(outcomes) {
    this.kind = "scripted";
    this.outcomes = outcomes;
    this.getMeCalls = 0;
  }
  async getBotIdentity() {
    this.getMeCalls += 1;
    const next = this.outcomes.length ? this.outcomes.shift() : "ok";
    if (next === "ok") return { id: "42", username: "p317_bot" };
    throw next();
  }
  async getUpdates() {
    return [];
  }
}

function harness(t, outcomes, { sessions = ["s1"], adapterFor = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "p317-telegram-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let nowMs = Date.parse("2026-10-17T03:00:00.000Z");
  const timers = [];
  const changes = [];
  const adapter = new ScriptedAdapter(outcomes);
  const byId = new Map(sessions.map((id) => [id, {
    id,
    agentId: `agent-${id}`,
    alive: true,
    cwd: root,
    telegramConfig: { enabled: true, sendToolMessages: false, botToken: TOKEN, allowedUsers: ["."] },
  }]));
  const manager = createTelegramBridgeManager({
    adapter,
    selectAdapter: adapterFor ? ({ session }) => adapterFor(session) : null,
    getSession: (id) => byId.get(id) || null,
    getBinding: (id) => ({ host_session_id: id, matrix_room_id: `!${id}:oysterun.local` }),
    commitMatrixUserMessage: async () => ({}),
    deliverMatrixUserEvent: async () => ({}),
    logger: { warn() {}, info() {}, error() {} },
    now: () => nowMs,
    setTimeoutFn: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer) => { if (timer) timer.cleared = true; },
    onStartFailureChange: (id) => changes.push(id),
  });
  // Runs the pending start retry (only the start-retry timers, by their delays).
  const retryTimers = () => timers.filter((timer) => !timer.cleared && TELEGRAM_START_RETRY_DELAYS_MS.concat([90_000]).includes(timer.ms));
  const fireRetry = async () => {
    const pending = retryTimers();
    assert.equal(pending.length, 1, "exactly one pending start retry");
    const [timer] = pending;
    timer.cleared = true;
    nowMs += timer.ms;
    timer.fn();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  const ensure = (id, reason = "session_start") => manager.ensureSession(byId.get(id), reason).catch(() => null);
  return { manager, adapter, timers, changes, byId, retryTimers, fireRetry, ensure, advance: (ms) => { nowMs += ms; } };
}

test("P317 transient start failures retry at 30 s, 1 min, 2 min, 5 min, then every 5 min", async (t) => {
  const h = harness(t, Array(7).fill(networkError));
  await h.ensure("s1");
  const delays = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    delays.push(h.retryTimers()[0].ms);
    const status = h.manager.runtimeStatus("s1").start_failure;
    assert.equal(status.reason_class, "telegram_unreachable");
    assert.equal(status.retryable, true);
    assert.equal(status.failed_retry_count, attempt);
    assert.equal(status.next_retry_number, attempt + 1);
    await h.fireRetry();
  }
  assert.deepEqual(delays, [30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
  assert.equal(h.adapter.getMeCalls, 7);
  assert.equal(h.manager.runtimeStatus("s1").listening, false);
});

test("P317 a recovered retry starts the listener, clears the failure and stops retrying", async (t) => {
  const h = harness(t, [networkError, () => httpError(502)]);
  await h.ensure("s1");
  await h.fireRetry();
  assert.equal(h.manager.runtimeStatus("s1").start_failure.reason_class, "telegram_server_error");
  await h.fireRetry();
  const status = h.manager.runtimeStatus("s1");
  assert.equal(status.status, "telegram_listener_active");
  assert.equal(status.listening, true);
  assert.equal(status.start_failure, undefined);
  assert.equal(h.retryTimers().length, 0);
  assert.equal(h.manager.listenerAlert("s1"), null);
  assert.equal(h.manager.runtimeStatus("s1").listener_count, 1);
});

test("P317 429 honours retry_after when it exceeds the scheduled interval", async (t) => {
  const h = harness(t, [() => httpError(429, 90)]);
  await h.ensure("s1");
  const status = h.manager.runtimeStatus("s1").start_failure;
  assert.equal(status.reason_class, "telegram_rate_limited");
  assert.equal(status.retry_after_seconds, 90);
  assert.equal(h.retryTimers()[0].ms, 90_000);
});

test("P317 Refresh retries at once and restarts the interval sequence", async (t) => {
  const h = harness(t, Array(4).fill(networkError));
  await h.ensure("s1");
  await h.fireRetry();
  await h.fireRetry();
  assert.equal(h.retryTimers()[0].ms, 120_000);
  const before = h.adapter.getMeCalls;
  await h.ensure("s1", "session_status_telegram_config_refresh");
  assert.equal(h.adapter.getMeCalls, before + 1, "Refresh attempts immediately");
  assert.equal(h.retryTimers().length, 1, "the earlier pending retry was replaced");
  assert.equal(h.retryTimers()[0].ms, 30_000);
  assert.equal(h.manager.runtimeStatus("s1").start_failure.failed_retry_count, 3);
});

test("P317 setting failures are not retried and remind on the first failure", async (t) => {
  for (const status of [401, 404]) {
    const h = harness(t, [() => httpError(status)]);
    await h.ensure("s1");
    const failure = h.manager.runtimeStatus("s1").start_failure;
    assert.equal(failure.reason_class, "bot_token_rejected");
    assert.equal(failure.retryable, false);
    assert.equal(failure.next_retry_at, null);
    assert.equal(h.retryTimers().length, 0);
    assert.deepEqual(Object.keys(h.manager.listenerAlert("s1")).sort(), ["outage_id", "outage_started_at", "reason_class", "retryable"]);
  }
});

test("P317 the Chat reminder is due at the 3rd failed retry, once per outage, again for a new outage", async (t) => {
  const h = harness(t, [...Array(5).fill(networkError), "ok", networkError]);
  await h.ensure("s1");
  const alerts = [h.manager.listenerAlert("s1")];
  for (let i = 0; i < 4; i += 1) {
    await h.fireRetry();
    alerts.push(h.manager.listenerAlert("s1"));
  }
  assert.deepEqual(alerts.map((alert) => alert !== null), [false, false, false, true, true]);
  assert.equal(alerts[3].outage_id, alerts[4].outage_id, "the same outage keeps one identity");
  await h.fireRetry();
  assert.equal(h.manager.runtimeStatus("s1").listening, true);
  assert.equal(h.manager.listenerAlert("s1"), null, "recovery adds no reminder");
  // A later outage: the listener is replaced after a settings change and fails again.
  h.byId.get("s1").telegramConfig = { ...h.byId.get("s1").telegramConfig, sendToolMessages: true };
  await h.ensure("s1", "session_profile_config_runtime_only");
  const next = h.manager.runtimeStatus("s1").start_failure;
  assert.notEqual(next.outage_id, alerts[3].outage_id);
  assert.equal(next.failed_retry_count, 0);
  assert.ok(h.changes.length > 0);
});

test("P317 retry stops on Session stop, Telegram disabled and a settings change", async (t) => {
  const stop = harness(t, [networkError]);
  await stop.ensure("s1");
  stop.manager.stopSession("s1", "session_exit");
  assert.equal(stop.retryTimers().length, 0);
  assert.equal(stop.manager.runtimeStatus("s1").start_failure, null);

  const disabled = harness(t, [networkError]);
  await disabled.ensure("s1");
  disabled.byId.get("s1").telegramConfig = { ...disabled.byId.get("s1").telegramConfig, enabled: false };
  await disabled.ensure("s1", "session_profile_config_runtime_only");
  assert.equal(disabled.retryTimers().length, 0);
  assert.equal(disabled.manager.runtimeStatus("s1").start_failure, null);

  const changed = harness(t, [networkError, networkError]);
  await changed.ensure("s1");
  const first = changed.manager.runtimeStatus("s1").start_failure.outage_id;
  changed.byId.get("s1").telegramConfig = { ...changed.byId.get("s1").telegramConfig, botToken: OTHER_TOKEN };
  await changed.ensure("s1", "session_profile_config_persisted");
  assert.equal(changed.retryTimers().length, 1, "only the new settings' retry remains");
  assert.notEqual(changed.manager.runtimeStatus("s1").start_failure.outage_id, first);
});

test("P317 ownership rules hold: a second Session in the folder never starts a second listener", async (t) => {
  const h = harness(t, [], { sessions: ["s1", "s2"] });
  await h.ensure("s1");
  await h.ensure("s2");
  const second = h.manager.runtimeStatus("s2");
  assert.equal(second.disabled, true);
  // P343: the folder's Telegram used by another Session is not a listener failure: no start failure, no reminder.
  assert.equal(second.disabled_reason, "agent_folder_owned_by_another_session");
  assert.equal(second.start_failure, null);
  assert.equal(h.manager.listenerAlert("s2"), null);
  assert.equal(h.retryTimers().length, 0);
  assert.equal(h.manager.runtimeStatus("s1").listener_count, 1);
});

test("P317 an external poll conflict is a setting error for the start retry", async (t) => {
  const h = harness(t, []);
  h.adapter.getUpdates = async () => { throw new Error("Conflict: terminated by other getUpdates request"); };
  await h.ensure("s1");
  const failure = h.manager.runtimeStatus("s1").start_failure;
  assert.equal(failure.reason_class, "external_poll_conflict");
  assert.equal(failure.retryable, false);
  assert.equal(h.retryTimers().length, 0);
});

test("P317 runtime status carries reason, next retry and counts but no token, chat or users", async (t) => {
  const h = harness(t, [networkError]);
  await h.ensure("s1");
  const serialized = JSON.stringify(h.manager.runtimeStatus("s1"));
  for (const secret of [TOKEN, "AAP317", "allowedUsers", "chat_id\":"]) assert.ok(!serialized.includes(secret), secret);
  const failure = h.manager.runtimeStatus("s1").start_failure;
  assert.deepEqual(Object.keys(failure).sort(), [
    "failed_retry_count", "failure_count", "http_status", "last_failed_at", "next_retry_at", "next_retry_number",
    "outage_id", "outage_started_at", "reason_class", "reminder_due", "retry_after_seconds", "retryable",
  ]);
  assert.equal(failure.next_retry_at, "2026-10-17T03:00:30.000Z");
});

test("P317 classification and the real adapter's HTTP status and retry_after", async () => {
  const response = (status, body) => ({ ok: status === 200, status, json: async () => body });
  const adapter = new TelegramBotApiAdapter({
    fetchImpl: async () => response(429, { ok: false, error_code: 429, description: "Too Many Requests: retry after 7", parameters: { retry_after: 7 } }),
  });
  const rateLimited = await adapter.getBotIdentity({ botToken: TOKEN }).catch((err) => err);
  assert.equal(rateLimited.message, "Too Many Requests: retry after 7");
  assert.deepEqual(classifyTelegramStartFailure(rateLimited), {
    reason_class: "telegram_rate_limited", retryable: true, http_status: 429, retry_after_seconds: 7,
  });
  assert.equal(classifyTelegramStartFailure(networkError()).reason_class, "telegram_unreachable");
  assert.equal(classifyTelegramStartFailure(httpError(503)).retryable, true);
  assert.equal(classifyTelegramStartFailure(httpError(401)).reason_class, "bot_token_rejected");
  assert.equal(classifyTelegramStartFailure(httpError(400)).retryable, false);
  assert.equal(classifyTelegramStartFailure(new Error("Telegram listener requires a session agent folder")).retryable, false);
});

test("P317 an incidental refresh keeps the pending retry schedule; Refresh and settings saves attempt at once", async (t) => {
  const h = harness(t, Array(4).fill(networkError));
  await h.ensure("s1");
  await h.fireRetry();
  const before = h.adapter.getMeCalls;
  const scheduled = h.retryTimers()[0];
  const result = await h.manager.ensureSession(h.byId.get("s1"), "matrix_binding_ready");
  assert.equal(result.status, "telegram_listener_retry_scheduled");
  assert.equal(h.adapter.getMeCalls, before, "no extra Telegram attempt");
  assert.equal(h.retryTimers()[0], scheduled, "the same pending retry stays");
  assert.equal(h.manager.runtimeStatus("s1").start_failure.failed_retry_count, 1);
  await h.ensure("s1", "session_profile_config_runtime_only");
  assert.equal(h.adapter.getMeCalls, before + 1, "a settings save attempts immediately");
});

test("P317 the Session collection carries the reminder input for live rows only, with no secrets", async () => {
  const { SessionCollectionService } = await import("./session-collection-service.mjs");
  let alert = null;
  const base = { agent_id: "agent-s1", session_name: "S1", tags: [], resume_supported: false };
  const service = new SessionCollectionService({
    readRows: () => [
      { ...base, kind: "running", session_id: "s1", running: true,
        telegram_listener_alert: alert && { ...alert, bot_token: TOKEN, allowed_users: ["."] } },
      { ...base, kind: "history", session_id: "s2", running: false, telegram_listener_alert: { outage_id: "x" } },
    ],
  });
  service.reconcile();
  const before = service.snapshot({ view: "all" });
  assert.equal(before.rows.find((row) => row.session_id === "s1").telegram_listener_alert, null);
  alert = { outage_id: "o1", reason_class: "telegram_unreachable", retryable: true, outage_started_at: "2026-10-17T03:00:00.000Z" };
  service.reconcile({ changeKinds: ["telegram_listener"], affectedSessionIds: ["s1"] });
  const after = service.snapshot({ view: "all" });
  assert.deepEqual(after.rows.find((row) => row.session_id === "s1").telegram_listener_alert, alert);
  assert.equal(after.rows.find((row) => row.session_id === "s2").telegram_listener_alert, null);
  assert.ok(after.revision > before.revision, "an alert change is a collection change");
  assert.ok(!JSON.stringify(after).includes(TOKEN));
});
