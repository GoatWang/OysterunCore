import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  finishBoundaryTests, routeDefaultBrowseRoot, routeExternalStaticRoot, routeTestServer, setupThrough,
  TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";

await setupThrough(27);
let browser;
try {
  const alpha = join(routeDefaultBrowseRoot, "alpha");
  mkdirSync(join(alpha, "nested"), { recursive: true });
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(routeTestServer.baseURL + "/app/session-setup");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();
  const folder = page.locator("#create-agent-folder");
  await expect(folder).toHaveValue("");
  async function enter(path) {
    await folder.fill(path);
    const response = page.waitForResponse(r => new URL(r.url()).pathname === "/dev/folder-config" &&
      new URL(r.url()).searchParams.get("path") === path);
    await folder.press("Tab");
    return response;
  }
  const response = await enter("alpha");
  if (response.ok()) {
    await expect(page.locator("#create-agent-id")).toHaveCount(0);
    await expect(page.locator("#create-session-name")).toHaveValue(/^alpha-[a-z0-9]{5}$/);
  } else {
    await expect(
      page.getByText("That folder doesn't exist on this Host. Choose an existing folder.").first()
    ).toBeVisible();
  }
  if (process.env.SETUP_NAME_SCREENSHOTS) {
    await page.screenshot({ path: join(process.env.SETUP_NAME_SCREENSHOTS, "alpha.png") });
  }
  assert.equal(response.status(), 200);
  await expect(folder).toHaveValue(realpathSync(alpha));
  const name = page.locator("#create-session-name");
  const generatedName = await name.inputValue();
  for (const path of ["alpha/nested", routeDefaultBrowseRoot, alpha, routeExternalStaticRoot]) {
    const result = await enter(path);
    assert.equal(result.status(), 200);
    await expect(folder).toHaveValue(realpathSync(path.startsWith("/") ? path : join(routeDefaultBrowseRoot, path)));
    await expect(name).toHaveValue(generatedName);
  }
  // node_modules exists in the Host working directory, but not in this Browse Root.
  assert.equal((await enter("node_modules")).status(), 400);
  assert.equal((await enter("no-such-folder")).status(), 400);
  await expect(
    page.getByText("That folder doesn't exist on this Host. Choose an existing folder.")
  ).toBeVisible();
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
