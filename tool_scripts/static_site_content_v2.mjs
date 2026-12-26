import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { imageSize } from "image-size";
import { parse, parseFragment } from "parse5";
import postcss from "postcss";
import selectorParser from "postcss-selector-parser";
import {
  buildPublishedPageInventory,
  metadataLinks,
  readP132PublicSiteContract,
  socialMetadata
} from "./static_site_p132.mjs";

export const CONTENT_SCHEMA = "oysterun.static_content_bundle.v2";
export const SHELL_VERSION = "oysterun.static_site_shell.v3";
export const PREVIEW_SCHEMA = "oysterun.static_content_preview_manifest.v2";
export const PUBLICATION_SCREENSHOT_SCHEMA = "oysterun.publication_screenshot_manifest.v1";
export const SCREENSHOT_FIRST_EFFECTIVE_DATE = "2026-08-26";
export const LANGUAGE_CONFIG = Object.freeze({
  zh: Object.freeze({
    htmlLang: "zh-Hant",
    path: "zh/article.html",
    shortLabel: "繁中"
  }),
  en: Object.freeze({
    htmlLang: "en",
    path: "en/article.html",
    shortLabel: "EN"
  })
});

export const SITE_NAVIGATION = Object.freeze([
  Object.freeze({ key: "getting-started", label: "Getting Started", labels: Object.freeze({ en: "Getting Started", zh: "開始使用" }), href: "/getting-started/:locale/index.html" }),
  Object.freeze({ key: "guides", label: "Guides", labels: Object.freeze({ en: "Guides", zh: "使用指南" }), href: "/guides/:locale/index.html" }),
  Object.freeze({ key: "tutorials", label: "Tutorials", labels: Object.freeze({ en: "Tutorials", zh: "教學" }), href: "/tutorials/:locale/index.html" }),
  Object.freeze({ key: "faq", label: "FAQ", labels: Object.freeze({ en: "FAQ", zh: "常見問題" }), href: "/faq/:locale/index.html" }),
  Object.freeze({ key: "blog", label: "Blog", labels: Object.freeze({ en: "Blog", zh: "網誌" }), href: "/blog/:locale/index.html" })
]);

const MODULE_PATH = fileURLToPath(import.meta.url);
const MODULE_DIR = path.dirname(MODULE_PATH);
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, "..");
export const DEFAULT_SOURCE_ROOT = path.join(
  DEFAULT_REPO_ROOT,
  "static",
  "site_source",
  "content"
);
export const DEFAULT_SITE_ROOT = path.join(DEFAULT_REPO_ROOT, "static", "site");

const LANGUAGE_KEYS = Object.keys(LANGUAGE_CONFIG);
const ROOT_ENTRY_NAMES = new Set(["content.json", "zh", "en", "assets"]);
const ARTICLE_FORBIDDEN_TAGS = new Set([
  "html",
  "head",
  "body",
  "title",
  "meta",
  "link",
  "base",
  "header",
  "nav",
  "main",
  "footer",
  "h1",
  "script",
  "style",
  "form"
]);
const COMPONENT_FORBIDDEN_TAGS = new Set([
  "html",
  "head",
  "body",
  "title",
  "meta",
  "link",
  "base",
  "header",
  "nav",
  "main",
  "footer",
  "h1",
  "script",
  "style",
  "form",
  "iframe",
  "object",
  "embed"
]);
const KNOWN_SITE_NAVIGATION_PATHS = new Set([
  "/",
  "/index.html",
  "/en/index.html",
  "/zh/index.html",
  "/getting-started/en/index.html",
  "/getting-started/zh/index.html",
  "/getting-started/how-oysterun-works/en/index.html",
  "/getting-started/how-oysterun-works/zh/index.html",
  "/getting-started/install/en/index.html",
  "/getting-started/install/zh/index.html",
  "/guides/en/index.html",
  "/guides/zh/index.html",
  "/guides/report-a-bug/en/index.html",
  "/guides/report-a-bug/zh/index.html",
  "/tutorials/en/index.html",
  "/tutorials/zh/index.html",
  "/blog",
  "/blog/",
  "/blog/index.html",
  "/blog/en/index.html",
  "/blog/zh/index.html",
  "/faq/en/index.html",
  "/faq/zh/index.html",
  "/privacy",
  "/privacy/",
  "/privacy/index.html",
  "/privacy/en/index.html",
  "/privacy/zh/index.html",
  "/login",
  "/login/",
  "/login/index.html"
]);
const YOUTUBE_EMBED_HOSTS = new Set([
  "www.youtube.com",
  "www.youtube-nocookie.com"
]);
const MARKDOWN_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".mdown",
  ".mkd",
  ".mkdn"
]);
const TEXT_EXTENSIONS = new Set([
  ".css",
  ".csv",
  ".htm",
  ".html",
  ".js",
  ".json",
  ".jsonl",
  ".map",
  ".mjs",
  ".svg",
  ".txt",
  ".webmanifest",
  ".xml"
]);
const COVER_TYPES = new Map([
  [".png", "png"],
  [".jpg", "jpg"],
  [".jpeg", "jpg"],
  [".webp", "webp"],
  [".svg", "svg"]
]);
const SHELL_CLASS_NAMES = new Set([
  "site-shell",
  "topbar",
  "brand",
  "nav",
  "language-toggle",
  "footer",
  "shared-gutter",
  "article-shell"
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, allowed, sourceLabel) {
  const actual = Object.keys(value).sort();
  const accepted = [...allowed].sort();
  invariant(
    actual.every((key) => accepted.includes(key)),
    `Unknown field in ${sourceLabel}: ${actual.find((key) => !accepted.includes(key))}`
  );
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function normalizeVisibleText(value) {
  return String(value).replace(/\s+/gu, " ").trim();
}

function attrs(node) {
  return new Map((node.attrs || []).map((item) => [item.name, item.value]));
}

function getAttr(node, name) {
  return attrs(node).get(name);
}

function hasAttr(node, name) {
  return attrs(node).has(name);
}

function textContent(node) {
  if (node.nodeName === "#text") return node.value || "";
  const children = [
    ...(node.childNodes || []),
    ...(node.content?.childNodes || [])
  ];
  return children.map((child) => textContent(child)).join("");
}

function walk(node, visit, parent = null) {
  visit(node, parent);
  for (const child of node.childNodes || []) walk(child, visit, node);
  if (node.content) walk(node.content, visit, node);
}

function elements(document, tagName = null) {
  const matches = [];
  walk(document, (node) => {
    if (node.tagName && (!tagName || node.tagName === tagName)) matches.push(node);
  });
  return matches;
}

function parseDocument(html, sourcePath) {
  const errors = [];
  const document = parse(html, {
    onParseError: (error) => errors.push(error),
    sourceCodeLocationInfo: true
  });
  invariant(
    errors.length === 0,
    `Invalid HTML in ${sourcePath}: ${errors
      .map((error) => `${error.code}@${error.startLine}:${error.startCol}`)
      .join(", ")}`
  );
  return document;
}

function parseArticleFragment(html, sourcePath) {
  invariant(!/<!doctype\b|<\/?(?:html|head|body)\b/iu.test(html), `Complete-page markup is forbidden in article fragment ${sourcePath}`);
  const errors = [];
  const fragment = parseFragment(html, {
    onParseError: (error) => errors.push(error),
    sourceCodeLocationInfo: true
  });
  invariant(
    errors.length === 0,
    `Invalid HTML fragment in ${sourcePath}: ${errors
      .map((error) => `${error.code}@${error.startLine}:${error.startCol}`)
      .join(", ")}`
  );
  const significant = (fragment.childNodes || []).filter(
    (node) => node.nodeName !== "#text" || normalizeVisibleText(node.value).length > 0
  );
  invariant(
    significant.length === 1 && significant[0].tagName === "div",
    `Article fragment must contain exactly one top-level div in ${sourcePath}`
  );
  invariant(
    hasAttr(significant[0], "data-oysterun-article-body"),
    `Article fragment root must use data-oysterun-article-body in ${sourcePath}`
  );
  return { fragment, root: significant[0] };
}

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function stripTrailingWhitespace(value) {
  return String(value).replace(/[ \t]+$/gmu, "");
}

function escapeScriptText(value) {
  return String(value)
    .replaceAll("</script", "<\\/script")
    .replaceAll("<!--", "<\\!--");
}

export function validateSlug(value, sourceLabel = "slug") {
  const slug = String(value || "");
  invariant(
    slug.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug),
    `Unsafe or non-canonical slug "${slug}" in ${sourceLabel}`
  );
  return slug;
}

export async function pathExists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

export function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function sha256File(filePath) {
  return sha256Bytes(await fs.readFile(filePath));
}

function validateDate(value, sourcePath) {
  const text = String(value || "");
  invariant(/^\d{4}-\d{2}-\d{2}$/.test(text), `Invalid date "${text}" in ${sourcePath}`);
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  invariant(
    date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day,
    `Invalid calendar date "${text}" in ${sourcePath}`
  );
  return text;
}

function validateContentId(value, sourcePath) {
  const contentId = String(value || "").trim();
  invariant(contentId.length > 0 && contentId.length <= 160, `Invalid content_id in ${sourcePath}`);
  invariant(!/[\u0000-\u001f/\\]/.test(contentId), `Unsafe content_id "${contentId}" in ${sourcePath}`);
  return contentId;
}

function validateLanguageMetadata(value, language, sourcePath, { coverRequired }) {
  invariant(isPlainObject(value), `languages.${language} must be an object in ${sourcePath}`);
  exactKeys(value, ["path", "title", "description", "cover_alt"], `languages.${language} in ${sourcePath}`);
  const expectedPath = LANGUAGE_CONFIG[language].path;
  invariant(value.path === expectedPath, `languages.${language}.path must be "${expectedPath}" in ${sourcePath}`);
  const title = String(value.title || "").trim();
  const description = String(value.description || "").trim();
  const coverAlt = String(value.cover_alt || "").trim();
  invariant(title, `languages.${language}.title is required in ${sourcePath}`);
  invariant(description, `languages.${language}.description is required in ${sourcePath}`);
  if (coverRequired) invariant(coverAlt, `languages.${language}.cover_alt is required in ${sourcePath}`);
  else invariant(!coverAlt, `languages.${language}.cover_alt must be omitted without cover_image in ${sourcePath}`);
  return {
    language,
    htmlLang: LANGUAGE_CONFIG[language].htmlLang,
    path: expectedPath,
    title,
    description,
    coverAlt
  };
}

function validateCoverMetadata(value, sourcePath) {
  invariant(isPlainObject(value), `cover_image must be an object in ${sourcePath}`);
  exactKeys(value, ["path", "width", "height", "focal_point"], `cover_image in ${sourcePath}`);
  const coverPath = String(value.path || "");
  invariant(
    /^assets\/[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(coverPath) && !coverPath.includes(".."),
    `cover_image.path must be a safe bundle-local asset in ${sourcePath}`
  );
  invariant(Number.isInteger(value.width) && value.width >= 1200, `cover_image.width must be at least 1200 in ${sourcePath}`);
  invariant(Number.isInteger(value.height) && value.height >= 675, `cover_image.height must be at least 675 in ${sourcePath}`);
  invariant(
    Math.abs(value.width / value.height - 16 / 9) <= 0.01,
    `cover_image must use a 16:9 ratio in ${sourcePath}`
  );
  let focalPoint = { x: 0.5, y: 0.5 };
  if (value.focal_point !== undefined) {
    invariant(isPlainObject(value.focal_point), `cover_image.focal_point must be an object in ${sourcePath}`);
    exactKeys(value.focal_point, ["x", "y"], `cover_image.focal_point in ${sourcePath}`);
    invariant(
      Number.isFinite(value.focal_point.x) && value.focal_point.x >= 0 && value.focal_point.x <= 1 &&
        Number.isFinite(value.focal_point.y) && value.focal_point.y >= 0 && value.focal_point.y <= 1,
      `cover_image.focal_point values must be between 0 and 1 in ${sourcePath}`
    );
    focalPoint = { x: value.focal_point.x, y: value.focal_point.y };
  }
  return { path: coverPath, width: value.width, height: value.height, focalPoint };
}

function validateInteractiveMetadata(value, languages, sourcePath) {
  if (value === undefined) return new Map();
  invariant(isPlainObject(value), `interactive_components must be an object in ${sourcePath}`);
  const result = new Map();
  for (const componentId of Object.keys(value).sort()) {
    validateSlug(componentId, `${sourcePath} interactive component`);
    const item = value[componentId];
    invariant(isPlainObject(item), `interactive component ${componentId} must be an object in ${sourcePath}`);
    exactKeys(item, ["path", "height", "titles"], `interactive component ${componentId} in ${sourcePath}`);
    invariant(
      item.path === `assets/interactive/${componentId}`,
      `interactive component ${componentId} path must be assets/interactive/${componentId} in ${sourcePath}`
    );
    invariant(Number.isInteger(item.height) && item.height >= 240 && item.height <= 720, `interactive component ${componentId} height must be 240..720 in ${sourcePath}`);
    invariant(isPlainObject(item.titles), `interactive component ${componentId} titles are required in ${sourcePath}`);
    exactKeys(item.titles, [...languages.keys()], `interactive component ${componentId} titles in ${sourcePath}`);
    const titles = new Map();
    for (const language of languages.keys()) {
      const title = String(item.titles[language] || "").trim();
      invariant(title, `interactive component ${componentId} requires a ${language} title in ${sourcePath}`);
      titles.set(language, title);
    }
    result.set(componentId, {
      componentId,
      path: item.path,
      height: item.height,
      titles
    });
  }
  return result;
}

function validateContentJson(value, { sourcePath, expectedSlug, expectedContentType, expectedState }) {
  invariant(isPlainObject(value), `content.json must be an object: ${sourcePath}`);
  exactKeys(
    value,
    ["schema", "slug", "content_type", "content_id", "layout", "date", "status", "order", "cover_image", "languages", "interactive_components", "publication_screenshot_manifest"],
    sourcePath
  );
  invariant(value.schema === CONTENT_SCHEMA, `Unsupported content schema in ${sourcePath}: ${value.schema}`);
  const slug = validateSlug(value.slug, sourcePath);
  invariant(slug === expectedSlug, `content.json slug "${slug}" does not match folder "${expectedSlug}"`);
  invariant(value.content_type === expectedContentType, `Expected content_type "${expectedContentType}" in ${sourcePath}`);
  invariant(value.layout === "article", `content.json layout must be "article" in ${sourcePath}`);
  const contentId = validateContentId(value.content_id, sourcePath);
  const date = validateDate(value.date, sourcePath);
  invariant(value.status === expectedState, `content.json status "${value.status}" does not match folder state "${expectedState}" in ${sourcePath}`);
  invariant(Number.isInteger(value.order), `content.json order must be an integer in ${sourcePath}`);
  invariant(isPlainObject(value.languages), `content.json languages must be an object in ${sourcePath}`);
  const languageKeys = Object.keys(value.languages).sort();
  invariant(languageKeys.length > 0, `content.json must declare at least one language in ${sourcePath}`);
  for (const language of languageKeys) {
    invariant(LANGUAGE_KEYS.includes(language), `Unsupported language "${language}" in ${sourcePath}`);
  }
  if (expectedState === "published") {
    invariant(
      languageKeys.length === LANGUAGE_KEYS.length && LANGUAGE_KEYS.every((language) => languageKeys.includes(language)),
      `Published bundle requires both zh and en in ${sourcePath}`
    );
  }
  const cover = value.cover_image === undefined ? null : validateCoverMetadata(value.cover_image, sourcePath);
  const languages = new Map(languageKeys.map((language) => [language, validateLanguageMetadata(
    value.languages[language],
    language,
    sourcePath,
    { coverRequired: cover !== null }
  )]));
  const interactiveComponents = validateInteractiveMetadata(value.interactive_components, languages, sourcePath);
  const screenshotFirstRequired = expectedContentType === "tutorial" && date >= SCREENSHOT_FIRST_EFFECTIVE_DATE;
  const publicationScreenshotManifest = value.publication_screenshot_manifest === undefined
    ? null
    : String(value.publication_screenshot_manifest);
  if (screenshotFirstRequired) {
    invariant(
      publicationScreenshotManifest === "assets/publication-screenshots.json",
      `Screenshot-first Tutorial requires publication_screenshot_manifest "assets/publication-screenshots.json" in ${sourcePath}`
    );
  } else if (publicationScreenshotManifest !== null) {
    invariant(
      publicationScreenshotManifest === "assets/publication-screenshots.json",
      `publication_screenshot_manifest must be "assets/publication-screenshots.json" in ${sourcePath}`
    );
  }
  return {
    schema: CONTENT_SCHEMA,
    slug,
    contentType: expectedContentType,
    contentId,
    layout: "article",
    date,
    status: expectedState,
    order: value.order,
    cover,
    languages,
    interactiveComponents,
    screenshotFirstRequired,
    publicationScreenshotManifest,
    raw: value
  };
}

function validateRelativeFileName(relativePath, sourceDir) {
  invariant(relativePath && !relativePath.includes("\\") && !relativePath.includes("\u0000"), `Unsafe bundle path "${relativePath}" in ${sourceDir}`);
  const segments = relativePath.split("/");
  invariant(
    segments.every((segment) => segment && segment !== "." && segment !== ".." && !segment.startsWith(".")),
    `Hidden or unsafe bundle path "${relativePath}" in ${sourceDir}`
  );
  invariant(!MARKDOWN_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase()), `Markdown article source is not allowed: ${relativePath}`);
}

function validateAllowedBundlePath(relativePath, sourceDir) {
  const segments = relativePath.split("/");
  if (segments.length === 1) {
    invariant(segments[0] === "content.json", `Unlisted bundle root file "${relativePath}" in ${sourceDir}`);
    return;
  }
  if (segments[0] === "zh" || segments[0] === "en") {
    invariant(segments.length === 2 && segments[1] === "article.html", `Language folders may contain only article.html: ${relativePath}`);
    return;
  }
  invariant(segments[0] === "assets", `Unlisted bundle path "${relativePath}" in ${sourceDir}`);
}

async function inventoryBundle(sourceDir) {
  const rootStat = await fs.lstat(sourceDir);
  invariant(rootStat.isDirectory() && !rootStat.isSymbolicLink(), `Bundle must be a real directory: ${sourceDir}`);
  const files = [];
  async function visit(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const target = path.join(folder, entry.name);
      const relativePath = toPosix(path.relative(sourceDir, target));
      validateRelativeFileName(relativePath, sourceDir);
      const stat = await fs.lstat(target);
      invariant(!stat.isSymbolicLink(), `Symlink is not allowed in content bundle: ${target}`);
      if (stat.isDirectory()) {
        const rootName = relativePath.split("/")[0];
        invariant(ROOT_ENTRY_NAMES.has(rootName) && rootName !== "content.json", `Unlisted bundle directory "${relativePath}" in ${sourceDir}`);
        if (rootName === "zh" || rootName === "en") {
          invariant(relativePath === rootName, `Nested language directory is not allowed: ${relativePath}`);
        }
        await visit(target);
        continue;
      }
      invariant(stat.isFile(), `Only regular files are allowed in content bundle: ${target}`);
      validateAllowedBundlePath(relativePath, sourceDir);
      const bytes = await fs.readFile(target);
      files.push({
        path: relativePath,
        absolutePath: target,
        size: bytes.length,
        sha256: sha256Bytes(bytes)
      });
    }
  }
  await visit(sourceDir);
  invariant(files.some((file) => file.path === "content.json"), `Missing content.json in ${sourceDir}`);
  return files;
}

