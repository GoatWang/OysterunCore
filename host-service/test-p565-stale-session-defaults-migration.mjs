// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P565 (Beta test-health sweep): the config loader rewrites exact legacy session defaults
// (the dangerous bootstrap variants and the old gpt-5-codex Codex defaults) to the current
// defaults. Since P370 the normalizer adds model_selection_source and keeps a missing
// reasoning_effort as null, so the exact comparison matched nothing and these defaults
// stayed. A provider-default selection and a user's own changed values are kept.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const root = mkdtempSync(join(tmpdir(), "p565-stale-defaults-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
const hostConfig = await import("./config.mjs");

test.after(() => rmSync(root, { recursive: true, force: true }));

const legacyClaude = {
  model: "opus",
  permission_mode: "bypassPermissions",
  allow_dangerously_skip_permissions: true,
  dangerous_mode: true,
  image_input_enabled: true,
};
const legacyCodex = {
  model: "gpt-5-codex",
  approval_policy: "never",
  sandbox_mode: "danger-full-access",
  dangerous_mode: true,
  search_enabled: false,
  image_input_enabled: false,
  provider_profile: null,
  provider_args: [],
  provider_commands: [],
  provider_config_overrides: {},
};

function readWith(sessionDefaults) {
  mkdirSync(dirname(hostConfig.getConfigPath()), { recursive: true });
  writeFileSync(
    hostConfig.getConfigPath(),
    `${JSON.stringify({ port: 19999, ...(sessionDefaults ? { session_defaults: sessionDefaults } : {}) }, null, 2)}\n`
  );
  return hostConfig.readConfig().session_defaults;
}

test("P565 legacy dangerous Claude and Codex defaults are rewritten to the current defaults", () => {
  // The current defaults as a fresh Host reads them (normalized, as readConfig returns them).
  const canonical = readWith(undefined);
  const migrated = readWith({ default_provider: "claude", interface_type: "coding", claude: legacyClaude, codex: legacyCodex });
  assert.deepEqual(migrated.claude, canonical.claude);
  assert.deepEqual(migrated.codex, canonical.codex);
  // Saved: the bytes on disk after that one read already hold the rewritten values (a
  // second readConfig would re-run the migration and prove nothing). The file leaves out
  // the fixed permission fields (de331cfd9), so only the rewritten values are compared.
  const raw = JSON.parse(readFileSync(hostConfig.getConfigPath(), "utf8")).session_defaults;
  for (const provider of ["claude", "codex"]) {
    assert.equal(raw[provider].model, null, `${provider} model is saved as the provider default`);
    assert.equal(raw[provider].dangerous_mode, false, `${provider} dangerous_mode is saved off`);
  }
  assert.equal(raw.claude.allow_dangerously_skip_permissions, false, "the Claude switch is saved off");
  assert.doesNotMatch(JSON.stringify(raw), /"opus"|"gpt-5-codex"/, "no legacy model is left on disk");
});

test("P565 a user's own changed values and a provider-default selection are not legacy defaults", () => {
  const changed = readWith({ claude: { ...legacyClaude, model: "sonnet" } });
  assert.equal(changed.claude.model, "sonnet");
  assert.equal(changed.claude.dangerous_mode, true, "only the exact legacy shape is rewritten");
  const providerDefault = readWith({ claude: { ...legacyClaude, model_selection_source: "provider_default" } });
  assert.equal(providerDefault.claude.permission_mode, "bypassPermissions");
  assert.equal(providerDefault.claude.dangerous_mode, true);
});

const narrowerCodexShapes = [
  { approval_policy: "never", sandbox_mode: "workspace-write", dangerous_mode: false },
  { approval_policy: "never", sandbox_mode: "workspace-write", dangerous_mode: true },
  { approval_policy: "on-request", sandbox_mode: "workspace-write", dangerous_mode: false },
];

test("P565 a rewrite never widens Codex permissions: the three workspace-write shapes are not rewritten", () => {
  // The Assistant's decision 317c58df (variant B). In ordinary mode the Host reads every
  // Codex approval/sandbox as the fixed provider permission policy (de331cfd9), with or
  // without this migration; the migration must leave the rest of these shapes as saved.
  for (const narrower of narrowerCodexShapes) {
    const savedInput = { ...legacyCodex, ...narrower };
    const read = readWith({ codex: savedInput }).codex;
    for (const [key, value] of Object.entries(savedInput)) {
      if (key === "approval_policy" || key === "sandbox_mode") continue;
      assert.equal(JSON.stringify(read[key]), JSON.stringify(value), `${JSON.stringify(narrower)}: ${key}`);
    }
    assert.equal(read.approval_policy, "never", "fixed provider permission policy (de331cfd9)");
    assert.equal(read.sandbox_mode, "danger-full-access", "fixed provider permission policy (de331cfd9)");
  }
});

test("P565 with the provider-permission Debug switch, the three workspace-write shapes read back exactly as saved", () => {
  hostConfig.writeDebugConfig({ provider_permission: { debug_mode_dropdown_enable: true } });
  try {
    for (const narrower of narrowerCodexShapes) {
      const savedInput = { ...legacyCodex, ...narrower };
      const read = readWith({ codex: savedInput }).codex;
      // Every saved value is unchanged; a read adds only model_selection_source and (when
      // missing) reasoning_effort, as for every config.
      for (const [key, value] of Object.entries(savedInput)) {
        assert.equal(JSON.stringify(read[key]), JSON.stringify(value), `${JSON.stringify(narrower)}: ${key}`);
      }
      assert.deepEqual(
        Object.keys(read).filter((key) => !(key in savedInput)).sort(),
        ["model_selection_source", "reasoning_effort"]
      );
    }
  } finally {
    hostConfig.writeDebugConfig({ provider_permission: { debug_mode_dropdown_enable: false } });
  }
});
