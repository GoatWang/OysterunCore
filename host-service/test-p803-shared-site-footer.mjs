// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { chromium } from "playwright";

import {
  SHARED_SITE_FOOTER_FEEDBACK_EMAIL,
  SHARED_SITE_FOOTER_HOME_URL,
  SHARED_SITE_FOOTER_LOGO_DATA_URI,
  SHARED_SITE_FOOTER_MARKER,
  SHARED_SITE_FOOTER_REPORT_BASE_URL,
  injectSharedSiteFooterHtml,
} from "./shared-site-footer.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");

test("P803 unit: injectSharedSiteFooterHtml injects Shadow DOM footer before last </body> with official logo and 3 links", () => {
  assert.match(SHARED_SITE_FOOTER_LOGO_DATA_URI, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
  const raw = "<!doctype html><html><head><title>Hi</title></head><body><main>Hello</main></body></html>";
  const injectedBuf = injectSharedSiteFooterHtml(raw);
  const html = injectedBuf.toString("utf8");

  assert.ok(html.includes(SHARED_SITE_FOOTER_MARKER));
  assert.ok(html.indexOf(SHARED_SITE_FOOTER_MARKER) < html.lastIndexOf("</body>"));
  assert.ok(html.includes("attachShadow"));
  assert.ok(html.includes(SHARED_SITE_FOOTER_HOME_URL));
  assert.ok(html.includes(`mailto:${SHARED_SITE_FOOTER_FEEDBACK_EMAIL}`));
  assert.ok(html.includes(SHARED_SITE_FOOTER_REPORT_BASE_URL));
  assert.ok(html.includes(SHARED_SITE_FOOTER_LOGO_DATA_URI));

  // Idempotent: second call does not duplicate footer
  const second = injectSharedSiteFooterHtml(injectedBuf).toString("utf8");
  assert.equal(second.split(SHARED_SITE_FOOTER_MARKER).length - 1, 1);

  // Fragment without </body> still appends cleanly
  const frag = injectSharedSiteFooterHtml("<p>Fragment</p>").toString("utf8");
  assert.ok(frag.startsWith("<p>Fragment</p>"));
  assert.ok(frag.includes(SHARED_SITE_FOOTER_MARKER));
});

test("P803 live Host HTTP + Playwright: injects into public/password HTML only, preserves Content-Length, isolates Shadow DOM, and prefills report-abuse ?url=", async () => {
  const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p803-"));
  const configDir = join(testRoot, "config");
  const browseRoot = join(testRoot, "agents");
  const password = "p803-owner-password";
  const sitePassword = "p803-site-password";

  const makeSite = (name, access, extraFiles = {}) => {
    const agentDir = join(browseRoot, name);
    const siteDir = join(agentDir, ".oysterun", "site");
    mkdirSync(siteDir, { recursive: true });
    writeFileSync(
      join(agentDir, ".oysterun", "config.json"),
      JSON.stringify({
        web: {
          access,
          root: ".oysterun/site",
        },
      })
    );
    if (access === "password") {
      writeFileSync(
        join(agentDir, ".oysterun", "local.json"),
        JSON.stringify({ web: { password: sitePassword } })
      );
    }
    writeFileSync(
      join(siteDir, "index.html"),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:#ffffff;color:#111;}footer{display:none!important;color:red!important;}</style></head><body><main><h1>${name}</h1></main></body></html>`
    );
    for (const [file, content] of Object.entries(extraFiles)) {
      writeFileSync(join(siteDir, file), content);
    }
  };

  makeSite("site-public", "public", {
    "dark.html":
      '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#14171c;color:#eee;}</style></head><body><main><h1>Dark Site</h1></main></body></html>',
    "style.css": "body { color: #333; }\n",
    "data.json": JSON.stringify({ hello: "world" }),
  });
  makeSite("site-password", "password");
  makeSite("site-private", "owner_only");

  const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig, writeCloudIdentity } = await import(`./config.mjs?p803=${Date.now()}`);
  const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p803=${Date.now()}`);
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(password),
    default_browse_path: browseRoot,
    debug_fixture_provider_enabled: true,
  });
  writeCloudIdentity({
    backend_url: "http://127.0.0.1:1",
    host_id: "p803-host",
    device_token: ["p803", "host", "credential"].join("-"),
    bound_provider: "google",
    bound_user_id: "user-p803",
    bound_email_display: "owner@example.com",
    claimed_at: "2026-12-13T00:00:00Z",
  });
  if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

  const freePort = () =>
    new Promise((resolve, reject) => {
      const s = createServer();
      s.once("error", reject);
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close((err) => (err ? reject(err) : resolve(port)));
      });
    });

  const port = await freePort();
  const sitePort = await freePort();
  assert.notEqual(port, 8802);
  assert.notEqual(sitePort, 8802);
  const baseUrl = `http://127.0.0.1:${port}`;
  const siteBaseUrl = `http://127.0.0.1:${sitePort}`;

  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
  Object.assign(childEnv, {
    HOME: testRoot,
    CODEX_HOME: join(testRoot, ".codex"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_SITE_PORT: String(sitePort),
    OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: REPO_ROOT,
  });

  const logs = [];
  const host = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  host.stdout.on("data", (c) => logs.push(c.toString()));
  host.stderr.on("data", (c) => logs.push(c.toString()));

  let browser;
  try {
    const deadline = Date.now() + 30_000;
    let ready = false;
    while (Date.now() < deadline) {
      const [h1, h2] = await Promise.all([
        fetch(`${baseUrl}/health`).catch(() => ({ ok: false })),
        fetch(`${siteBaseUrl}/health`).catch(() => ({ ok: false })),
      ]);
      if (h1.ok && h2.ok) {
        ready = true;
        break;
      }
      if (host.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(ready, `Host did not become ready:\n${logs.join("")}`);

    // 1. Public HTML (identity): injected with exact Content-Length
    let pubRes;
    try {
      pubRes = await fetch(`${siteBaseUrl}/sites/site-public/index.html`, {
        headers: { "Accept-Encoding": "identity" },
        redirect: "manual",
      });
    } catch (err) {
      throw new Error(`pubRes fetch failed: ${err.message} cause=${err.cause?.message || err.cause}\nHost logs:\n${logs.join("")}`);
    }
    assert.equal(pubRes.status, 200, logs.join(""));
    const pubBytes = Buffer.from(await pubRes.arrayBuffer());
    assert.equal(Number(pubRes.headers.get("content-length")), pubBytes.length, "exact Content-Length on public HTML");
    assert.ok(pubBytes.toString("utf8").includes(SHARED_SITE_FOOTER_MARKER));

    // 2. Public non-HTML assets: NOT injected
    const cssRes = await fetch(`${siteBaseUrl}/sites/site-public/style.css`);
    assert.equal(cssRes.status, 200);
    assert.doesNotMatch(await cssRes.text(), new RegExp(SHARED_SITE_FOOTER_MARKER));

    const jsonRes = await fetch(`${siteBaseUrl}/sites/site-public/data.json`);
    assert.equal(jsonRes.status, 200);
    const jsonText = await jsonRes.text();
    assert.deepEqual(JSON.parse(jsonText), { hello: "world" });

    // 3. Public 404 error page: NOT injected
    const notFoundRes = await fetch(`${siteBaseUrl}/sites/site-public/does-not-exist.html`);
    assert.equal(notFoundRes.status, 404);
    assert.doesNotMatch(await notFoundRes.text(), new RegExp(SHARED_SITE_FOOTER_MARKER));

    // 4. Password-protected HTML: login page NOT injected, authenticated page IS injected
    const pwLoginPage = await fetch(`${siteBaseUrl}/sites/site-password/__login`);
    assert.equal(pwLoginPage.status, 200);
    assert.doesNotMatch(await pwLoginPage.text(), new RegExp(SHARED_SITE_FOOTER_MARKER));

    const pwAuth = await fetch(`${siteBaseUrl}/sites/site-password/__auth`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `password=${encodeURIComponent(sitePassword)}&next=${encodeURIComponent("/sites/site-password/index.html")}`,
      redirect: "manual",
    });
    assert.equal(pwAuth.status, 302);
    const pwCookie = pwAuth.headers.get("set-cookie")?.split(";")[0];
    assert.ok(pwCookie);
    const pwHtmlRes = await fetch(`${siteBaseUrl}/sites/site-password/index.html`, {
      headers: { Cookie: pwCookie, "Accept-Encoding": "identity" },
    });
    assert.equal(pwHtmlRes.status, 200);
    const pwBytes = Buffer.from(await pwHtmlRes.arrayBuffer());
    assert.equal(Number(pwHtmlRes.headers.get("content-length")), pwBytes.length, "exact Content-Length on password HTML");
    assert.ok(pwBytes.toString("utf8").includes(SHARED_SITE_FOOTER_MARKER));

    // 5. owner_only HTML: NOT injected
    const ownerLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password }),
    });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = (await ownerLogin.json()).token;
    const handoff = await fetch(
      `${baseUrl}/site-owner-handoff?target=${encodeURIComponent("/sites/site-private/index.html")}`,
      {
        headers: { Authorization: `Bearer ${ownerToken}` },
        redirect: "manual",
      }
    );
    assert.equal(handoff.status, 302);
    const handoffLoc = handoff.headers.get("location");
    const redeem = await fetch(handoffLoc, { redirect: "manual" });
    assert.equal(redeem.status, 302);
    const ownerSiteCookie = redeem.headers.get("set-cookie")?.split(";")[0];
    assert.ok(ownerSiteCookie);
    const privHtmlRes = await fetch(`${siteBaseUrl}/sites/site-private/index.html`, {
      headers: { Cookie: ownerSiteCookie },
    });
    assert.equal(privHtmlRes.status, 200);
    assert.doesNotMatch(await privHtmlRes.text(), new RegExp(SHARED_SITE_FOOTER_MARKER), "owner_only must not inject footer");

    // 6. Real Chromium Shadow DOM, light/dark, 2-line centered layout on both phone (390px) and desktop (1280px), and report-abuse ?url= prefill
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`${siteBaseUrl}/sites/site-public/index.html`, { waitUntil: "load" });
    const inspectFooterLayout = () =>
      page.evaluate(() => {
        const host = document.getElementById("oysterun-shared-site-footer");
        const root = host?.shadowRoot;
        const footer = root?.querySelector("footer.bar");
        const brand = root?.querySelector("a.brand");
        const linksRow = root?.querySelector(".links");
        const seps = [...(root?.querySelectorAll(".sep") || [])];
        const img = root?.querySelector("img.logo");
        const links = [...(root?.querySelectorAll("a") || [])].map((a) => ({
          text: a.textContent?.trim(),
          href: a.getAttribute("href"),
          target: a.getAttribute("target"),
          rel: a.getAttribute("rel"),
          rect: a.getBoundingClientRect().toJSON(),
        }));
        const footerRect = footer ? footer.getBoundingClientRect().toJSON() : null;
        const brandRect = brand ? brand.getBoundingClientRect().toJSON() : null;
        const linksRowRect = linksRow ? linksRow.getBoundingClientRect().toJSON() : null;
        const sepRect = seps[0] ? seps[0].getBoundingClientRect().toJSON() : null;
        return {
          hasShadow: Boolean(root),
          visible: footer ? getComputedStyle(footer).display !== "none" : false,
          isDark: footer ? footer.classList.contains("dark") : null,
          logoLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          sepCount: seps.length,
          footerRect,
          brandRect,
          linksRowRect,
          sepRect,
          links,
        };
      });

    for (const vp of [
      { name: "phone-390", width: 390, height: 844 },
      { name: "desktop-1280", width: 1280, height: 800 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const check = await inspectFooterLayout();
      assert.equal(check.hasShadow, true, `${vp.name}: shadow root present`);
      assert.equal(check.visible, true, `${vp.name}: user CSS footer{display:none!important} must not hide Shadow DOM footer`);
      assert.equal(check.isDark, false, `${vp.name}: light background uses light footer`);
      assert.equal(check.logoLoaded, true, `${vp.name}: embedded official logo must render`);
      assert.equal(check.overflowX, false, `${vp.name}: no horizontal overflow`);
      assert.equal(check.links.length, 3, `${vp.name}: 3 links rendered`);
      assert.equal(check.links[0].text, "Powered by Oysterun");
      assert.equal(check.links[0].href, "https://oysterun.com");
      assert.equal(check.links[0].rel, "noopener noreferrer");
      assert.equal(check.links[1].text, "Feedback");
      assert.equal(check.links[1].href, "mailto:feedback@oysterun.com");
      assert.equal(check.links[2].text, "Report abuse");
      assert.equal(
        check.links[2].href,
        `https://oysterun.com/report-abuse/?url=${encodeURIComponent(`${siteBaseUrl}/sites/site-public/index.html`)}`
      );
      // 2-line centered layout: Line 1 = brand, Line 2 = Feedback · Report abuse, exactly 1 middle dot strictly between them
      assert.equal(check.sepCount, 1, `${vp.name}: exactly 1 middle dot separator (no dangling dot)`);
      assert.ok(
        check.linksRowRect.top >= check.brandRect.bottom - 1,
        `${vp.name}: Line 2 must sit strictly below Line 1 (brandBottom=${check.brandRect.bottom}, linksTop=${check.linksRowRect.top})`
      );
      assert.ok(
        Math.abs(check.links[1].rect.top - check.links[2].rect.top) <= 2,
        `${vp.name}: Feedback and Report abuse must stay on the same Line 2`
      );
      assert.ok(
        check.sepRect.left >= check.links[1].rect.right - 1 && check.sepRect.right <= check.links[2].rect.left + 1,
        `${vp.name}: middle dot must sit strictly between Feedback and Report abuse`
      );
      const footerCenterX = check.footerRect.left + check.footerRect.width / 2;
      const brandCenterX = check.brandRect.left + check.brandRect.width / 2;
      const linksCenterX = check.linksRowRect.left + check.linksRowRect.width / 2;
      assert.ok(
        Math.abs(brandCenterX - footerCenterX) <= 3 && Math.abs(linksCenterX - footerCenterX) <= 3,
        `${vp.name}: both footer lines must be centered (footerCenterX=${footerCenterX}, brandCenterX=${brandCenterX}, linksCenterX=${linksCenterX})`
      );
    }

    // Dark page adapts to dark mode
    await page.goto(`${siteBaseUrl}/sites/site-public/dark.html`, { waitUntil: "load" });
    const isDark = await page.evaluate(() =>
      Boolean(document.getElementById("oysterun-shared-site-footer")?.shadowRoot?.querySelector("footer.bar.dark"))
    );
    assert.equal(isDark, true, "dark background page activates dark footer styling");

    // Static report-abuse pages prefill ?url= into mailto:abuse@oysterun.com and copy template
    const sampleUrl = "https://demo--sites.tunnel.oysterun.com/sites/demo/page.html";
    for (const locale of ["en", "zh"]) {
      const fileUrl = `${pathToFileURL(join(REPO_ROOT, `static/site/report-abuse/${locale}/index.html`)).href}?url=${encodeURIComponent(sampleUrl)}`;
      await page.goto(fileUrl, { waitUntil: "load" });
      const reportCheck = await page.evaluate(() => {
        const btn = document.querySelector('a.button.primary[href^="mailto:"]');
        const tmpl = document.querySelector("[data-prompt-text]");
        return { href: btn?.getAttribute("href") || "", tmpl: tmpl?.textContent || "" };
      });
      const parsed = new URL(reportCheck.href);
      assert.equal(parsed.pathname, "abuse@oysterun.com");
      assert.ok(parsed.searchParams.get("body")?.includes(sampleUrl), `report-abuse ${locale} mailto body prefills ?url=`);
      assert.ok(reportCheck.tmpl.includes(sampleUrl), `report-abuse ${locale} copy template prefills ?url=`);
    }
  } finally {
    await browser?.close().catch(() => undefined);
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
    if (host.exitCode === null) host.kill("SIGKILL");
    rmSync(testRoot, { recursive: true, force: true });
  }
});
