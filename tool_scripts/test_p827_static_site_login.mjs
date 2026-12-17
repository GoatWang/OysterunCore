#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const SITE_ROOT = path.join(REPO_ROOT, "static", "site");

async function main() {
  // 1. Built EN and ZH home pages contain the topbar Sign in / 登入 button right after language-toggle.
  for (const [locale, expectedLabel] of [
    ["en", "Sign in"],
    ["zh", "登入"],
  ]) {
    const html = await fs.readFile(path.join(SITE_ROOT, locale, "index.html"), "utf8");
    const langIdx = html.indexOf('class="language-toggle');
    const signinMatch = html.match(
      /<a class="signin-link" href="([^"]+)" data-site-signin="header">([^<]+)<\/a>/u
    );
    assert(langIdx !== -1, `${locale}/index.html missing language-toggle`);
    assert(signinMatch, `${locale}/index.html missing .signin-link`);
    assert(
      html.indexOf(signinMatch[0]) > langIdx,
      `${locale}/index.html: .signin-link must appear after .language-toggle`
    );
    assert.equal(signinMatch[1], "/login/", `${locale}/index.html: .signin-link must link to /login/`);
    assert.equal(signinMatch[2], expectedLabel, `${locale}/index.html: unexpected Sign in label`);
  }

  // 2. Built /login/index.html redirects cleanly to https://api.oysterun.com/account/status.
  const loginHtml = await fs.readFile(path.join(SITE_ROOT, "login", "index.html"), "utf8");
  assert.match(loginHtml, /<meta name="robots" content="noindex" \/>/u);
  assert.match(
    loginHtml,
    /http-equiv="refresh" content="0; url=https:\/\/api\.oysterun\.com\/account\/status"/u
  );
  assert.match(
    loginHtml,
    /location\.replace\("https:\/\/api\.oysterun\.com\/account\/status"\)/u
  );

  // 3. Caddyfile includes instant 302 redirect for /login and /login/ (verified when private operation/ is co-located).
  const caddyfile = await fs
    .readFile(path.join(REPO_ROOT, "operation", "cloud", "Caddyfile"), "utf8")
    .catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
  if (caddyfile !== null) {
    assert.match(caddyfile, /@account_login\s+path\s+\/login\s+\/login\//u);
    assert.match(
      caddyfile,
      /redir\s+@account_login\s+https:\/\/api\.oysterun\.com\/account\/status\s+302/u
    );
  }

  // 4. CSS defines 6-column topbar layout and .signin-link rules for desktop and mobile.
  const css = await fs.readFile(path.join(SITE_ROOT, "assets", "site.css"), "utf8");
  assert.match(css, /\.signin-link\s*\{/u);
  assert.match(css, /grid-template-columns:\s*auto auto minmax\(0, 1fr\) auto auto auto;/u);
  assert.match(css, /grid-template-columns:\s*auto auto 1fr auto auto auto;/u);

  // 5. Real Playwright viewport check (390x844 phone + 1280x860 desktop) for both EN and ZH:
  //    single-row header, overflow: false, Sign in visible inside viewport.
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  try {
    const cssText = css;
    const logoBytes = await fs.readFile(path.join(SITE_ROOT, "assets", "oysterun_logo_v5.PNG"));
    for (const locale of ["en", "zh"]) {
      const html = await fs.readFile(path.join(SITE_ROOT, locale, "index.html"), "utf8");
      for (const viewport of [
        { name: "phone-390", width: 390, height: 844 },
        { name: "desktop-1280", width: 1280, height: 860 },
      ]) {
        const page = await browser.newPage({ viewport });
        await page.route("https://oysterun.test/**", (route) => {
          const pathname = new URL(route.request().url()).pathname;
          if (pathname === "/assets/site.css") {
            return route.fulfill({ contentType: "text/css", body: cssText });
          }
          if (pathname === "/assets/oysterun_logo_v5.PNG") {
            return route.fulfill({ contentType: "image/png", body: logoBytes });
          }
          if (pathname === `/${locale}/index.html`) {
            return route.fulfill({ contentType: "text/html", body: html });
          }
          return route.fulfill({ status: 204, body: "" });
        });
        await page.goto(`https://oysterun.test/${locale}/index.html`, { waitUntil: "domcontentloaded" });
        const metrics = await page.evaluate(() => {
          const topbar = document.querySelector(".topbar");
          const signin = document.querySelector(".signin-link");
          const lang = document.querySelector(".language-toggle");
          const topbarRect = topbar.getBoundingClientRect();
          const signinRect = signin.getBoundingClientRect();
          const langRect = lang.getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            topbarHeight: Math.round(topbarRect.height),
            signinRight: Math.round(signinRect.right),
            signinLeft: Math.round(signinRect.left),
            signinHeight: Math.round(signinRect.height),
            langRight: Math.round(langRect.right),
            sameRow: Math.abs(signinRect.top + signinRect.height / 2 - (langRect.top + langRect.height / 2)) <= 6,
          };
        });
        assert.equal(
          metrics.overflow,
          false,
          `${locale} ${viewport.name}: horizontal overflow (${metrics.scrollWidth} > ${metrics.innerWidth})`
        );
        assert.equal(
          metrics.sameRow,
          true,
          `${locale} ${viewport.name}: Sign in must stay on the same single row as language switcher`
        );
        assert(
          metrics.signinLeft >= metrics.langRight - 1,
          `${locale} ${viewport.name}: Sign in must sit to the right of language switcher`
        );
        assert(
          metrics.signinRight <= viewport.width,
          `${locale} ${viewport.name}: Sign in extends past viewport (${metrics.signinRight} > ${viewport.width})`
        );
        if (viewport.name === "phone-390") {
          assert(
            metrics.topbarHeight <= 70,
            `${locale} phone-390: topbar wrapped/grew too tall (${metrics.topbarHeight}px)`
          );
        }
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }

  console.log("P827 static site Sign in & /login contract + 390px/1280px layout checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
