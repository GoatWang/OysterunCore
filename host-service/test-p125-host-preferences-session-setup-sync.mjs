// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveAgentRuntimeConfig } from "./agent-config.mjs";
import { normalizeSessionDefaults } from "./config.mjs";
import { resolveProviderModelCatalogSelection } from "./provider-registry.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const setupSurface = readFileSync(
  join(root, "dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx"),
  "utf8"
);
assert.match(setupSurface, /requestOysterunSessionSurface<\{ providers\?: Provider\[\] \}>\(\s*'\/providers'/);
assert.match(setupSurface, /source\?\.runtime \|\| defaultProvider/);
assert.match(setupSurface, /source\?\.model\s*\|\|\s*String\(defaultSettings\.model \|\| ''\)/);
assert.match(setupSurface, /source\?\.reasoning_effort \|\|\s*String\(defaultSettings\.reasoning_effort \|\| ''\)/);

const dynamicClaudeModel = "claude-fable-5[1m]";
const dynamicDefaults = normalizeSessionDefaults({
  claude: {
    model: dynamicClaudeModel,
    reasoning_effort: "medium",
  },
});
assert.equal(dynamicDefaults.claude.model, dynamicClaudeModel);
assert.equal(dynamicDefaults.claude.reasoning_effort, "medium");

const runtimeRoot = mkdtempSync(join(tmpdir(), "oysterun-p125-dynamic-model-"));
const runtimeConfigDir = join(runtimeRoot, "host");
const runtimeAgentFolder = join(runtimeRoot, "agent");
const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
try {
  mkdirSync(join(runtimeAgentFolder, ".oysterun"), { recursive: true });
  mkdirSync(runtimeConfigDir, { recursive: true });
  writeFileSync(join(runtimeConfigDir, "config.json"), '{"port":49125}\n');
  writeFileSync(
    join(runtimeConfigDir, "params.json"),
    `${JSON.stringify(
      {
        version: 1,
        provider_models: {
          claude: {
            source: "p125_dynamic_catalog_fixture",
            models: [
              {
                id: dynamicClaudeModel,
                label: "Fable",
                reasoningEffortOptions: ["medium", "high"],
                defaultReasoningEffort: "medium",
              },
            ],
          },
          codex: { source: "p125_fixture", models: [] },
        },
      },
      null,
      2
    )}\n`
  );
  writeFileSync(
    join(runtimeAgentFolder, ".oysterun", "config.json"),
    `${JSON.stringify({
      interface: {
        type: "coding",
        provider: "claude",
        model: dynamicClaudeModel,
        reasoning_effort: "medium",
      },
      permissions: { allowed_paths: ["."] },
    })}\n`
  );
  process.env.OYSTERUN_CONFIG_DIR = runtimeConfigDir;
  const catalogSelection = resolveProviderModelCatalogSelection("claude", {
    model: dynamicClaudeModel,
    reasoning_effort: "medium",
  });
  assert.equal(catalogSelection.model, dynamicClaudeModel);
  assert.equal(catalogSelection.reasoningEffort, "medium");
  const runtime = resolveAgentRuntimeConfig(runtimeAgentFolder, {
    provider: "claude",
    model: dynamicClaudeModel,
    reasoningEffort: "medium",
  });
  assert.equal(runtime.runtime.model, dynamicClaudeModel);
  assert.equal(runtime.runtime.reasoningEffort, "medium");
  assert.throws(
    () =>
      resolveProviderModelCatalogSelection("claude", {
        model: dynamicClaudeModel,
        reasoning_effort: "max",
      }),
    /not in the current claude catalog/
  );
} finally {
  if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
  rmSync(runtimeRoot, { recursive: true, force: true });
}

console.log("P125_SESSION_SETUP_DEFAULT_CATALOG_PASS");
