import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const escape = (s) => String(s).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const route = "internal/videos/index.html";

// Collect the actual published files, including unreferenced ones. Some shared
// shortcut recordings are copied into both language folders byte for byte.
async function collectVideos(root) {
  const files = (await fs.readdir(root, { recursive: true })).sort();
  const refs = new Map();
  for (const file of files.filter((f) => f.endsWith(".html") && f !== route)) {
    const page = await fs.readFile(path.join(root, file), "utf8");
    // Covers native players, templates, and encoded tutorial step playlists.
    for (const match of page.replaceAll("&quot;", '"').matchAll(/"([^"<>\s]+\.(?:mp4|webm|mov|m4v))"/giu)) {
      const url = new URL(match[1], "https://oysterun.com/" + file);
      if (url.origin !== "https://oysterun.com") continue;
      if (!refs.has(url.pathname)) refs.set(url.pathname, new Set());
      refs.get(url.pathname).add("/" + file);
    }
  }
  const available = new Set(files);
  const byHash = new Map();
  for (const file of files.filter((f) => /\.(mp4|webm|mov|m4v)$/iu.test(f))) {
    const digest = createHash("sha256").update(await fs.readFile(path.join(root, file))).digest("hex");
    const stem = path.basename(file, path.extname(file));
    const key = stem.replace(/-(en|zh)(?=-narrated$|$)/u, "").replace(/^clip01-continue-from-phone-v3$/u, "clip01-continue-from-phone");
    const language = /-zh(-narrated)?$/u.test(stem) ? "zh" : /-(en|v3)(-narrated)?$/u.test(stem) ? "en" : "shared";
    const poster = ["-poster-result.webp", "-poster.webp", "-poster.jpg"].map((suffix) => file.slice(0, -path.extname(file).length) + suffix).find((f) => available.has(f));
    const video = byHash.get(digest) || { key, language, file, poster, pages: new Set() };
    for (const page of refs.get("/" + file) || []) video.pages.add(page);
    byHash.set(digest, video);
  }
  return [...byHash.values()].sort((a, b) => Number(b.language === "zh") - Number(a.language === "zh"));
}

function card([key, title, description, zhSeconds, enSeconds], videos) {
  const variants = videos.filter((v) => v.key === key);
  const pages = new Set(variants.flatMap((v) => [...v.pages]));
  const home = [...pages].find((f) => /^\/(zh|en)\/index\.html$/u.test(f));
  const guide = [...pages].find((f) => !/^\/(zh|en)\/index\.html$/u.test(f));
  const tags = [home && "home", guide && "guide", !pages.size && "unused"].filter(Boolean).join(" ");
  const sources = [[home, "首頁"], [guide, "教學"]].filter(([url]) => url)
    .map(([url, label]) => `<a href="${escape(url)}" target="_blank" rel="noopener">${label} ↗</a>`).join("");
  const players = variants.map(({ language, file, poster }, i) => {
    const seconds = language === "en" ? enSeconds : zhSeconds;
    const duration = seconds ? Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") : "";
    const label = language === "shared" ? "共用" : language === "zh" ? "中文" : "EN";
    return { label, html: `<div class="version"${i ? " hidden" : ""}>
      <video controls playsinline preload="none" aria-label="${escape(title)} · ${label}"${poster ? ` poster="/${escape(poster)}"` : ""} src="/${escape(file)}"></video>
      <div class="file"><a href="/${escape(file)}" target="_blank" rel="noopener">${escape(path.basename(file))}</a><span>${duration}</span></div>
    </div>` };
  });
  const switcher = players.length < 2 ? "" : `<div class="versions" role="group" aria-label="${escape(title)}版本">${players.map(({ label }, i) => `<button type="button" aria-pressed="${i === 0}">${label}</button>`).join("")}</div>`;
  return `<article id="${escape(key)}" data-usage="${tags}">
    <div class="meta"><div class="sources">${sources || (players.length ? "未引用" : "已下架")}</div>${switcher}</div>
    ${players.map((p) => p.html).join("")}
    <div class="copy"><h3><a href="#${escape(key)}">${escape(title)}</a></h3><p>${escape(description)}</p></div>
  </article>`;
}

export async function buildVideoLibrary(repoRoot, root) {
  const source = path.join(repoRoot, "static/site_source/pages/video-library");
  const catalog = JSON.parse(await fs.readFile(path.join(source, "catalog.json"), "utf8"));
  const videos = await collectVideos(root);
  // Keep historic entries even after the last file is retired. New assets
  // appear automatically until an editor gives them a title and a group.
  const known = new Set(Object.values(catalog).flat().map(([key]) => key));
  const extra = [...new Set(videos.map((v) => v.key).filter((k) => !known.has(k)))];
  if (extra.length) catalog["其他影片"] = extra.map((key) => [key, key, ""]);
  const sections = Object.entries(catalog).map(([name, entries]) =>
    `<section><h2>${escape(name)} <small>${entries.length}</small></h2><div class="grid">${entries.map((entry) => card(entry, videos)).join("\n")}</div></section>`);
  const template = await fs.readFile(path.join(source, "index.html"), "utf8");
  const html = template.replaceAll("{{groups}}", String(known.size + extra.length))
    .replace("{{files}}", String(videos.length)).replace("<!-- catalog -->", () => sections.join("\n"));
  await fs.mkdir(path.dirname(path.join(root, route)), { recursive: true });
  await fs.writeFile(path.join(root, route), html);
}
