import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  finishBoundaryTests, routeAgentFolderA, routeDefaultBrowseRoot, routeTestServer,
  setupThrough, TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";

await setupThrough(27);
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(routeTestServer.baseURL + "/app/session-setup");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();

  const folder = page.locator("#create-agent-folder");
  const failure = page.getByText(
    "That folder doesn't exist on this Host. Choose an existing folder."
  );
  async function enterFolder(path) {
    await folder.fill(path);
    const response = page.waitForResponse(r =>
      new URL(r.url()).pathname === "/dev/folder-config" &&
      new URL(r.url()).searchParams.get("path") === path
    );
    await folder.press("Tab");
    return (await response).status();
  }
  async function snapshot(name) {
    if (process.env.SETUP_NOTICE_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.SETUP_NOTICE_SCREENSHOTS, name + ".png") });
    }
  }
  const missing = join(routeDefaultBrowseRoot, "missing");
  assert.ok(await enterFolder(missing) >= 400);
  await expect(failure.first()).toBeVisible();
  await snapshot("invalid");
  assert.equal(await enterFolder(routeAgentFolderA), 200);
  await expect(folder).toHaveValue(routeAgentFolderA);
  await expect(failure).toHaveCount(0);
  await snapshot("valid");

  assert.ok(await enterFolder(missing) >= 400);
  await expect(failure.first()).toBeVisible();
  await page.locator("#create-agent-folder-picker").dispatchEvent("click");
  const choose = page.getByTestId("oysterun-folder-picker-use-current-folder");
  await expect(choose).toBeVisible();
  await expect(failure).toHaveCount(0);
  await snapshot("picker");
  await page.goBack();
  await folder.fill(routeDefaultBrowseRoot);
  await page.locator("#create-agent-folder-picker").click();
  await page.getByTestId("oysterun-folder-picker-row-use-this-folder")
    .and(page.locator(`[data-oysterun-browse-entry-path="${routeAgentFolderA}"]`)).click();
  await expect(folder).toHaveValue(routeAgentFolderA);
  await expect(failure).toHaveCount(0);
  await snapshot("selected");
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
