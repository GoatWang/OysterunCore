import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "fs";
import { dirname, join } from "path";

import { getConfigDir, readConfig } from "./config.mjs";
import { getRouteCArtifactRoot } from "./routec-artifacts.mjs";
import {
  appendHostRuntimeDiagnostic,
  serializeRuntimeError,
} from "./host-runtime-diagnostics.mjs";

const DIAGNOSTIC_FILE = "routec_host2_intake_diagnostics.jsonl";
const DIAGNOSTIC_SCHEMA = "routec.host2_intake_diagnostic.v1";
const DEFAULT_MAX_BYTES = 262_144;
const DEFAULT_MAX_FILES = 3;

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function boundedString(value, maxLength = 512) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, maxLength) : null;
}

function rotate(path, maxFiles) {
  rmSync(`${path}.${maxFiles}`, { force: true });
  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    const source = `${path}.${index}`;
    if (existsSync(source)) renameSync(source, `${path}.${index + 1}`);
  }
  if (existsSync(path)) renameSync(path, `${path}.1`);
}

export function getRouteCHost2IntakeDiagnosticPath(
  artifactRoot = getRouteCArtifactRoot(),
) {
  return join(artifactRoot, DIAGNOSTIC_FILE);
}

export function areRouteCHost2IntakeDiagnosticsEnabled(config = readConfig()) {
  return config.debug_routec_host2_intake_diagnostics_enabled === true;
}

function normalizeDiagnostic(entry) {
  const outcome = boundedString(entry?.outcome, 120);
  if (!outcome) {
    throw new Error("Route C Host2 intake diagnostic outcome is required");
  }
  return {
    schema: DIAGNOSTIC_SCHEMA,
    recorded_at: new Date().toISOString(),
    pid: process.pid,
    trigger: "turn.started",
    outcome,
    prior_state: boundedString(entry.priorState, 120),
    requested_state: "agent_turn_started",
    host_session_id: boundedString(entry.hostSessionId, 255),
    matrix_room_id: boundedString(entry.matrixRoomId, 255),
    matrix_event_id: boundedString(entry.serverEventId, 255),
    provider_id: boundedString(entry.providerId, 120),
    provider_turn_id: boundedString(entry.providerTurnId, 255),
    provider_turn_id_kind: boundedString(entry.providerTurnIdKind, 120),
    duplicate_count: Number.isSafeInteger(entry.duplicateCount)
      ? entry.duplicateCount
      : 0,
    product_processing_continues: entry.productProcessingContinues === true,
    error_code: boundedString(entry.errorCode, 120),
    message_body_recorded: false,
    prompt_recorded: false,
    tool_content_recorded: false,
    provider_output_recorded: false,
    raw_secret_material_exposed: false,
    product_behavior_mutated_by_diagnostic: false,
  };
}

export function appendRouteCHost2IntakeDiagnostic(
  entry,
  {
    config = readConfig(),
    artifactRoot = null,
    configDir = getConfigDir(),
  } = {},
) {
  if (!areRouteCHost2IntakeDiagnosticsEnabled(config)) {
    return { written: false, status: "disabled" };
  }
  const path = getRouteCHost2IntakeDiagnosticPath(
    artifactRoot || getRouteCArtifactRoot(),
  );
  try {
    const payload = normalizeDiagnostic(entry);
    const line = `${JSON.stringify(payload)}\n`;
    const maxBytes = normalizePositiveInteger(
      config.debug_routec_facade_transcript_max_bytes,
      DEFAULT_MAX_BYTES,
    );
    const maxFiles = normalizePositiveInteger(
      config.debug_routec_facade_transcript_max_files,
      DEFAULT_MAX_FILES,
    );
    if (Buffer.byteLength(line, "utf8") > maxBytes) {
      throw new Error(
        `Route C Host2 intake diagnostic row exceeds ${maxBytes} bytes`,
      );
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (
      existsSync(path) &&
      statSync(path).size > 0 &&
      statSync(path).size + Buffer.byteLength(line, "utf8") > maxBytes
    ) {
      rotate(path, maxFiles);
    }
    appendFileSync(path, line, { encoding: "utf8", mode: 0o600 });
    chmodSync(path, 0o600);
    return { written: true, status: "recorded", path, payload };
  } catch (err) {
    appendHostRuntimeDiagnostic({
      level: "warning",
      kind: "routec_host2_intake_diagnostic_write_failed",
      context: {
        config_dir: configDir,
        artifact_file: DIAGNOSTIC_FILE,
      },
      error: serializeRuntimeError(err),
      product_request_continues: true,
    });
    return {
      written: false,
      status: "write_failed",
      path,
      error: serializeRuntimeError(err),
    };
  }
}
