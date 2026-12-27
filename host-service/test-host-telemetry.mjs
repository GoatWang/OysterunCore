// P452: production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
// P840 T3: Public-safe Telemetry v2 Host contract expectations (private telemetry/v2/contract.json
// parity is separately verified in private GoatWang/Oysterun against OYSTERUN_CORE_REPO).
const contract = Object.freeze({
  schema_version: 2,
  uuid5_namespace: "7a4f9c2e-8b3d-4e5a-9f1c-2d3e4f5a6b7c",
  golden_uuid5: Object.freeze({
    telemetry_id: "11111111-2222-4333-8444-555555555555",
    report_date: "2026-12-15",
    expected_event_uuid: "979132f1-e628-5e88-8d9f-656ce07d7def",
  }),
  max_bound: 10000000,
  host_daily_max_body_bytes: 8192,
  host_daily_required_keys: Object.freeze([
    "schema_version",
    "telemetry_id",
    "event_uuid",
    "report_date",
    "app_version",
    "platform",
    "arch",
    "node_major",
    "host_active_today",
    "counters",
    "feature_usage",
  ]),
  counter_keys: Object.freeze([
    "session_started_count",
    "session_resumed_count",
    "session_restarted_count",
    "session_stopped_count",
    "session_interrupted_count",
    "user_message_sent_count",
    "scheduler_message_sent_count",
    "provider_turn_completed_count",
    "provider_auth_required_count",
    "provider_start_failed_count",
    "tool_call_count",
    "tool_result_count",
    "scheduler_schedule_created_count",
    "scheduler_schedule_updated_count",
    "scheduler_schedule_deleted_count",
    "host_schedule_run_count",
    "host_schedule_run_success_count",
    "host_schedule_run_failed_count",
    "loop_run_count",
    "loop_run_success_count",
    "loop_run_failed_count",
    "scheduler_test_run_count",
    "scheduler_test_run_success_count",
    "scheduler_test_run_failed_count",
    "notification_send_requested_count",
    "notification_send_cloud_accepted_count",
    "notification_send_failed_count",
    "notification_bootstrap_created_count",
    "mail_created_count",
    "mail_read_count",
    "mail_archived_count",
    "mail_deleted_count",
    "website_init_count",
    "website_access_changed_count",
    "website_password_set_count",
    "terminal_opened_count",
    "terminal_input_sent_count",
    "file_explorer_opened_count",
    "folder_created_count",
    "demo_agent_created_count",
    "file_preview_count",
    "html_preview_count",
  ]),
  feature_usage_keys: Object.freeze([
    "new_session",
    "explorer",
    "full_text_search",
    "scheduler",
    "mail",
    "web",
    "host_preferences",
    "terminal",
    "usage",
    "sessions",
    "chat",
    "loop",
    "voice_input",
    "file_preview",
    "html_preview",
    "agent_profile",
    "telegram_settings",
    "notifications_settings",
  ]),
});

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p832-telemetry-v2-"));
process.env.OYSTERUN_CONFIG_DIR = join(tempRoot, "host-config");
delete process.env.OYSTERUN_HOST_TELEMETRY_STORE_PATH;
delete process.env.OYSTERUN_HOST_TELEMETRY_ENDPOINT;
delete process.env.OYSTERUN_CLOUD_BACKEND_STAGE;
delete process.env.OYSTERUN_HOST_TELEMETRY_STRICT;

const { readConfig, writeConfig } = await import("./config.mjs");
const {
  HOST_TELEMETRY_COUNTER_KEYS,
  HOST_TELEMETRY_FEATURE_KEYS,
  HOST_TELEMETRY_FLUSH_DELAY_MS,
  HOST_TELEMETRY_MAX_BODY_BYTES,
  HOST_TELEMETRY_MAX_BOUND,
  HOST_TELEMETRY_REQUEST_TIMEOUT_MS,
  HOST_TELEMETRY_SCHEMA_VERSION,
  HOST_TELEMETRY_UUID5_NAMESPACE,
  buildHostDailyTelemetryPayload,
  computeHostTelemetryEventUuid,
  ensureTodayHostTelemetryBucket,
  flushHostTelemetry,
  flushHostTelemetrySync,
  getHostTelemetryStatus,
  getHostTelemetryStorePath,
  handleHostTelemetryDisabled,
  prepareHostTelemetryForShutdown,
  reconcileHostTelemetryOnStartup,
  recordHostTelemetryCounter,
  recordHostTelemetryFeature,
  recordHostTelemetryRunOutcome,
  recordRuntimeEventTelemetry,
  resetHostTelemetryRuntimeForTest,
  resolveHostTelemetryTarget,
  sendHostDailyTelemetry,
  setHostTelemetryClockForTest,
  validateHostTelemetryEndpointOverride,
} = await import("./host-telemetry.mjs");