function validatePublicHttpsUrl(reference, sourceLabel) {
  let url;
  try {
    url = new URL(reference);
  } catch {
    throw new Error(`Invalid external URL "${reference}" in ${sourceLabel}`);
  }
  invariant(url.protocol === "https:", `External URL must use HTTPS in ${sourceLabel}: ${reference}`);
  invariant(!url.username && !url.password, `URL credentials are forbidden in ${sourceLabel}: ${reference}`);
  invariant(!url.port || url.port === "443", `Nonstandard URL port is forbidden in ${sourceLabel}: ${reference}`);
  const hostname = url.hostname.toLowerCase();
  invariant(
    hostname && !net.isIP(hostname) && hostname !== "localhost" && !hostname.endsWith(".localhost") && !hostname.endsWith(".local") && !hostname.endsWith(".internal") && !hostname.endsWith(".lan"),
    `Private or IP-literal Host URL is forbidden in ${sourceLabel}: ${reference}`
  );
  for (const key of url.searchParams.keys()) {
    invariant(!/^(?:access_token|api_?key|password|secret|token)$/i.test(key), `Credential-bearing URL query is forbidden in ${sourceLabel}: ${reference}`);
  }
  return url;
}

function validateHighRiskText(text, sourceLabel) {
  const forbiddenPatterns = [
    [/\bfile:\/\//iu, "file URL"],
    [/(?:^|[\s"'=(])\/(?:Users|home|root|private\/var)\//gmu, "local absolute path"],
    [/[A-Za-z]:\\Users\\/giu, "Windows local absolute path"],
    [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/giu, "private key"],
    [/\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/gu, "GitHub token"],
    [/\bsk-[A-Za-z0-9_-]{20,}\b/gu, "API token"]
  ];
  for (const [pattern, label] of forbiddenPatterns) {
    invariant(!pattern.test(text), `Forbidden ${label} in bundle text file: ${sourceLabel}`);
  }
}

function validateLocalAssetReference(reference, { bundle, sourceLabel, baseSourcePath }) {
  invariant(!reference.startsWith("//"), `Protocol-relative URL is forbidden in ${sourceLabel}: ${reference}`);
  let url;
  try {
    url = new URL(reference, `https://bundle.invalid/${baseSourcePath}`);
  } catch {
    throw new Error(`Invalid local reference "${reference}" in ${sourceLabel}`);
  }
  invariant(url.origin === "https://bundle.invalid", `Invalid local reference origin in ${sourceLabel}: ${reference}`);
  const decoded = decodeURIComponent(url.pathname);
  invariant(!decoded.includes("\\") && !decoded.includes("\u0000"), `Unsafe local reference in ${sourceLabel}: ${reference}`);
  const relativePath = path.posix.normalize(decoded.replace(/^\//u, ""));
  invariant(bundle.fileByPath.has(relativePath), `Missing bundle file "${relativePath}" referenced by ${sourceLabel}`);
  return relativePath;
}

function validateArticleReference(reference, { bundle, sourceLabel, baseSourcePath, tagName, attributeName, node }) {
  const value = String(reference || "").trim();
  invariant(value, `Empty ${attributeName} in ${sourceLabel}`);
  if (value.startsWith("#")) return;
  if (/^mailto:/iu.test(value)) {
    invariant(tagName === "a" && attributeName === "href", `mailto is allowed only for article navigation in ${sourceLabel}`);
    return;
  }
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)) {
    const url = validatePublicHttpsUrl(value, sourceLabel);
    if (tagName === "iframe" && attributeName === "src") {
      invariant(
        YOUTUBE_EMBED_HOSTS.has(url.hostname.toLowerCase()) && url.pathname.startsWith("/embed/") && url.pathname.length > "/embed/".length,
        `Unsupported iframe embed URL in ${sourceLabel}: ${reference}`
      );
      return;
    }
    invariant(tagName === "a" && attributeName === "href", `Remote article dependency is forbidden in ${sourceLabel}: ${reference}`);
    return;
  }
  if (value.startsWith("/")) {
    const url = new URL(value, "https://bundle.invalid");
    invariant(
      tagName === "a" && attributeName === "href" && KNOWN_SITE_NAVIGATION_PATHS.has(url.pathname),
      `Local reference escapes the bundle in ${sourceLabel}: ${reference}`
    );
    return;
  }
  validateLocalAssetReference(value, { bundle, sourceLabel, baseSourcePath });
}

function srcsetReferences(value, sourceLabel) {
  return String(value).split(",").map((item) => item.trim()).filter(Boolean).map((item) => {
    const match = item.match(/^(\S+)(?:\s+.+)?$/u);
    invariant(match, `Invalid srcset in ${sourceLabel}: ${value}`);
    return match[1];
  });
}

function cssUrlReferences(value) {
  const references = [];
  const pattern = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s][^)]*?))\s*\)/giu;
  for (const match of String(value).matchAll(pattern)) references.push(match[1] ?? match[2] ?? match[3]);
  return references;
}

function validateCssDeclarationSafety(decl, sourceLabel) {
  const property = String(decl.prop || "").toLowerCase();
  const value = String(decl.value || "");
  invariant(property !== "all", `CSS all is forbidden in ${sourceLabel}`);
  invariant(property !== "behavior", `CSS behavior is forbidden in ${sourceLabel}`);
  invariant(!(property === "position" && /^(?:fixed|sticky)$/iu.test(value.trim())), `Fixed or sticky article CSS is forbidden in ${sourceLabel}`);
  invariant(!(property === "z-index" && Number(value) > 10), `High article z-index is forbidden in ${sourceLabel}`);
  if (property.startsWith("--")) {
    invariant(property.startsWith("--article-"), `Only --article-* custom properties may be authored in ${sourceLabel}`);
  }
}

function validateArticleSelector(selector, sourceLabel) {
  selectorParser((root) => {
    root.each((entry) => {
      const first = entry.nodes.find((node) => node.type !== "comment");
      invariant(
        first?.type === "attribute" && first.attribute === "data-oysterun-article-body" && !first.operator,
        `Every article CSS selector must start with [data-oysterun-article-body] in ${sourceLabel}: ${selector}`
      );
      entry.walkClasses((classNode) => {
        invariant(!SHELL_CLASS_NAMES.has(classNode.value), `Shell class .${classNode.value} is forbidden in ${sourceLabel}`);
      });
      entry.walkPseudos((pseudo) => {
        invariant(pseudo.value !== ":root", `:root is forbidden in ${sourceLabel}`);
      });
    });
  }).processSync(selector);
}

function validateArticleCss(css, { bundle, sourceLabel }) {
  let root;
  try {
    root = postcss.parse(css, { from: sourceLabel });
  } catch (error) {
    throw new Error(`Invalid CSS in ${sourceLabel}: ${error.message}`);
  }
  root.walkAtRules((rule) => {
    invariant(["media", "supports", "container", "layer"].includes(rule.name.toLowerCase()), `Unsupported article CSS at-rule @${rule.name} in ${sourceLabel}`);
  });
  root.walkRules((rule) => validateArticleSelector(rule.selector, sourceLabel));
  root.walkDecls((decl) => {
    validateCssDeclarationSafety(decl, sourceLabel);
    for (const reference of cssUrlReferences(decl.value)) {
      if (String(reference).startsWith("#") || String(reference).startsWith("data:")) continue;
      invariant(!/^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(reference), `Remote CSS dependency is forbidden in ${sourceLabel}: ${reference}`);
      validateLocalAssetReference(reference, {
        bundle,
        sourceLabel,
        baseSourcePath: "assets/article.css"
      });
    }
  });
  validateHighRiskText(css, sourceLabel);
}

function validateInlineStyle(style, sourceLabel) {
  let root;
  try {
    root = postcss.parse(`x{${style}}`, { from: sourceLabel });
  } catch (error) {
    throw new Error(`Invalid style attribute in ${sourceLabel}: ${error.message}`);
  }
  root.walkDecls((decl) => {
    validateCssDeclarationSafety(decl, sourceLabel);
    invariant(cssUrlReferences(decl.value).length === 0, `url() is forbidden in article style attributes: ${sourceLabel}`);
  });
}

function nodeHasAncestor(node, predicate) {
  let current = node.parentNode;
  while (current) {
    if (predicate(current)) return true;
    current = current.parentNode;
  }
  return false;
}

