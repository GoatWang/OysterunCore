// P415 in-terminal URL rule. Order:
//  1. OSC 8 hyperlinks are opened by xterm.js itself (linkHandler); their cells are skipped here.
//  2. Rows that xterm.js soft-wrapped (isWrapped) are one line.
//  3. After a hard newline a URL continues on the next row only when its segment reaches the right
//     edge (the last column, or the inner edge of a box border that the next row repeats), the next
//     row starts with URL characters after at most a small indentation, and nothing else follows
//     that continuation on its row. Blank rows, spaces and border glyphs end a URL.
//  4. Trailing sentence punctuation is trimmed; closing brackets stay only when paired.
//  5. Positions are cells, so wide characters keep the click range right.
//  6. Every segment is its own clickable range and opens the full URL.

type BufferCell = {
  getChars(): string;
  getWidth(): number;
};
type BufferLine = {
  readonly isWrapped: boolean;
  getCell(x: number): BufferCell | undefined;
};
export type LinkBuffer = {
  readonly length: number;
  getLine(y: number): BufferLine | undefined;
};

export type LinkSegment = { y: number; x1: number; x2: number };
export type TerminalLink = { url: string; segments: LinkSegment[] };

type Cell = { ch: string; x: number; w: number; y: number; osc: boolean };
type Row = { y: number; wrapped: boolean; cells: Cell[] };

const BORDERS = new Set(['│', '┃', '║', '╎', '┆', '┊', '╏', '|', '▏', '▕']);
const URL_START = /https?:\/\//g;
const URL_CHAR = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]$/;
const MAX_URL_LENGTH = 2048;
const MAX_PLAIN_INDENT = 8;
const MAX_BOX_INDENT = 4;
// Rows scanned around the hovered or tapped row to find URLs that cross it.
export const LINK_SCAN_RADIUS = 30;

// xterm.js 6.0.0 marks OSC 8 cells with an internal link id (pinned version).
const isOscLinkCell = (cell: BufferCell): boolean =>
  ((cell as { extended?: { urlId?: number } }).extended?.urlId ?? 0) > 0;

function readRow(line: BufferLine | undefined, y: number, cols: number): Row {
  const cells: Cell[] = [];
  if (line) {
    for (let x = 0; x < cols; x += 1) {
      const cell = line.getCell(x);
      if (!cell) break;
      const width = cell.getWidth();
      if (width === 0) continue; // second half of a wide character
      cells.push({ ch: cell.getChars() || ' ', x, w: width, y, osc: isOscLinkCell(cell) });
    }
  }
  return { y, wrapped: Boolean(line?.isWrapped), cells };
}

const isUrlCell = (cell: Cell | undefined): boolean =>
  Boolean(cell && !cell.osc && cell.ch.length === 1 && URL_CHAR.test(cell.ch) && !BORDERS.has(cell.ch));

function rightBorder(cells: Cell[]): number {
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    if (cells[index].ch === ' ') continue;
    return BORDERS.has(cells[index].ch) ? cells[index].x : -1;
  }
  return -1;
}

function leftBorder(cells: Cell[]): number {
  for (const cell of cells) {
    if (cell.ch === ' ') continue;
    return BORDERS.has(cell.ch) ? cell.x : -1;
  }
  return -1;
}

