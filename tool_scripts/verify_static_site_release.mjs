#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { imageSize } from "image-size";
import {
  assertNoForbiddenDownloadStrings,
  readDownloadArtifactsManifest,
  verifyMacosDmgFile
} from "./static_site_download.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const EXPECTED_LANGUAGES = ["en", "zh"];
const PUBLIC_ORIGIN = "https://oysterun.com";
const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\bAKIA[A-Z0-9]{16}\b/u,
  /\b(?:sk|ghp)_[A-Za-z0-9_-]{20,}\b/u,
  /\bBearer\s+[A-Za-z0-9._~-]{20,}\b/u
];

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function safeRelative(value, label) {
  invariant(typeof value === "string" && value.length > 0, `${label} must be a non-empty path`);
  invariant(!value.startsWith("/") && !value.includes("\\") && !value.split("/").includes(".."), `${label} is unsafe: ${value}`);
  return value;
}

async function readJson(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON ${filePath}: ${error.message}`);
  }
}

async function regularFile(filePath) {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (error) {
    throw new Error(`Required static release file is missing: ${filePath}: ${error.message}`);
  }
  invariant(stat.isFile() && !stat.isSymbolicLink(), `Static release path must be a regular file: ${filePath}`);
  return stat;
}

async function verifyHash(filePath, expectedSha256, label) {
  await regularFile(filePath);
  invariant(/^[a-f0-9]{64}$/u.test(expectedSha256 || ""), `${label} is missing a valid SHA-256`);
  const actual = crypto.createHash("sha256").update(await fs.readFile(filePath)).digest("hex");
  invariant(actual === expectedSha256, `${label} hash mismatch: ${filePath}`);
}

async function listFiles(root) {
  const output = [];
  async function visit(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const target = path.join(folder, entry.name);
      const stat = await fs.lstat(target);
      invariant(!stat.isSymbolicLink(), `Static release cannot contain a symlink: ${target}`);
      if (stat.isDirectory()) await visit(target);
      else {
        invariant(stat.isFile(), `Static release contains a non-file: ${target}`);
        output.push(path.relative(root, target).split(path.sep).join("/"));
      }
    }
  }
  await visit(root);
  return output;
}

function htmlValue(html, pattern, label, route) {
  const match = html.match(pattern);
  invariant(match, `Missing ${label} in ${route}`);
  return match[1];
}

async function verifyLocalizedPage({ root, route, language, sitemap, titles }) {
  const pagePath = path.join(root, ...route.split("/"));
  await regularFile(pagePath);
  const html = await fs.readFile(pagePath, "utf8");
  invariant(html.includes(`<html lang="${language === "zh" ? "zh-Hant" : "en"}">`), `Wrong or missing HTML language in ${route}`);
  invariant(html.includes('<meta name="robots" content="index,follow" />'), `Wrong robots state in ${route}`);
  invariant(html.includes(`<link rel="canonical" href="${PUBLIC_ORIGIN}/${route}" />`), `Wrong or missing canonical in ${route}`);
  for (const alternate of EXPECTED_LANGUAGES) invariant(html.includes(`hreflang="${alternate === "zh" ? "zh-Hant" : "en"}"`), `Missing ${alternate} hreflang in ${route}`);
  invariant(html.includes('rel="alternate" type="text/markdown"'), `Missing Markdown alternate in ${route}`);
  const markdownRoute = route.replace(/index\.html$/u, "index.md");
  await regularFile(path.join(root, ...markdownRoute.split("/")));
  invariant(sitemap.includes(`${PUBLIC_ORIGIN}/${route}`), `Sitemap is missing ${route}`);
  const title = htmlValue(html, /<title>([^<]+)<\/title>/u, "title", route);
  invariant(!titles.has(title), `Duplicate localized title: ${title}`);
  titles.add(title);
  invariant((html.match(/<h1\b/gu) || []).length === 1, `Page must contain exactly one H1: ${route}`);
  const description = htmlValue(html, /<meta name="description" content="([^"]+)"/u, "description", route);
  invariant(description.trim(), `Empty description in ${route}`);
  invariant(html.includes(`<meta property="og:url" content="${PUBLIC_ORIGIN}/${route}" />`), `Wrong or missing Open Graph URL in ${route}`);
  invariant(html.includes(`<meta property="og:image" content="${PUBLIC_ORIGIN}/assets/oysterun-social-preview.png" />`), `Wrong or missing Open Graph image in ${route}`);
  invariant(html.includes('<meta name="twitter:card" content="summary_large_image" />'), `Wrong or missing Twitter card in ${route}`);
  invariant(!/(?:posthog|phc_[A-Za-z0-9]+|us\.i\.posthog\.com|sendBeacon)/iu.test(html), `Forbidden legacy analytics or sendBeacon found in ${route}`);
  if (/\/v1\/telemetry\/site-event/u.test(html)) invariant(route === "en/index.html" || route === "zh/index.html", `Site telemetry escaped Home: ${route}`);
  return html;
}

async function verifyRenderedArticleFiles({ article, outputRoot, manifestPath }) {
  const records = article.files || [...(article.pages || []), ...(article.assets || [])];
  invariant(Array.isArray(records) && records.length > 0, `Generated article has no files in ${manifestPath}: ${article.slug}`);
  for (const record of records) {
    const relative = safeRelative(record.path, `Generated file path for ${article.slug}`);
    await verifyHash(path.join(outputRoot, article.slug, ...relative.split("/")), record.sha256 || record.output_sha256, `Generated file for ${article.slug}`);
  }
}

async function verifyPublishedCollection({ root, folder, schema, indexes = true }) {
  const outputRoot = path.join(root, folder);
  const manifestPath = path.join(outputRoot, "generated_manifest.json");
  const manifest = await readJson(manifestPath);
  invariant(manifest.schema === schema, `Unexpected published manifest schema: ${manifestPath}`);
  invariant(Array.isArray(manifest.generated_articles), `generated_articles must be an array: ${manifestPath}`);
  invariant(Array.isArray(manifest.generated_slugs), `generated_slugs must be an array: ${manifestPath}`);
  invariant((manifest.projection_slugs || []).length === 0, `Production manifest cannot contain projection slugs: ${manifestPath}`);
  invariant(JSON.stringify(manifest.generated_slugs) === JSON.stringify(manifest.generated_articles.map((article) => article.slug)), `Published slug/article inventory mismatch: ${manifestPath}`);
  invariant(Array.isArray(manifest.generated_indexes), `generated_indexes must be an array: ${manifestPath}`);
  invariant(indexes ? manifest.generated_indexes.length === 2 : manifest.generated_indexes.length === 0, `Localized index policy differs: ${manifestPath}`);
  if (indexes) await verifyHash(path.join(outputRoot, "index.html"), manifest.generated_index?.sha256, `Neutral ${folder} locale entry`);
  else invariant(manifest.generated_index === null, `Neutral index must be omitted: ${manifestPath}`);
  for (const index of manifest.generated_indexes) {
    invariant(EXPECTED_LANGUAGES.includes(index.language) && index.path === `${index.language}/index.html`, `Invalid localized index record: ${manifestPath}`);
    await verifyHash(path.join(outputRoot, ...index.path.split("/")), index.sha256, `Localized ${folder} index`);
  }
  const routes = [];
  for (const article of manifest.generated_articles) {
    invariant(JSON.stringify(article.languages) === JSON.stringify(EXPECTED_LANGUAGES), `Published ${folder} article ${article.slug} must contain exactly en and zh`);
    await verifyRenderedArticleFiles({ article, outputRoot, manifestPath });
    routes.push(...EXPECTED_LANGUAGES.map((language) => `${folder}/${article.slug}/${language}/index.html`));
  }
  return { manifest, routes };
}

function exactOneH1(markdown, label) {
  invariant(markdown.split("\n").filter((line) => /^#\s/u.test(line)).length === 1, `${label} must contain exactly one H1`);
}

export async function verifyStaticSiteRelease({ siteRoot, repoRoot = DEFAULT_REPO_ROOT, requireMacosDmg = false }) {
  const root = path.resolve(siteRoot);
  const downloadManifest = await readDownloadArtifactsManifest({ repoRoot });
  const expectedMacosDmgRelPath = downloadManifest.macos_dmg.public_path.replace(/^\//u, "");
  for (const relative of ["assets/site.css", "assets/oysterun_logo_v5.PNG", "assets/oysterun-social-preview.png", "install.sh", "download/index.html", "download/zh/index.html", "404/en/index.html", "404/zh/index.html", "blog/index.html", "blog/generated_manifest.json", "guides/generated_manifest.json", "docs/search-index.json", "llms.txt", "docs/llms.txt", "sitemap.xml", "robots.txt"]) await regularFile(path.join(root, ...relative.split("/")));
  const socialPreview = imageSize(await fs.readFile(path.join(root, "assets", "oysterun-social-preview.png")));
  invariant(socialPreview.width === 1200 && socialPreview.height === 630 && socialPreview.type === "png", "Social preview must be a 1200x630 PNG");

  const files = await listFiles(root);
  const fileSet = new Set(files);
  invariant(!files.some((file) => file.includes("/tutorial/")), "Static release contains a legacy Tutorial path");
  invariant(!files.some((file) => file.startsWith("content/")), "Static release contains draft/private content output");
  invariant(!files.some((file) => /(?:^|\/)(?:prompts?|evidence|credentials?|secrets?|sessions?)(?:\/|$)/iu.test(file)), "Static release contains a private-path class");
  for (const file of files.filter((item) => /\.(?:html|md|txt|xml|json)$/u.test(item))) {
    const text = await fs.readFile(path.join(root, ...file.split("/")), "utf8");
    invariant(!text.includes("/tutorial/"), `Static release emits a Tutorial route in ${file}`);
    invariant(!/(?:posthog|phc_[A-Za-z0-9]+|us\.i\.posthog\.com)/iu.test(text), `Static release contains forbidden legacy analytics string in ${file}`);
    invariant(!SECRET_PATTERNS.some((pattern) => pattern.test(text)), `Static release contains a secret-like value in ${file}`);
  }
  const stagedMacosDmgPath = path.join(root, ...expectedMacosDmgRelPath.split("/"));
  const macosDmgPresent = fileSet.has(expectedMacosDmgRelPath);
  if (requireMacosDmg || macosDmgPresent) {
    await verifyMacosDmgFile({ filePath: stagedMacosDmgPath, manifest: downloadManifest, label: "Staged macOS DMG" });
  }
  for (const file of files.filter((item) => item.endsWith(".html"))) {
    const html = await fs.readFile(path.join(root, ...file.split("/")), "utf8");
    for (const match of html.matchAll(/\bhref="([^"]+)"/gu)) {
      const href = match[1];
      if (/^(?:#|mailto:|tel:|javascript:)/u.test(href)) continue;
      let pathname;
      if (/^https?:\/\//u.test(href)) {
        const url = new URL(href);
        if (url.origin !== PUBLIC_ORIGIN) continue;
        pathname = url.pathname;
      } else pathname = new URL(href, `${PUBLIC_ORIGIN}/${file}`).pathname;
      let target = pathname.replace(/^\//u, "");
      if (!target || target.endsWith("/")) target += "index.html";
      if (!requireMacosDmg && target === expectedMacosDmgRelPath) continue;
      invariant(fileSet.has(target), `Built internal link target is missing: ${file} -> ${href}`);
    }
  }

  const downloadChecks = [
    {
      relPath: "download/index.html",
      expectedLang: "en",
      peerHref: 'href="/download/zh/"',
      requiredText: "Download Oysterun",
      requiredMacLabel: "Apple Silicon · macOS 13+",
      forbiddenText: "請依裝置選擇安裝方式"
    },
    {
      relPath: "download/zh/index.html",
      expectedLang: "zh-Hant",
      peerHref: 'href="/download/"',
      requiredText: "下載 Oysterun",
      requiredMacLabel: "Apple Silicon · macOS 13 以上",
      forbiddenText: "Choose your device below to install Oysterun Host"
    }
  ];
  for (const check of downloadChecks) {
    const html = await fs.readFile(path.join(root, ...check.relPath.split("/")), "utf8");
    assertNoForbiddenDownloadStrings(html, check.relPath);
    invariant(html.includes(`<html lang="${check.expectedLang}">`), `Wrong or missing HTML language in ${check.relPath}`);
    invariant(html.includes(check.peerHref), `${check.relPath} is missing language switcher link ${check.peerHref}`);
    invariant(html.includes(check.requiredText), `${check.relPath} is missing localized heading/copy (${check.requiredText})`);
    invariant(html.includes(check.requiredMacLabel), `${check.relPath} Mac DMG primary button is missing explicit Apple Silicon · macOS 13+ label`);
    invariant(html.includes('id="dl-link-intel-terminal"') && html.includes('href="#dl-card-linux"'), `${check.relPath} is missing parallel Intel Mac Terminal installer entry`);
    invariant(html.includes('id="dl-copy-status"'), `${check.relPath} is missing copy-command failure notice container`);
    invariant(!html.includes(check.forbiddenText), `${check.relPath} contains mixed/wrong-language copy (${check.forbiddenText})`);
    invariant(!html.includes("window.location.assign(config.appStoreUrl)"), `${check.relPath} must not auto-redirect iOS to App Store`);
    invariant(!html.includes("dl-cancel-redirect-btn") && !html.includes("data-ios-redirect-scheduled"), `${check.relPath} must not include obsolete iOS auto-redirect countdown/cancel controls`);
    invariant(!html.includes("stayOnPage") && !html.includes("已主動選擇留在下載頁") && !html.includes("stay on this download page"), `${check.relPath} must not include obsolete stay=1 auto-redirect copy or preservation logic`);
    invariant(html.includes(downloadManifest.app_store_url), `${check.relPath} is missing canonical App Store URL`);
    invariant(html.includes(downloadManifest.macos_dmg.public_path), `${check.relPath} is missing versioned macOS DMG path`);
    invariant(html.includes(downloadManifest.macos_dmg.sha256), `${check.relPath} is missing macOS DMG SHA-256`);
    invariant(html.includes(downloadManifest.terminal_installer.path), `${check.relPath} is missing /install.sh link`);
    invariant((html.match(/<h1\b/gu) || []).length === 1, `${check.relPath} must contain exactly one H1`);
  }

  const blog = await verifyPublishedCollection({ root, folder: "blog", schema: "oysterun.static_blog_manifest.v3" });
  const docs = await verifyPublishedCollection({ root, folder: "guides", schema: "oysterun.static_docs_manifest.v1", indexes: false });
  const sitemap = await fs.readFile(path.join(root, "sitemap.xml"), "utf8");
  invariant(sitemap.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), "Sitemap must be XML");
  invariant(!sitemap.includes("/tutorial/"), "Sitemap contains a legacy Tutorial route");
  invariant(await fs.readFile(path.join(root, "robots.txt"), "utf8") === `User-agent: *\nAllow: /\nSitemap: ${PUBLIC_ORIGIN}/sitemap.xml\n`, "robots.txt is not the exact wildcard allow policy with canonical sitemap");
  for (const map of ["llms.txt", "docs/llms.txt"]) {
    const text = await fs.readFile(path.join(root, ...map.split("/")), "utf8");
    exactOneH1(text, map);
    invariant(!text.includes("/tutorial/"), `${map} contains legacy Tutorial output`);
  }
  const search = await readJson(path.join(root, "docs", "search-index.json"));
  invariant(search.schema === "oysterun.docs_search.v1" && search.entries.length >= 16, "Docs search index is incomplete");
  invariant(search.entries.every((entry) => /^(?:\/docs\/|\/(?:getting-started|guides|tutorials|reference)\/)/u.test(entry.route) && !entry.route.includes("/tutorial/")), "Docs search contains an unsupported route");
  for (const language of EXPECTED_LANGUAGES) {
    const errorRoute = `404/${language}/index.html`;
    const html = await fs.readFile(path.join(root, ...errorRoute.split("/")), "utf8");
    invariant(html.includes(`<html lang="${language === "zh" ? "zh-Hant" : "en"}">`), `Wrong localized 404 language: ${errorRoute}`);
    invariant(html.includes('<meta name="robots" content="noindex,nofollow" />'), `Localized 404 must be noindex: ${errorRoute}`);
    invariant((html.match(/<h1\b/gu) || []).length === 1, `Localized 404 must have one H1: ${errorRoute}`);
    invariant(!sitemap.includes(`${PUBLIC_ORIGIN}/${errorRoute}`), `Sitemap must exclude localized 404: ${errorRoute}`);
  }

  const localizedRoutes = [
    ...["en", "zh"].flatMap((language) => [`${language}/index.html`, `getting-started/how-oysterun-works/${language}/index.html`, `getting-started/${language}/index.html`, `blog/${language}/index.html`, `faq/${language}/index.html`, `privacy/${language}/index.html`, `account-deletion/${language}/index.html`, `report-abuse/${language}/index.html`]),
    ...docs.routes,
    ...blog.routes,
    ...["en", "zh"].flatMap((language) => [
      `guides/${language}/index.html`, `tutorials/${language}/index.html`,
      `guides/get-to-know-oysterun-screen/${language}/index.html`,
      `getting-started/install/${language}/index.html`,
      `guides/change-host-name-and-default-folder/${language}/index.html`,
      `guides/set-default-models/${language}/index.html`,
      `guides/connect-phone-again/${language}/index.html`,
      `guides/check-connection/${language}/index.html`,
      `guides/managed-relay-usage/${language}/index.html`,
      `guides/self-hosted-https-domain/${language}/index.html`,
      `guides/usage-dashboard/${language}/index.html`,
      `guides/turn-usage-statistics-on-or-off/${language}/index.html`,
      `guides/update-and-restart/${language}/index.html`,
      `guides/restart-host/${language}/index.html`,
      `guides/reopen-sessions-after-restart/${language}/index.html`,
      `guides/find-and-reference-a-message/${language}/index.html`,
      `guides/schedule-a-daily-mail-report/${language}/index.html`,
      `guides/telegram-family-trip/${language}/index.html`,
      `guides/change-password-and-sign-out/${language}/index.html`,
      `guides/report-a-bug/${language}/index.html`
    ])
  ].sort();
  invariant(localizedRoutes.length === 70, `Unexpected localized page count: ${localizedRoutes.length}`);
  invariant(new Set(localizedRoutes).size === localizedRoutes.length, "Duplicate localized release route");
  const titles = new Set();
  for (const route of localizedRoutes) {
    const segments = route.split("/");
    const language = segments.at(-2);
    await verifyLocalizedPage({ root, route, language, sitemap, titles });
  }
  const rootEntry = await fs.readFile(path.join(root, "index.html"), "utf8");
  invariant(rootEntry.includes('<meta property="og:url" content="https://oysterun.com/" />'), "Root entry Open Graph URL is missing");
  invariant(rootEntry.includes('<meta property="og:image" content="https://oysterun.com/assets/oysterun-social-preview.png" />'), "Root entry Open Graph image is missing");
  const expectedAnalyticsEvents = ["install_cta_click", "outbound_click", "page_view", "section_view"];
  for (const language of EXPECTED_LANGUAGES) {
    const home = await fs.readFile(path.join(root, language, "index.html"), "utf8");
    const events = [...new Set([...home.matchAll(/sendEvent\("([a-z_]+)"/gu)].map((match) => match[1]))].sort();
    invariant(JSON.stringify(events) === JSON.stringify(expectedAnalyticsEvents), `Home analytics event family differs for ${language}`);
    invariant(home.includes("https://api.oysterun.com/v1/telemetry/site-event?oysterun_stage=prod"), `Home analytics first-party endpoint missing for ${language}`);
    invariant(/keepalive:\s*true/u.test(home) && /credentials:\s*"omit"/u.test(home) && /referrerPolicy:\s*"no-referrer"/u.test(home) && /redirect:\s*"error"/u.test(home), `Home analytics fetch privacy settings differ for ${language}`);
    invariant(!/sendBeacon/u.test(home), `Home analytics must never use sendBeacon for ${language}`);
    invariant(/requestedValues\.includes\("off"\)/u.test(home) && /navigator\.doNotTrack === "1"/u.test(home), `Home analytics opt-out differs for ${language}`);
  }
  const markdownFiles = files.filter((file) => file.endsWith("/index.md"));
  invariant(markdownFiles.length === localizedRoutes.length, "Localized HTML/Markdown inventory differs");
  for (const file of markdownFiles) exactOneH1(await fs.readFile(path.join(root, ...file.split("/")), "utf8"), file);

  return {
    schema: "oysterun.static_site_release_verification.v3",
    site_root: root,
    published_requires_exact_languages: EXPECTED_LANGUAGES,
    published: { blog_articles: blog.manifest.generated_articles.length, docs_articles: docs.manifest.generated_articles.length },
    published_page_pairs: localizedRoutes.length / 2,
    verified_routes: localizedRoutes,
    download_route: "/download/index.html",
    download_routes: ["/download/index.html", "/download/zh/index.html"],
    macos_dmg: {
      public_path: downloadManifest.macos_dmg.public_path,
      filename: downloadManifest.macos_dmg.filename,
      expected_sha256: downloadManifest.macos_dmg.sha256,
      expected_size_bytes: downloadManifest.macos_dmg.size_bytes,
      source_commit: downloadManifest.macos_dmg.source_commit,
      staged: macosDmgPresent,
      verified: requireMacosDmg || macosDmgPresent
    },
    markdown_pages: markdownFiles.length,
    search_entries: search.entries.length,
    tutorial_routes: 0,
    drafts_emitted: 0
  };
}

function parseArgs(argv) {
  const options = { requireMacosDmg: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--site-root") {
      if (index + 1 >= argv.length || !argv[index + 1] || argv[index + 1].startsWith("--")) {
        throw new Error("--site-root requires a directory path");
      }
      options.siteRoot = argv[++index];
    } else if (arg === "--repo-root") {
      if (index + 1 >= argv.length || !argv[index + 1] || argv[index + 1].startsWith("--")) {
        throw new Error("--repo-root requires a directory path");
      }
      options.repoRoot = argv[++index];
    } else if (arg === "--require-macos-dmg") {
      options.requireMacosDmg = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!options.siteRoot) {
    throw new Error("Usage: verify_static_site_release.mjs --site-root <static-site-root> [--repo-root <dir>] [--require-macos-dmg]");
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  console.log(JSON.stringify(await verifyStaticSiteRelease(options), null, 2));
}

if (process.argv[1] === SCRIPT_PATH) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
