import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  finishBoundaryTests,
  routeDefaultBrowseRoot,
  routeTestServer,
  setupThrough,
  TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";

// R1214 Owner Walk Fix: returning from Folder Picker in Session Setup must immediately
// load and apply a valid folder's .oysterun/config.json AND show the P809 pink P449 error
// notice (with dynamic path + concrete reason) for a broken .oysterun/config.json on both
// Mobile (390px) and Desktop (1280px).
await setupThrough(27);

const validFolder = join(routeDefaultBrowseRoot, "walk-existing-config-folder");
const brokenFolder = join(routeDefaultBrowseRoot, "walk-broken-config-folder");
mkdirSync(join(validFolder, ".oysterun"), { recursive: true });
mkdirSync(join(brokenFolder, ".oysterun"), { recursive: true });
const validRealPath = realpathSync(validFolder);
const brokenRealPath = realpathSync(brokenFolder);

writeFileSync(
  join(validFolder, ".oysterun", "config.json"),
  JSON.stringify(
    {
      provider: "claude",
      notifications: { enabled: false },
    },
    null,
    2
  )
);
writeFileSync(join(brokenFolder, ".oysterun", "config.json"), "{ broken json");

let browser;
try {
  browser = await chromium.launch();

  for (const [label, viewport] of [
    ["mobile-390", { width: 390, height: 844 }],
    ["desktop-1280", { width: 1280, height: 800 }],
  ]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();

    await page.goto(routeTestServer.baseURL + "/app/session-setup");
    await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
    await page.getByRole("button", { name: "Open Oysterun" }).click();

    const folderInput = page.locator("#create-agent-folder");
    await expect(folderInput).toBeVisible();

    // 1. Open Folder Picker -> select folder with valid .oysterun/config.json (notifications: false)
    await page.locator("#create-agent-folder-picker").click();
    const validPickBtn = page
      .getByTestId("oysterun-folder-picker-row-use-this-folder")
      .and(page.locator(`[data-oysterun-browse-entry-path="${validRealPath}"]`));
    await expect(validPickBtn).toBeVisible();

    const validConfigResp = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/dev/folder-config" &&
        new URL(r.url()).searchParams.get("path") === validRealPath
    );
    await validPickBtn.click();
    assert.equal((await validConfigResp).status(), 200, `${label}: valid folder config returns 200`);
    await expect(folderInput).toHaveValue(validRealPath);
    // Saved notifications.enabled = false from validFolder/.oysterun/config.json must be applied!
    await expect(page.locator("#create-notifications-enabled")).not.toBeChecked();
    await expect(
      page.locator(".oysterun-notice.oysterun-notice-error").filter({
        hasText: "Couldn't load settings for this folder",
      })
    ).toHaveCount(0);

    // 2. Fresh Session Setup -> open Folder Picker -> select folder with broken .oysterun/config.json
    await page.goto(routeTestServer.baseURL + "/app/session-setup");
    await expect(folderInput).toBeVisible();
    await page.locator("#create-agent-folder-picker").click();
    const brokenPickBtn = page
      .getByTestId("oysterun-folder-picker-row-use-this-folder")
      .and(page.locator(`[data-oysterun-browse-entry-path="${brokenRealPath}"]`));
    await expect(brokenPickBtn).toBeVisible();

    const brokenConfigResp = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/dev/folder-config" &&
        new URL(r.url()).searchParams.get("path") === brokenRealPath
    );
    await brokenPickBtn.click();
    assert.ok((await brokenConfigResp).status() >= 400, `${label}: broken folder config returns >=400`);
    await expect(folderInput).toHaveValue(brokenRealPath);

    // P825 H6: pink P449 error notice with exact dynamic .oysterun/config.json path (printed once) must appear immediately!
    const errorNotice = page
      .locator(".oysterun-notice.oysterun-notice-error")
      .filter({
        hasText: "Couldn't load settings for this folder because its config file isn't valid JSON.",
      });
    await expect(errorNotice.first()).toBeVisible();
    await expect(errorNotice.first()).toContainText(`${brokenRealPath}/.oysterun/config.json`);

    await context.close();
  }
  console.log("PASS P809 Folder Picker return config load & broken-config notice (mobile 390 + desktop 1280)");
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
