// P350: the in-app browser shows a site in an iframe of the App's own document. iOS (WKWebView and Safari) takes
// pinch zoom from the top-level viewport, which the App fixes with maximum-scale=1.0 (index.html). While the
// browser surface is open it uses the same viewport without that limit; leaving restores the App's exact value,
// so Chat and every other screen keep their fixed viewport.

export function zoomableOysterunViewportContent(content: string): string {
  return content
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && !/^(maximum-scale|user-scalable)\s*=/i.test(part))
    .join(', ');
}

/** Allow page zoom; returns the restore for the surface's cleanup. The meta element is replaced (not edited in
 * place) both ways: WebKit re-reads a newly inserted viewport meta on every entry path. */
export function allowOysterunBrowserPageZoom(doc: Document = document): () => void {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) throw new Error('The App viewport meta is missing.');
  const zoomable = meta.cloneNode(false) as HTMLMetaElement;
  zoomable.setAttribute(
    'content',
    zoomableOysterunViewportContent(meta.getAttribute('content') ?? '')
  );
  meta.replaceWith(zoomable);
  return () => {
    zoomable.replaceWith(meta);
  };
}
