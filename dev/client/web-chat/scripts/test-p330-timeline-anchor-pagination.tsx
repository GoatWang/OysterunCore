import assert from 'node:assert/strict';
import React, { useCallback, useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as sdk from 'matrix-js-sdk';
import {
  Direction,
  type ItemRange,
  type RemotePaginationEndResult,
  useVirtualPaginator,
} from '../src/app/hooks/useVirtualPaginator';
import { isIntersectingScrollView } from '../src/app/utils/dom';
import {
  applyOysterunTimelinePage,
  captureOysterunTimelineAnchor,
  createOysterunTouchGestureGate,
  fetchOysterunTimelinePage,
  isOysterunLiveTimelineRebuildInProgress,
  isOysterunTimelinePageCurrent,
  oysterunLiveArrivalRangeEnd,
  oysterunScrollLeavesBottom,
  rebuildOysterunLiveTimeline,
  restoreOysterunTimelineAnchor,
} from '../src/oysterun/OysterunTimelinePagination';

// P330: the single anchor owner, the paginator's edge re-check, and the SDK page fetch/apply split and live
// timeline rebuild, on fake DOM geometry, a deterministic scheduler and the real matrix-js-sdk.

type Scheduled = { id: number; callback: () => void };
class DeterministicScheduler {
  private nextId = 1;

  frames: Scheduled[] = [];

  timers: Scheduled[] = [];

  requestAnimationFrame = (callback: () => void): number => {
    const id = this.nextId;
    this.nextId += 1;
    this.frames.push({ id, callback });
    return id;
  };

  cancelAnimationFrame = (id: number): void => {
    this.frames = this.frames.filter((entry) => entry.id !== id);
  };

  setTimeout = (callback: () => void): number => {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.push({ id, callback });
    return id;
  };

  clearTimeout = (id: number): void => {
    this.timers = this.timers.filter((entry) => entry.id !== id);
  };
}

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
    readonly height = 40,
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

class FakeAnchor {
  attributes = new Map<string, string>();

  clientHeight = 40;

  constructor(public visible: boolean) {}

  // isIntersectingScrollView reads offset geometry.
  get offsetTop(): number {
    return this.visible ? 0 : -1_000;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  getBoundingClientRect() {
    return this.visible ? rect(0, 40) : rect(-1000, 40);
  }
}

class FakeScroll {
  scrollTop = 0;

  // Equal to the paginator's two-viewport drop edge, so no rows are dropped in these probes.
  scrollHeight = 1_500;

  clientHeight = 500;

  offsetHeight = 500;

  offsetTop = 0;

  writes = 0;

  messages: FakeMessage[] = [];

  anchors: FakeAnchor[] = [];

  querySelectorAll<T>(): T[] {
    return this.messages as unknown as T[];
  }

  querySelector<T>(selector: string): T | null {
    const direction = selector.includes(`"${Direction.Backward}"`) ? Direction.Backward : Direction.Forward;
    return (this.anchors.find((anchor) => anchor.getAttribute('data-paginator-anchor') === direction) ??
      null) as T | null;
  }

  getBoundingClientRect() {
    return rect(0, this.clientHeight);
  }

  scrollTo({ top }: { top?: number }): void {
    if (typeof top === 'number') this.scrollTop = top;
  }
}

// Count every programmatic scrollTop write.
const watchWrites = (scroll: FakeScroll) => {
  let value = scroll.scrollTop;
  Object.defineProperty(scroll, 'scrollTop', {
    get: () => value,
    set: (next: number) => {
      value = next;
      scroll.writes += 1;
    },
  });
};

// --- A. the single anchor owner -------------------------------------------------------------------------------
{
  const scroll = new FakeScroll();
  watchWrites(scroll);
  scroll.scrollTop = 1_000;
  scroll.writes = 0;
  scroll.messages = [
    new FakeMessage('$a', 1_000, scroll, 120),
    new FakeMessage('$b', 1_120, scroll, 120),
    new FakeMessage('$c', 1_240, scroll, 120),
    new FakeMessage('$d', 1_360, scroll, 120),
  ];
  const anchor = captureOysterunTimelineAnchor(scroll as unknown as HTMLElement);
  assert.deepEqual(anchor, { eventId: '$c', offset: 240 }, 'the message nearest the viewport centre');

  // An older page of 2,000 px is inserted above in the same commit.
  scroll.messages.forEach((message) => {
    const target = message;
    target.documentTop += 2_000;
  });
  const delta = restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor!);
  assert.equal(delta, 2_000);
  assert.equal(scroll.scrollTop, 3_000);
  assert.equal(scroll.writes, 1, 'one restore, applied once');
  assert.equal(captureOysterunTimelineAnchor(scroll as unknown as HTMLElement)?.offset, 240);

  // Already in place (for example Chromium scroll anchoring did it): no write.
  assert.equal(restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor!), 0);
  assert.equal(scroll.writes, 1);

  // The anchor message is not rendered: nothing is guessed from an index.
  assert.equal(
    restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, { eventId: '$gone', offset: 0 }),
    undefined,
  );
  assert.equal(scroll.writes, 1);
  console.log('PASS P330 anchor owner: event-ID anchor, single restore, no index fallback');
}

