// P688: an HTML file preview reports the links the user clicks to the
// Oysterun page, which opens them by the chat link rules. The preview frame
// keeps its sandbox; the page acts only on a real user click.

export const PREVIEW_LINK_BRIDGE_PARAM = "oysterun_preview";
export const PREVIEW_LINK_BRIDGE_MESSAGE = "oysterun-preview-link";

// Which clicked link the bridge hands to the Oysterun page. Same-Host /app/
// and /sites/ pages and other origins go to the page; a link to the same
// document's #section, another file of the same Host and non-http links keep
// the browser default (null).
export function readPreviewLinkBridgeTarget(href, documentUrl, click) {
  let url;
  let here;
  try {
    url = new URL(href);
    here = new URL(documentUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (
    url.origin === here.origin &&
    !url.pathname.startsWith("/app/") &&
    !url.pathname.startsWith("/sites/")
  ) {
    return null;
  }
  return {
    href: url.href,
    newTab:
      click.button !== 0 ||
      click.metaKey === true ||
      click.ctrlKey === true ||
      click.shiftKey === true ||
      click.altKey === true,
  };
}

// Runs inside the preview document. `readTarget` is
// readPreviewLinkBridgeTarget, passed as source so both are one function.
function installPreviewLinkBridge(readTarget, messageType) {
  const forward = (event) => {
    if (event.defaultPrevented) return;
    if (event.type === "auxclick" && event.button !== 1) return;
    const anchor = event.target && event.target.closest && event.target.closest("a[href]");
    if (!anchor) return;
    const target = readTarget(anchor.href, document.URL, event);
    if (!target) return;
    event.preventDefault();
    parent.postMessage({ type: messageType, href: target.href, newTab: target.newTab }, "*");
  };
  document.addEventListener("click", forward, true);
  document.addEventListener("auxclick", forward, true);
}

export const PREVIEW_LINK_BRIDGE_SCRIPT = `<script>(${installPreviewLinkBridge.toString()})(${readPreviewLinkBridgeTarget.toString()}, ${JSON.stringify(
  PREVIEW_LINK_BRIDGE_MESSAGE
)});</script>`;

// The bridge is appended at the end, so the document mode does not change, and
// only to an HTML file whose preview address asks for it.
export function shouldAddPreviewLinkBridge(searchParams, contentType) {
  return (
    searchParams.get(PREVIEW_LINK_BRIDGE_PARAM) === "links" &&
    /^text\/html\b/i.test(String(contentType || ""))
  );
}
