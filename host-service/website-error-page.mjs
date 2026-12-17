// P690 (Owner 2026-11-27, B + A, Q1 A): one plain page for every website
// address the Host cannot open, in a new tab and in the App's website view.
// It explains why, warns that Agent links can carry stray Markdown symbols, and
// links "Did you mean …?" only when the Host found such a page for this visitor.
// It never redirects.

export const WEBSITE_ERROR_REASONS = Object.freeze({
  invalid_project_id: "This address does not name a valid project.",
  unknown_project: "No project with this name exists on this Host.",
  website_not_configured: "This project does not have a website folder yet.",
  website_disabled: "The website for this project is turned off.",
  password_not_configured: "This website needs a password, but no password has been set on this Host yet.",
  page_not_found: "This page does not exist on the website.",
  website_invalid: "The website settings for this project are not valid.",
  // P744 (Owner Q-A2 A): websites open only at their own address; when it is not available, this page explains.
  websites_address_unavailable:
    "Websites on this Host open at their own address, which is not available right now. Try again in a few minutes.",
});

// Trailing Markdown symbols an Agent link can carry (*, _, ~, ` and the
// browser-encoded backtick %60).
export const WEBSITE_TRAILING_MARKDOWN = /(?:[*_~`]|%60)+$/;

export function stripWebsiteTrailingMarkdown(path) {
  return String(path || "").replace(WEBSITE_TRAILING_MARKDOWN, "");
}

// P690 + P630 (Manager decision, ROUND_20261129; P690 Owner Q3 B + A): a website
// project segment ending in stray Markdown symbols (*, ~, a backtick or %60) names no
// project, so the address gets the explanation page and "Did you mean …?" instead of
// P630's lowercase-slug match opening the project. A trailing _ names a project only
// when that project's own folder name (its Agent ID) ends that way.
export function isStrayWebsiteProjectSegment(segment, projectFolderNames) {
  const id = String(segment || "");
  if (/(?:[*~`]|%60)$/.test(id)) return true;
  if (!id.endsWith("_")) return false;
  return !projectFolderNames.includes(id);
}

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export function buildWebsiteErrorPage({ reason, requestedPath = "", suggestion = null, websitesPortUrl = null }) {
  const reasonText = WEBSITE_ERROR_REASONS[reason];
  if (!reasonText) throw new Error(`Unknown website error reason: ${reason}`);
  const suggestionHtml = suggestion
    ? `<p>Did you mean <a href="${escapeHtml(suggestion)}">${escapeHtml(suggestion)}</a>?</p>\n`
    : websitesPortUrl
      ? `<p>This Host's websites port: <a href="${escapeHtml(websitesPortUrl)}">${escapeHtml(websitesPortUrl)}</a></p>\n`
      : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Website cannot be opened</title><meta name="oysterun-website-error" content="${escapeHtml(reason)}">
<style>body{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:40rem;margin:3rem auto;padding:0 1.25rem;color:#1f2328}code{word-break:break-all}a{color:#0969da}</style></head>
<body><h1>This website or page cannot be opened</h1>
<p>${escapeHtml(reasonText)}</p>
${suggestionHtml}<p>Check that the address is correct and is the page you meant to open. Links written by an Agent can contain display mistakes, such as extra symbols like <code>**</code> at the end.</p>
${requestedPath ? `<p>Address: <code>${escapeHtml(requestedPath)}</code></p>\n` : ""}<p>Reason: <code>${escapeHtml(reason)}</code></p>
</body></html>`;
}
