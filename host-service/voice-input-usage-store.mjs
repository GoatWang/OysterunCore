import { preparePrivateStorageFile } from "./atomic-file.mjs";
import { randomUUID } from "crypto";
import Database from "better-sqlite3";
import { mkdirSync } from "fs";
import { dirname } from "path";
import { getConfigDir, getHostDbPath } from "./config.mjs";
import {
  VOICE_INPUT_PRICING_SNAPSHOT,
  VOICE_INPUT_USAGE_OUTCOMES,
  VOICE_INPUT_USAGE_REQUEST_KINDS,
} from "./voice-input-usage-contract.mjs";

export {
  VOICE_INPUT_PRICING_SNAPSHOT,
  VOICE_INPUT_USAGE_OUTCOMES,
  VOICE_INPUT_USAGE_REQUEST_KINDS,
  calculateVoiceInputEstimatedCostNanoUsd,
  normalizeVoiceInputTokenUsage,
} from "./voice-input-usage-contract.mjs";

const USAGE_WINDOWS = Object.freeze([
  { id: "24h", milliseconds: 24 * 60 * 60 * 1000 },
  { id: "7d", milliseconds: 7 * 24 * 60 * 60 * 1000 },
  { id: "30d", milliseconds: 30 * 24 * 60 * 60 * 1000 },
]);

function normalizeRequiredString(value, fieldName) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function normalizeOptionalString(value) {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized || null;
}

