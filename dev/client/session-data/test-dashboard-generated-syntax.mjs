// P452: the production-isolation guard runs before any product module is imported.
import "../../../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "@playwright/test";

const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({
  headless: true,
  executablePath: existsSync(chromePath) ? chromePath : undefined,
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(new URL("../web/index.html", import.meta.url).href);
  const result = await page.evaluate(() => {
    const attributes = [...document.querySelectorAll("*")].flatMap((element) =>
      [...element.attributes].map((attribute) => ({
        element: element.localName,
        name: attribute.name,
        value: attribute.value,
      })),
    );
    return {
      retainedTemplates: document.querySelectorAll('[data-oysterun-retained-template="true"]').length,
      executableInlineScripts: [...document.scripts].filter(
        (script) => !script.src && !script.type.includes("json") && script.textContent.trim()
      ).length,
      inlineEventHandlers: attributes.filter(({ name }) => name.toLowerCase().startsWith("on")),
      javascriptUrls: attributes.filter(({ value }) => /^\s*javascript:/i.test(value)),
    };
  });
  assert.equal(result.retainedTemplates, 1);
  assert.equal(result.executableInlineScripts, 0);
  assert.deepEqual(result.inlineEventHandlers, []);
  assert.deepEqual(result.javascriptUrls, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ status: "PASS", ...result }));
} finally {
  await browser.close();
}
