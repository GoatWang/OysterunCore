#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build as buildStaticSite } from "./build_static_site.mjs";
import { buildMarkdownPages, headingIds, loadMarkdownPages, markdownHeadings, parseMarkdownSource, renderMarkdown, validateLocalizedPairs } from "./static_site_markdown.mjs";
import { readP132PublicSiteContract, validateProductSiteLinks } from "./static_site_p132.mjs";
import { removeBundle } from "./remove_static_site_content.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function proseOutsideCode(html) {
  return html
    .replace(/<(?:script|style|pre|code)\b[^>]*>[\s\S]*?<\/(?:script|style|pre|code)>/giu, " ")
    .replace(/<[^>]+>/gu, " ");
}

function assertNoLiteralEmphasisMarkers(html, route) {
  assert.doesNotMatch(
    proseOutsideCode(html),
    /\*\*|__/u,
    `Rendered article text contains literal Markdown emphasis markers outside code: ${route}`,
  );
}

const loaded = await loadMarkdownPages({ repoRoot });
const fixturePagesRoot = path.join(repoRoot, "tool_scripts/fixtures/p100_markdown_site/pages");
const fixtureLoaded = await loadMarkdownPages({ repoRoot, pagesRoot: fixturePagesRoot });
const contract = await readP132PublicSiteContract({ repoRoot });
assert.deepEqual(loaded.groups.groups.map((group) => group.id), ["screen", "conversations", "automation", "websites-files", "remote-access", "your-host", "troubleshooting", "advanced"], "Published Markdown groups must be data-driven");
assert.equal(loaded.pages.length, 36, "Published Markdown pages must contain Getting Started, the screen guide, and the goal-oriented Host Guides in both languages");
assert.equal(fixtureLoaded.pages.length, 6, "The fixture set must exercise Guides, Tutorials, and Reference in both languages");
assert.match(renderMarkdown('![Clip](media/demo.mp4 "Localized caption")'), /<figure class="tutorial-screenshot publication-figure"><video[^>]+muted loop playsinline preload="none" data-play-when-visible><\/video><figcaption>Localized caption/u);
assert.match(renderMarkdown('![Walkthrough](media/demo-narrated.mp4 "Narrated")', new Map([["media/demo-narrated.mp4", { poster: "media/demo-narrated-poster.webp" }]])), /<video src="media\/demo-narrated\.mp4" data-poster="media\/demo-narrated-poster\.webp" controls playsinline preload="metadata"><\/video>/u);
assert.match(renderMarkdown('![Clip](media/demo.mp4 "Caption")', new Map([["media/demo.mp4", { poster: "media/demo-poster.webp" }]])), /<video src="media\/demo\.mp4" data-poster="media\/demo-poster\.webp" muted loop playsinline preload="none" data-play-when-visible><\/video>/u);
assert.match(renderMarkdown('![Phone](media/phone.png "Portrait")', new Map([["media/phone.png", { width: 1206, height: 2622 }]])), /<figure class="tutorial-screenshot publication-figure figure--portrait"><a[^>]+><img/u);
// Tabs (Owner 2026-11-24): without JavaScript the tab list is hidden and every panel shows, stacked, under its heading.
const tabsHtml = renderMarkdown("<!-- tabs -->\n\n### First {#tab-one}\n\nOne\n\n### Second {#tab-two}\n\nTwo\n\n<!-- /tabs -->\n", new Map(), "en");
assert.match(tabsHtml, /<div class="markdown-tabs" data-markdown-tabs><div class="markdown-tab-list" role="tablist" aria-label="Choose one" hidden><button type="button" role="tab" id="tab-tab-one" aria-controls="panel-tab-one" aria-selected="true" tabindex="0">First<\/button><button type="button" role="tab" id="tab-tab-two" aria-controls="panel-tab-two" aria-selected="false" tabindex="-1">Second<\/button><\/div>/u);
assert.match(tabsHtml, /<div class="markdown-tab-panel" id="panel-tab-one" role="tabpanel" aria-labelledby="tab-tab-one" tabindex="0"><h3 id="tab-one">First<\/h3>/u);
assert.doesNotMatch(tabsHtml, /markdown-tab-panel"[^>]*hidden/u, "Panels must be visible without JavaScript");
assert.throws(() => renderMarkdown("<!-- tabs -->\n\nIntro\n\n### Only {#only}\n\n<!-- /tabs -->\n"), /must start with a ### heading/u);
// "{.small}" marks a small UI screenshot (Owner 2026-11-24); unmarked images keep the plain figure.
assert.match(renderMarkdown('![Crop](media/crop.png "Crop caption"){.small}', new Map([["media/crop.png", { width: 340, height: 250 }]])), /<figure class="tutorial-screenshot publication-figure figure--small" style="--natural-width: 340px"><a class="publication-figure-fullsize" href="media\/crop\.png"[^>]*><img src="media\/crop\.png" alt="Crop" width="340" height="250"/u);
assert.doesNotMatch(renderMarkdown('![Screen](media/screen.png "Full size")'), /figure--small/u);
assert.match(renderMarkdown('![Screen](media/screen.png "Full size")'), /<a class="publication-figure-fullsize" href="media\/screen\.png"[^>]*><img src="media\/screen\.png"/u);
assert.match(renderMarkdown("## Install {#install}"), /<h2 id="install">Install<\/h2>/u);
assert.match(renderMarkdown("```sh\nprintf 'one\\n'\n\nprintf 'two\\n'\n```"), /<pre><code class="language-sh">[\s\S]*printf 'one\\n'[\s\S]*\n\nprintf 'two\\n'/u);
assert.match(renderMarkdown("```terminal\n[1/7] Host name\n```"), /<pre><code class="language-terminal">\[1\/7\] Host name/u);
// Prompt first (Owner 2026-11-22): a ```prompt block is a copy box with a localized Copy button.
assert.match(renderMarkdown("```prompt\nTell me <what> is here.\n```"), /<div class="prompt-box" data-prompt-box><pre><code data-prompt-text>Tell me &lt;what&gt; is here\.<\/code><\/pre><button class="prompt-copy" type="button" data-prompt-copy data-copied-label="Copied">Copy<\/button><\/div>/u);
assert.match(renderMarkdown("```prompt\n寄今天的銷售報告給我。\n```", new Map(), "zh"), /data-copied-label="已複製">複製<\/button>/u);
assert.match(renderMarkdown("1. First\n2. Second"), /<ol>[\s\S]*<li>First<\/li>[\s\S]*<li>Second<\/li>/u);
assert.match(renderMarkdown("| A | B |\n| - | - |\n| 1 | 2 |"), /<table>[\s\S]*<td>1<\/td>[\s\S]*<td>2<\/td>/u);
assert.match(proseOutsideCode(renderMarkdown("1. **手機：**點選")), /\*\*手機：\*\*/u);
assert.deepEqual(headingIds("## Install {#install}\n\n### Finish {#finish}"), ["install", "finish"]);
assert.deepEqual(markdownHeadings("## Install {#install}\n\n### Finish {#finish}\n\n#### Detail {#detail}"), [
  { level: 2, text: "Install", id: "install" },
  { level: 3, text: "Finish", id: "finish" },
]);
assert.throws(() => headingIds("## Missing ID"), /stable \{#id\}/u);
assert.throws(() => validateLocalizedPairs([
  { section: "guides", slug: "pair", locale: "en", body: "## Install {#install}", sourcePath: "en.md" },
  { section: "guides", slug: "pair", locale: "zh", body: "## 安裝 {#setup}", sourcePath: "zh.md" },
]), /must match in order/u);
assert.throws(() => validateLocalizedPairs([
  { section: "tutorials", slug: "missing-peer", locale: "en", body: "## Start {#start}", sourcePath: "en.md" },
]), /requires matching en and zh/u);
assert.throws(() => validateLocalizedPairs([
  { section: "guides", slug: "screens-pair", locale: "en", body: "## Start {#start}", screens: [{ screen: "Host Preferences", section: "Connection", heading: "start" }], sourcePath: "en.md" },
  { section: "guides", slug: "screens-pair", locale: "zh", body: "## 開始 {#start}", screens: [{ screen: "Sessions", section: "Running Sessions", heading: "start" }], sourcePath: "zh.md" },
]), /screens metadata must match/u);
const brokenPageSources = new Map(contract.pageSources);
const gettingStarted = contract.pageSources.get("getting-started");
brokenPageSources.set("getting-started", {
  ...gettingStarted,
  zh: { ...gettingStarted.zh, html: gettingStarted.zh.html.replace(' id="add-linux-swap"', "") },
});
assert.throws(() => validateProductSiteLinks({ registry: contract.productSiteLinks, site: contract.site, pageSources: brokenPageSources }), /#add-linux-swap is missing/u);
assert.throws(() => parseMarkdownSource("# no front matter", "fixture.md"), /missing YAML front matter/u);
assert.throws(() => parseMarkdownSource(`---
title: Bad screens
description: Bad screens
section: guides
group: tasks
order: 1
features: []
sources: []
screens:
  - { screen: "", section: "Connection", heading: "missing" }
product_version: test
updated: 2026-11-08
---
## Existing {#existing}`, "fixture.md"), /screens\[0\]\.screen must be non-empty/u);
assert.throws(() => parseMarkdownSource(`---
title: Bad heading
description: Bad heading
section: guides
group: tasks
order: 1
features: []
sources: []
screens:
  - { screen: "Host Preferences", section: "Connection", heading: "missing" }
product_version: test
updated: 2026-11-08
---
## Existing {#existing}`, "fixture.md"), /screens\[0\]\.heading does not exist/u);
assert.throws(() => parseMarkdownSource(`---
title: Bad order
description: Bad order
section: guides
group: tasks
order: 1
features: []
sources: []
screens:
  - { screen: "Host Preferences", section: "Connection", heading: "existing", order: 0 }
product_version: test
updated: 2026-11-08
---
## Existing {#existing}`, "fixture.md"), /screens\[0\]\.order must be a positive integer/u);
assert.throws(() => parseMarkdownSource(`---
title: Bad
description: Bad
section: guides
group: tasks
order: 1
features: []
sources: []
product_version: test
updated: 2026-11-08
---
Phase P100 must not appear.`, "fixture.md"), /phase IDs/u);
for (const [value, expected] of [
  ["/Users/private/project", /private user path/u],
  ["10.0.0.8", /IPv4 literal/u],
  [".secrets/provider.env", /\.secrets path/u],
  ["/app/sessions/example?auth=unsafe", /authenticated Session link/u],
]) {
  assert.throws(() => parseMarkdownSource(`---
title: Bad
description: Bad
section: guides
group: tasks
order: 1
features: []
sources: []
product_version: test
updated: 2026-11-08
---
${value}`, "fixture.md"), expected);
}

const output = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-p100-site-"));
try {
  await fs.mkdir(path.join(output, "assets"), { recursive: true });
  await fs.copyFile(path.join(repoRoot, "static/site/assets/site.css"), path.join(output, "assets/site.css"));
  await fs.copyFile(path.join(repoRoot, "static/site/assets/oysterun_logo_v5.PNG"), path.join(output, "assets/oysterun_logo_v5.PNG"));
  await buildStaticSite({ repoRoot, siteRoot: output });
  // Owner 2026-12-13 (Option A): unused root-level ad short links (/bed, /find, /report, /mom and /en/*) are retired.
  const consolidatedGuides = {bed: "connect-phone-again", find: "find-and-reference-a-message", report: "schedule-a-daily-mail-report", mom: "telegram-family-trip"};
  for (const [ad, slug] of Object.entries(consolidatedGuides)) {
    for (const locale of ["en", "zh"]) {
      const prefix = locale === "en" ? "en/" : "";
      await assert.rejects(fs.access(path.join(output, prefix, ad, "index.html")), `Retired ad short link must not be emitted: ${prefix}${ad}`);
      const guide = await fs.readFile(path.join(output, "guides", slug, locale, "index.html"), "utf8");
      const source = await fs.readFile(path.join(repoRoot, "static/site_source/content/pages/guides", slug, locale + ".md"), "utf8");
      const setupPrompt = source.split("```prompt\n")[1].split("```")[0];
      const canonicalUrl = `https://oysterun.com/guides/${slug}/${locale}/index.html`;
      assert(setupPrompt.includes(canonicalUrl));
      const legacySlug = slug === "connect-phone-again" ? "continue-from-phone-full" : `${slug}-full`;
      const legacyRedirect = await fs.readFile(path.join(output, "guides", legacySlug, locale, "index.html"), "utf8");
      assert(legacyRedirect.includes('<meta name="robots" content="noindex"'));
      assert(legacyRedirect.includes(`/guides/${slug}/${locale}/index.html`));
      for (const suffix of ["", "#choose-provider", "#first-session"]) {
        assert(guide.includes(`href="/getting-started/install/${locale}/index.html${suffix}"`));
      }
      if (ad === "mom") {
        assert(guide.includes("@userinfobot") && guide.includes("<code>.</code>"));
      }
      assert(guide.includes('id="steps"'));
      const controls = {
        bed: ["Oysterun Managed Endpoint", "Copy", "Managed Tunnel Status", "Ready", "Generate Login QR"],
        find: ["DEMO-ROBIN", "Fixer", "Enter", "Open", "Copy Reference", "Message Search", "Full Text Search"],
        report: ["/oysterun_scheduler_skill", "Runs / Logs", "Mail", "Inbox", "20"],
        mom: ["@BotFather", "/newbot", "/mybots", "Bot Settings", "Group Privacy", "Turn off", "@userinfobot", "Allowed Users", "/oysterun_telegram_skill"],
      };
      for (const label of controls[ad]) assert(guide.replaceAll("<wbr>", "").includes(label), `Missing ${label} on ${slug}/${locale}`);
    }
  }
  for (const route of [
    "getting-started/en/index.html", "getting-started/zh/index.html",
    "getting-started/install/en/index.html", "getting-started/install/zh/index.html",
    "guides/en/index.html", "guides/zh/index.html", "guides/by-screen/en/index.html", "guides/by-screen/zh/index.html", "tutorials/en/index.html", "tutorials/zh/index.html",
  ]) assert((await fs.stat(path.join(output, route))).isFile(), `Missing rendered route: ${route}`);
  // D2 UFR & R3 contract for the report-a-bug guide (EN & ZH): scoped to #draft-with-an-agent,
  // named Skill without slash, send-icon composer path (no unconditional Enter), no overbroad
  // single-conversation claim, ZH Skill gloss strictly before prompt box, step order, and full-size visuals.
  for (const [locale, bugContract] of [
    ["en", {
      requiredHtml: [
        "Session</strong> (working conversation in Oysterun)",
        'class="publication-figure-fullsize" href="media/report-bug-dialog-review.png"',
        'class="publication-figure-fullsize" href="media/report-bug-dialog.webp"',
      ],
      requiredVisible: [
        "Running Sessions",
        "Send a message...",
        "select the send icon (Send message)",
        "Type / to see existing shortcuts; for oysterun-bug-report, write its name without a leading /.",
        "only sends your request to the Agent",
        "click Submit Report yourself",
        "oysterun-bug-report",
        "open the full-size image, then zoom if needed.",
      ],
      forbiddenVisible: [
        "or Enter",
        "only sees its own conversation",
        "cannot read other conversations",
        "/oysterun_bug_report_skill",
        "/oysterun-bug-report",
      ],
      stepMarkers: [
        "Report a Bug icon next to the notification bell",
        "still running, select it under Running Sessions",
        "Send a message... input box at the bottom",
        "Using the named oysterun-bug-report Skill",
        "If Report a Bug does not open automatically",
      ],
    }],
    ["zh", {
      requiredHtml: [
        "Session</strong>（一個 Agent 在某個專案資料夾裡的工作對話）",
        "<strong>Skill</strong>（給 AI 助手用的具名技能）",
        'class="publication-figure-fullsize" href="media/report-bug-dialog-review.png"',
        'class="publication-figure-fullsize" href="media/report-bug-dialog.webp"',
      ],
      requiredVisible: [
        "Running Sessions",
        "Send a message...",
        "按傳送圖示（Send message）",
        "輸入 / 可查看現有快捷指令",
        "按傳送只會把要求送給 AI 助手，不會送出 Bug 回報；你仍須在 Report a Bug 視窗核對後按 Submit Report 送出。",
        "請用 oysterun-bug-report 技能幫我起草",
        "點圖開啟原圖，必要時再放大。",
      ],
      forbiddenVisible: [
        "或按 Enter",
        "只看得到目前這段對話",
        "不會自動讀取其他對話",
        "說明檔",
        "SKILL.md",
        "/oysterun_bug_report_skill",
        "/oysterun-bug-report",
      ],
      stepMarkers: [
        "先在側邊欄通知鈴鐺左側點 Report a Bug",
        "還在執行，請在 Running Sessions",
        "把下方要求貼到該對話底部的 Send a message...",
        "AI 助手（Agent）會依具名 oysterun-bug-report Skill",
        "若 Agent 回覆完畢卻未自動彈出視窗",
      ],
      requireSkillGlossBeforePromptBox: "<strong>Skill</strong>（給 AI 助手用的具名技能）",
    }],
  ]) {
    const bugGuide = await fs.readFile(path.join(output, "guides", "report-a-bug", locale, "index.html"), "utf8");
    assert(!bugGuide.includes("/oysterun_bug_report_skill"), `Nonexistent slash alias leaked into report-a-bug/${locale}`);
    const sectionStart = bugGuide.indexOf('id="draft-with-an-agent"');
    const sectionEnd = bugGuide.indexOf('id="when-app-cannot-open"');
    assert(sectionStart >= 0 && sectionEnd > sectionStart, `Missing #draft-with-an-agent section in report-a-bug/${locale}`);
    const draftSectionHtml = bugGuide.slice(sectionStart, sectionEnd);
    const draftSectionVisible = draftSectionHtml
      .replaceAll("<wbr>", "")
      .replace(/<[^>]+>/gu, "")
      .replaceAll("&gt;", ">")
      .replaceAll("&lt;", "<")
      .replaceAll("&amp;", "&");
    for (const token of bugContract.requiredHtml) {
      assert(draftSectionHtml.includes(token), `Missing D2/R3 HTML expectation ${JSON.stringify(token)} in report-a-bug/${locale}`);
    }
    for (const token of bugContract.requiredVisible) {
      assert(draftSectionVisible.includes(token), `Missing D2/R3 visible text ${JSON.stringify(token)} in report-a-bug/${locale}`);
    }
    for (const forbidden of bugContract.forbiddenVisible) {
      assert(!draftSectionVisible.includes(forbidden), `Forbidden regression text ${JSON.stringify(forbidden)} in report-a-bug/${locale}`);
    }
    // Verify ordered step progression (steps 1-3 before prompt box, steps 4-5 in <ol start="4"> after).
    const promptBoxIndex = draftSectionHtml.indexOf('<div class="prompt-box"');
    const secondOlIndex = draftSectionHtml.indexOf('<ol start="4">');
    assert(promptBoxIndex > 0 && secondOlIndex > promptBoxIndex, `Expected prompt box between steps 1-3 and <ol start="4"> in report-a-bug/${locale}`);
    let lastMarkerIndex = -1;
    for (const marker of bugContract.stepMarkers) {
      const idx = draftSectionVisible.indexOf(marker);
      assert(idx > lastMarkerIndex, `Step order mismatch for ${JSON.stringify(marker)} in report-a-bug/${locale}`);
      lastMarkerIndex = idx;
    }
    if (bugContract.requireSkillGlossBeforePromptBox) {
      const mainBody = bugGuide.slice(bugGuide.indexOf("<main"));
      const firstPageSkillIndex = mainBody.indexOf("Skill");
      const pageGlossIndex = mainBody.indexOf(bugContract.requireSkillGlossBeforePromptBox);
      assert(firstPageSkillIndex >= 0 && pageGlossIndex >= 0, `Missing ZH Skill gloss in report-a-bug/${locale}`);
      assert(firstPageSkillIndex === pageGlossIndex + "<strong>".length, `First Skill occurrence on report-a-bug/${locale} must carry the short Chinese explanation`);
      const sectionGlossIndex = draftSectionHtml.indexOf(bugContract.requireSkillGlossBeforePromptBox);
      assert(sectionGlossIndex >= 0 && sectionGlossIndex < promptBoxIndex, `ZH Skill explanation must appear before prompt box in report-a-bug/${locale}`);
    }
    await fs.access(path.join(output, "guides", "report-a-bug", locale, "media", "report-bug-dialog-review.png"));
    await fs.access(path.join(output, "guides", "report-a-bug", locale, "media", "report-bug-dialog.webp"));
  }
  for (const page of loaded.pages) {
    const route = page.section === "getting-started" && page.slug === "start"
      ? `getting-started/${page.locale}/index.html`
      : `${page.section}/${page.slug}/${page.locale}/index.html`;
    const html = await fs.readFile(path.join(output, route), "utf8");
    assert.equal((html.match(/<header\b/gu) || []).length, 1, `Markdown page must have exactly one <header>: ${route}`);
    assertNoLiteralEmphasisMarkers(html, route);
    const committedHtml = await fs.readFile(path.join(repoRoot, "static/site", route), "utf8");
    assert.equal(
      committedHtml,
      html,
      `Built Markdown output is stale: static/site/${route}. Run npm run site:build to regenerate gitignored static/site/.`,
    );
    const markdownRoute = route.replace(/index\.html$/u, "index.md");
    const [committedMarkdown, freshMarkdown] = await Promise.all([
      fs.readFile(path.join(repoRoot, "static/site", markdownRoute), "utf8"),
      fs.readFile(path.join(output, markdownRoute), "utf8"),
    ]);
    assert.equal(
      committedMarkdown,
      freshMarkdown,
      `Built Markdown output is stale: static/site/${markdownRoute}. Run npm run site:build to regenerate gitignored static/site/.`,
    );
  }
  const fixtureOutput = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-p100-fixtures-"));
  const fixtureResult = await buildMarkdownPages({ repoRoot, siteRoot: fixtureOutput, siteContract: contract, pagesRoot: fixturePagesRoot });
  assert.equal(fixtureResult.pages.length, 6, "Fixture renderer must exercise every non-canonical section and language");
  for (const route of ["guides/example/en/index.html", "guides/example/zh/index.html", "tutorials/example/en/index.html", "tutorials/example/zh/index.html", "reference/example/en/index.html", "reference/example/zh/index.html"]) {
    assert((await fs.stat(path.join(fixtureOutput, route))).isFile(), `Missing rendered fixture route: ${route}`);
  }
  const fixtureGuide = await fs.readFile(path.join(fixtureOutput, "guides/example/en/index.html"), "utf8");
  assert.match(fixtureGuide, /<img src="media\/example\.png" alt="Example interface"/u);
  assert.match(fixtureGuide, /<video src="media\/example\.mp4" muted loop playsinline preload="none" data-play-when-visible><\/video>/u);
  assert((await fs.stat(path.join(fixtureOutput, "guides/example/en/media/example.mp4"))).isFile());
  await fs.rm(fixtureOutput, { recursive: true, force: true });

  const guide = await fs.readFile(path.join(output, "getting-started/install/en/index.html"), "utf8");
  const byScreenEn = await fs.readFile(path.join(output, "guides/by-screen/en/index.html"), "utf8");
  const byScreenZh = await fs.readFile(path.join(output, "guides/by-screen/zh/index.html"), "utf8");
  assert(byScreenEn.includes('<meta name="robots" content="noindex"') && byScreenEn.includes('/guides/en/index.html'));
  assert(byScreenZh.includes('<meta name="robots" content="noindex"') && byScreenZh.includes('/guides/zh/index.html'));
  // Owner 2026-11-24 (site map option A): the full install is the second Getting Started page.
  assert.match(guide, /data-getting-started-nav><ol>[\s\S]*?href="\/getting-started\/install\/en\/index\.html" aria-current="page">Full install</u);
  assert.match(guide, /class="markdown-article-layout"[\s\S]*data-article-toc-panel[\s\S]*data-oysterun-article-body/u);
  assert.doesNotMatch(guide, /data-docs-navigation/u);
  assert.match(guide, /<html lang="en">/u);
  assert.match(guide, /href="\/getting-started\/install\/zh\/index\.html"[^>]*data-locale-choice="zh"/u);
  assert.match(guide, /const currentHash = window\.location\.hash;/u);
  assert.match(guide, /target\.hash = sectionHash;/u);
  const siteCss = await fs.readFile(path.join(output, "assets/site.css"), "utf8");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let renderedPage = guide;
    await page.route("https://oysterun.test/**", (route) => {
      if (new URL(route.request().url()).pathname === "/assets/site.css") {
        return route.fulfill({ contentType: "text/css", body: siteCss });
      }
      const requestPath = new URL(route.request().url()).pathname;
      return route.fulfill({ contentType: "text/html", body: requestPath === "/getting-started/install/en/index.html" ? guide : renderedPage });
    });
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("https://oysterun.test/getting-started/install/en/index.html#add-linux-swap");
      await page.waitForTimeout(100);
      const position = await page.locator("#add-linux-swap").evaluate((target) => ({
        top: target.getBoundingClientRect().top,
        offset: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--article-anchor-offset")),
      }));
      assert(position.top >= position.offset - 2, `Fresh hash navigation must leave the target below sticky UI at ${width}px`);
    }
    await page.goto("https://oysterun.test/getting-started/install/en/index.html#add-linux-swap");
    await page.locator('a[data-locale-choice="zh"]').evaluate((link) => link.addEventListener("click", (event) => event.preventDefault()));
    await page.locator('a[data-locale-choice="zh"]').click();
    assert.equal(await page.locator('a[data-locale-choice="zh"]').getAttribute("href"), "https://oysterun.test/getting-started/install/zh/index.html#add-linux-swap");
    // Quick-start Agent tabs: one Agent at a time with JavaScript, keyboard and hash support; stacked without it.
    renderedPage = await fs.readFile(path.join(output, "getting-started/en/index.html"), "utf8");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("https://oysterun.test/getting-started/en/index.html");
    assert.equal(await page.locator('[role="tab"]').count(), 5);
    assert(await page.locator("#panel-install-codex").isVisible());
    assert(!(await page.locator("#panel-install-claude-code").isVisible()));
    await page.locator("#tab-install-opencode").click();
    assert(await page.locator("#panel-install-opencode").isVisible());
    assert(!(await page.locator("#panel-install-codex").isVisible()));
    assert.match(await page.locator("#panel-install-opencode").innerText(), /exec \$SHELL/u);
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "tab-install-codex");
    assert.equal(await page.locator("#tab-install-codex").getAttribute("aria-selected"), "true");
    await page.keyboard.press("End");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "tab-install-opencode");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, "Quick start must not overflow at 390px");
    await page.goto("https://oysterun.test/getting-started/en/index.html#install-grok");
    assert(await page.locator("#panel-install-grok").isVisible(), "A link to an Agent heading must open its tab");
    const noScript = await browser.newContext({ javaScriptEnabled: false });
    const noScriptPage = await noScript.newPage();
    await noScriptPage.route("https://oysterun.test/**", (route) => route.fulfill(new URL(route.request().url()).pathname === "/assets/site.css" ? { contentType: "text/css", body: siteCss } : { contentType: "text/html", body: renderedPage }));
    await noScriptPage.goto("https://oysterun.test/getting-started/en/index.html");
    assert(!(await noScriptPage.locator('[role="tablist"]').isVisible()));
    for (const id of ["codex", "claude-code", "grok", "antigravity", "opencode"]) assert(await noScriptPage.locator(`#panel-install-${id}`).isVisible(), `Without JavaScript every Agent panel must show: ${id}`);
    await noScript.close();
    // Small screenshots: a third of the text column on desktop and never upscaled; full column on phones.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("https://oysterun.test/getting-started/en/index.html");
    const smallDesktop = await page.locator("figure.figure--small img").evaluateAll((images) => images.map((image) => ({ figure: image.closest("figure").getBoundingClientRect().width, image: image.getBoundingClientRect().width, natural: Number(image.getAttribute("width")), column: image.closest("[data-oysterun-article-body]").getBoundingClientRect().width })));
    // Every quick-start crop is at least a third of the column wide, so each figure is exactly that wide.
    assert.equal(smallDesktop.length, 6, "Every quick-start screenshot is a small screenshot");
    for (const item of smallDesktop) {
      assert(item.figure <= item.column / 3 + 1 && item.figure >= item.column / 3 - 2, `Small figure must be about a third of the column at 1280px: ${JSON.stringify(item)}`);
      assert(item.image <= item.natural + 0.5, `Small screenshot must not be upscaled: ${JSON.stringify(item)}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const smallPhone = await page.locator("figure.figure--small:not(.figure--portrait)").evaluateAll((figures) => figures.map((figure) => [figure.getBoundingClientRect().width, figure.closest("[data-oysterun-article-body]").getBoundingClientRect().width]));
    for (const [figure, column] of smallPhone) assert(Math.abs(figure - column) <= 1, `Small figure must use the full column on a phone: ${figure} vs ${column}`);
    renderedPage = guide;
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      const metrics = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        h1: Number.parseFloat(getComputedStyle(document.querySelector("h1")).fontSize),
        h2: Number.parseFloat(getComputedStyle(document.querySelector("[data-oysterun-article-body] h2")).fontSize),
      }));
      assert(metrics.overflow <= 1, `Markdown article must not overflow at ${width}px`);
      assert(metrics.h2 < metrics.h1, `Markdown h2 must use the article scale at ${width}px`);
    }
    const gettingStartedZh = await fs.readFile(path.join(output, "getting-started/zh/index.html"), "utf8");
    renderedPage = gettingStartedZh;
    await page.goto("https://oysterun.test/getting-started/zh/index.html");
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(overflow <= 1, `Canonical Getting Started must not overflow at ${width}px`);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    const tocPanel = page.locator("[data-article-toc-panel]");
    await tocPanel.locator("summary").click();
    assert.equal(await tocPanel.getAttribute("open"), "", "Mobile article TOC must expand before choosing an item");
    await tocPanel.locator("a").first().click();
    assert.equal(await tocPanel.getAttribute("open"), null, "Choosing a mobile TOC item must collapse the panel");

    renderedPage = guide;
    await page.goto("https://oysterun.test/getting-started/install/en/index.html");
    const fullSizeLink = page.locator(".publication-figure-fullsize").first();
    const fullSizeHref = await fullSizeLink.getAttribute("href");
    assert.equal(fullSizeHref, "media/sessions-ready.webp", "Figure must link to its original-resolution image");
    await fullSizeLink.click();
    assert.equal(new URL(page.url()).pathname, "/getting-started/install/en/media/sessions-ready.webp", "Tapping a figure at phone width must open the original image URL");

    const home = await fs.readFile(path.join(output, "en/index.html"), "utf8");
    // The Copy button copies the exact prompt text and confirms it (Owner 2026-11-22, prompt first).
    const clipboardContext = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
    const clipboardPage = await clipboardContext.newPage();
    await clipboardPage.route("https://oysterun.test/**", (route) => route.fulfill(new URL(route.request().url()).pathname === "/assets/site.css" ? { contentType: "text/css", body: siteCss } : { contentType: "text/html", body: guide }));
    await clipboardPage.goto("https://oysterun.test/getting-started/install/en/index.html#first-session");
    const promptBox = clipboardPage.locator("[data-prompt-box]").first();
    const promptText = await promptBox.locator("[data-prompt-text]").textContent();
    assert.match(promptText, /^Read this project without changing files\./u);
    await promptBox.locator("[data-prompt-copy]").click();
    await clipboardPage.waitForFunction(() => document.querySelector("[data-prompt-copy]").textContent === "Copied");
    assert.equal(await clipboardPage.evaluate(() => navigator.clipboard.readText()), promptText);
    await clipboardPage.waitForFunction(() => document.querySelector("[data-prompt-copy]").textContent === "Copy", null, { timeout: 3000 });
    await clipboardContext.close();
    renderedPage = home;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("https://oysterun.test/en/index.html");
    for (const width of [761, 850, 851, 1024, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      assert(await page.evaluate(() => document.querySelector(".primary-menu .nav").getBoundingClientRect().right
        <= document.querySelector(".site-search-open").getBoundingClientRect().left), "Header overlap at " + width);
    }
    for (const width of [1280, 375, 851]) {
      await page.setViewportSize({ width, height: 812 });
      const wide = width > 850;
      await page.locator(".phone-topics").waitFor({ state: "visible" });
      assert.equal(await page.locator(".home-hero-cloud:visible, .home-feature-section:visible").count(), 0);
      assert.equal(await page.locator(".phone-topics button").count(), 4);
      assert.equal(await page.locator(".home-final-cta .install-command:visible").count(), 1);
      assert.equal(await page.locator(".phone-pitch .home-overview-reel video:visible").count(), 1);
      const layout = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
        const reel = rect(".home-overview-reel");
        const bullets = rect(".phone-pitch ul");
        const actions = rect(".home-hero-buttons");
        return {
          beside: reel.left >= bullets.right,
          between: reel.top >= bullets.bottom && reel.bottom <= actions.top,
          columns: getComputedStyle(document.querySelector(".phone-topics")).gridTemplateColumns.split(" ").length,
          fits: reel.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth,
        };
      });
      assert.deepEqual(layout, { beside: wide, between: !wide, columns: wide ? 4 : 2, fits: true });
      const mediaSeen = new Set();
      for (const [group, count] of [3, 3, 3, 4].entries()) {
        await page.locator(".phone-topics button").nth(group).click();
        const buttons = page.locator(".phone-choices:visible button");
        assert.equal(await buttons.count(), count);
        for (let i = 0; i < count; i++) {
          await buttons.nth(i).click();
          assert.equal(await buttons.nth(i).getAttribute("aria-pressed"), "true");
          const media = await page.locator("#phone-result").evaluate((panel) => {
            const source = panel.querySelector("video, img");
            const box = panel.firstElementChild.getBoundingClientRect();
            return {
              path: source.getAttribute("src"),
              width: box.width,
              container: panel.clientWidth,
              beside: panel.querySelector(".phone-caption").getBoundingClientRect().left >= box.right - 1,
              stacked: panel.querySelector(".phone-caption").getBoundingClientRect().top >= box.bottom - 1,
              overflow: document.documentElement.scrollWidth > innerWidth,
            };
          });
          assert(!media.overflow && (wide ? media.beside : media.width >= media.container - 1 && media.stacked), JSON.stringify(media));
          mediaSeen.add(media.path);
        }
      }
      assert.equal(mediaSeen.size, 13);
    }
  } finally {
    await browser.close();
  }
  assert.match(guide, /hreflang="en" href="https:\/\/oysterun\.com\/getting-started\/install\/en\/index\.html"/u);
  assert.match(guide, /hreflang="zh-Hant" href="https:\/\/oysterun\.com\/getting-started\/install\/zh\/index\.html"/u);
  const sitemap = await fs.readFile(path.join(output, "sitemap.xml"), "utf8");
  assert.match(sitemap, /<loc>https:\/\/oysterun\.com\/getting-started\/install\/en\/index\.html<\/loc>[\s\S]*hreflang="en" href="https:\/\/oysterun\.com\/getting-started\/install\/en\/index\.html"[\s\S]*hreflang="zh-Hant" href="https:\/\/oysterun\.com\/getting-started\/install\/zh\/index\.html"/u);
  assert.doesNotMatch(sitemap, /\/(?:guides|tutorials|reference)\/example\//u);
  const guidesIndex = await fs.readFile(path.join(output, "guides/en/index.html"), "utf8");
  assert.match(guidesIndex, /href="\/guides\/zh\/index\.html"[^>]*data-locale-choice="zh"/u);
  // Owner 2026-12-13: 2-column clickable goal cards, goal groups, no page search (search is in the header).
  assert.doesNotMatch(guidesIndex, /Search Docs|data-doc-search-text/u);
  assert.doesNotMatch(guidesIndex, /guides\/by-screen/u);
  assert.match(guidesIndex, /<h2 id="guides-goals-en">What do you want to do\?<\/h2>[\s\S]*href="\/getting-started\/install\/en\/index\.html"/u);
  assert.equal((guidesIndex.match(/class="guides-goal-card"/gu) || []).length, 12);
  assert.match(guidesIndex, /<h2>Conversations and Agents<\/h2><ul>(?:(?!<\/ul>)[\s\S])*?<li><a href="\/guides\/configure-session-files-and-settings\/en\/index\.html">/u);
  assert.match(guidesIndex, /<h2>Advanced<\/h2><ul><li><a href="\/guides\/use-the-oysterun-cli-safely\/en\/index\.html">/u);
  assert.doesNotMatch(guidesIndex, /understand-agent-activity/u);
  assert.match(guidesIndex, /<h2>Automation and reports<\/h2>/u);
  assert.match(guidesIndex, /data-site-search-open/u);
  const tutorialsIndex = await fs.readFile(path.join(output, "tutorials/zh/index.html"), "utf8");
  assert.equal((tutorialsIndex.match(/class="tutorial-video-card"/gu) || []).length, 6);
  assert.match(tutorialsIndex, /href="\/guides\/telegram-family-trip\/zh\/index\.html"/u);
  assert.match(tutorialsIndex, /href="\/guides\/find-and-reference-a-message\/zh\/index\.html"/u);
  assert.match(tutorialsIndex, /href="\/getting-started\/install\/zh\/index\.html#first-mail-report"/u);
  assert.doesNotMatch(tutorialsIndex, /data-doc-search-text|type="search"[^>]*data-doc/u);
  assert.match(await fs.readFile(path.join(output, "llms.txt"), "utf8"), /Guides and tutorials/u);
  const search = JSON.parse(await fs.readFile(path.join(output, "docs/search-index.json"), "utf8"));
  assert(search.entries.some((entry) => entry.route === "/getting-started/install/en/index.html"));
  assert(search.entries.some((entry) => entry.route === "/guides/change-host-name-and-default-folder/en/index.html#change-host-name" && entry.title === "Change the Host name"));
  assert.doesNotMatch(sitemap, /\/guides\/by-screen\//u);
  for (const locale of ["en", "zh"]) {
    const gettingStartedHtml = await fs.readFile(path.join(output, `getting-started/${locale}/index.html`), "utf8");
    const gettingStartedMetadata = contract.pagesById.get("getting-started");
    assert(gettingStartedHtml.includes(`<title>${gettingStartedMetadata.titles[locale]}</title>`));
    assert(gettingStartedHtml.includes(`<meta name="description" content="${gettingStartedMetadata.descriptions[locale]}" />`));
    assert(gettingStartedHtml.includes(`<meta property="og:title" content="${gettingStartedMetadata.titles[locale]}" />`));
    assert(gettingStartedHtml.includes(`<meta property="og:description" content="${gettingStartedMetadata.descriptions[locale]}" />`));
    assert.match(gettingStartedHtml, /id="add-linux-swap"/u);
    assert.match(gettingStartedHtml, /class="markdown-article-layout"[\s\S]*data-article-toc-panel[\s\S]*data-oysterun-article-body/u);
    assert.doesNotMatch(gettingStartedHtml, /data-docs-navigation/u);
    assert.match(gettingStartedHtml, new RegExp(`<p class="eyebrow">${locale === "en" ? "Getting Started" : "開始使用"}</p>`, "u"));
  }
  const gettingStartedEn = await fs.readFile(path.join(output, "getting-started/en/index.html"), "utf8");
  for (const statement of ["Name this Host", "Default Browse Root", "Help improve Oysterun?", "Enable remote access on your phone now?", "Start Session", "Tell me what is in this folder."]) assert(gettingStartedEn.includes(statement), `Canonical Getting Started lost quick-start action: ${statement}`);
  for (const id of ["install-oysterun-host", "host-setup", "add-linux-swap", "open-oysterun", "choose-provider", "first-session", "what-to-read-next", "install-codex", "install-opencode"]) assert.match(gettingStartedEn, new RegExp(`id="${id}"`, "u"));
  assert.match(gettingStartedEn, /href="\/getting-started\/install\/en\/index\.html#add-linux-swap"/u);
  assert.match(gettingStartedEn, /href="\/getting-started\/install\/en\/index\.html"/u);
  for (const media of ["app-connect.webp", "browser-sign-in.webp", "sessions-ready.webp"]) {
    assert.match(gettingStartedEn, new RegExp(`<img src="media/${media.replace(".", "\\.")}"`, "u"));
    assert((await fs.stat(path.join(output, "getting-started/en/media", media))).isFile());
  }
  for (const statement of ["Setup does not require a Provider", "<code data-prompt-text>/oysterun_<wbr>mail_<wbr>skill Create a short", "oysterun uninstall --dry-run --confirm DELETE", "oysterun uninstall --keep-config"]) assert(guide.includes(statement), `Complete setup Guide lost reviewed statement: ${statement}`);
  for (const id of ["requirements", "install-oysterun-host", "host-setup", "browser-and-phone", "choose-provider", "first-session", "first-mail-report", "what-to-read-next", "uninstall-oysterun", "add-linux-swap"]) assert.match(guide, new RegExp(`id="${id}"`, "u"));
  assert.match(siteCss, /\[data-oysterun-article-body\] img,[\s\S]*max-width: 100%;[\s\S]*height: auto;/u);
  assert.match(siteCss, /html\s*\{[^}]*-webkit-text-size-adjust:\s*100%;[^}]*text-size-adjust:\s*100%;/su);
  assert.match(siteCss, /pre code\.language-terminal\s*\{[^}]*width:\s*auto;[^}]*white-space:\s*pre-wrap;[^}]*overflow-wrap:\s*anywhere;/su);
  assert.match(siteCss, /\.article-body-column :is\(h2, h3, h4, h5, h6\)\[id\],[\s\S]*scroll-margin-top:\s*var\(--article-anchor-offset,/u);
  assert.match(siteCss, /\.article-toc-panel\s*\{[^}]*background:\s*var\(--soft\);/su);
  assert.match(siteCss, /\.screen-help-directory > \.docs-directory-group > h2\s*\{[^}]*font-size:\s*clamp/u);
  assert.match(siteCss, /\.screen-help-section h3\s*\{[^}]*font-size:\s*1rem/u);
  assert.match(siteCss, /\.markdown-search-result-context\s*\{[^}]*display:\s*block/u);
  assert.match(siteCss, /@media \(min-width: 1100px\)[\s\S]*?\.article-toc-panel\s*\{[^}]*background:\s*rgba\(238, 243, 247, 0\.72\);/u);
} finally {
  await fs.rm(output, { recursive: true, force: true });
}

console.log("P100 Markdown schema, sections, navigation, discovery, and rendering checks passed.");

const removalRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-p100-remove-"));
try {
  const slug = "use-the-oysterun-cli-safely";
  const sourceBundle = path.join(repoRoot, "static/site_source/content/tutorials/published", slug);
  const targetBundle = path.join(removalRoot, "static/site_source/content/tutorials/published", slug);
  await fs.mkdir(path.dirname(targetBundle), { recursive: true });
  await fs.cp(sourceBundle, targetBundle, { recursive: true });
  const taxonomy = JSON.parse(await fs.readFile(path.join(repoRoot, "static/site_source/manifests/docs_taxonomy.json"), "utf8"));
  taxonomy.documents = taxonomy.documents.filter((document) => document.slug === slug);
  taxonomy.documents[0].order = 1;
  const taxonomyPath = path.join(removalRoot, "static/site_source/manifests/docs_taxonomy.json");
  await fs.mkdir(path.dirname(taxonomyPath), { recursive: true });
  await fs.writeFile(taxonomyPath, `${JSON.stringify(taxonomy, null, 2)}\n`);
  const linkingPage = path.join(removalRoot, "static/site_source/content/pages/guides/linking/en.md");
  await fs.mkdir(path.dirname(linkingPage), { recursive: true });
  await fs.writeFile(linkingPage, `[Old page](/guides/${slug}/en/index.html)\n`);
  await assert.rejects(() => removeBundle({ type: "tutorial", state: "published", slug, apply: false, repoRoot: removalRoot, requireClean: false }), /dangling internal link/u);
  await fs.rm(path.dirname(path.dirname(linkingPage)), { recursive: true });
  const dryRun = await removeBundle({ type: "tutorial", state: "published", slug, apply: false, repoRoot: removalRoot, requireClean: false });
  assert.equal(dryRun.taxonomy_entry.slug, slug);
  await removeBundle({ type: "tutorial", state: "published", slug, apply: true, confirm_slug: slug, repoRoot: removalRoot, requireClean: false });
  await assert.rejects(() => fs.stat(targetBundle), /ENOENT/u);
  assert.deepEqual(JSON.parse(await fs.readFile(taxonomyPath, "utf8")).documents, []);
} finally {
  await fs.rm(removalRoot, { recursive: true, force: true });
}

console.log("P100 published Docs removal reconciles the bundle and taxonomy.");