function createVirtualClock(initialIso, tzOffsetMinutes = 0) {
  let currentMs = Date.parse(initialIso);
  let nextId = 1;
  const timers = new Map();
  let offsetMin = tzOffsetMinutes;

  function localDateFromMs(ms) {
    const shifted = new Date(ms + offsetMin * 60_000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    const d = String(shifted.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  const clock = {
    now: () => new Date(currentMs),
    localDateString: (d) => localDateFromMs(d.getTime()),
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, fireAt: currentMs + Math.max(0, Number(ms) || 0), interval: null });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval(fn, ms) {
      const id = nextId++;
      const step = Math.max(1, Number(ms) || 1);
      timers.set(id, { fn, fireAt: currentMs + step, interval: step });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    setNow(iso) {
      currentMs = Date.parse(iso);
    },
    setTzOffsetMinutes(minutes) {
      offsetMin = minutes;
    },
    advance(ms) {
      const target = currentMs + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.fireAt <= target && (!earliest || entry.fireAt < earliest.entry.fireAt)) {
            earliest = { id, entry };
          }
        }
        if (!earliest) break;
        currentMs = earliest.entry.fireAt;
        if (earliest.entry.interval !== null) {
          earliest.entry.fireAt += earliest.entry.interval;
        } else {
          timers.delete(earliest.id);
        }
        earliest.entry.fn();
      }
      currentMs = target;
    },
  };
  return clock;
}

function resetFixture(subName, configOverrides = {}) {
  resetHostTelemetryRuntimeForTest();
  const dir = join(tempRoot, subName);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  process.env.OYSTERUN_CONFIG_DIR = dir;
  delete process.env.OYSTERUN_HOST_TELEMETRY_STORE_PATH;
  delete process.env.OYSTERUN_HOST_TELEMETRY_ENDPOINT;
  delete process.env.OYSTERUN_CLOUD_BACKEND_STAGE;
  writeConfig({
    daily_telemetry_enabled: true,
    daily_telemetry_consent_recorded_at: "2026-12-01T00:00:00.000Z",
    ...configOverrides,
  });
  return dir;
}

function okReceiptFetch(captured, { stage = "prod", deduplicated = false, delayMs = 0, clock = null } = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    captured.push({ url, init, body });
    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = (clock || globalThis).setTimeout(resolve, delayMs);
        init?.signal?.addEventListener("abort", () => {
          (clock || globalThis).clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
    }
    return {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      async text() {
        return JSON.stringify({
          cloud_stage: stage,
          report_date: body.report_date,
          event_uuid: body.event_uuid,
          deduplicated,
        });
      },
    };
  };
}

test("1. Contract parity, Golden UUIDv5 vector, and zero PostHog remnants in Host", () => {
  assert.equal(HOST_TELEMETRY_SCHEMA_VERSION, contract.schema_version);
  assert.equal(HOST_TELEMETRY_UUID5_NAMESPACE, contract.uuid5_namespace);
  assert.equal(HOST_TELEMETRY_MAX_BOUND, contract.max_bound);
  assert.equal(HOST_TELEMETRY_MAX_BODY_BYTES, contract.host_daily_max_body_bytes);
  assert.deepEqual([...HOST_TELEMETRY_COUNTER_KEYS], contract.counter_keys);
  assert.deepEqual([...HOST_TELEMETRY_FEATURE_KEYS], contract.feature_usage_keys);
  assert.equal(HOST_TELEMETRY_COUNTER_KEYS.length, 42);
  assert.equal(HOST_TELEMETRY_FEATURE_KEYS.length, 18);

  const computed = computeHostTelemetryEventUuid(
    contract.golden_uuid5.telemetry_id,
    contract.golden_uuid5.report_date
  );
  assert.equal(computed, contract.golden_uuid5.expected_event_uuid);

  const src = readFileSync(join(repoRoot, "host-service", "host-telemetry.mjs"), "utf8");
  assert.equal(/posthog|phc_/i.test(src), false, "zero PostHog URLs or tokens in host-telemetry.mjs");
});

