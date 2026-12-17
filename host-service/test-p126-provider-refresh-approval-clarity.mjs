// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getProviderReasoningEffortOptions,
} from "./config.mjs";
import {
  extractClaudeAcpEffortConfig,
  extractClaudeAcpModelConfig,
} from "./claude-acp-model-discovery.mjs";
import { normalizeProviderModelCatalog } from "./provider-model-params.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const styles = readFileSync(join(root, "dev/client/web/src/styles.css"), "utf8");
const config = readFileSync(join(here, "config.mjs"), "utf8");
const providerContract = readFileSync(
  join(root, "docs/routec/provider_contract.md"),
  "utf8"
);
const formFields = readFileSync(
  join(root, "docs/routec/form_UI_fields.md"),
  "utf8"
);
const paramMapping = readFileSync(join(root, "docs/_PARAM_MAPPING.md"), "utf8");

const claudeSonnetEffort = extractClaudeAcpEffortConfig([
  {
    id: "effort",
    category: "thought_level",
    currentValue: "high",
    options: ["default", "low", "high"],
  },
]);
const claudeOpusEffort = extractClaudeAcpEffortConfig([
  {
    id: "effort",
    category: "thought_level",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "medium", name: "Medium" },
      { value: "max", name: "Max" },
    ],
  },
]);
assert.deepEqual(claudeSonnetEffort, {
  reasoningEffortOptions: ["auto", "low", "high"],
  defaultReasoningEffort: "high",
});
assert.deepEqual(claudeOpusEffort, {
  reasoningEffortOptions: ["auto", "medium", "max"],
  defaultReasoningEffort: "auto",
});
const refreshedClaudeCatalog = extractClaudeAcpModelConfig(
  [
    {
      id: "model",
      category: "model",
      currentValue: "claude-sonnet-current",
      options: [
        { value: "claude-sonnet-current", name: "Claude Sonnet Current" },
        { value: "claude-opus-current", name: "Claude Opus Current" },
      ],
    },
  ],
  new Map([
    ["claude-sonnet-current", claudeSonnetEffort],
    ["claude-opus-current", claudeOpusEffort],
  ])
);
for (const modelId of ["claude-sonnet-current"]) {
  assert.deepEqual(
    refreshedClaudeCatalog.models.find((entry) => entry.id === modelId)
      ?.reasoningEffortOptions,
    ["auto", "low", "high"],
    `${modelId}: Claude refresh must retain model-specific ACP effort options`
  );
}
for (const modelId of ["claude-opus-current"]) {
  assert.deepEqual(
    refreshedClaudeCatalog.models.find((entry) => entry.id === modelId)
      ?.reasoningEffortOptions,
    ["auto", "medium", "max"],
    `${modelId}: Claude refresh must propagate ACP effort options to aliases`
  );
}

for (const marker of [
  "select.fixed-control-disabled:disabled",
  'select[data-oysterun-fixed-control-state="fixed"]:disabled',
  "cursor: not-allowed",
  ".fixed-control-hint",
]) {
  assert.ok(styles.includes(marker), `styles: missing ${marker}`);
}

const maxModelStart = config.indexOf('model: "gpt-5.4"');
const maxModelEnd = config.indexOf("\n    }),", maxModelStart);
const maxModelCatalog = config.slice(maxModelStart, maxModelEnd);
assert.ok(maxModelStart >= 0, "gpt-5.4 catalog entry is missing");
assert.match(
  maxModelCatalog,
  /reasoning_effort: "max"/
);

const expectedCodexEfforts = ["low", "medium", "high", "max"];
for (const modelId of ["gpt-5.4"]) {
  assert.deepEqual(
    getProviderReasoningEffortOptions("codex", modelId),
    ["low", "medium", "high"],
    `${modelId}: static product catalog must expose its current values`
  );
}

const refreshedCodexCatalog = normalizeProviderModelCatalog("codex", [
  {
    id: "gpt-5.5",
    defaultReasoningEffort: "medium",
    reasoningEffortOptions: ["none", "low", "medium", "high", "xhigh"],
  },
  {
    id: "gpt-5.4-mini",
    defaultReasoningEffort: "medium",
    reasoningEffortOptions: ["none", "low", "medium", "high", "xhigh"],
  },
]);
for (const modelId of ["gpt-5.5", "gpt-5.4-mini"]) {
  assert.deepEqual(
    refreshedCodexCatalog.find((entry) => entry.id === modelId)
      ?.reasoningEffortOptions,
    expectedCodexEfforts,
    `${modelId}: refreshed native catalog must omit none and map xhigh to max`
  );
}

assert.match(providerContract, /complete model catalog/);
assert.match(providerContract, /Reasoning Effort controls/);
assert.match(providerContract, /ACP `configOptions`/);
assert.match(formFields, /explicitly grey, disabled/);
assert.match(paramMapping, /explicitly grey\/disabled/);

console.log("P126_PROVIDER_REFRESH_APPROVAL_CLARITY_PASS");
