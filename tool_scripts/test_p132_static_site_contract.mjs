#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildVideoLibrary } from "./static_site_video_library.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startStaticServer } from "./preview_static_site_content.mjs";
import { build as buildStaticSite } from "./build_static_site.mjs";
import { verifyStaticSiteRelease } from "./verify_static_site_release.mjs";
import {
  assertRenderedPageContract,
  buildPublishedPageInventory,
  localeRoute,
  metadataLinks,
  readP132PublicSiteContract,
  selectPreferredLocale,
  writeDiscoveryArtifacts
} from "./static_site_p132.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

async function withTempRoot(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-p132-"));
  try {
    return await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function oneH1(markdown) {
  return markdown.split("\n").filter((line) => /^#\s/u.test(line)).length;
}

async function verifyDeployRequiredArchivePaths() {
  const deployScriptPath = path.join(REPO_ROOT, "tool_scripts", "deploy_static_site.sh");
  const deployScript = await fs.readFile(deployScriptPath, "utf8").catch((err) => {
    if (err?.code === "ENOENT") return null;
    throw err;
  });
  if (deployScript === null) {
    // Private deploy_static_site.sh lives in private GoatWang/Oysterun; verify required built outputs directly.
    for (const sitePath of [
      "install.sh",
      "assets/site.css",
      "assets/oysterun_logo_v5.PNG",
      "assets/oysterun-social-preview.png",
      "404/en/index.html",
      "404/zh/index.html",
      "blog/index.html",
      "blog/generated_manifest.json",
      "guides/generated_manifest.json",
      "docs/search-index.json",
      "docs/llms.txt",
      "llms.txt",
      "robots.txt",
      "sitemap.xml",
    ]) {
      await fs.access(path.join(REPO_ROOT, "static", "site", ...sitePath.split("/")));
    }
    return;
  }
  const requiredPathsBlock = deployScript.match(
    /required_archive_paths=\(\n(?<paths>[\s\S]*?)\n\)/u
  );
  assert(requiredPathsBlock?.groups?.paths, "deploy required_archive_paths list is missing");
  const requiredPaths = requiredPathsBlock.groups.paths
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  assert(!requiredPaths.includes("./docs/index.html"));
  for (const requiredPath of requiredPaths) {
    assert.match(requiredPath, /^\.\/[A-Za-z0-9._/-]+$/u);
    const sitePath = requiredPath.slice(2);
    await fs.access(path.join(REPO_ROOT, "static", "site", ...sitePath.split("/")));
  }
}

async function verifyTypedRoutesTaxonomyAndLocaleChoice() {
  const contract = await readP132PublicSiteContract({ repoRoot: REPO_ROOT });
  assert.deepEqual(contract.localeKeys, ["en", "zh"]);
  assert.deepEqual(contract.site.navigation.map((item) => item.page_id), ["getting-started", "guides", "tutorials", "faq", "blog"]);
  assert.equal(contract.docs.documents.length, 5);
  assert.equal(new Set(contract.docs.documents.map((item) => item.slug)).size, 5);
  assert(!contract.docs.documents.some((item) => item.slug === "understand-agent-activity"));
  assert.equal(contract.docsSearch.length, 10);
  assert.deepEqual(contract.site.catalog.inspect_screenshot, { en: "Inspect full-size screenshot", zh: "檢視完整尺寸截圖" });
  assert.deepEqual(contract.site.catalog.screenshot_inspector_region, { en: "Full-size screenshot inspection", zh: "完整尺寸截圖檢視區" });
  const analyticsEvents = [...contract.homeAnalytics.matchAll(/sendEvent\("([a-z_]+)"/gu)].map((match) => match[1]);
  assert.deepEqual([...new Set(analyticsEvents)].sort(), [
    "install_cta_click",
    "outbound_click",
    "page_view",
    "section_view"
  ]);
  assert.match(contract.homeAnalytics, /https:\/\/api\.oysterun\.com\/v1\/telemetry\/site-event\?oysterun_stage=prod/u);
  assert.match(contract.homeAnalytics, /keepalive:\s*true/u);
  assert.match(contract.homeAnalytics, /credentials:\s*"omit"/u);
  assert.match(contract.homeAnalytics, /referrerPolicy:\s*"no-referrer"/u);
  assert.match(contract.homeAnalytics, /redirect:\s*"error"/u);
  assert.doesNotMatch(contract.homeAnalytics, /(?:posthog|phc_|us\.i\.posthog\.com|sendBeacon)/iu);
  assert.match(contract.homeAnalytics, /requestedValues\.includes\("off"\)/u);
  assert.match(contract.homeAnalytics, /navigator\.doNotTrack === "1"/u);
  assert.equal(localeRoute(contract, "home", "en"), "/en/index.html");
  assert.equal(localeRoute(contract, "overview", "zh"), "/getting-started/how-oysterun-works/zh/index.html");
  assert.equal(localeRoute(contract, "docs-article", "en", "send-images-and-media"), "/guides/send-images-and-media/en/index.html");
  assert.throws(() => localeRoute(contract, "docs-article", "fr", "send-images-and-media"), /Unsupported locale/u);
  assert.throws(() => localeRoute(contract, "docs-article", "en", "../unsafe"), /Unsafe slug/u);
  assert.equal(selectPreferredLocale({ manual: "zh", stored: "en", browserLanguages: ["en-US"] }), "zh");
  assert.equal(selectPreferredLocale({ stored: "zh", browserLanguages: ["en-US"] }), "zh");
  assert.equal(selectPreferredLocale({ browserLanguages: ["zh-TW", "en-US"] }), "zh");
  assert.equal(selectPreferredLocale({ browserLanguages: ["fr-FR"] }), "en");
  assert.throws(() => selectPreferredLocale({ manual: "fr" }), /Unsupported manual locale/u);
  assert(contract.docsSearch.every((entry) => entry.route.startsWith("/guides/") && !entry.route.includes("/tutorial")));
}

async function verifyMetadataDiscoveryAndSourceParity() {
  const contract = await readP132PublicSiteContract({ repoRoot: REPO_ROOT });
  const pages = await buildPublishedPageInventory(contract);
  assert.equal(pages.length, 30);
  assert.equal(new Set(pages.map((page) => page.route)).size, pages.length);
  assert(pages.every((page) => !page.route.includes("/tutorial/")));
  const doc = pages.find((page) => page.pageId === "docs-article" && page.locale === "zh");
  const links = metadataLinks(contract, doc);
  assert.match(links, /rel="canonical" href="https:\/\/oysterun\.com\/guides\/[^"]+\/zh\/index\.html"/u);
  assert.match(links, /hreflang="en"/u);
  assert.match(links, /hreflang="zh-Hant"/u);
  assert.match(links, /rel="alternate" type="text\/markdown"/u);
  assert.match(links, /rel="describedby" href="\/docs\/llms\.txt"/u);

  await withTempRoot(async (root) => {
    const result = await writeDiscoveryArtifacts({ contract, pages, siteRoot: root });
    assert.equal(result.pages, 30);
    assert.equal(oneH1(await fs.readFile(path.join(root, "llms.txt"), "utf8")), 1);
    assert.equal(oneH1(await fs.readFile(path.join(root, "docs", "llms.txt"), "utf8")), 1);
    assert.equal(await fs.readFile(path.join(root, "robots.txt"), "utf8"), "User-agent: *\nAllow: /\nSitemap: https://oysterun.com/sitemap.xml\n");
    const sitemap = await fs.readFile(path.join(root, "sitemap.xml"), "utf8");
    assert(!sitemap.includes("/tutorial/"));
    for (const page of pages) {
      assert(sitemap.includes(`https://oysterun.com${page.route}`));
      const markdown = await fs.readFile(path.join(root, ...page.route.slice(1).replace(/index\.html$/u, "index.md").split("/")), "utf8");
      assert.equal(oneH1(markdown), 1);
      assert(markdown.includes(`# ${page.heading}`));
      assert(!/<(?:script|nav|footer)\b/iu.test(markdown));
      assert(!/(?:posthog|phc_|us\.i\.posthog\.com|\/v1\/telemetry\/site-event|sendEvent\()/iu.test(markdown));
    }
    const search = JSON.parse(await fs.readFile(path.join(root, "docs", "search-index.json"), "utf8"));
    assert.equal(search.entries.length, 10);
    assert(search.entries.every((entry) => entry.route.startsWith("/guides/") && entry.locale === (entry.route.includes("/zh/") ? "zh" : "en")));
    const secretPages = pages.map((page) => ({ ...page, peerRoutes: { ...page.peerRoutes } }));
    secretPages[0].markdown += "\nBearer abcdefghijklmnopqrstuvwxyz012345\n";
    await assert.rejects(() => writeDiscoveryArtifacts({ contract, pages: secretPages, siteRoot: path.join(root, "secret-reject") }), /secret-like value/u);
  });
}

async function verifyAccessibilityAndAnalyticsBoundary() {
  const contract = await readP132PublicSiteContract({ repoRoot: REPO_ROOT });
  const page = (await buildPublishedPageInventory(contract)).find((item) => item.pageId === "overview" && item.locale === "en");
  const html = `<!doctype html><html lang="en"><head><title>${page.title}</title><meta name="description" content="${page.description}" /><meta name="robots" content="index,follow" />${metadataLinks(contract, page)}</head><body><a class="skip-link" href="#main-content">Skip</a><header><nav aria-label="Primary navigation"><a href="/en/index.html">Home</a></nav></header><main id="main-content"><h1>${page.title}</h1><h2>How it works</h2></main><footer>Footer</footer></body></html>`;
  assertRenderedPageContract({ contract, page, html });
  assert.throws(() => assertRenderedPageContract({ contract, page, html: html.replace("</main>", "<h1>Second</h1></main>") }), /exactly one h1/u);
  assert.throws(() => assertRenderedPageContract({ contract, page, html: html.replace("</body>", "<script>posthog.capture('wrong-surface')</script></body>") }), /Legacy third-party analytics or sendBeacon is forbidden/u);
  assert.throws(() => assertRenderedPageContract({ contract, page, html: html.replace("</body>", "<script>fetch('https://api.oysterun.com/v1/telemetry/site-event?oysterun_stage=prod')</script></body>") }), /First-party site telemetry is allowed only on Home/u);
}

async function verifyGetHead404Truth() {
  await withTempRoot(async (root) => {
    await fs.mkdir(path.join(root, "en"), { recursive: true });
    await fs.writeFile(path.join(root, "en", "index.html"), "<!doctype html><title>Home marker</title><h1>Home marker</h1>");
    const server = await startStaticServer(root, 0);
    const port = server.address().port;
    try {
      for (const method of ["GET", "HEAD"]) {
        for (const target of ["/missing/", "/tutorial/removed/en/index.html", "/overview/fr/index.html", "/assets/missing.svg"]) {
          const response = await fetch(`http://127.0.0.1:${port}${target}`, { method });
          assert.equal(response.status, 404, `${method} ${target}`);
          assert.match(response.headers.get("content-type") || "", /^text\/plain;/u);
          const body = method === "HEAD" ? "" : await response.text();
          assert(!body.includes("Home marker"));
        }
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
}

async function listFiles(root) {
  const files = [];
  async function visit(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const target = path.join(folder, entry.name);
      if (entry.isDirectory()) await visit(target);
      else files.push(path.relative(root, target).split(path.sep).join("/"));
    }
  }
  await visit(root);
  return files;
}

async function verifyVideoLibrary(root, files) {
  const route = "internal/videos/index.html";
  const library = await fs.readFile(path.join(root, route), "utf8");
  assert.match(library, /<meta name="robots" content="noindex,nofollow"/u);
  assert.doesNotMatch(library, /\{\{(groups|files)\}\}|autoplay|telemetry\/site-event/u);
  for (const file of files.filter((f) => f !== route && /\.(html|md|json|txt|xml)$/u.test(f))) {
    assert(!(await fs.readFile(path.join(root, file), "utf8")).includes("/internal/videos"), file);
  }
  const fingerprint = async (file) => createHash("sha256").update(await fs.readFile(path.join(root, file))).digest("hex");
  const recordings = files.filter((f) => /\.(mp4|webm|mov|m4v)$/iu.test(f));
  const listed = [...library.matchAll(/<video [^>]*src="\/([^"]+)"/gu)].map((m) => m[1]);
  const unique = new Set(await Promise.all(recordings.map(fingerprint)));
  assert.equal(listed.length, unique.size);
  assert.deepEqual(new Set(await Promise.all(listed.map(fingerprint))), unique);
  for (const [, file] of library.matchAll(/ poster="\/([^"]+)"/gu)) assert(files.includes(file), file);
  assert(library.indexOf('id="clip15-interactable-team"') < library.indexOf('id="clip06-review-illustration"'));
  assert.match(library, /id="tg-step4" data-usage="home guide"/u);
  assert.match(library, /id="clip04-mail-illustration" data-usage="unused"/u);

  // A clip removed from the homepage stays playable, then leaves a record if retired.
  await withTempRoot(async (temp) => {
    const name = "clip06-review-illustration-zh.mp4";
    await fs.copyFile(path.join(root, "assets/home", name), path.join(temp, name));
    const render = async () => {
      await buildVideoLibrary(REPO_ROOT, temp);
      return fs.readFile(path.join(temp, route), "utf8");
    };
    const unlisted = await render();
    assert.match(unlisted, /id="clip06-review-illustration" data-usage="unused"/u);
    assert(unlisted.includes('src="/' + name + '"'));
    assert.equal(await render(), unlisted);
    await fs.unlink(path.join(temp, name));
    const retired = await render();
    assert(retired.includes('id="clip06-review-illustration"') && !retired.includes(name));
  });
}

async function verifyCanonicalBuildMigration() {
  await withTempRoot(async (root) => {
    await fs.mkdir(path.join(root, "assets"), { recursive: true });
    await fs.copyFile(path.join(REPO_ROOT, "static", "site", "assets", "site.css"), path.join(root, "assets", "site.css"));
    await fs.copyFile(path.join(REPO_ROOT, "static", "site", "assets", "oysterun_logo_v5.PNG"), path.join(root, "assets", "oysterun_logo_v5.PNG"));
    await buildStaticSite({ repoRoot: REPO_ROOT, siteRoot: root });
    const files = await listFiles(root);
    await verifyVideoLibrary(root, files);
    assert(files.includes("guides/configure-session-files-and-settings/zh/index.html"));
    assert(!files.includes("guides/understand-agent-activity/en/index.html"));
    assert(files.includes("blog/zh/index.html"));
    assert(files.includes("getting-started/how-oysterun-works/en/index.html"));
    // Owner 2026-11-24 (site map option A): old URLs are noindex redirect pages that keep the #section.
    for (const [from, to] of [
      ["overview/en/index.html", "/getting-started/how-oysterun-works/en/index.html"],
      ["guides/set-up-oysterun/zh/index.html", "/getting-started/install/zh/index.html"],
      ["docs/configure-session-files-and-settings/en/index.html", "/guides/configure-session-files-and-settings/en/index.html"],
      ["docs/send-images-and-media/en/index.html", "/guides/en/index.html"],
      ["docs/understand-agent-activity/zh/index.html", "/guides/zh/index.html"],
      ["docs/en/index.html", "/guides/en/index.html"]
    ]) {
      const redirect = await fs.readFile(path.join(root, ...from.split("/")), "utf8");
      assert.match(redirect, /<meta name="robots" content="noindex" \/>/u, from);
      assert(redirect.includes(`<link rel="canonical" href="https://oysterun.com${to}" />`), from);
      assert(redirect.includes(`location.replace(${JSON.stringify(to)} + location.hash)`), from);
    }
    const sitemapText = await fs.readFile(path.join(root, "sitemap.xml"), "utf8");
    assert(!/\/(?:overview|docs)\/|set-up-oysterun|understand-agent-activity/u.test(sitemapText));
    assert(files.includes("faq/zh/index.md"));
    assert(files.includes("assets/home/clip01-continue-from-phone-v3.mp4"));
    // Owner 2026-11-22 / 2026-12-14: home clips + 1-minute narrated overview reel in the page language.
    for (const [name, ext] of [
      ["clip01-continue-from-phone-v3", "webp"],
      ["clip01-continue-from-phone-zh", "webp"],
      ["clip04-mail-illustration-en", "webp"],
      ["clip04-mail-illustration-zh", "webp"],
      ["clip06-review-illustration-en", "webp"],
      ["clip06-review-illustration-zh", "webp"],
      ["clip07-explorer-illustration-en", "webp"],
      ["clip07-explorer-illustration-zh", "webp"],
      ["clip08-nvidia-illustration-en", "webp"],
      ["clip08-nvidia-illustration-zh", "webp"],
      ["clip09-search-illustration-en", "webp"],
      ["clip09-search-illustration-zh", "webp"],
      ["clip10-restart-illustration-en", "webp"],
      ["clip10-restart-illustration-zh", "webp"],
      ["clip11-refer-agents-illustration-en", "webp"],
      ["clip11-refer-agents-illustration-zh", "webp"],
      ["clip12-keyboard-illustration-en", "webp"],
      ["clip12-keyboard-illustration-zh", "webp"],
      ["clip13-connection-illustration-en", "webp"],
      ["clip13-connection-illustration-zh", "webp"],
      ["clip14-terminal-illustration-en", "webp"],
      ["clip14-terminal-illustration-zh", "webp"],
      ["clip15-interactable-team-en", "webp"],
      ["clip15-interactable-team-zh", "webp"],
      ["clip16-scheduler-mail-en", "webp"],
      ["clip16-scheduler-mail-zh", "webp"],
      ["clip17-usage-dashboard-en", "webp"],
      ["clip17-usage-dashboard-zh", "webp"],
    ]) {
      assert(files.includes(`assets/home/${name}.mp4`) && files.includes(`assets/home/${name}-poster-result.${ext}`), name);
    }
    for (const lang of ["en", "zh"]) {
      assert(files.includes(`assets/home/oysterun-overview-${lang}.mp4`) && files.includes(`assets/home/oysterun-overview-${lang}-poster.jpg`), `overview-${lang}`);
    }
    assert.deepEqual(files.filter((file) => file.startsWith("assets/home/") && file.endsWith(".mp4")).sort(), [
      "assets/home/clip01-continue-from-phone-v3.mp4",
      "assets/home/clip01-continue-from-phone-zh.mp4",
      "assets/home/clip04-mail-illustration-en.mp4",
      "assets/home/clip04-mail-illustration-zh.mp4",
      "assets/home/clip06-review-illustration-en.mp4",
      "assets/home/clip06-review-illustration-zh.mp4",
      "assets/home/clip07-explorer-illustration-en.mp4",
      "assets/home/clip07-explorer-illustration-zh.mp4",
      "assets/home/clip08-nvidia-illustration-en.mp4",
      "assets/home/clip08-nvidia-illustration-zh.mp4",
      "assets/home/clip09-search-illustration-en.mp4",
      "assets/home/clip09-search-illustration-zh.mp4",
      "assets/home/clip10-restart-illustration-en.mp4",
      "assets/home/clip10-restart-illustration-zh.mp4",
      "assets/home/clip11-refer-agents-illustration-en.mp4",
      "assets/home/clip11-refer-agents-illustration-zh.mp4",
      "assets/home/clip12-keyboard-illustration-en.mp4",
      "assets/home/clip12-keyboard-illustration-zh.mp4",
      "assets/home/clip13-connection-illustration-en.mp4",
      "assets/home/clip13-connection-illustration-zh.mp4",
      "assets/home/clip14-terminal-illustration-en.mp4",
      "assets/home/clip14-terminal-illustration-zh.mp4",
      "assets/home/clip15-interactable-team-en.mp4",
      "assets/home/clip15-interactable-team-zh.mp4",
      "assets/home/clip16-scheduler-mail-en.mp4",
      "assets/home/clip16-scheduler-mail-zh.mp4",
      "assets/home/clip17-usage-dashboard-en.mp4",
      "assets/home/clip17-usage-dashboard-zh.mp4",
      "assets/home/oysterun-overview-en.mp4",
      "assets/home/oysterun-overview-zh.mp4",
    ]);
    assert(!files.some((file) => file.includes("clip02")));
    assert(!files.some((file) => file.includes("/tutorial/")));
    assert(!files.some((file) => file.startsWith("content/")));
    assert(!files.some((file) => file.startsWith("docs/") && file.endsWith("/assets/cover.svg")));
    const neutral = await fs.readFile(path.join(root, "index.html"), "utf8");
    assert.match(neutral, /const key = "oysterun\.public\.locale";[\s\S]*localStorage\.getItem\(key\)/u);
    assert.match(neutral, /navigator\.languages/u);
    const home = await fs.readFile(path.join(root, "en", "index.html"), "utf8");
    const homeZh = await fs.readFile(path.join(root, "zh", "index.html"), "utf8");
    // Desktop and mobile share the overview, four groups and 13 localized examples.
    for (const [page, lang] of [[home, "en"], [homeZh, "zh"]]) {
      assert.doesNotMatch(page, /data-hero-topic|data-feature-stage|<video[^>]*\b(?:autoplay|loop)\b|data-prompt-text|clip02/u);
      assert.equal((page.match(/class="home-overview-reel"/gu) || []).length, 1);
      assert.equal((page.match(/aria-controls="phone-example"/gu) || []).length, 4);
      assert.equal((page.match(/aria-controls="phone-result"/gu) || []).length, 13);
      assert.equal((page.match(/<video controls muted playsinline/gu) || []).length, 11);
      assert(page.includes(`<video controls playsinline preload="metadata" poster="/assets/home/oysterun-overview-${lang}-poster.jpg"`));
      assert(page.includes(`src="/assets/home/oysterun-overview-${lang}.mp4"`));
      assert(page.includes(`src="/assets/home/agents-typing-${lang}.webp"`));
      assert(page.includes('src="/assets/home/iphone-home-drawer-crop.jpg"'));
      assert(page.includes(`src="/guides/telegram-family-trip/${lang}/media/tg-step4-${lang}.mp4"`));
      assert.match(page, /prefers-reduced-motion: reduce/u);
      const clips = [...page.matchAll(/<video [^>]*src="\/assets\/home\/(clip[^"]+)\.mp4"/gu)].map((m) => m[1]);
      const expected = ["clip06-review-illustration", "clip08-nvidia-illustration", "clip09-search-illustration", "clip10-restart-illustration", "clip11-refer-agents-illustration", "clip13-connection-illustration", "clip15-interactable-team", "clip16-scheduler-mail", "clip17-usage-dashboard"].map((name) => name + "-" + lang);
      expected.unshift("clip01-continue-from-phone-" + (lang === "en" ? "v3" : "zh"));
      assert.deepEqual(clips.sort(), expected);
      for (const name of clips) assert(page.includes(`poster="/assets/home/${name}-poster-result.`), name);
    }
    const skillAndCommandEntries = ["/oysterun_scheduler_skill", "/oysterun_mail_skill", "/oysterun_website_skill", "/oysterun_session_chat_skill", "/oysterun_sessions_skill", "/oysterun_notifications_skill", "/oysterun_telegram_skill", "oysterun-bug-report", "/loop", "/search"];
    const slashCommands = ["/oysterun_scheduler_skill", "/oysterun_mail_skill", "/oysterun_website_skill", "/oysterun_session_chat_skill", "/oysterun_sessions_skill", "/oysterun_notifications_skill", "/oysterun_telegram_skill", "/loop", "/search"];
    const namedSkills = ["oysterun-bug-report"];
    for (const [page, expectedHeaders, expectedBugLink] of [
      [home, "<th>Named Skill or command</th><th>What the AI Agent can do</th>", '<a href="/guides/report-a-bug/en/index.html">Named Skill (no /): ask your AI Agent to draft a report. You review it in Report a Bug and click Submit Report yourself.</a>'],
      [homeZh, "<th>技能或指令</th><th>AI 助手可以做的事</th>", '<a href="/guides/report-a-bug/zh/index.html">具名 Skill（內建技能，不加 /）：請 AI 助手用這項技能起草。由你在 Report a Bug（回報問題）視窗核對並按 Submit Report（送出回報）。</a>'],
    ]) {
      const skills = page.split('<details data-phone-skills')[1].split('</details>')[0];
      assert(!page.includes("/oysterun_bug_report_skill"));
      assert(skills.includes(expectedHeaders));
      assert(skills.includes(expectedBugLink));
      const rawCodes = [...skills.matchAll(/<td><code>((?:[^<]|<wbr>)+)<\/code><\/td>/gu)].map((match) => match[1]);
      const normalizedCodes = rawCodes.map((code) => code.replaceAll("<wbr>", ""));
      // Keep 10 rows total, separating composer slash commands from named Skills (like oysterun-bug-report).
      assert.equal(normalizedCodes.length, 10);
      assert.deepEqual(normalizedCodes, skillAndCommandEntries);
      assert.deepEqual(normalizedCodes.filter((code) => code.startsWith("/")), slashCommands);
      assert.deepEqual(normalizedCodes.filter((code) => !code.startsWith("/")), namedSkills);
      // Narrow-screen break hygiene: <wbr> after each "_" in slash commands and each "-" in named Skills.
      assert(!rawCodes.some((code) => /[_-](?!<wbr>)/u.test(code)));
    }
    const homeZhMain = homeZh.slice(homeZh.indexOf("<main"));
    const homeZhFirstSkill = homeZhMain.indexOf("Skill");
    const homeZhGloss = homeZhMain.indexOf("Skill（內建技能，不加 /）");
    assert(homeZhFirstSkill >= 0 && homeZhFirstSkill === homeZhGloss, "First Skill occurrence on ZH home must include short Chinese explanation");
    assert(!homeZhMain.includes("說明檔") && !homeZhMain.includes("SKILL.md"), "ZH home must not teach Skill file internals");
    const localized = await fs.readFile(path.join(root, "getting-started", "how-oysterun-works", "zh", "index.html"), "utf8");
    assert.match(localized, /data-locale-choice="en"/u);
    assert.match(localized, /localStorage\.setItem\("oysterun\.public\.locale"/u);
    const docsArticle = await fs.readFile(path.join(root, "guides", "configure-session-files-and-settings", "en", "index.html"), "utf8");
    assert.match(docsArticle, /class="docs-breadcrumb"/u);
    assert.doesNotMatch(docsArticle, /data-docs-navigation/u);
    assert.match(docsArticle, /docs-breadcrumb/u);
    assert.match(docsArticle, /data-article-toc-panel/u);
    assert(!docsArticle.includes("article-cover"));
    // Owner 2026-12-13: redundant "檢視完整尺寸截圖 / Inspect full-size screenshot" toggle buttons are removed.
    assert.equal((docsArticle.match(/<details class="screenshot-inspector">/gu) || []).length, 0);
    const docsArticleZh = await fs.readFile(path.join(root, "guides", "configure-session-files-and-settings", "zh", "index.html"), "utf8");
    assert.doesNotMatch(docsArticleZh, /檢視完整尺寸截圖/u);
    for (const file of files.filter((item) => /\.(?:html|md|txt|xml|json)$/u.test(item))) {
      const content = await fs.readFile(path.join(root, ...file.split("/")), "utf8");
      assert(!content.includes("/tutorial/"), `Tutorial route emitted in ${file}`);
    }
    const release = await verifyStaticSiteRelease({ siteRoot: root });
    assert.equal(release.published.docs_articles, 5);
    assert.equal(release.published.blog_articles, 2);
    assert.equal(release.published_page_pairs, 35);
    assert.equal(release.tutorial_routes, 0);
    const server = await startStaticServer(root, 0);
    const port = server.address().port;
    try {
      for (const [route, contentType] of [["/llms.txt", /^text\/plain;/u], ["/getting-started/how-oysterun-works/en/index.md", /^text\/markdown;/u], ["/sitemap.xml", /^application\/xml;/u], ["/assets/site.css", /^text\/css;/u], ["/assets/oysterun_logo_v5.PNG", /^image\/png$/u]]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await fetch(`http://127.0.0.1:${port}${route}`, { method });
          assert.equal(response.status, 200, `${method} ${route}`);
          assert.match(response.headers.get("content-type") || "", contentType);
        }
      }
      const notFound = await fetch(`http://127.0.0.1:${port}/removed/page/`, { headers: { "accept-language": "zh-TW,zh;q=0.9" } });
      assert.equal(notFound.status, 404);
      assert.match(notFound.headers.get("content-type") || "", /^text\/html;/u);
      assert.match(await notFound.text(), /找不到頁面/u);
      const missingAsset = await fetch(`http://127.0.0.1:${port}/assets/missing.svg`, { method: "HEAD" });
      assert.equal(missingAsset.status, 404);
      assert.match(missingAsset.headers.get("content-type") || "", /^text\/plain;/u);
      const home = await (await fetch(`http://127.0.0.1:${port}/en/index.html`)).text();
      assert.match(home, /href="\/assets\/site\.css"/u);
      assert.match(home, /https:\/\/api\.oysterun\.com\/v1\/telemetry\/site-event\?oysterun_stage=prod/u);
      assert.doesNotMatch(home, /(?:posthog|phc_|us\.i\.posthog\.com|sendBeacon)/iu);
      const overviewPage = await (await fetch(`http://127.0.0.1:${port}/getting-started/how-oysterun-works/en/index.html`)).text();
      assert(!overviewPage.includes("/v1/telemetry/site-event"));
      assert.doesNotMatch(overviewPage, /(?:posthog|phc_|us\.i\.posthog\.com|sendBeacon)/iu);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    const css = await fs.readFile(path.join(root, "assets", "site.css"), "utf8");
    // The existing 850px home layout switch moved from JavaScript to CSS.
    const breakpoints = [...css.matchAll(/@media \((?:min|max)-width:\s*(\d+)px\)/gu)].map((match) => Number(match[1]));
    assert.deepEqual([...new Set(breakpoints)].sort((a, b) => a - b), [440, 560, 760, 850, 1023, 1100, 1180]);
    // Cross-page #section links must land without a smooth-scroll animation (Owner 2026-11-22 "vibrates").
    assert.doesNotMatch(css, /scroll-behavior:\s*smooth/u);
    const guide = await fs.readFile(path.join(root, "getting-started", "install", "zh", "index.html"), "utf8");
    assert.match(guide, /window\.scrollBy\(\{ top: delta, behavior: "instant" \}\)/u);
  });
}

async function main() {
  await verifyDeployRequiredArchivePaths();
  await verifyTypedRoutesTaxonomyAndLocaleChoice();
  await verifyMetadataDiscoveryAndSourceParity();
  await verifyAccessibilityAndAnalyticsBoundary();
  await verifyGetHead404Truth();
  await verifyCanonicalBuildMigration();
  console.log("P132 route, schema, discovery, accessibility, analytics, and HTTP contract checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
