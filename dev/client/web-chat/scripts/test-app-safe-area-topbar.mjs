import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../../../..");
const mailCssPath = "dev/client/web-chat/src/oysterun/surfaces/mail/MailSurface.css";
const utilityCssPath =
  "dev/client/web-chat/src/oysterun/surfaces/utilities/StandaloneUtilitySurfaces.css";
const baselineCommit = "2244dd131";

const currentCss = {
  browser: await readFile(path.join(repoRoot, mailCssPath), "utf8"),
  terminal: await readFile(path.join(repoRoot, utilityCssPath), "utf8"),
};

function baselineCss(relativePath) {
  return execFileSync("git", ["show", `${baselineCommit}:${relativePath}`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

function launchBrowser() {
  const executablePath = process.env.APP_SAFE_AREA_BROWSER_EXECUTABLE_PATH;
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
}

function markup(surface, safeAreaTop) {
  if (surface === "browser") {
    return `
      <main class="p273-mail" style="--safe-area-top: ${safeAreaTop}px">
        <header class="topbar">
          <div class="topbar-left"><button id="browser-back" type="button">Back</button></div>
          <div class="topbar-title"><strong>Browser</strong><span>Connected</span></div>
          <div class="topbar-right"><button id="browser-close" type="button">Close</button></div>
        </header>
      </main>`;
  }
  return `
    <main class="oysterun-utility-surface" style="--safe-area-top: ${safeAreaTop}px">
      <header class="utility-topbar">
        <button id="terminal-back" type="button">Back</button>
        <div><strong>Terminal</strong><span>Connected</span></div>
        <button id="terminal-close" type="button">Close</button>
      </header>
      <section class="utility-content">Terminal content</section>
    </main>`;
}

function controlIds(surface) {
  return surface === "browser"
    ? ["browser-back", "browser-close"]
    : ["terminal-back", "terminal-close"];
}

async function render(page, { css, surface, safeAreaTop }) {
  await page.setContent(`<!doctype html>
    <html>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
        <style>
          * { box-sizing: border-box; }
          html, body { width: 100%; height: 100%; margin: 0; }
          button { font: inherit; }
          ${css}
        </style>
      </head>
      <body>${markup(surface, safeAreaTop)}</body>
    </html>`);
  await page.evaluate((ids) => {
    for (const id of ids) {
      document.getElementById(id)?.addEventListener("click", (event) => {
        event.currentTarget.dataset.clicked = "true";
      });
    }
  }, controlIds(surface));
}

async function assertSafeAndClickable(page, { surface, safeAreaTop }) {
  const selector = surface === "browser" ? ".topbar" : ".utility-topbar";
  const expectedHeight = 64 + safeAreaTop;
  const topbar = await page.locator(selector).boundingBox();
  assert.ok(topbar, `${surface}: topbar must render`);
  assert.equal(topbar.height, expectedHeight, `${surface}: topbar height includes safe area`);

  for (const id of controlIds(surface)) {
    const locator = page.locator(`#${id}`);
    const rect = await locator.boundingBox();
    assert.ok(rect, `${surface}: #${id} must render`);
    assert.ok(
      rect.y >= safeAreaTop,
      `${surface}: #${id} top ${rect.y} must be below safe-area top ${safeAreaTop}`,
    );

    const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const hit = await page.evaluate(
      ({ id: targetId, x, y }) => {
        const target = document.getElementById(targetId);
        const element = document.elementFromPoint(x, y);
        return Boolean(target && element && (target === element || target.contains(element)));
      },
      { id, ...center },
    );
    assert.equal(hit, true, `${surface}: elementFromPoint must reach #${id}`);
    await page.mouse.click(center.x, center.y);
    await assert.doesNotReject(async () => {
      await locator.waitFor({ state: "visible" });
    });
    assert.equal(await locator.getAttribute("data-clicked"), "true", `${surface}: #${id} clicks`);
  }
}

test("390px Browser and Terminal topbars honor 47px and 0px safe areas", async () => {
  const browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    for (const surface of ["browser", "terminal"]) {
      for (const safeAreaTop of [47, 0]) {
        await render(page, { css: currentCss[surface], surface, safeAreaTop });
        await assertSafeAndClickable(page, { surface, safeAreaTop });
      }
    }
  } finally {
    await browser.close();
  }
});

test("optional local-render before and after screenshots", async (t) => {
  const screenshotDir = process.env.APP_SAFE_AREA_SCREENSHOT_DIR;
  if (!screenshotDir) {
    t.skip("APP_SAFE_AREA_SCREENSHOT_DIR is not set");
    return;
  }
  await mkdir(screenshotDir, { recursive: true });
  const previousCss = {
    browser: baselineCss(mailCssPath),
    terminal: baselineCss(utilityCssPath),
  };
  const browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    for (const surface of ["browser", "terminal"]) {
      for (const state of ["before", "after"]) {
        const css = state === "before" ? previousCss[surface] : currentCss[surface];
        await render(page, { css, surface, safeAreaTop: 47 });
        await page.screenshot({
          path: path.join(screenshotDir, `${surface}-${state}-safe-area-47.png`),
          fullPage: true,
        });
      }
    }
  } finally {
    await browser.close();
  }
});