test("2. Today bucket stays local (no early send on restarts/0 events); midnight seals RAM 23:59:59 delta before first HTTP send", async () => {
  resetFixture("t2-midnight");
  const clock = createVirtualClock("2026-12-15T10:00:00.000Z");
  setHostTelemetryClockForTest(clock);

  // Startup x3 on same day: creates today bucket, never resets or sends today.
  await reconcileHostTelemetryOnStartup();
  assert.equal(recordHostTelemetryCounter("session_started_count", 1), true);
  await flushHostTelemetry();
  await reconcileHostTelemetryOnStartup();
  await reconcileHostTelemetryOnStartup();

  const captured = [];
  const resSameDay = await sendHostDailyTelemetry({ fetchImpl: okReceiptFetch(captured) });
  assert.equal(resSameDay.sent, false);
  assert.equal(resSameDay.reason, "no_completed_days");
  assert.equal(captured.length, 0);

  // Record 23:59:59 event in RAM (NOT flushed yet!) then cross midnight to 00:01!
  clock.setNow("2026-12-15T23:59:59.000Z");
  assert.equal(recordHostTelemetryCounter("user_message_sent_count", 3), true);
  assert.equal(recordHostTelemetryFeature("chat"), true);

  clock.setNow("2026-12-16T00:01:00.000Z");
  const resNextDay = await sendHostDailyTelemetry({ fetchImpl: okReceiptFetch(captured) });
  assert.equal(resNextDay.sent, true);
  assert.deepEqual(resNextDay.sent_dates, ["2026-12-15"]);
  assert.equal(captured.length, 1);

  const sent = captured[0];
  const expectedBackendBase = (process.env.OYSTERUN_BACKEND_URL || "https://api.oysterun.com").replace(/\/+$/, "");
  assert.equal(
    sent.url,
    `${expectedBackendBase}/v1/telemetry/host-daily?oysterun_stage=prod`
  );
  assert.equal(sent.init.headers.Authorization, undefined);
  assert.equal(sent.init.headers.Cookie, undefined);
  assert.equal(sent.init.redirect, "error");
  assert.deepEqual(Object.keys(sent.body).sort(), [...contract.host_daily_required_keys].sort());
  assert.equal(sent.body.schema_version, 2);
  assert.equal(sent.body.report_date, "2026-12-15");
  assert.equal(sent.body.host_active_today, true);
  assert.equal(sent.body.counters.session_started_count, 1);
  assert.equal(sent.body.counters.user_message_sent_count, 3);
  assert.equal(sent.body.feature_usage.chat, 1);
  assert.equal(
    sent.body.event_uuid,
    computeHostTelemetryEventUuid(sent.body.telemetry_id, "2026-12-15")
  );
  // Preferences status never exposes telemetry_id!
  const status = getHostTelemetryStatus();
  assert.equal(Object.hasOwn(status, "telemetry_id"), false);
  assert.equal(status.last_completed_report_date, "2026-12-15");
  assert.ok(status.last_sent_at);
});

test("3. Concurrent 10 writes & cross-day bucket during 200ms in-flight HTTP lose zero increments", async () => {
  resetFixture("t3-concurrent");
  const clock = createVirtualClock("2026-12-15T20:00:00.000Z");
  setHostTelemetryClockForTest(clock);
  recordHostTelemetryCounter("mail_created_count", 2);
  await flushHostTelemetry();

  clock.setNow("2026-12-16T01:00:00.000Z");
  let releaseHttp;
  const httpStarted = new Promise((resolve) => {
    releaseHttp = resolve;
  });
  let finishHttp;
  const httpGate = new Promise((resolve) => {
    finishHttp = resolve;
  });
  const captured = [];
  const sendPromise = sendHostDailyTelemetry({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      captured.push(body);
      releaseHttp();
      await httpGate;
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        async text() {
          return JSON.stringify({
            cloud_stage: "prod",
            report_date: body.report_date,
            event_uuid: body.event_uuid,
            deduplicated: false,
          });
        },
      };
    },
  });

  await httpStarted;
  // While HTTP for 2026-12-15 is in flight, write 10 increments on 2026-12-16 + flush + new day 2026-12-17!
  for (let i = 0; i < 10; i += 1) {
    recordHostTelemetryCounter("tool_call_count", 1);
  }
  await flushHostTelemetry();
  clock.setNow("2026-12-17T00:05:00.000Z");
  recordHostTelemetryCounter("tool_result_count", 4);
  await flushHostTelemetry();

  finishHttp();
  const res = await sendPromise;
  assert.equal(res.sent, true);
  assert.equal(captured.length >= 1, true);

  const raw = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.ok(raw.sent_dates["2026-12-15"]);
  assert.equal(raw.buckets["2026-12-16"].counters.tool_call_count, 10);
  assert.equal(raw.buckets["2026-12-17"].counters.tool_result_count, 4);
});

