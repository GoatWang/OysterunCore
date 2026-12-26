import fs from "node:fs/promises";
import path from "node:path";
import { parse, parseFragment } from "parse5";

export const P132_SITE_SCHEMA = "oysterun.public_site.v1";
export const P132_DOCS_SCHEMA = "oysterun.docs_taxonomy.v1";
export const P132_SEARCH_SCHEMA = "oysterun.docs_search.v1";
export const P228_INSTALL_SCHEMA = "oysterun.public_host_install.v1";
export const PRODUCT_SITE_LINKS_SCHEMA = "oysterun.product_site_links.v1";
export const SOCIAL_PREVIEW_PATH = "/assets/oysterun-social-preview.png";
const LOCALES = Object.freeze(["en", "zh"]);
const REQUIRED_CATALOG_KEYS = Object.freeze([
  "all_docs",
  "back_home",
  "browse_docs",
  "docs_search",
  "footer_tagline",
  "github_label",
  "inspect_screenshot",
  "language_label",
  "menu_label",
  "next",
  "not_found_description",
  "not_found_title",
  "on_this_page",
  "previous",
  "privacy",
  "screenshot_inspector_region",
  "skip_to_content"
]);
const PUBLIC_SECRET_PATTERNS = Object.freeze([
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\bAKIA[A-Z0-9]{16}\b/u,
  /\b(?:sk|ghp)_[A-Za-z0-9_-]{20,}\b/u,
  /\bBearer\s+[A-Za-z0-9._~-]{20,}\b/u
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactLocalizedPair(value, label) {
  invariant(plainObject(value), `${label} must be a localized object`);
  invariant(JSON.stringify(Object.keys(value).sort()) === JSON.stringify(LOCALES), `${label} must contain exactly en and zh`);
  for (const locale of LOCALES) invariant(typeof value[locale] === "string" && value[locale].trim(), `${label}.${locale} must be non-empty`);
}

function safeSlug(slug) {
  invariant(typeof slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug), `Unsafe slug: ${slug}`);
  return slug;
}

function xmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function markdownEscape(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

async function readJson(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid required JSON ${filePath}: ${error.message}`);
  }
}

async function directoryNames(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

function htmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function fragmentIds(html) {
  const ids = new Set();
  const visit = (node) => {
    const id = attribute(node, "id");
    if (id) ids.add(id);
    for (const child of node.childNodes || []) visit(child);
  };
  visit(parseFragment(html));
  return ids;
}

export function validateProductSiteLinks({ registry, site, pageSources }) {
  invariant(plainObject(registry) && registry.schema === PRODUCT_SITE_LINKS_SCHEMA, `Unexpected product-linked site URL schema: ${registry?.schema}`);
  invariant(Array.isArray(registry.links) && registry.links.length > 0, "Product-linked site URL registry must contain links");
  const pagesByRoute = new Map(site.pages.filter((page) => !page.route.includes(":slug")).map((page) => [page.route, page]));
  for (const link of registry.links) {
    invariant(plainObject(link) && typeof link.url === "string", "Product-linked site URL entry must contain url");
    const url = new URL(link.url);
    invariant(url.origin === site.public_origin, `Product-linked site URL must use ${site.public_origin}: ${link.url}`);
    invariant(url.hash.length > 1, `Product-linked site URL must contain an anchor: ${link.url}`);
    const localeMatch = url.pathname.match(/\/(en|zh)\/index\.html$/u);
    invariant(localeMatch, `Product-linked site URL must target a localized page: ${link.url}`);
    const routeTemplate = url.pathname.replace(`/${localeMatch[1]}/index.html`, "/:locale/index.html");
    const page = pagesByRoute.get(routeTemplate);
    invariant(page, `Product-linked site URL is not a declared page route: ${link.url}`);
    const anchor = decodeURIComponent(url.hash.slice(1));
    for (const locale of LOCALES) {
      const source = pageSources.get(page.page_id)?.[locale];
      invariant(source, `Product-linked site URL is missing ${locale} page source: ${link.url}`);
      invariant(fragmentIds(source.html).has(anchor), `Product-linked site anchor #${anchor} is missing from ${page.route.replace(":locale", locale)}`);
    }
  }
  return registry;
}

