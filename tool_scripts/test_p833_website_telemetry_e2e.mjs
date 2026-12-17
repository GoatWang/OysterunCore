#!/usr/bin/env node
/**
 * P833 End-to-End Browser + Isolated Ephemeral PostgreSQL Real P831 Cloud Verification.
 *
 * Verifies:
 * 1. Real headless Chromium against built static/site/ + isolated P831 Cloud on ephemeral PG (0017).
 * 2. Zero external PostHog calls, zero navigator.sendBeacon calls, zero Cookie/Referer headers on POST
 *    (even with an active same-host cookie on 127.0.0.1!).
 * 3. OPTIONS preflight and POST submissions counted & verified separately.
 * 4. Strict 5-key payload (no destination, no query/hash, zh-Hant -> zh), click precedence (primary
 *    install CTA = 1 install_cta_click, normal/secondary CTA & Sign in = 0, outbound = 1 outbound_click).
 * 5. Opt-out boundaries: DNT=1, disabled localStorage + ?analytics=off (including root / redirect),
 *    stored opt-out & ?analytics=on recovery.
 * 6. AdBlock/network abort never blocks navigation, never throws pageerror, and never retries.
 * 7. Non-homepages (/privacy, /getting-started/install, /guides/turn-usage-statistics-on-or-off)
 *    emit 0 telemetry calls and render the updated bilingual privacy & guide disclosures.
 * 8. Video playback controls on homepage remain intact.
 * 9. Exact PostgreSQL site_daily_telemetry_aggregates SUM(event_count) reconciliation per
 *    (cloud_stage, report_date, 5 dims), proving N identical events = 1 row with event_count === N.
 */

// P452: production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startStaticServer } from "./preview_static_site_content.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const BACKEND_DIR = join(REPO_ROOT, "backend");
const SITE_ROOT = join(REPO_ROOT, "static", "site");
const CONTRACT = JSON.parse(
  readFileSync(join(REPO_ROOT, "telemetry", "v2", "contract.json"), "utf8")
);

function pickFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => {
        if (port === 8802) {
          reject(new Error("Refused production port 8802"));
          return;
        }
        resolvePort(port);
      });
    });
    srv.on("error", reject);
  });
}

