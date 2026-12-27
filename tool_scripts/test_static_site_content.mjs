#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";
import { build as buildSite } from "./build_static_site.mjs";
import { buildExampleReview } from "./build_static_site_example_review.mjs";
import { importBundle } from "./import_static_site_content.mjs";
import { initBundle } from "./init_static_site_content.mjs";
import { preview } from "./preview_static_site_content.mjs";
import { removeBundle } from "./remove_static_site_content.mjs";
import { validateContentBundle } from "./validate_static_site_content.mjs";
import { verifyStaticSiteRelease } from "./verify_static_site_release.mjs";
import {
  CONTENT_SCHEMA,
  SITE_NAVIGATION,
  buildCollection,
  buildDrafts,
  copyDirectoryExact,
  fileManifest,
  listBundles,
  pathExists,
  renderArticlePage,
  renderCollectionIndex,
  renderFooter,
  validateBundle
} from "./static_site_content_v2.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const SITE_ROOT = path.join(REPO_ROOT, "static", "site");
const SOURCE_ROOT = path.join(REPO_ROOT, "static", "site_source", "content");
const EXAMPLE_ROOT = path.join(REPO_ROOT, "tool_scripts", "fixtures", "static_site_content_v2");
const MIGRATION_EVIDENCE = path.join(REPO_ROOT, "docs", "routec", "dev", "static_site_v2_migration_evidence.json");

