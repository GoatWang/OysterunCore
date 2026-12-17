import { execFile } from "node:child_process";

// P541: `agy acp` first appeared in the Antigravity CLI 1.5.0, and 1.5.1 made
// every available model reachable from an ACP client (official changelog);
// Oysterun's model list needs 1.5.1, so an older agy is "update required".
export const MINIMUM_SUPPORTED_AGY_VERSION = "1.5.1";

function parseTriplet(value) {
  const match = String(value || "").match(/(?:^|[^\d.])(\d+)\.(\d+)\.(\d+)(?![\d.])/);
  if (!match) return null;
  return match.slice(1).map((part) => Number(part));
}

export function parseAgyVersionOutput(output) {
  const parts = parseTriplet(typeof output === "string" ? output.trim() : "");
  return parts ? { version: parts.join("."), versionParts: parts } : null;
}

export function agyVersionIsTooOld(versionParts) {
  const minimum = parseTriplet(MINIMUM_SUPPORTED_AGY_VERSION);
  for (let index = 0; index < 3; index += 1) {
    if (versionParts[index] !== minimum[index]) return versionParts[index] < minimum[index];
  }
  return false;
}

export function agyUpdateRequiredMessage(version) {
  return `The Antigravity CLI (agy) ${version || "on this Host"} is too old for Oysterun. Update it to ${MINIMUM_SUPPORTED_AGY_VERSION} or newer, then retry.`;
}

// The version reported by `agy --version`; null when agy does not report a
// recognizable version, in which case nothing is judged too old. Asynchronous:
// it runs inside the Host process, so a slow agy must not block other requests.
export async function inspectAgyCommandVersion(command, options = {}) {
  const execFn = options.execFileFn || execFile;
  const output = await new Promise((resolve, reject) => {
    execFn(
      command,
      ["--version"],
      {
        encoding: "utf-8",
        env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
        timeout: options.timeoutMs || 5_000,
        windowsHide: true,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    );
  });
  const parsed = parseAgyVersionOutput(output);
  if (!parsed) return null;
  return { version: parsed.version, update_required: agyVersionIsTooOld(parsed.versionParts) };
}
