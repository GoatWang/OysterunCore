#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build as buildStaticSite } from "./build_static_site.mjs";
import {
  assertNoForbiddenDownloadStrings,
  FORBIDDEN_DOWNLOAD_PATTERNS,
  FORBIDDEN_DOWNLOAD_STRINGS,
  readDownloadArtifactsManifest,
  sha256File,
  stageMacosDmg,
  verifyMacosDmgFile
} from "./static_site_download.mjs";
import { verifyStaticSiteRelease } from "./verify_static_site_release.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const SITE_ROOT = path.join(REPO_ROOT, "static", "site");

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".sh": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".dmg": "application/octet-stream"
};

async function startCaddyLikeLoopbackServer(siteRoot) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/u, "");
    const candidates = rel === ""
      ? ["index.html"]
      : rel.endsWith("/")
        ? [`${rel}index.html`]
        : [rel, `${rel}/index.html`];
    for (const candidate of candidates) {
      const full = path.resolve(siteRoot, candidate);
      if (!full.startsWith(`${path.resolve(siteRoot)}${path.sep}`)) continue;
      try {
        const stat = await fs.stat(full);
        if (!stat.isFile()) continue;
        const body = await fs.readFile(full);
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, {
          "Content-Type": CONTENT_TYPES[ext] || "application/octet-stream",
          "Content-Length": String(body.length)
        });
        if (req.method === "HEAD") res.end();
        else res.end(body);
        return;
      } catch {
        // try next candidate (simulating Caddy try_files {path} {path}/index.html)
      }
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  };
}

