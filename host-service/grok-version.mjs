import { execFileSync } from "node:child_process";

export const MINIMUM_SUPPORTED_GROK_VERSION = "1.0.25";

function parseTriplet(value) {
  const match = String(value || "").match(
    /(?:^|\s)(\d+)\.(\d+)\.(\d+)(?:\s|$)/
  );
  if (!match) return null;
  return match.slice(1).map((part) => Number(part));
}

export function parseGrokVersionOutput(output) {
  const normalized = typeof output === "string" ? output.trim() : "";
  const version = parseTriplet(normalized);
  if (!version || !/^grok\s+/i.test(normalized)) return null;
  return {
    version: version.join("."),
    versionParts: version,
    output: normalized,
  };
}

export function compareGrokVersions(left, right) {
  const leftParts = Array.isArray(left) ? left : parseTriplet(left);
  const rightParts = Array.isArray(right) ? right : parseTriplet(right);
  if (!leftParts || !rightParts) {
    throw new Error("Grok versions must use major.minor.patch format");
  }
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] < rightParts[index] ? -1 : 1;
    }
  }
  return 0;
}

export function inspectGrokCommandVersion(command, options = {}) {
  const execFn = options.execFileSyncFn || execFileSync;
  let output;
  try {
    output = execFn(command, ["--no-auto-update", "--version"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: options.timeoutMs || 2_000,
    });
  } catch (error) {
    return {
      status: "version_probe_failed",
      supported: false,
      update_required: false,
      version: null,
      minimum_version: MINIMUM_SUPPORTED_GROK_VERSION,
      notice:
        "The official Grok CLI version could not be verified. Oysterun will not start this provider until Grok reports a supported version.",
      error_code: error?.code || "grok_version_probe_failed",
    };
  }
  const parsed = parseGrokVersionOutput(output);
  if (!parsed) {
    return {
      status: "invalid_version_output",
      supported: false,
      update_required: false,
      version: null,
      minimum_version: MINIMUM_SUPPORTED_GROK_VERSION,
      notice:
        "The configured command did not return an official Grok version. Oysterun will not start this provider.",
    };
  }
  const updateRequired =
    compareGrokVersions(parsed.versionParts, MINIMUM_SUPPORTED_GROK_VERSION) <
    0;
  return {
    status: updateRequired ? "update_required" : "supported",
    supported: !updateRequired,
    update_required: updateRequired,
    version: parsed.version,
    minimum_version: MINIMUM_SUPPORTED_GROK_VERSION,
    notice: updateRequired
      ? `Grok ${parsed.version} is unsupported. Update the official Grok CLI to ${MINIMUM_SUPPORTED_GROK_VERSION} or newer, then retry. Oysterun will not start this provider.`
      : null,
  };
}

export function createUnsupportedGrokVersionError(versionStatus) {
  const status = versionStatus || {};
  const error = new Error(
    status.notice ||
      `Grok ${MINIMUM_SUPPORTED_GROK_VERSION} or newer is required. Oysterun will not start this provider.`
  );
  error.code =
    status.status === "update_required"
      ? "grok_update_required"
      : "grok_version_unsupported";
  error.statusCode = 503;
  error.providerId = "xai";
  error.version = status.version || null;
  error.minimumVersion = MINIMUM_SUPPORTED_GROK_VERSION;
  error.versionStatus = status.status || "unknown";
  return error;
}
