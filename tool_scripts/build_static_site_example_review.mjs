#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_REPO_ROOT,
  buildCollection,
  buildShellPages,
  escapeHtml,
  fileManifest,
  renderShellDocument,
  sha256Bytes,
  shellSourceFingerprint,
  validateBundle
} from "./static_site_content_v2.mjs";
import { copyTrackedStaticSiteAssets } from "./build_static_site.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_OUTPUT = path.join(DEFAULT_REPO_ROOT, "dist", "static-site-example-review");
const DEFAULT_PREFIX = "/sites/oysterundiscussion/p079-static-site-review";

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (["--output", "--base-prefix"].includes(arg)) options[arg.slice(2).replace("-", "_")] = argv[++index];
    else if (arg === "--help") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function landing(basePrefix, blog, tutorial) {
  const card = (label, bundle, route, summary) => `<article class="content-card">
          <a class="content-card-cover" href="${escapeHtml(`${basePrefix}${route}`)}"><img src="${escapeHtml(`${basePrefix}${route.replace("/index.html", `/${bundle.slug}/${bundle.cover.path}`)}`)}" width="${bundle.cover.width}" height="${bundle.cover.height}" alt="${escapeHtml(bundle.languages.get("en").coverAlt)}" /></a>
          <p class="content-card-meta"><span>${escapeHtml(label)}</span><span>Draft projection</span></p>
          <h2><a href="${escapeHtml(`${basePrefix}${route}`)}">${escapeHtml(label)} example</a></h2>
          <p>${escapeHtml(summary)}</p>
          <div class="content-card-language-links"><a href="${escapeHtml(`${basePrefix}${route}`)}">Open ${escapeHtml(label)} tab</a></div>
        </article>`;
  const main = `<main id="main-content" class="collection-page shared-gutter">
        <section class="collection-hero"><p class="eyebrow">P079 Owner review</p><h1>Shared shell, two content types.</h1><p class="lead">Both executable examples were validated and rendered by the production V2 interface. They remain unchanged drafts projected only for this noindex review.</p></section>
        <section class="content-card-grid" aria-label="P079 example tabs">
          ${card("Blog", blog, "/blog/index.html", "Semantic SVG plus a Canvas chart isolated in a renderer-owned sandbox.")}
          ${card("Tutorial", tutorial, "/tutorial/index.html", "Ordered instructions rendered with Tutorial-specific collection and sequence semantics.")}
        </section>
      </main>`;
  return renderShellDocument({
    title: "P079 Blog and Tutorial example review",
    description: "Owner-only review of Oysterun V2 shared shell examples.",
    robots: "noindex,nofollow",
    language: "en",
    mainHtml: main,
    basePrefix
  });
}

export async function buildExampleReview({
  repoRoot = DEFAULT_REPO_ROOT,
  output = DEFAULT_OUTPUT,
  base_prefix: basePrefix = DEFAULT_PREFIX
} = {}) {
  const outputRoot = path.resolve(output);
  const examples = path.join(repoRoot, "tool_scripts", "fixtures", "static_site_content_v2");
  const blog = await validateBundle({ sourceDir: path.join(examples, "blog"), contentType: "blog", state: "draft" });
  const tutorial = await validateBundle({ sourceDir: path.join(examples, "tutorial"), contentType: "tutorial", state: "draft" });
  const shellSha256 = await shellSourceFingerprint(repoRoot);
  await fs.rm(outputRoot, { recursive: true, force: true });
  await fs.mkdir(outputRoot, { recursive: true });
  await copyTrackedStaticSiteAssets({ repoRoot, assetsTarget: path.join(outputRoot, "assets") });
  await buildShellPages({ repoRoot, siteRoot: outputRoot, basePrefix, robots: "noindex,nofollow" });
  const blogBuild = await buildCollection({
    sourceRoot: path.join(repoRoot, "static", "site_source", "content", "blog", "published"),
    outputRoot: path.join(outputRoot, "blog"),
    contentType: "blog",
    outputName: "blog",
    robots: "noindex,nofollow",
    basePrefix,
    projectionBundles: [blog],
    projectionSlugs: new Set([blog.slug]),
    shellSha256
  });
  const tutorialBuild = await buildCollection({
    sourceRoot: path.join(repoRoot, "static", "site_source", "content", "tutorials", "published"),
    outputRoot: path.join(outputRoot, "tutorial"),
    contentType: "tutorial",
    outputName: "tutorial",
    robots: "noindex,nofollow",
    basePrefix,
    projectionBundles: [tutorial],
    projectionSlugs: new Set([tutorial.slug]),
    shellSha256
  });
  await fs.writeFile(path.join(outputRoot, "index.html"), landing(basePrefix, blog, tutorial));
  const outputManifest = await fileManifest(outputRoot);
  const receipt = {
    schema: "oysterun.static_content_example_review_receipt.v2",
    phase: "P079",
    output: outputRoot,
    base_prefix: basePrefix,
    robots: "noindex,nofollow",
    shell_sha256: shellSha256,
    blog: { slug: blog.slug, content_sha256: blog.contentSha256, cover: blog.cover, generated_slugs: blogBuild.manifest.generated_slugs },
    tutorial: { slug: tutorial.slug, content_sha256: tutorial.contentSha256, cover: tutorial.cover, generated_slugs: tutorialBuild.manifest.generated_slugs },
    output_manifest_sha256: sha256Bytes(Buffer.from(JSON.stringify(outputManifest)))
  };
  await fs.writeFile(path.join(outputRoot, "review_receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Build the validator-backed P079 Blog/Tutorial example review site.\n\nUsage:\n  npm run site:examples:review [-- --output <exact-review-root> --base-prefix /review-path]");
    return;
  }
  console.log(JSON.stringify(await buildExampleReview(options), null, 2));
}

if (process.argv[1] === SCRIPT_PATH) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
