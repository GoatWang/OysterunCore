#!/usr/bin/env node
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_REPO_ROOT,
  PREVIEW_SCHEMA,
  SHELL_VERSION,
  buildCollection,
  buildShellPages,
  escapeHtml,
  fileManifest,
  inspectBundleIdentity,
  normalizeBasePrefix,
  renderBundleToOutput,
  renderShellDocument,
  sha256Bytes,
  shellContractFingerprint,
  shellSourceFingerprint,
  siteHref,
  validateBundle
} from "./static_site_content_v2.mjs";
import { copyTrackedStaticSiteAssets } from "./build_static_site.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_PREVIEW_ROOT = path.join(DEFAULT_REPO_ROOT, "dist", "static-site-preview");

function parseArgs(argv) {
  const options = { host: "127.0.0.1", port: 0, serve: true };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (["--bundle", "--host", "--port", "--output"].includes(arg)) options[arg.slice(2)] = argv[++index];
    else if (arg === "--base-prefix") options.basePrefix = argv[++index];
    else if (arg === "--no-serve") options.serve = false;
    else if (arg === "--help") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.port !== undefined) options.port = Number(options.port);
  return options;
}

function contentConfig(contentType) {
  return contentType === "blog"
    ? { sourceName: "blog", outputName: "blog", publicName: "blog" }
    : { sourceName: "tutorials", outputName: "docs", publicName: "docs" };
}

async function buildPublishedCollections({ repoRoot, siteRoot, basePrefix, projectionBundle = null, shellSha256 }) {
  const sourceBase = path.join(repoRoot, "static", "site_source", "content");
  const results = {};
  for (const contentType of ["blog", "tutorial"]) {
    const config = contentConfig(contentType);
    const candidate = projectionBundle?.contentType === contentType ? [projectionBundle] : [];
    const projectionSlugs = new Set(candidate.map((bundle) => bundle.slug));
    results[contentType] = await buildCollection({
      sourceRoot: path.join(sourceBase, config.sourceName, "published"),
      outputRoot: path.join(siteRoot, config.publicName),
      contentType,
      outputName: config.outputName,
      robots: projectionBundle ? "noindex,nofollow" : "noindex,nofollow",
      basePrefix,
      projectionBundles: candidate,
      projectionSlugs,
      shellSha256
    });
  }
  return results;
}

function reviewLanding(bundle, exactRoute, canonicalRoute, projectionRoutes, basePrefix) {
  const language = bundle.languages.has("en") ? "en" : [...bundle.languages.keys()][0];
  const main = `<main id="main-content" class="collection-page shared-gutter">
        <section class="collection-hero">
          <p class="eyebrow">P079 full-site review</p>
          <h1>${escapeHtml(bundle.slug)}</h1>
          <p class="lead">The source remains ${escapeHtml(bundle.status)}. Review exact draft exclusion separately from the noindex published/index projection.</p>
        </section>
        <section class="content-card-grid" aria-label="Review views">
          <article class="content-card"><div class="content-card-cover"></div><p class="content-card-meta"><span>Exact source state</span><span>No index mutation</span></p><h2><a href="${escapeHtml(exactRoute)}">Open exact draft article</a></h2><p>The candidate renders at its draft URL and must not appear in the canonical collection index.</p><div class="content-card-language-links"><a href="${escapeHtml(canonicalRoute)}">Check canonical index</a></div></article>
          <article class="content-card"><div class="content-card-cover"></div><p class="content-card-meta"><span>Review projection</span><span>noindex,nofollow</span></p><h2><a href="${escapeHtml(projectionRoutes.article)}">Open projected article</a></h2><p>The unchanged draft is projected as one collection card for cover and index review.</p><div class="content-card-language-links"><a href="${escapeHtml(projectionRoutes.index)}">Open projected index</a></div></article>
        </section>
      </main>`;
  return { language, html: renderShellDocument({
    title: `${bundle.slug} - P079 local review`,
    description: "Oysterun V2 exact-draft and published/index projection review.",
    robots: "noindex,nofollow",
    language,
    mainHtml: main,
    basePrefix
  }) };
}

