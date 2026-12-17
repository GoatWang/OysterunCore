import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ARROW_FAST_PX,
  ARROW_REST_PX,
  REPEAT_FAST_MS,
  REPEAT_SLOW_MS,
  TERMINAL_KEY_GROUPS,
  InsertTextRecovery,
  TerminalTouchGesture,
  applyCtrl,
  arrowBytes,
  normalizeTypedText,
  type GestureClock,
  type GestureEvent,
} from '../src/oysterun/surfaces/terminal/terminalInput';

// P415: the phone key row, Ctrl, arrow modes, paste encoding and the Termius-style gestures.

// Owner Q3 A order: first view, then ^B PgUp PgDn Home End, then | ~ / - Paste.
assert.deepEqual(
  TERMINAL_KEY_GROUPS.map((group) => group.map((key) => key.label)),
  [
    ['Esc', 'Tab', 'Ctrl', '^C', '↑', '↓', '←', '→'],
    ['^B', 'PgUp', 'PgDn', 'Home', 'End'],
    ['|', '~', '/', '-', 'Paste'],
  ]
);
const bytesOf = (id: string) => {
  const key = TERMINAL_KEY_GROUPS.flat().find((item) => item.id === id);
  assert(key && key.action.kind === 'bytes', id);
  return key.action.bytes;
};
assert.equal(bytesOf('esc'), '\x1b');
assert.equal(bytesOf('tab'), '\t');
assert.equal(bytesOf('ctrl-c'), '\x03');
assert.equal(bytesOf('ctrl-b'), '\x02');
assert.equal(bytesOf('page-up'), '\x1b[5~');
assert.equal(bytesOf('page-down'), '\x1b[6~');
assert.equal(bytesOf('home'), '\x1b[H');
assert.equal(bytesOf('end'), '\x1b[F');
for (const [id, value] of [['pipe', '|'], ['tilde', '~'], ['slash', '/'], ['dash', '-']]) assert.equal(bytesOf(id), value);

// Arrows follow the program's cursor-key mode (shell vs vim/top/less).
assert.equal(arrowBytes('up', false), '\x1b[A');
assert.equal(arrowBytes('down', false), '\x1b[B');
assert.equal(arrowBytes('right', true), '\x1bOC');
assert.equal(arrowBytes('left', true), '\x1bOD');

// Ctrl + the keyboard's own letters: ^C ^D ^L ^R ^Z, case-insensitive; Ctrl+Space is NUL.
assert.equal(applyCtrl('c'), '\x03');
assert.equal(applyCtrl('C'), '\x03');
assert.equal(applyCtrl('d'), '\x04');
assert.equal(applyCtrl('l'), '\x0c');
assert.equal(applyCtrl('r'), '\x12');
assert.equal(applyCtrl('z'), '\x1a');
assert.equal(applyCtrl('['), '\x1b');
assert.equal(applyCtrl(' '), '\x00');
assert.equal(applyCtrl('你'), null);
assert.equal(applyCtrl('ab'), null);

// iOS full-width punctuation: keydown + insertText that xterm.js did not send is recovered once;
// text xterm.js already sent (ASCII keypress, or input without keydown) is not sent twice.
{
  let clock = 0;
  const recovery = new InsertTextRecovery(() => clock);
  assert.equal(recovery.missing('insertText', '，', false), '，');
  recovery.dataSent('a');
  assert.equal(recovery.missing('insertText', 'a', false), null);
  recovery.dataSent('b'); // no keydown (some keyboards): xterm.js sent
  assert.equal(recovery.missing('insertText', 'b', false), null);
  assert.equal(recovery.missing('insertText', '你', true), null, 'composition is not recovered');
  assert.equal(recovery.missing('insertCompositionText', 'ㄋ', false), null);
  // Overlapping keys, order seen on iOS: k[D] d[D] k[E] d[E] i[D] i[E]. Each input finds its own send.
  recovery.dataSent('D');
  recovery.dataSent('E');
  assert.equal(recovery.alreadySent('insertText', 'D', false), true);
  assert.equal(recovery.alreadySent('insertText', 'E', false), true);
  assert.equal(recovery.alreadySent('insertText', 'E', false), false, 'one send answers one input');
  // Enter has no input event; its record must not answer a later character.
  recovery.dataSent('x');
  clock += 1001;
  assert.equal(recovery.missing('insertText', 'x', false), 'x', 'an old record has ended');
  assert.equal(recovery.missing('insertLineBreak', null, false), null);
  assert.equal(normalizeTypedText('a\u00a0b'), 'a b');
}