async function main() {
  const manifest = await readDownloadArtifactsManifest({ repoRoot: REPO_ROOT });

  // 1. Verify built static/site/download/index.html (EN-only) & static/site/download/zh/index.html (ZH-only).
  const downloadEnHtml = await fs.readFile(path.join(SITE_ROOT, "download", "index.html"), "utf8");
  const downloadZhHtml = await fs.readFile(path.join(SITE_ROOT, "download", "zh", "index.html"), "utf8");
  for (const [label, html] of [["download/index.html", downloadEnHtml], ["download/zh/index.html", downloadZhHtml]]) {
    assertNoForbiddenDownloadStrings(html, label);
    assert(html.includes(manifest.app_store_url), `${label} missing App Store URL`);
    assert(html.includes(manifest.macos_dmg.public_path), `${label} missing versioned macOS DMG path`);
    assert(html.includes(manifest.macos_dmg.sha256), `${label} missing macOS DMG SHA-256`);
    assert(html.includes(manifest.terminal_installer.path), `${label} missing /install.sh link`);
    assert(!html.includes("M1–M4") && !html.includes("M1-M4"), `${label} must not imply an M1-M4 Apple Silicon cap`);
    assert(html.includes("Ubuntu 22.04+"), `${label} must specify Ubuntu 22.04+ for the Linux terminal installer`);
    assert(html.includes("/login/"), `${label} must include /login/ mobile browser fallback guidance`);
    assert(!html.includes("to pair with your Host and manage Sessions on the go"), `${label} must not over-promise immediate App Store QR pairing`);
  }
  assert(downloadEnHtml.includes('<html lang="en">'), "download/index.html must declare lang=en");
  assert(downloadEnHtml.includes('href="/download/zh/"'), "download/index.html must link to /download/zh/");
  assert(!downloadEnHtml.includes("請依裝置選擇安裝方式"), "download/index.html must not contain mixed Chinese copy");
  assert(downloadZhHtml.includes('<html lang="zh-Hant">'), "download/zh/index.html must declare lang=zh-Hant");
  assert(downloadZhHtml.includes('href="/download/"'), "download/zh/index.html must link to /download/");
  assert(downloadZhHtml.includes("下載 Oysterun"), "download/zh/index.html must contain Traditional Chinese heading");
  assert(!downloadZhHtml.includes("Choose your device below to install Oysterun Host"), "download/zh/index.html must not contain mixed English hero copy");

  // Negative guard check using synthetic fake invite ID (never real private IDs).
  assert.throws(
    () => assertNoForbiddenDownloadStrings("https://play.google.com/apps/internaltest/1234567890", "synthetic"),
    /Forbidden private test/u
  );
  assert.ok(FORBIDDEN_DOWNLOAD_PATTERNS.some((p) => p.test("/apps/internaltest/1234567890")));
  assert.ok(FORBIDDEN_DOWNLOAD_STRINGS.includes("/apps/internaltest/"));

  const verifyWithoutDmg = await verifyStaticSiteRelease({ siteRoot: SITE_ROOT, repoRoot: REPO_ROOT, requireMacosDmg: false });
  assert.equal(verifyWithoutDmg.download_route, "/download/index.html");
  assert.deepEqual(verifyWithoutDmg.download_routes, ["/download/index.html", "/download/zh/index.html"]);
  assert.equal(verifyWithoutDmg.macos_dmg.public_path, manifest.macos_dmg.public_path);
  assert.equal(verifyWithoutDmg.macos_dmg.expected_sha256, manifest.macos_dmg.sha256);

  // 2. Verify Caddy-style try_files HTTP 200 on /download, /download/, /download/zh, /download/zh/, /install.sh AND real Chromium 4-UA routing + EN/ZH switch.
  const srv = await startCaddyLikeLoopbackServer(SITE_ROOT);
  const browser = await chromium.launch({ headless: true });
  try {
    for (const pathname of ["/download", "/download/", "/download/zh", "/download/zh/", "/install.sh"]) {
      const resp = await fetch(`${srv.baseUrl}${pathname}`);
      assert.equal(resp.status, 200, `GET ${pathname} must return HTTP 200`);
    }

    // 2a. iPhone UA: schedules App Store redirect AND allows cancel without trapping user (both EN and ZH).
    {
      const ctx = await browser.newContext({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
        viewport: { width: 390, height: 844 }
      });
      const redirectedUrls = [];
      await ctx.route("https://apps.apple.com/**", (route) => {
        redirectedUrls.push(route.request().url());
        return route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>App Store Stub</body></html>" });
      });
      const page = await ctx.newPage();
      await page.goto(`${srv.baseUrl}/download`, { waitUntil: "domcontentloaded" });
      assert.equal(await page.locator("body").getAttribute("data-detected-platform"), "ios");
      assert.equal(await page.locator("body").getAttribute("data-ios-redirect-scheduled"), "true");
      assert.equal(await page.locator("#dl-card-ios").getAttribute("data-recommended"), "true");
      // Cancel works and keeps user on /download with all other platforms accessible.
      await page.locator("#dl-cancel-redirect-btn").click();
      await page.waitForTimeout(1400);
      assert.equal(redirectedUrls.length, 0, "iPhone redirect must not fire after user clicks Cancel");
      assert.equal(await page.locator("#dl-link-macos-dmg").getAttribute("href"), manifest.macos_dmg.public_path);

      // Mobile 375x812 layout regression guard on both /download/ and /download/zh/: zero horizontal overflow.
      await page.setViewportSize({ width: 375, height: 812 });
      const mobileLayoutEn = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth
      }));
      assert(mobileLayoutEn.docScrollWidth <= mobileLayoutEn.viewportWidth + 0.5, `EN download page overflows 375px viewport: ${JSON.stringify(mobileLayoutEn)}`);

      // Switch to ZH via top-right switcher with stay=1 check.
      await page.goto(`${srv.baseUrl}/download/zh/?stay=1`, { waitUntil: "domcontentloaded" });
      assert.equal(await page.locator("html").getAttribute("lang"), "zh-Hant");
      assert.equal(await page.locator("body").getAttribute("data-detected-platform"), "ios");
      assert.equal(await page.locator("body").getAttribute("data-ios-redirect-scheduled"), "false");
      const mobileLayoutZh = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth
      }));
      assert(mobileLayoutZh.docScrollWidth <= mobileLayoutZh.viewportWidth + 0.5, `ZH download page overflows 375px viewport: ${JSON.stringify(mobileLayoutZh)}`);

      // Without clicking cancel, smart redirect lands on canonical App Store URL.
      const page2 = await ctx.newPage();
      await page2.goto(`${srv.baseUrl}/download`, { waitUntil: "domcontentloaded" });
      await page2.waitForURL((u) => u.href === manifest.app_store_url, { timeout: 4000 });
      assert.deepEqual(redirectedUrls, [manifest.app_store_url]);
      await ctx.close();
    }

    // 2b. Android UA: NEVER redirects to Apple App Store, shows honest internal-testing status, zero private invite links.
    {
      const ctx = await browser.newContext({
        userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
        viewport: { width: 412, height: 915 }
      });
      const externalRequests = [];
      await ctx.route("https://**", (route) => {
        externalRequests.push(route.request().url());
        return route.abort();
      });
      const page = await ctx.newPage();
      await page.goto(`${srv.baseUrl}/download`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1500);
      assert.equal(page.url(), `${srv.baseUrl}/download`, "Android UA must never auto-redirect away from /download");
      assert.equal(externalRequests.length, 0, "Android UA must never request Apple App Store");
      assert.equal(await page.locator("body").getAttribute("data-detected-platform"), "android");
      assert.equal(await page.locator("body").getAttribute("data-ios-redirect-scheduled"), "false");
      assert.equal(await page.locator("#dl-card-android").getAttribute("data-recommended"), "true");
      const visibleText = await page.locator("body").innerText();
      assert.match(visibleText, /internal testing/i);
      assertNoForbiddenDownloadStrings(visibleText, "Android view");
      assert.equal(await page.locator("#dl-link-macos-dmg").getAttribute("href"), manifest.macos_dmg.public_path);
      assert.equal(await page.locator("#dl-link-install-sh").getAttribute("href"), "/install.sh");
      await ctx.close();
    }

    // 2c. macOS UA: recommends versioned DMG, verifies EN -> ZH switcher -> EN switcher.
    {
      const ctx = await browser.newContext({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
        viewport: { width: 1280, height: 860 }
      });
      const page = await ctx.newPage();
      await page.goto(`${srv.baseUrl}/download`, { waitUntil: "domcontentloaded" });
      assert.equal(await page.locator("body").getAttribute("data-detected-platform"), "macos");
      assert.equal(await page.locator("#dl-card-macos").getAttribute("data-recommended"), "true");
      assert.equal(await page.locator("#dl-banner-macos-btn").getAttribute("href"), manifest.macos_dmg.public_path);
      assert.equal(await page.locator("#dl-link-macos-dmg").getAttribute("href"), manifest.macos_dmg.public_path);
      assert.equal((await page.locator("#dl-macos-sha256").innerText()).trim(), manifest.macos_dmg.sha256);
      assert.match(await page.locator("body").innerText(), /Apple Silicon/i);
      assert.match(await page.locator("#dl-linux-install-cmd").innerText(), /curl -fsSL https:\/\/oysterun\.com\/install\.sh \| bash/);

      // Click top-right 繁中 switcher and verify pure ZH page + identical DMG link/SHA-256.
      await page.locator('.language-toggle a[data-locale-choice="zh"]').click();
      await page.waitForURL((u) => u.pathname === "/download/zh/", { timeout: 3000 });
      assert.equal(await page.locator("html").getAttribute("lang"), "zh-Hant");
      assert.equal(await page.locator("#dl-link-macos-dmg").getAttribute("href"), manifest.macos_dmg.public_path);
      assert.equal((await page.locator("#dl-macos-sha256").innerText()).trim(), manifest.macos_dmg.sha256);
      assert.match(await page.locator("h1").innerText(), /下載 Oysterun/);

      // Click top-right EN switcher back to /download/.
      await page.locator('.language-toggle a[data-locale-choice="en"]').click();
      await page.waitForURL((u) => u.pathname === "/download/", { timeout: 3000 });
      assert.equal(await page.locator("html").getAttribute("lang"), "en");
      assert.match(await page.locator("h1").innerText(), /Download Oysterun/);
      await ctx.close();
    }

    // 2d. Linux UA: recommends terminal install.sh for Ubuntu 22.04+ only and preserves all other platform options.
    {
      const ctx = await browser.newContext({
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        viewport: { width: 1280, height: 860 }
      });
      const page = await ctx.newPage();
      await page.goto(`${srv.baseUrl}/download`, { waitUntil: "domcontentloaded" });
      assert.equal(await page.locator("body").getAttribute("data-detected-platform"), "linux");
      assert.equal(await page.locator("#dl-card-linux").getAttribute("data-recommended"), "true");
      assert.equal(await page.locator("#dl-link-install-sh").getAttribute("href"), "/install.sh");
      const bannerTitle = await page.locator("#dl-smart-title").innerText();
      const bannerBody = await page.locator("#dl-smart-body").innerText();
      assert.match(bannerTitle, /Ubuntu 22\.04\+/);
      assert.match(bannerBody, /Ubuntu 22\.04\+/);
      assert.match(bannerBody, /Other Linux distributions are not supported/i);
      await ctx.close();
    }
  } finally {
    await browser.close();
    await srv.close();
  }

  // 3. Fail-closed DMG staging, missing /download/zh/, and wrong-language verification checks in an isolated temp directory.
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-site-download-test-"));
  try {
    const stageRoot = path.join(tmpDir, "site");
    const bogusDmg = path.join(tmpDir, "bogus.dmg");
    await fs.writeFile(bogusDmg, Buffer.from("not-the-real-notarized-dmg"));

    // 3a. Wrong/fake DMG fails closed in buildStaticSite and leaves no staged file.
    await assert.rejects(
      () => buildStaticSite({ repoRoot: REPO_ROOT, siteRoot: stageRoot, macosDmgPath: bogusDmg }),
      /size mismatch|SHA-256 mismatch/u
    );
    const stagedTarget = path.join(stageRoot, ...manifest.macos_dmg.public_path.replace(/^\//u, "").split("/"));
    await assert.rejects(() => fs.lstat(stagedTarget));

    // 3b. Missing DMG fails closed when requireMacosDmg=true.
    await buildStaticSite({ repoRoot: REPO_ROOT, siteRoot: stageRoot, macosDmgPath: "" });
    await assert.rejects(
      () => verifyStaticSiteRelease({ siteRoot: stageRoot, repoRoot: REPO_ROOT, requireMacosDmg: true }),
      /Staged macOS DMG is missing/u
    );

    // 3c. Fail-closed: missing download/zh/index.html must fail release verification.
    const zhPath = path.join(stageRoot, "download", "zh", "index.html");
    const zhOriginal = await fs.readFile(zhPath, "utf8");
    await fs.rm(zhPath);
    await assert.rejects(
      () => verifyStaticSiteRelease({ siteRoot: stageRoot, repoRoot: REPO_ROOT, requireMacosDmg: false }),
      /Required static release file is missing.*download\/zh\/index\.html/u
    );

    // 3d. Fail-closed: wrong-language download/zh/index.html (lang="en") must fail release verification.
    await fs.writeFile(zhPath, zhOriginal.replace('<html lang="zh-Hant">', '<html lang="en">'), "utf8");
    await assert.rejects(
      () => verifyStaticSiteRelease({ siteRoot: stageRoot, repoRoot: REPO_ROOT, requireMacosDmg: false }),
      /Wrong or missing HTML language in download\/zh\/index\.html/u
    );
    await fs.writeFile(zhPath, zhOriginal, "utf8");

    // 3e. Fail-closed: mixed Chinese copy inside download/index.html must fail release verification.
    const enPath = path.join(stageRoot, "download", "index.html");
    const enOriginal = await fs.readFile(enPath, "utf8");
    await fs.writeFile(enPath, enOriginal.replace("Choose your device below", "請依裝置選擇安裝方式 Choose your device below"), "utf8");
    await assert.rejects(
      () => verifyStaticSiteRelease({ siteRoot: stageRoot, repoRoot: REPO_ROOT, requireMacosDmg: false }),
      /mixed\/wrong-language copy/u
    );
    await fs.writeFile(enPath, enOriginal, "utf8");

    // 3f. Synthetic exact-match DMG fixture stages cleanly and fails closed on 1-byte tamper.
    const synthBytes = Buffer.from("synthetic-dmg-payload-for-offline-contract-test-20261225");
    const synthSha = crypto.createHash("sha256").update(synthBytes).digest("hex");
    const synthFile = path.join(tmpDir, "synth.dmg");
    await fs.writeFile(synthFile, synthBytes);
    const synthManifest = {
      ...manifest,
      macos_dmg: {
        ...manifest.macos_dmg,
        filename: "Oysterun-Host-test-synth.dmg",
        public_path: "/downloads/Oysterun-Host-test-synth.dmg",
        sha256: synthSha,
        size_bytes: synthBytes.length
      }
    };
    const staged = await stageMacosDmg({ sourcePath: synthFile, siteRoot: stageRoot, manifest: synthManifest });
    assert.equal(staged.staged, true);
    assert.equal(staged.sha256, synthSha);
    assert.equal(staged.size_bytes, synthBytes.length);
    assert.equal(await sha256File(staged.target_path), synthSha);

    const tamperedBytes = Buffer.from(synthBytes);
    tamperedBytes[0] ^= 0xff;
    await fs.writeFile(staged.target_path, tamperedBytes);
    await assert.rejects(
      () => verifyMacosDmgFile({ filePath: staged.target_path, manifest: synthManifest }),
      /SHA-256 mismatch/u
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  console.log("Static site /download + /download/zh/ dual-page, 4-UA routing, language switch, and fail-closed checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
