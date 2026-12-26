import fs from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import MarkdownIt from "markdown-it";
import { imageSize } from "image-size";
import { renderArticleLocationScript, renderArticleToc, renderDocsNavigator, renderDocsSearchScript, renderPromptBox, renderPromptCopyScript, renderShellDocument } from "./static_site_content_v2.mjs";
import { GETTING_STARTED_PAGES, renderGettingStartedNav } from "./static_site_p132.mjs";
import { readDownloadArtifactsManifest } from "./static_site_download.mjs";

const SECTIONS = new Set(["getting-started", "guides", "tutorials", "reference"]);
const BILINGUAL = new Set(["getting-started", "guides", "tutorials"]);
const MEDIA_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".mp4"]);
const PRIVATE_PATTERNS = [
  ["private user path", /\/Users\/(?!example(?:\/|$))[A-Za-z0-9._-]+\//u],
  ["IPv4 literal", /\b(?!192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)(?:\d{1,3}\.){3}\d{1,3}\b/u],
  ["token or key", /(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b|\b(?:sk|ghp)_[A-Za-z0-9_-]{20,}\b|\bBearer\s+[A-Za-z0-9._~-]{20,})/u],
  [".secrets path", /(?:^|[\/])\.secrets(?:[\/]|$)/mu],
  ["authenticated Session link", /\/app\/sessions\/[^\s)]+\?(?:[^\s)]*&)?(?:token|auth|access_token)=/iu],
];

function invariant(value, message) { if (!value) throw new Error(message); }
function escapeHtml(value) { return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
function safeSlug(value, label) { invariant(typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value), `${label} must be a kebab-case slug`); return value; }
// Getting Started is a section (Owner 2026-11-24): "start" is the quick start at /getting-started/<locale>/.
function routeFor(page, locale) {
  if (page.section === "getting-started" && page.slug === "start") return `/getting-started/${locale}/index.html`;
  return `/${page.section}/${page.slug}/${locale}/index.html`;
}

