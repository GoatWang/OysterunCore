// P774: thread config keys that only older Codex releases recognise. Checked
// against the openai/codex sources (config_toml.rs at each rust-v tag):
// - `tools.view_image` exists up to 0.130.0 and is gone in 0.131.0; newer Codex
//   keeps its image viewer on by default ([features].view_image).
// - `model_supports_reasoning_summaries` exists up to 0.144.0 and is gone in
//   0.145.0; `model_reasoning_summary` is still recognised.
// Newer Codex ignores both and warns "unrecognized configuration settings".
// When the version cannot be read the keys are sent as before.
const TOOLS_VIEW_IMAGE_REMOVED_IN = [0, 131, 0];
const REASONING_SUMMARIES_SUPPORT_REMOVED_IN = [0, 145, 0];

function parseTriple(match) {
  return match ? match.slice(1, 4).map(Number) : null;
}

function before(version, limit) {
  for (let i = 0; i < 3; i++) {
    if (version[i] !== limit[i]) return version[i] < limit[i];
  }
  return false;
}

// app-server initialize result `userAgent`, e.g. "codex_cli_rs/0.174.0 (Mac OS 26.1.0; arm64) ...".
export function parseCodexUserAgentVersion(userAgent) {
  return parseTriple(/^[^/\s]+\/(\d+)\.(\d+)\.(\d+)/.exec(String(userAgent || "")));
}

// `codex --version` output, e.g. "codex-cli 0.174.0".
export function parseCodexCliVersion(versionLine) {
  return parseTriple(/\bcodex-cli\s+(\d+)\.(\d+)\.(\d+)/.exec(String(versionLine || "")));
}

export function codexAcceptsToolsViewImage(version) {
  return !version || before(version, TOOLS_VIEW_IMAGE_REMOVED_IN);
}

export function codexAcceptsReasoningSummariesSupport(version) {
  return !version || before(version, REASONING_SUMMARIES_SUPPORT_REMOVED_IN);
}
