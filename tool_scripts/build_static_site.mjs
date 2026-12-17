#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as buildBlog } from "./build_static_site_blog.mjs";
import { build as buildTutorials } from "./build_static_site_tutorials.mjs";
import {
  buildShellPages,
  DEFAULT_REPO_ROOT,
  DEFAULT_SITE_ROOT,
  listBundles
} from "./static_site_content_v2.mjs";
import {
  buildPublishedPageInventory,
  readP132PublicSiteContract,
  writeDiscoveryArtifacts
} from "./static_site_p132.mjs";
import { buildMarkdownPages, mergeMarkdownDiscovery } from "./static_site_markdown.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

async function validateCrossCollectionIdentity(repoRoot) {
  const sourceRoot = path.join(repoRoot, "static", "site_source", "content");
  const all = [];
  for (const [contentType, sourceName, outputName] of [
    ["blog", "blog", "blog"],
    ["tutorial", "tutorials", "docs"]
  ]) {
    for (const [state, stateFolder] of [["draft", "drafts"], ["published", "published"]]) {
      all.push(...await listBundles({
        sourceRoot: path.join(sourceRoot, sourceName, stateFolder),
        contentType,
        state,
        outputName
      }));
    }
  }
  const slugs = new Map();
  const contentIds = new Map();
  for (const bundle of all) {
    if (slugs.has(bundle.slug) && slugs.get(bundle.slug) !== bundle.contentType) {
      throw new Error(`Cross-collection slug collision: ${bundle.slug}`);
    }
    if (contentIds.has(bundle.contentId) && contentIds.get(bundle.contentId) !== `${bundle.contentType}:${bundle.slug}`) {
      throw new Error(`Cross-collection content_id collision: ${bundle.contentId}`);
    }
    slugs.set(bundle.slug, bundle.contentType);
    contentIds.set(bundle.contentId, `${bundle.contentType}:${bundle.slug}`);
  }
}

function escapeAttribute(value) {
  return String(value).replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;");
}

// Owner 2026-11-24 (site map option A): moved pages keep their old URLs as
// noindex redirect pages (canonical + meta refresh), outside the sitemap and search.
export function redirectMap(contract) {
  const map = [["/docs/index.html", "/guides/en/index.html"]];
  for (const locale of ["en", "zh"]) {
    // Owner 2026-12-13 (Option A): retired unused root-level ad short URLs (/bed, /find, /report, /mom and /en/*).
    // Keep legacy *-full guide redirects so any old direct guide links still land on their consolidated pages.
    for (const slug of ["find-and-reference-a-message", "schedule-a-daily-mail-report", "telegram-family-trip"]) {
      map.push([`/guides/${slug}-full/${locale}/index.html`, `/guides/${slug}/${locale}/index.html`]);
    }
    map.push(
      [`/guides/by-screen/${locale}/index.html`, `/guides/${locale}/index.html`],
      [`/guides/continue-from-phone/${locale}/index.html`, `/guides/connect-phone-again/${locale}/index.html`],
      [`/guides/continue-from-phone-full/${locale}/index.html`, `/guides/connect-phone-again/${locale}/index.html`],
      [`/guides/send-images-and-media/${locale}/index.html`, `/guides/${locale}/index.html`],
      [`/docs/send-images-and-media/${locale}/index.html`, `/guides/${locale}/index.html`],
      [`/guides/recover-from-a-host-runtime-error/${locale}/index.html`, `/guides/${locale}/index.html`],
      [`/docs/recover-from-a-host-runtime-error/${locale}/index.html`, `/guides/${locale}/index.html`],
      [`/overview/${locale}/index.html`, `/getting-started/how-oysterun-works/${locale}/index.html`],
      [`/guides/set-up-oysterun/${locale}/index.html`, `/getting-started/install/${locale}/index.html`],
      [`/docs/${locale}/index.html`, `/guides/${locale}/index.html`],
      [`/docs/understand-agent-activity/${locale}/index.html`, `/guides/${locale}/index.html`],
      ...contract.docs.documents.map((document) => [`/docs/${document.slug}/${locale}/index.html`, `/guides/${document.slug}/${locale}/index.html`])
    );
  }
  map.push(["/overview/index.html", "/getting-started/how-oysterun-works/en/index.html"]);
  map.push(["/login/index.html", "https://api.oysterun.com/account/status"]);
  return map;
}