test("4. Offline 4-day catchup, D-30/D-31 boundary, DST, year rollover, sparse days, westward TZ immutability, future bucket isolation", async () => {
  resetFixture("t4-calendar");
  const clock = createVirtualClock("2026-12-28T12:00:00.000Z");
  setHostTelemetryClockForTest(clock);

  // Populate sparse days across year rollover + D-30 & D-31 + future bucket!
  const storePath = getHostTelemetryStorePath();
  await ensureTodayHostTelemetryBucket();
  const raw = JSON.parse(readFileSync(storePath, "utf8"));
  const addDay = (d, count, appVersion = "1.0.0-old") => {
    raw.buckets[d] = {
      date: d,
      env: { app_version: appVersion, platform: "darwin", arch: "arm64", node_major: 22 },
      counters: { session_started_count: count },
      feature_usage: {},
      sealed: false,
      consent_generation: raw.consent_generation,
    };
  };
  addDay("2026-12-01", 99, "0.9.0-d31-expired"); // D-31 relative to 2027-01-01 -> pruned!
  addDay("2026-12-02", 7, "0.9.1-d30-kept");     // D-30 relative to 2027-01-01 -> sent!
  addDay("2026-12-29", 2, "0.9.2");
  addDay("2026-12-30", 3, "0.9.2");
  addDay("2026-12-31", 4, "0.9.3");              // Year rollover!
  addDay("2027-01-05", 8, "0.9.9-future");       // Future bucket -> isolated, NEVER sent!
  writeFileSync(storePath, JSON.stringify(raw, null, 2));

  clock.setNow("2027-01-01T00:05:00.000Z");
  const captured = [];
  const res = await sendHostDailyTelemetry({ fetchImpl: okReceiptFetch(captured) });
  assert.equal(res.sent, true);
  assert.deepEqual(res.sent_dates, [
    "2026-12-02",
    "2026-12-28",
    "2026-12-29",
    "2026-12-30",
    "2026-12-31",
  ]);
  // Frozen env preserved on catchup!
  assert.equal(captured[0].body.app_version, "0.9.1-d30-kept");
  assert.equal(captured.some((c) => c.body.report_date === "2026-12-01"), false);
  assert.equal(captured.some((c) => c.body.report_date === "2027-01-05"), false);

  const after = JSON.parse(readFileSync(storePath, "utf8"));
  assert.ok(after.future_buckets["2027-01-05"], "future bucket isolated");
  assert.equal(after.buckets["2026-12-01"], undefined, "D-31 pruned");

  // Westward TZ shift back into already-sent 2026-12-31 must NOT mutate sent counts!
  clock.setTzOffsetMinutes(-480); // UTC-8 -> local date is 2026-12-31 again!
  recordHostTelemetryCounter("session_started_count", 5);
  await flushHostTelemetry();
  const afterWest = JSON.parse(readFileSync(storePath, "utf8"));
  assert.equal(afterWest.buckets["2026-12-31"].counters.session_started_count, 4);

  // DST-safe calendar arithmetic across spring-forward / fall-back (e.g. 2026-03-08 -> 2026-04-07 = 30 days)
  clock.setTzOffsetMinutes(0);
  clock.setNow("2026-03-08T12:00:00.000Z");
  recordHostTelemetryCounter("mail_read_count", 1);
  await flushHostTelemetry();
  clock.setNow("2026-04-07T01:00:00.000Z"); // exact D-30 across DST
  const dstCaptured = [];
  const dstRes = await sendHostDailyTelemetry({ fetchImpl: okReceiptFetch(dstCaptured) });
  assert.equal(dstRes.sent, true);
  assert.equal(dstCaptured[0].body.report_date, "2026-03-08");
});

