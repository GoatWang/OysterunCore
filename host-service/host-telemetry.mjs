import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { PRODUCT_CLOUD_BACKEND_URL } from "./cloud-identity-envelope.mjs";
import {
  buildCloudApiUrl,
  CLOUD_BACKEND_STAGE_QUERY_PARAM,
  ensureHostTelemetryId,
  getConfigDir,
  normalizeTelemetryId,
  readConfig,
  resolveCloudBackendUrl,
  resolveTelemetryCloudBackendStage,
} from "./config.mjs";
import { hostStoragePath } from "./storage-layout.mjs";

const require = createRequire(import.meta.url);
const hostServicePackage = require("./package.json");

export const HOST_TELEMETRY_SCHEMA_VERSION = 2;
export const HOST_TELEMETRY_UUID5_NAMESPACE =
  "7a4f9c2e-8b3d-4e5a-9f1c-2d3e4f5a6b7c";
export const HOST_TELEMETRY_MAX_BOUND = 10_000_000;
export const HOST_TELEMETRY_MAX_BODY_BYTES = 8192;
export const HOST_TELEMETRY_RETENTION_DAYS = 30;
export const HOST_TELEMETRY_FLUSH_DELAY_MS = 5000;
export const HOST_TELEMETRY_REQUEST_TIMEOUT_MS = 15_000;
export const HOST_TELEMETRY_STARTUP_SCAN_DELAY_MS = 15_000;
export const HOST_TELEMETRY_SCAN_INTERVAL_MS = 60 * 60 * 1000;
const HOST_TELEMETRY_CORRUPT_MAX_KEEP = 3;
const HOST_TELEMETRY_MAX_RETRY_BACKOFF_MS = 6 * 60 * 60 * 1000;
const HOST_TELEMETRY_BASE_RETRY_BACKOFF_MS = 5 * 60 * 1000;

export const HOST_TELEMETRY_COUNTER_KEYS = Object.freeze([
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
]);

export const HOST_TELEMETRY_FEATURE_KEYS = Object.freeze([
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
]);

