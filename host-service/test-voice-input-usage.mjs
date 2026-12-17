// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  VOICE_INPUT_PRICING_SNAPSHOT,
  VoiceInputUsageStore,
  calculateVoiceInputEstimatedCostNanoUsd,
  normalizeVoiceInputTokenUsage,
} from "./voice-input-usage-store.mjs";

const tempDir = mkdtempSync(join(tmpdir(), "oysterun-voice-usage-test-"));
const dbPath = join(tempDir, "oysterun.sqlite");
try {
  const existingDb = new Database(dbPath);
  existingDb.exec(
    "CREATE TABLE existing_host_data (id TEXT PRIMARY KEY, value TEXT NOT NULL)"
  );
  existingDb
    .prepare("INSERT INTO existing_host_data (id, value) VALUES (?, ?)")
    .run("keep", "preserved");
  existingDb.close();

  const verifiedUsage = normalizeVoiceInputTokenUsage({
    type: "tokens",
    input_tokens: 51,
    output_tokens: 15,
    total_tokens: 66,
    input_token_details: {
      audio_tokens: 51,
      text_tokens: 0,
    },
  });
  assert.deepEqual(verifiedUsage, {
    input_tokens: 51,
    output_tokens: 15,
    total_tokens: 66,
    audio_input_tokens: 51,
    text_input_tokens: 0,
  });
  assert.equal(
    calculateVoiceInputEstimatedCostNanoUsd(verifiedUsage),
    277_500
  );
  assert.equal(
    calculateVoiceInputEstimatedCostNanoUsd(verifiedUsage, "other-model"),
    null
  );
  assert.equal(normalizeVoiceInputTokenUsage(null), null);
  assert.equal(
    normalizeVoiceInputTokenUsage({
      type: "duration",
      seconds: 4.32,
    }),
    null
  );
  assert.equal(
    normalizeVoiceInputTokenUsage({
      type: "tokens",
      input_tokens: 51,
      output_tokens: 15,
      total_tokens: 65,
      input_token_details: { audio_tokens: 51, text_tokens: 0 },
    }),
    null
  );

  const now = new Date("2026-07-27T12:00:00.000Z");
  const store = new VoiceInputUsageStore({
    dbPath,
    clock: () => now,
  }).initialize();
  assert.equal(
    store.db
      .prepare("SELECT value FROM existing_host_data WHERE id = ?")
      .get("keep").value,
    "preserved"
  );
  store.recordEvent({
    usageEventId: "usage-1h",
    occurredAt: "2026-07-27T11:00:00.000Z",
    requestKind: "composer_transcription",
    model: "gpt-4o-transcribe",
    providerRequestId: "req-1h",
    providerStatus: 200,
    outcome: "success",
    providerDurationMs: 500,
    recordedDurationMs: 2_000,
    usage: verifiedUsage,
    pricingSnapshotId: VOICE_INPUT_PRICING_SNAPSHOT.id,
    estimatedCostNanoUsd: 277_500,
  });
  const tokenTestUsage = {
    input_tokens: 10,
    output_tokens: 2,
    total_tokens: 12,
    audio_input_tokens: 10,
    text_input_tokens: 0,
  };
  store.recordEvent({
    usageEventId: "usage-2d",
    occurredAt: "2026-07-25T12:00:00.000Z",
    requestKind: "token_test",
    model: "gpt-4o-transcribe",
    providerRequestId: "req-2d",
    providerStatus: 200,
    outcome: "success",
    providerDurationMs: 700,
    recordedDurationMs: 4_320,
    usage: tokenTestUsage,
    pricingSnapshotId: VOICE_INPUT_PRICING_SNAPSHOT.id,
    estimatedCostNanoUsd:
      calculateVoiceInputEstimatedCostNanoUsd(tokenTestUsage),
  });
  store.recordEvent({
    usageEventId: "usage-8d",
    occurredAt: "2026-07-19T12:00:00.000Z",
    requestKind: "composer_transcription",
    model: "gpt-4o-transcribe",
    providerStatus: 429,
    outcome: "provider_error",
    providerDurationMs: 1_000,
    recordedDurationMs: 1_000,
  });
  store.recordEvent({
    usageEventId: "usage-31d",
    occurredAt: "2026-06-26T11:59:59.000Z",
    requestKind: "composer_transcription",
    model: "gpt-4o-transcribe",
    providerStatus: 200,
    outcome: "success",
    providerDurationMs: 100,
    recordedDurationMs: 100,
    usage: verifiedUsage,
    pricingSnapshotId: VOICE_INPUT_PRICING_SNAPSHOT.id,
    estimatedCostNanoUsd: 277_500,
  });

  const stats = store.getUsageStats({ now });
  assert.equal(stats.schema, "oysterun.voice_input.usage_stats.v1");
  assert.equal(
    stats.pricing.snapshot_id,
    "openai-gpt-4o-transcribe-2026-07-27"
  );
  assert.deepEqual(stats.windows["24h"], {
    request_count: 1,
    successful_transcriptions: 1,
    failed_requests: 0,
    token_tests: 0,
    recorded_duration_ms: 2_000,
    input_tokens: 51,
    output_tokens: 15,
    total_tokens: 66,
    estimated_cost_nano_usd: 277_500,
    average_provider_latency_ms: 500,
    unknown_cost_requests: 0,
  });
  assert.equal(stats.windows["7d"].request_count, 2);
  assert.equal(stats.windows["7d"].successful_transcriptions, 1);
  assert.equal(stats.windows["7d"].token_tests, 1);
  assert.equal(stats.windows["7d"].total_tokens, 78);
  assert.equal(stats.windows["7d"].estimated_cost_nano_usd, 322_500);
  assert.equal(stats.windows["7d"].unknown_cost_requests, 0);
  assert.equal(stats.windows["30d"].request_count, 3);
  assert.equal(stats.windows["30d"].failed_requests, 1);
  assert.equal(stats.windows["30d"].recorded_duration_ms, 7_320);
  assert.equal(stats.windows["30d"].unknown_cost_requests, 1);
  assert.equal(stats.windows["30d"].average_provider_latency_ms, 733);
  store.close();
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

console.log("Voice Input usage store tests passed.");