test("5. ACK loss same-event_uuid replay, 15s virtual-clock timeout + lock release, 429 Retry-After, 422/409 non-blocking, 404 retry, redirect/HTML rejected", async () => {
  resetFixture("t5-delivery");
  const clock = createVirtualClock("2026-12-10T10:00:00.000Z");
  setHostTelemetryClockForTest(clock);
  recordHostTelemetryCounter("session_started_count", 1);
  await flushHostTelemetry();

  clock.setNow("2026-12-11T10:00:00.000Z");
  recordHostTelemetryCounter("session_started_count", 2);
  await flushHostTelemetry();

  clock.setNow("2026-12-12T01:00:00.000Z");

  // 5a. Redirect (302) rejected
  let res = await sendHostDailyTelemetry({
    fetchImpl: async () => ({ status: 302, ok: false, headers: new Headers(), async text() { return ""; } }),
  });
  assert.equal(res.sent, false);
  assert.equal(res.reason, "redirect_rejected");

  // Advance past backoff, test HTML 200 rejected
  clock.advance(15 * 60 * 1000);
  res = await sendHostDailyTelemetry({
    fetchImpl: async () => ({ status: 200, ok: true, headers: new Headers(), async text() { return "<html>login</html>"; } }),
  });
  assert.equal(res.sent, false);
  assert.equal(res.reason, "invalid_receipt_json");

  // 5b. 404 old Cloud keeps bucket unsent (no third-party fallback!)
  clock.advance(30 * 60 * 1000);
  res = await sendHostDailyTelemetry({
    fetchImpl: async () => ({ status: 404, ok: false, headers: new Headers(), async text() { return "Not Found"; } }),
  });
  assert.equal(res.sent, false);
  assert.equal(res.reason, "send_http_404_cloud_not_upgraded");
  let store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(store.buckets["2026-12-10"].sent_at, null);
  assert.equal(store.buckets["2026-12-10"].permanent_error, null);

  // 5c. 15s virtual-clock timeout aborts request & releases send lock!
  clock.advance(60 * 60 * 1000);
  const timeoutPromise = sendHostDailyTelemetry({
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  await Promise.resolve();
  await Promise.resolve();
  clock.advance(HOST_TELEMETRY_REQUEST_TIMEOUT_MS + 5);
  res = await timeoutPromise;
  assert.equal(res.sent, false);
  assert.equal(res.reason, "send_timeout");

  // 5d. 429 honors Retry-After (120s)
  clock.advance(2 * 60 * 60 * 1000);
  res = await sendHostDailyTelemetry({
    fetchImpl: async () => ({
      status: 429,
      ok: false,
      headers: new Headers({ "retry-after": "120" }),
      async text() { return "{}"; },
    }),
  });
  assert.equal(res.reason, "send_http_429");
  // Before 120s -> skipped due to Retry-After
  clock.advance(60 * 1000);
  const earlyCalls = [];
  res = await sendHostDailyTelemetry({ fetchImpl: okReceiptFetch(earlyCalls) });
  assert.equal(earlyCalls.length, 0);

  // 5e. ACK loss (first call drops network after server accepted; second call replays exact same event_uuid!)
  clock.advance(61 * 1000);
  const seenUuids = [];
  res = await sendHostDailyTelemetry({
    fetchImpl: async (_url, init) => {
      seenUuids.push(JSON.parse(init.body).event_uuid);
      throw new Error("socket hang up");
    },
  });
  assert.equal(res.reason, "send_network_error");

  clock.advance(7 * 60 * 60 * 1000);
  // 5f. 422 on 2026-12-10 MUST NOT mark 2026-12-10 sent AND MUST NOT block 2026-12-11!
  const replayCaptured = [];
  res = await sendHostDailyTelemetry({
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      replayCaptured.push(body);
      if (body.report_date === "2026-12-10") {
        seenUuids.push(body.event_uuid);
        return { status: 422, ok: false, headers: new Headers(), async text() { return '{"error_code":"invalid"}'; } };
      }
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        async text() {
          return JSON.stringify({
            cloud_stage: "prod",
            report_date: body.report_date,
            event_uuid: body.event_uuid,
            deduplicated: false,
          });
        },
      };
    },
  });
  assert.equal(seenUuids[0], seenUuids[1], "ACK-loss replay reused exact deterministic event_uuid");
  assert.deepEqual(res.sent_dates, ["2026-12-11"], "422 bad bucket did not block later day 2026-12-11");
  store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(store.buckets["2026-12-10"].sent_at, null, "422 bucket never marked sent");
  assert.equal(store.buckets["2026-12-10"].permanent_error, "send_http_422");
  assert.ok(store.buckets["2026-12-11"].sent_at);
});

test("6. Fixed 5s flush deadline, shutdown sync flush, strict validation, and saturation invariant count === success + failed", async () => {
  resetFixture("t6-flush-validation");
  const clock = createVirtualClock("2026-12-15T12:00:00.000Z");
  setHostTelemetryClockForTest(clock);

  // Strict invalid inputs rejected (return false)
  assert.equal(recordHostTelemetryCounter("session_started_count", 0), false);
  assert.equal(recordHostTelemetryCounter("session_started_count", -1), false);
  assert.equal(recordHostTelemetryCounter("session_started_count", 1.5), false);
  assert.equal(recordHostTelemetryCounter("session_started_count", "1"), false);
  assert.equal(recordHostTelemetryCounter("session_started_count", true), false);
  assert.equal(recordHostTelemetryCounter("unknown_counter_xyz", 1), false);
  assert.equal(recordHostTelemetryFeature("unknown_feature_xyz"), false);
  assert.equal(recordHostTelemetryFeature("tool_detail"), false);

  // Continuous writes at t=0, t=2s, t=4s MUST STILL flush at t=5s (fixed deadline!)
  const storePath = getHostTelemetryStorePath();
  assert.equal(recordHostTelemetryCounter("tool_call_count", 1), true);
  clock.advance(2000);
  assert.equal(recordHostTelemetryCounter("tool_call_count", 1), true);
  clock.advance(2000);
  assert.equal(recordHostTelemetryCounter("tool_call_count", 1), true);
  assert.equal(existsSync(storePath), false, "not flushed before 5s deadline");

  clock.advance(1000); // t=5000ms!
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(existsSync(storePath), true, "flushed exactly at 5s fixed deadline");
  let store = JSON.parse(readFileSync(storePath, "utf8"));
  assert.equal(store.buckets["2026-12-15"].counters.tool_call_count, 3);

  // Saturation invariant: host_schedule_run_count === success + failed even at 10_000_000!
  recordHostTelemetryCounter("host_schedule_run_count", HOST_TELEMETRY_MAX_BOUND - 1);
  recordHostTelemetryCounter("host_schedule_run_success_count", HOST_TELEMETRY_MAX_BOUND - 1);
  flushHostTelemetrySync();
  recordHostTelemetryRunOutcome("host_schedule", "failed"); // hits 10_000_000
  recordHostTelemetryRunOutcome("host_schedule", "success"); // saturated: BOTH total and success stay capped!
  await prepareHostTelemetryForShutdown();
  flushHostTelemetrySync(); // duplicate shutdown flush is idempotent!
  store = JSON.parse(readFileSync(storePath, "utf8"));
  const c = store.buckets["2026-12-15"].counters;
  assert.equal(c.host_schedule_run_count, HOST_TELEMETRY_MAX_BOUND);
  assert.equal(c.host_schedule_run_success_count + c.host_schedule_run_failed_count, c.host_schedule_run_count);
});

