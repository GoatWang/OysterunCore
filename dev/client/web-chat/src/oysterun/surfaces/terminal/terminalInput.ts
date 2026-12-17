// P415 phone key row and touch gestures, kept free of DOM so they can be tested directly.

export type TerminalKeyAction =
  | { kind: 'bytes'; bytes: string }
  | { kind: 'arrow'; direction: ArrowDirection }
  | { kind: 'ctrl' }
  | { kind: 'paste' };

export type TerminalKey = { id: string; label: string; ariaLabel: string; action: TerminalKeyAction };
export type ArrowDirection = 'up' | 'down' | 'right' | 'left';

const bytes = (value: string): TerminalKeyAction => ({ kind: 'bytes', bytes: value });
const arrow = (direction: ArrowDirection): TerminalKeyAction => ({ kind: 'arrow', direction });

// Owner Q3 A: first view, then tmux and navigation keys, then symbols and Paste.
export const TERMINAL_KEY_GROUPS: TerminalKey[][] = [
  [
    { id: 'esc', label: 'Esc', ariaLabel: 'Escape', action: bytes('\x1b') },
    { id: 'tab', label: 'Tab', ariaLabel: 'Tab', action: bytes('\t') },
    { id: 'ctrl', label: 'Ctrl', ariaLabel: 'Control', action: { kind: 'ctrl' } },
    { id: 'ctrl-c', label: '^C', ariaLabel: 'Control C', action: bytes('\x03') },
    { id: 'up', label: '↑', ariaLabel: 'Up arrow', action: arrow('up') },
    { id: 'down', label: '↓', ariaLabel: 'Down arrow', action: arrow('down') },
    { id: 'left', label: '←', ariaLabel: 'Left arrow', action: arrow('left') },
    { id: 'right', label: '→', ariaLabel: 'Right arrow', action: arrow('right') },
  ],
  [
    { id: 'ctrl-b', label: '^B', ariaLabel: 'Control B (tmux prefix)', action: bytes('\x02') },
    { id: 'page-up', label: 'PgUp', ariaLabel: 'Page up', action: bytes('\x1b[5~') },
    { id: 'page-down', label: 'PgDn', ariaLabel: 'Page down', action: bytes('\x1b[6~') },
    { id: 'home', label: 'Home', ariaLabel: 'Home', action: bytes('\x1b[H') },
    { id: 'end', label: 'End', ariaLabel: 'End', action: bytes('\x1b[F') },
  ],
  [
    { id: 'pipe', label: '|', ariaLabel: 'Vertical bar', action: bytes('|') },
    { id: 'tilde', label: '~', ariaLabel: 'Tilde', action: bytes('~') },
    { id: 'slash', label: '/', ariaLabel: 'Slash', action: bytes('/') },
    { id: 'dash', label: '-', ariaLabel: 'Dash', action: bytes('-') },
    { id: 'paste', label: 'Paste', ariaLabel: 'Paste', action: { kind: 'paste' } },
  ],
];

const ARROW_FINAL: Record<ArrowDirection, string> = { up: 'A', down: 'B', right: 'C', left: 'D' };

/** Arrow bytes: `ESC [ A` normally, `ESC O A` when the program asked for application cursor keys. */
export function arrowBytes(direction: ArrowDirection, applicationCursorKeys: boolean): string {
  return `\x1b${applicationCursorKeys ? 'O' : '['}${ARROW_FINAL[direction]}`;
}

/**
 * With Ctrl armed, the next typed character becomes its control code (Ctrl+C -> 0x03,
 * Ctrl+Space -> NUL). Returns null when the data has no control form; Ctrl then stays armed.
 */
export function applyCtrl(data: string): string | null {
  if (data.length !== 1) return null;
  if (data === ' ' || data === '@') return '\x00';
  const code = data.toUpperCase().charCodeAt(0);
  if (code >= 0x40 && code <= 0x5f) return String.fromCharCode(code & 0x1f);
  if (data === '?') return '\x7f';
  return null;
}

// Keys without an input event (Enter, or any key on a desktop) leave their record; it ends here.
const INPUT_EVENT_WAIT_MS = 1000;

/**
 * iOS sends some committed text (full-width punctuation such as ，。？ from Chinese keyboards) as a
 * keydown plus an `insertText` input event; xterm.js ignores that input because it saw a keydown
 * (xterm.js #5835), so the character never reaches the shell. When keys overlap, a key's input
 * event can also arrive after the next key was already sent, and after its own keyup, when
 * xterm.js would send it again. Each sent text therefore waits here for its own input event:
 * `alreadySent` stops that second send, and `missing` returns text nothing sent, to send it once.
 */
