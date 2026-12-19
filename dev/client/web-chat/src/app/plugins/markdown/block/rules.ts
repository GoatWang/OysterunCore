import { BlockMDRule } from './type';

const HEADING_REG_1 = /^(#{1,6}) +(.+)\n?/m;
export const HeadingRule: BlockMDRule = {
  match: (text) => text.match(HEADING_REG_1),
  html: (match, parseInline) => {
    const [, g1, g2] = match;
    const level = g1.length;
    return `<h${level} data-md="${g1}">${parseInline ? parseInline(g2) : g2}</h${level}>`;
  },
};

const CODEBLOCK_MD_1 = '```';
const CODEBLOCK_REG_1 = /^( {0,3})`{3}(\S*)[^\S\n]*\n((?:.*\n)+?)^ {0,3}`{3} *(?!.)\n?/m;
const stripCodeBlockFenceIndent = (body: string, fenceIndentLength: number): string => {
  if (fenceIndentLength <= 0) return body;
  return body.replace(new RegExp(`^ {0,${fenceIndentLength}}`, 'gm'), '');
};
const renderCodeBlock = (info: string, body: string): string => {
  // use last identifier after dot, e.g. for "example.json" gets us "json" as language code.
  const langCode = info ? info.substring(info.lastIndexOf('.') + 1) : null;
  const filename = info !== langCode ? info : null;
  const classNameAtt = langCode ? ` class="language-${langCode}"` : '';
  const filenameAtt = filename ? ` data-label="${filename}"` : '';
  return `<pre data-md="${CODEBLOCK_MD_1}"><code${classNameAtt}${filenameAtt}>${body}</code></pre>`;
};
export const CodeBlockRule: BlockMDRule = {
  match: (text) => text.match(CODEBLOCK_REG_1),
  html: (match) => {
    const [, fenceIndent = '', g1, g2] = match;
    return renderCodeBlock(g1, stripCodeBlockFenceIndent(g2, fenceIndent.length));
  },
};

const BLOCKQUOTE_MD_1 = '>';
const QUOTE_LINE_PREFIX = /^> */;
const BLOCKQUOTE_TRAILING_NEWLINE = /\n$/;
const BLOCKQUOTE_REG_1 = /(^>.*\n?)+/m;
export const BlockQuoteRule: BlockMDRule = {
  match: (text) => text.match(BLOCKQUOTE_REG_1),
  html: (match, parseInline) => {
    const [blockquoteText] = match;

    const lines = blockquoteText
      .replace(BLOCKQUOTE_TRAILING_NEWLINE, '')
      .split('\n')
      .map((lineText) => {
        const line = lineText.replace(QUOTE_LINE_PREFIX, '');
        if (parseInline) return `${parseInline(line)}<br/>`;
        return `${line}<br/>`;
      })
      .join('');
    return `<blockquote data-md="${BLOCKQUOTE_MD_1}">${lines}</blockquote>`;
  },
};

const TABLE_MD_1 = '|';
export const TABLE_SOURCE_ATTRIBUTE = 'data-oysterun-md';
const TABLE_SOURCE_TAG_REG = /<[^>]*>/g;
const TABLE_MIN_DELIMITER_LENGTH = 3;
const TABLE_DELIMITER_CELL_REG = /^:?-{3,}:?$/;

const splitTableRow = (lineText: string): string[] => {
  const trimmedLine = lineText.trim();
  const withoutLeadingPipe = trimmedLine.startsWith('|') ? trimmedLine.slice(1) : trimmedLine;
  const withoutOuterPipes = withoutLeadingPipe.endsWith('|')
    ? withoutLeadingPipe.slice(0, -1)
    : withoutLeadingPipe;
  return withoutOuterPipes.split('|').map((cell) => cell.trim());
};

const isTableContentLine = (lineText: string): boolean => lineText.trim().includes('|');

const isTableDelimiterLine = (lineText: string): boolean => {
  const cells = splitTableRow(lineText);
  return (
    cells.length >= 2 &&
    cells.every((cell) => {
      const normalizedCell = cell.replace(/\s+/g, '');
      return (
        normalizedCell.length >= TABLE_MIN_DELIMITER_LENGTH &&
        TABLE_DELIMITER_CELL_REG.test(normalizedCell)
      );
    })
  );
};

const findTableLineRange = (
  lines: string[],
  startIndex = 0
): { start: number; end: number } | null => {
  for (let index = startIndex; index < lines.length - 1; index += 1) {
    const headerLine = lines[index];
    const delimiterLine = lines[index + 1];

    if (isTableContentLine(headerLine) && isTableDelimiterLine(delimiterLine)) {
      const headerCells = splitTableRow(headerLine);
      const delimiterCells = splitTableRow(delimiterLine);
      if (headerCells.length === delimiterCells.length) {
        let endIndex = index + 2;
        while (endIndex < lines.length && isTableContentLine(lines[endIndex])) {
          endIndex += 1;
        }
        return { start: index, end: endIndex };
      }
    }
  }

  return null;
};

const findTableMatch = (text: string): RegExpMatchArray | null => {
  const lines = text.split('\n');
  const range = findTableLineRange(lines);
  if (!range) return null;

  let offset = 0;
  for (let index = 0; index < range.start; index += 1) {
    offset += lines[index].length + 1;
  }

  const tableText = lines.slice(range.start, range.end).join('\n');
  const match = [tableText] as RegExpMatchArray;
  match.index = offset;
  match.input = text;
  return match;
};

const normalizeTableRowCells = (lineText: string, columnCount: number): string[] => {
  const cells = splitTableRow(lineText).slice(0, columnCount);
  while (cells.length < columnCount) {
    cells.push('');
  }
  return cells;
};

const renderTableCell = (
  tagName: 'td' | 'th',
  cellText: string,
  parseInline?: (txt: string) => string
): string => {
  const content = parseInline ? parseInline(cellText) : cellText;
  return `<${tagName}>${content}</${tagName}>`;
};

export const TableRule: BlockMDRule = {
  match: findTableMatch,
  html: (match, parseInline) => {
    const [tableText] = match;
    const [headerLine, , ...bodyLines] = tableText.split('\n');
    const columnCount = splitTableRow(headerLine).length;
    const headerCells = normalizeTableRowCells(headerLine, columnCount)
      .map((cell) => renderTableCell('th', cell, parseInline))
      .join('');
    const bodyRows = bodyLines
      .map((lineText) => {
        const cells = normalizeTableRowCells(lineText, columnCount)
          .map((cell) => renderTableCell('td', cell, parseInline))
          .join('');
        return `<tr>${cells}</tr>`;
      })
      .join('');

    // P355: the table's own Markdown lines travel with it for "copy as Markdown". The text was escaped by
    // sanitizeText before parsing; tags a composer inserted (mentions, emoticons) are dropped from the copy, and
    // quotes are escaped so the value stays one attribute.
    const source = tableText.replace(TABLE_SOURCE_TAG_REG, '').replace(/"/g, '&quot;');
    return `<table data-md="${TABLE_MD_1}" ${TABLE_SOURCE_ATTRIBUTE}="${source}"><thead><tr>${headerCells}</tr></thead>${
      bodyRows ? `<tbody>${bodyRows}</tbody>` : ''
    }</table>`;
  },
};

// P355: `-` and `*` items are bullet lists (<ul>), `1.` (and the single-letter `a.` / `i.` forms) numbered lists
// (<ol>). An item indented more than the previous one (2 or 4 spaces) starts a sub-list under it, and a later item
// at the outer indent continues the outer list, so its numbering carries on. An indented line that is not an item
// continues the previous item's text; a blank line keeps the list when indented content or a same-kind item follows.
const ORDERED_LIST_MD_1 = '-';
const O_LIST_TYPE = /^([aAiI])\./;
const LIST_ITEM_REG = /^( *)([-*]|\d{1,9}\.|[a-zA-Z]\.) +(\S.*)$/;
const LIST_CONTINUATION_REG = /^( +)(\S.*)$/;
const LIST_BLANK_REG = /^[^\S\n]*$/;
const LIST_INDENTED_CONTENT_REG = /^ {2,}\S/;
const BULLET_MARKER_REG = /^[-*]$/;

type ListPart =
  | { kind: 'text'; lines: string[] }
  | { kind: 'list'; list: MarkdownList }
  | { kind: 'code'; info: string; lines: string[] };
// R1109 list-code: a fence that opens an item (`1. ```js`) or a line in it (`   ````).
// Exactly three backticks, as the top-level CodeBlockRule (no ```` fences).
const LIST_FENCE_OPEN_REG = /^`{3}(?!`)(\S*)[^\S\n]*$/;
const LIST_FENCE_CLOSE_REG = /^ {0,3}`{3} *$/;
const stripListCodeIndent = (lineText: string, indent: number): string =>
  lineText.replace(new RegExp(`^ {0,${indent}}`), '');
type ListItem = { parts: ListPart[] };
type MarkdownList = { indent: number; marker: string; ordered: boolean; items: ListItem[] };

const isBlankContinuingListLine = (
  lineText: string,
  rootIndent: number,
  rootMarker: string,
  rootOrdered: boolean
): boolean => {
  if (LIST_INDENTED_CONTENT_REG.test(lineText)) return true;
  const itemMatch = lineText.match(LIST_ITEM_REG);
  if (!itemMatch) return false;
  const indent = itemMatch[1].length;
  const marker = itemMatch[2];
  const ordered = !BULLET_MARKER_REG.test(marker);
  if (indent < rootIndent) return false;
  if (ordered !== rootOrdered) return false;
  if (!ordered && marker !== rootMarker) return false;
  return true;
};

const findListMatch = (text: string): RegExpMatchArray | null => {
  const lines = text.split('\n');
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const startMatch = lines[index].match(LIST_ITEM_REG);
    if (startMatch && startMatch[1].length <= 3) {
      const rootIndent = startMatch[1].length;
      const rootMarker = startMatch[2];
      const rootOrdered = !BULLET_MARKER_REG.test(rootMarker);
      let endIndex = index + 1;
      while (endIndex < lines.length) {
        const lineText = lines[endIndex];
        if (LIST_ITEM_REG.test(lineText) || LIST_CONTINUATION_REG.test(lineText)) {
          endIndex += 1;
        } else if (LIST_BLANK_REG.test(lineText)) {
          let next = endIndex + 1;
          while (next < lines.length && LIST_BLANK_REG.test(lines[next])) next += 1;
          if (
            next < lines.length &&
            isBlankContinuingListLine(lines[next], rootIndent, rootMarker, rootOrdered)
          ) {
            endIndex = next;
          } else {
            break;
          }
        } else {
          break;
        }
      }
      const consumesNewline = endIndex < lines.length;
      const listText = lines.slice(index, endIndex).join('\n') + (consumesNewline ? '\n' : '');
      const match = [listText] as RegExpMatchArray;
      match.index = offset;
      match.input = text;
      return match;
    }
    offset += lines[index].length + 1;
  }
  return null;
};

const buildLists = (listText: string): MarkdownList[] => {
  const roots: MarkdownList[] = [];
  const stack: MarkdownList[] = [];
  let pendingBlank = false;
  const newList = (indent: number, marker: string): MarkdownList => ({
    indent,
    marker,
    ordered: !BULLET_MARKER_REG.test(marker),
    items: [],
  });
  const lastItem = (list: MarkdownList): ListItem => list.items[list.items.length - 1];
  // An open fence inside an item: every line until its closing fence is code, verbatim. A new list item
  // indented below the code (`2. …` at the list's own indent) ends the item, and so an unclosed fence.
  let openCode: { lines: string[]; indent: number } | undefined;

  listText
    .replace(/\n$/, '')
    .split('\n')
    .forEach((lineText) => {
      const endsOpenCode = openCode && (lineText.match(LIST_ITEM_REG)?.[1].length ?? Infinity) < openCode.indent;
      if (endsOpenCode) openCode = undefined;
      if (openCode) {
        const codeLine = stripListCodeIndent(lineText, openCode.indent);
        if (LIST_FENCE_CLOSE_REG.test(codeLine)) openCode = undefined;
        else openCode.lines.push(codeLine);
        pendingBlank = false;
        return;
      }
      if (LIST_BLANK_REG.test(lineText)) {
        pendingBlank = true;
        return;
      }
      const itemMatch = lineText.match(LIST_ITEM_REG);
      if (itemMatch) {
        const [, spaces, marker, content] = itemMatch;
        const indent = spaces.length;
        const ordered = !BULLET_MARKER_REG.test(marker);
        while (stack.length > 1 && indent < stack[stack.length - 1].indent) stack.pop();
        let top = stack[stack.length - 1];
        if (!top) {
          top = newList(indent, marker);
          roots.push(top);
          stack.push(top);
        } else if (indent > top.indent) {
          const child = newList(indent, marker);
          lastItem(top).parts.push({ kind: 'list', list: child });
          stack.push(child);
          top = child;
        } else if (top.ordered !== ordered) {
          const sibling = newList(indent, marker);
          if (stack.length === 1) {
            roots.push(sibling);
            stack[0] = sibling;
          } else {
            lastItem(stack[stack.length - 2]).parts.push({ kind: 'list', list: sibling });
            stack[stack.length - 1] = sibling;
          }
          top = sibling;
        }
        const itemFence = content.match(LIST_FENCE_OPEN_REG);
        if (itemFence) {
          const code = { kind: 'code' as const, info: itemFence[1], lines: [] as string[] };
          top.items.push({ parts: [code] });
          openCode = { lines: code.lines, indent: lineText.length - content.length };
        } else {
          top.items.push({ parts: [{ kind: 'text', lines: [content] }] });
        }
        pendingBlank = false;
        return;
      }
      const [, spaces, content] = lineText.match(LIST_CONTINUATION_REG) ?? ['', '', lineText];
      while (stack.length > 1 && spaces.length <= stack[stack.length - 1].indent) stack.pop();
      const item = lastItem(stack[stack.length - 1]);
      const lastPart = item.parts[item.parts.length - 1];
      const continuationFence = content.match(LIST_FENCE_OPEN_REG);
      if (continuationFence) {
        const code = { kind: 'code' as const, info: continuationFence[1], lines: [] as string[] };
        item.parts.push(code);
        openCode = { lines: code.lines, indent: spaces.length };
      } else if (!pendingBlank && lastPart.kind === 'text') lastPart.lines.push(content);
      else item.parts.push({ kind: 'text', lines: [content] });
      pendingBlank = false;
    });
  return roots;
};

const renderListParagraph = (lines: string[], parseInline?: (txt: string) => string): string => {
  const rendered = lines.map((line) => (parseInline ? parseInline(line) : line));
  return `<p>${rendered.join('<br/>')}</p>`;
};

// P842: render valid Markdown tables inside a list item's non-code text parts via TableRule,
// preserving surrounding paragraphs/inline formatting and P355 copy-as-Markdown metadata.
const renderListTextLines = (lines: string[], parseInline?: (txt: string) => string): string => {
  if (!lines.some((line) => line.includes('|'))) {
    return renderListParagraph(lines, parseInline);
  }
  const htmlParts: string[] = [];
  let cursor = 0;
  while (cursor < lines.length) {
    const range = findTableLineRange(lines, cursor);
    if (!range) {
      htmlParts.push(renderListParagraph(lines.slice(cursor), parseInline));
      break;
    }
    if (range.start > cursor) {
      htmlParts.push(renderListParagraph(lines.slice(cursor, range.start), parseInline));
    }
    const tableText = lines.slice(range.start, range.end).join('\n');
    const tableMatch = [tableText] as RegExpMatchArray;
    htmlParts.push(TableRule.html(tableMatch, parseInline));
    cursor = range.end;
  }
  return htmlParts.join('');
};

const renderList = (list: MarkdownList, parseInline?: (txt: string) => string): string => {
  const items = list.items
    .map((item) => {
      const parts = item.parts
        .map((part) => {
          if (part.kind === 'list') return renderList(part.list, parseInline);
          if (part.kind === 'code') {
            return renderCodeBlock(part.info, part.lines.map((line) => `${line}\n`).join(''));
          }
          return renderListTextLines(part.lines, parseInline);
        })
        .join('');
      return `<li>${parts}</li>`;
    })
    .join('');
  if (!list.ordered) return `<ul data-md="${list.marker}">${items}</ul>`;
  const [, listStart] = list.marker.match(/^(\d+)\./) ?? [];
  const [, listType] = list.marker.match(O_LIST_TYPE) ?? [];
  const dataMdAtt = `data-md="${listType || listStart || ORDERED_LIST_MD_1}"`;
  const startAtt = listStart ? ` start="${listStart}"` : '';
  const typeAtt = listType ? ` type="${listType}"` : '';
  return `<ol ${dataMdAtt}${startAtt}${typeAtt}>${items}</ol>`;
};

export const ListRule: BlockMDRule = {
  match: findListMatch,
  html: (match, parseInline) =>
    buildLists(match[0])
      .map((list) => renderList(list, parseInline))
      .join(''),
};

// R1109 list-code: the first list in which an item line or a line inside an item
// opens a fenced code block, unless that list starts inside an open top-level
// fence. It runs before CodeBlockRule, which would otherwise pair an item's
// indented closing fence with the next item's fence. Text without such a list
// never matches, so it is parsed exactly as before.
const listOpensFence = (listText: string): boolean =>
  listText.split('\n').some((lineText) => {
    const item = lineText.match(LIST_ITEM_REG);
    if (item) return LIST_FENCE_OPEN_REG.test(item[3]);
    const continuation = lineText.match(LIST_CONTINUATION_REG);
    return !!continuation && LIST_FENCE_OPEN_REG.test(continuation[2]);
  });
const findListWithCodeMatch = (text: string): RegExpMatchArray | null => {
  let offset = 0;
  while (offset < text.length) {
    const rest = text.slice(offset);
    const match = findListMatch(rest);
    if (!match || match.index === undefined) return null;
    const start = offset + match.index;
    const topLevelFences = text
      .slice(0, start)
      .split('\n')
      .filter((lineText) => /^ {0,3}`{3}/.test(lineText)).length;
    if (topLevelFences % 2 === 1) return null;
    if (listOpensFence(match[0])) {
      const found = [match[0]] as RegExpMatchArray;
      found.index = start;
      found.input = text;
      return found;
    }
    offset = start + Math.max(match[0].length, 1);
  }
  return null;
};
export const ListCodeRule: BlockMDRule = {
  match: findListWithCodeMatch,
  html: ListRule.html,
};