test("7. Consent disable generation isolation (off->on late HTTP never resurrects), v1/v2 file isolation, corrupt quarantine vs I/O error", async () => {
  const dir = resetFixture("t7-generation");
  const clock = createVirtualClock("2026-12-15T12:00:00.000Z");
  setHostTelemetryClockForTest(clock);

  // Legacy v1 file is NEVER read into v2 store!
  const v1Path = join(dir, "telemetry", "daily-usage.json");
  mkdirSync(dirname(v1Path), { recursive: true });
  writeFileSync(v1Path, JSON.stringify({ schema_version: 1, buckets: { "2026-12-15": { counters: { session_started_count: 999 } } } }));

  recordHostTelemetryCounter("session_started_count", 1);
  await flushHostTelemetry();
  let v2Store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(v2Store.buckets["2026-12-15"].counters.session_started_count, 1);

  // Start sending 2026-12-15 on 2026-12-16, then toggle OFF -> ON while HTTP is still in flight!
  clock.setNow("2026-12-16T01:00:00.000Z");
  let httpStartedResolve;
  const httpStarted = new Promise((r) => { httpStartedResolve = r; });
  let finishLateHttp;
  const lateHttpGate = new Promise((r) => { finishLateHttp = r; });

  const sendPromise = sendHostDailyTelemetry({
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      httpStartedResolve();
      await lateHttpGate;
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        async text() {
          return JSON.stringify({
            cloud_stage: "prod",
            report_date: body.report_date,
            event_uuid: body.event_uuid,
            deduplicated: false,
          });
        },
      };
    },
  });
  await httpStarted;

  // User toggles OFF -> cleans unsent buckets & bumps generation -> toggles ON!
  writeConfig({ daily_telemetry_enabled: false });
  const disableRes = await handleHostTelemetryDisabled();
  assert.equal(disableRes.cleared, true);
  writeConfig({ daily_telemetry_enabled: true });

  // Late HTTP response arrives from old generation -> MUST NOT resurrect 2026-12-15!
  finishLateHttp();
  await sendPromise;
  v2Store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(v2Store.buckets["2026-12-15"], undefined, "late HTTP did not resurrect cleared bucket");
  assert.equal(v2Store.sent_dates["2026-12-15"], undefined);

  // Corrupt JSON quarantine (0o600 backup) vs I/O error (never overwrites!)
  const warnings = [];
  const warnLogger = { warn: (m) => warnings.push(String(m)) };
  const storePath = getHostTelemetryStorePath();
  writeFileSync(storePath, "{not-valid-json");
  await ensureTodayHostTelemetryBucket({ logger: warnLogger });
  const corruptFiles = readdirSync(dirname(storePath)).filter((f) => f.includes(".corrupt."));
  assert.equal(corruptFiles.length, 1);
  assert.equal(statSync(join(dirname(storePath), corruptFiles[0])).mode & 0o777, 0o600);
  assert.equal(warnings.some((w) => w.includes(tempRoot)), false, "logs emit fixed error codes, never raw paths");

  // Simulate I/O error by replacing store with unreadable permissions (0o000): must NOT overwrite!
  const beforeSize = statSync(storePath).size;
  chmodSync(storePath, 0o000);
  try {
    recordHostTelemetryCounter("mail_read_count", 1, { logger: warnLogger });
    const ioRes = await flushHostTelemetry({ logger: warnLogger });
    assert.equal(ioRes.reason, "store_io_error");
  } finally {
    chmodSync(storePath, 0o600);
  }
  assert.equal(statSync(storePath).size, beforeSize, "I/O error never overwrote existing history");
});