export class InsertTextRecovery {
  private sent: { data: string; at: number }[] = [];

  constructor(private readonly now: () => number = () => Date.now()) {}

  dataSent(data: string) {
    this.sent.push({ data, at: this.now() });
  }

  private take(data: string): boolean {
    const oldest = this.now() - INPUT_EVENT_WAIT_MS;
    this.sent = this.sent.filter((entry) => entry.at >= oldest);
    const index = this.sent.findIndex((entry) => entry.data === data);
    if (index < 0) return false;
    this.sent = this.sent.slice(index + 1);
    return true;
  }

  alreadySent(inputType: string, data: string | null | undefined, composing: boolean): boolean {
    return inputType === 'insertText' && Boolean(data) && !composing && this.take(data as string);
  }

  missing(inputType: string, data: string | null | undefined, composing: boolean): string | null {
    if (inputType !== 'insertText' || !data || composing) return null;
    if (this.take(data)) return null;
    // A keypress carries one code point, so ❤️ arrives as ❤ and its input event holds the rest.
    const start = this.sent.findIndex((entry) => /[^\x00-\x7f]/.test(entry.data) && data.startsWith(entry.data));
    if (start < 0) return data;
    const rest = data.slice(this.sent[start].data.length);
    this.sent = this.sent.slice(start + 1);
    return rest;
  }
}

/**
 * xterm.js turns a keypress into text with String.fromCharCode, which cuts a code point above
 * U+FFFF to 16 bits (😂 becomes U+F602) and drops a variation selector (❤️ becomes ❤). The
 * keypress holds the whole text in `key`, and unlike the input event it comes for every key.
 */
export const textCutByKeypress = (event: Pick<KeyboardEvent, 'type' | 'charCode' | 'key'>): string | null => {
  if (event.type !== 'keypress' || event.charCode <= 0x7f) return null;
  if (event.key && event.key !== String.fromCharCode(event.charCode)) return event.key;
  return event.charCode > 0xffff ? String.fromCodePoint(event.charCode) : null;
};

/** iOS may type a no-break space after punctuation; shells expect an ordinary space. */
export const normalizeTypedText = (data: string): string => data.replace(/\u00a0/g, ' ');

// Termius-style touch gestures on the terminal screen (P415 P2 design, speed A). Hold LONG_PRESS_MS
// without moving more than MOVE_TOLERANCE_PX to enter the long press; the press point is then the centre
// of a joystick: closer than ARROW_REST_PX sends nothing, ARROW_REST_PX..ARROW_FAST_PX is slow, and
// ARROW_FAST_PX or more is fast. Entering a direction, or speeding up to fast, sends one arrow at once;
// the finger resting there repeats it every REPEAT_SLOW_MS / REPEAT_FAST_MS (Termius's first two gears).
export const LONG_PRESS_MS = 450;
export const MOVE_TOLERANCE_PX = 10;
export const ARROW_REST_PX = 16;
export const ARROW_FAST_PX = 64;
/** Diagonal drags keep their axis until the other axis leads by this factor. */
export const ARROW_AXIS_SWITCH_RATIO = 1.25;
export const REPEAT_SLOW_MS = 900;
export const REPEAT_FAST_MS = 300;

export type ArrowSpeed = 'slow' | 'fast';
export type ArrowCue = { direction: ArrowDirection | null; speed: ArrowSpeed | null };

export type GestureEvent =
  | { type: 'scroll' }
  | { type: 'tap'; x: number; y: number }
  | { type: 'long-press'; x: number; y: number }
  | { type: 'cue'; cue: ArrowCue }
  | { type: 'arrow'; direction: ArrowDirection };

export type GestureClock = {
  now(): number;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number | undefined): void;
};

const browserClock: GestureClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

/**
 * Touch state machine. A move before the long-press time is a scroll; a release before it
 * is a tap; holding still enters long press, and dragging from there sends arrows.
 */
/** What the keyboard added to a field holding the mirrored rows: never any of the rows themselves. */
export function textAddedToMirror(value: string, mirror: string): string {
  if (value.length <= mirror.length) return '';
  let start = 0;
  while (start < mirror.length && value[start] === mirror[start]) start += 1;
  let end = 0;
  while (end < mirror.length - start && value[value.length - 1 - end] === mirror[mirror.length - 1 - end]) end += 1;
  return value.slice(start, value.length - end);
}

