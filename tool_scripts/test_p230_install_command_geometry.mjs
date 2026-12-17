#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteRoot = path.join(repoRoot, "static", "site");
const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
]);

const server = http.createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const relative = pathname === "/" ? "en/index.html" : pathname.replace(/^\/+/, "");
    const target = path.resolve(siteRoot, relative);
    assert(target.startsWith(`${siteRoot}${path.sep}`));
    const body = await fs.readFile(target);
    response.writeHead(200, { "content-type": contentTypes.get(path.extname(target)) || "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
let browser;
try {
  browser = await chromium.launch({ headless: true });
} catch (bundledError) {
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
  } catch (systemError) {
    throw new AggregateError([bundledError, systemError], "P230 geometry test requires an installed Playwright Chromium or Chrome browser");
  }
}

try {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await page.goto(`http://127.0.0.1:${address.port}/en/index.html`, { waitUntil: "networkidle" });
  const geometry = await page.locator("pre.install-command").evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    overflowX: getComputedStyle(element).overflowX,
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  assert(geometry.clientWidth <= geometry.viewportWidth, JSON.stringify(geometry));
  assert(geometry.scrollWidth <= geometry.clientWidth, JSON.stringify(geometry));
  assert.equal(geometry.overflowX, "auto", JSON.stringify(geometry));
  assert(geometry.documentWidth <= geometry.viewportWidth, JSON.stringify(geometry));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: "networkidle" });
  const phoneWide = await page.locator("pre.install-command").evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    documentWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
  }));
  assert(phoneWide.scrollWidth <= phoneWide.clientWidth, JSON.stringify(phoneWide));
  assert(phoneWide.documentWidth <= phoneWide.viewportWidth, JSON.stringify(phoneWide));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload({ waitUntil: "networkidle" });
  const desktop = await page.locator("pre.install-command").evaluate((element) => ({
    right: element.getBoundingClientRect().right,
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  assert(desktop.right <= desktop.viewportWidth, JSON.stringify(desktop));
  assert(desktop.documentWidth <= desktop.viewportWidth, JSON.stringify(desktop));
} finally {
  await browser.close();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

console.log("P230 responsive install-command geometry checks passed at 375x812, 390x844 and 1440x900.");