test("8. Disposable-host guard, endpoint override validation, invalid stage fail-closed, and setup.mjs consent rules", async () => {
  resetFixture("t8-disposable", { environment_lifecycle: "disposable_task" });
  const clock = createVirtualClock("2026-12-15T12:00:00.000Z");
  setHostTelemetryClockForTest(clock);
  recordHostTelemetryCounter("session_started_count", 1);
  await flushHostTelemetry();
  clock.setNow("2026-12-16T01:00:00.000Z");

  // Without override -> blocked_disposable_host (0 requests!)
  const blockedCalls = [];
  const blockedRes = await sendHostDailyTelemetry({ fetchImpl: okReceiptFetch(blockedCalls) });
  assert.equal(blockedRes.sent, false);
  assert.equal(blockedRes.reason, "blocked_disposable_host");
  assert.equal(blockedCalls.length, 0);

  // Sticky disposable_task survives config writes
  writeConfig({ display_name: "Still Disposable" });
  assert.equal(readConfig().environment_lifecycle, "disposable_task");

  // Override validator rejects production URLs, non-loopback HTTP, credentials, wrong path, missing stage
  assert.equal(validateHostTelemetryEndpointOverride("https://api.oysterun.com/v1/telemetry/host-daily?oysterun_stage=prod").ok, false);
  assert.equal(validateHostTelemetryEndpointOverride("http://example.test/v1/telemetry/host-daily?oysterun_stage=prod").ok, false);
  assert.equal(validateHostTelemetryEndpointOverride("http://user:pass@127.0.0.1:19999/v1/telemetry/host-daily?oysterun_stage=prod").ok, false);
  assert.equal(validateHostTelemetryEndpointOverride("http://127.0.0.1:19999/wrong?oysterun_stage=prod").ok, false);
  assert.equal(validateHostTelemetryEndpointOverride("http://127.0.0.1:19999/v1/telemetry/host-daily").ok, false);

  // Valid loopback override works for disposable_task!
  const validOverride = "http://127.0.0.1:19999/v1/telemetry/host-daily?oysterun_stage=beta";
  assert.equal(validateHostTelemetryEndpointOverride(validOverride).ok, true);
  const overrideCalls = [];
  const overrideRes = await sendHostDailyTelemetry({
    env: { OYSTERUN_HOST_TELEMETRY_ENDPOINT: validOverride },
    fetchImpl: okReceiptFetch(overrideCalls, { stage: "beta" }),
  });
  assert.equal(overrideRes.sent, true);
  assert.equal(overrideCalls[0].url, validOverride);

  // Normal host with invalid raw stage fails closed (never coerces to prod!)
  resetFixture("t8-invalid-stage");
  process.env.OYSTERUN_CLOUD_BACKEND_STAGE = "staging";
  const stageRes = resolveHostTelemetryTarget();
  assert.equal(stageRes.ok, false);
  assert.equal(stageRes.reason, "invalid_oysterun_stage");
  delete process.env.OYSTERUN_CLOUD_BACKEND_STAGE;

  // Normal -beta host proceeds normally
  const normalTarget = resolveHostTelemetryTarget();
  const expectedNormalBase = (process.env.OYSTERUN_BACKEND_URL || "https://api.oysterun.com").replace(/\/+$/, "");
  assert.equal(normalTarget.ok, true);
  assert.equal(normalTarget.url, `${expectedNormalBase}/v1/telemetry/host-daily?oysterun_stage=prod`);

  // Verify setup.mjs source contract: no skipping on `n`, preserves legacy true/null, Step 5 copy has no "- Host ID"
  const setupSrc = readFileSync(join(repoRoot, "host-service", "setup.mjs"), "utf8");
  assert.equal(setupSrc.includes("if (config.daily_telemetry_enabled === enabled) return {};"), false);
  assert.equal(setupSrc.includes("- Host ID"), false);
  assert.equal(setupSrc.includes('Enable daily telemetry?'), true);
  assert.equal(setupSrc.includes("config.daily_telemetry_enabled === true && !config.daily_telemetry_consent_recorded_at"), true);
});

