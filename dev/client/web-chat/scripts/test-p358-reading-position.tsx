import assert from 'node:assert/strict';
import {
  captureOysterunTimelineAnchor,
  restoreOysterunTimelineAnchor,
} from '../src/oysterun/OysterunTimelinePagination';
import {
  createOysterunForegroundReturn,
  readOysterunReadingPosition,
  rememberOysterunReadingPositionOnLeave,
} from '../src/oysterun/OysterunReadingPosition';

// P358: the per-Session reading position in page memory, the foreground return rule that replaces P330 R1-1's
// "always latest", and the leave/reopen round trip through P330's single anchor owner, on fake DOM geometry.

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

class FakeScroll {
  scrollTop = 0;

  clientHeight = 500;

  writes = 0;

  messages: FakeMessage[] = [];

  querySelectorAll<T>(): T[] {
    return this.messages as unknown as T[];
  }

  getBoundingClientRect() {
    return rect(0, this.clientHeight);
  }
}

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
    return rect(this.documentTop - this.scroll.scrollTop, this.height);
  }
}

const rows = (scroll: FakeScroll, ids: string[], firstTop: number) =>
  ids.map((id, index) => new FakeMessage(id, firstTop + index * 120, scroll));

// --- A. one position per Session room, in page memory only -----------------------------------------------------
{
  assert.equal(readOysterunReadingPosition('!a'), undefined, 'nothing remembered: the Chat opens at the latest');
  rememberOysterunReadingPositionOnLeave('!a', { atBottom: false, anchor: { eventId: '$a5', offset: 180 } });
  rememberOysterunReadingPositionOnLeave('!b', { atBottom: false, anchor: { eventId: '$b9', offset: 40 } });
  assert.deepEqual(readOysterunReadingPosition('!a'), { eventId: '$a5', offset: 180 });
  assert.deepEqual(readOysterunReadingPosition('!b'), { eventId: '$b9', offset: 40 });
  const copy = readOysterunReadingPosition('!a')!;
  copy.offset = 0;
  assert.equal(readOysterunReadingPosition('!a')?.offset, 180, 'callers get a copy');
  // Left at the bottom: the entry is removed, so the next open is the latest page.
  rememberOysterunReadingPositionOnLeave('!a', { atBottom: true, anchor: undefined });
  assert.equal(readOysterunReadingPosition('!a'), undefined);
  assert.deepEqual(readOysterunReadingPosition('!b'), { eventId: '$b9', offset: 40 }, 'other Sessions keep theirs');
  rememberOysterunReadingPositionOnLeave('!b', { atBottom: true, anchor: undefined });
  console.log('PASS P358 store: one remembered message per Session room; bottom clears it');
}

// --- A2. leaving: bottom forgets, away remembers, nothing captured keeps the remembered message ------------------
{
  rememberOysterunReadingPositionOnLeave('!c', { atBottom: false, anchor: { eventId: '$c1', offset: 90 } });
  assert.deepEqual(readOysterunReadingPosition('!c'), { eventId: '$c1', offset: 90 });
  // A reopened Chat remounted again while its remembered position is still loading has no rows to capture.
  rememberOysterunReadingPositionOnLeave('!c', { atBottom: false, anchor: undefined });
  assert.deepEqual(readOysterunReadingPosition('!c'), { eventId: '$c1', offset: 90 }, 'nothing captured keeps it');
  rememberOysterunReadingPositionOnLeave('!c', { atBottom: false, anchor: { eventId: '$c2', offset: 10 } });
  assert.deepEqual(readOysterunReadingPosition('!c'), { eventId: '$c2', offset: 10 });
  rememberOysterunReadingPositionOnLeave('!c', { atBottom: true, anchor: undefined });
  assert.equal(readOysterunReadingPosition('!c'), undefined, 'leaving at the bottom forgets it');
  console.log('PASS P358 leave: bottom forgets, away remembers, nothing captured keeps the remembered message');
}

// --- B. foreground return (tab switch, App background, bfcache) ------------------------------------------------
{
  let atBottom = false;
  let latest = 0;
  const control = createOysterunForegroundReturn({ readerAtBottom: () => atBottom, showLatest: () => { latest += 1; } });
  // Not at the bottom when leaving: back keeps the reader's message (no latest page).
  control.leave();
  atBottom = true; // new rows below do not matter; the position at leave time decides
  control.back();
  assert.equal(latest, 0, 'a reader away from the bottom stays on the message');
  // At the bottom when leaving: back shows the latest and keeps following.
  control.leave();
  atBottom = false;
  control.back();
  assert.equal(latest, 1, 'a reader at the bottom comes back to the latest');
  // A visible event without a previous hidden (first visibility signal) behaves like a reader at the bottom.
  const fresh = createOysterunForegroundReturn({ readerAtBottom: () => false, showLatest: () => { latest += 1; } });
  fresh.back();
  assert.equal(latest, 2);
  // A Chat that reopened at a remembered position is away from the bottom until it is left again (for example the
  // App's active signal arrives after the remount that a live-timeline reset caused).
  const restored = createOysterunForegroundReturn({
    readerAtBottom: () => true,
    showLatest: () => { latest += 1; },
    leftAwayFromBottom: true,
  });
  restored.back();
  assert.equal(latest, 2, 'a restored Chat is not sent to the latest by a late foreground signal');
  restored.leave();
  restored.back();
  assert.equal(latest, 3, 'after leaving at the bottom it follows the latest again');
  console.log('PASS P358 foreground return: away stays, bottom follows the latest, restored mounts stay');
}

// --- C. leave a Session away from the bottom, come back: the same message at the same place -------------------
{
  const ids = Array.from({ length: 12 }, (_, index) => `$m${index}`);
  const left = new FakeScroll();
  left.messages = rows(left, ids, 0);
  left.scrollTop = 520;
  const anchor = captureOysterunTimelineAnchor(left as unknown as HTMLElement);
  assert.deepEqual(anchor, { eventId: '$m6', offset: 200 }, 'the message nearest the viewport centre');
  rememberOysterunReadingPositionOnLeave('!room', { atBottom: false, anchor });

  // The Chat reopens (another Session and back, or a remount after a live-timeline reset). Its rows start at a
  // different place (another page window, three newer messages below), and the browser starts at scrollTop 0.
  const reopened = new FakeScroll();
  Object.defineProperty(reopened, 'scrollTop', {
    get(this: { value?: number }) {
      return this.value ?? 0;
    },
    set(this: { value?: number }, next: number) {
      this.value = next;
      reopened.writes += 1;
    },
  });
  reopened.messages = rows(reopened, [...ids.slice(3), '$n1', '$n2', '$n3'], 240);
  const remembered = readOysterunReadingPosition('!room')!;
  const delta = restoreOysterunTimelineAnchor(reopened as unknown as HTMLElement, remembered);
  assert.notEqual(delta, undefined, 'the remembered message is rendered');
  assert.equal(reopened.writes, 1, 'one restore write, no timed correction');
  assert.deepEqual(
    captureOysterunTimelineAnchor(reopened as unknown as HTMLElement),
    { eventId: '$m6', offset: 200 },
    'the same message at the same offset',
  );
  // The newer messages stay below; nothing moved the reader to them.
  const below = reopened.messages.find((message) => message.eventId === '$n3')!;
  assert(below.getBoundingClientRect().top > reopened.clientHeight, 'new messages are below the viewport');
  rememberOysterunReadingPositionOnLeave('!room', { atBottom: true, anchor: undefined });
  console.log('PASS P358 reopen: remembered message restored once at its offset; newer rows below');
}