const COUNTER_KEY_SET = new Set(HOST_TELEMETRY_COUNTER_KEYS);
const FEATURE_KEY_SET = new Set(HOST_TELEMETRY_FEATURE_KEYS);
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const VALID_STAGES = new Set(["prod", "beta", "dev"]);
const RUN_GROUPS = Object.freeze({
  host_schedule: Object.freeze({
    total: "host_schedule_run_count",
    success: "host_schedule_run_success_count",
    failed: "host_schedule_run_failed_count",
  }),
  loop: Object.freeze({
    total: "loop_run_count",
    success: "loop_run_success_count",
    failed: "loop_run_failed_count",
  }),
  scheduler_test: Object.freeze({
    total: "scheduler_test_run_count",
    success: "scheduler_test_run_success_count",
    failed: "scheduler_test_run_failed_count",
  }),
});
const PRODUCTION_TELEMETRY_HOSTS = new Set([
  "api.oysterun.com",
  "oysterun.com",
  "www.oysterun.com",
]);
try {
  PRODUCTION_TELEMETRY_HOSTS.add(new URL(PRODUCT_CLOUD_BACKEND_URL).hostname.toLowerCase());
} catch {
  // ignore
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const DEFAULT_CLOCK = {
  now: () => new Date(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id),
  localDateString: (date) => formatLocalDate(date),
};

let activeClock = DEFAULT_CLOCK;

export function setHostTelemetryClockForTest(clock = null) {
  activeClock = clock ? { ...DEFAULT_CLOCK, ...clock } : DEFAULT_CLOCK;
}

function nowDate(overrideNow = null) {
  if (overrideNow instanceof Date) return overrideNow;
  if (typeof overrideNow === "number" || typeof overrideNow === "string") {
    return new Date(overrideNow);
  }
  const value = activeClock.now();
  return value instanceof Date ? value : new Date(value);
}

function formatLocalDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function localDateString(date = nowDate()) {
  return activeClock.localDateString(date instanceof Date ? date : new Date(date));
}

function parseCalendarDateUtcMs(dateStr) {
  if (typeof dateStr !== "string" || !DATE_KEY_PATTERN.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map((part) => Number.parseInt(part, 10));
  const ms = Date.UTC(y, m - 1, d);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() + 1 !== m ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return ms;
}

export function diffCalendarDays(laterDateStr, earlierDateStr) {
  const later = parseCalendarDateUtcMs(laterDateStr);
  const earlier = parseCalendarDateUtcMs(earlierDateStr);
  if (later === null || earlier === null) return null;
  return Math.round((later - earlier) / 86_400_000);
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function safeWarnCode(logger, code) {
  try {
    logger?.warn?.(`[host-telemetry] ${code}`);
  } catch {
    // best effort only
  }
}

function uuidToBytes(uuid) {
  const hex = String(uuid).replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error("invalid_uuid");
  }
  return Buffer.from(hex, "hex");
}

function bytesToUuid(buf) {
  const hex = buf.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function computeHostTelemetryEventUuid(telemetryId, reportDate) {
  const tid = normalizeTelemetryId(telemetryId);
  if (!tid) throw new Error("invalid_telemetry_id");
  if (parseCalendarDateUtcMs(reportDate) === null) {
    throw new Error("invalid_report_date");
  }
  const nsBytes = uuidToBytes(HOST_TELEMETRY_UUID5_NAMESPACE);
  const nameBytes = Buffer.from(`${tid}:${reportDate}:v2`, "utf8");
  const digest = createHash("sha1").update(nsBytes).update(nameBytes).digest();
  const out = Buffer.from(digest.subarray(0, 16));
  out[6] = (out[6] & 0x0f) | 0x50;
  out[8] = (out[8] & 0x3f) | 0x80;
  return bytesToUuid(out);
}

function clampCounterValue(value) {
  if (!Number.isSafeInteger(value) || value < 0) return 0;
  return value > HOST_TELEMETRY_MAX_BOUND ? HOST_TELEMETRY_MAX_BOUND : value;
}

function emptyCounters() {
  return Object.fromEntries(HOST_TELEMETRY_COUNTER_KEYS.map((key) => [key, 0]));
}

function emptyFeatureUsage() {
  return Object.fromEntries(HOST_TELEMETRY_FEATURE_KEYS.map((key) => [key, 0]));
}

function currentHostEnv() {
  const rawMajor = Number.parseInt(String(process.versions.node || "").split(".")[0], 10);
  const nodeMajor = Number.isSafeInteger(rawMajor) && rawMajor >= 16 && rawMajor <= 99 ? rawMajor : 22;
  const appVersion = normalizeString(hostServicePackage?.version) || "0.0.0";
  return {
    app_version: appVersion,
    platform: process.platform,
    arch: process.arch,
    node_major: nodeMajor,
  };
}

function normalizeFrozenEnv(raw) {
  const fallback = currentHostEnv();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const nodeMajor = Number(raw.node_major);
  return {
    app_version: normalizeString(raw.app_version) || fallback.app_version,
    platform: normalizeString(raw.platform) || fallback.platform,
    arch: normalizeString(raw.arch) || fallback.arch,
    node_major:
      Number.isSafeInteger(nodeMajor) && nodeMajor >= 16 && nodeMajor <= 99
        ? nodeMajor
        : fallback.node_major,
  };
}

function createEmptyStore(consentGeneration = 1) {
  return {
    schema_version: HOST_TELEMETRY_SCHEMA_VERSION,
    consent_generation:
      Number.isSafeInteger(consentGeneration) && consentGeneration > 0
        ? consentGeneration
        : 1,
    rate_limit_until: null,
    buckets: {},
    sent_dates: {},
    future_buckets: {},
  };
}

function normalizeBucket(date, raw = {}, defaultGeneration = 1) {
  const counters = emptyCounters();
  if (raw?.counters && typeof raw.counters === "object" && !Array.isArray(raw.counters)) {
    for (const [k, v] of Object.entries(raw.counters)) {
      if (COUNTER_KEY_SET.has(k) && typeof v === "number" && Number.isSafeInteger(v) && v >= 0) {
        counters[k] = clampCounterValue(v);
      }
    }
  }
  const featureUsage = emptyFeatureUsage();
  if (
    raw?.feature_usage &&
    typeof raw.feature_usage === "object" &&
    !Array.isArray(raw.feature_usage)
  ) {
    for (const [k, v] of Object.entries(raw.feature_usage)) {
      if (FEATURE_KEY_SET.has(k) && typeof v === "number" && Number.isSafeInteger(v) && v >= 0) {
        featureUsage[k] = clampCounterValue(v);
      }
    }
  }
  const gen = Number(raw?.consent_generation);
  const retryCount = Number(raw?.retry_count);
  return {
    date,
    env: normalizeFrozenEnv(raw?.env),
    counters,
    feature_usage: featureUsage,
    sealed: raw?.sealed === true,
    frozen_payload:
      raw?.frozen_payload && typeof raw.frozen_payload === "object" && !Array.isArray(raw.frozen_payload)
        ? raw.frozen_payload
        : null,
    event_uuid: normalizeString(raw?.event_uuid),
    target_endpoint: normalizeString(raw?.target_endpoint),
    consent_generation:
      Number.isSafeInteger(gen) && gen > 0 ? gen : defaultGeneration,
    sent_at: normalizeString(raw?.sent_at),
    send_attempted_at: normalizeString(raw?.send_attempted_at),
    send_error: normalizeString(raw?.send_error),
    permanent_error: normalizeString(raw?.permanent_error),
    next_retry_at: normalizeString(raw?.next_retry_at),
    retry_count: Number.isSafeInteger(retryCount) && retryCount >= 0 ? retryCount : 0,
    updated_at: normalizeString(raw?.updated_at),
  };
}

export function getHostTelemetryStorePath() {
  return (
    normalizeString(process.env.OYSTERUN_HOST_TELEMETRY_STORE_PATH) ||
    hostStoragePath(getConfigDir(), "telemetry", "daily-usage-v2.json")
  );
}

function getLegacyV1StorePath() {
  try {
    return hostStoragePath(getConfigDir(), "telemetry", "daily-usage.json");
  } catch {
    return null;
  }
}

function cleanupTelemetryArtifacts(storePath, now, logger) {
  try {
    const dir = dirname(storePath);
    const base = basename(storePath);
    if (!existsSync(dir)) return;
    const cutoffMs = now.getTime() - HOST_TELEMETRY_RETENTION_DAYS * 86_400_000;
    const corruptPrefix = `${base}.corrupt.`;
    const corruptFiles = [];
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(corruptPrefix)) {
        const full = join(dir, entry);
        try {
          const st = statSync(full);
          if (st.isFile()) {
            corruptFiles.push({ path: full, mtimeMs: st.mtimeMs });
          }
        } catch {
          // ignore
        }
      }
    }
    corruptFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < corruptFiles.length; i += 1) {
      if (i >= HOST_TELEMETRY_CORRUPT_MAX_KEEP || corruptFiles[i].mtimeMs < cutoffMs) {
        try {
          unlinkSync(corruptFiles[i].path);
        } catch {
          // best effort
        }
      }
    }
    const legacyPath = getLegacyV1StorePath();
    if (legacyPath && legacyPath !== storePath && existsSync(legacyPath)) {
      try {
        const st = statSync(legacyPath);
        if (st.isFile() && st.mtimeMs < cutoffMs) {
          unlinkSync(legacyPath);
        }
      } catch {
        // best effort
      }
    }
  } catch {
    safeWarnCode(logger, "artifact_cleanup_skipped");
  }
}

function quarantineCorruptStore(storePath, now, logger) {
  const backupPath = `${storePath}.corrupt.${now.getTime()}`;
  try {
    renameSync(storePath, backupPath);
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // ignore chmod errors on unsupported fs
    }
    safeWarnCode(logger, "store_corrupt_quarantined");
  } catch {
    safeWarnCode(logger, "store_corrupt_quarantine_failed");
    const err = new Error("store_io_error");
    err.code = "OYSTERUN_TELEMETRY_STORE_IO_ERROR";
    throw err;
  }
}

