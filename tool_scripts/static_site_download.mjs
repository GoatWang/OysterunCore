import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { renderShellDocument } from "./static_site_content_v2.mjs";

export const DOWNLOAD_ARTIFACTS_SCHEMA = "oysterun.public_download_artifacts.v1";
export const FORBIDDEN_DOWNLOAD_STRINGS = Object.freeze([
  "internaltest",
  "/apps/internaltest/",
  "play.google.com/apps/internaltest"
]);
export const FORBIDDEN_DOWNLOAD_PATTERNS = Object.freeze([
  /\/apps\/internaltest\/\d+/iu
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

export function assertNoForbiddenDownloadStrings(text, label = "download output") {
  const value = String(text || "");
  const lowered = value.toLowerCase();
  for (const forbidden of FORBIDDEN_DOWNLOAD_STRINGS) {
    invariant(!lowered.includes(forbidden), `Forbidden private test string in ${label}: ${forbidden}`);
  }
  for (const pattern of FORBIDDEN_DOWNLOAD_PATTERNS) {
    invariant(!pattern.test(value), `Forbidden private test URL pattern in ${label}: ${pattern}`);
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatMegabytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function sha256File(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export async function readDownloadArtifactsManifest({ repoRoot, hostInstallManifest = null }) {
  const manifestPath = path.join(repoRoot, "static", "site_source", "manifests", "download_artifacts.json");
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid download artifacts manifest ${manifestPath}: ${error.message}`);
  }
  invariant(manifest && typeof manifest === "object" && !Array.isArray(manifest), "download_artifacts.json must be an object");
  invariant(manifest.schema === DOWNLOAD_ARTIFACTS_SCHEMA, `Unexpected download artifacts schema: ${manifest.schema}`);
  invariant(manifest.route === "/download", `Unexpected download route: ${manifest.route}`);
  invariant(
    typeof manifest.app_store_url === "string" && manifest.app_store_url.startsWith("https://apps.apple.com/"),
    `Invalid app_store_url in ${manifestPath}`
  );
  if (hostInstallManifest) {
    invariant(
      manifest.app_store_url === hostInstallManifest.app_store_url,
      `download_artifacts.json app_store_url differs from host_install.json`
    );
    invariant(
      manifest.terminal_installer?.url === hostInstallManifest.universal_installer_url,
      `download_artifacts.json terminal_installer.url differs from host_install.json`
    );
  }

  const android = manifest.android_distribution;
  invariant(android && typeof android === "object", "android_distribution is required");
  invariant(android.public_store_available === false, "Android public_store_available must remain false until publicly listed");
  invariant(android.status === "internal_testing_only", "Android status must be internal_testing_only");
  invariant(typeof android.summary_en === "string" && android.summary_en.trim(), "android_distribution.summary_en is required");
  invariant(typeof android.summary_zh === "string" && android.summary_zh.trim(), "android_distribution.summary_zh is required");

  const installer = manifest.terminal_installer;
  invariant(installer && typeof installer === "object", "terminal_installer is required");
  invariant(installer.url === "https://oysterun.com/install.sh", "Unexpected terminal_installer.url");
  invariant(installer.path === "/install.sh", "Unexpected terminal_installer.path");
  invariant(installer.command === "curl -fsSL https://oysterun.com/install.sh | bash", "Unexpected terminal_installer.command");

  const dmg = manifest.macos_dmg;
  invariant(dmg && typeof dmg === "object", "macos_dmg is required");
  invariant(typeof dmg.version === "string" && dmg.version.trim().length > 0, "macos_dmg.version is required");
  invariant(
    typeof dmg.filename === "string" && /^[A-Za-z0-9._-]+\.dmg$/u.test(dmg.filename),
    `Unsafe macos_dmg.filename: ${dmg.filename}`
  );
  invariant(
    dmg.public_path === `/downloads/${dmg.filename}`,
    `macos_dmg.public_path must equal /downloads/${dmg.filename}`
  );
  invariant(
    typeof dmg.sha256 === "string" && /^[a-f0-9]{64}$/u.test(dmg.sha256),
    `Invalid macos_dmg.sha256: ${dmg.sha256}`
  );
  invariant(
    Number.isInteger(dmg.size_bytes) && dmg.size_bytes > 0,
    `Invalid macos_dmg.size_bytes: ${dmg.size_bytes}`
  );
  invariant(dmg.arch === "arm64", `Unexpected macos_dmg.arch: ${dmg.arch}`);
  invariant(typeof dmg.platform_label === "string" && dmg.platform_label.trim(), "macos_dmg.platform_label is required");
  invariant(
    typeof dmg.source_commit === "string" && /^[a-f0-9]{40}$/u.test(dmg.source_commit),
    `Invalid macos_dmg.source_commit: ${dmg.source_commit}`
  );

  const serialized = JSON.stringify(manifest);
  assertNoForbiddenDownloadStrings(serialized, "download manifest");

  return manifest;
}

export async function verifyMacosDmgFile({ filePath, manifest, label = "macOS DMG" }) {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (error) {
    throw new Error(`${label} is missing: ${filePath}: ${error.message}`);
  }
  invariant(stat.isFile() && !stat.isSymbolicLink(), `${label} must be a regular non-symlink file: ${filePath}`);
  invariant(
    stat.size === manifest.macos_dmg.size_bytes,
    `${label} size mismatch for ${filePath}: expected ${manifest.macos_dmg.size_bytes} bytes, got ${stat.size} bytes`
  );
  const actualSha256 = await sha256File(filePath);
  invariant(
    actualSha256 === manifest.macos_dmg.sha256,
    `${label} SHA-256 mismatch for ${filePath}: expected ${manifest.macos_dmg.sha256}, got ${actualSha256}`
  );
  return {
    file_path: filePath,
    size_bytes: stat.size,
    sha256: actualSha256
  };
}

export async function stageMacosDmg({ sourcePath, siteRoot, manifest }) {
  invariant(typeof sourcePath === "string" && sourcePath.trim().length > 0, "--macos-dmg requires a file path");
  const resolvedSource = path.resolve(sourcePath);
  await verifyMacosDmgFile({ filePath: resolvedSource, manifest, label: "Source macOS DMG" });

  const relativeTarget = manifest.macos_dmg.public_path.replace(/^\//u, "");
  const targetPath = path.join(siteRoot, ...relativeTarget.split("/"));
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  try {
    await fs.copyFile(resolvedSource, targetPath);
    await fs.chmod(targetPath, 0o644);
    const verified = await verifyMacosDmgFile({ filePath: targetPath, manifest, label: "Staged macOS DMG" });
    return {
      staged: true,
      public_path: manifest.macos_dmg.public_path,
      filename: manifest.macos_dmg.filename,
      target_path: targetPath,
      size_bytes: verified.size_bytes,
      sha256: verified.sha256
    };
  } catch (error) {
    await fs.rm(targetPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

const DOWNLOAD_COPY = Object.freeze({
  en: Object.freeze({
    title: "Download Oysterun — macOS, Ubuntu 22.04+, iPhone & Android",
    description: "Download Oysterun Host for macOS (Apple Silicon, macOS 13+), Ubuntu 22.04+/Intel Mac terminal installer, or Oysterun for iPhone and iPad.",
    ogTitle: "Download Oysterun",
    h1: "Download Oysterun",
    heroBody: "Choose your device below to install Oysterun Host on your computer or connect from your phone.",
    installGuideHref: "/getting-started/install/en/index.html",
    installGuideHeroLabel: "Full Installation Guide →",
    installGuideFooterLabel: "Full Installation Guide",
    homeHref: "/en/index.html",
    homeFooterLabel: "Back to Oysterun Home",
    recommendedBadge: "Recommended for this device",
    macosHeading: "macOS Host App",
    macosDesc: "Apple Silicon, macOS 13 or later. Signed and Apple-notarized installer image. Check Apple menu → About This Mac if you are unsure whether your Mac is Apple Silicon or Intel.",
    macosButton: "Download for Apple Silicon · macOS 13+ (.dmg)",
    intelTerminalButton: "Intel Mac? Use Terminal installer",
    metaVersion: "Version:",
    metaPlatform: "Platform:",
    metaSize: "Size:",
    metaSha256: "SHA-256:",
    iosHeading: "iPhone & iPad",
    iosDescHtml: 'Download Oysterun for iPhone and iPad from the Apple App Store. If your installed build does not yet show the QR pairing prompt, sign in on your computer first (after signing in to your Host, open left sidebar OYSTERUN → Host Preferences → Account &amp; Remote → Sign in to Enable Remote), wait for On (Ready), and open <a href="/login/">My Hosts (/login/)</a> in Safari.',
    iosButton: "Open on the App Store",
    iosPlatformValue: "iOS / iPadOS",
    metaStore: "Store:",
    iosStoreValue: "Official Apple App Store",
    linuxHeading: "Ubuntu 22.04+ & Intel Mac (Terminal)",
    linuxDesc: "Install Oysterun Host from the terminal on Ubuntu 22.04+ (x86_64 or arm64) or Intel-based Macs using the official install script. Other Linux distributions are not supported by install.sh.",
    copyButton: "Copy command",
    copiedButton: "Copied",
    copyFailedNotice: "Could not copy automatically. Select the command above and copy it manually.",
    viewInstallSh: "View install.sh",
    androidHeading: "Android",
    androidBadge: "Internal testing only",
    metaStatus: "Status:",
    androidStatusValue: "Google Play internal testing only (public Google Play listing pending).",
    androidBrowserFallback: "You can also use Oysterun in a mobile browser once your Host is set up.",
    banner: Object.freeze({
      iosOpenStore: "Download on the Apple App Store",
      iosTitle: "iPhone / iPad detected — Get Oysterun on the Apple App Store",
      iosBody: "Tap the button below to open the official Apple App Store, or choose another platform below.",
      androidTitle: "Android detected — Google Play internal testing only",
      androidBody: "The Oysterun Android app is currently in Google Play internal testing and is not yet publicly listed on Google Play. Other platforms are listed below.",
      macosBtnPrefix: "Download Apple Silicon · macOS 13+ (",
      macosBtnSuffix: ", .dmg)",
      macosIntelBtn: "Intel Mac? Use Terminal installer",
      macosTitlePrefix: "macOS detected — Oysterun Host (",
      macosTitleSuffix: ")",
      macosBody: "Use the signed and notarized .dmg installer for Apple Silicon Macs (macOS 13+). Intel Mac users can use the terminal installer alongside or below.",
      linuxInspect: "Inspect install.sh",
      linuxTitle: "Linux detected — Terminal installer supports Ubuntu 22.04+ only",
      linuxBodyPrefix: "Run ",
      linuxBodySuffix: " in your terminal on Ubuntu 22.04+ (x86_64 or arm64). Other Linux distributions are not supported by install.sh, or choose another platform below."
    })
  }),
  zh: Object.freeze({
    title: "下載 Oysterun — macOS、Ubuntu 22.04+、iPhone 與 Android",
    description: "下載 macOS（Apple Silicon，macOS 13 以上）Oysterun Host 安裝映像檔、Ubuntu 22.04+／Intel Mac 終端機安裝指令，或 iPhone／iPad 版 Oysterun。",
    ogTitle: "下載 Oysterun",
    h1: "下載 Oysterun",
    heroBody: "請依裝置選擇安裝方式：Apple Silicon Mac（macOS 13 以上）直接下載 .dmg；Intel Mac 或 Ubuntu 22.04+ 請使用下方終端機指令；iPhone／iPad 可至 App Store 或用瀏覽器開啟 My Hosts。",
    installGuideHref: "/getting-started/install/zh/index.html",
    installGuideHeroLabel: "完整安裝指南 →",
    installGuideFooterLabel: "完整安裝指南",
    homeHref: "/zh/index.html",
    homeFooterLabel: "返回 Oysterun 首頁",
    recommendedBadge: "適用此裝置",
    macosHeading: "macOS Host 應用程式",
    macosDesc: "適用 Apple Silicon 晶片、macOS 13 以上（已簽章並通過 Apple 公證）。不確定晶片或版本時，點左上角「蘋果選單 → 關於這台 Mac」查看；若為 Intel Mac，請改用旁邊的終端機安裝入口。",
    macosButton: "下載 Apple Silicon · macOS 13 以上（.dmg）",
    intelTerminalButton: "Intel Mac 請用終端機安裝",
    metaVersion: "版本：",
    metaPlatform: "支援平台：",
    metaSize: "檔案大小：",
    metaSha256: "SHA-256：",
    iosHeading: "iPhone 與 iPad",
    iosDescHtml: '由 Apple App Store 下載 Oysterun。若已安裝版本尚未顯示新版 QR 配對提示，請先在電腦登入 Host 後點左側 OYSTERUN → Host Preferences（主機設定）→ Account &amp; Remote → Sign in to Enable Remote，待顯示 On (Ready)，再於手機 Safari 開啟 <a href="/login/">My Hosts（/login/）</a>。',
    iosButton: "前往 App Store 開啟",
    iosPlatformValue: "iOS / iPadOS",
    metaStore: "商店：",
    iosStoreValue: "官方 Apple App Store",
    linuxHeading: "Ubuntu 22.04+ 與 Intel Mac（終端機）",
    linuxDesc: "在 Ubuntu 22.04 以上（x86_64／arm64）或 Intel Mac 打開「終端機」貼上以下官方安裝指令；其他 Linux 發行版不支援 install.sh。",
    copyButton: "複製指令",
    copiedButton: "已複製",
    copyFailedNotice: "無法自動複製。請選取上方指令後手動複製。",
    viewInstallSh: "檢視 install.sh",
    androidHeading: "Android",
    androidBadge: "目前僅內部測試",
    metaStatus: "狀態：",
    androidStatusValue: "目前僅開放 Google Play 內部測試（尚待公開上架）。",
    androidBrowserFallback: "完成 Host 設定後，也可以直接使用手機瀏覽器連線操作 Oysterun。",
    banner: Object.freeze({
      iosOpenStore: "前往 Apple App Store 下載",
      iosTitle: "偵測到 iPhone / iPad — 可前往 Apple App Store 下載 Oysterun",
      iosBody: "點下方按鈕前往官方 Apple App Store，或在下方選擇其他平台。",
      androidTitle: "偵測到 Android — 目前僅開放 Google Play 內部測試",
      androidBody: "Oysterun Android App 目前仍在 Google Play 內部測試階段，尚未公開上架。其他平台請見下方。",
      macosBtnPrefix: "下載 Apple Silicon · macOS 13 以上（",
      macosBtnSuffix: "，.dmg）",
      macosIntelBtn: "Intel Mac 請用終端機安裝",
      macosTitlePrefix: "偵測到 macOS — Oysterun Host（",
      macosTitleSuffix: "）",
      macosBody: "Apple Silicon Mac（macOS 13 以上）請直接使用已簽章並通過 Apple 公證的 .dmg 安裝檔；Intel Mac 請改用旁邊或下方的終端機安裝入口。",
      linuxInspect: "檢視 install.sh",
      linuxTitle: "偵測到 Linux — 終端機安裝程式僅支援 Ubuntu 22.04+",
      linuxBodyPrefix: "請在 Ubuntu 22.04+（x86_64 或 arm64）終端機執行 ",
      linuxBodySuffix: "。install.sh 不支援其他 Linux 發行版，或請在下方選擇其他平台。"
    })
  })
});

export function renderDownloadPageHtml({ manifest, language = "en", publicOrigin = "https://oysterun.com" }) {
  invariant(language === "en" || language === "zh", `Unsupported download page language: ${language}`);
  const copy = DOWNLOAD_COPY[language];
  const dmg = manifest.macos_dmg;
  const android = manifest.android_distribution;
  const installer = manifest.terminal_installer;
  const sizeLabel = `${formatMegabytes(dmg.size_bytes)} (${dmg.size_bytes.toLocaleString("en-US")} bytes)`;
  const routePath = language === "zh" ? "/download/zh/" : "/download/";
  const canonicalUrl = `${publicOrigin}${routePath}`;
  const androidSummary = language === "zh" ? android.summary_zh : android.summary_en;
  const clientConfigJson = JSON.stringify({
    appStoreUrl: manifest.app_store_url,
    macosDmgPath: dmg.public_path,
    macosVersion: dmg.version,
    macosPlatformLabel: dmg.platform_label,
    installCommand: installer.command,
    androidPublicStoreAvailable: android.public_store_available,
    copyButton: copy.copyButton,
    copiedButton: copy.copiedButton,
    copyFailedNotice: copy.copyFailedNotice,
    banner: copy.banner
  }).replaceAll("<", "\\u003c");

  const extraHead = `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
    <meta property="og:type" content="website" />
    <meta property="og:title" content="${escapeHtml(copy.ogTitle)}" />
    <meta property="og:description" content="${escapeHtml(copy.description)}" />
    <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
    <meta property="og:image" content="${escapeHtml(publicOrigin)}/assets/oysterun-social-preview.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <style>
      .dl-wrap {
        max-width: 920px;
        margin: 0 auto;
        padding: 36px clamp(18px, 4vw, 32px) 64px;
      }
      .dl-hero {
        margin-bottom: 24px;
      }
      .dl-hero h1 {
        margin: 0 0 10px;
        font-size: clamp(28px, 4vw, 40px);
        line-height: 1.15;
        letter-spacing: -0.02em;
      }
      .dl-hero p {
        margin: 0;
        color: var(--muted);
        font-size: 16px;
        max-width: 66ch;
      }
      .dl-banner {
        display: none;
        margin: 0 0 24px;
        padding: 18px 20px;
        border-radius: 16px;
        border: 1px solid var(--line);
        background: var(--panel);
        box-shadow: 0 8px 24px rgba(17, 19, 21, 0.06);
      }
      .dl-banner[data-visible="true"] {
        display: block;
      }
      .dl-banner[data-tone="info"] {
        border-color: rgba(37, 99, 235, 0.35);
        background: #f4f8ff;
      }
      .dl-banner[data-tone="notice"] {
        border-color: rgba(180, 83, 9, 0.38);
        background: #fffaf0;
      }
      .dl-banner-title {
        margin: 0 0 6px;
        font-size: 17px;
        font-weight: 750;
        color: var(--ink);
      }
      .dl-banner-body {
        margin: 0;
        font-size: 15px;
        color: var(--muted);
      }
      .dl-banner-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-top: 14px;
      }
      .dl-card-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
      }
      .dl-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
        gap: 18px;
      }
      .dl-card {
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding: 22px;
        border-radius: 18px;
        border: 1px solid var(--line);
        background: var(--panel);
      }
      .dl-card[data-recommended="true"] {
        border-color: var(--blue);
        box-shadow: 0 12px 32px rgba(37, 99, 235, 0.12);
      }
      .dl-card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .dl-card h2 {
        margin: 0;
        font-size: 19px;
        line-height: 1.25;
      }
      .dl-badge {
        display: inline-flex;
        align-items: center;
        padding: 3px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 700;
        background: var(--soft);
        color: var(--muted);
        white-space: nowrap;
      }
      .dl-badge-rec {
        display: none;
        background: #dbeafe;
        color: #1d4ed8;
      }
      .dl-card[data-recommended="true"] .dl-badge-rec {
        display: inline-flex;
      }
      .dl-badge-amber {
        background: #fef3c7;
        color: #92400e;
      }
      .dl-desc {
        margin: 0;
        font-size: 14px;
        color: var(--muted);
        line-height: 1.55;
      }
      .dl-desc a {
        color: var(--ink);
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .dl-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 44px;
        padding: 10px 16px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: var(--panel);
        color: var(--ink);
        font-size: 15px;
        font-weight: 700;
        text-decoration: none;
        cursor: pointer;
      }
      .dl-btn-primary {
        background: var(--ink);
        border-color: var(--ink);
        color: #ffffff;
      }
      .dl-btn-primary:hover {
        opacity: 0.92;
      }
      .dl-btn-secondary:hover {
        background: var(--soft);
      }
      .dl-copy-status {
        margin: 0;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid rgba(180, 83, 9, 0.35);
        background: #fffaf0;
        color: #92400e;
        font-size: 13.5px;
        line-height: 1.45;
      }
      .dl-meta {
        margin: 0;
        padding: 12px 14px;
        border-radius: 12px;
        background: var(--soft);
        font-size: 12.5px;
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .dl-meta div + div {
        margin-top: 4px;
      }
      .dl-meta code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: var(--ink);
        font-size: 12px;
      }
      .dl-cmd {
        margin: 0;
        padding: 12px 14px;
        border-radius: 12px;
        background: #111315;
        color: #f8fafc;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 13px;
        overflow-x: auto;
        white-space: pre;
      }
      .dl-footer-links {
        display: flex;
        flex-wrap: wrap;
        gap: 16px;
        margin-top: 28px;
        padding-top: 20px;
        border-top: 1px solid var(--line);
        font-size: 14px;
        color: var(--muted);
      }
      .dl-footer-links a {
        color: var(--ink);
        text-decoration: underline;
        text-underline-offset: 3px;
      }
      .dl-hero-links {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        margin-top: 12px;
        font-size: 14px;
      }
      .dl-hero-links a {
        color: var(--ink);
        font-weight: 650;
        text-decoration: underline;
        text-underline-offset: 3px;
      }
    </style>`;

  const mainHtml = `<main id="main-content" class="dl-wrap">
      <section class="dl-hero">
        <h1>${escapeHtml(copy.h1)}</h1>
        <p>${escapeHtml(copy.heroBody)}</p>
        <div class="dl-hero-links">
          <a href="${escapeHtml(copy.installGuideHref)}">${escapeHtml(copy.installGuideHeroLabel)}</a>
        </div>
      </section>

      <section id="dl-smart-banner" class="dl-banner" data-visible="false" data-tone="info" aria-live="polite">
        <p id="dl-smart-title" class="dl-banner-title"></p>
        <p id="dl-smart-body" class="dl-banner-body"></p>
        <div id="dl-smart-actions" class="dl-banner-actions"></div>
      </section>

      <div class="dl-grid">
        <article class="dl-card" id="dl-card-macos" data-platform-card="macos" data-recommended="false">
          <div class="dl-card-header">
            <h2>${escapeHtml(copy.macosHeading)}</h2>
            <span class="dl-badge dl-badge-rec">${escapeHtml(copy.recommendedBadge)}</span>
          </div>
          <p class="dl-desc">${escapeHtml(copy.macosDesc)}</p>
          <div class="dl-card-actions">
            <a
              id="dl-link-macos-dmg"
              class="dl-btn dl-btn-primary"
              href="${escapeHtml(dmg.public_path)}"
              download="${escapeHtml(dmg.filename)}"
            >${escapeHtml(copy.macosButton)}</a>
            <a
              id="dl-link-intel-terminal"
              class="dl-btn dl-btn-secondary"
              href="#dl-card-linux"
            >${escapeHtml(copy.intelTerminalButton)}</a>
          </div>
          <div class="dl-meta">
            <div><strong>${escapeHtml(copy.metaVersion)}</strong> <code>${escapeHtml(dmg.version)}</code></div>
            <div><strong>${escapeHtml(copy.metaPlatform)}</strong> ${escapeHtml(dmg.platform_label)}</div>
            <div><strong>${escapeHtml(copy.metaSize)}</strong> ${escapeHtml(sizeLabel)}</div>
            <div><strong>${escapeHtml(copy.metaSha256)}</strong> <code id="dl-macos-sha256">${escapeHtml(dmg.sha256)}</code></div>
          </div>
        </article>

        <article class="dl-card" id="dl-card-ios" data-platform-card="ios" data-recommended="false">
          <div class="dl-card-header">
            <h2>${escapeHtml(copy.iosHeading)}</h2>
            <span class="dl-badge dl-badge-rec">${escapeHtml(copy.recommendedBadge)}</span>
          </div>
          <p class="dl-desc">${copy.iosDescHtml}</p>
          <a
            id="dl-link-ios-appstore"
            class="dl-btn dl-btn-primary"
            href="${escapeHtml(manifest.app_store_url)}"
            rel="noopener noreferrer"
          >${escapeHtml(copy.iosButton)}</a>
          <div class="dl-meta">
            <div><strong>${escapeHtml(copy.metaPlatform)}</strong> ${escapeHtml(copy.iosPlatformValue)}</div>
            <div><strong>${escapeHtml(copy.metaStore)}</strong> ${escapeHtml(copy.iosStoreValue)}</div>
          </div>
        </article>

        <article class="dl-card" id="dl-card-linux" data-platform-card="linux" data-recommended="false">
          <div class="dl-card-header">
            <h2>${escapeHtml(copy.linuxHeading)}</h2>
            <span class="dl-badge dl-badge-rec">${escapeHtml(copy.recommendedBadge)}</span>
          </div>
          <p class="dl-desc">${escapeHtml(copy.linuxDesc)}</p>
          <pre class="dl-cmd" id="dl-linux-install-cmd">${escapeHtml(installer.command)}</pre>
          <div class="dl-banner-actions">
            <button type="button" id="dl-copy-install-btn" class="dl-btn dl-btn-primary">${escapeHtml(copy.copyButton)}</button>
            <a id="dl-link-install-sh" class="dl-btn dl-btn-secondary" href="${escapeHtml(installer.path)}">${escapeHtml(copy.viewInstallSh)}</a>
          </div>
          <p id="dl-copy-status" class="dl-copy-status" role="status" aria-live="polite" hidden></p>
        </article>

        <article class="dl-card" id="dl-card-android" data-platform-card="android" data-recommended="false">
          <div class="dl-card-header">
            <h2>${escapeHtml(copy.androidHeading)}</h2>
            <span class="dl-badge dl-badge-amber">${escapeHtml(copy.androidBadge)}</span>
          </div>
          <p class="dl-desc" id="dl-android-status">${escapeHtml(androidSummary)}</p>
          <div class="dl-meta">
            <div><strong>${escapeHtml(copy.metaStatus)}</strong> ${escapeHtml(copy.androidStatusValue)}</div>
            <div>${escapeHtml(copy.androidBrowserFallback)}</div>
          </div>
        </article>
      </div>

      <div class="dl-footer-links">
        <a href="${escapeHtml(copy.installGuideHref)}">${escapeHtml(copy.installGuideFooterLabel)}</a>
        <a href="${escapeHtml(copy.homeHref)}">${escapeHtml(copy.homeFooterLabel)}</a>
      </div>
    </main>`;

  const scriptsHtml = `<script id="oysterun-download-config" type="application/json">${clientConfigJson}</script>
  <script>
    (function () {
      document.body.setAttribute("data-oysterun-download-page", "true");
      document.body.setAttribute("data-detected-platform", "fallback");
      var configEl = document.getElementById("oysterun-download-config");
      if (!configEl) return;
      var config = JSON.parse(configEl.textContent || "{}");
      var text = config.banner || {};

      function classifyPlatform(ua, platform, maxTouchPoints) {
        var agent = String(ua || "");
        var plat = String(platform || "");
        var touches = Number(maxTouchPoints || 0);
        if (/Android/i.test(agent)) return "android";
        if (/iPhone|iPad|iPod/i.test(agent)) return "ios";
        if (/Macintosh/i.test(agent) && touches > 1) return "ios";
        if (/Linux|X11/i.test(agent)) return "linux";
        if (/Macintosh|Mac OS X/i.test(agent)) return "macos";
        if (/Windows/i.test(agent)) return "other";
        if (/MacIntel/i.test(plat) && touches > 1) return "ios";
        if (/Mac/i.test(plat)) return "macos";
        if (/Linux/i.test(plat)) return "linux";
        return "other";
      }

      var detected = classifyPlatform(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
      document.body.setAttribute("data-detected-platform", detected);

      var banner = document.getElementById("dl-smart-banner");
      var bannerTitle = document.getElementById("dl-smart-title");
      var bannerBody = document.getElementById("dl-smart-body");
      var bannerActions = document.getElementById("dl-smart-actions");

      function markRecommended(cardId) {
        var card = document.getElementById(cardId);
        if (card) card.setAttribute("data-recommended", "true");
      }

      function setBanner(tone, title, body, actions) {
        banner.setAttribute("data-tone", tone);
        banner.setAttribute("data-visible", "true");
        bannerTitle.textContent = title;
        bannerBody.textContent = body;
        bannerActions.innerHTML = "";
        for (var i = 0; i < actions.length; i++) {
          bannerActions.appendChild(actions[i]);
        }
      }

      if (detected === "ios") {
        markRecommended("dl-card-ios");
        var openStoreLink = document.createElement("a");
        openStoreLink.id = "dl-banner-ios-btn";
        openStoreLink.className = "dl-btn dl-btn-primary";
        openStoreLink.href = config.appStoreUrl;
        openStoreLink.rel = "noopener noreferrer";
        openStoreLink.textContent = text.iosOpenStore || "Download on the Apple App Store";
        setBanner(
          "info",
          text.iosTitle || "",
          text.iosBody || "",
          [openStoreLink]
        );
      } else if (detected === "android") {
        markRecommended("dl-card-android");
        setBanner(
          "notice",
          text.androidTitle || "",
          text.androidBody || "",
          []
        );
      } else if (detected === "macos") {
        markRecommended("dl-card-macos");
        var macBtn = document.createElement("a");
        macBtn.id = "dl-banner-macos-btn";
        macBtn.className = "dl-btn dl-btn-primary";
        macBtn.href = config.macosDmgPath;
        macBtn.setAttribute("download", "");
        macBtn.textContent = (text.macosBtnPrefix || "") + config.macosVersion + (text.macosBtnSuffix || "");
        var intelLink = document.createElement("a");
        intelLink.id = "dl-banner-intel-btn";
        intelLink.className = "dl-btn dl-btn-secondary";
        intelLink.href = "#dl-card-linux";
        intelLink.textContent = text.macosIntelBtn || "Intel Mac? Use Terminal installer";
        setBanner(
          "info",
          (text.macosTitlePrefix || "") + config.macosPlatformLabel + (text.macosTitleSuffix || ""),
          text.macosBody || "",
          [macBtn, intelLink]
        );
      } else if (detected === "linux") {
        markRecommended("dl-card-linux");
        var shLink = document.createElement("a");
        shLink.className = "dl-btn dl-btn-secondary";
        shLink.href = "/install.sh";
        shLink.textContent = text.linuxInspect || "Inspect install.sh";
        setBanner(
          "info",
          text.linuxTitle || "",
          (text.linuxBodyPrefix || "") + config.installCommand + (text.linuxBodySuffix || ""),
          [shLink]
        );
      }

      var copyBtn = document.getElementById("dl-copy-install-btn");
      var copyCmdEl = document.getElementById("dl-linux-install-cmd");
      var copyStatusEl = document.getElementById("dl-copy-status");
      var copyResetTimer = null;

      function selectInstallCommand() {
        if (!copyCmdEl || !window.getSelection || !document.createRange) return;
        try {
          var range = document.createRange();
          range.selectNodeContents(copyCmdEl);
          var selection = window.getSelection();
          if (selection) {
            selection.removeAllRanges();
            selection.addRange(range);
          }
        } catch (err) {
          // Ignore selection errors in restricted webviews.
        }
      }

      function showCopySuccess() {
        if (copyStatusEl) {
          copyStatusEl.hidden = true;
          copyStatusEl.textContent = "";
        }
        copyBtn.textContent = config.copiedButton || "Copied";
        if (copyResetTimer !== null) window.clearTimeout(copyResetTimer);
        copyResetTimer = window.setTimeout(function () {
          copyBtn.textContent = config.copyButton || "Copy command";
          copyResetTimer = null;
        }, 1800);
      }

      function showCopyFailure() {
        selectInstallCommand();
        copyBtn.textContent = config.copyButton || "Copy command";
        if (copyStatusEl) {
          copyStatusEl.textContent = config.copyFailedNotice || "Could not copy automatically. Select the command above and copy it manually.";
          copyStatusEl.hidden = false;
        }
      }

      function tryExecCommandCopy() {
        try {
          selectInstallCommand();
          return Boolean(typeof document.execCommand === "function" && document.execCommand("copy"));
        } catch (err) {
          return false;
        }
      }

      if (copyBtn) {
        copyBtn.addEventListener("click", function () {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            navigator.clipboard.writeText(config.installCommand).then(showCopySuccess, function () {
              if (tryExecCommandCopy()) showCopySuccess();
              else showCopyFailure();
            });
            return;
          }
          if (tryExecCommandCopy()) showCopySuccess();
          else showCopyFailure();
        });
      }
    })();
  </script>`;

  const languageRoutes = new Map([
    ["en", "/download/"],
    ["zh", "/download/zh/"]
  ]);

  return renderShellDocument({
    title: copy.title,
    description: copy.description,
    robots: "noindex",
    active: null,
    language,
    languageRoutes,
    mainHtml,
    extraHead,
    scriptsHtml
  });
}

export async function writeDownloadPage({ repoRoot, siteRoot, hostInstallManifest = null, publicOrigin = "https://oysterun.com", macosDmgPath = "" }) {
  const manifest = await readDownloadArtifactsManifest({ repoRoot, hostInstallManifest });
  const enHtml = renderDownloadPageHtml({ manifest, language: "en", publicOrigin });
  const zhHtml = renderDownloadPageHtml({ manifest, language: "zh", publicOrigin });
  const enTarget = path.join(siteRoot, "download", "index.html");
  const zhTarget = path.join(siteRoot, "download", "zh", "index.html");
  await fs.mkdir(path.dirname(enTarget), { recursive: true });
  await fs.mkdir(path.dirname(zhTarget), { recursive: true });
  await fs.writeFile(enTarget, enHtml, "utf8");
  await fs.writeFile(zhTarget, zhHtml, "utf8");

  let dmgResult = {
    staged: false,
    public_path: manifest.macos_dmg.public_path,
    filename: manifest.macos_dmg.filename,
    size_bytes: manifest.macos_dmg.size_bytes,
    sha256: manifest.macos_dmg.sha256
  };
  if (macosDmgPath && String(macosDmgPath).trim()) {
    dmgResult = await stageMacosDmg({ sourcePath: macosDmgPath, siteRoot, manifest });
  }
  return {
    manifest,
    page_path: enTarget,
    page_paths: [enTarget, zhTarget],
    macos_dmg: dmgResult
  };
}
