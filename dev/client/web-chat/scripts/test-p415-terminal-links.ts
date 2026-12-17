import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { computeTerminalLinks, isOpenableUrl, linkAtCell, oscLinkAtCell, terminalLinkAtCell } from '../src/oysterun/surfaces/terminal/terminalLinks';

// P415: the in-terminal URL rule on a real xterm.js buffer (@xterm/headless 6.0.0, the
// same buffer code as the page). Cases: the 16 design cases, then the research extras.
const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const { Unicode11Addon } = require('@xterm/addon-unicode11');

type HeadlessTerminal = {
  buffer: { active: Parameters<typeof computeTerminalLinks>[0] };
  write(data: string, callback: () => void): void;
  loadAddon(addon: unknown): void;
  unicode: { activeVersion: string };
};

async function terminal(cols: number, input: string): Promise<HeadlessTerminal> {
  const term: HeadlessTerminal = new Terminal({ cols, rows: 30, allowProposedApi: true, scrollback: 100 });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  await new Promise<void>((resolve) => term.write(input, resolve));
  return term;
}

const CLAUDE =
  'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile&state=Zx9QpL';
const chunk = (value: string, size: number) => value.match(new RegExp(`.{1,${size}}`, 'g')) as string[];
const box = (inner: number, rows: string[]) =>
  [
    `╭${'─'.repeat(inner + 2)}╮`,
    ...rows.map((row) => `│ ${row.padEnd(inner)} │`),
    `╰${'─'.repeat(inner + 2)}╯`,
  ].join('\r\n');

const cases: [string, number, string, string[]][] = [
  ['Owner example: URL then next row "2. Enter the code"', 80, '1. Open https://chatgpt.com/device\r\n2. Enter the code ABCD-1234', ['https://chatgpt.com/device']],
  [
    'Codex device-auth layout (URL, blank row, step 2)',
    80,
    'Follow these steps to sign in with ChatGPT using device code authorization:\r\n\r\n1. Open this link in your browser and sign in to your account\r\n   https://auth.openai.com/codex/device\r\n\r\n2. Enter this one-time code (expires in 15 minutes)\r\n   ABCD-EFGH',
    ['https://auth.openai.com/codex/device'],
  ],
  ['URL then shell prompt on the next row', 80, 'Open https://example.com/cb?state=Zx9Qw\r\nexample@host agents %', ['https://example.com/cb?state=Zx9Qw']],
  ['Claude login URL cut by the program into rows that fill 80 columns', 80, `${chunk(CLAUDE, 80).join('\r\n')}\r\n\r\nPaste code here if prompted >`, [CLAUDE]],
  ['Same URL soft-wrapped by the terminal', 80, `${CLAUDE}\r\n`, [CLAUDE]],
  [
    'Same URL cut at the inner edge of a │ box (TUI)',
    80,
    box(60, ["Browser didn't open? Use the url below to sign in:", '', ...chunk(CLAUDE, 60), '', 'Paste code here if prompted >']),
    [CLAUDE],
  ],
  ['Short URL in a box, next box row is text', 80, box(60, ['Open https://chatgpt.com/device', '2. Enter the code ABCD-1234']), ['https://chatgpt.com/device']],
  ['URL that reaches the right edge, next row "2. Enter…"', 40, 'Open now: https://chatgpt.com/device/abc\r\n2. Enter the code', ['https://chatgpt.com/device/abc']],
  ['Edge-filled URL, then a blank row', 40, 'Open now: https://chatgpt.com/device/abc\r\n\r\nworld', ['https://chatgpt.com/device/abc']],
  ['Edge-filled URL continued with 2-space indentation', 40, 'Go: https://example.com/a/very/long/path\r\n  /more/segments?x=1\r\n', ['https://example.com/a/very/long/path/more/segments?x=1']],
  ['Trailing period is not part of the URL', 80, 'Visit https://oysterun.com/docs.', ['https://oysterun.com/docs']],
  ["Parentheses: keep the URL's own pair, drop the sentence's )", 80, '(see https://en.wikipedia.org/wiki/Foo_(bar))', ['https://en.wikipedia.org/wiki/Foo_(bar)']],
  ['Chinese text before the URL (wide characters)', 80, '請開啟 https://chatgpt.com/device 繼續', ['https://chatgpt.com/device']],
  ['OSC 8 hyperlink with other text: opened by xterm.js, not re-detected', 80, '\x1b]8;;https://example.com/osc\x1b\\click here\x1b]8;;\x1b\\', []],
  ['Two URLs on one row', 80, 'a https://a.example/x b https://b.example/y', ['https://a.example/x', 'https://b.example/y']],
  // Research extras.
  ['OSC 8 whose visible text is a URL: only xterm.js opens it (no duplicate)', 80, '\x1b]8;;https://example.com/target\x1b\\https://example.com/shown\x1b]8;;\x1b\\ done', []],
  ['Borderless panel: a URL cut short of the edge is not joined', 80, `  ${chunk(CLAUDE, 60).join('\r\n  ')}`, [chunk(CLAUDE, 60)[0]]],
  ['A URL inside a query is part of the first URL', 80, 'go https://a.example/r?next=https://b.example/x', ['https://a.example/r?next=https://b.example/x']],
  ['Non-http schemes are not links', 80, 'javascript:alert(1) file:///etc/passwd ftp://x.example', []],
];

let pass = 0;
for (const [name, cols, input, expected] of cases) {
  const term = await terminal(cols, input);
  const buffer = term.buffer.active;
  const got = computeTerminalLinks(buffer, cols, 0, buffer.length).map((link) => link.url);
  assert.deepEqual(got, expected, name);
  pass += 1;
}