const MIME = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".xml", "application/xml; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".wav", "audio/wav"]
]);

export async function startStaticServer(root, port) {
  const server = http.createServer(async (request, response) => {
    let requestedPath = "/";
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      requestedPath = url.pathname;
      let decoded = decodeURIComponent(url.pathname);
      if (decoded.endsWith("/")) decoded += "index.html";
      const relative = path.posix.normalize(decoded.replace(/^\/+/, ""));
      if (!relative || relative.startsWith("../") || relative.includes("\0")) throw new Error("unsafe path");
      const target = path.join(root, ...relative.split("/"));
      const resolved = path.resolve(target);
      if (!resolved.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error("path escape");
      const bytes = await fs.readFile(resolved);
      response.writeHead(200, {
        "content-type": MIME.get(path.extname(resolved).toLowerCase()) || "application/octet-stream",
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow"
      });
      response.end(bytes);
    } catch {
      const extension = path.posix.extname(requestedPath).toLowerCase();
      const pageRequest = !extension || extension === ".html";
      if (pageRequest) {
        const acceptLanguage = String(request.headers["accept-language"] || "").toLowerCase();
        const language = /(?:^|,)\s*zh(?:-|;|,|$)/u.test(acceptLanguage) ? "zh" : "en";
        try {
          const html = await fs.readFile(path.join(root, "404", language, "index.html"));
          response.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
          response.end(html);
          return;
        } catch {
          // A partial fixture may not contain the localized human error page.
        }
      }
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      response.end("Not found\n");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}

export async function preview({
  bundle: bundlePath,
  host = "127.0.0.1",
  port = 0,
  output = DEFAULT_PREVIEW_ROOT,
  repoRoot = DEFAULT_REPO_ROOT,
  basePrefix = "",
  serve = false
}) {
  if (!bundlePath) throw new Error("--bundle is required");
  if (host !== "127.0.0.1") throw new Error("Local preview may bind only to 127.0.0.1");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port must be an integer from 0 to 65535");
  const normalizedBasePrefix = normalizeBasePrefix(basePrefix);
  if (serve && normalizedBasePrefix) throw new Error("--base-prefix requires --no-serve");
  const sourceDir = path.resolve(bundlePath);
  const previewRoot = path.resolve(output);
  if (sourceDir === previewRoot || sourceDir.startsWith(`${previewRoot}${path.sep}`)) throw new Error("Candidate bundle cannot be inside the disposable preview output");
  const identity = await inspectBundleIdentity(sourceDir);
  if (identity.state !== "draft") throw new Error("Full-site candidate preview currently requires an unchanged draft bundle");
  const bundle = await validateBundle({
    sourceDir,
    contentType: identity.contentType,
    state: "draft",
    requireSlugDirectory: false
  });
  const shellSha256 = await shellSourceFingerprint(repoRoot);
  const config = contentConfig(bundle.contentType);
  await fs.rm(previewRoot, { recursive: true, force: true });
  await fs.mkdir(previewRoot, { recursive: true });
  await copyTrackedStaticSiteAssets({ repoRoot, assetsTarget: path.join(previewRoot, "assets") });
  await buildShellPages({ repoRoot, siteRoot: previewRoot, basePrefix: normalizedBasePrefix, robots: "noindex,nofollow" });
  await buildPublishedCollections({ repoRoot, siteRoot: previewRoot, basePrefix: normalizedBasePrefix, shellSha256 });
  const exactTarget = path.join(previewRoot, "content", config.sourceName, "drafts", bundle.slug);
  await renderBundleToOutput(bundle, exactTarget, { state: "draft", robots: "noindex,nofollow", basePrefix: normalizedBasePrefix });

  const projectionRoot = path.join(previewRoot, "projection");
  const projectionBasePrefix = `${normalizedBasePrefix}/projection`;
  await copyTrackedStaticSiteAssets({ repoRoot, assetsTarget: path.join(projectionRoot, "assets") });
  await buildShellPages({ repoRoot, siteRoot: projectionRoot, basePrefix: projectionBasePrefix, robots: "noindex,nofollow" });
  const projected = await buildPublishedCollections({ repoRoot, siteRoot: projectionRoot, basePrefix: projectionBasePrefix, projectionBundle: bundle, shellSha256 });
  const language = bundle.languages.has("en") ? "en" : [...bundle.languages.keys()][0];
  const exactRoute = siteHref(normalizedBasePrefix, `/content/${config.sourceName}/drafts/${bundle.slug}/${language}/index.html`);
  const canonicalRoute = siteHref(normalizedBasePrefix, `/${config.publicName}/index.html`);
  const projectionRoutes = {
    index: siteHref(normalizedBasePrefix, `/projection/${config.publicName}/index.html`),
    article: siteHref(normalizedBasePrefix, `/projection/${config.publicName}/${bundle.slug}/${language}/index.html`)
  };
  const landing = reviewLanding(bundle, exactRoute, canonicalRoute, projectionRoutes, normalizedBasePrefix);
  await fs.mkdir(path.join(previewRoot, "__review"), { recursive: true });
  await fs.writeFile(path.join(previewRoot, "__review", "index.html"), landing.html);

  const sourceManifestBefore = bundle.sourceManifest;
  const sourceManifestAfter = await fileManifest(sourceDir);
  if (JSON.stringify(sourceManifestBefore) !== JSON.stringify(sourceManifestAfter)) throw new Error("Preview changed the candidate source bundle");
  const outputManifest = await fileManifest(previewRoot);
  const manifest = {
    schema: PREVIEW_SCHEMA,
    content_schema: bundle.schema,
    shell_schema: SHELL_VERSION,
    shell_contract_sha256: shellContractFingerprint(),
    shell_sha256: shellSha256,
    source: sourceDir,
    source_status: bundle.status,
    source_content_sha256: bundle.contentSha256,
    source_manifest: sourceManifestBefore,
    cover: bundle.cover,
    interactive_components: [...bundle.validatedInteractiveComponents.keys()].sort(),
    draft_as_published_projection: true,
    canonical_source_mutated: false,
    robots: "noindex,nofollow",
    base_prefix: normalizedBasePrefix,
    review_route: siteHref(normalizedBasePrefix, "/__review/index.html"),
    exact_draft_route: exactRoute,
    canonical_index_route: canonicalRoute,
    projection_index_route: projectionRoutes.index,
    projection_article_route: projectionRoutes.article,
    projection_generated_slugs: projected[bundle.contentType].manifest.generated_slugs,
    output_manifest_sha256: sha256Bytes(Buffer.from(JSON.stringify(outputManifest)))
  };
  const manifestPath = path.join(previewRoot, "preview_manifest.json");
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  let server = null;
  let actualPort = null;
  if (serve) {
    server = await startStaticServer(previewRoot, port);
    actualPort = server.address().port;
  }
  return {
    bundle,
    server,
    manifest,
    receipt: {
      ...manifest,
      schema: "oysterun.static_content_preview_receipt.v2",
      host: "127.0.0.1",
      requested_port: port,
      actual_port: actualPort,
      url: actualPort === null ? null : `http://127.0.0.1:${actualPort}/__review/index.html`,
      output: previewRoot,
      manifest: manifestPath
    }
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Render one unchanged draft through the production validator and shared renderer as a complete local review site. Includes exact draft exclusion plus a noindex published/index projection.\n\nUsage:\n  npm run site:content:preview -- --bundle <bundle> --host 127.0.0.1 --port 0 [--output <disposable-directory>]\n  npm run site:content:preview -- --bundle <bundle> --no-serve --output <website-root> --base-prefix /sites/<agent-id>\n\nThe server binds only to loopback and never imports, stages, commits, promotes, deploys, or opens a tunnel. --base-prefix is accepted only with --no-serve so materialized Website links and assets remain inside the mounted Website route.");
    return;
  }
  const result = await preview(options);
  console.log(JSON.stringify(result.receipt, null, 2));
  if (!result.server) return;
  const stop = async () => {
    await new Promise((resolve) => result.server.close(resolve));
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] === SCRIPT_PATH) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