// --- B. the paginator re-checks the edge after every remote end and never schedules a calibration timer --------
const scheduler = new DeterministicScheduler();
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];

  observed = new Set<FakeAnchor>();

  observeCalls = 0;

  constructor(readonly callback: (entries: Array<{ target: FakeAnchor; isIntersecting: boolean }>) => void) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(element: FakeAnchor): void {
    this.observeCalls += 1;
    this.observed.add(element);
  }

  unobserve(element: FakeAnchor): void {
    this.observed.delete(element);
  }

  disconnect(): void {
    this.observed.clear();
  }

  trigger(element: FakeAnchor): void {
    this.callback([{ target: element, isIntersecting: true }]);
  }
}
Object.assign(globalThis, {
  window: {
    requestAnimationFrame: scheduler.requestAnimationFrame,
    cancelAnimationFrame: scheduler.cancelAnimationFrame,
    setTimeout: scheduler.setTimeout,
    clearTimeout: scheduler.clearTimeout,
  },
  IntersectionObserver: FakeIntersectionObserver,
});

async function drainFrames(): Promise<void> {
  for (let step = 0; scheduler.frames.length > 0; step += 1) {
    assert(step < 50, 'frames keep scheduling');
    const next = scheduler.frames.shift();
    await act(async () => {
      next?.callback();
      await Promise.resolve();
    });
  }
}

type PaginatorProbe = {
  hold?: Promise<void>;
  rangeChanges: Array<{ range: ItemRange; preserveAnchor?: boolean }>;
  endCalls: boolean[];
  results: RemotePaginationEndResult[];
  scrollToItem?: (index: number) => boolean;
};

function PaginatorHarness({
  probe,
  scroll,
  initialRange,
  count,
}: {
  probe: PaginatorProbe;
  scroll: FakeScroll;
  initialRange: ItemRange;
  count: number;
}) {
  const [range, setRange] = useState(initialRange);
  const onRangeChange = useCallback(
    (next: ItemRange, preserveAnchor?: boolean) => {
      probe.rangeChanges.push({ range: next, preserveAnchor });
      setRange(next);
    },
    [probe],
  );
  // Stable, as in RoomTimeline: the paginator's IntersectionObserver is rebuilt when these change.
  const getScrollElement = useCallback(() => scroll as unknown as HTMLElement, [scroll]);
  const getItemElement = useCallback(() => undefined, []);
  const onEnd = useCallback(
    async (back: boolean) => {
      probe.endCalls.push(back);
      if (probe.hold) await probe.hold;
      return probe.results.shift() ?? { recheckVisibleEnd: false };
    },
    [probe],
  );
  const { observeBackAnchor, observeFrontAnchor, scrollToItem } = useVirtualPaginator({
    count,
    limit: 80,
    range,
    onRangeChange,
    getScrollElement,
    getItemElement,
    onEnd,
    remoteEndTransaction: true,
  });
  probe.scrollToItem = scrollToItem;
  observeBackAnchor(scroll.anchors[0] as unknown as HTMLElement);
  if (scroll.anchors[1]) observeFrontAnchor(scroll.anchors[1] as unknown as HTMLElement);
  return null;
}

{
  const scroll = new FakeScroll();
  const back = new FakeAnchor(true);
  scroll.anchors = [back];
  const probe: PaginatorProbe = {
    rangeChanges: [],
    endCalls: [],
    results: [{ recheckVisibleEnd: true }, { recheckVisibleEnd: true }, { recheckVisibleEnd: false }],
  };
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <PaginatorHarness probe={probe} scroll={scroll} initialRange={{ start: 0, end: 80 }} count={80} />,
    );
  });
  scheduler.frames = [];
  const observer = FakeIntersectionObserver.instances.at(-1)!;
  await act(async () => {
    observer.trigger(back);
    await Promise.resolve();
  });
  await drainFrames();
  assert.deepEqual(probe.endCalls, [true, true, true], 'a still-visible top sentinel keeps loading without a new intersection');
  assert.equal(scheduler.timers.length, 0, 'no calibration timer');

  back.visible = false;
  probe.results = [{ recheckVisibleEnd: true }];
  await act(async () => {
    observer.trigger(back);
    await Promise.resolve();
  });
  await drainFrames();
  assert.equal(probe.endCalls.length, 4, 'a sentinel that left the viewport is not re-requested');
  await act(async () => renderer!.unmount());
  console.log('PASS P330 paginator: remote end always re-checks the visible edge; no timers');
}

