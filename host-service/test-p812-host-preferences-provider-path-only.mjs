import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, expect } from "@playwright/test";
import {
  setupThrough,
  finishBoundaryTests,
  hostConfig,
  tempConfigDir,
  routeTestServer,
  TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";
import { hostStorageArea } from "./storage-layout.mjs";
import { providerDay } from "./weekly-provider-updates.mjs";
import { buildInitialSharedAgentConfig } from "./config.mjs";
import { resolveAgentRuntimeConfig } from "./agent-config.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";

// 1. Seed legacy Host config containing per-provider model/effort keys plus a P807 weekly update row.
await setupThrough(26);
const updatesDir = hostStorageArea(tempConfigDir, "providerUpdates");
mkdirSync(updatesDir, { recursive: true });
const date = new Date();
if (!providerDay(date).due) date.setDate(date.getDate() - 1);
writeFileSync(
  join(updatesDir, "reports.json"),
  JSON.stringify([
    {
      batch: "p812-batch",
      day: providerDay(date).date,
      week: providerDay(date).date,
      complete: true,
      rows: [
        { id: "claude", name: "Claude Code", status: "available", installed: "2.1.296", latest: "2.1.337" },
      ],
    },
  ])
);
hostConfig.writeConfig({
  session_defaults: {
    default_provider: "claude",
    claude: { model: "legacy-claude-model", reasoning_effort: "low" },
    codex: { model: "legacy-codex-model", reasoning_effort: "low" },
    xai: { model: "legacy-grok-model", reasoning_effort: "low" },
  },
});
await setupThrough(27);
writeProviderModelParams(
  {
    provider_models: {
      claude: {
        models: [
          { id: "legacy-claude-model", reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "low" },
          { id: "official-claude-default", isDefault: true, reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "high" },
        ],
      },
    },
  },
  { configDir: tempConfigDir }
);

// 2. Backend contract: brand-new folder ignores legacy Host model/effort and uses official defaults,
//    while an existing folder .oysterun/config.json keeps its saved model/effort.
const scaffold = buildInitialSharedAgentConfig(
  {
    default_provider: "claude",
    interface_type: "coding",
    claude: { model: "legacy-claude-model", reasoning_effort: "low" },
  },
  "claude"
);
assert.equal(scaffold.interface.model, null, "new folder scaffold must leave model unset");
assert.equal(scaffold.interface.reasoning_effort, null, "new folder scaffold must leave reasoning_effort unset");

const scratchRoot = mkdtempSync(join(tmpdir(), "p812-folders-"));
try {
  const freshFolder = join(scratchRoot, "fresh-folder");
  mkdirSync(freshFolder, { recursive: true });
  const freshResolved = resolveAgentRuntimeConfig(freshFolder, { provider: "claude" });
  assert.equal(freshResolved.runtime.model, "official-claude-default");
  assert.equal(freshResolved.runtime.reasoningEffort, "high");

  const existingFolder = join(scratchRoot, "existing-folder");
  mkdirSync(join(existingFolder, ".oysterun"), { recursive: true });
  writeFileSync(
    join(existingFolder, ".oysterun", "config.json"),
    JSON.stringify({
      interface: { provider: "claude", model: "legacy-claude-model", reasoning_effort: "low" },
    })
  );
  const existingResolved = resolveAgentRuntimeConfig(existingFolder, { provider: "claude" });
  assert.equal(existingResolved.runtime.model, "legacy-claude-model");
  assert.equal(existingResolved.runtime.reasoningEffort, "low");
} finally {
  rmSync(scratchRoot, { recursive: true, force: true });
}

// 3. Browser UI contract (normal mode vs policiesEditable Debug mode, P807 inline update preserved,
//    and Host Preferences save does not write removed model/effort fields).
let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  let debugPoliciesEditable = false;
  const savedPayloads = [];

  await page.route("**/providers", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        providers: ["claude", "codex", "xai", "agy", "opencode"].map((id) => ({
          id,
          label: id === "xai" ? "Grok" : id === "agy" ? "Antigravity" : id === "opencode" ? "OpenCode" : id === "codex" ? "Codex" : "Claude",
          command_available: true,
          installation: {
            state: "installed",
            command_path: `/usr/local/bin/${id === "xai" ? "grok" : id}`,
            source: "automatic",
            version: id === "claude" ? "2.1.296" : "1.0.0",
          },
          default_model: `${id}-official`,
          models: [{ id: `${id}-official`, reasoning_effort_options: ["low", "high"], default_reasoning_effort: "high" }],
          permission_mode_options: ["default", "bypassPermissions"],
          approval_policy_options: id === "xai" ? ["always-approve", "default"] : ["on-request", "never"],
        })),
      },
    });
  });

  await page.route("**/dev/preferences", async (route) => {
    if (route.request().method() === "PUT") {
      savedPayloads.push(route.request().postDataJSON());
      return route.continue();
    }
    const response = await route.fetch();
    const json = await response.json();
    json.provider_permission = {
      ...(json.provider_permission || {}),
      debug_mode_dropdown_enable: debugPoliciesEditable,
    };
    await route.fulfill({ status: response.status(), json });
  });

  await page.goto(routeTestServer.baseURL + "/app/settings");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();
  await expect(page.locator("#host-claude-command")).toBeVisible();

  // Normal mode (desktop 1280px & mobile 390px): only Command + P807 inline Update row; no model/effort/locked policy rows.
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
      await expect(page.locator(`#host-${id}-command`)).toBeVisible();
      await expect(page.locator(`#host-${id}-model`)).toHaveCount(0);
      await expect(page.locator(`#host-${id}-model-refresh`)).toHaveCount(0);
      await expect(page.locator(`#host-${id}-reasoning-effort`)).toHaveCount(0);
    }
    await expect(page.locator("#host-claude-permission")).toHaveCount(0);
    await expect(page.locator("#host-codex-approval")).toHaveCount(0);
    await expect(page.locator("#host-xai-approval")).toHaveCount(0);
    // P807 inline Update row remains intact.
    await expect(page.locator("#host-claude-update-row")).toBeVisible();
    await expect(page.locator("#host-claude-update-btn")).toHaveText("Update to 2.1.337");
  }

  // Save a normal-mode change (display name) -> payload must NOT include model, reasoning_effort, or policy fields.
  await page.locator("#host-display-name").fill("P812 Test Host");
  await page.locator("#host-preferences-save-btn").click();
  await expect(page.locator("#host-preferences-save-btn")).toBeDisabled();
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].display_name, "P812 Test Host");
  assert.equal(savedPayloads[0].session_defaults, undefined, "normal save must not write session_defaults model/effort");

  // Debug mode (policiesEditable = true): Permission Mode & Approval Style rows appear; Model & Effort stay removed.
  debugPoliciesEditable = true;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(page.locator("#host-claude-permission")).toBeVisible();
  await expect(page.locator("#host-codex-approval")).toBeVisible();
  await expect(page.locator("#host-xai-approval")).toBeVisible();
  for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
    await expect(page.locator(`#host-${id}-model`)).toHaveCount(0);
    await expect(page.locator(`#host-${id}-reasoning-effort`)).toHaveCount(0);
  }
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