// xterm.js answers terminal queries itself; only data flagged as user input may reach tmux.
// The page relies on the pinned xterm.js 6.0.0 internal user-input event preceding onData.
{
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { Terminal } = require('@xterm/headless');
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  const seen: [string, boolean][] = [];
  let userInput = false;
  term._core.coreService.onUserInput(() => {
    userInput = true;
  });
  term.onData((data: string) => {
    seen.push([data, userInput]);
    userInput = false;
  });
  // The page ends mode queries (DECRQM) itself: the minified xterm.js handler throws.
  term.parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, () => true);
  term.parser.registerCsiHandler({ intermediates: '$', final: 'p' }, () => true);
  await new Promise<void>((resolveWrite) => term.write('\x1b[?2026$p\x1b[4$p\x1b[c\x1b[6n', resolveWrite));
  term.input('a', true);
  assert.deepEqual(seen, [
    ['\x1b[?1;2c', false],
    ['\x1b[1;1R', false],
    ['a', true],
  ]);
}

// Gestures (P415 P2 design, speed A), on a fake clock.
const fakeClock = () => {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: GestureClock = {
    now: () => now,
    setTimeout: (callback, ms) => {
      timers.set(nextId, { at: now + ms, callback });
      return nextId++;
    },
    clearTimeout: (id) => {
      if (id !== undefined) timers.delete(id);
    },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].callback();
    }
    now = until;
  };
  return { clock, advance, pending: () => timers.size };
};
const run = (steps: (gesture: TerminalTouchGesture, advance: (ms: number) => void) => void) => {
  const events: GestureEvent[] = [];
  const { clock, advance, pending } = fakeClock();
  const gesture = new TerminalTouchGesture((event) => events.push(event), clock);
  steps(gesture, advance);
  const arrows = () => events.filter((event) => event.type === 'arrow').map((event) => (event.type === 'arrow' ? event.direction : ''));
  return { events, gesture, arrows, advance, pending };
};
const SLOW = ARROW_REST_PX + 4;
const FAST = ARROW_FAST_PX + 4;
// A quick tap is a tap (link check / keyboard); no cue.
assert.deepEqual(run((g) => { g.begin(100, 100); g.end(102, 101); }).events, [{ type: 'tap', x: 102, y: 101 }]);
// Moving before the long-press time is a scroll and never an arrow, cue or tap.
assert.deepEqual(
  run((g) => { g.begin(100, 100); g.move(100, 160); g.holdElapsed(); g.move(100, 220); g.end(100, 220); }).events,
  [{ type: 'scroll' }]
);
// Rest zone (< 16 px from the press point): nothing is sent, however long the finger stays.
{
  const r = run((g, advance) => { g.begin(100, 100); g.holdElapsed(); g.move(100 - (ARROW_REST_PX - 1), 100); advance(5000); });
  assert.deepEqual(r.arrows(), []);
  assert.equal(r.gesture.end(85, 100), 'long-press', 'a long press that never left the rest zone still selects a word');
}
// Slow zone: one arrow on entering, then one every 0.9 s while the finger rests there.
{
  const r = run((g, advance) => { g.begin(100, 100); g.holdElapsed(); g.move(100 - SLOW, 100); });
  assert.deepEqual(r.arrows(), ['left']);
  r.advance(REPEAT_SLOW_MS - 1);
  assert.deepEqual(r.arrows(), ['left']);
  r.advance(1);
  r.advance(REPEAT_SLOW_MS);
  assert.deepEqual(r.arrows(), ['left', 'left', 'left']);
  assert.deepEqual(r.events.filter((event) => event.type === 'cue').map((event) => event.type === 'cue' && event.cue), [{ direction: 'left', speed: 'slow' }]);
}
// Fast zone: one more arrow at once on speeding up, then one every 0.3 s; the cue shows fast.
{
  const r = run((g, advance) => { g.begin(100, 100); g.holdElapsed(); g.move(100 - SLOW, 100); advance(200); g.move(100 - FAST, 100); });
  assert.deepEqual(r.arrows(), ['left', 'left']);
  r.advance(REPEAT_FAST_MS * 3);
  assert.deepEqual(r.arrows(), ['left', 'left', 'left', 'left', 'left']);
  assert.deepEqual(r.events.filter((event) => event.type === 'cue').map((event) => event.type === 'cue' && event.cue.speed), ['slow', 'fast']);
}
// Straight into the fast zone sends one arrow, not two.
assert.deepEqual(run((g) => { g.begin(100, 100); g.holdElapsed(); g.move(100 + FAST, 100); }).arrows(), ['right']);
// Fast back to slow: no extra arrow; the next one follows the slow interval from the last arrow.
{
  const r = run((g, advance) => { g.begin(100, 100); g.holdElapsed(); g.move(100 - FAST, 100); advance(100); g.move(100 - SLOW, 100); });
  assert.deepEqual(r.arrows(), ['left']);
  r.advance(REPEAT_SLOW_MS - 100 - 1);
  assert.deepEqual(r.arrows(), ['left']);
  r.advance(1);
  assert.deepEqual(r.arrows(), ['left', 'left']);
}
// Across the centre to the other side: one arrow on entering the new direction (frame 5).
assert.deepEqual(
  run((g, advance) => { g.begin(100, 100); g.holdElapsed(); g.move(100 - FAST, 100); advance(50); g.move(100, 100); g.move(100 + SLOW, 100); }).arrows(),
  ['left', 'right']
);
// Back into the rest zone stops sending; the cue returns to rest.
{
  const r = run((g, advance) => { g.begin(100, 100); g.holdElapsed(); g.move(100 - SLOW, 100); g.move(100 - 3, 100); advance(5000); });
  assert.deepEqual(r.arrows(), ['left']);
  assert.deepEqual(r.events.at(-1), { type: 'cue', cue: { direction: null, speed: null } });
}
// Diagonal drag: the axis switches only when the other axis leads by 1.25x.
{
  const r = run((g) => {
    g.begin(100, 100);
    g.holdElapsed();
    g.move(100 - 40, 100);
    g.move(100 - 40, 100 - 45); // up leads, but by less than 1.25x: still left
    g.move(100 - 40, 100 - 51); // 51 > 40 * 1.25: now up
    g.move(100 - 45, 100 - 51); // left leads again by less than 1.25x: still up
  });
  assert.deepEqual(r.arrows(), ['left', 'up']);
}
// Release (or a cancelled touch) stops at once: no arrow afterwards, no timer left.
for (const stop of ['end', 'cancel'] as const) {
  const r = run((g, advance) => { g.begin(100, 100); g.holdElapsed(); g.move(100 + FAST, 100); advance(REPEAT_FAST_MS - 1); });
  if (stop === 'end') assert.equal(r.gesture.end(100 + FAST, 100), 'arrows', 'a long press that sent arrows does not select');
  else r.gesture.cancel();
  r.advance(10_000);
  assert.deepEqual(r.arrows(), ['right']);
  assert.equal(r.pending(), 0);
  assert.deepEqual(r.events.at(-1), { type: 'cue', cue: { direction: null, speed: null } });
}
// Long press without a drag ends in long-press mode (select + Copy / Paste bubble).
{
  const { events, gesture } = run((g) => { g.begin(100, 100); g.holdElapsed(); g.move(103, 102); });
  assert.equal(gesture.end(103, 102), 'long-press');
  assert.deepEqual(events.slice(0, 1), [{ type: 'long-press', x: 100, y: 100 }]);
  assert.equal(events.some((event) => event.type === 'arrow'), false);
}

// Key widths follow their label (Owner: no equal-width keys, no overflow): no fixed width.
const css = readFileSync(resolve(import.meta.dirname, '../src/oysterun/surfaces/terminal/TerminalSurface.css'), 'utf8');
const keyRule = css.slice(css.indexOf('.oysterun-terminal-surface .terminal-key {'), css.indexOf('}', css.indexOf('.oysterun-terminal-surface .terminal-key {')));
assert(keyRule.includes('flex: 0 0 auto') && keyRule.includes('white-space: nowrap') && !/\bwidth:/.test(keyRule.replace('min-width', '')));

// The long-press cue replaces the hidden orange outline (P415 P2 design).
assert(!css.includes('terminal-long-press') && css.includes('.terminal-arrow-cue {') && css.includes('pointer-events: none'));

console.log('P415 terminal input: key row, Ctrl, arrows and gestures pass');