{
  const scroll = new FakeScroll();
  // Hidden after the trigger, so the paginator's own fill-the-viewport effect does not keep paginating.
  const back = new FakeAnchor(false);
  scroll.anchors = [back];
  const probe: PaginatorProbe = { rangeChanges: [], endCalls: [], results: [] };
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <PaginatorHarness probe={probe} scroll={scroll} initialRange={{ start: 200, end: 280 }} count={400} />,
    );
  });
  const observer = FakeIntersectionObserver.instances.at(-1)!;
  await act(async () => {
    observer.trigger(back);
    await Promise.resolve();
  });
  assert.deepEqual(probe.rangeChanges[0], { range: { start: 120, end: 280 }, preserveAnchor: true });
  // The sentinel is out of view after the commit: it is observed anew so its next state is reported.
  const callsAfterCommit = observer.observeCalls;
  assert.ok(callsAfterCommit >= 2, 'the top sentinel is re-observed after the range change');
  probe.rangeChanges.length = 0;
  await act(async () => {
    probe.scrollToItem?.(10);
    await Promise.resolve();
  });
  assert.equal(probe.rangeChanges[0].preserveAnchor, undefined, 'a focus jump does not hold the reader anchor');
  await act(async () => renderer!.unmount());
  console.log('PASS P330 paginator: scroll pagination asks for anchor preservation; focus jumps do not');
}

{
  // The top and the bottom load independently: a bottom edge that becomes visible while an older page is still
  // loading is requested at once.
  const scroll = new FakeScroll();
  const back = new FakeAnchor(true);
  const front = new FakeAnchor(true);
  back.setAttribute('data-paginator-anchor', Direction.Backward);
  front.setAttribute('data-paginator-anchor', Direction.Forward);
  scroll.anchors = [back, front];
  let release: () => void = () => undefined;
  const probe: PaginatorProbe = {
    rangeChanges: [],
    endCalls: [],
    results: [{ recheckVisibleEnd: false }, { recheckVisibleEnd: false }],
    hold: new Promise<void>((resolve) => { release = resolve; }),
  };
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <PaginatorHarness probe={probe} scroll={scroll} initialRange={{ start: 0, end: 80 }} count={80} />,
    );
  });
  scheduler.frames = [];
  const observer = FakeIntersectionObserver.instances.at(-1)!;
  await act(async () => { observer.trigger(back); await Promise.resolve(); });
  await act(async () => { observer.trigger(front); await Promise.resolve(); });
  assert.deepEqual(probe.endCalls, [true, false], 'the bottom edge does not wait for the older page');
  probe.hold = undefined;
  await act(async () => { release(); await Promise.resolve(); });
  await drainFrames();
  await act(async () => renderer!.unmount());
  console.log('PASS P330 paginator: the top and the bottom edge load independently');
}

{
  // The sentinel's offsetTop is relative to its positioned ancestor, not the scroll element; visibility is read
  // from bounding rects, so a visible sentinel is never reported as hidden (the A7 stall).
  const scroll = new FakeScroll();
  const sentinel = { offsetTop: 5_000, clientHeight: 40, getBoundingClientRect: () => rect(10, 40) };
  assert.equal(isIntersectingScrollView(scroll as unknown as HTMLElement, sentinel as unknown as HTMLElement), true);
  const below = { offsetTop: 0, clientHeight: 40, getBoundingClientRect: () => rect(900, 40) };
  assert.equal(isIntersectingScrollView(scroll as unknown as HTMLElement, below as unknown as HTMLElement), false);
  console.log('PASS P330 sentinel visibility: bounding rects, not offsetTop');
}

