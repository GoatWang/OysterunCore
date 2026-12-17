import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getHostRuntimeDiagnosticsPath } from "./host-runtime-diagnostics.mjs";

const DEFAULT_DAILY_RECORD_LIMIT = 5_000;
const NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

export const RESPONSIVENESS_DIAGNOSTICS_NAME = "ui-responsiveness";

export function durableDiagnosticFileName(name, day) {
  return `${name}-${day}.jsonl`;
}

// P599: records an investigation needs days later. Each UTC day has its own file next
// to the Host runtime diagnostics and its own daily limit, so other diagnostics cannot
// use it up; log retention removes a day file only by age (log-retention.mjs).
export function createDurableDailyDiagnostic({
  name,
  directory = () => dirname(getHostRuntimeDiagnosticsPath()),
  now = Date.now,
  dailyRecordLimit = DEFAULT_DAILY_RECORD_LIMIT,
} = {}) {
  if (!NAME_PATTERN.test(name || "")) {
    throw new Error("Durable diagnostic name must be a lowercase file-name stem");
  }
  let dailyState = null;
  const append = (day, payload) => {
    const folder = directory();
    const path = join(folder, durableDiagnosticFileName(name, day));
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      appendFileSync(
        path,
        `${JSON.stringify({
          schema_version: 1,
          written_at: new Date(now()).toISOString(),
          pid: process.pid,
          ...payload,
          raw_secret_material_exposed: false,
        })}\n`,
        { encoding: "utf8", mode: 0o600 }
      );
      return { written: true, path };
    } catch (err) {
      console.warn(`[oysterun-host] Durable diagnostic write failed: ${err.message}`);
      return { written: false, path, error: err.message };
    }
  };
  return function record(payload) {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (!dailyState || dailyState.day !== day) {
      dailyState = { day, written: 0, exhaustionWritten: false };
    }
    if (dailyState.written >= dailyRecordLimit) {
      if (!dailyState.exhaustionWritten) {
        dailyState.exhaustionWritten = true;
        append(day, {
          level: "warn",
          kind: "durable_diagnostic_daily_limit_reached",
          context: { name, utc_day: day, daily_record_limit: dailyRecordLimit },
        });
      }
      return { written: false, daily_budget_exhausted: true };
    }
    dailyState.written += 1;
    return append(day, payload);
  };
}
