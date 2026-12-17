import assert from 'node:assert/strict';
import {
  captureOysterunTimelineAnchor,
  restoreOysterunTimelineAnchor,
} from '../src/oysterun/OysterunTimelinePagination';
import {
  createOysterunChatVisibilityPosition,
  readOysterunReadingPosition,
  rememberOysterunReadingPositionOnLeave,
} from '../src/oysterun/OysterunReadingPosition';

// P783 (Owner 2026-12-08 A): extend P358 reading-position preservation to in-app navigation
// to other /app/* pages (Mail, Explorer, Scheduler, Web, Host Preferences, Terminal, Usage, etc.)
// that keep Chat mounted behind display: none.

const rect = (top: number, height: number) => ({
  top,
  bottom: top + height,
  height,
  left: 0,
  right: 320,
  width: 320,
  x: 0,
  y: top,
  toJSON: () => ({}),
});

class FakeMessage {
  attributes = new Map<string, string>();

  constructor(
    readonly eventId: string,
    public documentTop: number,
    readonly scroll: FakeScroll,
    readonly height = 120,
  ) {
    this.attributes.set('data-message-id', eventId);
    this.attributes.set('data-message-item', 'true');
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  getBoundingClientRect() {
    if (this.scroll.hidden) return rect(0, 0);
    return rect(this.documentTop - this.scroll.scrollTop, this.height);
  }
}

class FakeScroll {
  scrollTop = 0;

  clientHeight = 500;

  hidden = false;

  messages: FakeMessage[] = [];

  get scrollHeight() {
    if (this.hidden) return 0;
    const last = this.messages[this.messages.length - 1];
    return last ? last.documentTop + last.height : 0;
  }

  querySelectorAll<T>(): T[] {
    return this.messages as unknown as T[];
  }

  getBoundingClientRect() {
    if (this.hidden) return rect(0, 0);
    return rect(0, this.clientHeight);
  }
}

const makeRows = (scroll: FakeScroll, count: number) =>
  Array.from({ length: count }, (_, i) => new FakeMessage(`$m${i + 1}`, i * 120, scroll));

// --- 1. Away from bottom -> Mail / Explorer (display: none collapses geometry to 0) -> return to Chat ---
{
  const scroll = new FakeScroll();
  scroll.messages = makeRows(scroll, 20);
  scroll.scrollTop = 700; // $m7 visible near top; distance from bottom = 2400 - 500 - 700 = 1200 > 160
  let atBottom = false;
  let latestCalls = 0;
  let scrollToBottomCalls = 0;
  let restoreCalls = 0;

  const readerAtBottom = () => {
    if (scroll.hidden) return control.getHiddenSnapshot()?.atBottom ?? atBottom;
    return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 160;
  };

  const control = createOysterunChatVisibilityPosition({
    readerAtBottom,
    captureAnchor: () => captureOysterunTimelineAnchor(scroll as unknown as HTMLElement),
    showLatest: () => {
      latestCalls += 1;
      scrollToBottomCalls += 1;
      atBottom = true;
    },
    restoreAnchor: (anchor) => {
      restoreCalls += 1;
      restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor);
      atBottom = false;
    },
  });

  // Hide before display: none (layout cleanup timing).
  const expectedAnchor = captureOysterunTimelineAnchor(scroll as unknown as HTMLElement);
  assert.ok(expectedAnchor?.eventId);
  const snap = control.hide();
  assert.equal(snap.atBottom, false);
  assert.deepEqual(snap.anchor, expectedAnchor);

  // Simulate display: none collapsing layout to 0 and browser resetting scrollTop to 0.
  scroll.hidden = true;
  scroll.scrollTop = 0;

  // While hidden, readerAtBottom() must NOT see 0-0-0 <= 160 as true, and scrollToBottom must NOT run.
  assert.equal(readerAtBottom(), false);
  assert.equal(atBottom, false);
  assert.equal(scrollToBottomCalls, 0);

  // New live messages arrive below while user is on Mail (range grows, no duplicates).
  scroll.messages.push(new FakeMessage('$m21', 20 * 120, scroll));
  scroll.messages.push(new FakeMessage('$m22', 21 * 120, scroll));

  // Return to Chat (Mail -> Chat or Browser Back -> Chat): display restored to contents, then show().
  scroll.hidden = false;
  control.show();

  assert.equal(restoreCalls, 1);
  assert.equal(latestCalls, 0);
  assert.equal(scrollToBottomCalls, 0);
  assert.equal(atBottom, false);
  assert.equal(scroll.scrollTop, 700, 'reader returns to exact message position ($m7)');
  assert.equal(scroll.messages.length, 22, 'new messages arrived below are intact without duplicates');
  console.log('PASS P783 hide/show away from bottom + new arrivals below');
}