// --- C. the SDK page fetch/apply split and the live timeline rebuild --------------------------------------------
type Fixture = { responses: unknown[]; requests: string[] };
async function sdkRoom(fixture: Fixture) {
  const mx = sdk.createClient({
    baseUrl: 'http://isolated.invalid',
    userId: '@fixture:isolated',
    fetchFn: async (input: RequestInfo | URL) => {
      fixture.requests.push(String(input));
      const response = fixture.responses.shift();
      return new Response(JSON.stringify(response), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  const room = new sdk.Room('!fixture:isolated', mx, '@fixture:isolated', { timelineSupport: true });
  mx.store.storeRoom(room);
  return { mx, room };
}
const event = (id: string, seq: number) => ({
  event_id: id,
  type: 'm.room.message',
  sender: '@fixture:isolated',
  origin_server_ts: seq,
  room_id: '!fixture:isolated',
  content: { msgtype: 'm.text', body: id },
  unsigned: { routec_stream_seq: seq },
});

{
  const fixture: Fixture = {
    responses: [{ start: 'routec_s10', end: 'routec_s8', chunk: [event('$e9', 9), event('$e8', 8)] }],
    requests: [],
  };
  const { mx, room } = await sdkRoom(fixture);
  await room.addLiveEvents([10, 11].map((n) => new sdk.MatrixEvent(event(`$e${n}`, n))), {});
  const live = room.getLiveTimeline();
  live.setPaginationToken('routec_s10', sdk.Direction.Backward);
  const page = await fetchOysterunTimelinePage(mx, live, true, 80);
  assert.deepEqual(
    live.getEvents().map((item) => item.getId()),
    ['$e10', '$e11'],
    'the fetched page is not in the SDK timeline until it is applied',
  );
  assert.equal(isOysterunTimelinePageCurrent(room, page), true);
  assert.equal(applyOysterunTimelinePage(mx, room, page), true);
  assert.deepEqual(live.getEvents().map((item) => item.getId()), ['$e8', '$e9', '$e10', '$e11']);
  assert.equal(live.getPaginationToken(sdk.Direction.Backward), 'routec_s8');
  // A token that moved while a page was in flight makes that page stale.
  live.setPaginationToken('routec_s7', sdk.Direction.Backward);
  assert.equal(isOysterunTimelinePageCurrent(room, page), false);

  // End of history: the back token becomes null.
  fixture.responses.push({ start: 'routec_s7', end: 'routec_s7', chunk: [] });
  const last = await fetchOysterunTimelinePage(mx, live, true, 80);
  assert.equal(applyOysterunTimelinePage(mx, room, last), false);
  assert.equal(live.getPaginationToken(sdk.Direction.Backward), null);
  console.log('PASS P330 SDK page: fetch does not mutate, apply inserts once, stale and terminal tokens');
}

{
  // S-15: the page that reaches the start of history (the Host's has_more: false) ends it in the same apply that
  // inserts its events, so no extra empty page is needed while the loading rows are on screen.
  const fixture: Fixture = {
    responses: [{ start: 'routec_s10', end: 'routec_s8', chunk: [event('$e9', 9), event('$e8', 8)], has_more: false }],
    requests: [],
  };
  const { mx, room } = await sdkRoom(fixture);
  await room.addLiveEvents([10].map((n) => new sdk.MatrixEvent(event(`$e${n}`, n))), {});
  const live = room.getLiveTimeline();
  live.setPaginationToken('routec_s10', sdk.Direction.Backward);
  const page = await fetchOysterunTimelinePage(mx, live, true, 80);
  assert.equal(page.hasMore, false);
  assert.equal(applyOysterunTimelinePage(mx, room, page), false, 'the Host reported the start of history');
  assert.deepEqual(live.getEvents().map((item) => item.getId()), ['$e8', '$e9', '$e10']);
  assert.equal(live.getPaginationToken(sdk.Direction.Backward), null, 'no back token after the last page');
  assert.equal(fixture.requests.length, 1, 'no empty terminal page is requested');
  console.log('PASS P330 S-15: the last page ends history in the same apply (has_more: false)');
}

{
  // S-15: the history-start spacer part that lies above the viewport at the restored position is removed in the
  // same single scrollTop write as the anchor restore.
  const scroll = new FakeScroll();
  scroll.scrollTop = 300;
  watchWrites(scroll);
  const message = new FakeMessage('$anchor', 700, scroll);
  scroll.messages = [message];
  const anchor = captureOysterunTimelineAnchor(scroll as unknown as HTMLElement);
  assert.deepEqual(anchor, { eventId: '$anchor', offset: 400 });
  message.documentTop = 1_300; // a 600 px page was inserted above the reader's message
  let removed = 0;
  let anchoredValue = 0;
  restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor!, (target) => {
    // spacer at content top 0..225: at the restored scrollTop (900) all of it lies above the viewport
    removed = Math.min(225, Math.max(0, target - 0));
    message.documentTop -= removed;
    // a browser with scroll anchoring (Chromium) shifts scrollTop itself when the blank above shrinks
    const value = scroll.scrollTop;
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get: () => anchoredValue,
      set: (next: number) => { anchoredValue = next; scroll.writes += 1; },
    });
    anchoredValue = value - removed;
    return removed;
  });
  assert.equal(removed, 225);
  assert.equal(scroll.writes, 1, 'one scrollTop write for the restore and the spacer removal, with or without scroll anchoring');
  assert.equal(scroll.scrollTop, 675);
  assert.equal(message.getBoundingClientRect().top, 400, 'the reader stays in place');
  console.log('PASS P330 S-15: spacer above the viewport removed in the single restore write');
}

{
  const fixture: Fixture = {
    responses: [
      {
        start: 'routec_s8',
        end: 'routec_s4',
        chunk: [event('$e7', 7), event('$e6', 6), event('$e5', 5), event('$e4', 4)],
      },
    ],
    requests: [],
  };
  const { mx, room } = await sdkRoom(fixture);
  // A stale live timeline: it holds older events and one /sync event newer than the coming page ($e8).
  await room.addLiveEvents([1, 2, 3, 8].map((n) => new sdk.MatrixEvent(event(`$e${n}`, n))), {});
  // A separate focus timeline the SDK could not link.
  const timelineSet = room.getUnfilteredTimelineSet();
  const island = timelineSet.addTimeline();
  timelineSet.addEventsToTimeline([new sdk.MatrixEvent(event('$e6', 6))], true, false, island, null);
  let resetDuringRebuild: boolean | undefined;
  room.on(sdk.RoomEvent.TimelineReset, () => {
    resetDuringRebuild = isOysterunLiveTimelineRebuildInProgress(room.roomId);
  });
  const live = await rebuildOysterunLiveTimeline(mx, room, 80);
  assert.equal(resetDuringRebuild, true, 'the Chat boundary can tell its own rebuild from a /sync reset');
  assert.equal(isOysterunLiveTimelineRebuildInProgress(room.roomId), false);
  assert.equal(live, timelineSet.getLiveTimeline());
  assert.deepEqual(
    live.getEvents().map((item) => item.getId()),
    ['$e4', '$e5', '$e6', '$e7', '$e8'],
    'the latest Host page, then the newer /sync event carried over in stream order',
  );
  assert.deepEqual(timelineSet.getTimelines(), [live], 'the unlinked focus timeline is gone');
  assert.equal(live.getPaginationToken(sdk.Direction.Backward), 'routec_s4');
  assert.match(fixture.requests[0], /dir=b/);
  assert.doesNotMatch(fixture.requests[0], /from=/, 'the rebuild asks the Host for its latest page');
  console.log('PASS P330 live rebuild: latest Host page, newer live events kept, unlinked timelines dropped');
}

// --- D. R2-5: commits wait while a touch or its momentum is active -----------------------------------------------
{
  // iOS WebKit replaces a script scrollTop write made while a finger is down; the gate opens only after the last
  // finger lifts and the scroll position has held for two frames (momentum ended). It never writes scrollTop.
  scheduler.frames.length = 0;
  const gate = createOysterunTouchGestureGate();
  const listeners = new Map<string, (event: { touches: { length: number } }) => void>();
  const target = {
    addEventListener: (type: string, listener: (event: { touches: { length: number } }) => void) =>
      listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as Window;
  const scroll = new FakeScroll();
  watchWrites(scroll);
  const detach = gate.attach(target, () => scroll as unknown as HTMLElement);
  const touch = (type: string, fingers: number) => listeners.get(type)?.({ touches: { length: fingers } });
  const frame = async () => {
    const next = scheduler.frames.shift();
    next?.callback();
    await Promise.resolve();
  };
  assert.equal(gate.isIdle(), true);
  let released = false;
  await gate.whenIdle();
  touch('touchstart', 1);
  touch('touchstart', 2);
  gate.whenIdle().then(() => {
    released = true;
  });
  touch('touchend', 1);
  assert.equal(gate.isIdle(), false, 'one finger is still down');
  assert.equal(scheduler.frames.length, 0, 'nothing is scheduled while a finger is down');
  touch('touchend', 0);
  for (const top of [120, 260, 330]) {
    scroll.scrollTop = top;
    await frame();
    assert.equal(released, false, 'momentum is still moving the list');
  }
  await frame();
  assert.equal(released, false, 'one still frame is not enough');
  await frame();
  assert.equal(released, true, 'two still frames after the last finger lifted open the gate');
  assert.equal(gate.isIdle(), true);
  assert.equal(scheduler.timers.length, 0, 'no timers');
  // A new touch while settling keeps the gate closed; touchcancel ends a touch like touchend.
  released = false;
  touch('touchstart', 1);
  gate.whenIdle().then(() => {
    released = true;
  });
  touch('touchcancel', 0);
  touch('touchstart', 1);
  assert.equal(scheduler.frames.length, 0, 'a new touch cancels the settling frames');
  touch('touchend', 0);
  await frame();
  await frame();
  assert.equal(released, true);
  // Detaching releases any waiter, so a commit never waits on a gone page.
  released = false;
  touch('touchstart', 1);
  gate.whenIdle().then(() => {
    released = true;
  });
  detach();
  await Promise.resolve();
  assert.equal(released, true);
  assert.equal(listeners.size, 0);
  assert.equal(scroll.writes, 3, 'the gate itself never writes scrollTop; the three writes are the test moving the list');
  console.log('PASS P330 touch gate: commits wait for the last finger and the end of momentum; no timers, no writes');
}

// --- E. P410: leaving the bottom, this tab's own send, and pending local echoes across a live rebuild -------------
{
  const follow = 160;
  const leaves = (previousScrollTop: number | undefined, scrollTop: number, distanceFromBottom: number) =>
    oysterunScrollLeavesBottom({ previousScrollTop, scrollTop, distanceFromBottom, followDistance: follow });
  // (e) scrolled up 120 px: still at the bottom (160 px follow distance); 200 px: left.
  assert.equal(leaves(5_000, 4_880, 120), false, '120 px up stays within the 160 px follow distance');
  assert.equal(leaves(5_000, 4_800, 200), true, '200 px up leaves the bottom');
  // (d) momentum: a scroll event without input that moves up past the distance also leaves.
  assert.equal(leaves(4_900, 4_700, 300), true, 'momentum scrolling up leaves the bottom at once');
  // (a) the composer grew by more than 160 px in one step: scrollTop unchanged, distance grew -> not leaving.
  assert.equal(leaves(5_000, 5_000, 320), false, 'a composer that grew is not leaving');
  // (b) the Chat area got 365 px shorter (keyboard): scrollTop kept or raised, distance grew -> not leaving.
  assert.equal(leaves(5_000, 5_000, 365), false, 'a shorter Chat area is not leaving');
  assert.equal(leaves(5_000, 5_120, 245), false, 'scrollTop raised by the browser is not leaving');
  // The first scroll event has no previous position: never leaving.
  assert.equal(leaves(undefined, 4_000, 900), false);
  console.log('PASS P410 leave bottom: only scrolling up past 160 px; composer growth, shorter area, first event stay');
}

{
  // (f) a live arrival away from the bottom, this tab's own send or anyone else's (P456): the range end moves to the
  // live end within one page.
  const end = (linkedToLive: boolean, eventCount: number, rangeEnd: number) =>
    oysterunLiveArrivalRangeEnd({ linkedToLive, eventCount, rangeEnd, pageLimit: 80 });
  assert.equal(end(true, 431, 430), 431, 'one new row: drawn at the end');
  assert.equal(end(true, 431, 351), 431, 'exactly 80 short (rows dropped below the reader): drawn at the end');
  assert.equal(end(true, 431, 350), undefined, 'exactly 81 short: not extended');
  assert.equal(end(false, 120, 119), undefined, 'a historical timeline is reached by downward loading');
  assert.equal(end(true, 431, 431), undefined, 'already at the live end: nothing to draw, not counted again');

  // P456: one synchronous burst is decided once, after it: 80 new rows are drawn, 81 stay on downward loading.
  const afterBurst = (arrivals: number) => end(true, 400 + arrivals, 400);
  assert.equal(afterBurst(80), 480);
  assert.equal(afterBurst(81), undefined);

  // Rows appended below the reader do not move the reader's message: the anchor restore makes no write.
  const scroll = new FakeScroll();
  scroll.scrollTop = 2_000;
  watchWrites(scroll);
  scroll.messages = Array.from({ length: 30 }, (_, index) => new FakeMessage(`$m${index}`, index * 120, scroll));
  const anchor = captureOysterunTimelineAnchor(scroll as unknown as HTMLElement)!;
  scroll.messages.push(new FakeMessage('~local', 30 * 120, scroll), new FakeMessage('$later', 31 * 120, scroll));
  restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor);
  assert.equal(scroll.writes, 0, 'no scrollTop write: the reader stays (and the touch gate is not disturbed)');
  assert.deepEqual(captureOysterunTimelineAnchor(scroll as unknown as HTMLElement), anchor);
  console.log('PASS P410/P456 live arrival: range end to the live end within 80 rows, not 81; anchor unchanged, no scroll write');
}

{
  // P456: taller rows added below the reader while a finger is down (long message, tool card): the commit makes no
  // scroll write, which iOS WebKit would replace during a touch, and the reader's message stays where it is.
  const scroll = new FakeScroll();
  scroll.scrollTop = 2_000;
  watchWrites(scroll);
  scroll.messages = Array.from({ length: 30 }, (_, index) => new FakeMessage(`$m${index}`, index * 120, scroll));
  const gate = createOysterunTouchGestureGate();
  const listeners = new Map<string, (event: { touches: { length: number } }) => void>();
  const target = {
    addEventListener: (type: string, listener: (event: { touches: { length: number } }) => void) =>
      listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as Window;
  const detach = gate.attach(target, () => scroll as unknown as HTMLElement);
  listeners.get('touchstart')?.({ touches: { length: 1 } });
  assert.equal(gate.isIdle(), false, 'the finger is down');
  const anchor = captureOysterunTimelineAnchor(scroll as unknown as HTMLElement)!;
  scroll.messages.push(new FakeMessage('$long', 30 * 120, scroll, 4_000), new FakeMessage('$tool', 30 * 120 + 4_000, scroll, 900));
  restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor);
  assert.equal(scroll.writes, 0);
  assert.equal(scroll.scrollTop, 2_000);
  assert.deepEqual(captureOysterunTimelineAnchor(scroll as unknown as HTMLElement), anchor);
  detach();
  console.log('PASS P456 finger down: a long message and a tool card below the reader make no scroll write');
}

{
  // (f) Jump to Latest (live rebuild) while this tab's send is pending: the local echo stays at the end, once.
  const localEcho = async (room: sdk.Room, txnId: string) => {
    const pending = new sdk.MatrixEvent({
      type: 'm.room.message',
      sender: '@fixture:isolated',
      room_id: '!fixture:isolated',
      event_id: `~!fixture:isolated:${txnId}`,
      content: { msgtype: 'm.text', body: txnId },
      unsigned: { transaction_id: txnId },
    });
    pending.setTxnId(txnId);
    pending.setStatus(sdk.EventStatus.SENDING);
    room.addPendingEvent(pending, txnId);
    return pending;
  };
  const page = (chunk: unknown[]) => ({ start: 'routec_s9', end: 'routec_s6', chunk });

  const pendingFixture: Fixture = { responses: [page([event('$e8', 8), event('$e7', 7), event('$e6', 6)])], requests: [] };
  const first = await sdkRoom(pendingFixture);
  await first.room.addLiveEvents([1, 2].map((n) => new sdk.MatrixEvent(event(`$e${n}`, n))), {});
  const pending = await localEcho(first.room, 'txn1');
  const rebuilt = await rebuildOysterunLiveTimeline(first.mx, first.room, 80);
  assert.deepEqual(
    rebuilt.getEvents().map((item) => item.getId()),
    ['$e6', '$e7', '$e8', pending.getId()],
    'the pending local echo stays at the end of the rebuilt live timeline',
  );
  assert.equal(rebuilt.getEvents().at(-1), pending, 'the same event object, so the Host commit turns it confirmed in place');

  // The Host committed it while the page was loading: the page holds it, the echo is not added again.
  const committed = { ...event('$e9', 9), unsigned: { routec_stream_seq: 9, transaction_id: 'txn2' } };
  const committedFixture: Fixture = { responses: [page([committed, event('$e8', 8)])], requests: [] };
  const second = await sdkRoom(committedFixture);
  await localEcho(second.room, 'txn2');
  const rebuiltCommitted = await rebuildOysterunLiveTimeline(second.mx, second.room, 80);
  assert.deepEqual(
    rebuiltCommitted.getEvents().map((item) => item.getId()),
    ['$e8', '$e9'],
    'no duplicate when the loaded page already holds the transaction',
  );
  console.log('PASS P410 live rebuild: pending local echo kept at the end once; not duplicated once committed');
}

{
  // (f) Manager e653c31: a failed send, its resend, and a voice-input resend that reuses the transaction, with the
  // real matrix-js-sdk send path and the real Oysterun send adapter. The arrival listener is RoomTimeline's
  // useLiveEventArrive (a live RoomEvent.Timeline); the away-from-bottom rule is RoomTimeline's
  // (oysterunLiveArrivalRangeEnd). Each case counts range extensions and rows for the transaction.
  // The send adapter's Host client module reads the page (location, storage, document) when it loads: an isolated
  // jsdom page; keys the earlier sections already put on window stay as they are. This test makes no Host request.
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://isolated.invalid/app/sessions/p410/chat' });
  const page = ((globalThis as unknown as { window?: Record<string, unknown> }).window ??= {});
  for (const key of ['location', 'localStorage', 'sessionStorage', 'document', 'navigator', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'matchMedia', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']) {
    if (page[key] === undefined) {
      const value = (dom.window as unknown as Record<string, unknown>)[key];
      page[key] = typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(dom.window) : value;
    }
  }
  if (page.fetch === undefined) {
    page.fetch = async () => {
      throw new Error('P410 test: no Host requests');
    };
  }
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ['document', 'localStorage', 'sessionStorage', 'location']) {
    if (globals[key] === undefined) globals[key] = page[key];
  }
  const { sendOysterunMatrixMessage } = await import('../src/oysterun/OysterunSendAdapter');
  const roomId = '!send:isolated';
  const userId = '@fixture:isolated';
  const sendRoom = async () => {
    const replies: Array<{ status: number; body: unknown }> = [];
    const requests: string[] = [];
    const mx = sdk.createClient({
      baseUrl: 'http://isolated.invalid',
      userId,
      fetchFn: async (input: RequestInfo | URL) => {
        requests.push(String(input));
        const reply = replies.shift() ?? { status: 500, body: { errcode: 'M_UNKNOWN', error: 'unexpected request' } };
        return new Response(JSON.stringify(reply.body), {
          status: reply.status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const room = new sdk.Room(roomId, mx, userId, {
      timelineSupport: true,
      pendingEventOrdering: sdk.PendingEventOrdering.Chronological,
    });
    mx.store.storeRoom(room);
    await room.addLiveEvents(
      [1, 2, 3].map((n) => new sdk.MatrixEvent({ ...event(`$e${n}`, n), room_id: roomId })),
      {},
    );
    const live = room.getLiveTimeline();
    // Away from the bottom; the shown range ends at the live end (the reader's message lies above).
    const shown = { range: { start: 0, end: live.getEvents().length } };
    let extensions = 0;
    let ownArrivals = 0;
    room.on(sdk.RoomEvent.Timeline, (mEvent, eventRoom, _toStart, _removed, data) => {
      if (eventRoom?.roomId !== room.roomId || !data.liveEvent) return;
      ownArrivals += 1;
      const end = oysterunLiveArrivalRangeEnd({
        linkedToLive: true,
        eventCount: live.getEvents().length,
        rangeEnd: shown.range.end,
        pageLimit: 80,
      });
      if (end !== undefined) {
        shown.range = { start: shown.range.start, end };
        extensions += 1;
      }
    });
    const rows = (txnId: string) =>
      live.getEvents().filter((item) => item.getTxnId() === txnId || item.getUnsigned().transaction_id === txnId);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    return { mx, room, live, shown, replies, requests, rows, settle, counts: () => ({ extensions, ownArrivals }) };
  };
  const forbidden = { status: 403, body: { errcode: 'M_FORBIDDEN', error: 'Host unavailable' } };

  // The reader's message (fake geometry): a row that changes state in place moves nothing and writes nothing.
  const scroll = new FakeScroll();
  scroll.scrollTop = 600;
  watchWrites(scroll);
  scroll.messages = Array.from({ length: 12 }, (_, index) => new FakeMessage(`$m${index}`, index * 120, scroll));
  const anchor = captureOysterunTimelineAnchor(scroll as unknown as HTMLElement)!;

  // 1. A send that fails away from the bottom: extended once, exactly one row, in the failed (NOT_SENT) state.
  const failing = await sendRoom();
  failing.replies.push(forbidden);
  const failedSend = await failing.mx
    .sendMessage(roomId, { msgtype: 'm.text', body: 'p410 failing send' }, 'txnFail')
    .then(() => 'sent', (err: { errcode?: string }) => err.errcode);
  await failing.settle();
  assert.equal(failedSend, 'M_FORBIDDEN', 'the Host rejected the send');
  assert.deepEqual(failing.counts(), { extensions: 1, ownArrivals: 1 }, 'the local echo extended the range once');
  assert.equal(failing.shown.range.end, failing.live.getEvents().length, 'the failed row is inside the shown range');
  const [failedRow, ...extraFailed] = failing.rows('txnFail');
  assert.equal(extraFailed.length, 0, 'exactly one row for the failed send');
  assert.equal(failedRow.status, sdk.EventStatus.NOT_SENT, 'the row shows the send failure (P390/P374 text)');
  assert.equal(failing.live.getEvents().at(-1), failedRow, 'it is the last row');
  restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor);
  assert.equal(scroll.writes, 0, 'the reader stays (0 px, no scrollTop write)');

  // 2. Its resend uses the same transaction: no second extension, no second row; the commit turns the same row
  // confirmed in place (send response, then the /sync remote echo).
  failing.replies.push({ status: 200, body: { event_id: '$committed1' } });
  await failing.mx.resendEvent(failedRow, failing.room);
  await failing.settle();
  assert.deepEqual(failing.counts(), { extensions: 1, ownArrivals: 1 }, 'a resend is not a new own send');
  assert.deepEqual(failing.rows('txnFail'), [failedRow], 'still the same single row object');
  assert.equal(failedRow.getId(), '$committed1', 'the same row now carries the committed event ID');
  await failing.room.addLiveEvents(
    [
      new sdk.MatrixEvent({
        ...event('$committed1', 4),
        room_id: roomId,
        content: { msgtype: 'm.text', body: 'p410 failing send' },
        unsigned: { routec_stream_seq: 4, transaction_id: 'txnFail' },
      }),
    ],
    {},
  );
  await failing.settle();
  assert.equal(failing.rows('txnFail').length, 1, 'the remote echo does not add a second row');
  assert.equal(failing.live.getEvents().filter((item) => item.getId() === '$committed1').length, 1);
  assert.equal(failing.counts().extensions, 1, 'the commit does not extend the range again');
  assert.equal(failing.requests.filter((url) => /\/send\/m\.room\.message\/txnFail/.test(url)).length, 2, 'one PUT per attempt, same transaction');
  restoreOysterunTimelineAnchor(scroll as unknown as HTMLElement, anchor);
  assert.equal(scroll.writes, 0, 'still 0 px for the reader');

  // 3. A voice-input resend through the Oysterun send adapter with the reused transaction: not a new own send.
  const voice = await sendRoom();
  voice.replies.push(forbidden);
  const firstVoice = await sendOysterunMatrixMessage(voice.mx, roomId, { msgtype: 'm.text', body: 'p410 voice' }, {
    clientRequestId: 'voiceReq1',
    transactionId: 'voiceReq1',
  }).then(() => 'sent', (err: { errcode?: string }) => err.errcode);
  await voice.settle();
  assert.equal(firstVoice, 'M_FORBIDDEN');
  assert.deepEqual(voice.counts(), { extensions: 1, ownArrivals: 1 });
  const [voiceRow, ...extraVoice] = voice.rows('voiceReq1');
  assert.equal(extraVoice.length, 0);
  assert.equal(voiceRow.status, sdk.EventStatus.NOT_SENT);
  voice.replies.push({ status: 200, body: { event_id: '$voice1' } });
  await sendOysterunMatrixMessage(voice.mx, roomId, { msgtype: 'm.text', body: 'p410 voice' }, {
    clientRequestId: 'voiceReq1',
    transactionId: 'voiceReq1',
  });
  await voice.settle();
  assert.deepEqual(voice.counts(), { extensions: 1, ownArrivals: 1 }, 'the reused voice transaction is not a new send');
  assert.deepEqual(voice.rows('voiceReq1'), [voiceRow], 'no second row');
  assert.equal(voiceRow.getId(), '$voice1', 'committed in place');
  console.log('PASS P410 failure and resend: failed send extends once, one NOT_SENT row; resend and voice resend reuse it, commit in place; reader 0 px');
}