function readStoreStrict({ now = nowDate(), logger = console } = {}) {
  const storePath = getHostTelemetryStorePath();
  if (!existsSync(storePath)) {
    return createEmptyStore(runtimeConsentGeneration);
  }
  let rawText;
  try {
    rawText = readFileSync(storePath, "utf8");
  } catch {
    safeWarnCode(logger, "store_io_error");
    const err = new Error("store_io_error");
    err.code = "OYSTERUN_TELEMETRY_STORE_IO_ERROR";
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    quarantineCorruptStore(storePath, now, logger);
    cleanupTelemetryArtifacts(storePath, now, logger);
    return createEmptyStore(runtimeConsentGeneration);
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.schema_version !== HOST_TELEMETRY_SCHEMA_VERSION
  ) {
    quarantineCorruptStore(storePath, now, logger);
    cleanupTelemetryArtifacts(storePath, now, logger);
    return createEmptyStore(runtimeConsentGeneration);
  }
  const gen =
    Number.isSafeInteger(parsed.consent_generation) && parsed.consent_generation > 0
      ? parsed.consent_generation
      : 1;
  const store = createEmptyStore(gen);
  store.rate_limit_until = normalizeString(parsed.rate_limit_until);
  if (parsed.sent_dates && typeof parsed.sent_dates === "object" && !Array.isArray(parsed.sent_dates)) {
    for (const [d, sentAt] of Object.entries(parsed.sent_dates)) {
      if (parseCalendarDateUtcMs(d) !== null && normalizeString(sentAt)) {
        store.sent_dates[d] = normalizeString(sentAt);
      }
    }
  }
  if (parsed.buckets && typeof parsed.buckets === "object" && !Array.isArray(parsed.buckets)) {
    for (const [d, rawBucket] of Object.entries(parsed.buckets)) {
      if (parseCalendarDateUtcMs(d) === null) continue;
      const bucket = normalizeBucket(d, rawBucket, gen);
      store.buckets[d] = bucket;
      if (bucket.sent_at && !store.sent_dates[d]) {
        store.sent_dates[d] = bucket.sent_at;
      }
    }
  }
  if (
    parsed.future_buckets &&
    typeof parsed.future_buckets === "object" &&
    !Array.isArray(parsed.future_buckets)
  ) {
    for (const [d, rawBucket] of Object.entries(parsed.future_buckets)) {
      if (parseCalendarDateUtcMs(d) === null) continue;
      store.future_buckets[d] = normalizeBucket(d, rawBucket, gen);
    }
  }
  return store;
}

function writeStoreAtomic(store) {
  const storePath = getHostTelemetryStorePath();
  writeAtomicJsonFile(storePath, store);
}

function pruneStoreForDate(store, today) {
  for (const d of Object.keys(store.buckets)) {
    const age = diffCalendarDays(today, d);
    if (age === null) {
      delete store.buckets[d];
      continue;
    }
    if (age < 0) {
      // Isolate future-dated buckets so they are never sent.
      store.future_buckets[d] = store.buckets[d];
      delete store.buckets[d];
      continue;
    }
    if (age > HOST_TELEMETRY_RETENTION_DAYS) {
      delete store.buckets[d];
    }
  }
  for (const d of Object.keys(store.sent_dates)) {
    const age = diffCalendarDays(today, d);
    if (age === null || age > HOST_TELEMETRY_RETENTION_DAYS) {
      delete store.sent_dates[d];
    }
  }
  for (const d of Object.keys(store.future_buckets)) {
    const age = diffCalendarDays(today, d);
    if (age === null || age > HOST_TELEMETRY_RETENTION_DAYS) {
      delete store.future_buckets[d];
    }
  }
}

// ============================================================================
// Runtime state: RAM delta buffer, fixed 5s flush timer, serialized store queue
// ============================================================================

let runtimeConsentGeneration = 1;
let pendingStorePath = null;
let pendingDeltas = new Map(); // date -> { counters, feature_usage, run_outcomes, env, updated_at, generation }
let flushTimerId = null;
let storeQueue = Promise.resolve();
let sendInFlightPromise = null;
let activeSendAbortController = null;
let schedulerHandle = null;
let lastStoreIoBlocked = false;

function syncPendingStoreScope() {
  const currentPath = getHostTelemetryStorePath();
  if (pendingStorePath !== null && pendingStorePath !== currentPath) {
    clearFlushTimer();
    pendingDeltas.clear();
    runtimeConsentGeneration = 1;
    lastStoreIoBlocked = false;
  }
  pendingStorePath = currentPath;
}

function clearFlushTimer() {
  if (flushTimerId !== null) {
    activeClock.clearTimeout(flushTimerId);
    flushTimerId = null;
  }
}

function scheduleFixedFlushTimer(logger) {
  if (flushTimerId !== null) return; // Fixed 5s deadline from first dirty write: never push out!
  flushTimerId = activeClock.setTimeout(() => {
    flushTimerId = null;
    flushHostTelemetry({ logger }).catch(() => {
      // warning already emitted via fixed error code
    });
  }, HOST_TELEMETRY_FLUSH_DELAY_MS);
  if (flushTimerId && typeof flushTimerId.unref === "function") {
    flushTimerId.unref();
  }
}

function enqueueStoreOp(fn) {
  const next = storeQueue.then(fn, fn);
  storeQueue = next.catch(() => {});
  return next;
}

function getOrCreatePendingBucket(date, nowIso, generation) {
  let entry = pendingDeltas.get(date);
  if (!entry || entry.generation !== generation) {
    entry = {
      counters: {},
      feature_usage: {},
      run_outcomes: [],
      env: currentHostEnv(),
      updated_at: nowIso,
      generation,
    };
    pendingDeltas.set(date, entry);
  } else {
    entry.updated_at = nowIso;
  }
  return entry;
}

function applyRunOutcomeToBucket(bucket, group, outcome) {
  const spec = RUN_GROUPS[group];
  if (!spec) return;
  const totalKey = spec.total;
  const outcomeKey = outcome === "success" ? spec.success : spec.failed;
  const currentTotal = bucket.counters[totalKey] || 0;
  if (currentTotal >= HOST_TELEMETRY_MAX_BOUND) {
    // Preserve count === success + failed even at saturation!
    return;
  }
  bucket.counters[totalKey] = currentTotal + 1;
  bucket.counters[outcomeKey] = clampCounterValue((bucket.counters[outcomeKey] || 0) + 1);
}

function applyPendingSnapshotToStore(store, snapshotEntries, today, ensureToday, nowIso) {
  let changed = false;
  if (ensureToday && !store.buckets[today] && !store.sent_dates[today]) {
    store.buckets[today] = normalizeBucket(
      today,
      {
        env: currentHostEnv(),
        consent_generation: store.consent_generation,
        updated_at: nowIso,
      },
      store.consent_generation
    );
    changed = true;
  }
  for (const [date, delta] of snapshotEntries) {
    if (delta.generation !== store.consent_generation) continue;
    const age = diffCalendarDays(today, date);
    if (age === null || age < 0 || age > HOST_TELEMETRY_RETENTION_DAYS) continue;
    // Never reopen or mutate already-sent or sealed calendar days (e.g., westward TZ jump).
    if (store.sent_dates[date]) continue;
    const existing = store.buckets[date];
    if (existing && (existing.sealed || existing.sent_at)) continue;
    const bucket = existing
      ? existing
      : normalizeBucket(
          date,
          {
            env: delta.env,
            consent_generation: store.consent_generation,
            updated_at: delta.updated_at,
          },
          store.consent_generation
        );
    for (const [k, inc] of Object.entries(delta.counters)) {
      bucket.counters[k] = clampCounterValue((bucket.counters[k] || 0) + inc);
    }
    for (const [k, inc] of Object.entries(delta.feature_usage)) {
      bucket.feature_usage[k] = clampCounterValue((bucket.feature_usage[k] || 0) + inc);
    }
    for (const item of delta.run_outcomes) {
      applyRunOutcomeToBucket(bucket, item.group, item.outcome);
    }
    bucket.updated_at = delta.updated_at || nowIso;
    store.buckets[date] = bucket;
    changed = true;
  }
  const beforeCount = Object.keys(store.buckets).length;
  pruneStoreForDate(store, today);
  if (Object.keys(store.buckets).length !== beforeCount) changed = true;
  return changed;
}

