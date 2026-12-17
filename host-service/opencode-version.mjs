import { execFileSync } from "node:child_process";

// P486: OpenCode version line and the versions Oysterun has checked.
// `opencode --version` prints the bare version on 1.x (`1.19.5`) and
// `opencode v2.3.2` on 2.x (P643, real 2.3.2 on 2026-11-22).

// The OpenCode version whose `opencode export` records and ACP shapes were
// verified on a real install (P486 research, 2026-11-08 and 2026-11-12).
export const OPENCODE_VERIFIED_VERSION = "1.19.5";

function parseTriplet(value) {
  const match = String(value || "").trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/);
  return match ? match.slice(1, 4).map(Number) : null;
}

export function parseOpencodeVersionOutput(output) {
  const lines = String(output || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const parts = lines.length ? parseTriplet(lines[lines.length - 1].replace(/^opencode\s+/i, "")) : null;
  return parts ? { version: parts.join("."), versionParts: parts } : null;
}

export function compareOpencodeVersions(left, right) {
  const a = Array.isArray(left) ? left : parseTriplet(left);
  const b = Array.isArray(right) ? right : parseTriplet(right);
  if (!a || !b) throw new Error("OpenCode versions must use major.minor.patch format");
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

export function inspectOpencodeCommandVersion(command, options = {}) {
  const execFn = options.execFileSyncFn || execFileSync;
  let output;
  try {
    output = execFn(command, ["--version"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: options.timeoutMs || 5_000,
      env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: "1" },
    });
  } catch (error) {
    return { status: "version_probe_failed", version: null, error_code: error?.code || "opencode_version_probe_failed" };
  }
  const parsed = parseOpencodeVersionOutput(output);
  if (!parsed) return { status: "invalid_version_output", version: null };
  return { status: "detected", version: parsed.version };
}