function normalizeOptionalInteger(value, fieldName) {
  if (value === null || value === undefined || value === "") return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative safe integer`);
  }
  return value;
}

function normalizeRequiredEnum(value, values, fieldName) {
  const normalized = normalizeRequiredString(value, fieldName);
  if (!values.includes(normalized)) {
    throw new Error(`${fieldName} is unsupported: ${normalized}`);
  }
  return normalized;
}

function nowIso(clock) {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error("Voice Input usage clock returned an invalid date");
  }
  return date.toISOString();
}

function isoBefore(now, milliseconds) {
  return new Date(now.getTime() - milliseconds).toISOString();
}

function normalizeAggregateInteger(value) {
  return Number.isSafeInteger(value) ? value : Number(value || 0);
}

function mapAggregateRow(row) {
  return {
    request_count: normalizeAggregateInteger(row.request_count),
    successful_transcriptions: normalizeAggregateInteger(
      row.successful_transcriptions
    ),
    failed_requests: normalizeAggregateInteger(row.failed_requests),
    token_tests: normalizeAggregateInteger(row.token_tests),
    recorded_duration_ms: normalizeAggregateInteger(
      row.recorded_duration_ms
    ),
    input_tokens: normalizeAggregateInteger(row.input_tokens),
    output_tokens: normalizeAggregateInteger(row.output_tokens),
    total_tokens: normalizeAggregateInteger(row.total_tokens),
    estimated_cost_nano_usd: normalizeAggregateInteger(
      row.estimated_cost_nano_usd
    ),
    average_provider_latency_ms:
      row.average_provider_latency_ms === null
        ? null
        : Math.round(Number(row.average_provider_latency_ms)),
    unknown_cost_requests: normalizeAggregateInteger(
      row.unknown_cost_requests
    ),
  };
}

export class VoiceInputUsageStore {
  constructor({
    configDir = getConfigDir(),
    dbPath = null,
    clock = () => new Date(),
  } = {}) {
    this.configDir = configDir;
    this.dbPath = dbPath || getHostDbPath(configDir);
    this.clock = clock;
    this.db = null;
    this.initialized = false;
  }

  initialize() {
    if (this.initialized) return this;
    preparePrivateStorageFile(this.dbPath);
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS voice_input_usage_events (
        usage_event_id TEXT PRIMARY KEY,
        occurred_at TEXT NOT NULL,
        request_kind TEXT NOT NULL,
        model TEXT NOT NULL,
        provider_request_id TEXT,
        provider_status INTEGER,
        outcome TEXT NOT NULL,
        provider_duration_ms INTEGER,
        recorded_duration_ms INTEGER,
        input_tokens INTEGER,
        output_tokens INTEGER,
        total_tokens INTEGER,
        audio_input_tokens INTEGER,
        text_input_tokens INTEGER,
        pricing_snapshot_id TEXT,
        estimated_cost_nano_usd INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_voice_input_usage_occurred_at
        ON voice_input_usage_events(occurred_at);
    `);
    this.initialized = true;
    return this;
  }

  close() {
    if (this.db) this.db.close();
    this.db = null;
    this.initialized = false;
  }

  recordEvent({
    usageEventId = randomUUID(),
    occurredAt = null,
    requestKind,
    model,
    providerRequestId = null,
    providerStatus = null,
    outcome,
    providerDurationMs = null,
    recordedDurationMs = null,
    usage = null,
    pricingSnapshotId = null,
    estimatedCostNanoUsd = null,
  }) {
    this.initialize();
    const normalizedUsage =
      usage === null
        ? null
        : {
            input_tokens: normalizeOptionalInteger(
              usage.input_tokens,
              "usage.input_tokens"
            ),
            output_tokens: normalizeOptionalInteger(
              usage.output_tokens,
              "usage.output_tokens"
            ),
            total_tokens: normalizeOptionalInteger(
              usage.total_tokens,
              "usage.total_tokens"
            ),
            audio_input_tokens: normalizeOptionalInteger(
              usage.audio_input_tokens,
              "usage.audio_input_tokens"
            ),
            text_input_tokens: normalizeOptionalInteger(
              usage.text_input_tokens,
              "usage.text_input_tokens"
            ),
          };
    if (normalizedUsage) {
      if (Object.values(normalizedUsage).some((value) => value === null)) {
        throw new Error("Voice Input token usage must be complete or absent");
      }
      if (
        normalizedUsage.total_tokens !==
        normalizedUsage.input_tokens + normalizedUsage.output_tokens
      ) {
        throw new Error("Voice Input total token usage is inconsistent");
      }
      if (
        normalizedUsage.input_tokens !==
        normalizedUsage.audio_input_tokens +
          normalizedUsage.text_input_tokens
      ) {
        throw new Error("Voice Input input token usage is inconsistent");
      }
    }
    const normalizedPricingSnapshotId =
      normalizeOptionalString(pricingSnapshotId);
    const normalizedEstimatedCostNanoUsd = normalizeOptionalInteger(
      estimatedCostNanoUsd,
      "estimated_cost_nano_usd"
    );
    if (
      normalizedUsage &&
      (!normalizedPricingSnapshotId ||
        normalizedEstimatedCostNanoUsd === null)
    ) {
      throw new Error(
        "Voice Input token usage requires pricing snapshot metadata"
      );
    }
    if (
      !normalizedUsage &&
      (normalizedPricingSnapshotId ||
        normalizedEstimatedCostNanoUsd !== null)
    ) {
      throw new Error(
        "Voice Input pricing metadata requires normalized token usage"
      );
    }
    const event = {
      usage_event_id: normalizeRequiredString(
        usageEventId,
        "usage_event_id"
      ),
      occurred_at: occurredAt
        ? new Date(occurredAt).toISOString()
        : nowIso(this.clock),
      request_kind: normalizeRequiredEnum(
        requestKind,
        VOICE_INPUT_USAGE_REQUEST_KINDS,
        "request_kind"
      ),
      model: normalizeRequiredString(model, "model"),
      provider_request_id: normalizeOptionalString(providerRequestId),
      provider_status: normalizeOptionalInteger(
        providerStatus,
        "provider_status"
      ),
      outcome: normalizeRequiredEnum(
        outcome,
        VOICE_INPUT_USAGE_OUTCOMES,
        "outcome"
      ),
      provider_duration_ms: normalizeOptionalInteger(
        providerDurationMs,
        "provider_duration_ms"
      ),
      recorded_duration_ms: normalizeOptionalInteger(
        recordedDurationMs,
        "recorded_duration_ms"
      ),
      input_tokens: normalizedUsage?.input_tokens ?? null,
      output_tokens: normalizedUsage?.output_tokens ?? null,
      total_tokens: normalizedUsage?.total_tokens ?? null,
      audio_input_tokens: normalizedUsage?.audio_input_tokens ?? null,
      text_input_tokens: normalizedUsage?.text_input_tokens ?? null,
      pricing_snapshot_id: normalizedPricingSnapshotId,
      estimated_cost_nano_usd: normalizedEstimatedCostNanoUsd,
    };
    this.db
      .prepare(
        `INSERT INTO voice_input_usage_events (
          usage_event_id,
          occurred_at,
          request_kind,
          model,
          provider_request_id,
          provider_status,
          outcome,
          provider_duration_ms,
          recorded_duration_ms,
          input_tokens,
          output_tokens,
          total_tokens,
          audio_input_tokens,
          text_input_tokens,
          pricing_snapshot_id,
          estimated_cost_nano_usd
        ) VALUES (
          @usage_event_id,
          @occurred_at,
          @request_kind,
          @model,
          @provider_request_id,
          @provider_status,
          @outcome,
          @provider_duration_ms,
          @recorded_duration_ms,
          @input_tokens,
          @output_tokens,
          @total_tokens,
          @audio_input_tokens,
          @text_input_tokens,
          @pricing_snapshot_id,
          @estimated_cost_nano_usd
        )`
      )
      .run(event);
    return event;
  }

  getUsageStats({ now = this.clock() } = {}) {
    this.initialize();
    const resolvedNow = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(resolvedNow.getTime())) {
      throw new Error("Voice Input usage query received an invalid date");
    }
    const floor30d = isoBefore(
      resolvedNow,
      USAGE_WINDOWS.find((window) => window.id === "30d").milliseconds
    );
    const rows = this.db
      .prepare(
        `SELECT
          window_id,
          COUNT(*) AS request_count,
          SUM(
            CASE
              WHEN outcome = 'success'
                AND request_kind = 'composer_transcription'
              THEN 1 ELSE 0
            END
          ) AS successful_transcriptions,
          SUM(CASE WHEN outcome <> 'success' THEN 1 ELSE 0 END)
            AS failed_requests,
          SUM(CASE WHEN request_kind = 'token_test' THEN 1 ELSE 0 END)
            AS token_tests,
          COALESCE(SUM(recorded_duration_ms), 0) AS recorded_duration_ms,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COALESCE(SUM(estimated_cost_nano_usd), 0)
            AS estimated_cost_nano_usd,
          AVG(provider_duration_ms) AS average_provider_latency_ms,
          SUM(
            CASE
              WHEN estimated_cost_nano_usd IS NULL THEN 1 ELSE 0
            END
          ) AS unknown_cost_requests
        FROM (
          SELECT
            usage.*,
            windows.window_id
          FROM voice_input_usage_events AS usage
          JOIN (
            SELECT '24h' AS window_id, @floor_24h AS floor
            UNION ALL
            SELECT '7d', @floor_7d
            UNION ALL
            SELECT '30d', @floor_30d
          ) AS windows
            ON usage.occurred_at >= windows.floor
          WHERE usage.occurred_at >= @floor_30d
        )
        GROUP BY window_id`
      )
      .all({
        floor_24h: isoBefore(resolvedNow, USAGE_WINDOWS[0].milliseconds),
        floor_7d: isoBefore(resolvedNow, USAGE_WINDOWS[1].milliseconds),
        floor_30d: floor30d,
      });
    const byId = new Map(rows.map((row) => [row.window_id, row]));
    return {
      schema: "oysterun.voice_input.usage_stats.v1",
      generated_at: resolvedNow.toISOString(),
      pricing: {
        snapshot_id: VOICE_INPUT_PRICING_SNAPSHOT.id,
        model: VOICE_INPUT_PRICING_SNAPSHOT.model,
        input_token_nano_usd:
          VOICE_INPUT_PRICING_SNAPSHOT.input_token_nano_usd,
        output_token_nano_usd:
          VOICE_INPUT_PRICING_SNAPSHOT.output_token_nano_usd,
      },
      windows: Object.fromEntries(
        USAGE_WINDOWS.map(({ id }) => [
          id,
          mapAggregateRow(
            byId.get(id) || {
              request_count: 0,
              successful_transcriptions: 0,
              failed_requests: 0,
              token_tests: 0,
              recorded_duration_ms: 0,
              input_tokens: 0,
              output_tokens: 0,
              total_tokens: 0,
              estimated_cost_nano_usd: 0,
              average_provider_latency_ms: null,
              unknown_cost_requests: 0,
            }
          ),
        ])
      ),
    };
  }
}