function mergeBackFailedSnapshot(snapshotEntries) {
  for (const [date, delta] of snapshotEntries) {
    if (delta.generation !== runtimeConsentGeneration) continue;
    const cur = pendingDeltas.get(date);
    if (!cur || cur.generation !== delta.generation) {
      pendingDeltas.set(date, delta);
    } else {
      for (const [k, inc] of Object.entries(delta.counters)) {
        cur.counters[k] = clampCounterValue((cur.counters[k] || 0) + inc);
      }
      for (const [k, inc] of Object.entries(delta.feature_usage)) {
        cur.feature_usage[k] = clampCounterValue((cur.feature_usage[k] || 0) + inc);
      }
      cur.run_outcomes = [...delta.run_outcomes, ...cur.run_outcomes];
    }
  }
}

function flushStoreSyncCore({ now = nowDate(), logger = console, ensureToday = false } = {}) {
  syncPendingStoreScope();
  clearFlushTimer();
  const config = readConfig();
  const enabled = config.daily_telemetry_enabled === true;
  if (!enabled) {
    pendingDeltas.clear();
    return { flushed: false, reason: "disabled" };
  }
  const today = localDateString(now);
  const nowIso = now.toISOString();
  const snapshotEntries = Array.from(pendingDeltas.entries());
  if (snapshotEntries.length === 0 && !ensureToday) {
    return { flushed: false, reason: "clean" };
  }
  pendingDeltas = new Map();
  let store;
  try {
    store = readStoreStrict({ now, logger });
    runtimeConsentGeneration = Math.max(runtimeConsentGeneration, store.consent_generation);
    store.consent_generation = runtimeConsentGeneration;
    const changed = applyPendingSnapshotToStore(
      store,
      snapshotEntries,
      today,
      ensureToday,
      nowIso
    );
    if (changed) {
      writeStoreAtomic(store);
    }
    lastStoreIoBlocked = false;
    return { flushed: true, store };
  } catch {
    // Atomic write or I/O read failed: restore RAM deltas and block sending!
    mergeBackFailedSnapshot(snapshotEntries);
    lastStoreIoBlocked = true;
    safeWarnCode(logger, "flush_failed");
    return { flushed: false, reason: "store_io_error" };
  }
}

export function flushHostTelemetrySync(opts = {}) {
  return flushStoreSyncCore(opts);
}

export function flushHostTelemetry(opts = {}) {
  return enqueueStoreOp(() => flushStoreSyncCore(opts));
}

export function ensureTodayHostTelemetryBucket({ now = nowDate(), logger = console } = {}) {
  return enqueueStoreOp(() => flushStoreSyncCore({ now, logger, ensureToday: true }));
}

export function resetHostTelemetryRuntimeForTest() {
  clearFlushTimer();
  if (schedulerHandle) {
    schedulerHandle.stop();
  }
  if (activeSendAbortController) {
    try {
      activeSendAbortController.abort(new Error("test_reset"));
    } catch {
      // ignore
    }
    activeSendAbortController = null;
  }
  pendingDeltas.clear();
  pendingStorePath = null;
  runtimeConsentGeneration = 1;
  storeQueue = Promise.resolve();
  sendInFlightPromise = null;
  lastStoreIoBlocked = false;
  activeClock = DEFAULT_CLOCK;
}

// ============================================================================
// Public recording API (strict whitelists + safe positive integers)
// ============================================================================

function telemetryEnabled(config) {
  return config?.daily_telemetry_enabled === true;
}

function handleInvalidKey(kind, key, logger) {
  if (process.env.OYSTERUN_HOST_TELEMETRY_STRICT === "1") {
    throw new Error(`[host-telemetry] unknown ${kind} ignored: ${key}`);
  }
  safeWarnCode(logger, `unknown_${kind}`);
  return false;
}

export function recordHostTelemetryCounter(
  key,
  amount = 1,
  { now = null, logger = console } = {}
) {
  syncPendingStoreScope();
  if (typeof key !== "string" || !COUNTER_KEY_SET.has(key)) {
    return handleInvalidKey("counter", String(key), logger);
  }
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) {
    safeWarnCode(logger, "invalid_counter_amount");
    return false;
  }
  let config;
  try {
    config = readConfig();
  } catch {
    safeWarnCode(logger, "config_read_failed");
    return false;
  }
  if (!telemetryEnabled(config)) return false;
  const ts = nowDate(now);
  const date = localDateString(ts);
  const entry = getOrCreatePendingBucket(date, ts.toISOString(), runtimeConsentGeneration);
  entry.counters[key] = clampCounterValue((entry.counters[key] || 0) + amount);
  scheduleFixedFlushTimer(logger);
  return true;
}

export function recordHostTelemetryRunOutcome(
  group,
  outcome,
  { now = null, logger = console } = {}
) {
  syncPendingStoreScope();
  if (!Object.hasOwn(RUN_GROUPS, group)) {
    return handleInvalidKey("run_group", String(group), logger);
  }
  if (outcome !== "success" && outcome !== "failed") {
    safeWarnCode(logger, "invalid_run_outcome");
    return false;
  }
  let config;
  try {
    config = readConfig();
  } catch {
    safeWarnCode(logger, "config_read_failed");
    return false;
  }
  if (!telemetryEnabled(config)) return false;
  const ts = nowDate(now);
  const date = localDateString(ts);
  const entry = getOrCreatePendingBucket(date, ts.toISOString(), runtimeConsentGeneration);
  entry.run_outcomes.push({ group, outcome });
  scheduleFixedFlushTimer(logger);
  return true;
}

export function recordHostTelemetryFeature(
  key,
  { now = null, logger = console } = {}
) {
  syncPendingStoreScope();
  if (typeof key !== "string" || !FEATURE_KEY_SET.has(key)) {
    return handleInvalidKey("feature", String(key), logger);
  }
  let config;
  try {
    config = readConfig();
  } catch {
    safeWarnCode(logger, "config_read_failed");
    return false;
  }
  if (!telemetryEnabled(config)) return false;
  const ts = nowDate(now);
  const date = localDateString(ts);
  const entry = getOrCreatePendingBucket(date, ts.toISOString(), runtimeConsentGeneration);
  entry.feature_usage[key] = clampCounterValue((entry.feature_usage[key] || 0) + 1);
  scheduleFixedFlushTimer(logger);
  return true;
}