async function withTempRoot(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-p079-"));
  try {
    return await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function expectFailure(callback, pattern) {
  await assert.rejects(callback, pattern);
}

async function fixtureBundle(root, {
  type = "blog",
  slug = "fixture",
  state = "draft",
  order = 0,
  date = "2026-08-03",
  languages = ["en", "zh"]
} = {}) {
  const source = path.join(EXAMPLE_ROOT, type);
  const target = path.join(root, slug);
  await copyDirectoryExact(source, target);
  const contentPath = path.join(target, "content.json");
  const content = JSON.parse(await fs.readFile(contentPath, "utf8"));
  content.slug = slug;
  content.content_id = `${type}-${slug}`;
  content.status = state;
  content.order = order;
  content.date = date;
  content.languages = Object.fromEntries(Object.entries(content.languages).filter(([language]) => languages.includes(language)));
  if (content.interactive_components) {
    for (const component of Object.values(content.interactive_components)) {
      component.titles = Object.fromEntries(Object.entries(component.titles).filter(([language]) => languages.includes(language)));
    }
  }
  for (const language of ["en", "zh"]) {
    if (!languages.includes(language)) await fs.rm(path.join(target, language), { recursive: true, force: true });
  }
  await fs.writeFile(contentPath, `${JSON.stringify(content, null, 2)}\n`);
  return target;
}

async function mutateJson(filePath, mutate) {
  const value = JSON.parse(await fs.readFile(filePath, "utf8"));
  mutate(value);
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

async function mutateText(filePath, mutate) {
  await fs.writeFile(filePath, mutate(await fs.readFile(filePath, "utf8")));
}

function walk(node, visit) {
  visit(node);
  for (const child of node.childNodes || []) walk(child, visit);
  if (node.content) walk(node.content, visit);
}

function attr(node, name) {
  return (node.attrs || []).find((item) => item.name === name)?.value;
}

function hasAttr(node, name) {
  return (node.attrs || []).some((item) => item.name === name);
}

function text(node) {
  if (node.nodeName === "#text") return node.value || "";
  return (node.childNodes || []).map(text).join("");
}

function primaryNavigation(html) {
  const document = parse(html);
  let primary = null;
  walk(document, (node) => {
    if (node.tagName === "nav" && attr(node, "aria-label") === "Primary navigation") primary = node;
  });
  assert(primary, "shared primary navigation missing");
  const links = [];
  walk(primary, (node) => {
    if (node.tagName === "a") links.push({ href: attr(node, "href"), label: text(node).replace(/\s+/gu, " ").trim() });
  });
  return links;
}

function articleNavigation(html) {
  const document = parse(html);
  const ids = new Set();
  const links = [];
  let panel = null;
  let toc = null;
  let summary = null;
  let title = null;
  walk(document, (node) => {
    const id = attr(node, "id");
    if (id) ids.add(id);
    if (node.tagName === "h1") title = node;
    if (node.tagName === "details" && hasAttr(node, "data-article-toc-panel")) panel = node;
    if (node.tagName === "nav" && hasAttr(node, "data-article-toc")) toc = node;
    if (node.tagName === "summary" && String(attr(node, "class") || "").split(/\s+/u).includes("article-toc-summary")) summary = node;
    if (node.tagName === "a" && hasAttr(node, "data-article-toc-link")) {
      links.push({
        href: attr(node, "href"),
        target: attr(node, "data-article-toc-target"),
        current: attr(node, "aria-current"),
        label: text(node).replace(/\s+/gu, " ").trim()
      });
    }
  });
  return { ids, links, panel, summary, title, toc };
}

async function verifyCanonicalDraftsAndMigration() {
  const blogDrafts = await listBundles({
    sourceRoot: path.join(SOURCE_ROOT, "blog", "drafts"),
    contentType: "blog",
    state: "draft",
    outputName: "blog"
  });
  const migratedBlog = blogDrafts.find((bundle) => bundle.slug === "20260718-24hr-agent-team");
  assert(migratedBlog, "migration regression Blog draft is missing");
  assert.deepEqual([...migratedBlog.languages.keys()], ["zh"]);
  const publishedBlogs = await listBundles({
    sourceRoot: path.join(SOURCE_ROOT, "blog", "published"),
    contentType: "blog",
    state: "published",
    outputName: "blog"
  });
  const voice = publishedBlogs.find((bundle) => bundle.slug === "voice-input-model-experiment");
  assert(voice, "published voice-input-model-experiment is missing");
  assert.deepEqual([...voice.languages.keys()], ["en", "zh"]);
  for (const language of ["en", "zh"]) {
    const html = voice.fragments.get(language).html;
    assert.equal((html.match(/<svg\b/gu) || []).length, 8);
    assert.equal((html.match(/<audio\b/gu) || []).length, 6);
    assert.equal((html.match(/<iframe\b/gu) || []).length, 1);
    assert(!/<(?:html|head|body|main|footer|nav|h1)\b/iu.test(html));
  }

  const tutorialDrafts = await listBundles({
    sourceRoot: path.join(SOURCE_ROOT, "tutorials", "drafts"),
    contentType: "tutorial",
    state: "draft",
    outputName: "tutorial"
  });
  const websiteTutorial = tutorialDrafts.find((bundle) => bundle.slug === "build-a-website-with-natural-language");
  const schedulerTutorial = tutorialDrafts.find((bundle) => bundle.slug === "schedule-agent-work-with-natural-language");
  assert(websiteTutorial, "P099 Website Tutorial input packet is missing");
  assert(schedulerTutorial, "P099 Scheduler Tutorial input packet is missing");
  assert.deepEqual([...websiteTutorial.languages.keys()], ["en", "zh"]);
  assert.deepEqual([...schedulerTutorial.languages.keys()], ["en", "zh"]);
  assert.equal(websiteTutorial.contentSha256, "d4322f361748658344fcb7a8869abb2a8d65bf609c20e9e2bfc56a9b47329b41");
  assert.equal(schedulerTutorial.contentSha256, "fefb513669205fcf9e19a217bca56245c95b977241d8f56d2be561e2b61f9894");
  for (const bundle of [websiteTutorial, schedulerTutorial]) {
    for (const fragment of bundle.fragments.values()) {
      assert(!/<video\b/iu.test(fragment.html), `${bundle.slug} must not depend on video`);
    }
  }

  if (await pathExists(MIGRATION_EVIDENCE)) {
    const evidence = JSON.parse(await fs.readFile(MIGRATION_EVIDENCE, "utf8"));
    assert.equal(evidence.schema, "oysterun.static_content_v2_migration_evidence.v1");
    assert.deepEqual(evidence.bundles.map((item) => item.slug), ["20260718-24hr-agent-team", "voice-input-model-experiment", "getting-started"]);
    const voiceEvidence = evidence.bundles.find((item) => item.slug === "voice-input-model-experiment");
    assert.equal(evidence.bundles.find((item) => item.slug === "20260718-24hr-agent-team").v2_content_sha256, migratedBlog.contentSha256);
    assert.equal(voiceEvidence.v2_content_sha256, "3f12c261032d2af68098060994486bccbe7b532e5774927f62fef041cb3a08ce");
    assert.equal(voice.contentSha256, "d993a44e63a49cc17ed25a8224e2c1efc9bfeb0983f87a0ab2cd2ebc1fe84926");
    assert.equal(evidence.bundles.find((item) => item.slug === "getting-started").v2_content_sha256, "e516ac4bed6abc62696d20648406aba4be353b1825d032c3d077de459fccba87");
    assert.equal(voiceEvidence.semantic.en.svg_count, 8);
    assert.equal(voiceEvidence.semantic.zh.audio_count, 6);
    assert.equal(voiceEvidence.semantic.en.iframe_count, 1);
    assert.equal(voiceEvidence.semantic.en.extracted_before_normalized_dom_sha256, voiceEvidence.semantic.en.v2_source_normalized_dom_sha256);
    assert.equal(voiceEvidence.semantic.en.reference_count, 18);
    assert(voiceEvidence.copied_assets.every((asset) => /^[a-f0-9]{64}$/u.test(asset.sha256)));
  } else {
    assert.equal(voice.contentSha256, "d993a44e63a49cc17ed25a8224e2c1efc9bfeb0983f87a0ab2cd2ebc1fe84926");
  }
  for (const fragment of voice.fragments.values()) {
    assert(!/\bP0(?:38|40)\b|dev_tools/iu.test(fragment.html), "voice-input-model-experiment must not expose internal P038/P040 IDs or dev_tools paths");
  }
}

async function verifyExecutableExamplesAndInit() {
  const blog = await validateBundle({ sourceDir: path.join(EXAMPLE_ROOT, "blog"), contentType: "blog", state: "draft" });
  const tutorial = await validateBundle({ sourceDir: path.join(EXAMPLE_ROOT, "tutorial"), contentType: "tutorial", state: "draft" });
  assert.deepEqual([...blog.validatedInteractiveComponents.keys()], ["model-comparison"]);
  assert.equal(tutorial.validatedInteractiveComponents.size, 0);
  await withTempRoot(async (root) => {
    const output = path.join(root, "agent-folder");
    const receipt = await initBundle({ type: "blog", slug: "agent-authored-post", output, repoRoot: REPO_ROOT });
    assert.equal(receipt.content_schema, CONTENT_SCHEMA);
    assert.equal(receipt.slug, "agent-authored-post");
    assert.equal((await validateBundle({ sourceDir: receipt.output, contentType: "blog", state: "draft" })).slug, "agent-authored-post");
    await expectFailure(() => initBundle({ type: "blog", slug: "agent-authored-post", output, repoRoot: REPO_ROOT }), /already exists/u);
  });
  await withTempRoot(async (root) => {
    const receipt = await buildExampleReview({ repoRoot: REPO_ROOT, output: path.join(root, "review"), base_prefix: "/review" });
    const publishedBlogs = await listBundles({
      sourceRoot: path.join(SOURCE_ROOT, "blog", "published"),
      contentType: "blog",
      state: "published"
    });
    const publishedTutorials = await listBundles({
      sourceRoot: path.join(SOURCE_ROOT, "tutorials", "published"),
      contentType: "tutorial",
      state: "published"
    });
    assert.deepEqual(
      new Set(receipt.blog.generated_slugs),
      new Set(["blog", ...publishedBlogs.map((bundle) => bundle.slug)])
    );
    assert.deepEqual(
      new Set(receipt.tutorial.generated_slugs),
      new Set(["tutorial", ...publishedTutorials.map((bundle) => bundle.slug)])
    );
    const landing = await fs.readFile(path.join(root, "review", "index.html"), "utf8");
    assert.match(landing, />Blog</u);
    assert.match(landing, />Tutorial</u);
    assert.match(await fs.readFile(path.join(root, "review", "blog", "blog", "en", "index.html"), "utf8"), /sandbox="allow-scripts"/u);
  });
}

async function verifyValidationFailures() {
  const cases = [
    ["complete page", async (bundle) => mutateText(path.join(bundle, "en", "article.html"), (value) => `<!doctype html><html><body>${value}</body></html>`), /Complete-page|exactly one top-level div|Shell-owned/u],
    ["shell header", async (bundle) => mutateText(path.join(bundle, "en", "article.html"), (value) => value.replace("<p class=\"article-lead\">", "<header>Forbidden</header><p class=\"article-lead\">")), /<header> is forbidden/u],
    ["shared script", async (bundle) => mutateText(path.join(bundle, "en", "article.html"), (value) => value.replace("</div>\n", "<script>console.log('x')</script></div>\n")), /<script> is forbidden/u],
    ["orphan h3", async (bundle) => mutateText(path.join(bundle, "en", "article.html"), (value) => value.replace('<h2 id="semantic-result">', '<h3 id="semantic-result">').replace('</h2>', '</h3>')), /h3 requires a preceding h2/u],
    ["empty heading", async (bundle) => mutateText(path.join(bundle, "en", "article.html"), (value) => value.replace("Semantic result chart</h2>", " </h2>")), /h2 requires visible text/u],
    ["unscoped CSS", async (bundle) => fs.writeFile(path.join(bundle, "assets", "article.css"), "body { color: red; }\n"), /must start with \[data-oysterun-article-body\]/u],
    ["shell CSS override", async (bundle) => fs.writeFile(path.join(bundle, "assets", "article.css"), "[data-oysterun-article-body] .topbar { color: red; }\n"), /Shell class/u],
    ["missing cover", async (bundle) => fs.rm(path.join(bundle, "assets", "cover.svg")), /Missing cover image/u],
    ["remote cover", async (bundle) => mutateJson(path.join(bundle, "content.json"), (value) => { value.cover_image.path = "https://example.com/cover.webp"; }), /bundle-local asset/u],
    ["undersized cover", async (bundle) => mutateJson(path.join(bundle, "content.json"), (value) => { value.cover_image.width = 800; value.cover_image.height = 450; }), /at least 1200/u],
    ["wrong ratio", async (bundle) => mutateJson(path.join(bundle, "content.json"), (value) => { value.cover_image.height = 800; }), /16:9/u],
    ["dimension mismatch", async (bundle) => mutateJson(path.join(bundle, "content.json"), (value) => { value.cover_image.width = 1920; value.cover_image.height = 1080; }), /dimensions do not match/u],
    ["missing cover alt", async (bundle) => mutateJson(path.join(bundle, "content.json"), (value) => { value.languages.en.cover_alt = ""; }), /cover_alt is required/u],
    ["unsafe component network", async (bundle) => fs.writeFile(path.join(bundle, "assets", "interactive", "model-comparison", "component.js"), "fetch('https://example.com/data.json');\n"), /Remote or executable URL|fetch is forbidden/u],
    ["component without fallback", async (bundle) => mutateText(path.join(bundle, "en", "article.html"), (value) => value.replace(" data-oysterun-interactive-fallback", "")), /requires a semantic fallback/u],
    ["unapproved iframe", async (bundle) => mutateText(path.join(bundle, "en", "article.html"), (value) => value.replace("</div>\n", "<iframe src=\"https://example.com/embed/x\" title=\"bad\"></iframe></div>\n")), /Unsupported iframe embed URL/u]
  ];
  for (const [label, mutate, pattern] of cases) {
    await withTempRoot(async (root) => {
      const bundle = await fixtureBundle(root);
      await mutate(bundle);
      await expectFailure(() => validateBundle({ sourceDir: bundle, contentType: "blog", state: "draft" }), pattern);
    });
    assert(label);
  }
  await withTempRoot(async (root) => {
    const bundle = await fixtureBundle(root, { state: "published", languages: ["en"] });
    await expectFailure(() => validateBundle({ sourceDir: bundle, contentType: "blog", state: "published" }), /requires both zh and en/u);
  });
  await withTempRoot(async (root) => {
    const bundle = await fixtureBundle(root);
    await mutateJson(path.join(bundle, "content.json"), (value) => { value.schema = "oysterun.static_content_bundle.v1"; });
    await expectFailure(() => validateBundle({ sourceDir: bundle, contentType: "blog", state: "draft" }), /Unsupported content schema/u);
  });
  await withTempRoot(async (root) => {
    const bundle = await fixtureBundle(root);
    await mutateText(path.join(bundle, "en", "article.html"), (value) => value.replace(/<\/?h[23](\s[^>]*)?>/gu, (tag) => tag.replace(/h[23]/u, "h4")));
    const validated = await validateBundle({ sourceDir: bundle, contentType: "blog", state: "draft" });
    const html = renderArticlePage(validated, "en");
    assert.match(html, /<h1 id="article-title">/u);
    assert(!html.includes("data-article-toc-panel"));
    assert(!html.includes("data-article-toc-current"));
  });
}

async function verifyOptionalCoverFallback() {
  await withTempRoot(async (root) => {
    const bundlePath = await fixtureBundle(root);
    await mutateJson(path.join(bundlePath, "content.json"), (value) => {
      delete value.cover_image;
      for (const metadata of Object.values(value.languages)) delete metadata.cover_alt;
    });
    await fs.rm(path.join(bundlePath, "assets", "cover.svg"));
    const bundle = await validateBundle({ sourceDir: bundlePath, contentType: "blog", state: "draft" });
    assert.equal(bundle.cover, null);
    const article = renderArticlePage(bundle, "en");
    assert(!article.includes("article-cover"));
    const collection = renderCollectionIndex([bundle], "blog", { language: "en" });
    assert.match(collection, /content-card-cover-empty/u);
    assert(!collection.includes("/fixture/assets/"));
  });
}

async function verifyScreenshotFirstTutorialContract() {
  const canonical = path.join(
    SOURCE_ROOT,
    "tutorials",
    "published",
    "configure-session-files-and-settings"
  );
  const validated = await validateBundle({
    sourceDir: canonical,
    contentType: "tutorial",
    state: "published"
  });
  assert.equal(validated.publicationScreenshots.schema, "oysterun.publication_screenshot_manifest.v1");
  assert.equal(validated.publicationScreenshots.screenshots.length, 3);
  assert.deepEqual(
    new Set(validated.publicationScreenshots.requiredCheckpoints),
    new Set(["session-setup-confirmed", "folder-picker-focused", "session-profile-root"])
  );

  const failureCases = [
    [
      "missing declaration",
      async (bundle) => mutateJson(path.join(bundle, "content.json"), (value) => {
        delete value.publication_screenshot_manifest;
      }),
      /Screenshot-first Tutorial requires publication_screenshot_manifest/u
    ],
    [
      "missing manifest",
      async (bundle) => fs.rm(path.join(bundle, "assets", "publication-screenshots.json")),
      /Missing publication screenshot manifest/u
    ],
    [
      "hash drift",
      async (bundle) => mutateJson(path.join(bundle, "assets", "publication-screenshots.json"), (value) => {
        value.screenshots[0].sha256 = "0".repeat(64);
      }),
      /SHA-256 mismatch/u
    ],
    [
      "stale UI review",
      async (bundle) => mutateJson(path.join(bundle, "assets", "publication-screenshots.json"), (value) => {
        value.screenshots[0].current_ui_review = "pending";
      }),
      /current_ui_review must be pass/u
    ],
    [
      "missing bilingual placement",
      async (bundle) => mutateText(path.join(bundle, "zh", "article.html"), (value) =>
        value.replace(/\s*<figure class="tutorial-screenshot"[^>]*>[\s\S]*?<\/figure>\s*/u, "\n")
      ),
      /must place every publication screenshot exactly once/u
    ],
    [
      "undeclared article image",
      async (bundle) => {
        const undeclaredPath = path.join(bundle, "assets", "publication", "undeclared.png");
        await fs.copyFile(
          path.join(bundle, "assets", "publication", "session-setup-confirmed.webp"),
          undeclaredPath
        );
        await mutateText(path.join(bundle, "en", "article.html"), (value) =>
          value.replace("</div>\n", "  <img src=\"../assets/publication/undeclared.png\" alt=\"undeclared\">\n</div>\n")
        );
      },
      /Every article image must be declared/u
    ]
  ];

  for (const [label, mutate, pattern] of failureCases) {
    await withTempRoot(async (root) => {
      const bundle = path.join(root, "configure-session-files-and-settings");
      await copyDirectoryExact(canonical, bundle);
      await mutate(bundle);
      await expectFailure(
        () => validateBundle({ sourceDir: bundle, contentType: "tutorial", state: "published" }),
        pattern
      );
    });
    assert(label);
  }
}

async function verifyBuildOrderingDraftsAndDeterminism() {
  await withTempRoot(async (root) => {
    const blogSource = path.join(root, "source", "blog", "published");
    await fs.mkdir(blogSource, { recursive: true });
    for (const [slug, date, order] of [["older", "2026-08-01", 2], ["newer-b", "2026-08-03", 2], ["newer-a", "2026-08-03", 1]]) {
      const temp = await fixtureBundle(path.join(root, "fixtures", slug), { slug, state: "published", date, order });
      await fs.mkdir(path.dirname(path.join(blogSource, slug)), { recursive: true });
      await fs.rename(temp, path.join(blogSource, slug));
    }
    const blogOutput = path.join(root, "site", "blog");
    const first = await buildCollection({ sourceRoot: blogSource, outputRoot: blogOutput, contentType: "blog", state: "published" });
    assert.deepEqual(first.manifest.generated_slugs, ["newer-a", "newer-b", "older"]);
    const index = await fs.readFile(path.join(blogOutput, "en", "index.html"), "utf8");
    assert(index.indexOf("newer-a") < index.indexOf("newer-b"));
    const firstManifest = await fileManifest(blogOutput);
    await buildCollection({ sourceRoot: blogSource, outputRoot: blogOutput, contentType: "blog", state: "published" });
    assert.deepEqual(await fileManifest(blogOutput), firstManifest);

    const tutorialSource = path.join(root, "source", "tutorials", "published");
    await fs.mkdir(tutorialSource, { recursive: true });
    for (const [slug, order] of [["step-one", 1], ["step-two", 2]]) {
      const temp = await fixtureBundle(path.join(root, "tutorial-fixtures", slug), { type: "tutorial", slug, state: "published", order });
      await fs.rename(temp, path.join(tutorialSource, slug));
    }
    const tutorialOutput = path.join(root, "site", "tutorial");
    const tutorial = await buildCollection({ sourceRoot: tutorialSource, outputRoot: tutorialOutput, contentType: "tutorial", state: "published" });
    assert.deepEqual(tutorial.manifest.generated_slugs, ["step-one", "step-two"]);
    const firstPage = await fs.readFile(path.join(tutorialOutput, "step-one", "en", "index.html"), "utf8");
    const secondPage = await fs.readFile(path.join(tutorialOutput, "step-two", "en", "index.html"), "utf8");
    assert.match(firstPage, /rel="next"[^>]+step-two/u);
    assert.match(secondPage, /rel="prev"[^>]+step-one/u);
    await mutateJson(path.join(tutorialSource, "step-two", "content.json"), (value) => { value.order = 1; });
    await expectFailure(() => buildCollection({ sourceRoot: tutorialSource, outputRoot: tutorialOutput, contentType: "tutorial", state: "published" }), /Duplicate published Tutorial order/u);

    const draftSource = path.join(root, "source", "blog", "drafts");
    await fs.mkdir(draftSource, { recursive: true });
    const draft = await fixtureBundle(path.join(root, "draft-fixture"), { slug: "draft-only", state: "draft" });
    await fs.rename(draft, path.join(draftSource, "draft-only"));
    const draftOutput = path.join(root, "site", "content", "blog", "drafts");
    const drafts = await buildDrafts({ sourceRoot: draftSource, outputRoot: draftOutput, contentType: "blog" });
    assert.deepEqual(drafts.manifest.generated_slugs, ["draft-only"]);
    assert.match(await fs.readFile(path.join(draftOutput, "draft-only", "en", "index.html"), "utf8"), /noindex,nofollow/u);
    assert(!index.includes("draft-only"));
  });
}

async function verifyPreviewImportAndRemove() {
  await withTempRoot(async (root) => {
    const candidate = await fixtureBundle(path.join(root, "candidate"), { slug: "preview-candidate", state: "draft" });
    const sourceBefore = await fileManifest(candidate);
    const output = path.join(root, "preview");
    const result = await preview({ bundle: candidate, output, repoRoot: REPO_ROOT, serve: false });
    assert.equal(result.manifest.draft_as_published_projection, true);
    assert.deepEqual(await fileManifest(candidate), sourceBefore);
    const canonicalIndex = await fs.readFile(path.join(output, "blog", "en", "index.html"), "utf8");
    const projectionIndex = await fs.readFile(path.join(output, "projection", "blog", "en", "index.html"), "utf8");
    assert(!canonicalIndex.includes("preview-candidate"));
    assert(projectionIndex.includes("preview-candidate"));
    assert.match(projectionIndex, /noindex,nofollow/u);
    const exactArticle = await fs.readFile(path.join(output, "content", "blog", "drafts", "preview-candidate", "en", "index.html"), "utf8");
    assert.match(exactArticle, /sandbox="allow-scripts"/u);
    assert(!exactArticle.includes("allow-same-origin"));
    const websiteOutput = path.join(root, "website-preview");
    const website = await preview({
      bundle: candidate,
      output: websiteOutput,
      repoRoot: REPO_ROOT,
      basePrefix: "/sites/dailypostagent",
      serve: false
    });
    assert.equal(website.receipt.base_prefix, "/sites/dailypostagent");
    assert.equal(website.receipt.review_route, "/sites/dailypostagent/__review/index.html");
    const websiteLanding = await fs.readFile(path.join(websiteOutput, "__review", "index.html"), "utf8");
    assert.match(websiteLanding, /href="\/sites\/dailypostagent\/assets\/site\.css"/u);
    assert.match(websiteLanding, /href="\/sites\/dailypostagent\/blog\/index\.html"/u);
    assert.match(websiteLanding, /href="\/sites\/dailypostagent\/projection\/blog\/index\.html"/u);
    const websiteProjection = await fs.readFile(path.join(websiteOutput, "projection", "blog", "preview-candidate", "en", "index.html"), "utf8");
    assert.match(websiteProjection, /href="\/sites\/dailypostagent\/projection\/assets\/site\.css"/u);
    assert.match(websiteProjection, /src="\.\.\/assets\/cover\.svg"/u);
    await expectFailure(
      () => preview({ bundle: candidate, output: path.join(root, "invalid-served-prefix"), repoRoot: REPO_ROOT, basePrefix: "/sites/dailypostagent", serve: true }),
      /base-prefix requires --no-serve/u
    );
    const fixedPublication = path.join(root, "publication");
    await copyDirectoryExact(candidate, fixedPublication);
    const fixedPublicationValidation = await validateContentBundle({ bundle: fixedPublication, repoRoot: REPO_ROOT });
    assert.equal(fixedPublicationValidation.slug, "preview-candidate");
    assert.deepEqual(fixedPublicationValidation.languages, ["en", "zh"]);
    const fixedPublicationPreview = await preview({
      bundle: fixedPublication,
      output: path.join(root, "publication-preview"),
      repoRoot: REPO_ROOT,
      serve: false
    });
    assert.equal(fixedPublicationPreview.bundle.slug, "preview-candidate");
    const fixedPublicationImport = await importBundle({
      bundle: fixedPublication,
      state: "draft",
      apply: false,
      repoRoot: path.join(root, "publication-import-repo"),
      requireClean: false
    });
    assert.match(fixedPublicationImport.destination, /\/drafts\/preview-candidate$/u);
    const canonicalAliasRoot = path.join(root, "canonical-alias-root");
    await copyDirectoryExact(candidate, path.join(canonicalAliasRoot, "publication"));
    await expectFailure(
      () => listBundles({ sourceRoot: canonicalAliasRoot, contentType: "blog", state: "draft" }),
      /slug "preview-candidate" does not match folder "publication"/u
    );
    const served = await preview({ bundle: candidate, output: path.join(root, "served"), repoRoot: REPO_ROOT, serve: true, host: "127.0.0.1", port: 0 });
    try {
      assert.equal(served.receipt.host, "127.0.0.1");
      assert(served.receipt.actual_port > 0);
      const response = await fetch(served.receipt.url);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /P079 full-site review/u);
    } finally {
      await new Promise((resolve) => served.server.close(resolve));
    }

    const importRoot = path.join(root, "repo");
    const dryRun = await importBundle({ bundle: candidate, state: "draft", apply: false, repoRoot: importRoot, requireClean: false });
    assert.equal(dryRun.repository_mutated, false);
    assert.equal(await pathExists(dryRun.destination), false);
    const applied = await importBundle({ bundle: candidate, state: "draft", apply: true, repoRoot: importRoot, requireClean: false });
    assert.equal(applied.repository_mutated, true);
    assert.deepEqual(await fileManifest(applied.destination), sourceBefore);
    const removeDryRun = await removeBundle({ type: "blog", state: "draft", slug: "preview-candidate", apply: false, repoRoot: importRoot, requireClean: false });
    assert.equal(removeDryRun.repository_mutated, false);
    await expectFailure(() => removeBundle({ type: "blog", state: "draft", slug: "preview-candidate", apply: true, confirm_slug: "wrong", repoRoot: importRoot, requireClean: false }), /confirm-slug/u);
    const removed = await removeBundle({ type: "blog", state: "draft", slug: "preview-candidate", apply: true, confirm_slug: "preview-candidate", repoRoot: importRoot, requireClean: false });
    assert.equal(removed.repository_mutated, true);
    assert.equal(await pathExists(applied.destination), false);
  });
}

async function verifyRepositoryBuildAndSharedShell() {
  await buildSite({ repoRoot: REPO_ROOT, siteRoot: SITE_ROOT });
  const first = await fileManifest(SITE_ROOT);
  await buildSite({ repoRoot: REPO_ROOT, siteRoot: SITE_ROOT });
  assert.deepEqual(await fileManifest(SITE_ROOT), first, "repository build is not byte deterministic");

  const publishedTutorials = await listBundles({
    sourceRoot: path.join(SOURCE_ROOT, "tutorials", "published"),
    contentType: "tutorial",
    state: "published"
  });
  const publishedTutorialSlugs = publishedTutorials.map((bundle) => bundle.slug);

  const pages = [
    path.join(SITE_ROOT, "index.html"),
    path.join(SITE_ROOT, "privacy", "index.html"),
    path.join(SITE_ROOT, "blog", "index.html"),
    path.join(SITE_ROOT, "tutorial", "index.html"),
    path.join(SITE_ROOT, "blog", "voice-input-model-experiment", "en", "index.html"),
    ...publishedTutorialSlugs
      .flatMap((slug) => ["en", "zh"].map((language) => path.join(SITE_ROOT, "tutorial", slug, language, "index.html"))),
    ...["getting-started", "build-a-website-with-natural-language", "schedule-agent-work-with-natural-language", "find-and-return-to-a-message", "open-links-safely", "follow-live-chat-output", "write-markdown-in-chat", "recover-delayed-chat-sync", "pin-and-return-to-messages"]
      .flatMap((slug) => ["en", "zh"].map((language) => path.join(SITE_ROOT, "content", "tutorials", "drafts", slug, language, "index.html")))
  ];
  const expectedNav = SITE_NAVIGATION.map(({ href, label }) => ({ href, label }));
  for (const pagePath of pages) {
    const html = await fs.readFile(pagePath, "utf8");
    assert.deepEqual(primaryNavigation(html), expectedNav, `navigation drift in ${pagePath}`);
    assert(html.includes(renderFooter()), `shared footer drift in ${pagePath}`);
    assert.match(html, /class="(?:collection-page|article-shell)[^"]*shared-gutter|<main\b[^>]*id="main-content"/u);
  }
  const css = await fs.readFile(path.join(SITE_ROOT, "assets", "site.css"), "utf8");
  assert.equal(
    await fs.readFile(path.join(SITE_ROOT, "robots.txt"), "utf8"),
    "User-agent: *\nAllow: /\n",
    "public robots.txt must be an exact plain-text allow policy"
  );
  assert.match(css, /\.content-card-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,/su);
  assert.match(css, /\.site-shell\s*\{[^}]*overflow:\s*clip;/su);
  assert(!/\.site-shell\s*\{[^}]*overflow:\s*hidden;/su.test(css), "site shell must not break sticky descendants");
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?\.content-card-grid,[\s\S]*?grid-template-columns:\s*1fr/su);
  assert.match(css, /@media \(min-width: 1100px\)[\s\S]*?\.article-reading-layout:not\(\.article-reading-layout-without-toc\)[\s\S]*?grid-template-columns:/su);
  assert.match(css, /\.article-toc a\[aria-current="location"\]/u);
  assert.match(css, /top:\s*var\(--article-sticky-offset/u);
  assert.match(await fs.readFile(path.join(SITE_ROOT, "blog", "index.html"), "utf8"), /Building My Own Typeless/u);
  const tutorialIndex = await fs.readFile(path.join(SITE_ROOT, "tutorial", "index.html"), "utf8");
  for (const slug of publishedTutorialSlugs) {
    assert.match(tutorialIndex, new RegExp(`data-content-slug="${slug}"`, "u"));
  }
  const tutorialDraftManifest = JSON.parse(await fs.readFile(path.join(SITE_ROOT, "content", "tutorials", "drafts", "generated_manifest.json"), "utf8"));
  assert.deepEqual(tutorialDraftManifest.generated_slugs, [
    "getting-started",
    "build-a-website-with-natural-language",
    "schedule-agent-work-with-natural-language",
    "find-and-return-to-a-message",
    "open-links-safely",
    "follow-live-chat-output",
    "write-markdown-in-chat",
    "recover-delayed-chat-sync",
    "pin-and-return-to-messages"
  ]);
  assert.equal(tutorialDraftManifest.robots, "noindex,nofollow");
  const articlePages = [
    path.join(SITE_ROOT, "blog", "voice-input-model-experiment", "en", "index.html"),
    path.join(SITE_ROOT, "blog", "voice-input-model-experiment", "zh", "index.html"),
    ...publishedTutorialSlugs
      .flatMap((slug) => ["en", "zh"].map((language) => path.join(SITE_ROOT, "tutorial", slug, language, "index.html"))),
    ...["getting-started", "build-a-website-with-natural-language", "schedule-agent-work-with-natural-language", "find-and-return-to-a-message", "open-links-safely", "follow-live-chat-output", "write-markdown-in-chat", "recover-delayed-chat-sync", "pin-and-return-to-messages"]
      .flatMap((slug) => ["en", "zh"].map((language) => path.join(SITE_ROOT, "content", "tutorials", "drafts", slug, language, "index.html")))
  ];
  for (const articlePath of articlePages) {
    const html = await fs.readFile(articlePath, "utf8");
    const navigation = articleNavigation(html);
    assert.equal(attr(navigation.title, "id"), "article-title", `renderer-owned H1 target missing in ${articlePath}`);
    assert(navigation.panel, `responsive TOC panel missing in ${articlePath}`);
    assert(hasAttr(navigation.panel, "open"), `desktop TOC must render open before enhancement in ${articlePath}`);
    assert(navigation.summary, `narrow TOC summary missing in ${articlePath}`);
    assert(navigation.toc, `TOC navigation landmark missing in ${articlePath}`);
    assert(navigation.links.length > 1, `TOC heading inventory missing in ${articlePath}`);
    assert.equal(navigation.links[0].target, "article-title");
    assert.equal(navigation.links.filter((link) => link.current === "location").length, 1);
    for (const link of navigation.links) {
      assert.equal(link.href, `#${link.target}`);
      assert(navigation.ids.has(link.target), `TOC target ${link.target} missing in ${articlePath}`);
      assert(link.label, `TOC label missing for ${link.target} in ${articlePath}`);
    }
    assert.match(html, /data-article-toc-current/u);
    assert.match(html, /new ResizeObserver\(schedule\)\.observe\(topbar\)/u);
    assert.match(html, /syncPanelToViewport\(\)/u);
    assert.match(html, /const anchorOffset = \(\) => stickyOffset\(\) \+ \(isNarrow\(\)/u);
    assert.match(html, /--article-anchor-offset/u);
    assert.match(html, /decodeURIComponent\(window\.location\.hash\.slice\(1\)\)/u);
    assert.match(html, /const comfortTop = panelRect\.top \+ \(panel\.clientHeight \* 0\.3\)/u);
    assert.match(html, /const comfortBottom = panelRect\.top \+ \(panel\.clientHeight \* 0\.7\)/u);
    assert.match(html, /const maximumTop = Math\.max\(0, panel\.scrollHeight - panel\.clientHeight\)/u);
    assert.match(html, /panel\.scrollTo\(\{ top: Math\.min\(maximumTop, Math\.max\(0, desiredTop\)\), behavior: "auto" \}\)/u);
    assert.match(html, /panel\.addEventListener\("toggle", \(\) =>/u);
    assert.match(html, /window\.addEventListener\("load", \(\) =>/u);
    assert.match(html, /window\.addEventListener\("scroll", schedule, \{ passive: true \}\)/u);
    assert(!/history\.(?:pushState|replaceState)\b/u.test(html), `TOC must not rewrite browser history in ${articlePath}`);
  }
  const voiceEnglish = await fs.readFile(articlePages[0], "utf8");
  const voiceChinese = await fs.readFile(articlePages[1], "utf8");
  assert.match(voiceEnglish, />Article start<\/a>/u);
  assert.match(voiceChinese, />文章開頭<\/a>/u);
  assert.match(voiceEnglish, /class="article-toc-level-3"/u);
  const draftManifest = JSON.parse(await fs.readFile(path.join(SITE_ROOT, "content", "blog", "drafts", "generated_manifest.json"), "utf8"));
  assert.deepEqual(draftManifest.generated_slugs, ["20260718-24hr-agent-team"]);

  const currentRelease = await verifyStaticSiteRelease({ siteRoot: SITE_ROOT });
  assert.deepEqual(currentRelease.published_requires_exact_languages, ["en", "zh"]);
  assert.equal(currentRelease.published.blog_articles, 1);
  assert.equal(currentRelease.drafts.blog["voice-input-model-experiment"], undefined);
  assert.deepEqual(currentRelease.drafts.blog["20260718-24hr-agent-team"], ["zh"]);

  await withTempRoot(async (root) => {
    const releaseRoot = path.join(root, "site");
    await copyDirectoryExact(SITE_ROOT, releaseRoot);
    const publishedSource = path.join(root, "source", "blog", "published");
    await fs.mkdir(publishedSource, { recursive: true });
    const bilingual = await fixtureBundle(path.join(root, "fixture"), {
      slug: "bilingual-release",
      state: "published",
      languages: ["en", "zh"]
    });
    await fs.rename(bilingual, path.join(publishedSource, "bilingual-release"));
    await buildCollection({
      sourceRoot: publishedSource,
      outputRoot: path.join(releaseRoot, "blog"),
      contentType: "blog",
      state: "published"
    });
    const release = await verifyStaticSiteRelease({ siteRoot: releaseRoot });
    assert.equal(release.published.blog_articles, 1);
    assert(release.verified_routes.includes("blog/bilingual-release/en/"));
    assert(release.verified_routes.includes("blog/bilingual-release/zh/"));
    await mutateJson(path.join(releaseRoot, "blog", "generated_manifest.json"), (value) => {
      value.generated_articles[0].languages = ["en"];
    });
    await expectFailure(
      () => verifyStaticSiteRelease({ siteRoot: releaseRoot }),
      /must contain exactly en and zh/u
    );
  });
}

async function verifyP132RepositoryBuildAndSharedShell() {
  await buildSite({ repoRoot: REPO_ROOT, siteRoot: SITE_ROOT });
  const first = await fileManifest(SITE_ROOT);
  await buildSite({ repoRoot: REPO_ROOT, siteRoot: SITE_ROOT });
  assert.deepEqual(await fileManifest(SITE_ROOT), first, "P132 repository build is not byte deterministic");

  const publishedDocs = await listBundles({
    sourceRoot: path.join(SOURCE_ROOT, "tutorials", "published"),
    contentType: "tutorial",
    state: "published",
    outputName: "docs"
  });
  const localizedPages = [
    ...["en", "zh"].flatMap((language) => [
      path.join(SITE_ROOT, language, "index.html"),
      path.join(SITE_ROOT, "getting-started", "how-oysterun-works", language, "index.html"),
      path.join(SITE_ROOT, "getting-started", language, "index.html"),
      path.join(SITE_ROOT, "blog", language, "index.html"),
      path.join(SITE_ROOT, "faq", language, "index.html"),
      path.join(SITE_ROOT, "privacy", language, "index.html"),
      path.join(SITE_ROOT, "account-deletion", language, "index.html"),
      path.join(SITE_ROOT, "report-abuse", language, "index.html")
    ]),
    ...publishedDocs.flatMap((bundle) => ["en", "zh"].map((language) => path.join(SITE_ROOT, "guides", bundle.slug, language, "index.html"))),
    ...["en", "zh"].map((language) => path.join(SITE_ROOT, "blog", "voice-input-model-experiment", language, "index.html"))
  ];
  assert.equal(localizedPages.length, 28);
  for (const pagePath of localizedPages) {
    const html = await fs.readFile(pagePath, "utf8");
    const language = path.basename(path.dirname(pagePath));
    const expectedNav = SITE_NAVIGATION.map((item) => ({ href: item.href.replace(":locale", language), label: item.labels[language] }));
    assert.deepEqual(primaryNavigation(html), expectedNav, `localized navigation drift in ${pagePath}`);
    assert(html.includes(renderFooter({ language })), `localized footer drift in ${pagePath}`);
    assert.match(html, /rel="canonical"/u);
    assert.match(html, /rel="alternate" type="text\/markdown"/u);
    assert.match(html, /property="og:image" content="https:\/\/oysterun\.com\/assets\/oysterun-social-preview\.png"/u);
    assert.match(html, /name="twitter:card" content="summary_large_image"/u);
    assert.equal((html.match(/<h1\b/gu) || []).length, 1, `H1 inventory drift in ${pagePath}`);
  }

  const files = await fileManifest(SITE_ROOT);
  assert(!files.some((file) => file.path.includes("/tutorial/")));
  assert(!files.some((file) => file.path.startsWith("content/")));
  for (const file of files.filter((item) => /\.(?:html|md|txt|xml|json)$/u.test(item.path))) {
    assert(!String(await fs.readFile(path.join(SITE_ROOT, ...file.path.split("/")))).includes("/tutorial/"), `Tutorial route leaked into ${file.path}`);
  }

  const articlePages = [
    ...publishedDocs.flatMap((bundle) => ["en", "zh"].map((language) => path.join(SITE_ROOT, "guides", bundle.slug, language, "index.html"))),
    ...["en", "zh"].map((language) => path.join(SITE_ROOT, "blog", "voice-input-model-experiment", language, "index.html"))
  ];
  for (const articlePath of articlePages) {
    const html = await fs.readFile(articlePath, "utf8");
    const navigation = articleNavigation(html);
    assert.equal(attr(navigation.title, "id"), "article-title", `renderer-owned H1 target missing in ${articlePath}`);
    assert(navigation.panel && navigation.summary && navigation.toc, `responsive TOC structure missing in ${articlePath}`);
    assert(navigation.links.length > 1, `TOC heading inventory missing in ${articlePath}`);
    assert.equal(navigation.links.filter((link) => link.current === "location").length, 1);
    for (const link of navigation.links) assert(navigation.ids.has(link.target), `TOC target ${link.target} missing in ${articlePath}`);
    assert.match(html, /new ResizeObserver\(schedule\)\.observe\(topbar\)/u);
    assert.match(html, /syncPanelToViewport\(\)/u);
    assert(!/history\.(?:pushState|replaceState)\b/u.test(html));
  }

  const css = await fs.readFile(path.join(SITE_ROOT, "assets", "site.css"), "utf8");
  assert.match(css, /\.site-shell\s*\{[^}]*overflow:\s*clip;/su);
  assert(!/\.site-shell\s*\{[^}]*overflow:\s*hidden;/su.test(css));
  assert.match(css, /@media \(min-width: 1100px\)[\s\S]*?\.article-reading-layout:not\(\.article-reading-layout-without-toc\)[\s\S]*?grid-template-columns:/su);
  assert.match(css, /\.article-toc a\[aria-current="location"\]/u);

  const release = await verifyStaticSiteRelease({ siteRoot: SITE_ROOT });
  assert.equal(release.published.docs_articles, 5);
  assert.equal(release.published.blog_articles, 2);
  assert.equal(release.published_page_pairs, 35);
  assert.equal(release.markdown_pages, 70);
  // -2: understand-agent-activity was taken down (Owner 2026-11-24, site map option A).
  // -2: the quick start no longer has its "Skills your Agent can use" section (Owner 2026-11-24).
  // +2: check-connection added the direct fixed-IP / domain section in zh and en (Owner 2026-12-12).
  // -16: 4 duplicate *-full guides consolidated into their canonical pages with noindex redirects (Owner 2026-12-13).
  // -6: removed send-images-and-media, recover-from-a-host-runtime-error, and merged continue-from-phone into connect-phone-again (Owner 2026-12-13).
  // +8: added managed-relay-usage guide (page + 3 headings in en and zh) and how-oysterun-connects blog (Owner 2026-12-14).
  // +16: P835 added report-a-bug guide (page + headings in en and zh) and sidebar-header-controls heading in get-to-know-oysterun-screen (Owner 2026-12-18).
  // +14: P100 P0 fixes added usage-dashboard guide (page + 4 headings in en and zh) and 2 subsections in set-default-models (Owner 2026-12-19).
  // +18: P852 added self-hosted-https-domain guide (page + 8 headings in en and zh, incl. §2.4 forwarding & HTTPS-vs-HTTP sections).
  // +4: P879 added Finder replacement & legacy macOS migration headings in update-and-restart (en and zh).
  assert.equal(release.search_entries, 208);
  assert.equal(release.tutorial_routes, 0);
  assert.equal(release.drafts_emitted, 0);
}

async function verifyR2StrayFileCleanBuild() {
  await withTempRoot(async (root) => {
    const cleanDir = path.join(root, "clean-site");
    const dirtyDir = path.join(root, "dirty-site");
    await buildSite({ repoRoot: REPO_ROOT, siteRoot: cleanDir });

    await fs.mkdir(path.join(dirtyDir, "stale-old-route"), { recursive: true });
    await fs.writeFile(path.join(dirtyDir, ".DS_Store"), "junk-ds-store");
    await fs.writeFile(path.join(dirtyDir, "stale-old-route", "index.html"), "<html>stale</html>");
    await fs.writeFile(path.join(dirtyDir, "stray-untracked-file.txt"), "must-not-survive");

    await buildSite({ repoRoot: REPO_ROOT, siteRoot: dirtyDir });

    assert.equal(await pathExists(path.join(dirtyDir, ".DS_Store")), false, "R2: stray .DS_Store must be purged");
    assert.equal(await pathExists(path.join(dirtyDir, "stale-old-route")), false, "R2: stray stale-old-route must be purged");
    assert.equal(await pathExists(path.join(dirtyDir, "stray-untracked-file.txt")), false, "R2: stray file must be purged");
    const [cleanManifest, dirtyManifest] = await Promise.all([fileManifest(cleanDir), fileManifest(dirtyDir)]);
    assert.deepEqual(dirtyManifest, cleanManifest, "R2: rebuilt dirty siteRoot must match clean build byte-for-byte");
    await verifyStaticSiteRelease({ siteRoot: dirtyDir });
  });
}

async function main() {
  await verifyCanonicalDraftsAndMigration();
  await verifyExecutableExamplesAndInit();
  await verifyValidationFailures();
  await verifyOptionalCoverFallback();
  await verifyScreenshotFirstTutorialContract();
  await verifyBuildOrderingDraftsAndDeterminism();
  await verifyPreviewImportAndRemove();
  await verifyP132RepositoryBuildAndSharedShell();
  await verifyR2StrayFileCleanBuild();
  console.log("Static site V2 shared-shell content checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
