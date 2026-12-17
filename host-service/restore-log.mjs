// P365: lines of the Host's one restore log, the existing
// logs/operations/host-restart-restore-<ts>.log. A boot or manual restore pass
// writes a header, one line per Session when it settles, and a summary. A
// planned restart keeps its prepared/consumed blocks and appends the same
// per-Session line. Plain text with one JSON object per Session line.
import { appendFileSync, writeFileSync } from "fs";
import { uptime as osUptimeSeconds } from "os";

const PREFIX = "[host-restart-restore]";

function compact(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  );
}

function elapsedMs(fromIso, toIso) {
  const from = Date.parse(fromIso || "");
  const to = Date.parse(toIso || "");
  return Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, to - from) : null;
}

export function writeRestorePassHeader(
  logPath,
  {
    restoreId,
    trigger,
    stack,
    startedAt,
    hostUptimeSeconds = process.uptime(),
    osUptimeSecondsValue = osUptimeSeconds(),
  }
) {
  writeFileSync(
    logPath,
    [
      `${PREFIX} started ${restoreId}`,
      `trigger=${trigger}`,
      `stack=${stack}`,
      `started_at=${startedAt}`,
      `os_uptime_s=${Math.round(osUptimeSecondsValue)}`,
      `host_uptime_s=${Math.round(hostUptimeSeconds)}`,
      "",
    ].join("\n"),
    { encoding: "utf8", mode: 0o600 }
  );
  return logPath;
}

// One Session's restore, from queue to its end. `diagnostic` is the Session's
// last [provider-startup] lifecycle line (ready or failure), when it started.
export function formatRestoreSessionLine({
  sessionId,
  sessionName = null,
  provider = null,
  outcome,
  reason = null,
  queuedAt = null,
  startedAt = null,
  settledAt,
  stoppedByHostAt = null,
  diagnostic = null,
}) {
  return `${PREFIX} session ${JSON.stringify(
    compact({
      session_id: sessionId,
      session_name: sessionName,
      provider,
      outcome,
      reason,
      attempt_id: diagnostic?.attempt_id ?? null,
      queued_at: queuedAt,
      started_at: startedAt,
      settled_at: settledAt,
      queue_wait_ms: elapsedMs(queuedAt, startedAt),
      restore_ms: elapsedMs(startedAt, settledAt),
      stopped_by_host_at: stoppedByHostAt,
      readiness_stage_timings: diagnostic?.readiness_stage_timings ?? null,
      readiness_total_ms: diagnostic?.readiness_total_ms ?? null,
    })
  )}`;
}

export function appendRestoreSessionLine(logPath, fields) {
  if (!logPath) return null;
  appendFileSync(logPath, `${formatRestoreSessionLine(fields)}\n`, "utf8");
  return logPath;
}

export function appendRestorePassSummary(
  logPath,
  { restoreId, status, completedAt, counts }
) {
  if (!logPath) return null;
  appendFileSync(
    logPath,
    [
      `${PREFIX} completed ${restoreId}`,
      `status=${status}`,
      `completed_at=${completedAt}`,
      `counts=${JSON.stringify(counts || {})}`,
      "",
    ].join("\n"),
    "utf8"
  );
  return logPath;
}
