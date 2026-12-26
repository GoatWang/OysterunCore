#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildVideoLibrary } from "./static_site_video_library.mjs";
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
import { writeDownloadPage } from "./static_site_download.mjs";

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

export async function copyTrackedStaticSiteAssets({ repoRoot = DEFAULT_REPO_ROOT, assetsTarget }) {
  await fs.rm(assetsTarget, { recursive: true, force: true });
  await fs.mkdir(assetsTarget, { recursive: true });
  await fs.copyFile(path.join(repoRoot, "static", "site_source", "assets", "site.css"), path.join(assetsTarget, "site.css"));
  await fs.copyFile(path.join(repoRoot, "static", "oysterun_logo_v5.PNG"), path.join(assetsTarget, "oysterun_logo_v5.PNG"));
  await fs.copyFile(path.join(repoRoot, "static", "oysterun-social-preview.png"), path.join(assetsTarget, "oysterun-social-preview.png"));
  const homeMediaSource = path.join(repoRoot, "static", "site_source", "pages", "home", "media");
  const homeMediaTarget = path.join(assetsTarget, "home");
  await fs.cp(homeMediaSource, homeMediaTarget, { recursive: true });
}

function assertSafeSiteRoot(repoRoot, siteRoot) {
  const resolvedRepo = path.resolve(repoRoot);
  const resolvedSite = path.resolve(siteRoot);
  if (!resolvedSite || resolvedSite === path.parse(resolvedSite).root) {
    throw new Error(`Refusing to wipe filesystem root as siteRoot: ${resolvedSite}`);
  }
  if (resolvedSite === resolvedRepo || resolvedRepo.startsWith(`${resolvedSite}${path.sep}`)) {
    throw new Error(`Refusing to wipe repoRoot or its ancestor as siteRoot: ${resolvedSite}`);
  }
  return resolvedSite;
}

export async function build({
  repoRoot = DEFAULT_REPO_ROOT,
  siteRoot = DEFAULT_SITE_ROOT,
  macosDmgPath = process.env.OYSTERUN_SITE_MACOS_DMG_PATH || ""
} = {}) {
  await validateCrossCollectionIdentity(repoRoot);
  const contract = await readP132PublicSiteContract({ repoRoot });
  const resolvedSiteRoot = assertSafeSiteRoot(repoRoot, siteRoot);
  // P840 R2: wipe the entire output root so no stale/untracked stray files can survive into the build.
  await fs.rm(resolvedSiteRoot, { recursive: true, force: true });
  await fs.mkdir(resolvedSiteRoot, { recursive: true });
  const assetsTarget = path.join(resolvedSiteRoot, "assets");
  await copyTrackedStaticSiteAssets({ repoRoot, assetsTarget });
  const shell = await buildShellPages({ repoRoot, siteRoot: resolvedSiteRoot, siteContract: contract });
  const docs = await buildTutorials({
    sourceRoot: path.join(repoRoot, "static", "site_source", "content", "tutorials", "published"),
    outputRoot: path.join(resolvedSiteRoot, "guides"),
    siteContract: contract,
    repoRoot
  });
  const blog = await buildBlog({
    sourceRoot: path.join(repoRoot, "static", "site_source", "content", "blog", "published"),
    outputRoot: path.join(resolvedSiteRoot, "blog"),
    siteContract: contract,
    repoRoot
  });
  const pages = await buildPublishedPageInventory(contract);
  const discovery = await writeDiscoveryArtifacts({ contract, pages, siteRoot: resolvedSiteRoot });
  const markdown = await buildMarkdownPages({ repoRoot, siteRoot: resolvedSiteRoot, siteContract: contract });
  await mergeMarkdownDiscovery({ siteRoot: resolvedSiteRoot, siteContract: contract, result: markdown });
  const redirects = await writeRedirectPages({ siteRoot: resolvedSiteRoot, contract });
  // Keep this unlisted inventory outside all generated discovery surfaces.
  await buildVideoLibrary(repoRoot, resolvedSiteRoot);
  const installerSource = path.join(repoRoot, "static", "site_source", "downloads", "install.sh");
  const installerTarget = path.join(resolvedSiteRoot, "install.sh");
  await fs.copyFile(installerSource, installerTarget);
  await fs.chmod(installerTarget, 0o755);
  const download = await writeDownloadPage({
    repoRoot,
    siteRoot: resolvedSiteRoot,
    hostInstallManifest: contract.install,
    publicOrigin: contract.site.public_origin,
    macosDmgPath
  });
  return { shell, docs, blog, markdown, discovery, redirects, download };
}

function parseArgs(argv) {
  const options = {};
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
    } else if (arg === "--macos-dmg") {
      if (index + 1 >= argv.length || !argv[index + 1] || argv[index + 1].startsWith("--")) {
        throw new Error("--macos-dmg requires a file path");
      }
      options.macosDmgPath = argv[++index];
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

if (process.argv[1] === SCRIPT_PATH) {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: node tool_scripts/build_static_site.mjs [--site-root <dir>] [--repo-root <dir>] [--macos-dmg <file>]");
  } else {
    build(options).catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  }
}