export function trimUrl(value: string): string {
  let url = value;
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  for (;;) {
    const last = url[url.length - 1];
    if (/[.,;:!?'"]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (pairs[last] && url.split(pairs[last]).length < url.split(last).length) {
      url = url.slice(0, -1);
      continue;
    }
    return url;
  }
}

function appendSegments(segments: LinkSegment[], cells: Cell[], from: number, to: number) {
  for (let index = from; index <= to; index += 1) {
    const cell = cells[index];
    const last = segments[segments.length - 1];
    if (last && last.y === cell.y && last.x2 + 1 === cell.x) last.x2 = cell.x + cell.w - 1;
    else segments.push({ y: cell.y, x1: cell.x, x2: cell.x + cell.w - 1 });
  }
}

// True when the URL's last cell is the last text before the row's right border (one padding space allowed).
function endsAtInnerEdge(row: Row, endCell: Cell): boolean {
  const border = rightBorder(row.cells);
  if (border < 0) return false;
  const between = row.cells.filter((cell) => cell.x > endCell.x + endCell.w - 1 && cell.x < border);
  return between.length <= 2 && between.every((cell) => cell.ch === ' ');
}

/** URLs in buffer rows [from, to). Segments are 0-based and inclusive. */
export function computeTerminalLinks(
  buffer: LinkBuffer,
  cols: number,
  from: number,
  to: number,
  options: { hardNewlines?: boolean } = {}
): TerminalLink[] {
  const hardNewlines = options.hardNewlines !== false;
  const logical: Row[][] = [];
  for (let y = from; y < to; y += 1) {
    const row = readRow(buffer.getLine(y), y, cols);
    if (row.wrapped && logical.length) logical[logical.length - 1].push(row);
    else logical.push([row]);
  }
  const flatten = (rows: Row[]): Cell[] => rows.flatMap((row) => row.cells);
  const links: TerminalLink[] = [];
  const consumed = new Set<string>();
  for (let lineIndex = 0; lineIndex < logical.length; lineIndex += 1) {
    const cells = flatten(logical[lineIndex]);
    const text = cells.map((cell) => cell.ch).join('');
    const cellAt: number[] = [];
    const textIndexOf: number[] = [];
    cells.forEach((cell, index) => {
      textIndexOf.push(cellAt.length);
      for (let k = 0; k < cell.ch.length; k += 1) cellAt.push(index);
    });
    URL_START.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = URL_START.exec(text))) {
      const start = cellAt[match.index];
      URL_START.lastIndex = match.index + 1;
      const first = cells[start];
      if (first.osc || consumed.has(`${first.y}:${first.x}`)) continue;
      let end = start;
      while (isUrlCell(cells[end + 1])) end += 1;
      // A URL inside this URL's query is part of it, not a second link.
      URL_START.lastIndex = textIndexOf[end] + 1;
      if (cells.slice(start, end + 1).some((cell) => cell.osc)) continue;
      let url = cells.slice(start, end + 1).map((cell) => cell.ch).join('');
      const segments: LinkSegment[] = [];
      appendSegments(segments, cells, start, end);

      let currentLine = lineIndex;
      let lineCells = cells;
      let endIndex = end;
      while (hardNewlines && url.length < MAX_URL_LENGTH) {
        const lastRow = logical[currentLine][logical[currentLine].length - 1];
        const endCell = lineCells[endIndex];
        if (endCell.y !== lastRow.y) break;
        const reachesEdge = endCell.x + endCell.w - 1 >= cols - 1;
        const inBox = !reachesEdge && endsAtInnerEdge(lastRow, endCell);
        if (!reachesEdge && !inBox) break;
        const next = logical[currentLine + 1];
        if (!next) break;
        const nextRow = next[0];
        let startIndex = 0;
        const boxLeft = leftBorder(lastRow.cells);
        if (inBox) {
          // The next row must repeat the same left and right border columns.
          if (
            boxLeft < 0 ||
            rightBorder(nextRow.cells) !== rightBorder(lastRow.cells) ||
            leftBorder(nextRow.cells) !== boxLeft
          )
            break;
          startIndex = nextRow.cells.findIndex((cell) => cell.x === boxLeft) + 1;
        }
        while (startIndex < nextRow.cells.length && nextRow.cells[startIndex].ch === ' ') startIndex += 1;
        if (startIndex >= nextRow.cells.length) break; // blank row
        const indent = nextRow.cells[startIndex].x;
        if (indent > (inBox ? boxLeft + MAX_BOX_INDENT : MAX_PLAIN_INDENT)) break;
        const nextCells = flatten(next);
        const continuation = nextCells.findIndex((cell) => cell.y === nextRow.y && cell.x === indent);
        if (continuation < 0 || !isUrlCell(nextCells[continuation])) break;
        let continuationEnd = continuation;
        while (isUrlCell(nextCells[continuationEnd + 1])) continuationEnd += 1;
        // The continuation must be the last text on its row ("2. Enter the code" is new text).
        const nextRight = rightBorder(nextRow.cells);
        const rest = nextCells
          .slice(continuationEnd + 1)
          .filter((cell) => cell.y === nextCells[continuationEnd].y && !(inBox && cell.x >= nextRight));
        if (rest.some((cell) => cell.ch !== ' ')) break;
        url += nextCells.slice(continuation, continuationEnd + 1).map((cell) => cell.ch).join('');
        for (let index = continuation; index <= continuationEnd; index += 1) {
          consumed.add(`${nextCells[index].y}:${nextCells[index].x}`);
        }
        appendSegments(segments, nextCells, continuation, continuationEnd);
        currentLine += 1;
        lineCells = nextCells;
        endIndex = continuationEnd;
      }

      const trimmed = trimUrl(url);
      let cut = url.length - trimmed.length;
      while (cut > 0 && segments.length) {
        const last = segments[segments.length - 1];
        const take = Math.min(cut, last.x2 - last.x1 + 1);
        last.x2 -= take;
        cut -= take;
        if (last.x2 < last.x1) segments.pop();
      }
      if (/^https?:\/\/[^/]/.test(trimmed)) links.push({ url: trimmed, segments });
    }
  }
  return links;
}

