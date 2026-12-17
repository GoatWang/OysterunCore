// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  getProviderReasoningEffortOptions,
  normalizeSessionDefaults,
} from "./config.mjs";
import {
  resolveAgentRuntimeConfig,
  resolveAgentSessionProfileConfig,
} from "./agent-config.mjs";
import { CodexAppServerSession } from "./adapters/codex-app-server-adapter.mjs";
import { ClaudeCodeSession } from "./adapters/claude-code-adapter.mjs";
import { writeProviderModelParams, normalizeProviderModelParams } from "./provider-model-params.mjs";
import { buildRuntimeOverridesFromBody } from "./scheduler-setup-snapshot-contract.mjs";

const STABLE_SONNET_MODEL = "claude-sonnet-4-20250514";
writeProviderModelParams({ provider_models: {
  claude: { models: [{ id: STABLE_SONNET_MODEL, reasoningEffortOptions: ["low", "medium", "high"], defaultReasoningEffort: "high" }] },
  codex: { models: ["gpt-5.4-mini", "gpt-5.5"].map(id => ({ id, reasoningEffortOptions: ["low", "medium", "high", "max"], defaultReasoningEffort: "high" })) },
} });

function writeAgentConfig(folderPath, config) {
  const configDir = join(folderPath, ".oysterun");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.json"), `${JSON.stringify(config)}\n`);
}

test("P124 R01/R02 preserve stable Claude model and explicit low reasoning", async () => {
  const folderPath = mkdtempSync(join(tmpdir(), "oysterun-p124-claude-"));
  try {
    writeAgentConfig(folderPath, {
      interface: {
        type: "coding",
        provider: "claude",
        model: STABLE_SONNET_MODEL,
        reasoning_effort: "low",
        permission_mode: "plan",
      },
      permissions: {
        allowed_paths: ["."],
      },
    });

    const overrides = buildRuntimeOverridesFromBody(
      {
        provider: "claude",
        model: STABLE_SONNET_MODEL,
        reasoning_effort: "low",
        permission_mode: "plan",
      },
      "claude"
    );
    const resolved = resolveAgentRuntimeConfig(folderPath, overrides);
    assert.equal(resolved.runtime.model, STABLE_SONNET_MODEL);
    assert.equal(resolved.runtime.reasoningEffort, "low");
    assert.equal(resolved.runtime.reasoningEffortSource, "override");

    const profile = resolveAgentSessionProfileConfig(
      folderPath,
      "claude",
      STABLE_SONNET_MODEL
    );
    assert.equal(profile.fields.model.value, STABLE_SONNET_MODEL);
    assert.equal(profile.fields.reasoning_effort.value, "low");

    const requests = [];
    const fakeSession = {
      model: STABLE_SONNET_MODEL,
      providerSessionId: "p124-claude-provider-session",
      configOptions: [
        {
          id: "model",
          label: "Model",
          options: [
            { id: "default", label: "Default", isDefault: true },
            { id: STABLE_SONNET_MODEL, label: "Claude Sonnet 4" },
          ],
        },
      ],
      rpc: {
        request(method, params) {
          requests.push({ method, params });
          return Promise.resolve({});
        },
      },
      emit() {},
    };
    await ClaudeCodeSession.prototype.applyConfiguredModel.call(fakeSession);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "session/set_config_option");
    assert.equal(requests[0].params.value, STABLE_SONNET_MODEL);
  } finally {
    rmSync(folderPath, { recursive: true, force: true });
  }
});

test("P124 R01 rejects unsupported stale Claude identifiers explicitly", () => {
  const folderPath = mkdtempSync(join(tmpdir(), "oysterun-p124-claude-stale-"));
  try {
    writeAgentConfig(folderPath, {
      interface: {
        type: "coding",
        provider: "claude",
      },
      permissions: {
        allowed_paths: ["."],
      },
    });
    const overrides = buildRuntimeOverridesFromBody(
      {
        provider: "claude",
        model: "claude-sonnet-4-20240101",
        reasoning_effort: "low",
      },
      "claude"
    );
    assert.throws(
      () => resolveAgentRuntimeConfig(folderPath, overrides),
      /Model "claude-sonnet-4-20240101" is not in the current Claude provider catalog/
    );
  } finally {
    rmSync(folderPath, { recursive: true, force: true });
  }
});

test("P124 R03 keeps Codex reasoning values catalog-driven in product vocabulary", () => {
  // The legacy config helper has no seeded models after P370; live params below carry max.
  assert.deepEqual(getProviderReasoningEffortOptions("codex", "gpt-5.4-mini"), [
    "low",
    "medium",
    "high",
  ]);
  assert.deepEqual(getProviderReasoningEffortOptions("codex", "gpt-5.5"), [
    "low",
    "medium",
    "high",
  ]);

  const normalizedDefaults = normalizeSessionDefaults({
    default_provider: "codex",
    codex: {
      model: "gpt-5.5",
      reasoning_effort: "max",
      approval_policy: "never",
      sandbox_mode: "danger-full-access",
    },
  });
  assert.equal(normalizedDefaults.codex.reasoning_effort, "max");

  const params = normalizeProviderModelParams({
    provider_models: {
      codex: {
        models: [
          {
            id: "gpt-standard",
            reasoning_effort_options: ["minimal", "low", "medium", "high"],
            default_reasoning_effort: "minimal",
          },
          {
            id: "gpt-expanded",
            reasoning_effort_options: [
              "minimal",
              "low",
              "medium",
              "high",
              "xhigh",
            ],
            default_reasoning_effort: "xhigh",
          },
        ],
      },
    },
  });
  assert.deepEqual(
    params.provider_models.codex.models[0].reasoningEffortOptions,
    ["low", "medium", "high"]
  );
  assert.deepEqual(
    params.provider_models.codex.models[1].reasoningEffortOptions,
    ["low", "medium", "high", "max"]
  );
  assert.equal(
    params.provider_models.codex.models[1].defaultReasoningEffort,
    "max"
  );

  const nativeConfig = CodexAppServerSession.prototype.buildThreadConfig.call({
    native: { configOverrides: {} },
    model: "gpt-5.5",
    reasoningEffort: "max",
    reasoningEffortSource: "config",
    searchEnabled: false,
    imageInputEnabled: false,
  });
  assert.equal(nativeConfig.model_reasoning_effort, "xhigh");

  const miniMaxConfig = CodexAppServerSession.prototype.buildThreadConfig.call({
    native: { configOverrides: {} },
    model: "gpt-5.4-mini",
    reasoningEffort: "max",
    reasoningEffortSource: "config",
    searchEnabled: false,
    imageInputEnabled: false,
  });
  assert.equal(miniMaxConfig.model_reasoning_effort, "xhigh");

  assert.deepEqual(
    buildRuntimeOverridesFromBody(
      {
        provider: "codex",
        model: "gpt-5.4-mini",
        reasoning_effort: "xhigh",
      },
      "codex"
    ),
    {
      provider: "codex",
      model: "gpt-5.4-mini",
      reasoningEffort: "max",
    }
  );
});
