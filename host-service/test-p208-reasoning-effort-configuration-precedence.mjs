// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveAgentRuntimeConfig } from "./agent-config.mjs";
import { readConfig } from "./config.mjs";
import {
  resolveProviderModelCatalogSelection,
  validateExplicitProviderReasoningEffort,
} from "./provider-registry.mjs";

const CODEX_MODEL = "gpt-5.6-sol";
const DYNAMIC_CODEX_MODEL = "gpt-p208-dynamic";
const MODEL_CHANGE_TARGET = "gpt-p208-new";
const CLAUDE_MODEL = "claude-sonnet-4-20250514";

function catalogFixture(codexOptions = ["low", "medium", "high", "max"]) {
  return {
    version: 1,
    provider_models: {
      codex: {
        source: "p208_focused_matrix",
        models: [
          {
            id: "gpt-5.5",
            label: "GPT 5.5",
            reasoningEffortOptions: ["low", "medium", "high", "max"],
            defaultReasoningEffort: "max",
          },
          {
            id: CODEX_MODEL,
            label: "GPT 5.6 Sol",
            reasoningEffortOptions: codexOptions,
            defaultReasoningEffort: "low",
            isDefault: true,
          },
          {
            id: DYNAMIC_CODEX_MODEL,
            label: "P208 Dynamic",
            reasoningEffortOptions: ["medium", "high"],
            defaultReasoningEffort: "medium",
          },
          {
            id: MODEL_CHANGE_TARGET,
            label: "P208 Model Change",
            reasoningEffortOptions: ["low", "medium"],
            defaultReasoningEffort: "low",
          },
        ],
      },
      claude: {
        source: "p208_focused_matrix",
        models: [
          {
            id: CLAUDE_MODEL,
            label: "Claude Sonnet 4",
            reasoningEffortOptions: ["low", "medium", "high"],
            defaultReasoningEffort: "low",
            isDefault: true,
          },
        ],
      },
    },
  };
}

const receipts = [];

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function snapshotFiles(paths) {
  return Object.fromEntries(
    paths.map((path) => [path, existsSync(path) ? readFileSync(path) : null])
  );
}

function assertSnapshotEqual(before, after) {
  assert.deepEqual(Object.keys(after), Object.keys(before));
  for (const path of Object.keys(before)) {
    if (before[path] === null || after[path] === null) {
      assert.equal(after[path], before[path], `${path} existence changed`);
    } else {
      assert.ok(after[path].equals(before[path]), `${path} bytes changed`);
    }
  }
}

function agentConfig(provider, model, reasoningEffort) {
  const interfaceConfig = { type: "coding", provider, model };
  if (reasoningEffort !== undefined) {
    interfaceConfig.reasoning_effort = reasoningEffort;
  }
  return {
    interface: interfaceConfig,
    permissions: { allowed_paths: ["."] },
  };
}

async function withFixture(
  { hostConfig = {}, folderConfig = null, catalog = catalogFixture() },
  operation
) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p208-precedence-"));
  const hostDir = join(root, "host");
  const folder = join(root, "agent");
  const folderConfigDir = join(folder, ".oysterun");
  const hostConfigPath = join(hostDir, "config.json");
  const paramsPath = join(hostDir, "params.json");
  const folderConfigPath = join(folderConfigDir, "config.json");
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  try {
    mkdirSync(hostDir, { recursive: true });
    mkdirSync(folderConfigDir, { recursive: true });
    writeJson(hostConfigPath, { port: 49208, default_browse_path: folder, ...hostConfig });
    writeJson(paramsPath, catalog);
    if (folderConfig !== null) writeJson(folderConfigPath, folderConfig);
    const fixturePaths = [hostConfigPath, paramsPath, folderConfigPath];
    process.env.OYSTERUN_CONFIG_DIR = hostDir;
    readConfig();
    const before = snapshotFiles(fixturePaths);
    const receipt = await operation({ folder });
    assertSnapshotEqual(before, snapshotFiles(fixturePaths));
    return { ...receipt, fixtureBytesChanged: false };
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
}