function validateInstallContract(install) {
  invariant(plainObject(install), "P228 Host install contract must be an object");
  invariant(install.schema === P228_INSTALL_SCHEMA, `Unexpected P228 Host install schema: ${install.schema}`);
  invariant(install.minimum_node_major === 20, "P228 minimum Node.js major must remain 20");
  invariant(install.recommended_node_major === 22, "P228 recommended Node.js major must remain 22");
  invariant(install.install_command === "npm install -g oysterun@latest --prefer-online", "P228 public install command must use oysterun@latest");
  invariant(install.linux_installer_url === "https://oysterun.com/install.sh", "P230 Linux installer URL drifted");
  invariant(install.linux_installer_command === "curl -fsSL https://oysterun.com/install.sh | bash", "P230 primary installer command must be the accepted one-line macOS/Linux command");
  invariant(install.universal_installer_url === "https://oysterun.com/install.sh", "P230 universal installer URL drifted");
  invariant(install.universal_installer_command === install.linux_installer_command, "P230 macOS/Linux installer command must be identical");
  invariant(install.version_command === "oysterun --version", "P228 version command drifted");
  invariant(install.first_run_command === "oysterun", "P228 first-run command drifted");
  invariant(install.setup_command === "oysterun setup", "P228 setup command drifted");
  invariant(install.status_command === "oysterun service:status", "P228 status command drifted");
  invariant(install.qr_command === "oysterun show-qr", "P228 QR command drifted");
  invariant(/^https:\/\/apps\.apple\.com\//u.test(install.app_store_url), "P228 App onboarding destination must be an Apple App Store URL");
  exactLocalizedPair(install.getting_started_routes, "host_install.getting_started_routes");
  invariant(plainObject(install.platforms), "P228 Host install platforms must be an object");
  invariant(JSON.stringify(Object.keys(install.platforms).sort()) === JSON.stringify(["linux", "macos"]), "P228 Host install platforms must be exactly Linux and macOS");
  for (const [platform, config] of Object.entries(install.platforms)) {
    invariant(plainObject(config) && typeof config.identity === "string" && config.identity, `Invalid P228 ${platform} identity`);
    invariant(typeof config.expected_prefix === "string" && config.expected_prefix, `Missing P228 ${platform} expected prefix`);
    invariant(Array.isArray(config.blocks) && config.blocks.length >= 4, `P228 ${platform} command blocks are incomplete`);
    const blockIds = new Set();
    for (const block of config.blocks) {
      invariant(plainObject(block) && /^[a-z]+(?:-[a-z]+)*$/u.test(block.id) && !blockIds.has(block.id), `Invalid or duplicate P228 ${platform} block`);
      invariant(Array.isArray(block.commands) && block.commands.every((command) => typeof command === "string" && command), `Invalid P228 ${platform}/${block.id} commands`);
      blockIds.add(block.id);
    }
  }
  const allCommands = Object.values(install.platforms).flatMap((platform) => platform.blocks.flatMap((block) => block.commands));
  invariant(allCommands.filter((command) => command === install.install_command).length === 2, "P228 install command must be shared by both platforms");
  invariant(!allCommands.some((command) => /sudo\s+npm\s+install/u.test(command)), "P228 must never recommend sudo npm install");
  invariant(
    allCommands.some((command) => command.includes(".local/share/oysterun/runtime/current/bin/node")),
    "P262 Oysterun-managed Node.js 22 runtime verification is missing"
  );
  return install;
}

function commandBlock(commands) {
  return `<pre class="install-command"><code>${commands.map(htmlEscape).join("\n")}</code></pre>`;
}

function renderInstallSummary(install, locale) {
  const labels = locale === "zh"
    ? { title: "macOS 或 Ubuntu 22.04 以上 Host", body: "同一份安裝程式會選擇正確平台流程並開啟引導設定。", link: "查看完整安裝與連線步驟" }
    : { title: "macOS or Ubuntu 22.04+ Host", body: "The same installer selects the correct platform path and opens guided setup.", link: "Open the complete install and connection steps" };
  return `<div class="install-summary-grid">
  <article class="install-summary-card"><h3>${labels.title}</h3>${commandBlock(install.universal_installer_command.split("\n"))}</article>
</div><p>${labels.body}</p><p><a class="button secondary" href="${htmlEscape(install.getting_started_routes[locale])}">${labels.link}</a></p>`;
}

function renderHomeLinuxInstaller(install, locale) {
  const title = locale === "zh" ? "macOS 或 Ubuntu 22.04 以上：一行安裝" : "macOS or Ubuntu 22.04+: install in one line";
  return `<strong>${title}</strong>${commandBlock(install.universal_installer_command.split("\n"))}`;
}

function renderHomeActions(install, locale) {
  const start = locale === "zh" ? "開始使用" : "Get started";
  const tutorials = locale === "zh" ? "查看教學" : "See tutorials";
  return `<div class="home-linux-installer" data-p230-home-linux-installer><div class="home-hero-buttons"><a class="button primary" href="${htmlEscape(install.getting_started_routes[locale])}" data-landing-cta="install_host_hero" data-landing-cta-position="hero" data-landing-nav="getting-started" data-landing-install-intent="host_install">${start}</a><a class="button secondary" href="/tutorials/${locale}/index.html" data-landing-cta="tutorials_hero" data-landing-cta-position="hero" data-landing-nav="tutorials">${tutorials}</a></div></div>`;
}

// The three pages of the Getting Started section (Owner 2026-11-24, site map option A).
export const GETTING_STARTED_PAGES = Object.freeze([
  Object.freeze({ id: "start", route: "/getting-started/:locale/index.html", labels: Object.freeze({ en: "Quick start", zh: "快速開始" }) }),
  Object.freeze({ id: "install", route: "/getting-started/install/:locale/index.html", labels: Object.freeze({ en: "Full install", zh: "完整安裝" }) }),
  Object.freeze({ id: "how-oysterun-works", route: "/getting-started/how-oysterun-works/:locale/index.html", labels: Object.freeze({ en: "How Oysterun works", zh: "Oysterun 怎麼運作" }) })
]);

export function renderGettingStartedNav(locale, currentId) {
  const label = locale === "zh" ? "開始使用的頁面" : "Getting Started pages";
  const links = GETTING_STARTED_PAGES.map((page) => `<li><a href="${page.route.replace(":locale", locale)}"${page.id === currentId ? ' aria-current="page"' : ""}>${htmlEscape(page.labels[locale])}</a></li>`).join("");
  return `<nav class="getting-started-nav" aria-label="${label}" data-getting-started-nav><ol>${links}</ol></nav>`;
}

function renderInstallGuide(install, locale) {
  const labels = locale === "zh" ? {
    macos: "macOS", linux: "Linux（Ubuntu）", expected: "預期結果", install: "下載、檢視並執行", macBody: "安裝程式保留目前的 macOS 使用者，使用獨立驗證的 Oysterun Node.js 22 執行環境，不要求 Homebrew，也不會修改你的 npm 設定或系統 Node.js。", linuxBody: "一般或 sudo 啟動保留原使用者；只有 direct-root Linux 伺服器建立或重用專用 oysterun 使用者，並使用獨立驗證的 Oysterun Node.js 22 執行環境。", next: "下一步：在本機使用或啟用遠端連線", nextBody: "設定完成後，Host 預設以 Local only 模式在本機啟動，可直接開啟 http://localhost:8802/app/sessions（或透過 SSH 埠轉發存取）。需要手機或外網遠端連線時，再以經審核驗證的 Apple 或 Google 帳號綁定 Host 並掃描 10 分鐘一次性綁定 QR code。不要保存或公開任何有效 QR code。", app: "下載 Oysterun App"
  } : {
    macos: "macOS", linux: "Linux (Ubuntu)", expected: "Expected result", install: "Download, inspect, and run", macBody: "The installer retains the current macOS user and uses a private, checksum-verified Oysterun Node.js 22 runtime without requiring Homebrew or changing your npm configuration or terminal PATH Node.js.", linuxBody: "An ordinary or sudo launch retains the original user. Only a direct-root Linux server creates or reuses the dedicated oysterun user, using a private checksum-verified Oysterun Node.js 22 runtime.", next: "Next: use locally or enable Remote Access", nextBody: "After setup finishes, the Host starts in Local only mode so you can open http://localhost:8802/app/sessions right away (or over SSH port forwarding). When you want phone or remote access, bind the Host to a verified Apple or Google account and scan the 10-minute single-use Binding QR in the Oysterun App. Never save or publish an active QR code.", app: "Download the Oysterun App"
  };
  const renderPlatform = (platform) => {
    const config = install.platforms[platform];
    const body = platform === "macos" ? labels.macBody : labels.linuxBody;
    const expected = platform === "linux" ? `${config.expected_home}; ${config.expected_prefix}` : config.expected_prefix;
    return `<section class="install-platform" aria-labelledby="install-${platform}-title"><h3 id="install-${platform}-title">${labels[platform]}</h3><p>${body}</p><h4>${labels.install}</h4>${commandBlock(install.universal_installer_command.split("\n"))}<p class="install-expected"><strong>${labels.expected}:</strong> <code>${htmlEscape(expected)}</code></p></section>`;
  };
  return `<div class="install-platform-grid">${renderPlatform("macos")}${renderPlatform("linux")}</div><section class="install-next" aria-labelledby="install-next-title"><h3 id="install-next-title">${labels.next}</h3><p>${labels.nextBody}</p><p><a class="button secondary" href="${htmlEscape(install.app_store_url)}" target="_blank" rel="noopener" data-landing-external-type="app_store">${labels.app}</a></p></section>`;
}

function expandInstallPlaceholders(html, install, locale, sourcePath) {
  const replacements = new Map([
    ["<div data-p228-home-install-entry></div>", renderHomeActions(install, locale)],
    ["<div data-p228-home-install-command></div>", renderHomeLinuxInstaller(install, locale)],
    ["<div data-p228-overview-install></div>", renderInstallSummary(install, locale)],
    ["<div data-p228-getting-started-install></div>", renderInstallGuide(install, locale)],
    ["<div data-getting-started-nav-how></div>", renderGettingStartedNav(locale, "how-oysterun-works")]
  ]);
  let output = html;
  for (const [placeholder, replacement] of replacements) output = output.replace(placeholder, replacement);
  invariant(!/data-p228-(?:home|overview|getting-started)-install/u.test(output), `Unexpanded P228 install placeholder: ${sourcePath}`);
  return output;
}

async function loadPageSources({ repoRoot, site, install }) {
  const pageSources = new Map();
  for (const pageId of ["home", "overview", "getting-started", "docs", "blog", "faq", "privacy", "account-deletion", "report-abuse"]) {
    const localized = {};
    for (const locale of LOCALES) {
      let sourcePath = path.join(repoRoot, "static", "site_source", "pages", pageId, `${locale}.html`);
      let html;
      if (pageId === "getting-started") {
        const markdownRoot = path.join(repoRoot, "static", "site_source", "content", "pages", "getting-started");
        const folders = await directoryNames(markdownRoot);
        invariant(folders.includes("start"), "Getting Started must have its quick-start Markdown page folder 'start'");
        sourcePath = path.join(markdownRoot, "start", `${locale}.md`);
        const markdown = await fs.readFile(sourcePath, "utf8");
        const title = markdown.match(/^title:\s*(.+)$/mu)?.[1];
        invariant(title, `Getting Started Markdown title is missing: ${sourcePath}`);
        const ids = [...markdown.matchAll(/^#{2,6}\s+.+?\s+\{#([a-z][a-z0-9-]*)\}\s*$/gmu)].map((match) => match[1]);
        html = `<h1>${htmlEscape(title)}</h1>${ids.map((id) => `<h2 id="${id}">${id}</h2>`).join("")}`;
      } else html = expandInstallPlaceholders(await fs.readFile(sourcePath, "utf8"), install, locale, sourcePath);
      invariant((html.match(/<h1\b/gu) || []).length === 1, `Page source must contain exactly one H1: ${sourcePath}`);
      invariant(!/<(?:main|header|footer|script|style)\b/iu.test(html), `Page source contains a shared-shell element: ${sourcePath}`);
      invariant(!html.includes("/tutorial/"), `Page source contains a removed Tutorial route: ${sourcePath}`);
      localized[locale] = { html, path: sourcePath };
    }
    pageSources.set(pageId, localized);
  }
  invariant(site.pages.filter((page) => !page.route.includes(":slug") && page.kind !== "markdown-index").every((page) => pageSources.has(page.page_id)), "Localized page source inventory and site manifest differ");
  return pageSources;
}

function validateSiteManifest(site) {
  invariant(site.schema === P132_SITE_SCHEMA, `Unexpected P132 public-site schema: ${site.schema}`);
  invariant(site.public_origin === "https://oysterun.com", "P132 public origin must be https://oysterun.com");
  invariant(JSON.stringify(Object.keys(site.locales || {}).sort()) === JSON.stringify(LOCALES), "P132 locales must be exactly en and zh");
  invariant(JSON.stringify(site.locale_precedence) === JSON.stringify(["manual", "stored", "browser", "en"]), "Unexpected locale precedence");
  for (const locale of LOCALES) {
    const record = site.locales[locale];
    invariant(plainObject(record) && typeof record.html_lang === "string" && typeof record.label === "string", `Invalid locale record: ${locale}`);
  }
  invariant(Array.isArray(site.pages) && site.pages.length > 0, "P132 pages must be a non-empty array");
  const pageIds = new Set();
  const routes = new Set();
  for (const page of site.pages) {
    invariant(typeof page.page_id === "string" && !pageIds.has(page.page_id), `Duplicate or invalid page_id: ${page.page_id}`);
    invariant(typeof page.kind === "string" && page.kind, `Missing kind for ${page.page_id}`);
    invariant(typeof page.route === "string" && page.route.startsWith("/") && page.route.endsWith("/index.html"), `Invalid route template for ${page.page_id}`);
    invariant(!page.route.includes("/tutorial/"), `Legacy Tutorial route is prohibited: ${page.route}`);
    invariant(!routes.has(page.route), `Duplicate route template: ${page.route}`);
    invariant(page.route.includes(":locale"), `Localized page route is missing :locale: ${page.route}`);
    if (page.route.includes(":slug")) invariant(["docs-article", "blog-article"].includes(page.page_id), `Unexpected slug route: ${page.page_id}`);
    else {
      exactLocalizedPair(page.titles, `${page.page_id}.titles`);
      exactLocalizedPair(page.descriptions, `${page.page_id}.descriptions`);
    }
    pageIds.add(page.page_id);
    routes.add(page.route);
  }
  invariant(Array.isArray(site.navigation), "P132 navigation must be an array");
  invariant(JSON.stringify(site.navigation.map((item) => item.page_id)) === JSON.stringify(["getting-started", "guides", "tutorials", "faq", "blog"]), "Unexpected primary navigation order");
  for (const item of site.navigation) {
    invariant(pageIds.has(item.page_id), `Navigation references unknown page: ${item.page_id}`);
    exactLocalizedPair(item.labels, `navigation.${item.page_id}.labels`);
  }
  invariant(plainObject(site.catalog), "P132 catalog must be an object");
  invariant(JSON.stringify(Object.keys(site.catalog).sort()) === JSON.stringify(REQUIRED_CATALOG_KEYS), "P132 catalog contains missing or orphan keys");
  for (const [key, value] of Object.entries(site.catalog)) exactLocalizedPair(value, `catalog.${key}`);
}

function validateDocsManifest(docs) {
  invariant(docs.schema === P132_DOCS_SCHEMA, `Unexpected P132 Docs schema: ${docs.schema}`);
  invariant(Array.isArray(docs.groups) && docs.groups.length > 0, "P132 Docs taxonomy must contain task groups");
  const groupIds = new Set();
  for (const group of docs.groups) {
    invariant(typeof group.group_id === "string" && !groupIds.has(group.group_id), `Duplicate or invalid Docs group: ${group.group_id}`);
    exactLocalizedPair(group.labels, `docs.groups.${group.group_id}.labels`);
    groupIds.add(group.group_id);
  }
  invariant(Array.isArray(docs.documents) && docs.documents.length > 0, "P132 Docs documents must be non-empty");
  const slugs = new Set();
  const orders = new Set();
  for (const document of docs.documents) {
    safeSlug(document.slug);
    invariant(!slugs.has(document.slug), `Duplicate Docs slug: ${document.slug}`);
    invariant(groupIds.has(document.group_id), `Docs document references unknown group: ${document.slug}`);
    invariant(["tutorial", "how-to", "reference", "explanation", "troubleshooting"].includes(document.content_kind), `Invalid content_kind for ${document.slug}`);
    invariant(Number.isInteger(document.order) && document.order > 0 && !orders.has(document.order), `Duplicate or invalid Docs order for ${document.slug}`);
    invariant(typeof document.popular === "boolean", `Docs popular flag must be boolean: ${document.slug}`);
    slugs.add(document.slug);
    orders.add(document.order);
  }
  invariant(JSON.stringify([...orders].sort((a, b) => a - b)) === JSON.stringify(Array.from({ length: docs.documents.length }, (_, index) => index + 1)), "Docs order must be contiguous from one");
}

async function loadPublishedBundles({ repoRoot, sourceName, contentType }) {
  const root = path.join(repoRoot, "static", "site_source", "content", sourceName, "published");
  const bundles = [];
  for (const folder of await directoryNames(root)) {
    const bundleRoot = path.join(root, folder);
    const content = await readJson(path.join(bundleRoot, "content.json"));
    invariant(content.slug === folder, `Published ${contentType} slug/folder mismatch: ${folder}`);
    invariant(content.status === "published", `Published ${contentType} source is not published: ${folder}`);
    invariant(content.content_type === contentType, `Published ${folder} has unexpected content_type: ${content.content_type}`);
    invariant(plainObject(content.languages) && JSON.stringify(Object.keys(content.languages).sort()) === JSON.stringify(LOCALES), `${folder}.languages must contain exactly en and zh`);
    const languages = {};
    for (const locale of LOCALES) {
      const metadata = content.languages[locale];
      invariant(plainObject(metadata), `Invalid language metadata for ${folder}/${locale}`);
      for (const key of ["path", "title", "description"]) invariant(typeof metadata[key] === "string" && metadata[key], `Missing ${key} for ${folder}/${locale}`);
      const fragmentPath = path.join(bundleRoot, ...metadata.path.split("/"));
      languages[locale] = { ...metadata, fragment: await fs.readFile(fragmentPath, "utf8") };
    }
    bundles.push({ ...content, bundleRoot, languages });
  }
  return bundles;
}

function textContent(node) {
  if (node.nodeName === "#text") return node.value || "";
  return (node.childNodes || []).map(textContent).join("");
}

function attribute(node, name) {
  return (node.attrs || []).find((item) => item.name === name)?.value || "";
}

function inlineMarkdown(node) {
  if (node.nodeName === "#text") return (node.value || "").replace(/\s+/gu, " ");
  const content = (node.childNodes || []).map(inlineMarkdown).join("");
  if (node.tagName === "a") return `[${content.trim()}](${attribute(node, "href")})`;
  if (node.tagName === "code") return `\`${content.trim()}\``;
  if (["strong", "b"].includes(node.tagName)) return `**${content.trim()}**`;
  if (["em", "i"].includes(node.tagName)) return `*${content.trim()}*`;
  if (node.tagName === "br") return "\n";
  return content;
}

function blocksToMarkdown(node, listDepth = 0) {
  if (node.nodeName === "#text") return node.value?.trim() ? `${node.value.trim()}\n\n` : "";
  if (/^h[1-6]$/u.test(node.tagName || "")) return `${"#".repeat(Number(node.tagName.slice(1)))} ${inlineMarkdown(node).trim()}\n\n`;
  if (node.tagName === "p") return `${inlineMarkdown(node).trim()}\n\n`;
  if (node.tagName === "pre") return `\`\`\`\n${textContent(node).trim()}\n\`\`\`\n\n`;
  if (node.tagName === "a") return `${inlineMarkdown(node).trim()}\n\n`;
  if (node.tagName === "img") return `![${attribute(node, "alt")}](${attribute(node, "src")})\n\n`;
  if (node.tagName === "li") {
    const marker = node.parentNode?.tagName === "ol" ? "1." : "-";
    const own = (node.childNodes || []).filter((child) => !["ul", "ol"].includes(child.tagName)).map((child) => blocksToMarkdown(child, listDepth + 1)).join("").trim();
    const nested = (node.childNodes || []).filter((child) => ["ul", "ol"].includes(child.tagName)).map((child) => blocksToMarkdown(child, listDepth + 1)).join("");
    const indent = `${"  ".repeat(listDepth)}   `;
    const ownLines = own.split("\n");
    const renderedOwn = `${"  ".repeat(listDepth)}${marker} ${ownLines[0]}${ownLines.slice(1).map((line) => line ? `\n${indent}${line}` : "\n").join("")}`;
    return `${renderedOwn}\n${nested}`;
  }
  if (["ul", "ol"].includes(node.tagName)) return `${(node.childNodes || []).map((child) => blocksToMarkdown(child, listDepth)).join("")}\n`;
  return (node.childNodes || []).map((child) => blocksToMarkdown(child, listDepth)).join("");
}

export function htmlFragmentToMarkdown(fragment) {
  invariant(typeof fragment === "string", "HTML fragment must be a string");
  const document = parseFragment(fragment);
  return blocksToMarkdown(document).replace(/\n{3,}/gu, "\n\n").trim();
}

export async function readP132PublicSiteContract({ repoRoot }) {
  invariant(typeof repoRoot === "string" && path.isAbsolute(repoRoot), "repoRoot must be an absolute path");
  const manifestRoot = path.join(repoRoot, "static", "site_source", "manifests");
  const [site, docs, install, productSiteLinks] = await Promise.all([
    readJson(path.join(manifestRoot, "public_site.json")),
    readJson(path.join(manifestRoot, "docs_taxonomy.json")),
    readJson(path.join(manifestRoot, "host_install.json")).then(validateInstallContract),
    readJson(path.join(manifestRoot, "product_site_links.json"))
  ]);
  validateSiteManifest(site);
  validateDocsManifest(docs);
  const [pageSources, homeAnalytics, docsBundles, blogBundles] = await Promise.all([
    loadPageSources({ repoRoot, site, install }),
    fs.readFile(path.join(repoRoot, "static", "site_source", "shared", "home_analytics.html"), "utf8"),
    loadPublishedBundles({ repoRoot, sourceName: "tutorials", contentType: "tutorial" }),
    loadPublishedBundles({ repoRoot, sourceName: "blog", contentType: "blog" })
  ]);
  validateProductSiteLinks({ registry: productSiteLinks, site, pageSources });
  const expectedDocs = docs.documents.map((item) => item.slug).sort();
  const actualDocs = docsBundles.map((item) => item.slug).sort();
  invariant(JSON.stringify(actualDocs) === JSON.stringify(expectedDocs), "Docs taxonomy and published documentation source inventory differ");
  const docsBySlug = new Map(docsBundles.map((bundle) => [bundle.slug, bundle]));
  const groupsById = new Map(docs.groups.map((group) => [group.group_id, group]));
  const contract = {
    repoRoot,
    site,
    install,
    productSiteLinks,
    docs,
    docsBundles,
    blogBundles,
    docsBySlug,
    groupsById,
    pageSources,
    homeAnalytics,
    localeKeys: [...LOCALES],
    pagesById: new Map(site.pages.map((page) => [page.page_id, page]))
  };
  contract.docsSearch = docs.documents.flatMap((document) => {
    const bundle = docsBySlug.get(document.slug);
    const group = groupsById.get(document.group_id);
    return LOCALES.map((locale) => ({
      slug: document.slug,
      locale,
      route: localeRoute(contract, "docs-article", locale, document.slug),
      title: bundle.languages[locale].title,
      description: bundle.languages[locale].description,
      group_id: document.group_id,
      group: group.labels[locale],
      content_kind: document.content_kind,
      order: document.order,
      popular: document.popular
    }));
  });
  return contract;
}

export function localeRoute(contract, pageId, locale, slug = null) {
  invariant(contract?.pagesById instanceof Map, "Invalid P132 public-site contract");
  invariant(LOCALES.includes(locale), `Unsupported locale: ${locale}`);
  const page = contract.pagesById.get(pageId);
  invariant(page, `Unknown page_id: ${pageId}`);
  if (page.route.includes(":slug")) safeSlug(slug);
  else invariant(slug === null, `Page ${pageId} does not accept a slug`);
  return page.route.replace(":locale", locale).replace(":slug", slug || "");
}

export function selectPreferredLocale({ manual = null, stored = null, browserLanguages = [] } = {}) {
  if (manual !== null) {
    invariant(LOCALES.includes(manual), `Unsupported manual locale: ${manual}`);
    return manual;
  }
  if (LOCALES.includes(stored)) return stored;
  invariant(Array.isArray(browserLanguages), "browserLanguages must be an array");
  for (const language of browserLanguages) {
    const normalized = String(language).toLowerCase();
    if (normalized === "zh" || normalized.startsWith("zh-")) return "zh";
    if (normalized === "en" || normalized.startsWith("en-")) return "en";
  }
  return "en";
}

function sourceMarkdown(title, description, fragment = "") {
  const body = fragment ? htmlFragmentToMarkdown(fragment) : "";
  const sourceHeading = body.match(/^#\s+(.+)$/mu);
  if (sourceHeading) {
    const withoutHeading = body.replace(/^#\s+.+\n*/mu, "").trim();
    return `# ${sourceHeading[1].trim()}${withoutHeading ? `\n\n${withoutHeading}` : ""}\n`;
  }
  return `# ${title}\n\n${description}${body ? `\n\n${body}` : ""}\n`;
}

function pageRecord({ contract, pageId, locale, slug = null, title, description, markdown, kind }) {
  const heading = markdown.match(/^#\s+(.+)$/mu)?.[1]?.trim();
  invariant(heading, `Markdown is missing its H1: ${pageId}/${locale}`);
  return {
    pageId,
    kind,
    locale,
    slug,
    route: localeRoute(contract, pageId, locale, slug),
    title,
    heading,
    description,
    markdown
  };
}

export async function buildPublishedPageInventory(contract) {
  invariant(contract?.pagesById instanceof Map, "Invalid P132 public-site contract");
  const pages = [];
  for (const pageId of ["home", "overview", "getting-started", "docs", "blog", "faq", "privacy", "account-deletion", "report-abuse"]) {
    if (pageId === "docs") continue;
    const config = contract.pagesById.get(pageId);
    for (const locale of LOCALES) {
      const source = contract.pageSources.get(pageId)[locale];
      let markdown = sourceMarkdown(config.titles[locale], config.descriptions[locale], source.html);
      if (pageId === "docs") {
        const groups = contract.docs.groups.map((group) => {
          const entries = contract.docsSearch.filter((entry) => entry.locale === locale && entry.group_id === group.group_id).sort((a, b) => a.order - b.order);
          if (!entries.length) return "";
          return `## ${group.labels[locale]}\n\n${entries.map((entry) => `- [${entry.title}](${entry.route}): ${entry.description} (${entry.content_kind})`).join("\n")}`;
        }).filter(Boolean).join("\n\n");
        markdown = `${markdown.trim()}\n\n${groups}\n`;
      }
      if (pageId === "blog") {
        const heading = locale === "zh" ? "最新文章" : "Latest posts";
        const links = contract.blogBundles.map((bundle) => `- [${bundle.languages[locale].title}](/blog/${bundle.slug}/${locale}/index.html): ${bundle.languages[locale].description}`).join("\n");
        markdown = `${markdown.trim()}\n\n## ${heading}\n\n${links}\n`;
      }
      pages.push(pageRecord({
        contract,
        pageId,
        locale,
        title: config.titles[locale],
        description: config.descriptions[locale],
        markdown,
        kind: config.kind
      }));
    }
  }
  const taxonomyBySlug = new Map(contract.docs.documents.map((document) => [document.slug, document]));
  for (const bundle of contract.docsBundles) {
    const taxonomy = taxonomyBySlug.get(bundle.slug);
    for (const locale of LOCALES) {
      const metadata = bundle.languages[locale];
      pages.push(pageRecord({
        contract,
        pageId: "docs-article",
        locale,
        slug: bundle.slug,
        title: metadata.title,
        description: metadata.description,
        markdown: sourceMarkdown(metadata.title, metadata.description, metadata.fragment),
        kind: taxonomy.content_kind
      }));
    }
  }
  for (const bundle of contract.blogBundles) {
    for (const locale of LOCALES) {
      const metadata = bundle.languages[locale];
      pages.push(pageRecord({
        contract,
        pageId: "blog-article",
        locale,
        slug: bundle.slug,
        title: metadata.title,
        description: metadata.description,
        markdown: sourceMarkdown(metadata.title, metadata.description, metadata.fragment),
        kind: "blog"
      }));
    }
  }
  pages.sort((a, b) => a.route.localeCompare(b.route));
  const byIdentity = new Map(pages.map((page) => [`${page.pageId}:${page.slug || ""}:${page.locale}`, page]));
  for (const page of pages) {
    page.peerRoutes = Object.fromEntries(LOCALES.map((locale) => {
      const peer = byIdentity.get(`${page.pageId}:${page.slug || ""}:${locale}`);
      invariant(peer, `Missing ${locale} peer for ${page.route}`);
      return [locale, peer.route];
    }));
  }
  return pages;
}

export function metadataLinks(contract, page) {
  invariant(page?.route && page?.peerRoutes, "Page record is missing route or locale peers");
  const canonical = `${contract.site.public_origin}${page.route}`;
  const markdown = page.route.replace(/index\.html$/u, "index.md");
  const map = page.pageId === "docs" || page.pageId === "docs-article" ? "/docs/llms.txt" : "/llms.txt";
  const alternates = Object.entries(page.peerRoutes).map(([locale, route]) => `    <link rel="alternate" hreflang="${contract.site.locales[locale].html_lang}" href="${contract.site.public_origin}${route}" />`).join("\n");
  return `    <link rel="canonical" href="${canonical}" />\n${alternates}\n    <link rel="alternate" type="text/markdown" href="${markdown}" />\n    <link rel="describedby" href="${map}" type="text/plain" />\n${socialMetadata({
    title: page.title,
    description: page.description,
    url: canonical,
    locale: page.locale
  })}`;
}

export function socialMetadata({ title, description, url, locale = "en" }) {
  invariant(typeof title === "string" && title.trim(), "Social metadata title is required");
  invariant(typeof description === "string" && description.trim(), "Social metadata description is required");
  invariant(/^https:\/\/oysterun\.com(?:\/|$)/u.test(url), "Social metadata URL must use the public Oysterun origin");
  const image = `https://oysterun.com${SOCIAL_PREVIEW_PATH}`;
  const imageAlt = locale === "zh"
    ? "Oysterun 連結手機與執行 AI Agent 的電腦"
    : "Oysterun connecting a phone to a computer running AI agents";
  const ogLocale = locale === "zh" ? "zh_TW" : "en_US";
  return `    <meta property="og:title" content="${htmlEscape(title)}" />
    <meta property="og:description" content="${htmlEscape(description)}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${htmlEscape(url)}" />
    <meta property="og:site_name" content="Oysterun" />
    <meta property="og:locale" content="${ogLocale}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:secure_url" content="${image}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${htmlEscape(imageAlt)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${htmlEscape(title)}" />
    <meta name="twitter:description" content="${htmlEscape(description)}" />
    <meta name="twitter:image" content="${image}" />
    <meta name="twitter:image:alt" content="${htmlEscape(imageAlt)}" />`;
}

function validatePageInventory(contract, pages) {
  invariant(Array.isArray(pages) && pages.length > 0, "Published page inventory must be non-empty");
  const routes = new Set();
  const identities = new Map();
  for (const page of pages) {
    invariant(LOCALES.includes(page.locale), `Unsupported page locale: ${page.locale}`);
    invariant(page.route === localeRoute(contract, page.pageId, page.locale, page.slug), `Route/source mismatch: ${page.route}`);
    invariant(!page.route.includes("/tutorial/"), `Legacy Tutorial route is prohibited: ${page.route}`);
    invariant(!routes.has(page.route), `Duplicate page route: ${page.route}`);
    invariant(typeof page.title === "string" && page.title.trim(), `Missing title for ${page.route}`);
    invariant(typeof page.description === "string" && page.description.trim(), `Missing description for ${page.route}`);
    invariant(typeof page.markdown === "string" && page.markdown.startsWith(`# ${page.heading}\n`), `Markdown/heading mismatch for ${page.route}`);
    invariant(page.markdown.split("\n").filter((line) => /^#\s/u.test(line)).length === 1, `Markdown must contain exactly one H1: ${page.route}`);
    invariant(!/<(?:script|nav|footer)\b/iu.test(page.markdown) && !/(?:posthog|phc_|us\.i\.posthog\.com|\/v1\/telemetry\/site-event|sendEvent\()/iu.test(page.markdown), `Markdown contains shell or analytics code: ${page.route}`);
    invariant(!PUBLIC_SECRET_PATTERNS.some((pattern) => pattern.test(page.markdown)), `Markdown contains a secret-like value: ${page.route}`);
    routes.add(page.route);
    identities.set(`${page.pageId}:${page.slug || ""}:${page.locale}`, page);
  }
  for (const page of pages) {
    for (const locale of LOCALES) invariant(identities.has(`${page.pageId}:${page.slug || ""}:${locale}`), `Missing ${locale} peer for ${page.route}`);
  }
  const expectedDocs = contract.docs.documents.flatMap((document) => LOCALES.map((locale) => `docs-article:${document.slug}:${locale}`)).sort();
  const actualDocs = [...identities.keys()].filter((key) => key.startsWith("docs-article:")).sort();
  invariant(JSON.stringify(actualDocs) === JSON.stringify(expectedDocs), "Published page inventory and Docs taxonomy differ");
}

async function writeExact(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
}

function markdownRoute(route) {
  return route.replace(/index\.html$/u, "index.md");
}

function llmsLink(origin, page) {
  return `- [${markdownEscape(page.title)}](${origin}${markdownRoute(page.route)}): ${page.description}`;
}

export async function writeDiscoveryArtifacts({ contract, pages, siteRoot }) {
  invariant(typeof siteRoot === "string" && path.isAbsolute(siteRoot), "siteRoot must be an absolute path");
  validatePageInventory(contract, pages);
  for (const page of pages) await writeExact(path.join(siteRoot, ...markdownRoute(page.route).slice(1).split("/")), page.markdown);
  const origin = contract.site.public_origin;
  const sortedPages = [...pages].sort((a, b) => a.route.localeCompare(b.route));
  const sitemapEntries = sortedPages.map((page) => {
    const peers = LOCALES.map((locale) => `    <xhtml:link rel="alternate" hreflang="${contract.site.locales[locale].html_lang}" href="${xmlEscape(origin + page.peerRoutes[locale])}" />`).join("\n");
    return `  <url>\n    <loc>${xmlEscape(origin + page.route)}</loc>\n${peers}\n  </url>`;
  }).join("\n");
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${sitemapEntries}\n</urlset>\n`;
  const rootPages = sortedPages.filter((page) => !["docs-article"].includes(page.pageId));
  const rootLlms = `# Oysterun\n\nCanonical bilingual routes for Oysterun readers and retrieval agents.\n\n## Main destinations\n\n${rootPages.filter((page) => ["home", "overview", "getting-started", "docs", "faq", "privacy"].includes(page.pageId)).map((page) => llmsLink(origin, page)).join("\n")}\n\n## Blog\n\n${rootPages.filter((page) => ["blog", "blog-article"].includes(page.pageId)).map((page) => llmsLink(origin, page)).join("\n")}\n`;
  const docsPagesBySlugLocale = new Map(sortedPages.filter((page) => page.pageId === "docs-article").map((page) => [`${page.slug}:${page.locale}`, page]));
  const docsGroups = contract.docs.groups.map((group) => {
    const documents = contract.docs.documents.filter((document) => document.group_id === group.group_id);
    if (!documents.length) return "";
    const links = documents.flatMap((document) => LOCALES.map((locale) => llmsLink(origin, docsPagesBySlugLocale.get(`${document.slug}:${locale}`)))).join("\n");
    return `## ${group.labels.en} / ${group.labels.zh}\n\n${links}`;
  }).filter(Boolean).join("\n\n");
  const docsLlms = `# Oysterun Docs\n\nTask-oriented English and Traditional Chinese documentation routes.\n\n${docsGroups}\n`;
  const search = {
    schema: P132_SEARCH_SCHEMA,
    locales: [...LOCALES],
    entries: [...contract.docsSearch].sort((a, b) => a.order - b.order || a.locale.localeCompare(b.locale))
  };
  await Promise.all([
    writeExact(path.join(siteRoot, "sitemap.xml"), sitemap),
    writeExact(path.join(siteRoot, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`),
    writeExact(path.join(siteRoot, "llms.txt"), rootLlms),
    writeExact(path.join(siteRoot, "docs", "llms.txt"), docsLlms),
    writeExact(path.join(siteRoot, "docs", "search-index.json"), `${JSON.stringify(search, null, 2)}\n`)
  ]);
  return { pages: pages.length, sitemap: "sitemap.xml", robots: "robots.txt", llms: ["llms.txt", "docs/llms.txt"], search_entries: search.entries.length };
}

function walk(node, callback) {
  callback(node);
  for (const child of node.childNodes || []) walk(child, callback);
  if (node.content) walk(node.content, callback);
}

export function assertRenderedPageContract({ contract, page, html }) {
  invariant(typeof html === "string" && html, `Rendered HTML is empty: ${page?.route}`);
  const document = parse(html);
  const nodes = [];
  walk(document, (node) => nodes.push(node));
  const byTag = (tag) => nodes.filter((node) => node.tagName === tag);
  const root = byTag("html")[0];
  invariant(root && attribute(root, "lang") === contract.site.locales[page.locale].html_lang, `Wrong html lang for ${page.route}`);
  invariant(byTag("header").length === 1 && byTag("nav").length >= 1 && byTag("main").length === 1 && byTag("footer").length === 1, `Missing semantic landmark for ${page.route}`);
  invariant(byTag("h1").length === 1, `Page must contain exactly one h1: ${page.route}`);
  const headings = nodes.filter((node) => /^h[1-6]$/u.test(node.tagName || ""));
  for (let index = 1; index < headings.length; index += 1) {
    const previous = Number(headings[index - 1].tagName.slice(1));
    const current = Number(headings[index].tagName.slice(1));
    invariant(current <= previous + 1, `Heading level jumps in ${page.route}`);
  }
  const skip = nodes.find((node) => node.tagName === "a" && attribute(node, "href") === "#main-content");
  invariant(skip, `Missing skip link for ${page.route}`);
  const expectedMetadata = metadataLinks(contract, page).split("\n").map((line) => line.trim()).filter(Boolean);
  for (const line of expectedMetadata) invariant(html.includes(line), `Missing metadata in ${page.route}: ${line}`);
  invariant(html.includes(`<title>${page.title}</title>`), `Wrong title for ${page.route}`);
  invariant(html.includes(`<meta name="description" content="${page.description}"`), `Wrong description for ${page.route}`);
  invariant(!/(?:posthog|phc_[A-Za-z0-9]+|us\.i\.posthog\.com|sendBeacon)/iu.test(html), `Legacy third-party analytics or sendBeacon is forbidden: ${page.route}`);
  if (/\/v1\/telemetry\/site-event/u.test(html)) invariant(page.pageId === "home", `First-party site telemetry is allowed only on Home: ${page.route}`);
  return { route: page.route, headings: headings.length, landmarks: true, analytics: /\/v1\/telemetry\/site-event/u.test(html) };
}