export function headingIds(body, sourcePath = "Markdown page") {
  const headings = [...body.matchAll(/^\s*(?:\d+\.\s+)?#{2,6}\s+.+?\s+\{#([a-z][a-z0-9-]*)\}\s*$/gmu)];
  const all = [...body.matchAll(/^\s*(?:\d+\.\s+)?#{2,6}\s+.+$/gmu)];
  invariant(headings.length === all.length, `${sourcePath}: every section heading must declare a stable {#id}`);
  const ids = headings.map((match) => match[1]);
  invariant(new Set(ids).size === ids.length, `${sourcePath}: section heading IDs must be unique`);
  return ids;
}

export function markdownHeadings(body) {
  return [...body.matchAll(/^\s*(?:\d+\.\s+)?(#{2,3})\s+(.+?)\s+\{#([a-z][a-z0-9-]*)\}\s*$/gmu)].map((match) => ({
    level: match[1].length,
    text: match[2].replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1").replace(/[*_`~]/gu, ""),
    id: match[3],
  }));
}

export function validateLocalizedPairs(pages) {
  const byKey = new Map(pages.map((page) => [`${page.section}:${page.slug}:${page.locale}`, page]));
  for (const page of pages) {
    if (!BILINGUAL.has(page.section)) continue;
    const peerLocale = page.locale === "en" ? "zh" : "en";
    const peer = byKey.get(`${page.section}:${page.slug}:${peerLocale}`);
    invariant(peer, `${page.sourcePath}: ${page.section} requires matching en and zh pages`);
    const ownIds = headingIds(page.body, page.sourcePath);
    const peerIds = headingIds(peer.body, peer.sourcePath);
    invariant(JSON.stringify(ownIds) === JSON.stringify(peerIds), `${page.sourcePath}: en and zh section heading IDs must match in order`);
    invariant(JSON.stringify(page.screens || []) === JSON.stringify(peer.screens || []), `${page.sourcePath}: en and zh screens metadata must match`);
  }
}

export function parseMarkdownSource(source, sourcePath = "Markdown page") {
  const match = source.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/u);
  invariant(match, `${sourcePath}: missing YAML front matter`);
  let data;
  try { data = parseYaml(match[1]); } catch (error) { throw new Error(`${sourcePath}: invalid front matter: ${error.message}`); }
  for (const key of ["title", "description", "section", "group", "product_version", "updated"]) invariant(typeof data?.[key] === "string" && data[key].trim(), `${sourcePath}: front matter ${key} is required`);
  invariant(SECTIONS.has(data.section), `${sourcePath}: invalid section ${data.section}`);
  invariant(Number.isInteger(data.order) && data.order > 0, `${sourcePath}: front matter order must be a positive integer`);
  for (const key of ["features", "sources"]) invariant(Array.isArray(data[key]) && data[key].every((item) => typeof item === "string" && item.trim()), `${sourcePath}: front matter ${key} must be a string array`);
  invariant(/^\d{4}-\d{2}-\d{2}$/u.test(data.updated), `${sourcePath}: updated must be YYYY-MM-DD`);
  invariant(!/(?:^|\W)P\d{2,4}(?:\W|$)/u.test(match[2]), `${sourcePath}: phase IDs are not public documentation`);
  for (const [label, pattern] of PRIVATE_PATTERNS) invariant(!pattern.test(source), `${sourcePath}: ${label} is not allowed`);
  const body = match[2].trim();
  if (data.screens !== undefined) {
    invariant(Array.isArray(data.screens) && data.screens.length > 0, `${sourcePath}: front matter screens must be a non-empty list`);
    const ids = new Set(headingIds(body, sourcePath));
    for (const [index, entry] of data.screens.entries()) {
      invariant(entry && typeof entry === "object" && !Array.isArray(entry), `${sourcePath}: screens[${index}] must be an object`);
      for (const key of ["screen", "section", "heading"]) invariant(typeof entry[key] === "string" && entry[key].trim(), `${sourcePath}: screens[${index}].${key} must be non-empty`);
      if (entry.order !== undefined) invariant(Number.isInteger(entry.order) && entry.order > 0, `${sourcePath}: screens[${index}].order must be a positive integer`);
      invariant(ids.has(entry.heading), `${sourcePath}: screens[${index}].heading does not exist: ${entry.heading}`);
    }
  }
  return { data, body };
}

function mediaReferences(body) {
  return [...body.matchAll(/!\[([^\]]+)\]\(([^\s)]+)(?:\s+"([^"]+)")?\)/gu)].map((match) => ({ alt: match[1], href: match[2], caption: match[3] || "" }));
}

// Posters and looping clips load only near the viewport (Owner 2026-11-23: faster pages).
export function renderLazyVideoScript() {
  return `<script>(()=>{const videos=[...document.querySelectorAll("[data-oysterun-article-body] video")];if(!videos.length)return;const show=(v)=>{if(v.dataset.poster&&!v.getAttribute("poster"))v.setAttribute("poster",v.dataset.poster);};if(!("IntersectionObserver" in window)){videos.forEach((v)=>{show(v);if(v.hasAttribute("data-play-when-visible"))v.play().catch(()=>{});});return;}const near=new IntersectionObserver((entries)=>entries.forEach((e)=>{if(e.isIntersecting){show(e.target);near.unobserve(e.target);}}),{rootMargin:"400px 0px"});const play=new IntersectionObserver((entries)=>entries.forEach((e)=>{if(e.isIntersecting)e.target.play().catch(()=>{});else e.target.pause();}),{threshold:0.25});videos.forEach((v)=>{near.observe(v);if(v.hasAttribute("data-play-when-visible"))play.observe(v);});})();</script>`;
}

export function renderMarkdown(body, imageDimensions = new Map(), language = "en") {
  const ids = [];
  let prepared = body.replace(/^(\s*(?:\d+\.\s+)?#{2,6}\s+.+?)\s+\{#([a-z][a-z0-9-]*)\}\s*$/gmu, (_match, heading, id) => { ids.push(id); return heading; });
  // "{.small}" after an image marks a small UI screenshot (a crop or phone capture): on desktop
  // it is at most a third of the text column and never larger than its natural size (Owner 2026-11-24).
  prepared = prepared.replace(/^!\[([^\]]+)\]\(([^\s)]+)(?:\s+"([^"]+)")?\)(\{\.small\})?[ \t]*$/gmu, (_match, alt, href, caption = "", small = "") => {
    const dimensions = imageDimensions.get(href);
    const figureClass = `${dimensions?.height > dimensions?.width ? "tutorial-screenshot publication-figure figure--portrait" : "tutorial-screenshot publication-figure"}${small ? " figure--small" : ""}`;
    const media = href.toLowerCase().endsWith(".mp4")
      ? (/-narrated\.mp4$/iu.test(href)
        // A narrated video ("<name>-narrated.mp4") has sound: the reader starts it, with controls; it never autoplays or loops.
        ? `<video src="${escapeHtml(href)}"${dimensions?.poster ? ` data-poster="${escapeHtml(dimensions.poster)}"` : ""} controls playsinline preload="metadata"></video>`
        // A looping clip loads and plays only when it comes near the viewport (renderLazyVideoScript).
        : `<video src="${escapeHtml(href)}"${dimensions?.poster ? ` data-poster="${escapeHtml(dimensions.poster)}"` : ""} muted loop playsinline preload="none" data-play-when-visible></video>`)
      : `<a class="publication-figure-fullsize" href="${escapeHtml(href)}" aria-label="Open full-size image: ${escapeHtml(alt)}"><img src="${escapeHtml(href)}" alt="${escapeHtml(alt)}"${dimensions?.width ? ` width="${dimensions.width}" height="${dimensions.height}"` : ""} loading="lazy" decoding="async" /></a>`;
    return `<figure class="${figureClass}"${small && dimensions?.width ? ` style="--natural-width: ${dimensions.width}px"` : ""}>${media}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>`;
  });
  const markdown = new MarkdownIt({ html: true, linkify: false, typographer: false });
  const defaultFence = markdown.renderer.rules.fence;
  markdown.renderer.rules.fence = (tokens, index, options, env, self) => {
    const info = tokens[index].info.trim();
    if (info === "prompt") return renderPromptBox(tokens[index].content, language);
    if (info === "step-player") return renderStepPlayer(tokens[index].content, language);
    return defaultFence(tokens, index, options, env, self);
  };
  const defaultTableOpen = markdown.renderer.rules.table_open || ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
  const defaultTableClose = markdown.renderer.rules.table_close || ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
  markdown.renderer.rules.table_open = (tokens, index, options, env, self) => `<div class="article-table-wrap">${defaultTableOpen(tokens, index, options, env, self)}`;
  markdown.renderer.rules.table_close = (tokens, index, options, env, self) => `${defaultTableClose(tokens, index, options, env, self)}</div>`;
  markdown.core.ruler.push("oysterun_heading_ids", (state) => {
    let index = 0;
    for (const token of state.tokens) if (token.type === "heading_open" && Number(token.tag.slice(1)) >= 2) token.attrSet("id", ids[index++]);
  });
  return renderTabs(markdown.render(prepared), language);
}

// A "<!-- tabs -->" ... "<!-- /tabs -->" block shows one "###" section at a time (Owner
// 2026-11-24: one Agent at a time). Without JavaScript the tab list stays hidden and every
// panel is shown, stacked, under its own heading; renderTabsScript() turns the block into tabs.
export function renderTabs(html, language = "en") {
  return html.replace(/<!-- tabs -->\s*([\s\S]*?)<!-- \/tabs -->/gu, (_match, inner) => {
    invariant(inner.trimStart().startsWith('<h3 id="'), "A tabs block must start with a ### heading");
    const parts = inner.trim().split(/(?=<h3 id=")/u);
    const panels = parts.filter((part) => part.trim()).map((part) => {
      const heading = part.match(/^<h3 id="([a-z][a-z0-9-]*)">([\s\S]*?)<\/h3>/u);
      invariant(heading, "Every tab must start with a ### heading that has an {#id}");
      return { id: heading[1], label: heading[2].replace(/<[^>]+>/gu, "").trim(), html: part.trim() };
    });
    invariant(panels.length >= 2, "A tabs block needs at least two ### sections");
    const tabs = panels.map((panel, index) => `<button type="button" role="tab" id="tab-${panel.id}" aria-controls="panel-${panel.id}" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${escapeHtml(panel.label)}</button>`).join("");
    const body = panels.map((panel) => `<div class="markdown-tab-panel" id="panel-${panel.id}" role="tabpanel" aria-labelledby="tab-${panel.id}" tabindex="0">${panel.html}</div>`).join("");
    return `<div class="markdown-tabs" data-markdown-tabs><div class="markdown-tab-list" role="tablist" aria-label="${language === "zh" ? "選擇一個" : "Choose one"}" hidden>${tabs}</div>${body}</div>`;
  });
}

export function renderTabsScript() {
  return `<script>(()=>{const groups=[...document.querySelectorAll("[data-markdown-tabs]")];const all=[];groups.forEach((group)=>{const list=group.querySelector("[role=tablist]");const tabs=[...list.querySelectorAll("[role=tab]")];const select=(tab,focus)=>{tabs.forEach((t)=>{const on=t===tab;t.setAttribute("aria-selected",String(on));t.tabIndex=on?0:-1;document.getElementById(t.getAttribute("aria-controls")).hidden=!on;});if(focus)tab.focus();};list.hidden=false;group.classList.add("markdown-tabs-enhanced");select(tabs[0],false);tabs.forEach((tab,index)=>{tab.addEventListener("click",()=>select(tab,false));tab.addEventListener("keydown",(event)=>{const last=tabs.length-1;const next={ArrowRight:index===last?0:index+1,ArrowLeft:index===0?last:index-1,Home:0,End:last}[event.key];if(next===undefined)return;event.preventDefault();select(tabs[next],true);});});all.push({tabs,select});});const fromHash=()=>{const id=decodeURIComponent(location.hash.slice(1));if(!id)return;const target=document.getElementById(id);const panel=target&&target.closest(".markdown-tab-panel");if(!panel)return;for(const g of all){const tab=g.tabs.find((t)=>t.getAttribute("aria-controls")===panel.id);if(tab){g.select(tab,false);target.scrollIntoView({block:"start",behavior:"instant"});}}};fromHash();window.addEventListener("hashchange",fromHash);})();</script>`;
}

export function renderStepPlayer(rawJson, language = "en") {
  const data = JSON.parse(rawJson);
  const steps = Array.isArray(data.steps) ? data.steps : [];
  invariant(steps.length >= 2, "step-player requires at least 2 steps");
  const isZh = language === "zh";
  const prevLabel = data.prevLabel || (isZh ? "← 上一步" : "← Previous");
  const nextLabel = data.nextLabel || (isZh ? "下一步 →" : "Next step →");
  const hint = data.title || (isZh ? "互動步驟教學（含語音旁白，點擊「下一步」播放下一段）" : "Interactive step walkthrough (with voice narration — click Next step to play)");
  const first = steps[0];
  const pills = steps.map((s, i) => `<button type="button" class="step-player-tab${i === 0 ? " is-active" : ""}" data-step-idx="${i}" aria-pressed="${i === 0 ? "true" : "false"}">${escapeHtml(s.label)}</button>`).join("");
  const payload = escapeHtml(JSON.stringify(steps));
  return `<section class="step-player" data-step-player data-steps="${payload}"><div class="step-player-head"><strong>${escapeHtml(hint)}</strong><span class="step-player-count" data-step-count>1 / ${steps.length}</span></div><div class="step-player-tabs" role="group">${pills}</div><div class="step-player-stage"><video controls playsinline preload="metadata" poster="${escapeHtml(first.poster)}" data-step-video><source src="${escapeHtml(first.video)}" type="video/mp4" /></video></div><p class="step-player-caption" data-step-caption>${escapeHtml(first.caption)}</p><div class="step-player-nav"><button type="button" class="step-player-btn" data-step-prev disabled>${escapeHtml(prevLabel)}</button><button type="button" class="step-player-btn step-player-btn--primary" data-step-next>${escapeHtml(nextLabel)}</button></div></section>`;
}

export function renderStepPlayerScript() {
  return `<script>(()=>{document.querySelectorAll("[data-step-player]").forEach((root)=>{const steps=JSON.parse(root.getAttribute("data-steps")||"[]");if(!steps.length)return;const video=root.querySelector("[data-step-video]");const caption=root.querySelector("[data-step-caption]");const count=root.querySelector("[data-step-count]");const prev=root.querySelector("[data-step-prev]");const next=root.querySelector("[data-step-next]");const tabs=[...root.querySelectorAll("[data-step-idx]")];let cur=0;const go=(idx,autoplay)=>{if(idx<0||idx>=steps.length)return;cur=idx;const s=steps[cur];tabs.forEach((b,i)=>{b.classList.toggle("is-active",i===cur);b.setAttribute("aria-pressed",String(i===cur));});caption.textContent=s.caption;count.textContent=(cur+1)+" / "+steps.length;prev.disabled=cur===0;next.disabled=cur===steps.length-1;video.pause();video.poster=s.poster;const src=video.querySelector("source");if(src)src.src=s.video;else video.src=s.video;video.load();if(autoplay)video.play().catch(()=>{});};tabs.forEach((b)=>b.addEventListener("click",()=>go(Number(b.dataset.stepIdx),true)));prev.addEventListener("click",()=>go(cur-1,true));next.addEventListener("click",()=>go(cur+1,true));video.addEventListener("ended",()=>{if(cur<steps.length-1)go(cur+1,true);});});})();</script>`;
}

async function markdownImageDimensions(page) {
  const dimensions = new Map();
  for (const media of mediaReferences(page.body)) {
    if (media.href.toLowerCase().endsWith(".mp4")) {
      // A looping clip uses "<name>-poster.png" beside it as its poster when that file exists.
      for (const extension of [".webp", ".png"]) {
        const poster = media.href.replace(/\.mp4$/iu, `-poster${extension}`);
        if (await fs.stat(path.join(page.pageRoot, poster)).then((stat) => stat.isFile(), () => false)) { dimensions.set(media.href, { poster }); break; }
      }
      continue;
    }
    const bytes = await fs.readFile(path.join(page.pageRoot, media.href));
    const size = imageSize(bytes);
    invariant(Number.isFinite(size.width) && Number.isFinite(size.height), `${page.sourcePath}: image dimensions are unavailable: ${media.href}`);
    dimensions.set(media.href, { width: size.width, height: size.height });
  }
  return dimensions;
}

async function mp4Duration(filePath) {
  const bytes = await fs.readFile(filePath);
  function scan(start, end) {
    let offset = start;
    while (offset + 8 <= end) {
      const size = bytes.readUInt32BE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      invariant(size >= 8 && offset + size <= end, `${filePath}: invalid MP4 atom`);
      if (type === "mvhd") {
        const version = bytes[offset + 8];
        const base = offset + (version === 1 ? 28 : 20);
        const timescale = bytes.readUInt32BE(base);
        const duration = version === 1 ? Number(bytes.readBigUInt64BE(base + 4)) : bytes.readUInt32BE(base + 4);
        return duration / timescale;
      }
      if (["moov", "trak", "mdia"].includes(type)) { const found = scan(offset + 8, offset + size); if (found !== null) return found; }
      offset += size;
    }
    return null;
  }
  const duration = scan(0, bytes.length);
  invariant(Number.isFinite(duration), `${filePath}: MP4 duration metadata is missing`);
  return duration;
}

async function validateReferences(page, allRoutes, pagesByRoute, shellAnchors = new Map()) {
  for (const media of mediaReferences(page.body)) {
    invariant(media.alt.trim(), `${page.sourcePath}: media alt text is required`);
    invariant(media.caption.trim(), `${page.sourcePath}: media caption is required`);
    invariant(!media.href.startsWith("/") && !media.href.includes(".."), `${page.sourcePath}: media path is unsafe: ${media.href}`);
    const extension = path.extname(media.href).toLowerCase();
    invariant(MEDIA_EXTENSIONS.has(extension), `${page.sourcePath}: unsupported media type ${extension}`);
    const target = path.join(page.pageRoot, media.href);
    const stat = await fs.stat(target).catch(() => null);
    invariant(stat?.isFile(), `${page.sourcePath}: media does not exist: ${media.href}`);
    // Looping clips stay short; a narrated walkthrough (the reader starts it) may run up to two minutes (Owner 2026-11-24).
    const maxSeconds = /-narrated\.mp4$/iu.test(media.href) ? 120 : 30;
    if (extension === ".mp4") invariant(await mp4Duration(target) <= maxSeconds, `${page.sourcePath}: clip exceeds ${maxSeconds} seconds: ${media.href}`);
  }
  for (const match of page.body.matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/gu)) {
    const href = match[1].split(/\s+/u)[0];
    if (/^(?:https?:|mailto:|#)/u.test(href)) continue;
    const [hrefPath, fragment = ""] = href.split("#", 2);
    const unresolved = hrefPath || routeFor(page, page.locale);
    const resolved = unresolved.startsWith("/") ? unresolved : path.posix.resolve(path.posix.dirname(routeFor(page, page.locale)), unresolved);
    const canonicalRoute = resolved.endsWith("/") ? `${resolved}index.html` : resolved;
    invariant(allRoutes.has(resolved) || allRoutes.has(canonicalRoute), `${page.sourcePath}: internal link does not exist: ${href}`);
    if (fragment) {
      const targetRoute = allRoutes.has(resolved) ? resolved : canonicalRoute;
      const targetPage = pagesByRoute.get(targetRoute);
      invariant(targetPage ? headingIds(targetPage.body).includes(fragment) : shellAnchors.get(targetRoute)?.has(fragment), `${page.sourcePath}: internal link anchor does not exist: ${href}`);
    }
  }
}

export async function loadMarkdownPages({ repoRoot, pagesRoot = null }) {
  const root = pagesRoot || path.join(repoRoot, "static", "site_source", "content", "pages");
  const groups = JSON.parse(await fs.readFile(path.join(root, "groups.json"), "utf8"));
  invariant(groups?.schema === "oysterun.markdown_groups.v1" && Array.isArray(groups.groups), "Markdown groups manifest is invalid");
  const groupIds = new Set();
  for (const group of groups.groups) { safeSlug(group.id, "group id"); invariant(!groupIds.has(group.id), `Duplicate Markdown group: ${group.id}`); invariant(group.labels?.en && group.labels?.zh, `Markdown group ${group.id} needs en and zh labels`); groupIds.add(group.id); }
  const pages = [];
  for (const sectionEntry of await fs.readdir(root, { withFileTypes: true })) {
    if (!sectionEntry.isDirectory()) continue;
    invariant(SECTIONS.has(sectionEntry.name), `Unknown Markdown section: ${sectionEntry.name}`);
    const sectionRoot = path.join(root, sectionEntry.name);
    for (const slugEntry of await fs.readdir(sectionRoot, { withFileTypes: true })) {
      invariant(slugEntry.isDirectory(), `Only page directories are allowed in ${sectionRoot}`);
      safeSlug(slugEntry.name, "page slug");
      const pageRoot = path.join(sectionRoot, slugEntry.name);
      const locales = [];
      for (const locale of ["en", "zh"]) {
        const sourcePath = path.join(pageRoot, `${locale}.md`);
        const source = await fs.readFile(sourcePath, "utf8").catch(() => null);
        if (source === null) continue;
        const parsed = parseMarkdownSource(source, sourcePath);
        invariant(parsed.data.section === sectionEntry.name, `${sourcePath}: section does not match its folder`);
        invariant(groupIds.has(parsed.data.group), `${sourcePath}: unknown group ${parsed.data.group}`);
        if (parsed.data.section === "guides") invariant(parsed.data.screens?.length, `${sourcePath}: every Guide must declare front matter screens`);
        pages.push({ ...parsed.data, body: parsed.body, locale, slug: slugEntry.name, sourcePath, pageRoot });
        locales.push(locale);
      }
      invariant(locales.includes("en"), `${pageRoot}: English page is required`);
      if (BILINGUAL.has(sectionEntry.name)) invariant(locales.includes("zh"), `${pageRoot}: ${sectionEntry.name} requires en and zh`);
    }
  }
  const routes = new Set(pages.map((page) => routeFor(page, page.locale)));
  const pagesByRoute = new Map(pages.map((page) => [routeFor(page, page.locale), page]));
  invariant(routes.size === pages.length, "Markdown page routes must be unique");
  const sourceRepo = repoRoot || path.resolve(root, "..", "..", "..", "..");
  // The device download page is generated separately from the localized guides.
  const download = await readDownloadArtifactsManifest({ repoRoot: sourceRepo });
  routes.add(download.route);
  routes.add(`${download.route}/index.html`);
  routes.add(`${download.route}/zh`);
  routes.add(`${download.route}/zh/index.html`);
  routes.add("/login/index.html");
  const taxonomy = JSON.parse(await fs.readFile(path.join(sourceRepo, "static", "site_source", "manifests", "docs_taxonomy.json"), "utf8"));
  for (const locale of ["en", "zh"]) {
    for (const document of taxonomy.documents) routes.add(`/guides/${document.slug}/${locale}/index.html`);
    for (const page of GETTING_STARTED_PAGES) routes.add(page.route.replace(":locale", locale));
  }
  for (const section of ["guides", "tutorials"]) for (const locale of ["en", "zh"]) routes.add(`/${section}/${locale}/index.html`);
  // Home is a shell page: links to it may target its section ids.
  const shellAnchors = new Map();
  for (const locale of ["en", "zh"]) {
    const homeSource = await fs.readFile(path.join(sourceRepo, "static", "site_source", "pages", "home", `${locale}.html`), "utf8");
    routes.add(`/${locale}/index.html`);
    shellAnchors.set(`/${locale}/index.html`, new Set([...homeSource.matchAll(/\sid="([a-z][a-z0-9-]*)"/gu)].map((match) => match[1])));
  }
  validateLocalizedPairs(pages);
  for (const page of pages) await validateReferences(page, routes, pagesByRoute, shellAnchors);
  for (const goal of groups.goals || []) {
    invariant(goal.labels?.en && goal.labels?.zh && typeof goal.route === "string", "Every Guides goal needs a route and en/zh labels");
    for (const locale of ["en", "zh"]) {
      const [route, fragment = ""] = goal.route.replace(":locale", locale).split("#", 2);
      invariant(routes.has(route), `Guides goal links to a missing page: ${route}`);
      if (fragment && pagesByRoute.get(route)) invariant(headingIds(pagesByRoute.get(route).body).includes(fragment), `Guides goal anchor does not exist: ${goal.route}`);
    }
  }
  return { pages, groups };
}

export async function buildMarkdownPages({ repoRoot, siteRoot, siteContract, pagesRoot = null }) {
  const { pages, groups } = await loadMarkdownPages({ repoRoot, pagesRoot });
  const byKey = new Map(pages.map((page) => [`${page.section}:${page.slug}:${page.locale}`, page]));
  const records = [];
  for (const page of pages) {
    const peerRoutes = {};
    for (const locale of ["en", "zh"]) { const peer = byKey.get(`${page.section}:${page.slug}:${locale}`); if (peer) peerRoutes[locale] = routeFor(peer, locale); }
    const route = routeFor(page, page.locale);
    const canonicalGettingStarted = page.section === "getting-started" && page.slug === "start" ? siteContract.pagesById.get("getting-started") : null;
    const metadataTitle = canonicalGettingStarted?.titles?.[page.locale] || page.title;
    const metadataDescription = canonicalGettingStarted?.descriptions?.[page.locale] || page.description;
    const record = { pageId: "markdown-page", locale: page.locale, slug: `${page.section}/${page.slug}`, route, title: metadataTitle, description: metadataDescription, peerRoutes, heading: page.title, markdown: `# ${page.title}\n\n${page.body.replace(/\)\{\.small\}/gu, ")")}\n`, kind: page.section };
    const sectionLabel = siteContract.site.navigation.find((item) => item.page_id === page.section)?.labels?.[page.locale]
      || (page.section === "reference" ? (page.locale === "zh" ? "參考" : "Reference") : page.section);
    const headings = markdownHeadings(page.body);
    const toc = renderArticleToc(headings, page.locale);
    const withDocsNavigator = page.section === "guides" || page.section === "tutorials";
    const markdownNavEntries = pages.filter((candidate) => (candidate.section === "guides" || candidate.section === "tutorials") && candidate.locale === page.locale).map((candidate) => ({
      locale: candidate.locale,
      route: routeFor(candidate, candidate.locale),
      slug: `${candidate.section}/${candidate.slug}`,
      title: candidate.title,
      description: candidate.description,
      group_id: candidate.group,
      group: groups.groups.find((group) => group.id === candidate.group)?.labels?.[candidate.locale] || candidate.group,
      order: candidate.order,
    }));
    const markdownNavGroups = groups.groups.map((group) => ({ group_id: group.id, labels: group.labels }));
    // Owner 2026-12-13 (Option A): guide articles use the clean 2-column Left TOC + Body layout without the legacy left Search Docs sidebar.
    const groupLabel = groups.groups.find((group) => group.id === page.group)?.labels?.[page.locale];
    const indexRoute = page.section === "guides" || page.section === "tutorials" ? `/${page.section}/${page.locale}/index.html` : "";
    const breadcrumb = withDocsNavigator ? `<nav class="docs-breadcrumb" aria-label="${page.locale === "zh" ? "麵包屑" : "Breadcrumb"}"><a href="${indexRoute}">${escapeHtml(sectionLabel)}</a><span aria-hidden="true">/</span><span>${escapeHtml(groupLabel || page.group)}</span></nav>` : "";
    const back = indexRoute ? `<a class="article-back" href="${indexRoute}">${page.locale === "zh" ? `返回${escapeHtml(sectionLabel)}` : `Back to ${escapeHtml(sectionLabel)}`}</a>` : "";
    const imageDimensions = await markdownImageDimensions(page);
    const main = `<main id="main-content" class="article-shell docs-article-page shared-gutter"><div class="markdown-article-layout"><article>${breadcrumb}${back}${page.section === "getting-started" ? renderGettingStartedNav(page.locale, page.slug) : ""}<div class="article-title-block"><p class="eyebrow">${escapeHtml(sectionLabel)}</p><h1 id="article-title">${escapeHtml(page.title)}</h1><p class="article-description">${escapeHtml(page.description)}</p><p class="article-date"><time datetime="${escapeHtml(page.updated)}">${escapeHtml(page.updated)}</time></p></div><div class="article-reading-layout">${toc}<div class="article-body-column"><div data-oysterun-article-body class="article-content">${renderMarkdown(page.body, imageDimensions, page.locale)}</div></div></div></article></div></main>`;
    const html = renderShellDocument({ title: record.title, description: record.description, robots: "index,follow", active: page.section, language: page.locale, languageRoutes: new Map(Object.entries(peerRoutes)), mainHtml: main, scriptsHtml: `${toc ? renderArticleLocationScript() : ""}${page.body.includes("```prompt") ? renderPromptCopyScript() : ""}${page.body.includes("```step-player") ? renderStepPlayerScript() : ""}${page.body.includes("<!-- tabs -->") ? renderTabsScript() : ""}${/\.mp4[\s")]/u.test(page.body) ? renderLazyVideoScript() : ""}`, siteContract, pageRecord: record });
    const target = path.join(siteRoot, ...route.slice(1).split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, html);
    await fs.writeFile(target.replace(/index\.html$/u, "index.md"), record.markdown);
    // Copy only the media files referenced by this locale (avoiding cross-locale duplicate videos/images).
    const sourceMediaDir = path.join(page.pageRoot, "media");
    const localeMediaNames = new Set();
    for (const match of page.body.matchAll(/\bmedia\/([A-Za-z0-9._-]+)/gu)) {
      localeMediaNames.add(match[1]);
    }
    for (const dim of imageDimensions.values()) {
      if (dim?.poster && dim.poster.startsWith("media/")) {
        localeMediaNames.add(dim.poster.slice("media/".length));
      }
    }
    if (localeMediaNames.size > 0) {
      const targetMediaDir = path.join(path.dirname(target), "media");
      await fs.mkdir(targetMediaDir, { recursive: true });
      for (const fileName of [...localeMediaNames].sort()) {
        const srcFile = path.join(sourceMediaDir, fileName);
        if (await fs.stat(srcFile).then((stat) => stat.isFile(), () => false)) {
          await fs.copyFile(srcFile, path.join(targetMediaDir, fileName));
        }
      }
    }
    records.push(record);
  }
  for (const section of ["guides", "tutorials"]) for (const locale of ["en", "zh"]) {
    const sectionPages = pages.filter((page) => page.section === section && page.locale === locale).sort((a, b) => a.order - b.order);
    const heading = section === "guides" ? (locale === "zh" ? "使用指南" : "Guides") : (locale === "zh" ? "教學影片" : "Video Tutorials");
    const description = section === "guides"
      ? (locale === "zh" ? "各功能的詳細圖文說明，依你想做的事找到對應步驟。" : "Detailed feature documentation—find the steps for what you want to do.")
      : (locale === "zh" ? "透過互動步驟與真人旁白示範影片，快速學會 Oysterun 的日常用法。文字詳解請見使用指南。" : "Learn Oysterun through interactive step-by-step and narrated video walkthroughs. For written feature reference, see Guides.");
    const route = `/${section}/${locale}/index.html`;
    const peerRoutes = { en: `/${section}/en/index.html`, zh: `/${section}/zh/index.html` };
    const record = { pageId: `${section}-index`, locale, route, title: `${heading} — Oysterun`, description, peerRoutes, heading, markdown: `# ${heading}\n`, kind: `${section}-index` };
    let body;
    if (section === "guides") {
      // Owner 2026-12-13: clickable 2-column goal cards (text itself is the link), then goal groups; empty groups stay hidden.
      const goalItems = (groups.goals || []).map((goal) => `<li><a class="guides-goal-card" href="${escapeHtml(goal.route.replace(":locale", locale))}"><span class="guides-goal-label">${escapeHtml(goal.labels[locale])}</span><span class="guides-goal-arrow" aria-hidden="true">→</span></a></li>`).join("");
      const goals = goalItems ? `<section class="guides-goals" aria-labelledby="guides-goals-${locale}"><h2 id="guides-goals-${locale}">${locale === "zh" ? "你想做什麼？" : "What do you want to do?"}</h2><ul class="guides-goal-grid">${goalItems}</ul></section>` : "";
      const docsEntries = siteContract.docsSearch.filter((entry) => entry.locale === locale);
      const directory = groups.groups.map((group) => {
        const items = [
          ...sectionPages.filter((page) => page.group === group.id).map((page) => ({ route: routeFor(page, locale), title: page.title, description: page.description, order: page.order })),
          ...docsEntries.filter((entry) => entry.group_id === group.id).map((entry) => ({ route: entry.route, title: entry.title, description: entry.description, order: 100 + entry.order })),
        ].sort((a, b) => a.order - b.order);
        return items.length ? `<section class="docs-directory-group"><h2>${escapeHtml(group.labels[locale])}</h2><ul>${items.map((item) => `<li><a href="${escapeHtml(item.route)}"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.description)}</span></a></li>`).join("")}</ul></section>` : "";
      }).join("");
      body = `${goals}<div class="docs-directory">${directory}</div>`;
    } else {
      // Owner 2026-12-13: Tutorials is dedicated to video & interactive narrated walkthroughs (Guides holds written feature docs).
      const walkthroughs = locale === "zh"
        ? [
            { href: "/guides/install-and-use-a-skill/zh/index.html#skills-video-walkthrough-zh", poster: "/guides/install-and-use-a-skill/assets/skills-step1-zh-poster.webp", badge: "▶ 5 步互動語音", title: "Oysterun Skills 實戰（/sites、/session_chat、/scheduler、/mail、/loop）", description: "5 段語音互動示範：用斜線點選 Skill 建出可分享網站、跨 Session 協作、建立排程、寄送 Mail 與使用 /loop。" },
            { href: "/guides/telegram-family-trip/zh/index.html", poster: "/guides/telegram-family-trip/zh/media/tg-step1-zh-poster.webp", badge: "▶ 4 步互動語音", title: "用 Telegram 群組，讓全家一起問家裡的 AI", description: "從 @BotFather 建 Bot、/mybots 關閉隱私到設定 Allowed Users，4 段語音示範一次看懂。" },
            { href: "/guides/find-and-reference-a-message/zh/index.html", poster: "/guides/find-and-reference-a-message/zh/media/ref-step3-zh-poster.webp", badge: "▶ 4 步互動語音", title: "找出改動的訊息，引用給另一個 Agent 修正", description: "實戰示範 Full Text Search → Copy Reference → 貼給 Fixer 自動讀取原始脈絡。" },
            { href: "/getting-started/install/zh/index.html#first-mail-report", poster: "/getting-started/install/zh/media/mail-report-zh-narrated-poster.webp", badge: "▶ 旁白示範", title: "收到第一份 Mail 報告", description: "跟著示範一步步讓 Agent 整理報告並寄進 Oysterun Mail。" },
            { href: "/guides/reopen-sessions-after-restart/zh/index.html#automatic-restore", poster: "/guides/reopen-sessions-after-restart/zh/media/restore-toggle-zh-narrated-poster.webp", badge: "▶ 旁白示範", title: "重啟電腦自動重建 Session", description: "開啟自動恢復設定，讓重啟後的既有對話自動回到側欄。" },
            { href: "/guides/get-to-know-oysterun-screen/zh/index.html#keyboard-shortcuts", poster: "/guides/get-to-know-oysterun-screen/zh/media/shortcuts-zh-narrated-poster.webp", badge: "▶ 旁白示範", title: "鍵盤快捷鍵", description: "用指令選單、切換對話與跳轉回覆加快日常操作節奏。" },
          ]
        : [
            { href: "/guides/install-and-use-a-skill/en/index.html#skills-video-walkthrough", poster: "/guides/install-and-use-a-skill/assets/skills-step1-en-poster.webp", badge: "▶ 5-step interactive", title: "Oysterun Skills walkthrough (/sites, /session_chat, /scheduler, /mail, /loop)", description: "5 narrated clips showing how to trigger Skills with / to publish websites, chat across Sessions, schedule reports, send Mail, and use /loop." },
            { href: "/guides/telegram-family-trip/en/index.html", poster: "/guides/telegram-family-trip/en/media/tg-step1-en-poster.webp", badge: "▶ 4-step interactive", title: "Let the family ask your home AI in a Telegram group", description: "4 narrated interactive clips from @BotFather setup and /mybots privacy off to Allowed Users." },
            { href: "/guides/find-and-reference-a-message/en/index.html", poster: "/guides/find-and-reference-a-message/en/media/ref-step3-en-poster.webp", badge: "▶ 4-step interactive", title: "Find a change and hand it to another agent", description: "4 narrated clips showing Full Text Search → Copy Reference → pasting into another Session." },
            { href: "/getting-started/install/en/index.html#first-mail-report", poster: "/getting-started/install/en/media/mail-report-en-narrated-poster.webp", badge: "▶ Narrated", title: "Receive your first Mail report", description: "Watch how to ask an Agent for a summary and read it in Oysterun Mail." },
            { href: "/guides/reopen-sessions-after-restart/en/index.html#automatic-restore", poster: "/guides/reopen-sessions-after-restart/en/media/restore-toggle-en-narrated-poster.webp", badge: "▶ Narrated", title: "Auto-restore Sessions after restart", description: "Enable automatic restore so your running Sessions return after a restart." },
            { href: "/guides/get-to-know-oysterun-screen/en/index.html#keyboard-shortcuts", poster: "/guides/get-to-know-oysterun-screen/en/media/shortcuts-en-narrated-poster.webp", badge: "▶ Narrated", title: "Keyboard shortcuts", description: "Open commands, switch Sessions, and jump across replies without leaving the keyboard." },
          ];
      const walkthroughCards = walkthroughs.map((item) => `<li><a class="tutorial-video-card" href="${escapeHtml(item.href)}"><div class="tutorial-video-thumb"><img src="${escapeHtml(item.poster)}" alt="${escapeHtml(item.title)}" loading="lazy"><span class="tutorial-video-badge">${escapeHtml(item.badge)}</span></div><div class="tutorial-video-body"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.description)}</span></div></a></li>`).join("");
      body = `<section class="tutorial-walkthroughs" aria-labelledby="tutorial-walkthroughs-${locale}"><h2 id="tutorial-walkthroughs-${locale}">${locale === "zh" ? "互動步驟與旁白示範影片" : "Interactive & narrated walkthroughs"}</h2><ul class="tutorial-video-grid">${walkthroughCards}</ul></section><p class="tutorials-more-note">${locale === "zh" ? "想查詳細文字設定與參數說明，請前往 " : "Looking for written feature documentation? Browse "}<a href="/guides/${locale}/index.html">${locale === "zh" ? "使用指南 →" : "Guides →"}</a></p>`;
    }
    const main = `<main id="main-content" class="docs-page shared-gutter"><section class="collection-hero"><h1>${heading}</h1><p>${description}</p></section>${body}</main>`;
    const html = renderShellDocument({ title: record.title, description, robots: "index,follow", active: section, language: locale, languageRoutes: new Map(Object.entries(peerRoutes)), mainHtml: main, siteContract, pageRecord: record });
    const target = path.join(siteRoot, ...route.slice(1).split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, html); await fs.writeFile(target.replace(/index\.html$/u, "index.md"), record.markdown); records.push(record);
  }
  const screenGlossary = {
    "Host Preferences": "Host 的設定頁",
    "Sessions": "工作對話清單",
    "Session Setup": "新工作對話的設定頁",
    "Terminal": "終端機",
    "Sidebar": "側邊欄",
    "Phone drawer": "手機側邊抽屜",
    "Keyboard Shortcuts": "鍵盤快捷鍵",
    "Token Usage": "用量頁面",
    "Mail": "產品內信箱",
  };
  const sectionGlossary = {
    "Account menu": "帳號選單",
    "Agent Runtime": "AI 工具執行程式",
    "Antigravity Runtime Defaults": "Antigravity 預設執行設定",
    "Claude Runtime Defaults": "Claude 預設執行設定",
    "Codex Runtime Defaults": "Codex 預設執行設定",
    "Command palette": "指令選單",
    "Connection": "連線資訊",
    "Connection Diagnostics": "連線診斷",
    "Custom address": "自訂網址",
    "Grok Runtime Defaults": "Grok 預設執行設定",
    "Help improve Oysterun?": "是否協助改善 Oysterun",
    "Host Identity And Browse Root": "Host 名稱與預設資料夾",
    "Inbox": "收件匣",
    "OYSTERUN": "Oysterun 工具",
    "OpenCode Runtime Defaults": "OpenCode 預設執行設定",
    "Running Sessions": "執行中的工作對話",
    "Session Workspace Restore": "恢復工作對話",
    "Setup": "設定問答",
    "Start Folder": "工作對話使用的專案資料夾",
    "Stopped": "已停止的工作對話",
    "Tunnel Traffic": "連線流量",
    "Update": "更新",
  };
  // Owner 2026-12-13: removed redundant /guides/by-screen/ page; legacy URL redirects to /guides/ via build_static_site.mjs.
  return { pages, groups, records };
}

export async function mergeMarkdownDiscovery({ siteRoot, siteContract, result }) {
  const origin = siteContract.site.public_origin;
  const sitemapPath = path.join(siteRoot, "sitemap.xml");
  let sitemap = await fs.readFile(sitemapPath, "utf8");
  const entries = result.records.filter((record) => !sitemap.includes(`<loc>${origin}${record.route}</loc>`)).map((record) => `  <url>\n    <loc>${origin}${record.route}</loc>\n${Object.entries(record.peerRoutes).map(([locale, route]) => `    <xhtml:link rel="alternate" hreflang="${siteContract.site.locales[locale].html_lang}" href="${origin}${route}" />`).join("\n")}\n  </url>`).join("\n");
  await fs.writeFile(sitemapPath, sitemap.replace("</urlset>", `${entries}\n</urlset>`));
  const llms = result.records.map((record) => `- [${record.title}](${origin}${record.route.replace(/index\.html$/u, "index.md")}): ${record.description}`).join("\n");
  await fs.appendFile(path.join(siteRoot, "llms.txt"), `\n## Guides and tutorials\n\n${llms}\n`);
  const searchPath = path.join(siteRoot, "docs", "search-index.json");
  const search = JSON.parse(await fs.readFile(searchPath, "utf8"));
  const markdownPages = result.pages.map((page) => ({ page, route: routeFor(page, page.locale) }));
  const pageEntries = markdownPages.flatMap(({ page, route }, index) => [
    { slug: `${page.section}/${page.slug}`, locale: page.locale, route, title: page.title, description: page.description, group_id: page.section, group: page.section, content_kind: page.section, order: 1000 + index, popular: false },
    ...markdownHeadings(page.body).map((heading, headingIndex) => ({ slug: `${page.section}/${page.slug}#${heading.id}`, locale: page.locale, route: `${route}#${heading.id}`, title: heading.text, description: page.title, group_id: page.section, group: page.section, content_kind: `${page.section}-heading`, order: 2000 + index * 100 + headingIndex, popular: false })),
  ]);
  search.entries.push(...pageEntries);
  await fs.writeFile(searchPath, `${JSON.stringify(search, null, 2)}\n`);
}