// --- 2. At bottom -> Mail / Explorer -> return to Chat stays at bottom & follows latest ---
{
  const scroll = new FakeScroll();
  scroll.messages = makeRows(scroll, 20);
  scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight; // 1900 (at bottom)
  let atBottom = true;
  let latestCalls = 0;
  let restoreCalls = 0;

  const control = createOysterunChatVisibilityPosition({
    readerAtBottom: () =>
      scroll.hidden
        ? (control.getHiddenSnapshot()?.atBottom ?? atBottom)
        : scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 160,
    captureAnchor: () => captureOysterunTimelineAnchor(scroll as unknown as HTMLElement),
    showLatest: () => {
      latestCalls += 1;
      scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
      atBottom = true;
    },
    restoreAnchor: () => {
      restoreCalls += 1;
    },
  });

  const snap = control.hide();
  assert.equal(snap.atBottom, true);
  assert.equal(snap.anchor, undefined);

  scroll.hidden = true;
  scroll.scrollTop = 0;
  scroll.messages.push(new FakeMessage('$m21', 20 * 120, scroll));

  scroll.hidden = false;
  control.show();

  assert.equal(latestCalls, 1);
  assert.equal(restoreCalls, 0);
  assert.equal(atBottom, true);
  assert.equal(scroll.scrollTop, scroll.scrollHeight - scroll.clientHeight);
  console.log('PASS P783 hide/show at bottom follows latest');
}

// --- 3. Other page (Mail) -> another Session (unmount while hidden) -> return to original Session ---
{
  const roomId = '!p783-hidden-unmount';
  const scroll = new FakeScroll();
  scroll.messages = makeRows(scroll, 20);
  scroll.scrollTop = 600; // $m6

  const control = createOysterunChatVisibilityPosition({
    readerAtBottom: () => false,
    captureAnchor: () => captureOysterunTimelineAnchor(scroll as unknown as HTMLElement),
    showLatest: () => {},
    restoreAnchor: () => {},
  });

  const expectedAnchor = captureOysterunTimelineAnchor(scroll as unknown as HTMLElement);
  assert.ok(expectedAnchor?.eventId);
  control.hide();
  scroll.hidden = true;
  scroll.scrollTop = 0;

  // Unmount while hidden uses pre-hide snapshot instead of 0-geometry read.
  const hiddenState = control.getHiddenSnapshot();
  assert.ok(hiddenState);
  assert.equal(hiddenState.atBottom, false);
  rememberOysterunReadingPositionOnLeave(roomId, hiddenState);

  const remembered = readOysterunReadingPosition(roomId);
  assert.deepEqual(remembered, expectedAnchor, 'hidden unmount must preserve pre-hide anchor in P358 store');
  // Clean up store.
  rememberOysterunReadingPositionOnLeave(roomId, { atBottom: true, anchor: undefined });
  console.log('PASS P783 unmount while hidden preserves pre-hide reading position');
}

// --- 4. Older paginated page (not live end) -> hide -> show stays on exact message, not top (0) ---
{
  const scroll = new FakeScroll();
  scroll.messages = makeRows(scroll, 20);
  scroll.scrollTop = 960; // $m9, on an older page (atLiveEnd = false)
  let atLiveEnd = false;
  let latestCalls = 0;

  const control = createOysterunChatVisibilityPosition({
    readerAtBottom: () => atLiveEnd && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 160,
    captureAnchor: () => captureOysterunTimelineAnchor(scroll as unknown as HTMLElement),
    showLatest: () => {
      latestCalls += 1;
    },
    restoreAnchor: (anchor) => {
      restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor);
    },
  });

  control.hide();
  scroll.hidden = true;
  scroll.scrollTop = 0;
  scroll.hidden = false;
  control.show();

  assert.equal(latestCalls, 0);
  assert.equal(scroll.scrollTop, 960, 'older-page reader returns to $m9 instead of scrollTop=0');
  console.log('PASS P783 older non-live page hide/show preserves exact message');
}

// --- 5. Explicit jump (Go To Prompt / message link / notification / search) overrides hidden snapshot ---
{
  const scroll = new FakeScroll();
  scroll.messages = makeRows(scroll, 20);
  scroll.scrollTop = 600;
  let restoreCalls = 0;
  let latestCalls = 0;

  const control = createOysterunChatVisibilityPosition({
    readerAtBottom: () => false,
    captureAnchor: () => captureOysterunTimelineAnchor(scroll as unknown as HTMLElement),
    showLatest: () => {
      latestCalls += 1;
    },
    restoreAnchor: () => {
      restoreCalls += 1;
    },
  });

  control.hide();
  control.show({ explicitJump: true });
  assert.equal(restoreCalls, 0);
  assert.equal(latestCalls, 0);
  assert.equal(control.getHiddenSnapshot(), undefined);
  console.log('PASS P783 explicit jump bypasses hidden snapshot');
}