function validateArticleFragment(html, { bundle, language, sourcePath, relativePath }) {
  const { fragment } = parseArticleFragment(html, sourcePath);
  const headingIds = new Set();
  const headings = [];
  let hasPrimaryHeading = false;
  const placeholders = [];
  const componentFallbacks = new Set();
  walk(fragment, (node) => {
    if (!node.tagName) return;
    const isSvgTitle = node.tagName === "title" && node.namespaceURI === "http://www.w3.org/2000/svg";
    invariant(isSvgTitle || !ARTICLE_FORBIDDEN_TAGS.has(node.tagName), `Shell-owned or unsafe <${node.tagName}> is forbidden in ${sourcePath}`);
    for (const attribute of node.attrs || []) {
      invariant(!/^on/iu.test(attribute.name), `Event-handler attribute ${attribute.name} is forbidden in ${sourcePath}`);
      invariant(attribute.name !== "srcdoc", `srcdoc is forbidden in ${sourcePath}`);
      if (attribute.name === "style") validateInlineStyle(attribute.value, `${sourcePath} ${node.tagName}[style]`);
    }
    if (["h2", "h3"].includes(node.tagName)) {
      const id = String(getAttr(node, "id") || "");
      const label = normalizeVisibleText(textContent(node));
      invariant(id && !/[\s"'<>#?]/u.test(id), `${node.tagName} requires a safe non-empty id in ${sourcePath}`);
      invariant(!headingIds.has(id), `Duplicate heading id "${id}" in ${sourcePath}`);
      invariant(label, `${node.tagName} requires visible text in ${sourcePath}`);
      if (node.tagName === "h2") hasPrimaryHeading = true;
      invariant(node.tagName !== "h3" || hasPrimaryHeading, `h3 requires a preceding h2 in ${sourcePath}`);
      headingIds.add(id);
      headings.push({ level: Number(node.tagName.slice(1)), id, text: label });
    }
    if (node.tagName === "iframe") {
      invariant(getAttr(node, "src") && !hasAttr(node, "srcdoc"), `YouTube iframe must use an explicit src in ${sourcePath}`);
      invariant(getAttr(node, "title"), `YouTube iframe requires a title in ${sourcePath}`);
    }
    const componentId = getAttr(node, "data-oysterun-interactive-frame");
    if (componentId !== undefined) {
      validateSlug(componentId, `${sourcePath} interactive placeholder`);
      invariant(node.tagName === "div", `Interactive placeholder must be a div in ${sourcePath}`);
      invariant(bundle.interactiveComponents.has(componentId), `Undeclared interactive component "${componentId}" in ${sourcePath}`);
      invariant(nodeHasAncestor(node, (ancestor) => ancestor.tagName === "figure" && hasAttr(ancestor, "data-oysterun-interactive-figure")), `Interactive component ${componentId} must be inside data-oysterun-interactive-figure in ${sourcePath}`);
      placeholders.push({
        componentId,
        startOffset: node.sourceCodeLocation?.startOffset,
        endOffset: node.sourceCodeLocation?.endOffset
      });
    }
    if (hasAttr(node, "data-oysterun-interactive-fallback")) {
      invariant(["table", "div", "p"].includes(node.tagName), `Interactive fallback must be semantic table or text in ${sourcePath}`);
      const figure = nodeHasAncestor(node, (ancestor) => {
        if (ancestor.tagName === "figure" && hasAttr(ancestor, "data-oysterun-interactive-figure")) {
          const frame = elements(ancestor).find((item) => hasAttr(item, "data-oysterun-interactive-frame"));
          if (frame) componentFallbacks.add(getAttr(frame, "data-oysterun-interactive-frame"));
          return true;
        }
        return false;
      });
      invariant(figure, `Interactive fallback must be inside its figure in ${sourcePath}`);
    }
    const referenceAttributes = new Set(["data", "href", "poster", "src", "srcset"]);
    for (const attribute of node.attrs || []) {
      if (!referenceAttributes.has(attribute.name)) continue;
      if (attribute.name === "srcset") {
        for (const reference of srcsetReferences(attribute.value, sourcePath)) {
          validateArticleReference(reference, { bundle, sourceLabel: `${sourcePath} ${node.tagName}[srcset]`, baseSourcePath: relativePath, tagName: node.tagName, attributeName: "srcset", node });
        }
      } else {
        validateArticleReference(attribute.value, { bundle, sourceLabel: `${sourcePath} ${node.tagName}[${attribute.name}]`, baseSourcePath: relativePath, tagName: node.tagName, attributeName: attribute.name, node });
      }
    }
  });
  for (const placeholder of placeholders) {
    invariant(Number.isInteger(placeholder.startOffset) && Number.isInteger(placeholder.endOffset), `Cannot locate interactive placeholder in ${sourcePath}`);
    invariant(componentFallbacks.has(placeholder.componentId), `Interactive component ${placeholder.componentId} requires a semantic fallback in ${sourcePath}`);
  }
  for (const componentId of bundle.interactiveComponents.keys()) {
    invariant(placeholders.some((item) => item.componentId === componentId), `Declared interactive component ${componentId} is not used in ${sourcePath}`);
  }
  validateHighRiskText(html, sourcePath);
  return { fragment, headings, placeholders, relativePath, language };
}

function validateComponentTextNoRemote(text, sourceLabel) {
  validateHighRiskText(text, sourceLabel);
  invariant(!/\b(?:https?:|wss?:|file:|data:text\/html)/iu.test(text), `Remote or executable URL is forbidden in interactive component: ${sourceLabel}`);
}

function validateComponentJs(js, sourceLabel) {
  validateComponentTextNoRemote(js, sourceLabel);
  const forbidden = [
    [/\bfetch\s*\(/u, "fetch"],
    [/\bXMLHttpRequest\b/u, "XMLHttpRequest"],
    [/\bWebSocket\b/u, "WebSocket"],
    [/\bEventSource\b/u, "EventSource"],
    [/\bserviceWorker\b/u, "serviceWorker"],
    [/\b(?:localStorage|sessionStorage|indexedDB)\b/u, "persistent storage"],
    [/\bdocument\.cookie\b/u, "cookie access"],
    [/\bwindow\.(?:parent|top|opener)\b/u, "parent window access"],
    [/\bpostMessage\s*\(/u, "postMessage"],
    [/\b(?:eval|Function)\s*\(/u, "dynamic code"],
    [/\bimport\s*\(/u, "dynamic import"],
    [/\b(?:setTimeout|setInterval|requestAnimationFrame)\s*\(/u, "time-based execution"],
    [/\bDate\b/u, "current time"],
    [/\bMath\.random\b/u, "random data"],
    [/\bcrypto\.getRandomValues\b/u, "random data"]
  ];
  for (const [pattern, label] of forbidden) invariant(!pattern.test(js), `${label} is forbidden in interactive component JavaScript: ${sourceLabel}`);
}

function validateComponentCss(css, { component, bundle, sourceLabel }) {
  let root;
  try {
    root = postcss.parse(css, { from: sourceLabel });
  } catch (error) {
    throw new Error(`Invalid interactive CSS in ${sourceLabel}: ${error.message}`);
  }
  root.walkAtRules((rule) => invariant(["media", "supports"].includes(rule.name.toLowerCase()), `Unsupported interactive CSS at-rule @${rule.name} in ${sourceLabel}`));
  root.walkDecls((decl) => {
    for (const reference of cssUrlReferences(decl.value)) {
      invariant(!/^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(reference), `Remote interactive CSS dependency is forbidden in ${sourceLabel}: ${reference}`);
      const base = `${component.path}/component.css`;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(base), reference));
      invariant(resolved.startsWith(`${component.path}/`) && bundle.fileByPath.has(resolved), `Missing interactive CSS asset "${resolved}" in ${sourceLabel}`);
    }
  });
  validateComponentTextNoRemote(css, sourceLabel);
  return root;
}

function validateComponentLocalReference(reference, { component, bundle, sourceLabel, basePath }) {
  const value = String(reference || "").trim();
  invariant(value, `Empty interactive component reference in ${sourceLabel}`);
  if (value.startsWith("data:image/")) return;
  invariant(!/^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(value) && !value.startsWith("//") && !value.startsWith("/"), `Remote or absolute interactive component dependency is forbidden in ${sourceLabel}: ${reference}`);
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(basePath), value));
  invariant(resolved.startsWith(`${component.path}/`) && bundle.fileByPath.has(resolved), `Missing or escaping interactive component asset "${resolved}" in ${sourceLabel}`);
}

function validateComponentFragment(html, { component, bundle, sourceLabel }) {
  const errors = [];
  const fragment = parseFragment(html, { onParseError: (error) => errors.push(error), sourceCodeLocationInfo: true });
  invariant(errors.length === 0, `Invalid interactive component HTML in ${sourceLabel}`);
  const significant = (fragment.childNodes || []).filter((node) => node.nodeName !== "#text" || normalizeVisibleText(node.value));
  invariant(significant.length === 1 && significant[0].tagName === "div" && hasAttr(significant[0], "data-oysterun-interactive-root"), `Interactive component ${component.componentId} index.html must contain one data-oysterun-interactive-root div`);
  walk(fragment, (node) => {
    if (!node.tagName) return;
    invariant(!COMPONENT_FORBIDDEN_TAGS.has(node.tagName), `<${node.tagName}> is forbidden in interactive component ${component.componentId}`);
    for (const attribute of node.attrs || []) {
      invariant(!/^on/iu.test(attribute.name), `Event-handler attributes are forbidden in interactive component ${component.componentId}`);
      if (["src", "href", "data", "poster", "srcset"].includes(attribute.name)) {
        const references = attribute.name === "srcset" ? srcsetReferences(attribute.value, sourceLabel) : [attribute.value];
        for (const reference of references) validateComponentLocalReference(reference, {
          component,
          bundle,
          sourceLabel,
          basePath: `${component.path}/index.html`
        });
      }
    }
  });
  validateComponentTextNoRemote(html, sourceLabel);
  return html;
}

async function validateInteractiveComponents(bundle) {
  const validated = new Map();
  for (const [componentId, component] of bundle.interactiveComponents) {
    const requiredIndex = `${component.path}/index.html`;
    invariant(bundle.fileByPath.has(requiredIndex), `Missing ${requiredIndex} for interactive component ${componentId}`);
    const sourceFiles = bundle.files.filter((file) => file.path.startsWith(`${component.path}/`));
    const allowedRoot = new Set(["index.html", "component.css", "component.js", "data.json"]);
    const allowedAssetExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg"]);
    for (const file of sourceFiles) {
      const relative = file.path.slice(component.path.length + 1);
      if (!relative.includes("/") && allowedRoot.has(relative)) continue;
      invariant(
        relative.startsWith("assets/") && allowedAssetExtensions.has(path.posix.extname(relative).toLowerCase()),
        `Unsupported interactive component file ${file.path}; local media must be below assets/`
      );
    }
    const indexHtml = await fs.readFile(bundle.fileByPath.get(requiredIndex).absolutePath, "utf8");
    validateComponentFragment(indexHtml, { component, bundle, sourceLabel: bundle.fileByPath.get(requiredIndex).absolutePath });
    let css = "";
    const cssPath = `${component.path}/component.css`;
    if (bundle.fileByPath.has(cssPath)) {
      css = await fs.readFile(bundle.fileByPath.get(cssPath).absolutePath, "utf8");
      validateComponentCss(css, { component, bundle, sourceLabel: bundle.fileByPath.get(cssPath).absolutePath });
    }
    let js = "";
    const jsPath = `${component.path}/component.js`;
    if (bundle.fileByPath.has(jsPath)) {
      js = await fs.readFile(bundle.fileByPath.get(jsPath).absolutePath, "utf8");
      validateComponentJs(js, bundle.fileByPath.get(jsPath).absolutePath);
    }
    let data = null;
    const dataPath = `${component.path}/data.json`;
    if (bundle.fileByPath.has(dataPath)) {
      const raw = await fs.readFile(bundle.fileByPath.get(dataPath).absolutePath, "utf8");
      validateComponentTextNoRemote(raw, bundle.fileByPath.get(dataPath).absolutePath);
      try {
        data = JSON.parse(raw);
      } catch (error) {
        throw new Error(`Invalid interactive data JSON in ${dataPath}: ${error.message}`);
      }
    }
    validated.set(componentId, { ...component, indexHtml, css, js, data, sourceFiles });
  }
  return validated;
}

async function validateCoverFile(bundle) {
  if (bundle.cover === null) return null;
  const coverFile = bundle.fileByPath.get(bundle.cover.path);
  invariant(coverFile, `Missing cover image ${bundle.cover.path} in ${bundle.sourceDir}`);
  const extension = path.posix.extname(bundle.cover.path).toLowerCase();
  const expectedType = COVER_TYPES.get(extension);
  invariant(expectedType, `Unsupported cover image extension ${extension} in ${bundle.sourceDir}`);
  let decoded;
  try {
    decoded = imageSize(await fs.readFile(coverFile.absolutePath));
  } catch (error) {
    throw new Error(`Cannot decode cover image ${coverFile.absolutePath}: ${error.message}`);
  }
  invariant(decoded.type === expectedType, `Cover MIME/type mismatch for ${coverFile.absolutePath}: expected ${expectedType}, decoded ${decoded.type}`);
  invariant(decoded.width === bundle.cover.width && decoded.height === bundle.cover.height, `Cover dimensions do not match content.json for ${coverFile.absolutePath}`);
  invariant(decoded.width >= 1200 && decoded.height >= 675 && Math.abs(decoded.width / decoded.height - 16 / 9) <= 0.01, `Cover image must be at least 1200x675 and 16:9: ${coverFile.absolutePath}`);
  return { ...bundle.cover, size: coverFile.size, sha256: coverFile.sha256, type: decoded.type };
}

async function validateAssetFiles(bundle) {
  for (const file of bundle.files) {
    const extension = path.posix.extname(file.path).toLowerCase();
    if (!TEXT_EXTENSIONS.has(extension)) continue;
    const bytes = await fs.readFile(file.absolutePath);
    if (bytes.includes(0)) continue;
    const text = bytes.toString("utf8");
    validateHighRiskText(text, file.absolutePath);
  }
  const articleCss = bundle.fileByPath.get("assets/article.css");
  if (articleCss) {
    validateArticleCss(await fs.readFile(articleCss.absolutePath, "utf8"), {
      bundle,
      sourceLabel: articleCss.absolutePath
    });
  }
}

function validatePublicationScreenshotPlacement(value, { language, screenshotId, sourcePath }) {
  invariant(isPlainObject(value), `placements.${language} must be an object for ${screenshotId} in ${sourcePath}`);
  exactKeys(value, ["after_heading", "alt", "caption"], `placements.${language} for ${screenshotId} in ${sourcePath}`);
  const afterHeading = String(value.after_heading || "");
  const alt = normalizeVisibleText(value.alt);
  const caption = normalizeVisibleText(value.caption);
  invariant(afterHeading && !/[\s"'<>#?]/u.test(afterHeading), `Invalid placements.${language}.after_heading for ${screenshotId} in ${sourcePath}`);
  invariant(alt, `placements.${language}.alt is required for ${screenshotId} in ${sourcePath}`);
  invariant(caption, `placements.${language}.caption is required for ${screenshotId} in ${sourcePath}`);
  return { afterHeading, alt, caption };
}

function orderedElementNodes(fragment) {
  const result = [];
  walk(fragment, (node) => {
    if (node.tagName) result.push(node);
  });
  return result;
}

async function validatePublicationScreenshotManifest(bundle) {
  if (!bundle.publicationScreenshotManifest) {
    invariant(!bundle.screenshotFirstRequired, `Missing screenshot-first manifest in ${bundle.sourceDir}`);
    return null;
  }
  const manifestFile = bundle.fileByPath.get(bundle.publicationScreenshotManifest);
  invariant(manifestFile, `Missing publication screenshot manifest ${bundle.publicationScreenshotManifest} in ${bundle.sourceDir}`);
  let value;
  try {
    value = JSON.parse(await fs.readFile(manifestFile.absolutePath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid publication screenshot manifest ${manifestFile.absolutePath}: ${error.message}`);
  }
  invariant(isPlainObject(value), `Publication screenshot manifest must be an object: ${manifestFile.absolutePath}`);
  exactKeys(
    value,
    ["schema", "source_product_revision", "source_ui_compatibility", "reviewed_at", "required_checkpoints", "screenshots"],
    manifestFile.absolutePath
  );
  invariant(value.schema === PUBLICATION_SCREENSHOT_SCHEMA, `Unsupported publication screenshot schema in ${manifestFile.absolutePath}: ${value.schema}`);
  const sourceProductRevision = String(value.source_product_revision || "");
  invariant(/^[a-f0-9]{40}$/u.test(sourceProductRevision), `source_product_revision must be an exact Git revision in ${manifestFile.absolutePath}`);
  invariant(value.source_ui_compatibility === "pass", `source_ui_compatibility must be pass in ${manifestFile.absolutePath}`);
  const reviewedAt = String(value.reviewed_at || "");
  invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(reviewedAt) && Number.isFinite(Date.parse(reviewedAt)), `reviewed_at must be an exact UTC timestamp in ${manifestFile.absolutePath}`);
  invariant(Array.isArray(value.required_checkpoints) && value.required_checkpoints.length >= 2, `At least two required_checkpoints are required in ${manifestFile.absolutePath}`);
  const requiredCheckpoints = value.required_checkpoints.map((item) => validateSlug(item, `${manifestFile.absolutePath} required checkpoint`));
  invariant(new Set(requiredCheckpoints).size === requiredCheckpoints.length, `Duplicate required_checkpoints in ${manifestFile.absolutePath}`);
  invariant(Array.isArray(value.screenshots) && value.screenshots.length >= 2, `At least two publication screenshots are required in ${manifestFile.absolutePath}`);

  const seenIds = new Set();
  const coveredCheckpoints = new Set();
  const screenshots = [];
  for (const item of value.screenshots) {
    invariant(isPlainObject(item), `Each publication screenshot must be an object in ${manifestFile.absolutePath}`);
    exactKeys(
      item,
      ["id", "path", "width", "height", "sha256", "source_step", "checkpoints", "source_evidence", "privacy_review", "current_ui_review", "placements"],
      `publication screenshot in ${manifestFile.absolutePath}`
    );
    const id = validateSlug(item.id, `${manifestFile.absolutePath} screenshot id`);
    invariant(!seenIds.has(id), `Duplicate publication screenshot id ${id} in ${manifestFile.absolutePath}`);
    seenIds.add(id);
    const assetPath = String(item.path || "");
    invariant(
      /^assets\/publication\/[a-z0-9]+(?:-[a-z0-9]+)*\.(?:png|jpe?g|webp)$/u.test(assetPath),
      `Publication screenshot ${id} must use assets/publication/<id>.<png|jpg|webp> in ${manifestFile.absolutePath}`
    );
    invariant(assetPath.includes(`/${id}.`), `Publication screenshot path must match id ${id} in ${manifestFile.absolutePath}`);
    invariant(Number.isInteger(item.width) && item.width >= 320, `Publication screenshot ${id} width must be at least 320 in ${manifestFile.absolutePath}`);
    invariant(Number.isInteger(item.height) && item.height >= 160, `Publication screenshot ${id} height must be at least 160 in ${manifestFile.absolutePath}`);
    const expectedSha256 = String(item.sha256 || "");
    invariant(/^[a-f0-9]{64}$/u.test(expectedSha256), `Publication screenshot ${id} requires SHA-256 in ${manifestFile.absolutePath}`);
    const sourceStep = normalizeVisibleText(item.source_step);
    invariant(sourceStep, `Publication screenshot ${id} requires source_step in ${manifestFile.absolutePath}`);
    invariant(Array.isArray(item.checkpoints) && item.checkpoints.length > 0, `Publication screenshot ${id} requires checkpoints in ${manifestFile.absolutePath}`);
    const checkpoints = item.checkpoints.map((checkpoint) => validateSlug(checkpoint, `${manifestFile.absolutePath} screenshot checkpoint`));
    invariant(new Set(checkpoints).size === checkpoints.length, `Duplicate checkpoints for publication screenshot ${id} in ${manifestFile.absolutePath}`);
    for (const checkpoint of checkpoints) {
      invariant(requiredCheckpoints.includes(checkpoint), `Unknown checkpoint ${checkpoint} for publication screenshot ${id} in ${manifestFile.absolutePath}`);
      coveredCheckpoints.add(checkpoint);
    }
    invariant(isPlainObject(item.source_evidence), `Publication screenshot ${id} requires source_evidence in ${manifestFile.absolutePath}`);
    exactKeys(item.source_evidence, ["commit", "path"], `source_evidence for ${id} in ${manifestFile.absolutePath}`);
    invariant(/^[a-f0-9]{40}$/u.test(String(item.source_evidence.commit || "")), `source_evidence.commit must be exact for ${id} in ${manifestFile.absolutePath}`);
    const sourceEvidencePath = String(item.source_evidence.path || "");
    invariant(
      /^(?:docs\/routec\/dev\/evidence|static\/site_source\/content)\/[a-zA-Z0-9][a-zA-Z0-9._/-]*$/u.test(sourceEvidencePath) && !sourceEvidencePath.includes(".."),
      `source_evidence.path must be a safe retained repo path for ${id} in ${manifestFile.absolutePath}`
    );
    invariant(item.privacy_review === "pass", `privacy_review must be pass for ${id} in ${manifestFile.absolutePath}`);
    invariant(item.current_ui_review === "pass", `current_ui_review must be pass for ${id} in ${manifestFile.absolutePath}`);
    invariant(isPlainObject(item.placements), `Publication screenshot ${id} requires placements in ${manifestFile.absolutePath}`);
    exactKeys(item.placements, [...bundle.languages.keys()], `placements for ${id} in ${manifestFile.absolutePath}`);
    const placements = new Map();
    for (const language of bundle.languages.keys()) {
      placements.set(language, validatePublicationScreenshotPlacement(item.placements[language], {
        language,
        screenshotId: id,
        sourcePath: manifestFile.absolutePath
      }));
    }
    const file = bundle.fileByPath.get(assetPath);
    invariant(file, `Missing publication screenshot ${assetPath} in ${bundle.sourceDir}`);
    invariant(file.sha256 === expectedSha256, `SHA-256 mismatch for publication screenshot ${id} in ${manifestFile.absolutePath}`);
    let decoded;
    try {
      decoded = imageSize(await fs.readFile(file.absolutePath));
    } catch (error) {
      throw new Error(`Cannot decode publication screenshot ${file.absolutePath}: ${error.message}`);
    }
    invariant(decoded.width === item.width && decoded.height === item.height, `Dimension mismatch for publication screenshot ${id} in ${manifestFile.absolutePath}`);
    screenshots.push({ id, assetPath, width: item.width, height: item.height, placements });
  }
  invariant(
    requiredCheckpoints.every((checkpoint) => coveredCheckpoints.has(checkpoint)),
    `Publication screenshots do not cover required checkpoint ${requiredCheckpoints.find((checkpoint) => !coveredCheckpoints.has(checkpoint))} in ${manifestFile.absolutePath}`
  );

  for (const [language, fragment] of bundle.fragments) {
    const sourcePath = path.join(bundle.sourceDir, LANGUAGE_CONFIG[language].path);
    const nodes = orderedElementNodes(fragment.fragment);
    const figures = nodes.filter((node) => hasAttr(node, "data-publication-screenshot"));
    invariant(figures.length === screenshots.length, `Language ${language} must place every publication screenshot exactly once in ${sourcePath}`);
    const articleImages = nodes.filter((node) => node.tagName === "img");
    invariant(articleImages.length === screenshots.length, `Every article image must be declared by the publication screenshot manifest in ${sourcePath}`);
    for (const screenshot of screenshots) {
      const matchingFigures = figures.filter((figure) => getAttr(figure, "data-publication-screenshot") === screenshot.id);
      invariant(matchingFigures.length === 1, `Publication screenshot ${screenshot.id} must appear exactly once in ${sourcePath}`);
      const figure = matchingFigures[0];
      const figureNodes = elements(figure);
      const images = figureNodes.filter((node) => node.tagName === "img");
      const captions = figureNodes.filter((node) => node.tagName === "figcaption");
      invariant(images.length === 1 && captions.length === 1, `Publication screenshot figure ${screenshot.id} requires one img and one figcaption in ${sourcePath}`);
      const placement = screenshot.placements.get(language);
      const image = images[0];
      invariant(getAttr(image, "src") === `../${screenshot.assetPath}`, `Publication screenshot ${screenshot.id} src mismatch in ${sourcePath}`);
      invariant(getAttr(image, "width") === String(screenshot.width) && getAttr(image, "height") === String(screenshot.height), `Publication screenshot ${screenshot.id} dimensions must be explicit in ${sourcePath}`);
      invariant(normalizeVisibleText(getAttr(image, "alt")) === placement.alt, `Publication screenshot ${screenshot.id} alt mismatch in ${sourcePath}`);
      invariant(normalizeVisibleText(textContent(captions[0])) === placement.caption, `Publication screenshot ${screenshot.id} caption mismatch in ${sourcePath}`);
      const headingIndex = nodes.findIndex((node) => ["h2", "h3"].includes(node.tagName) && getAttr(node, "id") === placement.afterHeading);
      const figureIndex = nodes.indexOf(figure);
      invariant(headingIndex >= 0 && figureIndex > headingIndex, `Publication screenshot ${screenshot.id} must follow heading ${placement.afterHeading} in ${sourcePath}`);
    }
  }
  return {
    schema: PUBLICATION_SCREENSHOT_SCHEMA,
    sourceProductRevision,
    reviewedAt,
    requiredCheckpoints,
    screenshots
  };
}

export async function validateBundle({
  sourceDir,
  contentType,
  state,
  outputName = contentType === "blog" ? "blog" : "tutorial",
  requireSlugDirectory = true
}) {
  invariant(["blog", "tutorial"].includes(contentType), `Unsupported content type: ${contentType}`);
  invariant(["draft", "published"].includes(state), `Unsupported content state: ${state}`);
  const files = await inventoryBundle(sourceDir);
  const fileByPath = new Map(files.map((file) => [file.path, file]));
  const contentPath = path.join(sourceDir, "content.json");
  let parsedContent;
  try {
    parsedContent = JSON.parse(await fs.readFile(contentPath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON in ${contentPath}: ${error.message}`);
  }
  const slug = requireSlugDirectory
    ? validateSlug(path.basename(sourceDir), sourceDir)
    : validateSlug(parsedContent?.slug, contentPath);
  const content = validateContentJson(parsedContent, {
    sourcePath: contentPath,
    expectedSlug: slug,
    expectedContentType: contentType,
    expectedState: state
  });
  for (const language of LANGUAGE_KEYS) {
    const languagePath = LANGUAGE_CONFIG[language].path;
    invariant(fileByPath.has(languagePath) === content.languages.has(language), `Language file declaration mismatch for ${languagePath} in ${sourceDir}`);
  }
  const bundle = {
    ...content,
    sourceDir,
    outputName,
    files,
    fileByPath,
    fragments: new Map(),
    headings: new Map()
  };
  bundle.cover = await validateCoverFile(bundle);
  await validateAssetFiles(bundle);
  for (const [language, metadata] of bundle.languages) {
    const sourcePath = path.join(sourceDir, ...metadata.path.split("/"));
    const html = await fs.readFile(sourcePath, "utf8");
    const validated = validateArticleFragment(html, {
      bundle,
      language,
      sourcePath,
      relativePath: metadata.path
    });
    bundle.fragments.set(language, { html, ...validated });
    bundle.headings.set(language, validated.headings);
  }
  bundle.publicationScreenshots = await validatePublicationScreenshotManifest(bundle);
  bundle.validatedInteractiveComponents = await validateInteractiveComponents(bundle);
  const sourceManifest = files.map(({ path: filePath, size, sha256 }) => ({ path: filePath, size, sha256 }));
  bundle.sourceManifest = sourceManifest;
  bundle.contentSha256 = sha256Bytes(Buffer.from(JSON.stringify(sourceManifest)));
  return bundle;
}

export async function inspectBundleIdentity(sourceDir) {
  const contentPath = path.join(sourceDir, "content.json");
  let value;
  try {
    value = JSON.parse(await fs.readFile(contentPath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON in ${contentPath}: ${error.message}`);
  }
  invariant(isPlainObject(value), `content.json must be an object: ${contentPath}`);
  invariant(["blog", "tutorial"].includes(value.content_type), `Unsupported content_type in ${contentPath}`);
  invariant(["draft", "published"].includes(value.status), `Unsupported status in ${contentPath}`);
  return { contentType: value.content_type, state: value.status, slug: validateSlug(value.slug, contentPath) };
}

export async function listBundles({ sourceRoot, contentType, state, outputName = contentType === "blog" ? "blog" : "tutorial", selectedSlug = null }) {
  if (!(await pathExists(sourceRoot))) {
    if (selectedSlug) throw new Error(`Content source does not exist: ${sourceRoot}`);
    return [];
  }
  const rootStat = await fs.lstat(sourceRoot);
  invariant(rootStat.isDirectory() && !rootStat.isSymbolicLink(), `Content state root must be a real directory: ${sourceRoot}`);
  const entries = await fs.readdir(sourceRoot, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const bundles = [];
  for (const entry of entries) {
    invariant(entry.isDirectory(), `Only content bundle directories are allowed in ${sourceRoot}: ${entry.name}`);
    if (selectedSlug && entry.name !== selectedSlug) continue;
    bundles.push(await validateBundle({ sourceDir: path.join(sourceRoot, entry.name), contentType, state, outputName }));
  }
  if (selectedSlug) invariant(bundles.length === 1, `Content bundle does not exist: ${path.join(sourceRoot, selectedSlug)}`);
  const seenContentIds = new Set();
  const seenOrders = new Set();
  for (const bundle of bundles) {
    invariant(!seenContentIds.has(bundle.contentId), `Duplicate content_id "${bundle.contentId}" in ${sourceRoot}`);
    seenContentIds.add(bundle.contentId);
    if (contentType === "tutorial" && state === "published") {
      invariant(!seenOrders.has(bundle.order), `Duplicate published Tutorial order ${bundle.order} in ${sourceRoot}`);
      seenOrders.add(bundle.order);
    }
  }
  if (contentType === "blog") {
    bundles.sort((a, b) => b.date.localeCompare(a.date) || a.order - b.order || a.slug.localeCompare(b.slug));
  } else {
    bundles.sort((a, b) => a.order - b.order || b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  }
  return bundles;
}

export function normalizeBasePrefix(basePrefix = "") {
  const value = String(basePrefix || "");
  invariant(!value || /^\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/u.test(value), `Invalid site base prefix: ${value}`);
  return value;
}

export function siteHref(basePrefix, href) {
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(href)) return href;
  return `${normalizeBasePrefix(basePrefix)}${href}` || "/";
}

function renderLanguageControl({ basePrefix, language, languageRoutes = null, landingButtons = false }) {
  const languageLabel = language === "zh" ? "語言" : "Language";
  if (landingButtons) {
    return `<div class="language-toggle" aria-label="${languageLabel}">
          <button type="button" data-language-option="en" aria-pressed="true">EN</button>
          <button type="button" data-language-option="zh-Hant" aria-pressed="false">繁中</button>
        </div>`;
  }
  const links = LANGUAGE_KEYS.map((key) => {
    const route = languageRoutes?.get(key);
    const current = key === language;
    if (!route) return `<span aria-disabled="true">${LANGUAGE_CONFIG[key].shortLabel}</span>`;
    return `<a href="${escapeHtml(siteHref(basePrefix, route))}" data-locale-choice="${key}"${current ? ' aria-current="true"' : ""} lang="${LANGUAGE_CONFIG[key].htmlLang}">${LANGUAGE_CONFIG[key].shortLabel}</a>`;
  }).join("\n          ");
  return `<div class="language-toggle language-links" aria-label="${languageLabel}">
          ${links}
        </div>`;
}

export function renderHeader({ active = null, basePrefix = "", language = "en", languageRoutes = null, landingButtons = false }) {
  const nav = SITE_NAVIGATION.map((item) => {
    const current = item.key === active ? ' aria-current="page"' : "";
    const href = item.href.replace(":locale", language);
    return `<a href="${escapeHtml(siteHref(basePrefix, href))}" data-landing-nav="${escapeHtml(item.key)}"${current}>${escapeHtml(item.labels[language])}</a>`;
  }).join("\n          ");
  return `<header class="topbar">
        <a class="brand" href="${escapeHtml(siteHref(basePrefix, `/${language}/index.html`))}">
          <img src="${escapeHtml(siteHref(basePrefix, "/assets/oysterun_logo_v5.PNG"))}" width="40" height="40" alt="" />
          <span>Oysterun</span>
        </a>
        <a class="github-link" href="https://github.com/GoatWang/OysterunCore" target="_blank" rel="noopener" aria-label="${language === "zh" ? "Oysterun 的 GitHub 專案" : "Oysterun on GitHub"}" data-landing-github="header"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 .7a11.5 11.5 0 0 0-3.6 22.4c.6.1.8-.2.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.5-1.4-1.3-1.7-1.3-1.7-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.7 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.6.1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0C16.7 5 17.7 5.3 17.7 5.3c.6 1.5.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.4-2.8 5.4-5.5 5.7.4.4.8 1.1.8 2.1v3.2c0 .4.2.7.8.6A11.5 11.5 0 0 0 12 .7Z"/></svg></a>
        <div class="primary-menu" data-primary-menu>
          <button class="primary-menu-toggle" type="button" aria-expanded="false" aria-controls="primary-navigation">${language === "zh" ? "選單" : "Menu"}</button>
          <nav class="nav" id="primary-navigation" aria-label="Primary navigation">
            <button class="drawer-close" type="button" data-drawer-close aria-label="${language === "zh" ? "關閉選單" : "Close menu"}">${language === "zh" ? "關閉" : "Close"}<span aria-hidden="true">×</span></button>
            ${nav}
          </nav>
        </div>
        <button class="site-search-open" type="button" data-site-search-open aria-haspopup="dialog" aria-label="${language === "zh" ? "搜尋（⌘K）" : "Search (⌘K)"}"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="m20 20-3.5-3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>${language === "zh" ? "搜尋" : "Search"}</span><kbd>⌘K</kbd></button>
        ${renderLanguageControl({ basePrefix, language, languageRoutes, landingButtons })}
        <a class="signin-link" href="${escapeHtml(siteHref(basePrefix, "/login/"))}" data-site-signin="header">${language === "zh" ? "登入" : "Sign in"}</a>
        <button class="menu-scrim" type="button" data-menu-scrim aria-label="${language === "zh" ? "關閉選單" : "Close menu"}" hidden></button>
      </header>`;
}

// Global site search (Owner 2026-11-24, site map option A): a header button and ⌘K / Ctrl+K open one
// dialog that searches the same index as the Guides search (/docs/search-index.json), in the page language.
export function renderSiteSearch(language, basePrefix = "") {
  const copy = language === "zh"
    ? { label: "搜尋 Oysterun 文件", placeholder: "搜尋使用指南、開始使用、教學…", empty: "找不到符合的內容。", close: "關閉搜尋" }
    : { label: "Search Oysterun docs", placeholder: "Search guides, Getting Started, tutorials…", empty: "No matching pages.", close: "Close search" };
  return `<div class="site-search" data-site-search hidden>
      <div class="site-search-panel" role="dialog" aria-modal="true" aria-label="${copy.label}">
        <div class="site-search-row"><input type="search" autocomplete="off" placeholder="${copy.placeholder}" aria-label="${copy.label}" data-site-search-input /><button type="button" class="site-search-close" data-site-search-close aria-label="${copy.close}">Esc</button></div>
        <ul class="site-search-results" data-site-search-results></ul>
        <p class="site-search-empty" data-site-search-empty hidden>${copy.empty}</p>
      </div>
    </div>
    <script>
      (() => {
        const root = document.querySelector("[data-site-search]");
        if (!root) return;
        const input = root.querySelector("[data-site-search-input]");
        const list = root.querySelector("[data-site-search-results]");
        const empty = root.querySelector("[data-site-search-empty]");
        const language = ${JSON.stringify(language)};
        const indexUrl = ${JSON.stringify(siteHref(basePrefix, "/docs/search-index.json"))};
        const prefix = ${JSON.stringify(normalizeBasePrefix(basePrefix))};
        let entries = null;
        let lastFocus = null;
        const load = () => entries ? Promise.resolve(entries) : fetch(indexUrl).then((response) => response.json()).then((data) => {
          entries = (data.entries || []).filter((entry) => entry.locale === language);
          return entries;
        });
        const render = () => {
          const query = input.value.trim().toLocaleLowerCase();
          list.replaceChildren();
          if (!query || !entries) { empty.hidden = true; return; }
          const terms = query.split(/\s+/u);
          const hits = entries.filter((entry) => { const text = (entry.title + " " + entry.description).toLocaleLowerCase(); return terms.every((term) => text.includes(term)); }).slice(0, 12);
          for (const entry of hits) {
            const item = document.createElement("li");
            const link = document.createElement("a");
            const title = document.createElement("strong");
            const description = document.createElement("span");
            link.setAttribute("href", prefix + entry.route);
            title.textContent = entry.title;
            description.textContent = entry.description;
            link.append(title, description);
            item.append(link);
            list.append(item);
          }
          empty.hidden = hits.length > 0;
        };
        const open = () => {
          lastFocus = document.activeElement;
          root.hidden = false;
          document.documentElement.classList.add("site-search-active");
          input.focus();
          input.select();
          load().then(render).catch(() => {});
        };
        const close = () => {
          root.hidden = true;
          document.documentElement.classList.remove("site-search-active");
          if (lastFocus && lastFocus.focus) lastFocus.focus();
        };
        document.querySelectorAll("[data-site-search-open]").forEach((button) => button.addEventListener("click", open));
        root.querySelector("[data-site-search-close]").addEventListener("click", close);
        root.addEventListener("click", (event) => { if (event.target === root) close(); });
        input.addEventListener("input", render);
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") { const first = list.querySelector("a"); if (first) { event.preventDefault(); window.location.href = first.href; } }
        });
        document.addEventListener("keydown", (event) => {
          if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") { event.preventDefault(); if (root.hidden) open(); else close(); }
          else if (event.key === "Escape" && !root.hidden) { event.preventDefault(); close(); }
        });
      })();
    </script>`;
}

export function renderFooter({ basePrefix = "", language = "en" } = {}) {
  const links = SITE_NAVIGATION.map((item) => `<a href="${escapeHtml(siteHref(basePrefix, item.href.replace(":locale", language)))}">${escapeHtml(item.labels[language])}</a>`).join("\n          ");
  return `<footer class="footer">
        <span>Oysterun. ${language === "zh" ? "讓 AI Agent 由你掌握。" : "AI agents under your control."}</span>
        <nav aria-label="${language === "zh" ? "頁尾導覽" : "Footer navigation"}">
          ${links}
          <a href="${escapeHtml(siteHref(basePrefix, `/privacy/${language}/index.html`))}">${language === "zh" ? "隱私權" : "Privacy"}</a>
        </nav>
      </footer>`;
}

export function shellContractFingerprint() {
  return sha256Bytes(Buffer.from(JSON.stringify({ schema: SHELL_VERSION, navigation: SITE_NAVIGATION })));
}

export async function shellSourceFingerprint(repoRoot = DEFAULT_REPO_ROOT) {
  const moduleBytes = await fs.readFile(MODULE_PATH);
  const p132ModuleBytes = await fs.readFile(path.join(MODULE_DIR, "static_site_p132.mjs"));
  const sourceStylesheetPath = path.join(repoRoot, "static", "site_source", "assets", "site.css");
  const stylesheetBytes = await fs.readFile(sourceStylesheetPath).catch(() =>
    fs.readFile(path.join(repoRoot, "static", "site", "assets", "site.css"))
  );
  const publicSiteBytes = await fs.readFile(path.join(repoRoot, "static", "site_source", "manifests", "public_site.json"));
  const docsTaxonomyBytes = await fs.readFile(path.join(repoRoot, "static", "site_source", "manifests", "docs_taxonomy.json"));
  const hostInstallBytes = await fs.readFile(path.join(repoRoot, "static", "site_source", "manifests", "host_install.json"));
  const productSiteLinksBytes = await fs.readFile(path.join(repoRoot, "static", "site_source", "manifests", "product_site_links.json"));
  return sha256Bytes(Buffer.concat([
    Buffer.from(`${SHELL_VERSION}\n${shellContractFingerprint()}\n`),
    moduleBytes,
    Buffer.from("\n--static_site_p132.mjs--\n"),
    p132ModuleBytes,
    Buffer.from("\n--public_site.json--\n"),
    publicSiteBytes,
    Buffer.from("\n--docs_taxonomy.json--\n"),
    docsTaxonomyBytes,
    Buffer.from("\n--host_install.json--\n"),
    hostInstallBytes,
    Buffer.from("\n--product_site_links.json--\n"),
    productSiteLinksBytes,
    Buffer.from("\n--site.css--\n"),
    stylesheetBytes
  ]));
}

export function renderShellDocument({
  title,
  description,
  robots,
  active = null,
  language = "en",
  languageRoutes = null,
  landingButtons = false,
  mainHtml,
  extraHead = "",
  scriptsHtml = "",
  basePrefix = "",
  siteContract = null,
  pageRecord = null
}) {
  const prefix = normalizeBasePrefix(basePrefix);
  const p132Metadata = siteContract && pageRecord ? metadataLinks(siteContract, pageRecord) : "";
  const skipLabel = language === "zh" ? "跳到主要內容" : "Skip to content";
  const localePersistenceScript = `<script>
      document.querySelectorAll("[data-locale-choice]").forEach((link) => link.addEventListener("click", () => {
        localStorage.setItem("oysterun.public.locale", link.dataset.localeChoice);
        const currentHash = window.location.hash;
        const candidates = Array.from(document.querySelectorAll("main section[id], main li[id], main h2[id], main h3[id], main h4[id], main h5[id], main h6[id]"));
        const nearest = candidates.reduce((best, element) => {
          const distance = Math.abs(element.getBoundingClientRect().top - 96);
          return !best || distance < best.distance ? { element, distance } : best;
        }, null);
        const sectionHash = currentHash || (nearest ? \`#\${encodeURIComponent(nearest.element.id)}\` : "");
        if (sectionHash) {
          const target = new URL(link.href, window.location.href);
          target.hash = sectionHash;
          link.href = target.href;
        }
      }));
    </script>`;
  const primaryMenuScript = `<script>
      (() => {
        const menu = document.querySelector("[data-primary-menu]");
        if (!menu) return;
        document.documentElement.classList.add("p228-menu-enhanced");
        const narrow = window.matchMedia("(max-width: 760px)");
        const toggle = menu.querySelector(".primary-menu-toggle");
        const drawer = menu.querySelector(".nav");
        const close = menu.querySelector("[data-drawer-close]");
        const scrim = document.querySelector("[data-menu-scrim]");
        const background = [document.querySelector("main"), document.querySelector("footer")].filter(Boolean);
        let returnFocus = toggle;
        const focusable = () => Array.from(drawer.querySelectorAll('a[href], button:not([disabled])'));
        let lockedScrollY = null;
        // iOS Safari ignores overflow:hidden on html/body and jumps to the top, so pin body
        // at the current offset while the drawer is open and restore it on close.
        const lockScroll = (lock) => {
          if (lock && lockedScrollY === null) {
            lockedScrollY = window.scrollY;
            document.body.style.top = "-" + lockedScrollY + "px";
            document.documentElement.classList.add("drawer-open");
          } else if (!lock && lockedScrollY !== null) {
            const restoreY = lockedScrollY;
            lockedScrollY = null;
            document.documentElement.classList.remove("drawer-open");
            document.body.style.top = "";
            window.scrollTo({ top: restoreY, behavior: "instant" });
          }
        };
        const setOpen = (open, restoreFocus = false) => {
          const next = Boolean(open && narrow.matches);
          menu.toggleAttribute("data-open", next);
          toggle.setAttribute("aria-expanded", String(next));
          scrim.hidden = !next;
          lockScroll(next);
          background.forEach((element) => { element.inert = next; });
          if (next) {
            returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : toggle;
            close.focus();
          } else if (restoreFocus && returnFocus instanceof HTMLElement) returnFocus.focus({ preventScroll: true });
        };
        toggle.addEventListener("click", () => setOpen(!menu.hasAttribute("data-open"), true));
        close.addEventListener("click", () => setOpen(false, true));
        scrim.addEventListener("click", () => setOpen(false, true));
        drawer.querySelectorAll("a[href]").forEach((link) => link.addEventListener("click", () => setOpen(false)));
        document.addEventListener("keydown", (event) => {
          if (!menu.hasAttribute("data-open")) return;
          if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false, true);
            return;
          }
          if (event.key !== "Tab") return;
          const items = focusable();
          const first = items[0];
          const last = items[items.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        });
        const sync = () => setOpen(false, false);
        sync();
        if (typeof narrow.addEventListener === "function") narrow.addEventListener("change", sync);
      })();
    </script>`;
  return stripTrailingWhitespace(`<!doctype html>
<html lang="${escapeHtml(LANGUAGE_CONFIG[language]?.htmlLang || language)}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <meta name="robots" content="${escapeHtml(robots)}" />
    <link rel="icon" href="${escapeHtml(siteHref(prefix, "/assets/oysterun_logo_v5.PNG"))}" type="image/png" />
    <link rel="stylesheet" href="${escapeHtml(siteHref(prefix, "/assets/site.css"))}" />
    ${p132Metadata}
    ${extraHead}
  </head>
  <body>
    <a class="skip-link" href="#main-content">${skipLabel}</a>
    <div class="site-shell">
      ${renderHeader({ active, basePrefix: prefix, language, languageRoutes, landingButtons })}
      ${mainHtml}
      ${renderFooter({ basePrefix: prefix, language })}
    </div>
    ${renderSiteSearch(language, prefix)}
    ${localePersistenceScript}
    ${primaryMenuScript}
    ${scriptsHtml}
  </body>
</html>
`);
}

export function renderLocaleEntry({
  routeForLocale,
  title = "Oysterun",
  description = "Reach and control AI agent Sessions running on your own Host with Oysterun.",
  canonicalUrl = "https://oysterun.com/",
  basePrefix = ""
}) {
  const prefix = normalizeBasePrefix(basePrefix);
  const english = siteHref(prefix, routeForLocale("en"));
  const chinese = siteHref(prefix, routeForLocale("zh"));
  return stripTrailingWhitespace(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <meta name="robots" content="index,follow" />
${socialMetadata({ title, description, url: canonicalUrl })}
  </head>
  <body>
    <main>
      <h1>Choose a language / 選擇語言</h1>
      <p><a href="${escapeHtml(english)}" data-locale-choice="en">English</a></p>
      <p><a href="${escapeHtml(chinese)}" data-locale-choice="zh">繁體中文</a></p>
    </main>
    <script>
      (() => {
        const key = "oysterun.public.locale";
        const supported = new Set(["en", "zh"]);
        let stored = null;
        try { stored = localStorage.getItem(key); } catch {}
        const browser = (navigator.languages || [navigator.language || ""]).find((value) => /^(?:en|zh)(?:-|$)/i.test(value || "")) || "";
        const selected = supported.has(stored) ? stored : (/^zh(?:-|$)/i.test(browser) ? "zh" : "en");
        const target = selected === "zh" ? ${JSON.stringify(chinese)} : ${JSON.stringify(english)};
        document.querySelectorAll("[data-locale-choice]").forEach((link) => link.addEventListener("click", () => { try { localStorage.setItem(key, link.dataset.localeChoice); } catch {} }));
        window.location.replace(target + (window.location.search || "") + (window.location.hash || ""));
      })();
    </script>
  </body>
</html>
`);
}

export function renderArticleToc(headings, language) {
  if (!headings.length) return "";
  const label = language === "zh" ? "本文目錄" : "On this page";
  const topLabel = language === "zh" ? "文章開頭" : "Article start";
  const links = headings.map((heading) => `<li class="article-toc-level-${heading.level}"><a href="#${escapeHtml(heading.id)}" data-article-toc-link data-article-toc-target="${escapeHtml(heading.id)}">${escapeHtml(heading.text)}</a></li>`).join("\n              ");
  return `<details class="article-toc-panel" data-article-toc-panel open>
          <summary class="article-toc-summary">
            <span class="article-toc-summary-label">${escapeHtml(label)}</span>
            <span class="article-toc-current" data-article-toc-current>${escapeHtml(topLabel)}</span>
          </summary>
          <nav class="article-toc" aria-label="${escapeHtml(label)}" data-article-toc>
            <strong>${escapeHtml(label)}</strong>
            <ol><li class="article-toc-level-1 article-toc-top"><a href="#article-title" data-article-toc-link data-article-toc-target="article-title" aria-current="location">${escapeHtml(topLabel)}</a></li>
              ${links}</ol>
          </nav>
        </details>`;
}

// A ready-to-paste prompt with a Copy button (Owner 2026-11-22, prompt first).
const PROMPT_COPY_LABELS = { en: { copy: "Copy", copied: "Copied" }, zh: { copy: "複製", copied: "已複製" } };
export function renderPromptBox(text, language) {
  const labels = PROMPT_COPY_LABELS[language];
  if (!labels) throw new Error(`renderPromptBox: unsupported language ${language}`);
  const prompt = String(text).replace(/\n+$/u, "");
  // A leading /command breaks only at underscores on narrow screens.
  const promptHtml = escapeHtml(prompt).replace(/^\/[a-z_]+/u, (command) => command.replaceAll("_", "_<wbr>"));
  return `<div class="prompt-box" data-prompt-box><pre><code data-prompt-text>${promptHtml}</code></pre><button class="prompt-copy" type="button" data-prompt-copy data-copied-label="${escapeHtml(labels.copied)}">${escapeHtml(labels.copy)}</button></div>`;
}

export function renderPromptCopyScript() {
  return `<script>(()=>{const copyText=async(text)=>{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return;}const area=document.createElement("textarea");area.value=text;area.setAttribute("readonly","");area.style.position="fixed";area.style.opacity="0";document.body.appendChild(area);area.select();area.setSelectionRange(0,text.length);const ok=document.execCommand("copy");area.remove();if(!ok)throw new Error("copy failed");};document.addEventListener("click",async(event)=>{const button=event.target.closest("[data-prompt-copy]");if(!button)return;const box=button.closest("[data-prompt-box]");const text=box.querySelector("[data-prompt-text]").textContent;const label=button.dataset.copyLabel||button.textContent;button.dataset.copyLabel=label;try{await copyText(text);button.textContent=button.dataset.copiedLabel;button.classList.add("is-copied");setTimeout(()=>{button.textContent=label;button.classList.remove("is-copied");},1500);}catch(error){console.error(error);}});})();</script>`;
}

// P803 (Q3): auto-prefill ?url= into the mailto:abuse@oysterun.com link and copy template;
// when ?url= is absent, leave the static template untouched.
export function renderReportAbusePrefillScript(language) {
  const isZh = language === "zh";
  const subject = isZh ? "Oysterun 濫用檢舉" : "Oysterun abuse report";
  const prefix = isZh ? "被檢舉網址：" : "Reported URL: ";
  const restLines = isZh
    ? [
        "原因（釣魚、惡意軟體、侵權、垃圾訊息、其他）：",
        "看到的時間（日期、時間與時區）：",
        "說明與截圖：",
        "",
      ]
    : [
        "Reason (phishing, malware, copyright, spam, other): ",
        "When you saw it (date, time and time zone): ",
        "Details and screenshots: ",
        "",
      ];
  return `<script>(()=>{const raw=new URLSearchParams(window.location.search).get("url");const reportedUrl=typeof raw==="string"?raw.trim().slice(0,2000):"";if(!reportedUrl)return;const mailtoBtn=document.querySelector('a.button.primary[href^="mailto:abuse@oysterun.com"]');if(mailtoBtn){const body=[${JSON.stringify(prefix)}+reportedUrl,...${JSON.stringify(restLines)}].join("\\n");mailtoBtn.setAttribute("href","mailto:abuse@oysterun.com?subject="+encodeURIComponent(${JSON.stringify(subject)})+"&body="+encodeURIComponent(body));}const tmpl=document.querySelector("[data-prompt-text]");if(tmpl&&typeof tmpl.textContent==="string"){tmpl.textContent=tmpl.textContent.replace(${isZh ? "/^被檢舉網址：.*$/m" : "/^Reported URL:.*$/m"},${JSON.stringify(prefix)}+reportedUrl);}})();</script>`;
}

export function renderArticleLocationScript() {
  return `<script>
      (() => {
        const panel = document.querySelector("[data-article-toc-panel]");
        const toc = panel?.querySelector("[data-article-toc]");
        const current = panel?.querySelector("[data-article-toc-current]");
        const topbar = document.querySelector(".topbar");
        if (!panel || !toc || !current) return;

        const entries = Array.from(toc.querySelectorAll("[data-article-toc-link]"))
          .map((link) => ({ link, target: document.getElementById(link.dataset.articleTocTarget || "") }))
          .filter((entry) => entry.target);
        if (!entries.length) return;

        const narrowViewport = window.matchMedia("(max-width: 1099px)");
        const isNarrow = () => narrowViewport.matches;
        const syncPanelToViewport = () => {
          panel.open = !isNarrow();
        };
        const stickyOffset = () => Math.ceil((topbar?.getBoundingClientRect().height || 0) + 16);
        const anchorOffset = () => stickyOffset() + (isNarrow() ? Math.ceil(panel.getBoundingClientRect().height + 12) : 0);
        const updateStickyOffset = () => {
          document.documentElement.style.setProperty("--article-sticky-offset", stickyOffset() + "px");
          document.documentElement.style.setProperty("--article-anchor-offset", anchorOffset() + "px");
        };
        let selectedEntry = null;
        const followCurrentInToc = (selected, { force = false } = {}) => {
          if (!selected || (isNarrow() && !panel.open) || panel.scrollHeight <= panel.clientHeight) return;
          const panelRect = panel.getBoundingClientRect();
          const linkRect = selected.link.getBoundingClientRect();
          const linkCenter = linkRect.top + (linkRect.height / 2);
          const comfortTop = panelRect.top + (panel.clientHeight * 0.3);
          const comfortBottom = panelRect.top + (panel.clientHeight * 0.7);
          if (!force && linkCenter >= comfortTop && linkCenter <= comfortBottom) return;
          const desiredTop = panel.scrollTop + linkCenter - (panelRect.top + (panel.clientHeight / 2));
          const maximumTop = Math.max(0, panel.scrollHeight - panel.clientHeight);
          panel.scrollTo({ top: Math.min(maximumTop, Math.max(0, desiredTop)), behavior: "auto" });
        };
        const setCurrent = (selected, { forceFollow = false } = {}) => {
          const changed = selectedEntry !== selected;
          selectedEntry = selected;
          for (const entry of entries) {
            if (entry === selected) entry.link.setAttribute("aria-current", "location");
            else entry.link.removeAttribute("aria-current");
          }
          current.textContent = selected.link.textContent.trim();
          if (changed || forceFollow) {
            window.requestAnimationFrame(() => followCurrentInToc(selected, { force: forceFollow }));
          }
        };
        const updateLocation = () => {
          const marker = Math.min(Math.max(anchorOffset() + 24, window.innerHeight * 0.28), window.innerHeight * 0.55);
          let selected = entries[0];
          for (const entry of entries) {
            if (entry.target.getBoundingClientRect().top <= marker) selected = entry;
            else break;
          }
          if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
            selected = entries[entries.length - 1];
          }
          setCurrent(selected);
        };
        const alignHashTarget = () => {
          if (!window.location.hash) return;
          let id = "";
          try {
            id = decodeURIComponent(window.location.hash.slice(1));
          } catch {
            return;
          }
          const target = document.getElementById(id);
          if (!target) return;
          const delta = target.getBoundingClientRect().top - anchorOffset();
          if (Math.abs(delta) > 2) window.scrollBy({ top: delta, behavior: "instant" });
        };
        const settleInitialHashTarget = () => {
          if (!window.location.hash) return;
          const deadline = performance.now() + 1500;
          let frame = 0;
          const settle = () => {
            alignHashTarget();
            if (performance.now() < deadline) frame = window.requestAnimationFrame(settle);
          };
          frame = window.requestAnimationFrame(settle);
          window.setTimeout(() => window.cancelAnimationFrame(frame), 1600);
          if (document.fonts?.ready) {
            document.fonts.ready.then(() => window.requestAnimationFrame(alignHashTarget));
          }
        };

        let scheduled = false;
        const schedule = () => {
          if (scheduled) return;
          scheduled = true;
          window.requestAnimationFrame(() => {
            scheduled = false;
            updateStickyOffset();
            updateLocation();
          });
        };

        for (const entry of entries) {
          entry.link.addEventListener("click", () => {
            if (isNarrow()) {
              panel.open = false;
              panel.removeAttribute("open");
            }
            window.setTimeout(() => {
              alignHashTarget();
              schedule();
            }, 0);
          }, { capture: true });
        }
        panel.addEventListener("toggle", () => {
          updateStickyOffset();
          if (panel.open && selectedEntry) {
            window.requestAnimationFrame(() => followCurrentInToc(selectedEntry, { force: true }));
          }
        });
        window.addEventListener("scroll", schedule, { passive: true });
        window.addEventListener("resize", schedule);
        window.addEventListener("hashchange", () => {
          window.requestAnimationFrame(() => {
            alignHashTarget();
            schedule();
          });
        });
        window.addEventListener("load", () => {
          window.requestAnimationFrame(() => {
            settleInitialHashTarget();
            schedule();
          });
        }, { once: true });
        window.addEventListener("pageshow", settleInitialHashTarget, { once: true });
        if (typeof ResizeObserver === "function" && topbar) {
          new ResizeObserver(schedule).observe(topbar);
        }
        if (typeof narrowViewport.addEventListener === "function") {
          narrowViewport.addEventListener("change", () => {
            syncPanelToViewport();
            schedule();
          });
        }
        syncPanelToViewport();
        updateStickyOffset();
        settleInitialHashTarget();
        updateLocation();
      })();
    </script>`;
}

function articleRoute(bundle, language, { state = bundle.status, basePrefix = "" } = {}) {
  // Owner 2026-11-24 (site map option A): published Docs articles are Guides at /guides/<slug>/.
  const collection = bundle.contentType === "blog" ? "blog" : "guides";
  if (state === "draft") {
    const sourceName = bundle.contentType === "blog" ? "blog" : "tutorials";
    return `${normalizeBasePrefix(basePrefix)}/content/${sourceName}/drafts/${bundle.slug}/${language}/index.html`;
  }
  return `${normalizeBasePrefix(basePrefix)}/${collection}/${bundle.slug}/${language}/index.html`;
}

function renderInteractivePlaceholders(fragmentRecord, bundle, language) {
  const replacements = fragmentRecord.placeholders.map((placeholder) => {
    const component = bundle.validatedInteractiveComponents.get(placeholder.componentId);
    const src = `../assets/interactive/${component.componentId}/index.html`;
    const title = component.titles.get(language);
    return {
      startOffset: placeholder.startOffset,
      endOffset: placeholder.endOffset,
      html: `<iframe class="article-interactive-frame" src="${escapeHtml(src)}" title="${escapeHtml(title)}" sandbox="allow-scripts" loading="lazy" style="--article-interactive-height:${component.height}px"></iframe>`
    };
  }).sort((a, b) => b.startOffset - a.startOffset);
  let html = fragmentRecord.html;
  for (const replacement of replacements) html = html.slice(0, replacement.startOffset) + replacement.html + html.slice(replacement.endOffset);
  return html;
}

const SCREENSHOT_INSPECTOR_CSS = `<style>
      .screenshot-inspector { margin: -0.9rem 0 1.75rem; }
      .screenshot-inspector > summary { width: fit-content; cursor: pointer; color: var(--link, #2457a7); font-weight: 700; }
      .screenshot-inspector[open] > summary { margin-bottom: 0.75rem; }
      .screenshot-inspector-region { max-height: 72vh; overflow: auto; overscroll-behavior: contain; border: 1px solid #d8e1ea; border-radius: 0.75rem; background: #f7f9fc; }
      .screenshot-inspector-region:focus-visible { outline: 3px solid #2457a7; outline-offset: 3px; }
      .screenshot-inspector .screenshot-inspector-region > img { display: block; width: auto; max-width: none; height: auto; border: 0; border-radius: 0; }
    </style>`;

function renderScreenshotInspectors(html, language, siteContract, sourceLabel) {
  if (!siteContract) return html;
  const fragment = parseArticleFragment(html, sourceLabel).fragment;
  const figures = elements(fragment, "figure").filter((node) => hasAttr(node, "data-publication-screenshot"));
  const insertions = figures.map((figure, index) => {
    const location = figure.sourceCodeLocation;
    invariant(location?.endTag?.endOffset, `Publication screenshot figure requires an explicit end tag in ${sourceLabel}`);
    const images = elements(figure, "img");
    invariant(images.length === 1, `Publication screenshot figure must contain exactly one image in ${sourceLabel}`);
    const image = images[0];
    const src = getAttr(image, "src");
    const width = getAttr(image, "width");
    const height = getAttr(image, "height");
    invariant(src && /^\d+$/u.test(width || "") && /^\d+$/u.test(height || ""), `Publication screenshot inspector requires an exact source and dimensions in ${sourceLabel}`);
    return null;
  }).filter(Boolean);
  // Owner 2026-12-13: remove the redundant "檢視完整尺寸截圖 / Inspect full-size screenshot" toggle button under figures.
  return html;
}

function tutorialNeighborLinks(bundle, language, orderedBundles, basePrefix) {
  if (bundle.contentType !== "tutorial" || !orderedBundles) return "";
  const index = orderedBundles.findIndex((item) => item.slug === bundle.slug);
  const previous = index > 0 ? orderedBundles[index - 1] : null;
  const next = index >= 0 && index < orderedBundles.length - 1 ? orderedBundles[index + 1] : null;
  const link = (item, relation, label) => {
    if (!item || !item.languages.has(language)) return `<span class="tutorial-neighbor-disabled">${label}</span>`;
    const metadata = item.languages.get(language);
    return `<a rel="${relation}" href="${escapeHtml(articleRoute(item, language, { state: "published", basePrefix }))}"><span>${label}</span><strong>${escapeHtml(metadata.title)}</strong></a>`;
  };
  const previousLabel = language === "zh" ? "上一篇" : "Previous";
  const nextLabel = language === "zh" ? "下一篇" : "Next";
  return `<nav class="tutorial-neighbors" aria-label="${language === "zh" ? "文件順序" : "Documentation sequence"}">
          ${link(previous, "prev", previousLabel)}
          ${link(next, "next", nextLabel)}
        </nav>`;
}

export function renderArticlePage(bundle, language, {
  state = bundle.status,
  robots = state === "published" ? "index,follow" : "noindex,nofollow",
  basePrefix = "",
  orderedBundles = null,
  siteContract = null
} = {}) {
  const metadata = bundle.languages.get(language);
  invariant(metadata, `Bundle ${bundle.slug} does not contain ${language}`);
  const prefix = normalizeBasePrefix(basePrefix);
  const routes = new Map([...bundle.languages.keys()].map((key) => [key, articleRoute(bundle, key, { state, basePrefix: "" })]));
  const alternateLinks = [...routes.entries()].map(([key, route]) => `<link rel="alternate" hreflang="${LANGUAGE_CONFIG[key].htmlLang}" href="${escapeHtml(siteHref(prefix, route))}" />`).join("\n    ");
  const articleCss = bundle.fileByPath.has("assets/article.css") ? '<link rel="stylesheet" href="../assets/article.css" />' : "";
  const fragmentRecord = bundle.fragments.get(language);
  const hasPublicationScreenshots = elements(fragmentRecord.fragment, "figure").some((node) => hasAttr(node, "data-publication-screenshot"));
  const content = renderScreenshotInspectors(
    renderInteractivePlaceholders(fragmentRecord, bundle, language),
    language,
    siteContract,
    `${bundle.slug}/${language} rendered article`
  );
  const collectionName = bundle.contentType === "blog" ? "blog" : "guides";
  const collectionRoute = `/${collectionName}/${language}/index.html`;
  const collectionLabel = bundle.contentType === "blog" ? (language === "zh" ? "網誌" : "Blog") : (language === "zh" ? "使用指南" : "Guides");
  const backLabel = language === "zh" ? `返回${collectionLabel}` : `Back to ${collectionLabel}`;
  const toc = renderArticleToc(bundle.headings.get(language), language);
  const readingLayoutClass = toc ? "article-reading-layout" : "article-reading-layout article-reading-layout-without-toc";
  const isDocs = bundle.contentType === "tutorial";
  const taxonomy = isDocs && siteContract ? siteContract.docs.documents.find((document) => document.slug === bundle.slug) : null;
  const group = taxonomy ? siteContract.groupsById.get(taxonomy.group_id) : null;
  const breadcrumb = group ? `<nav class="docs-breadcrumb" aria-label="${language === "zh" ? "麵包屑" : "Breadcrumb"}"><a href="${escapeHtml(siteHref(prefix, `/guides/${language}/index.html`))}">${language === "zh" ? "使用指南" : "Guides"}</a><span aria-hidden="true">/</span><span>${escapeHtml(group.labels[language])}</span></nav>` : "";
  const cover = isDocs || bundle.cover === null ? "" : `<figure class="article-cover">
            <img src="../${escapeHtml(bundle.cover.path)}" width="${bundle.cover.width}" height="${bundle.cover.height}" style="object-position:${bundle.cover.focalPoint.x * 100}% ${bundle.cover.focalPoint.y * 100}%" alt="${escapeHtml(metadata.coverAlt)}" />
          </figure>`;
  const main = `<main id="main-content" class="article-shell ${isDocs ? "docs" : "blog"}-article-page shared-gutter">
        <div class="${isDocs ? "markdown-article-layout" : "blog-article-layout"}">
        <article>
          ${breadcrumb}
          <a class="article-back" href="${escapeHtml(siteHref(prefix, collectionRoute))}">${escapeHtml(backLabel)}</a>
          <header class="article-title-block">
            <p class="eyebrow">${escapeHtml(collectionLabel)}</p>
            <h1 id="article-title">${escapeHtml(metadata.title)}</h1>
            <p class="article-description">${escapeHtml(metadata.description)}</p>
            <p class="article-date"><time datetime="${escapeHtml(bundle.date)}">${escapeHtml(bundle.date)}</time></p>
          </header>
          ${cover}
          <div class="${readingLayoutClass}">
            ${toc}
            <div class="article-body-column">
              ${content}
              ${tutorialNeighborLinks(bundle, language, orderedBundles, prefix)}
            </div>
          </div>
        </article>
        </div>
      </main>`;
  const pageRecord = siteContract ? {
    pageId: bundle.contentType === "blog" ? "blog-article" : "docs-article",
    slug: bundle.slug,
    locale: language,
    title: metadata.title,
    description: metadata.description,
    route: articleRoute(bundle, language),
    peerRoutes: Object.fromEntries([...bundle.languages.keys()].map((key) => [key, articleRoute(bundle, key)]))
  } : null;
  return renderShellDocument({
    title: metadata.title,
    description: metadata.description,
    robots,
    active: bundle.contentType === "blog" ? "blog" : "guides",
    language,
    languageRoutes: routes,
    mainHtml: main,
    extraHead: `${siteContract ? "" : alternateLinks}\n    ${articleCss}${siteContract && hasPublicationScreenshots ? SCREENSHOT_INSPECTOR_CSS : ""}`,
    scriptsHtml: `${toc ? renderArticleLocationScript() : ""}${content.includes("data-step-player") ? `<script>(()=>{document.querySelectorAll("[data-step-player]").forEach((root)=>{const steps=JSON.parse(root.getAttribute("data-steps")||"[]");if(!steps.length)return;const video=root.querySelector("[data-step-video]");const caption=root.querySelector("[data-step-caption]");const count=root.querySelector("[data-step-count]");const prev=root.querySelector("[data-step-prev]");const next=root.querySelector("[data-step-next]");const tabs=[...root.querySelectorAll("[data-step-idx]")];let cur=0;const go=(idx,autoplay)=>{if(idx<0||idx>=steps.length)return;cur=idx;const s=steps[cur];tabs.forEach((b,i)=>{b.classList.toggle("is-active",i===cur);b.setAttribute("aria-pressed",String(i===cur));});caption.textContent=s.caption;count.textContent=(cur+1)+" / "+steps.length;prev.disabled=cur===0;next.disabled=cur===steps.length-1;video.pause();video.poster=s.poster;const src=video.querySelector("source");if(src)src.src=s.video;else video.src=s.video;video.load();if(autoplay)video.play().catch(()=>{});};tabs.forEach((b)=>b.addEventListener("click",()=>go(Number(b.dataset.stepIdx),true)));prev.addEventListener("click",()=>go(cur-1,true));next.addEventListener("click",()=>go(cur+1,true));video.addEventListener("ended",()=>{if(cur<steps.length-1)go(cur+1,true);});});})();</script>` : ""}`,
    basePrefix: prefix,
    siteContract,
    pageRecord
  });
}

function collectionCopy(contentType, language) {
  if (contentType === "blog") return language === "zh"
    ? { name: "網誌", description: "閱讀 Oysterun 的雙語產品與工程紀錄。", eyebrow: "Oysterun 工程", heading: "產品背後的實驗。", lead: "閱讀 Oysterun 的產品實驗、工程決策與驗證紀錄。", empty: "目前沒有已發佈的網誌文章。" }
    : { name: "Blog", description: "Read bilingual product and engineering notes from Oysterun.", eyebrow: "Oysterun Engineering", heading: "Experiments behind the product.", lead: "Product experiments, engineering decisions, and verified lessons from Oysterun.", empty: "No published Blog posts yet." };
  return language === "zh"
    ? { name: "文件", description: "依任務查找 Oysterun 文件。", eyebrow: "Oysterun 文件", heading: "依任務尋找文件。", lead: "瀏覽 Host、Session、復原、CLI 與 Skill 等目前文件。", empty: "目前沒有已發佈的文件。" }
    : { name: "Docs", description: "Find Oysterun documentation by task.", eyebrow: "Oysterun Docs", heading: "Find documentation by task.", lead: "Browse current guidance for Hosts, Sessions, recovery, CLI, and Skills.", empty: "No published Docs yet." };
}

export function renderDocsNavigator(siteContract, language, { basePrefix = "", currentSlug = null, currentRoute = null, additionalEntries = [], additionalGroups = [] } = {}) {
  const prefix = normalizeBasePrefix(basePrefix);
  const entries = [...siteContract.docsSearch.filter((entry) => entry.locale === language), ...additionalEntries].sort((a, b) => a.order - b.order);
  const popular = entries.filter((entry) => entry.popular);
  const link = (entry) => `<li><a href="${escapeHtml(siteHref(prefix, entry.route))}"${entry.slug === currentSlug || entry.route === currentRoute ? ' aria-current="page"' : ""} data-doc-search-text="${escapeHtml(`${entry.title} ${entry.description} ${entry.group || ""}`.toLocaleLowerCase())}">${escapeHtml(entry.title)}</a></li>`;
  const groups = [...siteContract.docs.groups, ...additionalGroups.filter((candidate) => !siteContract.docs.groups.some((group) => group.group_id === candidate.group_id))].map((group) => {
    const documents = entries.filter((entry) => entry.group_id === group.group_id);
    if (!documents.length) return "";
    return `<details class="docs-task-group" open id="docs-group-${escapeHtml(group.group_id)}">
              <summary>${escapeHtml(group.labels[language])}</summary>
              <ul>${documents.map(link).join("")}</ul>
            </details>`;
  }).join("\n            ");
  return `<aside class="docs-navigation" aria-label="${language === "zh" ? "文件導覽" : "Docs navigation"}" data-docs-navigation>
          <form class="docs-search" role="search" data-docs-search-form>
            <label for="docs-search-${language}">${language === "zh" ? "搜尋文件" : "Search Docs"}</label>
            <input id="docs-search-${language}" type="search" autocomplete="off" data-docs-search-input />
          </form>
          <a class="docs-getting-started" href="${escapeHtml(siteHref(prefix, `/getting-started/${language}/index.html`))}">${language === "zh" ? "從開始使用開始" : "Start with Getting Started"}</a>
          <section class="docs-popular" aria-labelledby="docs-popular-${language}">
            <h2 id="docs-popular-${language}">${language === "zh" ? "熱門任務" : "Popular tasks"}</h2>
            <ul>${popular.map(link).join("")}</ul>
          </section>
          <details class="docs-navigation-panel" data-docs-navigation-panel open>
            <summary>${language === "zh" ? "瀏覽文件" : "Browse Docs"}</summary>
            <div class="docs-groups" data-docs-groups>
              ${groups}
            </div>
          </details>
          <p class="docs-search-empty" data-docs-search-empty hidden>${language === "zh" ? "找不到符合的文件。" : "No matching documentation."}</p>
        </aside>`;
}

export function renderDocsSearchScript() {
  return `<script>
      (() => {
        const root = document.querySelector("[data-docs-navigation]");
        const input = root?.querySelector("[data-docs-search-input]");
        const empty = root?.querySelector("[data-docs-search-empty]");
        const panel = root?.querySelector("[data-docs-navigation-panel]");
        if (!root || !input || !empty) return;
        const narrow = window.matchMedia("(max-width: 1023px)");
        const syncPanel = () => { if (panel) panel.open = !narrow.matches; };
        syncPanel();
        if (typeof narrow.addEventListener === "function") narrow.addEventListener("change", syncPanel);
        const links = Array.from(root.querySelectorAll("[data-doc-search-text]"));
        const update = () => {
          const query = input.value.trim().toLocaleLowerCase();
          let visible = 0;
          links.forEach((link) => {
            const show = !query || link.dataset.docSearchText.includes(query);
            link.closest("li").hidden = !show;
            if (show) visible += 1;
          });
          root.querySelectorAll(".docs-task-group").forEach((group) => {
            group.hidden = !Array.from(group.querySelectorAll("li")).some((item) => !item.hidden);
            if (query && !group.hidden) group.open = true;
          });
          if (query && panel) panel.open = true;
          empty.hidden = visible > 0;
        };
        input.addEventListener("input", update);
      })();
    </script>`;
}

export function renderCollectionIndex(bundles, contentType, {
  robots = "index,follow",
  basePrefix = "",
  projectionSlugs = new Set(),
  language = "en",
  siteContract = null
} = {}) {
  const prefix = normalizeBasePrefix(basePrefix);
  invariant(LANGUAGE_KEYS.includes(language), `Unsupported collection language: ${language}`);
  const copy = collectionCopy(contentType, language);
  const collectionPath = contentType === "blog" ? "blog" : "docs";
  const cards = bundles.map((bundle) => {
    const primary = bundle.languages.get(language);
    invariant(primary, `Collection bundle ${bundle.slug} is missing ${language}`);
    const projected = projectionSlugs.has(bundle.slug);
    const cover = bundle.cover === null
      ? '<div class="content-card-cover content-card-cover-empty" aria-hidden="true"></div>'
      : `<a class="content-card-cover" href="${escapeHtml(siteHref(prefix, `/${collectionPath}/${bundle.slug}/${language}/index.html`))}">
            <img src="${escapeHtml(siteHref(prefix, `/${collectionPath}/${bundle.slug}/${bundle.cover.path}`))}" width="${bundle.cover.width}" height="${bundle.cover.height}" style="object-position:${bundle.cover.focalPoint.x * 100}% ${bundle.cover.focalPoint.y * 100}%" alt="${escapeHtml(primary.coverAlt)}" loading="lazy" decoding="async" />
          </a>`;
    return `<article class="content-card ${contentType}-card" data-content-slug="${escapeHtml(bundle.slug)}">
          ${cover}
          <p class="content-card-meta"><span>${escapeHtml(bundle.date)}</span><span>${projected ? (language === "zh" ? "草稿預覽" : "Draft preview") : (language === "zh" ? "已發佈" : "Published")}</span></p>
          <h2><a href="${escapeHtml(siteHref(prefix, `/${collectionPath}/${bundle.slug}/${language}/index.html`))}">${escapeHtml(primary.title)}</a></h2>
          <p>${escapeHtml(primary.description)}</p>
        </article>`;
  }).join("\n        ");
  const pageId = contentType === "blog" ? "blog" : "docs";
  const pageConfig = siteContract?.pagesById.get(pageId);
  const intro = siteContract?.pageSources.get(pageId)?.[language]?.html || `<section class="collection-hero"><p class="eyebrow">${escapeHtml(copy.eyebrow)}</p><h1>${escapeHtml(copy.heading)}</h1><p class="lead">${escapeHtml(copy.lead)}</p></section>`;
  let main;
  let collectionScript = "";
  if (contentType === "tutorial" && siteContract) {
    const directory = siteContract.docs.groups.map((group) => {
      const entries = siteContract.docsSearch.filter((entry) => entry.locale === language && entry.group_id === group.group_id).sort((a, b) => a.order - b.order);
      if (!entries.length) return "";
      return `<section class="docs-directory-group" aria-labelledby="directory-${escapeHtml(group.group_id)}-${language}">
            <h2 id="directory-${escapeHtml(group.group_id)}-${language}">${escapeHtml(group.labels[language])}</h2>
            <ul>${entries.map((entry) => `<li><a href="${escapeHtml(siteHref(prefix, entry.route))}"><strong>${escapeHtml(entry.title)}</strong><span>${escapeHtml(entry.description)}</span><small>${escapeHtml(entry.content_kind)}</small></a></li>`).join("")}</ul>
          </section>`;
    }).join("\n          ");
    main = `<main id="main-content" class="docs-page shared-gutter">
        ${intro}
        <div class="docs-layout">
          ${renderDocsNavigator(siteContract, language, { basePrefix: prefix })}
          <div class="docs-directory" aria-label="${language === "zh" ? "所有文件" : "All Docs"}">
            ${directory}
          </div>
        </div>
      </main>`;
    collectionScript = renderDocsSearchScript();
  } else {
    const list = cards || `<p class="content-empty-state">${escapeHtml(copy.empty)}</p>`;
    main = `<main id="main-content" class="collection-page ${contentType}-page shared-gutter">
        ${intro}
        <section class="content-card-grid" aria-label="${escapeHtml(copy.name)}">
          ${list}
        </section>
      </main>`;
  }
  const pageTitle = pageConfig?.titles[language] || `${copy.name} - Oysterun`;
  const pageDescription = pageConfig?.descriptions[language] || copy.description;
  const pageRecord = siteContract ? {
    pageId,
    locale: language,
    title: pageTitle,
    description: pageDescription,
    route: `/${collectionPath}/${language}/index.html`,
    peerRoutes: Object.fromEntries(LANGUAGE_KEYS.map((key) => [key, `/${collectionPath}/${key}/index.html`]))
  } : null;
  return renderShellDocument({
    title: pageTitle,
    description: pageDescription,
    robots,
    active: pageId,
    language,
    languageRoutes: new Map(LANGUAGE_KEYS.map((key) => [key, `/${collectionPath}/${key}/index.html`])),
    mainHtml: main,
    scriptsHtml: collectionScript,
    basePrefix: prefix,
    siteContract,
    pageRecord
  });
}

function componentCsp() {
  return "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'none'; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
}

function renderInteractiveComponent(component) {
  const data = component.data === null ? "" : `<script type="application/json" id="oysterun-component-data">${escapeScriptText(JSON.stringify(component.data))}</script>`;
  const css = component.css ? `<style>${escapeScriptText(component.css)}</style>` : "";
  const js = component.js ? `<script>${escapeScriptText(component.js)}</script>` : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="${escapeHtml(componentCsp())}" />
    <title>${escapeHtml(component.componentId)}</title>
    ${css}
  </head>
  <body>
    ${component.indexHtml}
    ${data}
    ${js}
  </body>
</html>
`;
}

async function copyFileVerified(sourceFile, target) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(sourceFile.absolutePath, target);
  const outputSha256 = await sha256File(target);
  invariant(outputSha256 === sourceFile.sha256, `Copied asset hash mismatch for ${sourceFile.path}`);
  return { path: sourceFile.path, size: sourceFile.size, source_sha256: sourceFile.sha256, output_sha256: outputSha256 };
}

async function renderBundleAssets(bundle, targetDir, { omitCover = false } = {}) {
  const files = [];
  for (const sourceFile of bundle.files) {
    if (!sourceFile.path.startsWith("assets/")) continue;
    if (sourceFile.path.startsWith("assets/interactive/")) continue;
    if (omitCover && bundle.cover !== null && sourceFile.path === bundle.cover.path) continue;
    files.push(await copyFileVerified(sourceFile, path.join(targetDir, ...sourceFile.path.split("/"))));
  }
  for (const component of bundle.validatedInteractiveComponents.values()) {
    const html = renderInteractiveComponent(component);
    const relative = `assets/interactive/${component.componentId}/index.html`;
    const target = path.join(targetDir, ...relative.split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, html);
    files.push({
      path: relative,
      size: Buffer.byteLength(html),
      source_sha256: sha256Bytes(Buffer.from(JSON.stringify(component.sourceFiles.map((file) => ({ path: file.path, sha256: file.sha256 }))))),
      output_sha256: sha256Bytes(Buffer.from(html)),
      compiled: true
    });
    for (const sourceFile of component.sourceFiles) {
      const relativeToComponent = sourceFile.path.slice(component.path.length + 1);
      if (!relativeToComponent.startsWith("assets/")) continue;
      const outputRelative = `assets/interactive/${component.componentId}/${relativeToComponent}`;
      const outputFile = await copyFileVerified(sourceFile, path.join(targetDir, ...outputRelative.split("/")));
      files.push({ ...outputFile, path: outputRelative });
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export async function renderBundleToOutput(bundle, targetDir, options = {}) {
  await fs.rm(targetDir, { recursive: true, force: true });
  await fs.mkdir(targetDir, { recursive: true });
  const assets = await renderBundleAssets(bundle, targetDir, options);
  const pages = [];
  for (const language of [...bundle.languages.keys()].sort()) {
    const html = renderArticlePage(bundle, language, options);
    const relative = `${language}/index.html`;
    const target = path.join(targetDir, language, "index.html");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, html);
    pages.push({ path: relative, size: Buffer.byteLength(html), sha256: sha256Bytes(Buffer.from(html)) });
  }
  return { assets, pages };
}

export async function buildCollection({
  sourceRoot,
  outputRoot,
  contentType,
  outputName = contentType === "blog" ? "blog" : "tutorial",
  manifestSchema = contentType === "blog" ? "oysterun.static_blog_manifest.v3" : "oysterun.static_tutorial_manifest.v3",
  selectedSlug = null,
  state = "published",
  robots = state === "published" ? "index,follow" : "noindex,nofollow",
  basePrefix = "",
  projectionBundles = [],
  projectionSlugs = new Set(),
  shellSha256 = shellContractFingerprint(),
  siteContract = null,
  emitIndexes = true
}) {
  const canonicalBundles = await listBundles({ sourceRoot, contentType, state, outputName, selectedSlug });
  const bySlug = new Map(canonicalBundles.map((bundle) => [bundle.slug, bundle]));
  for (const bundle of projectionBundles) {
    invariant(bundle.contentType === contentType, `Projection type mismatch for ${bundle.slug}`);
    invariant(!bySlug.has(bundle.slug), `Projection slug collision for ${bundle.slug}`);
    bySlug.set(bundle.slug, bundle);
  }
  const bundles = [...bySlug.values()];
  if (contentType === "blog") bundles.sort((a, b) => b.date.localeCompare(a.date) || a.order - b.order || a.slug.localeCompare(b.slug));
  else if (siteContract) {
    const order = new Map(siteContract.docs.documents.map((document) => [document.slug, document.order]));
    bundles.sort((a, b) => order.get(a.slug) - order.get(b.slug));
  } else bundles.sort((a, b) => a.order - b.order || b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  await fs.rm(outputRoot, { recursive: true, force: true });
  await fs.mkdir(outputRoot, { recursive: true });
  const generatedArticles = [];
  for (const bundle of bundles) {
    const rendered = await renderBundleToOutput(bundle, path.join(outputRoot, bundle.slug), {
      state: projectionSlugs.has(bundle.slug) ? "published" : state,
      robots,
      basePrefix,
      orderedBundles: contentType === "tutorial" ? bundles : null,
      siteContract,
      omitCover: contentType === "tutorial" && Boolean(siteContract)
    });
    generatedArticles.push({
      slug: bundle.slug,
      content_id: bundle.contentId,
      source_status: bundle.status,
      rendered_status: projectionSlugs.has(bundle.slug) ? "published_projection" : state,
      date: bundle.date,
      order: bundle.order,
      languages: [...bundle.languages.keys()].sort(),
      ...(contentType === "blog" && bundle.cover !== null ? { cover: bundle.cover } : {}),
      content_sha256: bundle.contentSha256,
      shell_sha256: shellSha256,
      files: [...rendered.pages, ...rendered.assets]
    });
  }
  const publicName = contentType === "blog" ? "blog" : "docs";
  const generatedIndexes = [];
  for (const language of emitIndexes ? LANGUAGE_KEYS : []) {
    const indexHtml = renderCollectionIndex(bundles, contentType, { robots, basePrefix, projectionSlugs, language, siteContract });
    const relative = `${language}/index.html`;
    const indexPath = path.join(outputRoot, language, "index.html");
    await fs.mkdir(path.dirname(indexPath), { recursive: true });
    await fs.writeFile(indexPath, indexHtml);
    generatedIndexes.push({ language, path: relative, sha256: sha256Bytes(Buffer.from(indexHtml)) });
  }
  const indexHtml = emitIndexes ? renderLocaleEntry({
    title: contentType === "blog" ? "Blog — Oysterun" : "Docs — Oysterun",
    description: contentType === "blog"
      ? "Read bilingual product and engineering notes from Oysterun."
      : "Find Oysterun documentation for Host setup, Sessions, recovery, CLI, and Skills.",
    canonicalUrl: `https://oysterun.com/${publicName}/`,
    routeForLocale: (language) => `/${publicName}/${language}/index.html`,
    basePrefix
  }) : null;
  if (emitIndexes) await fs.writeFile(path.join(outputRoot, "index.html"), indexHtml);
  const manifest = {
    schema: manifestSchema,
    content_schema: CONTENT_SCHEMA,
    shell_schema: SHELL_VERSION,
    shell_sha256: shellSha256,
    generated_slugs: bundles.map((bundle) => bundle.slug),
    projection_slugs: [...projectionSlugs].sort(),
    generated_articles: generatedArticles,
    generated_index: emitIndexes ? { path: "index.html", sha256: sha256Bytes(Buffer.from(indexHtml)) } : null,
    generated_indexes: generatedIndexes
  };
  const manifestPath = path.join(outputRoot, "generated_manifest.json");
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { bundles, canonicalBundles, manifest, manifestPath, outputRoot };
}

export async function buildDrafts({ sourceRoot, outputRoot, contentType, outputName = contentType === "blog" ? "blog" : "tutorial", basePrefix = "", shellSha256 = shellContractFingerprint() }) {
  const bundles = await listBundles({ sourceRoot, contentType, state: "draft", outputName });
  await fs.rm(outputRoot, { recursive: true, force: true });
  await fs.mkdir(outputRoot, { recursive: true });
  const rendered = [];
  for (const bundle of bundles) {
    const output = await renderBundleToOutput(bundle, path.join(outputRoot, bundle.slug), {
      state: "draft",
      robots: "noindex,nofollow",
      basePrefix
    });
    rendered.push({ slug: bundle.slug, content_sha256: bundle.contentSha256, ...output });
  }
  const manifest = {
    schema: "oysterun.static_draft_manifest.v2",
    content_schema: CONTENT_SCHEMA,
    shell_schema: SHELL_VERSION,
    shell_sha256: shellSha256,
    robots: "noindex,nofollow",
    generated_slugs: bundles.map((bundle) => bundle.slug),
    generated_articles: rendered.map((item) => ({
      slug: item.slug,
      content_sha256: item.content_sha256,
      pages: item.pages,
      assets: item.assets
    }))
  };
  const manifestPath = path.join(outputRoot, "generated_manifest.json");
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { bundles, rendered, outputRoot, manifest, manifestPath };
}

function renderHomeStageScript() {
  return `<script>
      (() => {
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
        const isZh = document.documentElement.lang.startsWith("zh");

        const phone = window.matchMedia("(max-width: 850px)");
        const main = document.querySelector(".p132-home-page");
        const topics = Array.from(main.querySelectorAll(".phone-topics button"));
        const choices = Array.from(main.querySelectorAll(".phone-choices"));
        const result = main.querySelector("#phone-result");
        const showExample = (button, play) => {
          for (const item of button.parentElement.querySelectorAll("button")) {
            item.setAttribute("aria-pressed", String(item === button));
          }
          result.querySelector("video")?.pause();
          result.replaceChildren(document.importNode(button.nextElementSibling.content, true));
          const clip = result.querySelector("video");
          if (clip && play) {
            clip.muted = true;
            clip.play().catch(() => {});
          }
        };
        const showGroup = (index, play) => {
          topics.forEach((topic, i) => {
            topic.setAttribute("aria-pressed", String(i === index));
            choices[i].hidden = i !== index;
          });
          showExample(choices[index].querySelector('[aria-pressed="true"]'), play);
        };
        topics.forEach((topic, index) => {
          topic.addEventListener("click", () => showGroup(index, true));
          choices[index].querySelectorAll("button").forEach((button) => {
            button.addEventListener("click", () => showExample(button, true));
          });
        });

        // Share the reel, command, links and skill list with the wide layout.
        // Mark their original positions so resizing never duplicates content.
        const placements = [
          [".home-overview-reel", "[data-phone-reel]"],
          [".home-capability-grid", "[data-phone-extras]"],
          [".home-skills-table", "[data-phone-skills]"],
          [".home-linux-installer strong", ".home-final-cta"],
          [".home-linux-installer .install-command", ".home-final-cta"]
        ].map(([selector, destination]) => {
          const element = main.querySelector(selector);
          const marker = document.createComment("wide layout");
          element.before(marker);
          return { element, marker, destination: main.querySelector(destination) };
        });
        const badge = main.querySelector(".home-overview-reel-badge");
        const fullBadge = badge.textContent;
        const installLink = main.querySelector(".home-final-cta a");
        const tutorial = main.querySelector(".home-hero-buttons .secondary");
        const wideTutorial = tutorial.textContent;
        const mobileLayout = () => {
          main.querySelectorAll("video").forEach((video) => video.pause());
          for (const { element, marker, destination } of placements) {
            if (phone.matches) destination.insertBefore(element, destination === installLink.parentNode ? installLink : null);
            else marker.after(element);
          }
          badge.textContent = phone.matches ? fullBadge.split(" · ")[0] : fullBadge;
          tutorial.textContent = phone.matches && isZh ? "查看教學" : wideTutorial;
          main.classList.toggle("phone-layout", phone.matches);
          if (phone.matches && !result.firstElementChild) showGroup(0, false);
        };
        if (phone.matches) mobileLayout();
        phone.addEventListener("change", mobileLayout);
        main.addEventListener("play", (event) => {
          if (!phone.matches) return;
          for (const video of main.querySelectorAll("video")) {
            if (video !== event.target) video.pause();
          }
        }, true);

        // Wide hero preview with hover intent and keyboard selection.
        const topicList = document.querySelector("[data-hero-topic-list]");
        const heroStage = document.querySelector("[data-hero-stage]");
        const mobileMockupTpl = document.querySelector("template[data-hero-mobile-mockup]");
        if (topicList && heroStage) {
          const pills = Array.from(topicList.querySelectorAll("[data-hero-topic]"));
          const mediaHost = heroStage.querySelector("[data-hero-stage-media]");
          const badgeEl = heroStage.querySelector("[data-hero-stage-badge]");
          const captionEl = heroStage.querySelector("[data-hero-stage-caption]");
          let activeTopic = null;
          let hoverTimer = 0;

          const activateHeroTopic = (pill) => {
            if (phone.matches || !pill || !mediaHost) return;
            const key = pill.dataset.heroTopic || "";
            if (key === activeTopic) return;
            activeTopic = key;

            pills.forEach((item) => {
              const selected = item === pill;
              item.classList.toggle("is-active", selected);
              item.setAttribute("aria-selected", selected ? "true" : "false");
            });

            if (badgeEl && pill.dataset.stageBadge) badgeEl.textContent = pill.dataset.stageBadge;
            if (captionEl && pill.dataset.stageCaption) captionEl.textContent = pill.dataset.stageCaption;

            const kind = pill.dataset.stageKind || "image";
            mediaHost.innerHTML = "";
            mediaHost.dataset.stageKind = kind;

            if (kind === "mockup" && mobileMockupTpl) {
              mediaHost.appendChild(mobileMockupTpl.content.cloneNode(true));
            } else if (kind === "video" && pill.dataset.stageVideo) {
              const video = document.createElement("video");
              video.muted = true;
              video.loop = true;
              video.playsInline = true;
              video.preload = "metadata";
              if (pill.dataset.stagePoster) video.poster = pill.dataset.stagePoster;
              video.src = pill.dataset.stageVideo;
              video.setAttribute("aria-label", pill.dataset.stageCaption || pill.dataset.stageBadge || "");
              video.addEventListener("click", () => {
                if (video.requestFullscreen) video.requestFullscreen().catch(() => {});
                else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
              });
              mediaHost.appendChild(video);
              if (!reducedMotion.matches) {
                video.play().catch(() => {});
              } else {
                const playBtn = document.createElement("button");
                playBtn.type = "button";
                playBtn.className = "home-hero-stage-play";
                playBtn.textContent = isZh ? "播放" : "Play";
                playBtn.addEventListener("click", () => {
                  if (video.paused) {
                    video.play().catch(() => {});
                    playBtn.textContent = isZh ? "暫停" : "Pause";
                  } else {
                    video.pause();
                    playBtn.textContent = isZh ? "播放" : "Play";
                  }
                });
                mediaHost.appendChild(playBtn);
              }
            } else if (pill.dataset.stageImage) {
              const img = document.createElement("img");
              img.src = pill.dataset.stageImage;
              img.alt = pill.dataset.stageCaption || pill.dataset.stageBadge || "";
              img.decoding = "async";
              mediaHost.appendChild(img);
            }
          };

          pills.forEach((pill, index) => {
            pill.addEventListener("click", () => {
              window.clearTimeout(hoverTimer);
              activateHeroTopic(pill);
            });
            pill.addEventListener("pointerenter", (event) => {
              if (event.pointerType === "touch") return;
              window.clearTimeout(hoverTimer);
              hoverTimer = window.setTimeout(() => activateHeroTopic(pill), 180);
            });
            pill.addEventListener("pointerleave", () => {
              window.clearTimeout(hoverTimer);
            });
            pill.addEventListener("keydown", (event) => {
              let next = -1;
              if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % pills.length;
              else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + pills.length) % pills.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = pills.length - 1;
              if (next >= 0) {
                event.preventDefault();
                pills[next].focus();
                activateHeroTopic(pills[next]);
              }
            });
          });

          const initial = pills.find((item) => item.classList.contains("is-active")) || pills[0];
          const syncHero = () => {
            if (phone.matches) {
              window.clearTimeout(hoverTimer);
              mediaHost.querySelector("video")?.pause();
              activeTopic = null;
            } else {
              activateHeroTopic(pills.find((item) => item.classList.contains("is-active")) || initial);
            }
          };
          phone.addEventListener("change", syncHero);
          syncHero();
        }

        // Wide feature showcase, mapped by panel ID.
        const tabBar = document.querySelector("[data-feature-tabs]");
        const stage = document.querySelector("[data-feature-stage]");
        if (tabBar && stage) {
          const tabs = Array.from(tabBar.querySelectorAll("[data-feature-target]"));
          const panels = Array.from(stage.querySelectorAll(".home-clip-card"));
          const panelById = new Map(panels.map((panel) => [panel.id, panel]));
          const controls = document.querySelector("[data-feature-stage-controls]");
          const prevBtn = controls?.querySelector("[data-feature-prev]");
          const nextBtn = controls?.querySelector("[data-feature-next]");
          const counterEl = controls?.querySelector("[data-feature-counter]");
          if (tabs.length && tabs.every((tab) => panelById.has(tab.dataset.featureTarget))) {
            let current = 0;
            stage.setAttribute("data-stage-ready", "true");
            if (controls) controls.hidden = false;

            tabs.forEach((tab) => {
              const panel = panelById.get(tab.dataset.featureTarget);
              const heading = panel?.querySelector(".home-clip-copy h3");
              if (heading && tab.dataset.stageTitle) {
                heading.textContent = tab.dataset.stageTitle;
              }
            });

            const selectFeature = (index, { scrollTab = false, autoplay = true } = {}) => {
              const targetIdx = ((index % tabs.length) + tabs.length) % tabs.length;
              current = targetIdx;
              const targetId = tabs[targetIdx].dataset.featureTarget;
              tabs.forEach((tab, idx) => {
                const active = idx === targetIdx;
                tab.classList.toggle("is-active", active);
                tab.setAttribute("aria-selected", active ? "true" : "false");
                tab.setAttribute("tabindex", active ? "0" : "-1");
              });
              panels.forEach((panel) => {
                const active = panel.id === targetId;
                panel.classList.toggle("is-stage-active", active);
                const video = panel.querySelector("video");
                if (!video) return;
                if (active) {
                  if (video.dataset.poster && !video.getAttribute("poster")) {
                    video.setAttribute("poster", video.dataset.poster);
                  }
                  if (autoplay && !reducedMotion.matches) {
                    try {
                      if (video.readyState >= 1) video.currentTime = 0;
                    } catch {
                      // Ignore seek errors before metadata is loaded.
                    }
                    video.play().catch(() => {});
                  }
                } else if (!video.paused) {
                  video.pause();
                }
              });
              if (counterEl) counterEl.textContent = (targetIdx + 1) + " / " + tabs.length;
              if (scrollTab && tabs[targetIdx]) {
                tabs[targetIdx].scrollIntoView({ behavior: "auto", inline: "nearest", block: "nearest" });
              }
            };

            tabs.forEach((tab, idx) => {
              tab.addEventListener("click", () => selectFeature(idx, { scrollTab: true, autoplay: true }));
              tab.addEventListener("keydown", (event) => {
                let next = -1;
                if (event.key === "ArrowRight") next = (idx + 1) % tabs.length;
                else if (event.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
                else if (event.key === "Home") next = 0;
                else if (event.key === "End") next = tabs.length - 1;
                if (next >= 0) {
                  event.preventDefault();
                  tabs[next].focus();
                  selectFeature(next, { scrollTab: true, autoplay: true });
                }
              });
            });

            prevBtn?.addEventListener("click", () => selectFeature(current - 1, { scrollTab: true, autoplay: true }));
            nextBtn?.addEventListener("click", () => selectFeature(current + 1, { scrollTab: true, autoplay: true }));

            const hashId = window.location.hash ? window.location.hash.slice(1) : "";
            const hashIndex = hashId ? tabs.findIndex((tab) => tab.dataset.featureTarget === hashId) : -1;
            selectFeature(hashIndex >= 0 ? hashIndex : 0, { scrollTab: false, autoplay: false });
          }
        }
      })();
    </script>`;
}

export async function buildShellPages({
  repoRoot = DEFAULT_REPO_ROOT,
  siteRoot = DEFAULT_SITE_ROOT,
  basePrefix = "",
  robots = "index,follow",
  siteContract = null
} = {}) {
  const contract = siteContract || await readP132PublicSiteContract({ repoRoot });
  const inventory = await buildPublishedPageInventory(contract);
  const inventoryByIdentity = new Map(inventory.map((page) => [`${page.pageId}:${page.locale}`, page]));
  const localized = [];
  await fs.mkdir(siteRoot, { recursive: true });
  for (const pageId of ["home", "overview", "getting-started", "faq", "privacy", "account-deletion", "report-abuse"]) {
    for (const language of LANGUAGE_KEYS) {
      const page = inventoryByIdentity.get(`${pageId}:${language}`);
      invariant(page, `Missing P132 shell page inventory: ${pageId}/${language}`);
      const source = contract.pageSources.get(pageId)[language];
      const main = `<main id="main-content" class="p132-page p132-${pageId}-page shared-gutter">
        ${source.html}
      </main>`;
      const html = renderShellDocument({
        title: page.title,
        description: page.description,
        robots,
        active: ["privacy", "account-deletion", "report-abuse"].includes(pageId) ? null : pageId === "overview" ? "getting-started" : pageId,
        language,
        languageRoutes: new Map(LANGUAGE_KEYS.map((key) => [key, page.peerRoutes[key]])),
        mainHtml: main,
        scriptsHtml: `${pageId === "home" ? `${contract.homeAnalytics}${renderHomeStageScript()}` : ""}${source.html.includes("data-prompt-copy") ? renderPromptCopyScript() : ""}${pageId === "report-abuse" ? renderReportAbusePrefillScript(language) : ""}`,
        basePrefix,
        siteContract: contract,
        pageRecord: page
      });
      const target = path.join(siteRoot, ...page.route.slice(1).split("/"));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, html);
      localized.push({ page_id: pageId, language, path: page.route.slice(1), sha256: sha256Bytes(Buffer.from(html)) });
    }
    const pageConfig = contract.pagesById.get(pageId);
    const routeForLocale = (language) => pageConfig.route.replace(":locale", language);
    const neutralRelative = pageId === "home" ? "index.html" : `${pageId}/index.html`;
    const neutral = renderLocaleEntry({
      routeForLocale,
      title: pageConfig.titles.en,
      description: pageConfig.descriptions.en,
      canonicalUrl: `${contract.site.public_origin}${pageId === "home" ? "/" : `/${pageId}/`}`,
      basePrefix
    });
    const neutralPath = path.join(siteRoot, ...neutralRelative.split("/"));
    await fs.mkdir(path.dirname(neutralPath), { recursive: true });
    await fs.writeFile(neutralPath, neutral);
  }
  for (const language of LANGUAGE_KEYS) {
    const title = contract.site.catalog.not_found_title[language];
    const description = contract.site.catalog.not_found_description[language];
    const main = `<main id="main-content" class="p132-page shared-gutter"><section class="p132-hero"><p class="eyebrow">404</p><h1>${escapeHtml(title)}</h1><p class="lead">${escapeHtml(description)}</p><a class="button primary" href="${escapeHtml(siteHref(basePrefix, `/${language}/index.html`))}">${escapeHtml(contract.site.catalog.back_home[language])}</a></section></main>`;
    const html = renderShellDocument({ title: `${title} — Oysterun`, description, robots: "noindex,nofollow", language, languageRoutes: new Map(LANGUAGE_KEYS.map((key) => [key, `/404/${key}/index.html`])), mainHtml: main, basePrefix });
    const target = path.join(siteRoot, "404", language, "index.html");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, html);
  }
  return {
    schema: "oysterun.static_shell_pages.v3",
    localized
  };
}

export async function copyDirectoryExact(sourceRoot, targetRoot) {
  const sourceManifest = await fileManifest(sourceRoot);
  await fs.rm(targetRoot, { recursive: true, force: true });
  for (const file of sourceManifest) {
    const source = path.join(sourceRoot, ...file.path.split("/"));
    const target = path.join(targetRoot, ...file.path.split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(source, target);
    invariant(await sha256File(target) === file.sha256, `Copy hash mismatch for ${file.path}`);
  }
  return sourceManifest;
}

export async function fileManifest(root) {
  if (!(await pathExists(root))) return [];
  const output = [];
  async function visit(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const target = path.join(folder, entry.name);
      const stat = await fs.lstat(target);
      invariant(!stat.isSymbolicLink(), `Manifest cannot follow symlink: ${target}`);
      if (stat.isDirectory()) await visit(target);
      else {
        invariant(stat.isFile(), `Manifest only supports files: ${target}`);
        const bytes = await fs.readFile(target);
        output.push({ path: toPosix(path.relative(root, target)), size: bytes.length, sha256: sha256Bytes(bytes) });
      }
    }
  }
  await visit(root);
  return output;
}