// M4 dual replay guard: checks BOTH session-level historyReplay flag AND event-level
// history_replay === true (catching Grok/AGY preReadyNotifications flushed after session/load).
export function recordRuntimeEventTelemetry(
  event = {},
  { historyReplay = false, now = null, logger = console } = {}
) {
  if (historyReplay || event?.history_replay === true) return false;
  const semanticType =
    normalizeString(event?.semantic_type) || normalizeString(event?.type);
  if (!semanticType) return false;
  if (semanticType === "turn.completed") {
    return recordHostTelemetryCounter("provider_turn_completed_count", 1, { now, logger });
  }
  if (semanticType === "tool.call") {
    return recordHostTelemetryCounter("tool_call_count", 1, { now, logger });
  }
  if (semanticType === "tool.result" || semanticType === "tool.failure") {
    return recordHostTelemetryCounter("tool_result_count", 1, { now, logger });
  }
  return false;
}

// ============================================================================
// Consent Disable / Generation Isolation (H14)
// ============================================================================

export function handleHostTelemetryDisabled({ now = nowDate(), logger = console } = {}) {
  syncPendingStoreScope();
  runtimeConsentGeneration += 1;
  const nextGeneration = runtimeConsentGeneration;
  clearFlushTimer();
  pendingDeltas.clear();
  if (activeSendAbortController) {
    try {
      activeSendAbortController.abort(new Error("telemetry_disabled"));
    } catch {
      // ignore
    }
    activeSendAbortController = null;
  }
  return enqueueStoreOp(() => {
    const today = localDateString(now);
    let store;
    try {
      store = readStoreStrict({ now, logger });
    } catch {
      lastStoreIoBlocked = true;
      safeWarnCode(logger, "disable_cleanup_io_error");
      return { cleared: false, reason: "store_io_error", consent_generation: nextGeneration };
    }
    const preservedSentDates = {};
    for (const [d, sentAt] of Object.entries(store.sent_dates || {})) {
      const age = diffCalendarDays(today, d);
      if (age !== null && age <= HOST_TELEMETRY_RETENTION_DAYS && normalizeString(sentAt)) {
        preservedSentDates[d] = normalizeString(sentAt);
      }
    }
    for (const [d, bucket] of Object.entries(store.buckets || {})) {
      if (bucket?.sent_at) {
        const age = diffCalendarDays(today, d);
        if (age !== null && age <= HOST_TELEMETRY_RETENTION_DAYS) {
          preservedSentDates[d] = bucket.sent_at;
        }
      }
    }
    const cleanStore = createEmptyStore(Math.max(nextGeneration, (store.consent_generation || 1) + 1));
    cleanStore.sent_dates = preservedSentDates;
    runtimeConsentGeneration = cleanStore.consent_generation;
    try {
      writeStoreAtomic(cleanStore);
      lastStoreIoBlocked = false;
      return {
        cleared: true,
        consent_generation: cleanStore.consent_generation,
        preserved_sent_dates: Object.keys(preservedSentDates).length,
      };
    } catch {
      lastStoreIoBlocked = true;
      safeWarnCode(logger, "disable_cleanup_write_failed");
      return { cleared: false, reason: "store_io_error", consent_generation: runtimeConsentGeneration };
    }
  });
}

export function reconcileHostTelemetryOnStartup({ now = nowDate(), logger = console } = {}) {
  syncPendingStoreScope();
  let config;
  try {
    config = readConfig();
  } catch {
    safeWarnCode(logger, "config_read_failed");
    return Promise.resolve({ ok: false, reason: "config_read_failed" });
  }
  if (config.daily_telemetry_enabled !== true) {
    return handleHostTelemetryDisabled({ now, logger });
  }
  return enqueueStoreOp(() => {
    try {
      const store = readStoreStrict({ now, logger });
      runtimeConsentGeneration = Math.max(runtimeConsentGeneration, store.consent_generation);
      store.consent_generation = runtimeConsentGeneration;
      const today = localDateString(now);
      const nowIso = now.toISOString();
      const changed = applyPendingSnapshotToStore(store, [], today, true, nowIso);
      if (changed) writeStoreAtomic(store);
      cleanupTelemetryArtifacts(getHostTelemetryStorePath(), now, logger);
      lastStoreIoBlocked = false;
      return { ok: true, consent_generation: store.consent_generation };
    } catch {
      lastStoreIoBlocked = true;
      safeWarnCode(logger, "startup_reconcile_failed");
      return { ok: false, reason: "store_io_error" };
    }
  });
}

// ============================================================================
// Endpoint Validation & Disposable Host Guard (H15)
// ============================================================================

export function validateHostTelemetryEndpointOverride(rawEndpoint) {
  const trimmed = normalizeString(rawEndpoint);
  if (!trimmed) return { ok: false, reason: "empty_override" };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid_telemetry_endpoint_override" };
  }
  if (parsed.username || parsed.password || parsed.hash) {
    return { ok: false, reason: "invalid_telemetry_endpoint_override" };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (PRODUCTION_TELEMETRY_HOSTS.has(hostname)) {
    return { ok: false, reason: "production_telemetry_endpoint_forbidden" };
  }
  const isLoopback = LOOPBACK_HOSTS.has(hostname);
  if (parsed.protocol === "http:") {
    if (!isLoopback) {
      return { ok: false, reason: "non_loopback_http_endpoint_forbidden" };
    }
  } else if (parsed.protocol !== "https:") {
    return { ok: false, reason: "invalid_telemetry_endpoint_override" };
  }
  if (parsed.pathname !== "/v1/telemetry/host-daily") {
    return { ok: false, reason: "invalid_telemetry_endpoint_override" };
  }
  const stageParams = parsed.searchParams.getAll(CLOUD_BACKEND_STAGE_QUERY_PARAM);
  if (stageParams.length !== 1) {
    return { ok: false, reason: "invalid_telemetry_endpoint_override" };
  }
  const stage = stageParams[0].trim().toLowerCase();
  if (!VALID_STAGES.has(stage)) {
    return { ok: false, reason: "invalid_telemetry_endpoint_override" };
  }
  // Reject unexpected query parameters in override URL.
  for (const key of parsed.searchParams.keys()) {
    if (key !== CLOUD_BACKEND_STAGE_QUERY_PARAM) {
      return { ok: false, reason: "invalid_telemetry_endpoint_override" };
    }
  }
  parsed.searchParams.set(CLOUD_BACKEND_STAGE_QUERY_PARAM, stage);
  return {
    ok: true,
    url: parsed.toString(),
    stage,
    isOverride: true,
  };
}