async function writeRedirectPages({ siteRoot, contract }) {
  const origin = contract.site.public_origin;
  const map = redirectMap(contract);
  for (const [from, to] of map) {
    const target = path.join(siteRoot, ...from.slice(1).split("/"));
    const isAbsolute = /^https?:\/\//u.test(to);
    const canonicalHref = isAbsolute ? to : origin + to;
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Oysterun</title>
<meta name="robots" content="noindex" />
<link rel="canonical" href="${escapeAttribute(canonicalHref)}" />
<meta http-equiv="refresh" content="0; url=${escapeAttribute(to)}" />
<script>location.replace(${JSON.stringify(to)}${isAbsolute ? "" : " + location.hash"});</script>
</head>
<body><p><a href="${escapeAttribute(to)}">${escapeAttribute(to)}</a></p></body>
</html>
`;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, html);
  }
  return map.length;
}

export async function build({ repoRoot = DEFAULT_REPO_ROOT, siteRoot = DEFAULT_SITE_ROOT } = {}) {
  await validateCrossCollectionIdentity(repoRoot);
  const contract = await readP132PublicSiteContract({ repoRoot });
  for (const relative of ["assets", "content", "tutorial", "404", "docs", "guides", "tutorials", "reference", "blog", "en", "zh", "overview", "getting-started", "faq", "privacy", "account-deletion", "report-abuse", "login", "bed", "find", "report", "mom", "index.html", "llms.txt", "sitemap.xml", "robots.txt"]) {
    await fs.rm(path.join(siteRoot, ...relative.split("/")), { recursive: true, force: true });
  }
  const assetsTarget = path.join(siteRoot, "assets");
  await fs.mkdir(assetsTarget, { recursive: true });
  await fs.copyFile(path.join(repoRoot, "static", "site_source", "assets", "site.css"), path.join(assetsTarget, "site.css"));
  await fs.copyFile(path.join(repoRoot, "static", "oysterun_logo_v5.PNG"), path.join(assetsTarget, "oysterun_logo_v5.PNG"));
  const shell = await buildShellPages({ repoRoot, siteRoot, siteContract: contract });
  const homeMediaSource = path.join(repoRoot, "static", "site_source", "pages", "home", "media");
  const homeMediaTarget = path.join(siteRoot, "assets", "home");
  await fs.rm(homeMediaTarget, { recursive: true, force: true });
  await fs.cp(homeMediaSource, homeMediaTarget, { recursive: true });
  const docs = await buildTutorials({
    sourceRoot: path.join(repoRoot, "static", "site_source", "content", "tutorials", "published"),
    outputRoot: path.join(siteRoot, "guides"),
    siteContract: contract,
    repoRoot
  });
  const blog = await buildBlog({
    sourceRoot: path.join(repoRoot, "static", "site_source", "content", "blog", "published"),
    outputRoot: path.join(siteRoot, "blog"),
    siteContract: contract,
    repoRoot
  });
  const pages = await buildPublishedPageInventory(contract);
  const discovery = await writeDiscoveryArtifacts({ contract, pages, siteRoot: path.resolve(siteRoot) });
  const markdown = await buildMarkdownPages({ repoRoot, siteRoot, siteContract: contract });
  await mergeMarkdownDiscovery({ siteRoot, siteContract: contract, result: markdown });
  const redirects = await writeRedirectPages({ siteRoot, contract });
  const installerSource = path.join(repoRoot, "static", "site_source", "downloads", "install.sh");
  const installerTarget = path.join(siteRoot, "install.sh");
  await fs.copyFile(installerSource, installerTarget);
  await fs.chmod(installerTarget, 0o755);
  const socialPreviewTarget = path.join(siteRoot, "assets", "oysterun-social-preview.png");
  await fs.mkdir(path.dirname(socialPreviewTarget), { recursive: true });
  await fs.copyFile(path.join(repoRoot, "static", "oysterun-social-preview.png"), socialPreviewTarget);
  return { shell, docs, blog, markdown, discovery, redirects };
}

if (process.argv[1] === SCRIPT_PATH) {
  build().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
