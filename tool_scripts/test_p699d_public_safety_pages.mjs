#!/usr/bin/env node
// P699-D (Owner Q12, Q14): public account-deletion and report-abuse pages and the
// account section of the Privacy Policy. The report page must never take over the
// live P100 campaign short links (/report, /en/report, /bed, /find, /mom).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as buildStaticSite } from "./build_static_site.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const builtSite = path.join(repoRoot, "static", "site");
const LOCALES = ["en", "zh"];

const output = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-p699d-site-"));
try {
  await buildStaticSite({ repoRoot, siteRoot: output });

  const read = (root, relative) => fs.readFile(path.join(root, ...relative.split("/")), "utf8");

  // The built static/site matches a fresh build for every page this phase owns (static/site/ is gitignored).
  for (const page of ["account-deletion", "report-abuse", "privacy"]) {
    for (const file of ["index.html", ...LOCALES.flatMap((locale) => [`${locale}/index.html`, `${locale}/index.md`])]) {
      assert.equal(await read(builtSite, `${page}/${file}`), await read(output, `${page}/${file}`), `static/site/${page}/${file} is not rebuilt (run npm run site:build)`);
    }
  }

  // Neutral /account-deletion/ and /report-abuse/ pick a locale like /privacy/.
  for (const page of ["account-deletion", "report-abuse"]) {
    const neutral = await read(output, `${page}/index.html`);
    assert(neutral.includes(`<meta property="og:url" content="https://oysterun.com/${page}/" />`), `${page} neutral URL`);
    for (const locale of LOCALES) assert(neutral.includes(`/${page}/${locale}/index.html`), `${page} neutral entry links ${locale}`);
    const sitemap = await read(output, "sitemap.xml");
    for (const locale of LOCALES) assert(sitemap.includes(`https://oysterun.com/${page}/${locale}/index.html`), `${page} ${locale} in sitemap`);
  }

  for (const locale of LOCALES) {
    // Account deletion: scope, the sign-in button, and no Play / Android wording before the Play test is done.
    const deletion = await read(output, `account-deletion/${locale}/index.html`);
    const deletionMarkdown = await read(output, `account-deletion/${locale}/index.md`);
    assert.equal((deletion.match(/<h1\b/gu) || []).length, 1);
    assert.match(deletion, /<a class="button primary" href="https:\/\/api\.oysterun\.com\/account\/login\?intent=delete">/u);
    for (const text of [deletion, deletionMarkdown, await read(repoRoot, `static/site_source/pages/account-deletion/${locale}.html`)]) {
      assert.doesNotMatch(text, /google\s*play|android/iu, "account deletion must not mention Google Play or Android");
    }
    const scope = locale === "en"
      ? [
          "Cloud account record",
          "email",
          "Deleting your account immediately unlinks all your Hosts and stops remote access and external website sharing on each one.",
          "Your Host, local files, active and past Sessions, Scheduler, Loops, Telegram bridge, local Website preview, and Host password stay completely intact on your computer.",
        ]
      : [
          "Cloud 帳號紀錄",
          "Email",
          "刪除帳號會立即解除名下所有 Host 的綁定，並停止每台 Host 的遠端連線和網站對外分享。",
          "Host、本機檔案、目前與過往的對話、排程、定時重複的要求、Telegram 連線設定、本機網站預覽和 Host 密碼都留在電腦上。",
        ];
    for (const phrase of scope) assert(deletion.includes(phrase), `account deletion ${locale} says ${phrase}`);

    // Report abuse: a prefilled mailto, no form, no sign-in.
    const report = await read(output, `report-abuse/${locale}/index.html`);
    assert.doesNotMatch(report, /<form\b|captcha/iu);
    const href = report.match(/<a class="button primary" href="(mailto:[^"]+)">/u)?.[1];
    assert(href, `report-abuse ${locale} has the mailto button`);
    const mailto = new URL(href.replaceAll("&amp;", "&"));
    assert.equal(mailto.pathname, "abuse@oysterun.com");
    const subject = mailto.searchParams.get("subject");
    const body = mailto.searchParams.get("body");
    assert.match(subject, /^Oysterun /u);
    const fields = locale === "en"
      ? ["Reported URL:", "Reason (phishing, malware, copyright, spam, other):", "When you saw it", "Details and screenshots:"]
      : ["被檢舉網址：", "原因（釣魚、惡意軟體、侵權、垃圾訊息、其他）：", "看到的時間", "說明與截圖："];
    for (const field of fields) assert(body.includes(field), `report-abuse ${locale} mail body has ${field}`);
    assert(report.includes(locale === "en" ? "do not end at the start of a new month" : "不會在新的月份開始時自動解除"));

    // Privacy: Apple / Google sign-in, display-only email, and the deletion scope with its page.
    const privacy = await read(output, `privacy/${locale}/index.html`);
    assert(privacy.includes('id="accounts"'));
    assert(privacy.includes(`href="/account-deletion/${locale}/index.html"`));
    assert(privacy.includes(`href="/report-abuse/${locale}/index.html"`));
    const privacyFacts = locale === "en"
      ? [
          "link a verified Apple or Google account",
          "opt-out toggle (default on) to include that email for follow-up",
          "All your Hosts are immediately unlinked and stop remote access and external website sharing.",
          "Last updated: December 25, 2026",
        ]
      : [
          "綁定已驗證的 Apple 或 Google 帳號",
          "預設開啟的聯絡 Email 勾選項目",
          "所有 Host 會立即解除綁定，停止遠端連線和網站對外分享。",
          "最後更新：2026 年 12 月 25 日",
        ];
    assert(privacy.includes("mailto:privacy@oysterun.com"), `privacy ${locale} uses privacy@oysterun.com`);
    assert(deletion.includes("mailto:privacy@oysterun.com"), `account-deletion ${locale} uses privacy@oysterun.com`);
    for (const phrase of privacyFacts) assert(privacy.includes(phrase), `privacy ${locale} says ${phrase}`);
  }

  // Owner 2026-12-13 (Option A): the 8 unused root-level P100 ad short links are retired; /report-abuse/ remains the canonical report route.
  const retiredShortLinks = ["report", "bed", "find", "mom"].flatMap((ad) => [`${ad}/index.html`, `en/${ad}/index.html`]);
  for (const relative of retiredShortLinks) {
    await assert.rejects(fs.access(path.join(output, relative)), `${relative} must not be emitted after retirement`);
  }
  await assert.rejects(fs.access(path.join(output, "report", "en")), "no page is written under /report/");
  console.log("p699d public safety pages: ok");
} finally {
  await fs.rm(output, { recursive: true, force: true });
}