export function resolveHostTelemetryTarget({ config = readConfig(), env = process.env } = {}) {
  const rawOverride = env?.OYSTERUN_HOST_TELEMETRY_ENDPOINT;
  if (rawOverride !== undefined && String(rawOverride).trim() !== "") {
    return validateHostTelemetryEndpointOverride(rawOverride);
  }
  if (config?.environment_lifecycle === "disposable_task") {
    return { ok: false, reason: "blocked_disposable_host" };
  }
  const stageRes = resolveTelemetryCloudBackendStage(config);
  if (!stageRes.ok) {
    return { ok: false, reason: stageRes.error };
  }
  const backendUrl = resolveCloudBackendUrl(config);
  const built = new URL(
    buildCloudApiUrl(backendUrl, "/v1/telemetry/host-daily", stageRes.stage)
  );
  // Explicitly attach oysterun_stage once at telemetry caller (including prod)
  // without altering buildCloudApiUrl default behavior for other APIs.
  built.searchParams.set(CLOUD_BACKEND_STAGE_QUERY_PARAM, stageRes.stage);
  return {
    ok: true,
    url: built.toString(),
    stage: stageRes.stage,
    isOverride: false,
  };
}

// ============================================================================
// Payload Builder & Status Projection (Zero telemetry_id / Zero host_id)
// ============================================================================

export function buildHostDailyTelemetryPayload({
  date,
  telemetryId = null,
  config = readConfig(),
  store = null,
} = {}) {
  if (config?.daily_telemetry_enabled !== true) return null;
  if (parseCalendarDateUtcMs(date) === null) return null;
  const tid = normalizeTelemetryId(telemetryId || config?.telemetry_id);
  if (!tid) return null;
  const resolvedStore = store || readStoreStrict();
  const bucket = resolvedStore?.buckets?.[date]
    ? normalizeBucket(date, resolvedStore.buckets[date], resolvedStore.consent_generation)
    : null;
  if (!bucket) return null;
  if (bucket.frozen_payload) {
    return bucket.frozen_payload;
  }
  const env = normalizeFrozenEnv(bucket.env);
  const eventUuid = computeHostTelemetryEventUuid(tid, date);
  return {
    schema_version: HOST_TELEMETRY_SCHEMA_VERSION,
    telemetry_id: tid,
    event_uuid: eventUuid,
    report_date: date,
    app_version: env.app_version,
    platform: env.platform,
    arch: env.arch,
    node_major: env.node_major,
    host_active_today: true,
    counters: { ...emptyCounters(), ...bucket.counters },
    feature_usage: { ...emptyFeatureUsage(), ...bucket.feature_usage },
  };
}

export function getHostTelemetryStatus({
  now = nowDate(),
  config = readConfig(),
  env = process.env,
} = {}) {
  syncPendingStoreScope();
  const today = localDateString(now);
  let store = createEmptyStore(runtimeConsentGeneration);
  let storeError = null;
  try {
    store = readStoreStrict({ now });
  } catch {
    storeError = "store_io_error";
  }
  let lastCompletedReportDate = null;
  let lastSentAt = null;
  for (const [d, sentAt] of Object.entries(store.sent_dates || {})) {
    if (!lastCompletedReportDate || d > lastCompletedReportDate) {
      lastCompletedReportDate = d;
      lastSentAt = sentAt;
    }
  }
  let latestAttemptAt = null;
  let latestError = storeError;
  const sortedDates = Object.keys(store.buckets || {}).sort().reverse();
  for (const d of sortedDates) {
    const b = store.buckets[d];
    if (b?.send_attempted_at && (!latestAttemptAt || b.send_attempted_at > latestAttemptAt)) {
      latestAttemptAt = b.send_attempted_at;
    }
    if (!latestError && (b?.permanent_error || b?.send_error)) {
      latestError = b.permanent_error || b.send_error;
    }
  }
  const target = config?.daily_telemetry_enabled === true
    ? resolveHostTelemetryTarget({ config, env })
    : { ok: false, reason: "disabled" };

  // Never expose telemetry_id or require host_id here.
  return {
    schema_version: HOST_TELEMETRY_SCHEMA_VERSION,
    enabled: config?.daily_telemetry_enabled === true,
    consent_recorded_at: normalizeString(config?.daily_telemetry_consent_recorded_at),
    environment_lifecycle: config?.environment_lifecycle || null,
    delivery_ready: config?.daily_telemetry_enabled === true && target.ok === true,
    delivery_blocked_reason:
      config?.daily_telemetry_enabled === true && !target.ok ? target.reason : null,
    current_date: today,
    store_path: getHostTelemetryStorePath(),
    last_completed_report_date: lastCompletedReportDate,
    last_sent_at: lastSentAt,
    send_attempted_at: latestAttemptAt,
    send_error: latestError,
  };
}

// ============================================================================
// HTTP Delivery, Strict Receipt Verification & Retry/Backoff
// ============================================================================

function parseRetryAfterMs(headerValue, now) {
  const raw = normalizeString(headerValue);
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const secs = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(secs) && secs >= 0) {
      return Math.min(secs * 1000, HOST_TELEMETRY_MAX_RETRY_BACKOFF_MS);
    }
  }
  const parsedMs = Date.parse(raw);
  if (Number.isFinite(parsedMs)) {
    return Math.min(Math.max(0, parsedMs - now.getTime()), HOST_TELEMETRY_MAX_RETRY_BACKOFF_MS);
  }
  return null;
}

function computeBackoffMs(retryCount) {
  const exp = Math.min(Math.max(0, retryCount), 6);
  return Math.min(
    HOST_TELEMETRY_BASE_RETRY_BACKOFF_MS * Math.pow(2, exp),
    HOST_TELEMETRY_MAX_RETRY_BACKOFF_MS
  );
}

function validateReceiptJson(rawText, { expectedStage, expectedDate, expectedEventUuid }) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, reason: "invalid_receipt_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid_receipt_json" };
  }
  if (
    parsed.cloud_stage !== expectedStage ||
    parsed.report_date !== expectedDate ||
    parsed.event_uuid !== expectedEventUuid ||
    typeof parsed.deduplicated !== "boolean"
  ) {
    return { ok: false, reason: "receipt_field_mismatch" };
  }
  return { ok: true, deduplicated: parsed.deduplicated };
}

