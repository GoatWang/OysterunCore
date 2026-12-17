// P588: search in a PDF's text layer. Each page's text is a list of text items (one per drawn text run); a match is
// found inside one item, as the browser's own find bar does for pdf.js pages.

export type PdfMatch = { page: number; item: number; start: number; end: number };

export function findPdfMatches(
  pages: ReadonlyArray<ReadonlyArray<string>>,
  query: string,
  caseSensitive: boolean
): PdfMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  const matches: PdfMatch[] = [];
  pages.forEach((items, pageIndex) => {
    items.forEach((text, item) => {
      const source = caseSensitive ? text : text.toLocaleLowerCase();
      let cursor = 0;
      while (cursor <= source.length - needle.length) {
        const start = source.indexOf(needle, cursor);
        if (start === -1) break;
        matches.push({ page: pageIndex + 1, item, start, end: start + needle.length });
        cursor = start + needle.length;
      }
    });
  });
  return matches;
}

/** Parse the page box: a whole number inside 1..total, else null (the box then shows the current page again). */
export function parsePdfPageInput(value: string, total: number): number | null {
  if (!/^\s*\d+\s*$/.test(value)) return null;
  const page = Number(value);
  return page >= 1 && page <= total ? page : null;
}