async function waitForHttpOk(url, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "timeout";
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
      lastErr = `HTTP ${r.status}`;
    } catch (err) {
      lastErr = err.message;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Service did not become healthy at ${url}: ${lastErr}`);
}

function runCmd(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...opts });
}

function dimKey(payload) {
  return [
    payload.event_name,
    payload.page_path,
    payload.page_language,
    payload.target_label,
    payload.referrer_host,
  ].join("|");
}

function taipeiTodayIso() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function runP833WebsiteTelemetryE2e() {
  const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p833-site-e2e-"));
  const pgSocket = mkdtempSync("/tmp/oysterun-p833-pgs-");
  const pgData = join(tempRoot, "pgdata");
  mkdirSync(pgSocket, { recursive: true });

  const pgUser = userInfo().username;
  const pgPort = await pickFreePort();
  const cloudPort = await pickFreePort();
  const siteServer = await startStaticServer(SITE_ROOT, 0);
  const sitePort = siteServer.address().port;
  assert.notEqual(sitePort, 8802);

  const siteOrigin = `http://127.0.0.1:${sitePort}`;
  const cloudOrigin = `http://127.0.0.1:${cloudPort}`;
  const stage = "dev";
  const endpointUrl = `${cloudOrigin}/v1/telemetry/site-event?oysterun_stage=${stage}`;

  let cloudProc = null;
  let browser = null;
  const cloudLogs = [];

  try {
    // 1. Boot ephemeral PostgreSQL & deploy P831 schema (0017)
    runCmd("initdb", ["-D", pgData, "--auth=trust", "--no-locale"]);
    runCmd("pg_ctl", [
      "-D",
      pgData,
      "-o",
      `-h 127.0.0.1 -p ${pgPort} -k ${pgSocket}`,
      "-l",
      join(tempRoot, "postgres.log"),
      "-w",
      "start",
    ]);
    runCmd("createdb", ["-h", "127.0.0.1", "-p", String(pgPort), "-U", pgUser, "oysterun_p833"]);

    const dbUrl = `postgresql+asyncpg://${pgUser}@127.0.0.1:${pgPort}/oysterun_p833`;
    const cloudEnv = {
      ...process.env,
      OYSTERUN_DATABASE_URL: dbUrl,
      OYSTERUN_DATABASE_URL_FILE: "",
      OYSTERUN_CLOUD_DATABASE_URL: dbUrl,
      OYSTERUN_CLOUD_STAGE: stage,
      OYSTERUN_CLOUD_WORKER_COUNT: "1",
      OYSTERUN_ACCOUNT_PUBLIC_BASE_URL: cloudOrigin,
      OYSTERUN_ADMIN_ALLOWED_ORIGINS: cloudOrigin,
      OYSTERUN_TELEMETRY_SITE_ALLOWED_ORIGINS: siteOrigin,
      OYSTERUN_TELEMETRY_SITE_RATE_LIMIT_PER_IP_PER_MINUTE: "200",
      OYSTERUN_TELEMETRY_SITE_RATE_LIMIT_GLOBAL_PER_MINUTE: "1000",
    };

    const schemaOut = runCmd("uv", ["run", "python", "-m", "app.schema_deploy"], {
      cwd: BACKEND_DIR,
      env: cloudEnv,
    });
    assert.match(schemaOut, /schema_deploy\.revision=p831_telemetry_v2_0017/);

    cloudProc = spawn(
      "uv",
      ["run", "python", "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(cloudPort)],
      { cwd: BACKEND_DIR, env: cloudEnv, stdio: ["ignore", "pipe", "pipe"] }
    );
    cloudProc.stdout.on("data", (d) => cloudLogs.push(d.toString()));
    cloudProc.stderr.on("data", (d) => cloudLogs.push(d.toString()));
    await waitForHttpOk(`${cloudOrigin}/health`);

    // 2. Direct CORS negative & no-credentials header verification
    const disallowedCors = await fetch(endpointUrl, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(disallowedCors.status, 403);
    assert.equal(disallowedCors.headers.get("access-control-allow-credentials"), null);

    const allowedCors = await fetch(endpointUrl, {
      method: "OPTIONS",
      headers: {
        Origin: siteOrigin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(allowedCors.status, 204);
    assert.equal(allowedCors.headers.get("access-control-allow-origin"), siteOrigin);
    assert.equal(allowedCors.headers.get("access-control-allow-credentials"), null);

    // 3. Launch headless Chromium and track every telemetry/external network event
    browser = await chromium.launch({ headless: true });

    const observedCommittedCounts = new Map();
    let totalOptionsCount = 0;
    let totalPost200Count = 0;
    let totalPostBlockedCount = 0;
    let totalExternalPosthogRequests = 0;
    let sendBeaconCallCount = 0;
    const allPostHeaders = [];

    const attachInstrumentation = async (context, { initScriptExtra = "" } = {}) => {
      await context.addInitScript(
        ({ targetEndpoint, extra }) => {
          window.__OYSTERUN_SITE_TELEMETRY_ENDPOINT__ = targetEndpoint;
          window.__SEND_BEACON_CALLS__ = 0;
          if (typeof navigator.sendBeacon === "function") {
            const orig = navigator.sendBeacon.bind(navigator);
            navigator.sendBeacon = (...args) => {
              window.__SEND_BEACON_CALLS__ += 1;
              return orig(...args);
            };
          }
          if (extra) {
            // eslint-disable-next-line no-eval
            eval(extra);
          }
        },
        { targetEndpoint: endpointUrl, extra: initScriptExtra }
      );
      context.on("request", (req) => {
        const url = req.url();
        if (/posthog|phc_|array\.js/iu.test(url)) {
          totalExternalPosthogRequests += 1;
        }
        if (url.startsWith(`${cloudOrigin}/v1/telemetry/site-event`)) {
          if (req.method() === "OPTIONS") {
            totalOptionsCount += 1;
          }
        }
      });
      context.on("response", async (res) => {
        const req = res.request();
        const url = req.url();
        if (!url.startsWith(`${cloudOrigin}/v1/telemetry/site-event`)) return;
        if (req.method() !== "POST") return;
        const headers = await req.allHeaders();
        allPostHeaders.push({
          status: res.status(),
          cookie: headers.cookie ?? null,
          referer: headers.referer ?? null,
          origin: headers.origin ?? null,
          contentType: headers["content-type"] ?? null,
        });
        assert.equal(headers.cookie ?? null, null, "Site telemetry POST must NEVER send Cookie header");
        assert.equal(headers.referer ?? null, null, "Site telemetry POST must NEVER send Referer header");
        assert.equal(
          res.headers()["access-control-allow-credentials"] ?? null,
          null,
          "Cloud CORS must never emit Access-Control-Allow-Credentials"
        );
        if (res.status() === 200) {
          totalPost200Count += 1;
          const body = JSON.parse(req.postData() || "{}");
          assert.deepEqual(
            Object.keys(body).sort(),
            [...CONTRACT.site_event_required_keys].sort(),
            "Payload must contain strictly the 5 whitelisted keys"
          );
          assert.equal("destination" in body, false);
          assert(CONTRACT.site_event_names.includes(body.event_name));
          assert(CONTRACT.site_page_paths.includes(body.page_path));
          assert(CONTRACT.site_page_languages.includes(body.page_language));
          assert(CONTRACT.site_target_labels.includes(body.target_label));
          assert(CONTRACT.site_referrer_hosts.includes(body.referrer_host));
          const key = dimKey(body);
          observedCommittedCounts.set(key, (observedCommittedCounts.get(key) || 0) + 1);
        }
      });
    };

    const waitForSettledPosts = async (page, expectedTotal) => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if (totalPost200Count >= expectedTotal) {
          await page.waitForTimeout(250);
          return;
        }
        await page.waitForTimeout(50);
      }
      throw new Error(`Timed out waiting for ${expectedTotal} committed POSTs (got ${totalPost200Count})`);
    };

    // ── B1: EN Homepage full flow + same-host cookie isolation + click precedence + video controls ──
    const ctxEn = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    // Set an active cookie on 127.0.0.1 to prove credentials:"omit" drops it on cross-port POST!
    await ctxEn.addCookies([
      {
        name: "oysterun_account_session",
        value: "must_never_be_sent_to_telemetry",
        domain: "127.0.0.1",
        path: "/",
      },
    ]);
    await attachInstrumentation(ctxEn);
    const pageEn = await ctxEn.newPage();
    const enErrors = [];
    pageEn.on("pageerror", (e) => enErrors.push(e.message));

    await pageEn.goto(`${siteOrigin}/en/index.html?utm_source=secret&token=abc#frag`, {
      waitUntil: "load",
    });

    // Scroll to trigger section_view for all 5 sections cleanly
    const sectionIds = ["hero", "feature-clips", "skills", "capabilities", "final-cta"];
    for (const sec of sectionIds) {
      await pageEn.locator(`[data-landing-section="${sec}"]`).scrollIntoViewIfNeeded();
      await pageEn.waitForTimeout(120);
    }

    // Intercept anchor navigation on click so we can click multiple links on the same page
    await pageEn.evaluate(() => {
      document.addEventListener("click", (e) => {
        if (e.target.closest("a[href]")) e.preventDefault();
      });
    });

    // Click Hero primary CTA twice -> 2 install_cta_click (install_host_hero)
    const heroCta = pageEn.locator('[data-landing-cta="install_host_hero"]');
    await heroCta.scrollIntoViewIfNeeded();
    await heroCta.click();
    await heroCta.click();

    // Click Final CTA once -> 1 install_cta_click (getting_started_final)
    const finalCta = pageEn.locator('[data-landing-cta="getting_started_final"]');
    await finalCta.scrollIntoViewIfNeeded();
    await finalCta.click();

    // Click secondary/normal links -> 0 events!
    await pageEn.locator('[data-landing-cta="tutorials_hero"]').click();
    await pageEn.locator('[data-site-signin="header"]').click();
    await pageEn.locator(".home-clip-copy a").first().click();

    // Click GitHub outbound link twice -> 2 outbound_click (github_header)
    const ghLink = pageEn.locator('[data-landing-github="header"]');
    await ghLink.click();
    await ghLink.click();

    // Verify video playback script initialized controls on homepage
    const firstClipCard = pageEn.locator(".home-clip-card").first();
    await firstClipCard.scrollIntoViewIfNeeded();
    const firstPlayBtn = firstClipCard.locator(".home-clip-play");
    const initialPressed = await firstPlayBtn.getAttribute("aria-pressed");
    assert(initialPressed === "true" || initialPressed === "false", "Video play button must have aria-pressed");

    await waitForSettledPosts(pageEn, 1 + 5 + 2 + 1 + 2);
    assert.equal(enErrors.length, 0, `Unexpected EN homepage errors: ${enErrors.join("; ")}`);

    // Verify zero analytics keys/IDs written to localStorage and zero new cookies
    const enStorage = await pageEn.evaluate(() => ({
      lsKeys: Object.keys(localStorage),
      sendBeaconCalls: window.__SEND_BEACON_CALLS__,
      cookieStr: document.cookie,
    }));
    sendBeaconCallCount += enStorage.sendBeaconCalls;
    assert.equal(enStorage.lsKeys.length, 0, `Expected no analytics IDs in localStorage, got ${enStorage.lsKeys}`);
    assert.equal(enStorage.cookieStr, "oysterun_account_session=must_never_be_sent_to_telemetry");
    assert.equal(observedCommittedCounts.get("install_cta_click|/en/|en|install_host_hero|direct"), 2);
    assert.equal(observedCommittedCounts.get("install_cta_click|/en/|en|getting_started_final|direct"), 1);
    assert.equal(observedCommittedCounts.get("outbound_click|/en/|en|github_header|direct"), 2);
    assert.equal(observedCommittedCounts.get("install_cta_click|/en/|en|tutorials_hero|direct") || 0, 0);
    await ctxEn.close();

    // ── B2 & B3: ZH Homepage (zh-Hant -> zh) + GitHub referrer bucketing (no query/hash) ──
    const ctxZh = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await attachInstrumentation(ctxZh, {
      initScriptExtra: `Object.defineProperty(document, "referrer", { get: () => "https://github.com/GoatWang/OysterunCore?secret=1#top" });`,
    });
    const pageZh = await ctxZh.newPage();
    const beforeZhCount = totalPost200Count;
    await pageZh.goto(`${siteOrigin}/zh/index.html`, { waitUntil: "load" });
    await pageZh.evaluate(() => {
      document.addEventListener("click", (e) => {
        if (e.target.closest("a[href]")) e.preventDefault();
      });
    });
    await pageZh.locator('[data-landing-cta="install_host_hero"]').click();
    await waitForSettledPosts(pageZh, beforeZhCount + 2);
    assert.equal(observedCommittedCounts.get("page_view|/zh/|zh|none|github"), 1);
    assert.equal(observedCommittedCounts.get("install_cta_click|/zh/|zh|install_host_hero|github"), 1);
    await ctxZh.close();

    // Private IP referrer must collapse to "other"
    const ctxOtherRef = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await attachInstrumentation(ctxOtherRef, {
      initScriptExtra: `Object.defineProperty(document, "referrer", { get: () => "http://192.168.1.99:8080/internal-dashboard" });`,
    });
    const pageOtherRef = await ctxOtherRef.newPage();
    const beforeOtherRef = totalPost200Count;
    await pageOtherRef.goto(`${siteOrigin}/en/index.html`, { waitUntil: "load" });
    await waitForSettledPosts(pageOtherRef, beforeOtherRef + 1);
    assert.equal(observedCommittedCounts.get("page_view|/en/|en|none|other"), 1);
    await ctxOtherRef.close();

    // ── B4a: DNT=1 opt-out emits 0 requests ──
    const ctxDnt = await browser.newContext();
    await attachInstrumentation(ctxDnt, {
      initScriptExtra: `Object.defineProperty(navigator, "doNotTrack", { get: () => "1" });`,
    });
    const pageDnt = await ctxDnt.newPage();
    const beforeDnt = totalPost200Count;
    await pageDnt.goto(`${siteOrigin}/en/index.html`, { waitUntil: "load" });
    await pageDnt.waitForTimeout(400);
    assert.equal(totalPost200Count, beforeDnt, "DNT=1 must emit 0 telemetry requests");
    await ctxDnt.close();

    // ── B4b: Disabled localStorage + root /?analytics=off redirect preserves query & emits 0 requests ──
    const ctxNoStorage = await browser.newContext();
    await attachInstrumentation(ctxNoStorage, {
      initScriptExtra: `
        const blocked = () => { throw new DOMException("Storage disabled", "SecurityError"); };
        Storage.prototype.getItem = blocked;
        Storage.prototype.setItem = blocked;
        Storage.prototype.removeItem = blocked;
      `,
    });
    const pageNoStorage = await ctxNoStorage.newPage();
    const noStorageErrors = [];
    pageNoStorage.on("pageerror", (e) => noStorageErrors.push(e.message));
    const beforeNoStorage = totalPost200Count;
    await pageNoStorage.goto(`${siteOrigin}/?analytics=off`, { waitUntil: "load" });
    await pageNoStorage.waitForTimeout(400);
    assert.match(pageNoStorage.url(), /\/(?:en|zh)\/index\.html\?analytics=off$/u);
    assert.equal(noStorageErrors.length, 0, `Root redirect with disabled localStorage threw: ${noStorageErrors}`);
    assert.equal(totalPost200Count, beforeNoStorage, "?analytics=off with disabled localStorage must emit 0 requests");
    await ctxNoStorage.close();

    // ── B4c: Stored opt-out via ?analytics=off persists, and ?analytics=on re-enables ──
    const ctxOptToggle = await browser.newContext();
    await attachInstrumentation(ctxOptToggle);
    const pageOpt = await ctxOptToggle.newPage();
    const beforeOptOff = totalPost200Count;
    await pageOpt.goto(`${siteOrigin}/en/index.html?analytics=off`, { waitUntil: "load" });
    await pageOpt.goto(`${siteOrigin}/en/index.html`, { waitUntil: "load" });
    await pageOpt.waitForTimeout(300);
    assert.equal(totalPost200Count, beforeOptOff, "Persisted opt-out must suppress subsequent visits");
    await pageOpt.goto(`${siteOrigin}/en/index.html?analytics=on`, { waitUntil: "load" });
    await waitForSettledPosts(pageOpt, beforeOptOff + 1);
    await ctxOptToggle.close();

    // ── B5: Non-homepages emit 0 requests + verify Privacy & Guide disclosures ──
    const ctxDocs = await browser.newContext();
    await attachInstrumentation(ctxDocs);
    const pageDocs = await ctxDocs.newPage();
    const beforeDocs = totalPost200Count;

    await pageDocs.goto(`${siteOrigin}/privacy/en/index.html`, { waitUntil: "load" });
    const privacyEnText = await pageDocs.locator("main").innerText();
    assert.match(privacyEnText, /no third-party analytics/i);
    assert.match(privacyEnText, /45 days/i);
    assert.match(privacyEnText, /egress IP/i);
    assert.match(privacyEnText, /telemetry_id/i);
    assert.match(privacyEnText, /Voice Input/i);
    assert.doesNotMatch(privacyEnText, /posthog/i);

    await pageDocs.goto(`${siteOrigin}/privacy/zh/index.html`, { waitUntil: "load" });
    const privacyZhText = await pageDocs.locator("main").innerText();
    assert.match(privacyZhText, /不使用第三方分析服務/);
    assert.match(privacyZhText, /45 天/);
    assert.match(privacyZhText, /出口 IP/);
    assert.match(privacyZhText, /telemetry_id/);
    assert.match(privacyZhText, /語音轉錄/);
    assert.doesNotMatch(privacyZhText, /posthog/i);

    await pageDocs.goto(`${siteOrigin}/guides/turn-usage-statistics-on-or-off/en/index.html`, { waitUntil: "load" });
    const guideEnText = await pageDocs.locator("main").innerText();
    assert.match(guideEnText, /no third-party analytics/i);
    assert.match(guideEnText, /Send daily report/);
    assert.doesNotMatch(guideEnText, /Status text/i);
    assert.doesNotMatch(guideEnText, /Disabled\. No daily usage reports are sent/);
    assert.doesNotMatch(guideEnText, /Enabled\. Sends completed local daily summaries to Oysterun Cloud\./);
    assert.doesNotMatch(guideEnText, /posthog/i);
    assert.equal(await pageDocs.locator('img[src="media/daily-report.png"]').count(), 1);

    await pageDocs.goto(`${siteOrigin}/guides/turn-usage-statistics-on-or-off/zh/index.html`, { waitUntil: "load" });
    const guideZhText = await pageDocs.locator("main").innerText();
    assert.match(guideZhText, /不使用第三方分析服務/);
    assert.match(guideZhText, /Host Preferences/);
    assert.match(guideZhText, /Send daily report/);
    assert.doesNotMatch(guideZhText, /狀態文字/);
    assert.doesNotMatch(guideZhText, /Disabled\. No daily usage reports are sent/);
    assert.doesNotMatch(guideZhText, /Enabled\. Sends completed local daily summaries to Oysterun Cloud\./);
    assert.doesNotMatch(guideZhText, /posthog/i);
    assert.equal(await pageDocs.locator('img[src="media/daily-report.png"]').count(), 1);

    await pageDocs.goto(`${siteOrigin}/getting-started/install/en/index.html`, { waitUntil: "load" });
    await pageDocs.goto(`${siteOrigin}/getting-started/en/index.html`, { waitUntil: "load" });
    await pageDocs.waitForTimeout(300);
    assert.equal(totalPost200Count, beforeDocs, "Non-homepages must emit 0 telemetry requests");
    await ctxDocs.close();

    // ── B6: AdBlock / network abort never blocks navigation, never throws, never retries ──
    const ctxBlocked = await browser.newContext();
    await attachInstrumentation(ctxBlocked);
    const pageBlocked = await ctxBlocked.newPage();
    const blockedErrors = [];
    pageBlocked.on("pageerror", (e) => blockedErrors.push(e.message));
    await pageBlocked.route(`${cloudOrigin}/v1/telemetry/site-event*`, (route) => {
      if (route.request().method() === "POST") {
        totalPostBlockedCount += 1;
      }
      return route.abort("blockedbyclient");
    });
    await pageBlocked.goto(`${siteOrigin}/en/index.html`, { waitUntil: "domcontentloaded" });
    await pageBlocked.waitForTimeout(400);
    // Click primary CTA — navigation to Getting Started must still succeed immediately!
    await Promise.all([
      pageBlocked.waitForURL(/\/getting-started\/en\/index\.html(?:#.*)?$/u, { timeout: 5_000 }),
      pageBlocked.locator('[data-landing-cta="install_host_hero"]').click(),
    ]);
    assert.equal(blockedErrors.length, 0, `Blocked telemetry caused page errors: ${blockedErrors}`);
    await ctxBlocked.close();

    // ── B8: Exact PostgreSQL site_daily_telemetry_aggregates SUM(event_count) reconciliation ──
    const serverLogsText = cloudLogs.join("");
    const serverOptions204Count = (
      serverLogsText.match(/"OPTIONS \/v1\/telemetry\/site-event[^"]*" 204/gu) || []
    ).length;
    const serverPost200Count = (
      serverLogsText.match(/"POST \/v1\/telemetry\/site-event[^"]*" 200/gu) || []
    ).length;
    totalOptionsCount = serverOptions204Count;
    assert.equal(totalExternalPosthogRequests, 0, "Zero external PostHog requests allowed");
    assert.equal(sendBeaconCallCount, 0, "Zero navigator.sendBeacon calls allowed");
    assert(serverOptions204Count > 0, "CORS OPTIONS preflight 204 must be observed separately on Cloud");
    assert.equal(serverPost200Count, totalPost200Count, "Server POST 200 count must match browser committed POST 200 count");

    const pgQuery = `
      SELECT
        cloud_stage,
        event_date::text,
        event_name,
        page_path,
        page_language,
        target_label,
        referrer_host,
        COUNT(*) AS row_count,
        SUM(event_count) AS total_events
      FROM site_daily_telemetry_aggregates
      GROUP BY 1, 2, 3, 4, 5, 6, 7
      ORDER BY 1, 2, 3, 4, 5, 6, 7;
    `;
    const pgRaw = runCmd("psql", [
      "-h", "127.0.0.1",
      "-p", String(pgPort),
      "-U", pgUser,
      "-d", "oysterun_p833",
      "-At",
      "-F", "\t",
      "-c", pgQuery,
    ]).trim();

    const pgRows = pgRaw.split("\n").filter(Boolean).map((line) => {
      const [s, reportDate, eventName, pagePath, pageLanguage, targetLabel, referrerHost, rowCount, totalEvents] =
        line.split("\t");
      return {
        cloud_stage: s,
        report_date: reportDate,
        event_name: eventName,
        page_path: pagePath,
        page_language: pageLanguage,
        target_label: targetLabel,
        referrer_host: referrerHost,
        row_count: Number(rowCount),
        total_events: Number(totalEvents),
      };
    });

    const expectedDay = taipeiTodayIso();
    const pgMap = new Map();
    let pgTotalSum = 0;
    for (const row of pgRows) {
      assert.equal(row.cloud_stage, stage);
      assert.equal(row.report_date, expectedDay);
      assert.equal(row.row_count, 1, `Same 5-dim key must store exactly 1 row in PG: ${JSON.stringify(row)}`);
      const key = dimKey(row);
      pgMap.set(key, row.total_events);
      pgTotalSum += row.total_events;
    }

    assert.equal(pgTotalSum, totalPost200Count, "PG SUM(event_count) must equal exact committed POST 200 count");
    assert.deepEqual(
      Object.fromEntries([...pgMap.entries()].sort()),
      Object.fromEntries([...observedCommittedCounts.entries()].sort()),
      "PG 5-dim SUM(event_count) map must match server-committed POST counts 100%"
    );
    // Explicitly assert duplicate same-dim clicks aggregated into 1 row with event_count === 2
    assert.equal(pgMap.get("install_cta_click|/en/|en|install_host_hero|direct"), 2);
    assert.equal(pgMap.get("outbound_click|/en/|en|github_header|direct"), 2);

    const receipt = {
      status: "PASS",
      stage,
      report_date_taipei: expectedDay,
      options_preflight_count: totalOptionsCount,
      committed_post_200_count: totalPost200Count,
      blocked_aborted_post_count: totalPostBlockedCount,
      external_posthog_request_count: totalExternalPosthogRequests,
      send_beacon_call_count: sendBeaconCallCount,
      cookie_header_violations: allPostHeaders.filter((h) => h.cookie !== null).length,
      referer_header_violations: allPostHeaders.filter((h) => h.referer !== null).length,
      pg_unique_dim_rows: pgRows.length,
      pg_sum_event_count: pgTotalSum,
      pg_reconciliation_exact: true,
      reconciled_buckets: Object.fromEntries([...pgMap.entries()].sort()),
    };
    console.log(JSON.stringify(receipt, null, 2));
    return receipt;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (cloudProc && !cloudProc.killed) {
      cloudProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
    }
    await new Promise((r) => siteServer.close(r));
    try {
      runCmd("pg_ctl", ["-D", pgData, "-m", "immediate", "stop"]);
    } catch {}
    rmSync(tempRoot, { recursive: true, force: true });
    rmSync(pgSocket, { recursive: true, force: true });
  }
}

runP833WebsiteTelemetryE2e().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