// Case 16: wide-character cell positions (3 Chinese characters = 6 cells + a space).
{
  const term = await terminal(80, '請開啟 https://chatgpt.com/device 繼續');
  const [link] = computeTerminalLinks(term.buffer.active, 80, 0, 5);
  assert.deepEqual(link.segments, [{ y: 0, x1: 7, x2: 7 + 'https://chatgpt.com/device'.length - 1 }]);
  pass += 1;
}

// Every segment of the boxed URL opens the full URL (tap / click on the middle row).
{
  const term = await terminal(80, box(60, ['Use the url below:', '', ...chunk(CLAUDE, 60), '', 'Paste code >']));
  const buffer = term.buffer.active;
  for (let row = 3; row < 3 + chunk(CLAUDE, 60).length; row += 1) {
    assert.equal(linkAtCell(buffer, 80, 10, row), CLAUDE, `box row ${row}`);
  }
  assert.equal(linkAtCell(buffer, 80, 0, 4), null, 'the border glyph is not part of the link');
  pass += 1;
}

// The VS Code-style rule (soft wraps only) gets the first part of the boxed / hard-cut URLs.
{
  const term = await terminal(80, `${chunk(CLAUDE, 80).join('\r\n')}\r\n`);
  const buffer = term.buffer.active;
  const wrappedOnly = computeTerminalLinks(buffer, 80, 0, buffer.length, { hardNewlines: false });
  assert.equal(wrappedOnly[0].url, chunk(CLAUDE, 80)[0]);
  pass += 1;
}

// Phone taps on OSC 8 hyperlinks (Claude Code prints its login URL this way, re-opening the same link
// with an id on every row of a box): any row opens the full target; borders and javascript: do not.
{
  const longUrl = `${CLAUDE}&extra=${'x'.repeat(120)}`;
  const parts = chunk(longUrl, 40);
  const rows = parts.map((part) => `│ \x1b]8;id=claude1;${longUrl}\x1b\\${part}\x1b]8;;\x1b\\ │`);
  const term = await terminal(80, [...rows, '\x1b]8;;javascript:alert(1)\x1b\\click\x1b]8;;\x1b\\'].join('\r\n'));
  const lookup = (id: number) => (term as unknown as { _core: { _oscLinkService: { getLinkData(id: number): { uri: string } | undefined } } })._core._oscLinkService.getLinkData(id);
  const buffer = term.buffer.active;
  for (let row = 0; row < parts.length; row += 1) {
    assert.equal(oscLinkAtCell(buffer, 5, row, lookup), longUrl, `OSC 8 row ${row}`);
  }
  assert.equal(oscLinkAtCell(buffer, 0, 2, lookup), null, 'box border is not part of the OSC 8 link');
  assert.equal(oscLinkAtCell(buffer, 1, parts.length, lookup), null, 'javascript: OSC 8 target is not opened');
  assert.equal(computeTerminalLinks(buffer, 80, 0, buffer.length).length, 0, 'the plain-text rule leaves OSC 8 cells to OSC 8');
  pass += 1;
}

// Long press on a URL (P415 P2 Part B): the whole URL is selected on every row, without box borders, and
// the URL is the same one a tap opens.
{
  const rows = chunk(CLAUDE, 60);
  const term = await terminal(80, box(60, ['Use the url below:', '', ...rows, '', 'Paste code >']));
  const buffer = term.buffer.active;
  const none = () => undefined;
  for (let row = 3; row < 3 + rows.length; row += 1) {
    const link = terminalLinkAtCell(buffer, 80, 10, row, none);
    assert(link, `plain box row ${row}`);
    assert.equal(link.url, CLAUDE);
    assert.equal(link.url, linkAtCell(buffer, 80, 10, row), 'long press and tap use the same URL');
    assert.deepEqual(
      link.segments,
      rows.map((part, index) => ({ y: 3 + index, x1: 2, x2: 2 + part.length - 1 })),
      'only URL cells on each row (no │ or padding)'
    );
  }
  assert.equal(terminalLinkAtCell(buffer, 80, 0, 4, none), null, 'border');
  assert.equal(terminalLinkAtCell(buffer, 80, 5, 1, none), null, 'text row');
  pass += 1;
}
{
  const longUrl = `${CLAUDE}&extra=${'x'.repeat(120)}`;
  const parts = chunk(longUrl, 40);
  const rows = parts.map((part) => `│ \x1b]8;id=claude1;${longUrl}\x1b\\${part}\x1b]8;;\x1b\\ │`);
  const term = await terminal(80, ['header', ...rows, 'Paste code >'].join('\r\n'));
  const lookup = (id: number) => (term as unknown as { _core: { _oscLinkService: { getLinkData(id: number): { uri: string } | undefined } } })._core._oscLinkService.getLinkData(id);
  const buffer = term.buffer.active;
  const middle = 1 + Math.floor(parts.length / 2);
  const link = terminalLinkAtCell(buffer, 80, 5, middle, lookup);
  assert(link);
  assert.equal(link.url, longUrl);
  assert.equal(link.url, oscLinkAtCell(buffer, 5, middle, lookup), 'long press and tap use the same OSC 8 URL');
  assert.deepEqual(link.segments, parts.map((part, index) => ({ y: 1 + index, x1: 2, x2: 2 + part.length - 1 })));
  assert.equal(terminalLinkAtCell(buffer, 80, 0, middle, lookup), null, 'OSC 8 box border');
  pass += 1;
}

assert.equal(isOpenableUrl('javascript:alert(1)'), false);
assert.equal(isOpenableUrl('https://example.com'), true);
console.log(`P415 terminal link rule: ${pass} checks pass`);
