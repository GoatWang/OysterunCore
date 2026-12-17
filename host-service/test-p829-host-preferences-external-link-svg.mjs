import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import {
  setupThrough,
  finishBoundaryTests,
  routeTestServer,
  TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";

// P829 (Owner 2026-12-16 Option A): All 3 ⓘ external links in HostPreferencesSurface.tsx
// replace Unicode ↗ (U+2197) with the locked 12x12 3-path external-link SVG matching WebsiteSurface.tsx.

const EXPECTED_PATHS = [
  "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  "M15 3h6v6",
  "M10 14L21 3",
];

const TARGET_POPOVERS = [
  {
    sectionId: "host-preferences-connection-section",
    href: "https://oysterun.com/guides/managed-relay-usage/en/index.html",
    text: "More info",
  },
  {
    sectionId: "host-preferences-voice-input-section",
    href: "https://platform.openai.com/api-keys",
    text: "OpenAI API Keys",
  },
  {
    sectionId: "host-oysterun-skills-section",
    href: "https://oysterun.com/guides/install-and-use-a-skill/en/index.html#skills-video-walkthrough",
    text: "More info",
  },
];

// 1. Source contract check: zero Unicode ↗ in HostPreferencesSurface.tsx and paths match WebsiteSurface.tsx.
const hostPrefsSource = readFileSync(
  new URL("../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx", import.meta.url),
  "utf8"
);
const websiteSource = readFileSync(
  new URL("../dev/client/web-chat/src/oysterun/surfaces/standalone/WebsiteSurface.tsx", import.meta.url),
  "utf8"
);
assert.equal(hostPrefsSource.includes("\u2197"), false, "HostPreferencesSurface.tsx must not contain Unicode ↗ (U+2197)");
for (const pathD of EXPECTED_PATHS) {
  assert.ok(websiteSource.includes(`d="${pathD}"`), `WebsiteSurface.tsx reference path missing: ${pathD}`);
  assert.ok(hostPrefsSource.includes(`d="${pathD}"`), `HostPreferencesSurface.tsx missing locked Option A path: ${pathD}`);
}

await setupThrough(27);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();

  await page.route("**/skills/status", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        status: "oysterun_skills_status",
        browse_root: "/Users/you/OysterunAgents",
        folders: [],
        updatable: 0,
        totals: { up_to_date: 0, outdated: 0, not_installed: 0, not_owned: 0, modified: 0, unreadable: 0 },
        checked_at: "2026-12-16T08:00:00Z",
        host_version: "1.6.0-beta.59",
        job: null,
        reminder: { visible: false, version: "1.6.0-beta.59" },
      },
    });
  });

  await page.goto(routeTestServer.baseURL + "/app/settings");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();
  await expect(page.locator("#host-preferences-connection-section")).toBeVisible();

  const verifyAllThreeAtViewport = async (label, width, height) => {
    await page.setViewportSize({ width, height });
    for (const target of TARGET_POPOVERS) {
      const trigger = page.locator(`[data-oysterun-info-btn="${target.sectionId}"]`);
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const pop = page.locator(`[data-oysterun-info-popover="${target.sectionId}"]`);
      await expect(pop).toBeVisible();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      const popText = await pop.innerText();
      assert.equal(popText.includes("\u2197"), false, `${label} ${target.sectionId}: popover text must not contain ↗`);

      const link = pop.locator(`a[href="${target.href}"]`);
      await expect(link).toHaveCount(1);
      await expect(link).toHaveText(target.text);
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(link).toHaveAttribute("rel", "noreferrer");

      const svgMetrics = await link.evaluate((anchor) => {
        const svg = anchor.querySelector("svg");
        if (!svg) return null;
        const paths = [...svg.querySelectorAll("path")].map((p) => p.getAttribute("d"));
        const style = getComputedStyle(svg);
        const svgRect = svg.getBoundingClientRect();
        const popEl = anchor.closest("[data-oysterun-info-popover]");
        const popRect = popEl?.getBoundingClientRect();
        return {
          textContent: anchor.textContent,
          viewBox: svg.getAttribute("viewBox"),
          widthAttr: svg.getAttribute("width"),
          heightAttr: svg.getAttribute("height"),
          fill: svg.getAttribute("fill"),
          stroke: svg.getAttribute("stroke"),
          strokeWidth: svg.getAttribute("stroke-width"),
          strokeLinecap: svg.getAttribute("stroke-linecap"),
          strokeLinejoin: svg.getAttribute("stroke-linejoin"),
          ariaHidden: svg.getAttribute("aria-hidden"),
          focusable: svg.getAttribute("focusable"),
          paths,
          display: style.display,
          verticalAlign: style.verticalAlign,
          marginLeft: style.marginLeft,
          flexShrink: style.flexShrink,
          renderedWidth: Math.round(svgRect.width),
          renderedHeight: Math.round(svgRect.height),
          insidePopover: Boolean(
            popRect &&
              svgRect.left >= popRect.left &&
              svgRect.right <= popRect.right &&
              svgRect.top >= popRect.top &&
              svgRect.bottom <= popRect.bottom
          ),
        };
      });

      assert.ok(svgMetrics, `${label} ${target.sectionId}: external link must render <svg>`);
      assert.equal(svgMetrics.textContent, target.text, `${label} ${target.sectionId}: no trailing whitespace or Unicode arrow inside anchor`);
      assert.equal(svgMetrics.viewBox, "0 0 24 24");
      assert.equal(svgMetrics.widthAttr, "12");
      assert.equal(svgMetrics.heightAttr, "12");
      assert.equal(svgMetrics.fill, "none");
      assert.equal(svgMetrics.stroke, "currentColor");
      assert.equal(svgMetrics.strokeWidth, "2");
      assert.equal(svgMetrics.strokeLinecap, "round");
      assert.equal(svgMetrics.strokeLinejoin, "round");
      assert.equal(svgMetrics.ariaHidden, "true");
      assert.equal(svgMetrics.focusable, "false");
      assert.deepEqual(svgMetrics.paths, EXPECTED_PATHS);
      assert.equal(svgMetrics.display, "inline-block");
      assert.equal(svgMetrics.verticalAlign, "-1.5px");
      assert.equal(svgMetrics.marginLeft, "3px");
      assert.equal(svgMetrics.flexShrink, "0");
      assert.equal(svgMetrics.renderedWidth, 12);
      assert.equal(svgMetrics.renderedHeight, 12);
      assert.equal(svgMetrics.insidePopover, true, `${label} ${target.sectionId}: SVG must not clip or overflow popover`);

      await page.keyboard.press("Escape");
      await expect(pop).toHaveCount(0);
    }
  };

  await verifyAllThreeAtViewport("desktop-1280x860", 1280, 860);
  await verifyAllThreeAtViewport("phone-390x844", 390, 844);
  console.log("P829 Host Preferences external-link SVG checks passed (3 popovers x desktop + phone)");
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