function optionsFor(resolved, model) {
  return resolved.runtime.providerInfo.models.find(({ id }) => id === model)
    .reasoningEffortOptions;
}

function resolvedReceipt(row, resolved) {
  return {
    row,
    provider: resolved.runtime.provider,
    model: resolved.runtime.model,
    effort: resolved.runtime.reasoningEffort,
    source: resolved.runtime.reasoningEffortSource,
    catalogOptions: optionsFor(resolved, resolved.runtime.model),
  };
}

function assertResolved(receipt, expected) {
  for (const key of ["provider", "model", "effort", "source"]) {
    assert.equal(receipt[key], expected[key], `${receipt.row} ${key}`);
  }
  assert.deepEqual(receipt.catalogOptions, expected.catalogOptions);
  assert.equal(receipt.fixtureBytesChanged, false);
}

test("P208 focused reasoning-effort precedence matrix", async (t) => {
  await t.test("R01 absent override preserves folder max", async () => {
    const receipt = await withFixture(
      { folderConfig: agentConfig("codex", CODEX_MODEL, "max") },
      ({ folder }) => {
        assert.equal(
          validateExplicitProviderReasoningEffort(
            "codex",
            CODEX_MODEL,
            undefined
          ),
          null
        );
        return resolvedReceipt("R01", resolveAgentRuntimeConfig(folder));
      }
    );
    assertResolved(receipt, {
      provider: "codex",
      model: CODEX_MODEL,
      effort: "max",
      source: "config",
      catalogOptions: ["low", "medium", "high", "max"],
    });
    receipts.push(receipt);
  });

  await t.test("R02 absent override preserves folder medium", async () => {
    const receipt = await withFixture(
      { folderConfig: agentConfig("codex", CODEX_MODEL, "medium") },
      ({ folder }) =>
        resolvedReceipt("R02", resolveAgentRuntimeConfig(folder))
    );
    assertResolved(receipt, {
      provider: "codex",
      model: CODEX_MODEL,
      effort: "medium",
      source: "config",
      catalogOptions: ["low", "medium", "high", "max"],
    });
    receipts.push(receipt);
  });

  await t.test("R03 explicit high overrides folder max", async () => {
    const receipt = await withFixture(
      { folderConfig: agentConfig("codex", CODEX_MODEL, "max") },
      ({ folder }) =>
        resolvedReceipt(
          "R03",
          resolveAgentRuntimeConfig(folder, { reasoningEffort: "high" })
        )
    );
    assertResolved(receipt, {
      provider: "codex",
      model: CODEX_MODEL,
      effort: "high",
      source: "override",
      catalogOptions: ["low", "medium", "high", "max"],
    });
    receipts.push(receipt);
  });

  await t.test("R04 absent folder effort ignores legacy Host max and uses official provider default (P812)", async () => {
    const receipt = await withFixture(
      {
        hostConfig: {
          session_defaults: {
            default_provider: "codex",
            codex: { model: CODEX_MODEL, reasoning_effort: "max" },
          },
        },
        folderConfig: agentConfig("codex", CODEX_MODEL, undefined),
      },
      ({ folder }) =>
        resolvedReceipt("R04", resolveAgentRuntimeConfig(folder))
    );
    assertResolved(receipt, {
      provider: "codex",
      model: CODEX_MODEL,
      effort: "low",
      source: "default",
      catalogOptions: ["low", "medium", "high", "max"],
    });
    receipts.push({ ...receipt, configOrigin: "official_provider_default" });
  });

  await t.test("R05 all effort sources absent selects catalog default", async () => {
    const catalog = catalogFixture();
    catalog.provider_models.codex.models =
      catalog.provider_models.codex.models.filter(
        ({ id }) => id !== "gpt-5.5"
      );
    const receipt = await withFixture(
      {
        folderConfig: agentConfig("codex", CODEX_MODEL, undefined),
        catalog,
      },
      ({ folder }) =>
        resolvedReceipt("R05", resolveAgentRuntimeConfig(folder))
    );
    assertResolved(receipt, {
      provider: "codex",
      model: CODEX_MODEL,
      effort: "low",
      source: "default",
      catalogOptions: ["low", "medium", "high", "max"],
    });
    receipts.push(receipt);
  });

  await t.test("R06 dynamic model preserves valid folder effort", async () => {
    const receipt = await withFixture(
      {
        folderConfig: agentConfig("codex", DYNAMIC_CODEX_MODEL, "high"),
      },
      ({ folder }) =>
        resolvedReceipt("R06", resolveAgentRuntimeConfig(folder))
    );
    assertResolved(receipt, {
      provider: "codex",
      model: DYNAMIC_CODEX_MODEL,
      effort: "high",
      source: "config",
      catalogOptions: ["medium", "high"],
    });
    receipts.push(receipt);
  });

  await t.test("R07 Claude folder effort wins over catalog default", async () => {
    const receipt = await withFixture(
      { folderConfig: agentConfig("claude", CLAUDE_MODEL, "high") },
      ({ folder }) =>
        resolvedReceipt("R07", resolveAgentRuntimeConfig(folder))
    );
    assertResolved(receipt, {
      provider: "claude",
      model: CLAUDE_MODEL,
      effort: "high",
      source: "config",
      catalogOptions: ["low", "medium", "high"],
    });
    receipts.push(receipt);
  });

  await t.test("R08 persisted unavailable effort is incompatible", async () => {
    const receipt = await withFixture(
      {
        folderConfig: agentConfig("codex", CODEX_MODEL, "max"),
        catalog: catalogFixture(["low", "medium", "high"]),
      },
      ({ folder }) => {
        const selection = resolveProviderModelCatalogSelection("codex", {
          model: CODEX_MODEL,
        });
        const incompatibility = `Reasoning effort "max" is not in the current codex catalog for model "${CODEX_MODEL}"`;
        assert.throws(
          () => resolveAgentRuntimeConfig(folder),
          (error) =>
            error instanceof Error && error.message === incompatibility
        );
        return {
          row: "R08",
          provider: "codex",
          model: CODEX_MODEL,
          effort: null,
          persistedEffort: "max",
          source: "config",
          catalogOptions: selection.modelEntry.reasoningEffortOptions,
          incompatibility,
        };
      }
    );
    assertResolved(receipt, {
      provider: "codex",
      model: CODEX_MODEL,
      effort: null,
      source: "config",
      catalogOptions: ["low", "medium", "high"],
    });
    assert.equal(receipt.persistedEffort, "max");
    receipts.push(receipt);
  });

  await t.test("R09 model change uses new model default selection", async () => {
    const receipt = await withFixture(
      { folderConfig: agentConfig("codex", CODEX_MODEL, "max") },
      ({ folder }) => {
        const resolved = resolveAgentRuntimeConfig(folder, {
          model: MODEL_CHANGE_TARGET,
        });
        return {
          row: "R09",
          provider: resolved.runtime.provider,
          model: resolved.runtime.model,
          effort: resolved.runtime.reasoningEffort,
          source: resolved.runtime.reasoningEffortSource,
          priorEffort: "max",
          catalogOptions: optionsFor(resolved, MODEL_CHANGE_TARGET),
        };
      }
    );
    assertResolved(receipt, {
      provider: "codex",
      model: MODEL_CHANGE_TARGET,
      effort: "low",
      source: "default",
      catalogOptions: ["low", "medium"],
    });
    assert.equal(receipt.priorEffort, "max");
    receipts.push(receipt);
  });

  assert.equal(receipts.length, 9);
  console.log(`P208_REASONING_EFFORT_MATRIX ${JSON.stringify(receipts)}`);
});
