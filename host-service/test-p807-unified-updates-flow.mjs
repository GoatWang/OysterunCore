import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  setupThrough,
  finishBoundaryTests,
  tempConfigDir,
  routeTestServer,
  TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";
import { hostStorageArea } from "./storage-layout.mjs";
import { providerDay } from "./weekly-provider-updates.mjs";

await setupThrough(26);
const directory = hostStorageArea(tempConfigDir, "providerUpdates");
mkdirSync(directory, { recursive: true });
const date = new Date();
if (!providerDay(date).due) date.setDate(date.getDate() - 1);
const batch = "p807-unified-batch";
writeFileSync(
  join(directory, "reports.json"),
  JSON.stringify([
    {
      batch,
      day: providerDay(date).date,
      week: providerDay(date).date,
      complete: true,
      rows: [
        { id: "claude", name: "Claude Code", status: "available", installed: "2.1.296", latest: "2.1.337" },
        { id: "xai", name: "Grok", status: "available", installed: "1.0.70", latest: "1.0.105" },
      ],
    },
  ])
);
await setupThrough(27);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  let skillsReminderVisible = true;
  let skillsUpdatable = 2;
  const skillsDismissCalls = [];
  const providerDecisions = [];

  const buildSkillsStatus = () => ({
    status: "oysterun_skills_status",
    browse_root: "/Users/you/OysterunAgents",
    folders: [
      {
        path: "/Users/you/OysterunAgents/Daily",
        name: "Daily",
        source: "browser_root",
        skills: [
          {
            root: ".claude/skills",
            providers: ["claude"],
            target: "/Users/you/OysterunAgents/Daily/.claude/skills/Oysterun",
            state: skillsUpdatable > 0 ? "outdated" : "up_to_date",
            files_differ: skillsUpdatable > 0 ? 5 : 0,
          },
          {
            root: ".codex/skills",
            providers: ["codex"],
            target: "/Users/you/OysterunAgents/Daily/.codex/skills/Oysterun",
            state: skillsUpdatable > 0 ? "outdated" : "up_to_date",
            files_differ: skillsUpdatable > 0 ? 2 : 0,
          },
        ],
      },
    ],
    updatable: skillsUpdatable,
    totals: {
      up_to_date: skillsUpdatable > 0 ? 0 : 2,
      outdated: skillsUpdatable,
      not_installed: 0,
      not_owned: 0,
      modified: 0,
      unreadable: 0,
    },
    checked_at: "2026-12-14T08:01:00Z",
    host_version: "1.6.0-beta.56",
    job: null,
    reminder: { visible: skillsReminderVisible, version: "1.6.0-beta.56" },
  });

  await page.route("**/skills/status", async (route) => {
    await route.fulfill({ status: 200, json: buildSkillsStatus() });
  });
  await page.route("**/skills/reminder/dismiss", async (route) => {
    skillsDismissCalls.push(route.request().method());
    skillsReminderVisible = false;
    await route.fulfill({ status: 200, json: { status: "oysterun_skills_reminder_dismissed" } });
  });
  await page.route("**/sessions/provider-updates", async (route) => {
    if (route.request().method() === "POST") {
      providerDecisions.push(route.request().postDataJSON());
    }
    await route.continue();
  });

  // 1. Sign in and visit /app/sessions: verify single merged P449 notice (Q1).
  await page.goto(routeTestServer.baseURL + "/app/sessions");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();

  const unifiedNotice = page.locator(".oysterun-notice").filter({
    has: page.locator('[data-oysterun-unified-update-notice="true"]'),
  });
  await expect(unifiedNotice).toHaveCount(1);
  await expect(unifiedNotice).toContainText(
    "Updates available: 2 provider updates (Claude Code 2.1.337, Grok 1.0.105) · Oysterun Skills."
  );
  // Old floating multi-card direct Update buttons must NOT exist on the notice.
  await expect(page.getByRole("button", { name: /^Update (Claude Code|Grok) to/ })).toHaveCount(0);

  // 2. Click "Review in Host Preferences →": navigates to #host-preferences-provider-claude-section,
  //    highlights the section, shows TOC dots, and shows no standalone top Skills banner.
  await unifiedNotice.getByRole("button", { name: "Review updates in Host Preferences" }).click();
  await expect(page).toHaveURL(/\/app\/settings#host-preferences-provider-claude-section$/);
  await expect(page.locator("#host-oysterun-skills-reminder")).toHaveCount(0);
  await expect(page.locator("#host-preferences-provider-claude-section")).toHaveAttribute(
    "data-oysterun-p807-highlight",
    "true"
  );

  // Desktop P800 TOC dots for Skills, Claude, Grok (and not Codex).
  await expect(page.locator('[data-oysterun-toc-update-dot="host-oysterun-skills-section"]')).toBeVisible();
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-claude-section"]')).toBeVisible();
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-xai-section"]')).toBeVisible();
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-codex-section"]')).toHaveCount(0);

  // Inline Provider Update rows under Installed version + single Oysterun Skills Update all button.
  await expect(page.locator("#host-claude-update-row")).toContainText("2.1.296 → 2.1.337");
  await expect(page.locator("#host-claude-update-btn")).toHaveText("Update to 2.1.337");
  await expect(page.locator("#host-xai-update-row")).toContainText("1.0.70 → 1.0.105");
  await expect(page.locator("#host-xai-update-btn")).toHaveText("Update to 1.0.105");
  await expect(page.locator("#host-oysterun-skills-action-btn")).toHaveText("Update all (2)");

  // 3. Mobile 390px: return to /app/sessions, verify single compact notice, then click × (Q3).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(routeTestServer.baseURL + "/app/sessions");
  await expect(unifiedNotice).toHaveCount(1);
  const noticeBox = await unifiedNotice.boundingBox();
  assert.ok(noticeBox && noticeBox.height < 180, `Mobile notice must stay compact (got ${noticeBox?.height}px)`);

  await unifiedNotice.getByRole("button", { name: "Dismiss update reminder" }).click();
  await expect(unifiedNotice).toHaveCount(0);
  assert.deepEqual(providerDecisions, [{ batch, action: "close" }]);
  assert.deepEqual(skillsDismissCalls, ["POST"]);

  // Reload /app/sessions: dismissed banner stays hidden (Q3).
  await page.reload();
  await expect(page.locator(".oysterun-notice").filter({ hasText: "Updates available:" })).toHaveCount(0);

  // Open Host Preferences after dismissing: Update buttons are STILL permanently available (Q3).
  await page.goto(routeTestServer.baseURL + "/app/settings");
  await expect(page.locator("#host-claude-update-btn")).toBeVisible();
  await expect(page.locator("#host-claude-update-btn")).toHaveText("Update to 2.1.337");
  await expect(page.locator("#host-xai-update-btn")).toBeVisible();
  await expect(page.locator("#host-oysterun-skills-action-btn")).toHaveText("Update all (2)");

  // 4. Skills-only reminder routes directly to #host-oysterun-skills-section and highlights it.
  skillsReminderVisible = true;
  await page.goto(routeTestServer.baseURL + "/app/sessions");
  await expect(unifiedNotice).toHaveCount(1);
  await expect(unifiedNotice).toContainText("Updates available: Oysterun Skills.");
  await unifiedNotice.getByRole("button", { name: "Review updates in Host Preferences" }).click();
  await expect(page).toHaveURL(/\/app\/settings#host-oysterun-skills-section$/);
  await expect(page.locator("#host-oysterun-skills-section")).toHaveAttribute(
    "data-oysterun-p807-highlight",
    "true"
  );
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