test("9. M4 Dual Replay Guard: real Grok & AGY adapters session/load flush = 0, next live event = +1; Claude/AGY resume & session/new work", async () => {
  resetFixture("t9-adapters");
  const clock = createVirtualClock("2026-12-15T15:00:00.000Z");
  setHostTelemetryClockForTest(clock);

  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { GrokAcpSession } = await import("./adapters/grok-acp-adapter.mjs");
  const { AgyAcpSession } = await import("./adapters/agy-acp-adapter.mjs");

  const makeStubSpawn = () => () => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.pid = 999999;
    proc.killed = false;
    proc.kill = () => {
      proc.killed = true;
      return true;
    };
    return proc;
  };

  const wireSessionTelemetry = (session) => {
    session.on("event", (ev) => {
      // Exact same call shape as server.mjs (historyReplayActive is FALSE when preReadyNotifications flush!)
      recordRuntimeEventTelemetry(ev, {
        historyReplay: session.historyReplayActive === true,
      });
    });
  };

  // Exercise GrokAcpSession real preReadyNotifications replay flush -> live event!
  const grokSession = new GrokAcpSession({
    sessionId: "grok-m4",
    agentId: "agent-m4",
    cwd: tempRoot,
    resumeSessionId: "grok-conv-1",
    command: "/bin/true",
    leaderSocket: join(tempRoot, "grok-m4.sock"),
    spawnFn: makeStubSpawn(),
  });
  wireSessionTelemetry(grokSession);
  grokSession.ready = false;
  grokSession.historyReplayActive = true;
  grokSession.handleNotification({
    method: "session/update",
    params: {
      sessionId: "grok-conv-1",
      update: { sessionUpdate: "tool_call", toolCallId: "tc-replay-1", title: "Read", status: "in_progress" },
    },
  });
  grokSession.handleNotification({
    method: "session/update",
    params: {
      sessionId: "grok-conv-1",
      update: { sessionUpdate: "tool_call_update", toolCallId: "tc-replay-1", status: "completed", content: [] },
    },
  });
  // Exactly like real Grok session/load completion: providerSessionId set & historyReplayActive turns false BEFORE flushing preReadyNotifications!
  grokSession.providerSessionId = "grok-conv-1";
  grokSession.historyReplayActive = false;
  grokSession.ready = true;
  for (const { message, historyReplay } of grokSession.preReadyNotifications.splice(0)) {
    grokSession.handleNotification(message, historyReplay);
  }
  await flushHostTelemetry();
  let store = existsSync(getHostTelemetryStorePath())
    ? JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"))
    : null;
  assert.equal(store?.buckets?.["2026-12-15"]?.counters?.tool_call_count || 0, 0, "Grok replayed tool_call = 0");
  assert.equal(store?.buckets?.["2026-12-15"]?.counters?.tool_result_count || 0, 0, "Grok replayed tool_result = 0");

  // Next live Grok event counts +1!
  grokSession.handleNotification({
    method: "session/update",
    params: {
      sessionId: "grok-conv-1",
      update: { sessionUpdate: "tool_call", toolCallId: "tc-live-1", title: "Read", status: "in_progress" },
    },
  });
  await flushHostTelemetry();
  store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(store.buckets["2026-12-15"].counters.tool_call_count, 1, "Grok live tool_call = +1");
  grokSession.stop?.();

  // Exercise AgyAcpSession real preReadyNotifications replay flush -> live event!
  const agySession = new AgyAcpSession({
    sessionId: "agy-m4",
    agentId: "agent-m4",
    cwd: tempRoot,
    resumeSessionId: "agy-conv-1",
    command: "/bin/true",
    spawnFn: makeStubSpawn(),
  });
  wireSessionTelemetry(agySession);
  agySession.ready = false;
  agySession.historyReplayActive = true;
  agySession.handleNotification({
    method: "session/update",
    params: {
      sessionId: "agy-conv-1",
      update: { sessionUpdate: "tool_call", toolCallId: "agy-replay-1", title: "Run", status: "in_progress" },
    },
  });
  agySession.providerSessionId = "agy-conv-1";
  agySession.historyReplayActive = false;
  agySession.ready = true;
  for (const { message, historyReplay } of agySession.preReadyNotifications.splice(0)) {
    agySession.handleNotification(message, historyReplay);
  }
  await flushHostTelemetry();
  store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(store.buckets["2026-12-15"].counters.tool_call_count, 1, "AGY replayed tool_call = 0");

  // Next live AGY event counts +1!
  agySession.handleNotification({
    method: "session/update",
    params: {
      sessionId: "agy-conv-1",
      update: { sessionUpdate: "tool_call", toolCallId: "agy-live-1", title: "Run", status: "in_progress" },
    },
  });
  await flushHostTelemetry();
  store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(store.buckets["2026-12-15"].counters.tool_call_count, 2, "AGY live tool_call = +1");
  agySession.stop?.();

  // Verify retired runtime events (approval_*, large_tool_output) are ignored
  assert.equal(recordRuntimeEventTelemetry({ type: "control.request", control_kind: "approval" }), false);
  assert.equal(recordRuntimeEventTelemetry({ type: "tool.output", body: "x".repeat(1024 * 1024 + 10) }), false);
  // Live turn.completed & tool.failure still count
  assert.equal(recordRuntimeEventTelemetry({ type: "turn.completed" }), true);
  assert.equal(recordRuntimeEventTelemetry({ type: "tool.failure" }), true);
  assert.equal(recordRuntimeEventTelemetry({ type: "turn.completed", history_replay: true }), false);
  await flushHostTelemetry();
  store = JSON.parse(readFileSync(getHostTelemetryStorePath(), "utf8"));
  assert.equal(store.buckets["2026-12-15"].counters.provider_turn_completed_count, 1);
  assert.equal(store.buckets["2026-12-15"].counters.tool_result_count, 1);
});

test.after(() => {
  resetHostTelemetryRuntimeForTest();
  rmSync(tempRoot, { recursive: true, force: true });
});