const listPartsHaveTable = (lists: MarkdownList[]): boolean =>
  lists.some((list) =>
    list.items.some((item) =>
      item.parts.some(
        (part) =>
          (part.kind === 'text' && findTableLineRange(part.lines) !== null) ||
          (part.kind === 'list' && listPartsHaveTable([part.list]))
      )
    )
  );

// P842 list-table: the first list whose non-code item text contains a valid
// Markdown table. It runs after CodeBlockRule and before TableRule so an
// indented table inside a list stays inside its <li> without breaking list
// numbering, while top-level tables and tables inside code fences stay untouched.
const findListWithTableMatch = (text: string): RegExpMatchArray | null => {
  if (!text.includes('|')) return null;
  let offset = 0;
  while (offset < text.length) {
    const rest = text.slice(offset);
    const match = findListMatch(rest);
    if (!match || match.index === undefined) return null;
    const start = offset + match.index;
    if (match[0].includes('|') && listPartsHaveTable(buildLists(match[0]))) {
      const found = [match[0]] as RegExpMatchArray;
      found.index = start;
      found.input = text;
      return found;
    }
    offset = start + Math.max(match[0].length, 1);
  }
  return null;
};

export const ListTableRule: BlockMDRule = {
  match: findListWithTableMatch,
  html: ListRule.html,
};

export const UN_ESC_BLOCK_SEQ = /^\\*(#{1,6} +| {0,3}```|>|\||(-|[\da-zA-Z]\.) +|\* +)/;
export const ESC_BLOCK_SEQ = /^\\(\\*(#{1,6} +| {0,3}```|>|\||(-|[\da-zA-Z]\.) +|\* +))/;