async function performSingleDaySend({
  date,
  serializedPayload,
  targetUrl,
  targetStage,
  eventUuid,
  fetchImpl,
  now,
}) {
  const ac = new AbortController();
  activeSendAbortController = ac;
  let timedOut = false;
  const timeoutId = activeClock.setTimeout(() => {
    timedOut = true;
    ac.abort(new Error("timeout"));
  }, HOST_TELEMETRY_REQUEST_TIMEOUT_MS);
  if (timeoutId && typeof timeoutId.unref === "function") timeoutId.unref();

  try {
    const response = await fetchImpl(targetUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: serializedPayload,
      signal: ac.signal,
    });
    if (!response || typeof response.status !== "number") {
      return { kind: "transient", error: "invalid_fetch_response" };
    }
    if (response.status >= 300 && response.status < 400) {
      return { kind: "transient", error: "redirect_rejected" };
    }
    let bodyText = "";
    if (typeof response.text === "function") {
      bodyText = await response.text();
    }
    if (response.status === 200) {
      const checked = validateReceiptJson(bodyText, {
        expectedStage: targetStage,
        expectedDate: date,
        expectedEventUuid: eventUuid,
      });
      if (!checked.ok) {
        return { kind: "transient", error: checked.reason };
      }
      return { kind: "sent", deduplicated: checked.deduplicated };
    }
    if (
      response.status === 413 ||
      response.status === 415 ||
      response.status === 422 ||
      response.status === 409
    ) {
      return { kind: "permanent", error: `send_http_${response.status}` };
    }
    if (response.status === 429) {
      const retryHeader =
        typeof response.headers?.get === "function"
          ? response.headers.get("retry-after")
          : null;
      return {
        kind: "rate_limited",
        error: "send_http_429",
        retryAfterMs: parseRetryAfterMs(retryHeader, now),
      };
    }
    if (response.status === 404) {
      return { kind: "transient", error: "send_http_404_cloud_not_upgraded" };
    }
    return { kind: "transient", error: `send_http_${response.status}` };
  } catch (err) {
    if (timedOut) {
      return { kind: "transient", error: "send_timeout" };
    }
    if (ac.signal.aborted) {
      return { kind: "aborted", error: "send_aborted" };
    }
    if (err && /redirect/i.test(String(err.message || ""))) {
      return { kind: "transient", error: "redirect_rejected" };
    }
    return { kind: "transient", error: "send_network_error" };
  } finally {
    activeClock.clearTimeout(timeoutId);
    if (activeSendAbortController === ac) {
      activeSendAbortController = null;
    }
  }
}

