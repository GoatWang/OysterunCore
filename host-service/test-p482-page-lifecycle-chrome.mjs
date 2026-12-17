// P482 correction 2: in real Chromium, freeze and resume fired at the document
// without bubbling (as the Page Lifecycle spec fires them) reach the browser
// module's listeners, and both records reach the Host diagnostic endpoint.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const connectivity = join(dirname(fileURLToPath(import.meta.url)), "../dev/client/connectivity");
const ORIGIN = "http://p482-lifecycle.test";

test("a frozen and resumed Chromium page reports browser_page_frozen and browser_page_resumed", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const diagnostics = [];
    const events = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><script>
            window.__raw = [];
            for (const name of ["freeze", "resume"]) document.addEventListener(name, () => window.__raw.push(name), { capture: true });
          </script><script type="module">
            import { getManagedHostBrowserConnection } from "/connectivity/managed-host-browser.mjs";
            getManagedHostBrowserConnection();
            window.__p482Ready = true;
          </script>`,
        });
      }
      if (url.pathname.startsWith("/connectivity/") && url.pathname.endsWith(".mjs")) {
        const file = normalize(join(connectivity, url.pathname.slice("/connectivity/".length)));
        assert.ok(file.startsWith(connectivity));
        return route.fulfill({ contentType: "text/javascript", body: await readFile(file, "utf8") });
      }
      if (url.pathname === "/connectivity/webrtc/diagnostic") {
        const event = JSON.parse(route.request().postData() || "{}").event || {};
        diagnostics.push(event.event_type);
        events.push(event);
        return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
      }
      return route.fulfill({ status: 404, body: "" });
    });
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => window.__p482Ready === true);
    // A real freeze needs a hidden page, and a headless page stays visible
    // (Page.setWebLifecycleState fires nothing here). So Chromium dispatches the
    // events exactly as the Page Lifecycle spec fires them: at the document,
    // not bubbling. A plain window listener (the earlier code) never sees them.
    const seenOnWindow = await page.evaluate(() => {
      const seen = [];
      for (const name of ["freeze", "resume"]) window.addEventListener(name, () => seen.push(name));
      document.dispatchEvent(new Event("freeze", { bubbles: false }));
      document.dispatchEvent(new Event("resume", { bubbles: false }));
      return seen;
    });
    assert.deepEqual(seenOnWindow, [], "a bubbling-phase window listener misses document lifecycle events");
    const deadline = Date.now() + 5_000;
    // P616: a page being frozen cannot send; its record waits and is sent after the resume.
    while (Date.now() < deadline && !(diagnostics.includes("browser_page_resumed") && diagnostics.includes("browser_page_frozen"))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const raw = await page.evaluate(() => window.__raw);
    assert.deepEqual(raw, ["freeze", "resume"]);
    assert.ok(diagnostics.includes("browser_page_frozen"), `frozen recorded: ${diagnostics}`);
    assert.ok(diagnostics.includes("browser_page_resumed"), `resumed recorded: ${diagnostics}`);
    assert.ok(
      diagnostics.indexOf("browser_page_frozen") > diagnostics.indexOf("browser_page_resumed"),
      `the frozen record is resent after the resume: ${diagnostics}`
    );
    const frozen = events.find((event) => event.event_type === "browser_page_frozen");
    assert.ok(Number.isFinite(Date.parse(frozen.started_at)), "the frozen record keeps the time of the freeze");
  } finally {
    await browser.close();
  }
});