export class TerminalTouchGesture {
  private start: { x: number; y: number } | null = null;
  private mode: 'pending' | 'scroll' | 'long-press' | 'arrows' | 'idle' = 'idle';
  private cue: ArrowCue = { direction: null, speed: null };
  private lastSentAt = 0;
  private repeatTimer: number | undefined;

  constructor(
    private readonly emit: (event: GestureEvent) => void,
    private readonly clock: GestureClock = browserClock
  ) {}

  get state() {
    return this.mode;
  }

  begin(x: number, y: number) {
    this.stopRepeat();
    this.start = { x, y };
    this.cue = { direction: null, speed: null };
    this.mode = 'pending';
  }

  /** Called by a timer LONG_PRESS_MS after begin() when the finger is still down. */
  holdElapsed() {
    if (this.mode !== 'pending' || !this.start) return;
    this.mode = 'long-press';
    this.emit({ type: 'long-press', x: this.start.x, y: this.start.y });
  }

  move(x: number, y: number) {
    if (!this.start) return;
    if (this.mode === 'pending') {
      if (Math.hypot(x - this.start.x, y - this.start.y) > MOVE_TOLERANCE_PX) {
        this.mode = 'scroll';
        this.emit({ type: 'scroll' });
      }
      return;
    }
    if (this.mode !== 'long-press' && this.mode !== 'arrows') return;
    const dx = x - this.start.x;
    const dy = y - this.start.y;
    const distance = Math.max(Math.abs(dx), Math.abs(dy));
    if (distance < ARROW_REST_PX) {
      this.setCue({ direction: null, speed: null });
      return;
    }
    const previous = this.cue.direction;
    const wasHorizontal = previous === 'left' || previous === 'right';
    const wasVertical = previous === 'up' || previous === 'down';
    let horizontal = Math.abs(dx) >= Math.abs(dy);
    if (wasHorizontal && Math.abs(dy) <= Math.abs(dx) * ARROW_AXIS_SWITCH_RATIO) horizontal = true;
    if (wasVertical && Math.abs(dx) <= Math.abs(dy) * ARROW_AXIS_SWITCH_RATIO) horizontal = false;
    const direction: ArrowDirection = horizontal ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
    const speed: ArrowSpeed = distance >= ARROW_FAST_PX ? 'fast' : 'slow';
    const before = this.cue;
    this.setCue({ direction, speed });
    if (before.direction !== direction || (before.speed !== 'fast' && speed === 'fast')) {
      this.send();
    } else if (before.speed === 'fast' && speed === 'slow') {
      // Back to slow: no extra arrow; the next one follows the slow interval from the last arrow.
      this.scheduleRepeat(Math.max(0, REPEAT_SLOW_MS - (this.clock.now() - this.lastSentAt)));
    }
  }

  /** Returns the mode the gesture ended in; arrows stop at once. */
  end(x: number, y: number) {
    const mode = this.mode;
    this.finish();
    if (mode === 'pending') this.emit({ type: 'tap', x, y });
    return mode;
  }

  cancel() {
    this.finish();
  }

  private finish() {
    this.stopRepeat();
    if (this.mode === 'long-press' || this.mode === 'arrows') this.setCue({ direction: null, speed: null });
    this.mode = 'idle';
    this.start = null;
  }

  private setCue(cue: ArrowCue) {
    if (cue.direction === this.cue.direction && cue.speed === this.cue.speed) return;
    this.cue = cue;
    if (!cue.direction) this.stopRepeat();
    this.emit({ type: 'cue', cue });
  }

  private send() {
    const { direction, speed } = this.cue;
    if (!direction || !speed) return;
    this.mode = 'arrows';
    this.lastSentAt = this.clock.now();
    this.emit({ type: 'arrow', direction });
    this.scheduleRepeat(speed === 'fast' ? REPEAT_FAST_MS : REPEAT_SLOW_MS);
  }

  private scheduleRepeat(ms: number) {
    this.stopRepeat();
    this.repeatTimer = this.clock.setTimeout(() => {
      this.repeatTimer = undefined;
      this.send();
    }, ms);
  }

  private stopRepeat() {
    this.clock.clearTimeout(this.repeatTimer);
    this.repeatTimer = undefined;
  }
}