export async function sendHostDailyTelemetry({
  now = null,
  fetchImpl = globalThis.fetch,
  logger = console,
  env = process.env,
} = {}) {
  syncPendingStoreScope();
  if (sendInFlightPromise) {
    return { sent: false, reason: "send_in_progress", sent_dates: [] };
  }

  const run = async () => {
    const startNow = nowDate(now);
    let config;
    try {
      config = readConfig();
    } catch {
      safeWarnCode(logger, "config_read_failed");
      return { sent: false, reason: "config_read_failed", sent_dates: [] };
    }
    if (config.daily_telemetry_enabled !== true) {
      return { sent: false, reason: "disabled", sent_dates: [] };
    }
    const target = resolveHostTelemetryTarget({ config, env });
    if (!target.ok) {
      return { sent: false, reason: target.reason, sent_dates: [] };
    }
    if (typeof fetchImpl !== "function") {
      return { sent: false, reason: "fetch_unavailable", sent_dates: [] };
    }
    if (lastStoreIoBlocked) {
      // Attempt a fresh flush/read before giving up in case transient I/O recovered.
      const probe = await flushHostTelemetry({ now: startNow, logger, ensureToday: true });
      if (probe.reason === "store_io_error") {
        return { sent: false, reason: "store_io_error", sent_dates: [] };
      }
    }

    let telemetryId;
    try {
      telemetryId = ensureHostTelemetryId();
    } catch {
      safeWarnCode(logger, "telemetry_id_persist_failed");
      return { sent: false, reason: "telemetry_id_persist_failed", sent_dates: [] };
    }

    const sentDates = [];
    const failedDates = [];
    let stopReason = null;

    while (true) {
      const stepNow = nowDate(now);
      const today = localDateString(stepNow);
      const stepIso = stepNow.toISOString();

      // Prepare next candidate inside serialized queue: flush RAM -> seal immutable snapshot -> persist!
      const prepared = await enqueueStoreOp(() => {
        const latestConfig = readConfig();
        if (latestConfig.daily_telemetry_enabled !== true) {
          return { action: "stop", reason: "disabled" };
        }
        const flushRes = flushStoreSyncCore({ now: stepNow, logger, ensureToday: true });
        if (flushRes.reason === "store_io_error") {
          return { action: "stop", reason: "store_io_error" };
        }
        let store;
        try {
          store = readStoreStrict({ now: stepNow, logger });
        } catch {
          lastStoreIoBlocked = true;
          return { action: "stop", reason: "store_io_error" };
        }
        runtimeConsentGeneration = Math.max(runtimeConsentGeneration, store.consent_generation);
        store.consent_generation = runtimeConsentGeneration;
        pruneStoreForDate(store, today);

        if (store.rate_limit_until) {
          const untilMs = Date.parse(store.rate_limit_until);
          if (Number.isFinite(untilMs) && stepNow.getTime() < untilMs) {
            return { action: "stop", reason: "rate_limited_backoff" };
          }
          store.rate_limit_until = null;
        }

        const candidateDates = Object.keys(store.buckets)
          .filter((d) => {
            const age = diffCalendarDays(today, d);
            if (age === null || age < 1 || age > HOST_TELEMETRY_RETENTION_DAYS) return false;
            if (store.sent_dates[d]) return false;
            const b = store.buckets[d];
            if (!b || b.sent_at || b.permanent_error) return false;
            if (b.next_retry_at) {
              const retryMs = Date.parse(b.next_retry_at);
              if (Number.isFinite(retryMs) && stepNow.getTime() < retryMs) return false;
            }
            return true;
          })
          .sort();

        if (candidateDates.length === 0) {
          return { action: "done" };
        }

        const reportDate = candidateDates[0];
        const bucket = store.buckets[reportDate];

        // Seal immutable snapshot BEFORE releasing lock for HTTP!
        if (!bucket.sealed || !bucket.frozen_payload) {
          const frozenPayload = buildHostDailyTelemetryPayload({
            date: reportDate,
            telemetryId,
            config: { ...latestConfig, telemetry_id: telemetryId },
            store,
          });
          if (!frozenPayload) {
            bucket.permanent_error = "payload_build_failed";
            bucket.send_attempted_at = stepIso;
            writeStoreAtomic(store);
            return { action: "continue" };
          }
          bucket.sealed = true;
          bucket.frozen_payload = frozenPayload;
          bucket.event_uuid = frozenPayload.event_uuid;
          bucket.consent_generation = store.consent_generation;
        }

        const serialized = JSON.stringify(bucket.frozen_payload);
        if (Buffer.byteLength(serialized, "utf8") > HOST_TELEMETRY_MAX_BODY_BYTES) {
          bucket.permanent_error = "send_http_413_local_guard";
          bucket.send_error = "send_http_413_local_guard";
          bucket.send_attempted_at = stepIso;
          writeStoreAtomic(store);
          return { action: "continue" };
        }

        bucket.target_endpoint = target.url;
        bucket.send_attempted_at = stepIso;
        bucket.send_error = null;
        try {
          writeStoreAtomic(store);
        } catch {
          lastStoreIoBlocked = true;
          return { action: "stop", reason: "store_io_error" };
        }

        return {
          action: "send",
          reportDate,
          serialized,
          eventUuid: bucket.event_uuid,
          generation: store.consent_generation,
          targetUrl: target.url,
          targetStage: target.stage,
        };
      });

      if (prepared.action === "done") break;
      if (prepared.action === "stop") {
        stopReason = prepared.reason;
        break;
      }
      if (prepared.action === "continue") continue;

      // Perform HTTP OUTSIDE store lock so concurrent increments & new-day writes are never blocked.
      const outcome = await performSingleDaySend({
        date: prepared.reportDate,
        serializedPayload: prepared.serialized,
        targetUrl: prepared.targetUrl,
        targetStage: prepared.targetStage,
        eventUuid: prepared.eventUuid,
        fetchImpl,
        now: stepNow,
      });

      // Patch ONLY receipt fields if generation, endpoint, date, and event_uuid still match!
      const patchNow = nowDate(now);
      const patchIso = patchNow.toISOString();
      const patchResult = await enqueueStoreOp(() => {
        let store;
        try {
          store = readStoreStrict({ now: patchNow, logger });
        } catch {
          lastStoreIoBlocked = true;
          return { applied: false, reason: "store_io_error" };
        }
        if (store.consent_generation !== prepared.generation) {
          return { applied: false, reason: "generation_mismatch" };
        }
        const bucket = store.buckets[prepared.reportDate];
        if (
          !bucket ||
          bucket.event_uuid !== prepared.eventUuid ||
          bucket.target_endpoint !== prepared.targetUrl ||
          bucket.sent_at
        ) {
          return { applied: false, reason: "bucket_mismatch" };
        }
        if (outcome.kind === "sent") {
          bucket.sent_at = patchIso;
          bucket.send_error = null;
          bucket.permanent_error = null;
          bucket.next_retry_at = null;
          store.sent_dates[prepared.reportDate] = patchIso;
        } else if (outcome.kind === "permanent") {
          // Never mark sent_at; mark permanent_error so subsequent dates are not blocked.
          bucket.permanent_error = outcome.error;
          bucket.send_error = outcome.error;
          bucket.next_retry_at = null;
        } else if (outcome.kind === "rate_limited") {
          const delayMs =
            outcome.retryAfterMs !== null
              ? outcome.retryAfterMs
              : computeBackoffMs(bucket.retry_count);
          bucket.retry_count = (bucket.retry_count || 0) + 1;
          bucket.send_error = outcome.error;
          const retryUntilIso = new Date(patchNow.getTime() + delayMs).toISOString();
          bucket.next_retry_at = retryUntilIso;
          store.rate_limit_until = retryUntilIso;
        } else if (outcome.kind === "aborted") {
          bucket.send_error = outcome.error;
        } else {
          const delayMs = computeBackoffMs(bucket.retry_count);
          bucket.retry_count = (bucket.retry_count || 0) + 1;
          bucket.send_error = outcome.error;
          bucket.next_retry_at = new Date(patchNow.getTime() + delayMs).toISOString();
        }
        try {
          writeStoreAtomic(store);
          return { applied: true };
        } catch {
          lastStoreIoBlocked = true;
          return { applied: false, reason: "store_io_error" };
        }
      });

      if (!patchResult.applied) {
        stopReason = patchResult.reason;
        break;
      }

      if (outcome.kind === "sent") {
        sentDates.push(prepared.reportDate);
        continue;
      }
      if (outcome.kind === "permanent") {
        failedDates.push({ date: prepared.reportDate, error: outcome.error });
        safeWarnCode(logger, outcome.error);
        continue; // Do not block later days!
      }
      failedDates.push({ date: prepared.reportDate, error: outcome.error });
      safeWarnCode(logger, outcome.error);
      stopReason = outcome.error;
      break;
    }

    return {
      sent: sentDates.length > 0,
      sent_dates: sentDates,
      failed_dates: failedDates,
      reason:
        sentDates.length > 0
          ? "sent"
          : stopReason || (failedDates.length > 0 ? failedDates[0].error : "no_completed_days"),
    };
  };

  sendInFlightPromise = run().finally(() => {
    sendInFlightPromise = null;
  });
  return sendInFlightPromise;
}

// ============================================================================
// Scheduler & Graceful Shutdown Sequence
// ============================================================================

export function startHostTelemetryScheduler({
  logger = console,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (schedulerHandle) return schedulerHandle;
  reconcileHostTelemetryOnStartup({ logger }).catch(() => {});

  const runScan = () => {
    sendHostDailyTelemetry({ logger, fetchImpl }).catch(() => {
      safeWarnCode(logger, "scheduled_send_failed");
    });
  };
  const startupTimer = activeClock.setTimeout(runScan, HOST_TELEMETRY_STARTUP_SCAN_DELAY_MS);
  if (startupTimer && typeof startupTimer.unref === "function") startupTimer.unref();
  const interval = activeClock.setInterval(runScan, HOST_TELEMETRY_SCAN_INTERVAL_MS);
  if (interval && typeof interval.unref === "function") interval.unref();

  schedulerHandle = {
    stop() {
      activeClock.clearTimeout(startupTimer);
      activeClock.clearInterval(interval);
      if (activeSendAbortController) {
        try {
          activeSendAbortController.abort(new Error("host_shutdown"));
        } catch {
          // ignore
        }
        activeSendAbortController = null;
      }
      schedulerHandle = null;
    },
  };
  return schedulerHandle;
}

export async function prepareHostTelemetryForShutdown({ logger = console } = {}) {
  schedulerHandle?.stop?.();
  if (activeSendAbortController) {
    try {
      activeSendAbortController.abort(new Error("host_shutdown"));
    } catch {
      // ignore
    }
    activeSendAbortController = null;
  }
  await flushHostTelemetry({ logger });
}
