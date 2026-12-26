#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devices, webkit } from "playwright";
import { readP132PublicSiteContract } from "./static_site_p132.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFile(path.join(repoRoot, ...relative.split("/")), "utf8");

const contract = await readP132PublicSiteContract({ repoRoot });
const install = contract.install;
assert.equal(install.install_command, "npm install -g oysterun@latest --prefer-online");
assert.equal(install.minimum_node_major, 20);
assert.equal(install.recommended_node_major, 22);
assert.deepEqual(Object.keys(install.platforms).sort(), ["linux", "macos"]);

for (const locale of ["en", "zh"]) {
  const homeSource = await read(`static/site_source/pages/home/${locale}.html`);
  const overviewSource = await read(`static/site_source/pages/overview/${locale}.html`);
  const gettingStartedSource = await read(`static/site_source/content/pages/getting-started/start/${locale}.md`);
  assert.match(homeSource, /data-p228-home-install-entry/u);
  assert.match(overviewSource, /data-p228-overview-install/u);
  assert.match(gettingStartedSource, /section: getting-started/u);
  assert(![homeSource, overviewSource].some((source) => source.includes(install.install_command)), `Install command duplicated outside structured source for ${locale}`);

  const home = await read(`static/site/${locale}/index.html`);
  const overview = await read(`static/site/getting-started/how-oysterun-works/${locale}/index.html`);
  const gettingStarted = await read(`static/site/getting-started/${locale}/index.html`);
  assert.match(home, /data-landing-cta="install_host_hero"/u);
  assert(home.includes(install.getting_started_routes[locale]));
  assert.equal((overview.match(/https:\/\/oysterun\.com\/install\.sh/gu) || []).length, 1);
  assert.equal((gettingStarted.match(/https:\/\/oysterun\.com\/install\.sh/gu) || []).length, 1);
  assert(!gettingStarted.includes("sudo adduser"));
  assert(!gettingStarted.includes("npm install -g oysterun@latest"));
  assert(gettingStarted.includes(install.app_store_url));
  assert(!gettingStarted.includes("sudo npm install -g oysterun@latest"));
  assert(!/oysterun@\d/u.test(gettingStarted));
}

const shell = await read("static/site/en/index.html");
assert.match(shell, /class="primary-menu-toggle"[^>]+aria-expanded="false"[^>]+aria-controls="primary-navigation"/u);
assert.match(shell, /class="drawer-close"[^>]+data-drawer-close/u);
assert.match(shell, /data-menu-scrim/u);
assert.match(shell, /element\.inert = next/u);
assert.match(shell, /event\.key === "Escape"/u);
assert.match(shell, /returnFocus\.focus\(\{ preventScroll: true \}\)/u);
assert.match(await read("static/site/getting-started/how-oysterun-works/en/index.html"), /aria-current="page"/u);

const css = await read("static/site/assets/site.css");
assert.match(css, /\.article-body-column pre \{[\s\S]*overflow-x: auto;[\s\S]*white-space: pre;/u);
assert.match(css, /\.article-body-column table \{[\s\S]*border-collapse: collapse;/u);
assert.match(css, /\.primary-menu \.nav \{[\s\S]*position: fixed;[\s\S]*left: 0;[\s\S]*width: 100%;/u);
assert.match(css, /background: var\(--panel\);/u);
assert.match(css, /html\.drawer-open[\s\S]*overflow: hidden;/u);
assert.match(css, /\.install-command \{[\s\S]*overflow-x: auto;/u);
assert.match(css, /\.install-command \{[\s\S]*box-sizing: border-box;[\s\S]*width: 100%;[\s\S]*min-width: 0;[\s\S]*max-width: 100%;[\s\S]*overflow-x: auto;/u);
assert.match(css, /\.install-command code \{[\s\S]*width: max-content;[\s\S]*min-width: 100%;/u);
assert.match(css, /\.home-hero,[\s\S]*\.home-hero \.actions,[\s\S]*\.home-linux-installer,[\s\S]*\.home-linux-installer > \* \{[\s\S]*min-width: 0;[\s\S]*max-width: 100%;/u);

// Owner iPhone 2026-11-24: opening the phone menu after scrolling froze the page. In iOS
// WebKit the header must stay on screen, the drawer and scrim must work, and closing the
// menu must return the reader to the same scroll position.
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".json": "application/json" };
const browser = await webkit.launch({ headless: true });
try {
  const context = await browser.newContext({ ...devices["iPhone 15 Pro"] });
  await context.route("https://oysterun.test/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const extension = path.extname(pathname);
    if (!types[extension]) return route.fulfill({ status: 204, body: "" });
    try {
      return route.fulfill({ contentType: types[extension], body: await read(`static/site${pathname}`) });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  const page = await context.newPage();
  for (const route of ["/zh/index.html", "/getting-started/install/en/index.html"]) {
    await page.goto(`https://oysterun.test${route}`);
    // The compact phone home is shorter than 2500px. Exercise a deep scroll on both pages.
    const offset = await page.evaluate(() => Math.min(2500, document.documentElement.scrollHeight - innerHeight - 24));
    assert(offset > 600, 'The drawer test needs a scrolled page');
    await page.evaluate((y) => window.scrollTo(0, y), offset);
    await page.waitForFunction((y) => window.scrollY === y, offset);
    assert.equal(await page.locator(".topbar").evaluate((header) => header.getBoundingClientRect().top), 0, `${route}: header must stay on screen after scrolling`);
    await page.locator(".primary-menu-toggle").tap();
    assert(await page.locator("#primary-navigation").isVisible(), `${route}: drawer must open at a scrolled position`);
    assert.equal(await page.locator("#primary-navigation").evaluate((drawer) => drawer.getBoundingClientRect().top), 65);
    assert.equal(await page.evaluate(() => document.body.style.top), `-${offset}px`, `${route}: body must be pinned at the reader's offset`);
    await page.locator("[data-drawer-close]").tap();
    assert.equal(await page.evaluate(() => window.scrollY), offset, `${route}: closing must keep the scroll position`);
    await page.locator(".primary-menu-toggle").tap();
    await page.locator(".menu-scrim").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.elementFromPoint(200, 600)?.className === "menu-scrim");
    assert.equal(await page.evaluate(() => document.elementFromPoint(200, 600)?.className), "menu-scrim");
    await page.touchscreen.tap(200, 600);
    assert(!(await page.locator("#primary-navigation").isVisible()), `${route}: scrim tap must close the drawer`);
    assert.equal(await page.evaluate(() => window.scrollY), offset, `${route}: scrim close must keep the scroll position`);
    await page.locator("[data-site-search-open]").tap();
    assert(await page.locator("[data-site-search-input]").isVisible(), `${route}: header search must open on a phone`);
    await page.keyboard.press("Escape");
    await page.locator(".primary-menu-toggle").tap();
    await Promise.all([page.waitForURL(/\/faq\//u), page.locator('#primary-navigation a[data-landing-nav="faq"]').tap()]);
  }
  await context.close();
} finally {
  await browser.close();
}

console.log("P228 structured install, localized onboarding, and accessible phone drawer checks passed.");
