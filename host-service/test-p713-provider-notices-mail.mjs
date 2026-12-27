import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { setupThrough, finishBoundaryTests, hostConfig, tempConfigDir, routeTestServer, TEST_DASHBOARD_PASSWORD } from "./host-boundary-test-support.mjs";
import { hostStorageArea } from "./storage-layout.mjs";
import { providerDay } from "./weekly-provider-updates.mjs";

// Seed a previously published day before boot. Codex will have changed since
// the check, so exercising Update cannot install anything on the test machine.
await setupThrough(26);
const directory = hostStorageArea(tempConfigDir, "providerUpdates");
mkdirSync(directory, { recursive: true });
const date = new Date();
if (!providerDay(date).due) date.setDate(date.getDate() - 1);
const batch = "notice-test-batch";
writeFileSync(join(directory, "reports.json"), JSON.stringify([{
  batch, day: providerDay(date).date, week: providerDay(date).date, complete: true, rows: [
    { id: "claude", name: "Claude Code", status: "available", installed: "2.1.295", latest: "2.1.296" },
    { id: "codex", name: "Codex", status: "busy", installed: "0.170.0", latest: "0.171.0" },
  ],
}]));
hostConfig.writeConfig({ provider_command_intent: { codex: "disabled" } });
await setupThrough(27);
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const capture = async name => {
    if (process.env.P713V2_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.P713V2_SCREENSHOTS, name + ".png") });
  };
  // P746: the claim answers a list (one notice per traffic limit).
  let trafficNotices = [{ bucket: "oysterun", counted_bytes: 85, limit_bytes: 100, resets_at: "2027-01-01T00:00:00Z" }];
  await page.route("**/connectivity/relay-quota-notice/claim", async route => {
    await route.fulfill({ json: { notices: trafficNotices } });
    trafficNotices = [];
  });
  // Keep skills status clean so this test focuses on provider updates + weekly Mail.
  await page.route("**/skills/status", async route => {
    await route.fulfill({
      status: 200,
      json: {
        status: "oysterun_skills_status",
        browse_root: tempConfigDir,
        folders: [],
        updatable: 0,
        totals: { up_to_date: 0, outdated: 0, not_installed: 0, not_owned: 0, modified: 0, unreadable: 0 },
        checked_at: "2026-12-14T08:00:00Z",
        host_version: "1.6.0-beta.56",
        job: null,
        reminder: { visible: false, version: "1.6.0-beta.56" },
      },
    });
  });
  const decisions = [];
  let releaseUpdate;
  const showResult = new Promise(resolve => { releaseUpdate = resolve; });
  let rejectFirst = true;
  await page.route("**/sessions/provider-updates", async route => {
    if (route.request().method() === "POST") {
      decisions.push(route.request().postDataJSON());
      if (rejectFirst) {
        rejectFirst = false;
        return route.fulfill({ status: 503, json: { error: "temporary test failure" } });
      }
      if (route.request().postDataJSON().action === "update") {
        const response = await route.fetch();
        await showResult;
        return route.fulfill({ response });
      }
    }
    return route.continue();
  });

  await page.goto(routeTestServer.baseURL + "/app/mail");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();
  await expect(page.getByRole("button", { name: "Usage", exact: true })).toBeVisible();
  await page.goto(routeTestServer.baseURL + "/app/sessions");
  const get = name => page.getByRole("button", { name, exact: true });
  const reviewBtn = get("Review updates in Host Preferences");
  // Owner 2026-12-08: the 80% notice has no "Got it"; its × closes it.
  const traffic = page.locator(".oysterun-notice").filter({ hasText: "Oysterun traffic reached 80%" });
  await expect(traffic).toBeVisible();
  await expect(get("Got it")).toHaveCount(0);
  await expect(reviewBtn).toHaveCount(0);
  await traffic.getByRole("button", { name: "Dismiss notice" }).click();

  // P807: one unified P449 reminder replaces stacked floating provider cards.
  const unified = page.locator(".oysterun-notice").filter({
    has: page.locator('[data-oysterun-unified-update-notice="true"]'),
  });
  await expect(unified).toHaveCount(1);
  await expect(unified).toContainText("Updates available: 2 provider updates (Claude Code 2.1.296, Codex 0.171.0).");
  await expect(reviewBtn).toBeVisible();
  await expect(page.getByText("Provider update report", { exact: true })).toHaveCount(0);
  await capture("desktop-notices");

  await get("Usage").focus();
  await page.keyboard.press("Escape");
  await expect(unified).toHaveCount(1);
  await page.goBack();
  await page.goForward();
  await expect(unified).toHaveCount(1);
  assert.deepEqual(decisions, [], "navigation and Escape outside a notice are not choices");

  // Navigate to Host Preferences via the unified notice action and update Codex first.
  await reviewBtn.click();
  await expect(page).toHaveURL(/\/app\/settings#host-preferences-provider-claude-section$/);
  const codexBtn = page.locator("#host-codex-update-btn");
  await expect(codexBtn).toBeVisible();
  await expect(codexBtn).toHaveText("Update to 0.171.0");
  // First POST fails (503) -> error notice shown and button remains available; second POST succeeds.
  await codexBtn.click();
  await expect(page.locator(".oysterun-notice").filter({ hasText: "temporary test failure" })).toBeVisible();
  await codexBtn.click();
  try {
    await expect(codexBtn).toHaveText("Updating…");
  } finally {
    releaseUpdate();
  }
  await expect(page.locator("#host-codex-update-outcome")).toHaveText("Installation or available version changed.", { timeout: 20000 });
  const errNotice = page.locator(".oysterun-notice").filter({ hasText: "Codex: Installation or available version changed." });
  await expect(errNotice).toBeVisible();
  await errNotice.getByRole("button", { name: "Dismiss notice" }).click();

  // Return to /app/sessions: only Claude Code remains in the unified notice; Escape on notice dismisses it.
  await page.goto(routeTestServer.baseURL + "/app/sessions");
  await expect(unified).toHaveCount(1);
  await expect(unified).toContainText("Updates available: 1 provider update (Claude Code 2.1.296).");
  await reviewBtn.focus();
  await page.keyboard.press("Escape");
  await expect(unified).toHaveCount(0);
  assert.deepEqual(decisions, [
    { batch, id: "codex", action: "update" },
    { batch, id: "codex", action: "update" },
    { batch, action: "close" },
  ]);

  // P872: zero user-facing provider update system Mail is created; outcomes stay in Host Preferences.
  await page.locator('[data-oysterun-function-tile="mail"]').click();
  await expect(page.locator(".mail-row").filter({ hasText: "Weekly provider check" })).toHaveCount(0);
  await capture("desktop-inbox");

  // Revisit Host Preferences: same-day outcome persists for Codex and Claude shows Skipped for this version
  // without replaying the page-top P449 error notice.
  await page.goto(routeTestServer.baseURL + "/app/settings");
  await expect(page.locator("#host-codex-update-outcome")).toHaveText("Installation or available version changed.");
  await expect(page.locator("#host-claude-update-pill")).toHaveText("Skipped for this version");
  await expect(page.locator(".oysterun-notice").filter({ hasText: "Codex: Installation or available version changed." })).toHaveCount(0);

  await page.goto(routeTestServer.baseURL + "/app/session-setup");
  const folder = page.locator("#create-agent-folder");
  await folder.fill(join(tempConfigDir, "missing-folder"));
  await folder.press("Tab");
  const notice = page.locator(".oysterun-notice").filter({
    hasText: "That folder doesn't exist on this Host. Choose an existing folder.",
  });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Dismiss notice" }).focus();
  await page.keyboard.press("Escape");
  await expect(notice).toHaveCount(0);
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