/** The URL whose segment covers buffer cell (x, y), if any. */
export function linkAtCell(buffer: LinkBuffer, cols: number, x: number, y: number): string | null {
  const from = Math.max(0, y - LINK_SCAN_RADIUS);
  const to = Math.min(buffer.length, y + LINK_SCAN_RADIUS);
  for (const link of computeTerminalLinks(buffer, cols, from, to)) {
    if (link.segments.some((segment) => segment.y === y && x >= segment.x1 && x <= segment.x2)) {
      return link.url;
    }
  }
  return null;
}

export const isOpenableUrl = (url: string): boolean => /^https?:\/\//i.test(url);

/** Reads an OSC 8 hyperlink's target by its xterm.js link id. */
export type OscLinkLookup = (urlId: number) => { uri: string } | undefined;

/**
 * The OSC 8 hyperlink target under buffer cell (x, y), if any. Programs such as Claude Code print their
 * login URL this way (each row re-opens the same link), and xterm.js opens it only for mouse clicks,
 * so phone taps look it up here.
 */
export function oscLinkAtCell(buffer: LinkBuffer, x: number, y: number, lookup: OscLinkLookup): string | null {
  const cell = buffer.getLine(y)?.getCell(x);
  if (!cell || !isOscLinkCell(cell)) return null;
  const urlId = (cell as unknown as { extended: { urlId: number } }).extended.urlId;
  const uri = lookup(urlId)?.uri;
  return uri && isOpenableUrl(uri) ? uri : null;
}

/** The OSC 8 target of one cell, or null (also for non-http targets). */
function oscUriOf(cell: BufferCell | undefined, lookup: OscLinkLookup): string | null {
  if (!cell || !isOscLinkCell(cell)) return null;
  const uri = lookup((cell as unknown as { extended: { urlId: number } }).extended.urlId)?.uri;
  return uri && isOpenableUrl(uri) ? uri : null;
}

/** The runs of cells on row y whose OSC 8 target is uri (box borders and spaces outside the link are not part). */
function oscRowSegments(buffer: LinkBuffer, cols: number, y: number, uri: string, lookup: OscLinkLookup): LinkSegment[] {
  const line = buffer.getLine(y);
  const segments: LinkSegment[] = [];
  if (!line) return segments;
  for (let x = 0; x < cols; x += 1) {
    const cell = line.getCell(x);
    if (!cell) break;
    // A wide character's second cell (width 0) belongs to the cell before it.
    if (cell.getWidth() === 0) continue;
    if (oscUriOf(cell, lookup) !== uri) continue;
    const x2 = x + Math.max(1, cell.getWidth()) - 1;
    const last = segments[segments.length - 1];
    if (last && last.x2 === x - 1) last.x2 = x2;
    else segments.push({ y, x1: x, x2 });
  }
  return segments;
}

/**
 * The link under cell (x, y) with its cells on every row: an OSC 8 hyperlink first (its cells on the
 * neighbouring rows that carry the same target), then the plain-text rule. A tap opens `url`; a long
 * press selects `segments` and copies `url`, so both always use the same full URL.
 */
export function terminalLinkAtCell(
  buffer: LinkBuffer,
  cols: number,
  x: number,
  y: number,
  lookup: OscLinkLookup
): TerminalLink | null {
  const uri = oscUriOf(buffer.getLine(y)?.getCell(x), lookup);
  if (uri) {
    const segments = oscRowSegments(buffer, cols, y, uri, lookup);
    for (let row = y - 1; row >= Math.max(0, y - LINK_SCAN_RADIUS); row -= 1) {
      const found = oscRowSegments(buffer, cols, row, uri, lookup);
      if (!found.length) break;
      segments.unshift(...found);
    }
    for (let row = y + 1; row < Math.min(buffer.length, y + LINK_SCAN_RADIUS); row += 1) {
      const found = oscRowSegments(buffer, cols, row, uri, lookup);
      if (!found.length) break;
      segments.push(...found);
    }
    return { url: uri, segments };
  }
  const from = Math.max(0, y - LINK_SCAN_RADIUS);
  const to = Math.min(buffer.length, y + LINK_SCAN_RADIUS);
  for (const link of computeTerminalLinks(buffer, cols, from, to)) {
    if (link.segments.some((segment) => segment.y === y && x >= segment.x1 && x <= segment.x2)) return link;
  }
  return null;
}
