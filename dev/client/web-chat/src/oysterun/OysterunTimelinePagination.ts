import {
  Direction,
  EventTimeline,
  IEvent,
  MatrixClient,
  MatrixEvent,
  Room,
  THREAD_RELATION_TYPE,
} from 'matrix-js-sdk';

// P330: one owner for keeping the reader's message in place when the rendered timeline changes, plus the page
// fetch/apply split that lets the SDK insert and the React range change land in the same synchronous commit.

export type OysterunTimelineAnchor = {
  eventId: string;
  offset: number;
};

const MESSAGE_SELECTOR = '[data-message-item][data-message-id]';

// The rendered message nearest the viewport centre, recorded by event ID and its offset from the viewport top.
export function captureOysterunTimelineAnchor(
  scrollElement: HTMLElement | null,
): OysterunTimelineAnchor | undefined {
  if (!scrollElement || scrollElement.clientHeight <= 0) return undefined;
  const viewport = scrollElement.getBoundingClientRect();
  const center = viewport.top + viewport.height / 2;
  let closest: { distance: number; anchor: OysterunTimelineAnchor } | undefined;
  scrollElement.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR).forEach((element) => {
    const eventId = element.getAttribute('data-message-id');
    if (!eventId) return;
    const rect = element.getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return;
    const distance = Math.abs(rect.top + rect.height / 2 - center);
    if (!closest || distance < closest.distance) {
      closest = { distance, anchor: { eventId, offset: rect.top - viewport.top } };
    }
  });
  return closest?.anchor;
}

// Applied once, in the layout phase of the commit that changed the rows, before the browser paints.
// beforeWrite may remove blank height that will lie above the viewport at the restored position (the history-start
// spacer) and returns how much it removed; that amount is folded into the same single scrollTop write.
export function restoreOysterunTimelineAnchor(
  scrollElement: HTMLElement | null,
  anchor: OysterunTimelineAnchor,
  beforeWrite?: (targetScrollTop: number) => number,
): number | undefined {
  if (!scrollElement) return undefined;
  const element = Array.from(scrollElement.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR)).find(
    (item) => item.getAttribute('data-message-id') === anchor.eventId,
  );
  if (!element) return undefined;
  const delta =
    element.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top - anchor.offset;
  // The position is read before beforeWrite changes any height and then assigned absolutely: a browser with scroll
  // anchoring (Chromium) moves scrollTop by itself when blank height above the viewport shrinks, and a relative
  // write would count that removal twice.
  const base = scrollElement.scrollTop;
  const removedAbove = beforeWrite ? beforeWrite(base + delta) : 0;
  const total = delta - removedAbove;
  if (Math.abs(total) >= 1 || removedAbove >= 1) {
    const target = scrollElement;
    target.scrollTop = base + total;
  }
  return delta;
}

// P330 R2-5 (P096 iOS paint): while a finger is on the screen, iOS WebKit's native touch scrolling replaces a script
// scrollTop write on the next frame, so a page committed during a touch shows older rows in place of the reader's
// message (diagnostic: the restore is applied synchronously and reverted by the next frame only while a touch is
// active). Commits therefore wait until no touch is active and the scroll position has held for two frames (any
// momentum has ended). Fetching is not gated; nothing is re-anchored and no correction runs after a commit.
// P410 (Owner 1A): a reader at the bottom leaves it only by scrolling up past the follow distance. A distance that
// grew because the Chat area got shorter or the composer grew (scrollTop kept or raised) is not leaving.
export function oysterunScrollLeavesBottom({
  previousScrollTop,
  scrollTop,
  distanceFromBottom,
  followDistance,
}: {
  previousScrollTop: number | undefined;
  scrollTop: number;
  distanceFromBottom: number;
  followDistance: number;
}): boolean {
  return (
    previousScrollTop !== undefined &&
    scrollTop < previousScrollTop &&
    distanceFromBottom > followDistance
  );
}

// P410 (requirement 2), P456 (requirement 1, 2): where a live arrival moves the shown range's end while the reader is
// away from the bottom: to the live end, when the shown timeline is linked to live and at most one page short of it.
// Otherwise the range is left as it is (a historical timeline, or a longer gap, is reached by the normal downward
// loading). A range already at the live end has nothing to draw, so an echo changing in place never counts twice.
export function oysterunLiveArrivalRangeEnd({
  linkedToLive,
  eventCount,
  rangeEnd,
  pageLimit,
}: {
  linkedToLive: boolean;
  eventCount: number;
  rangeEnd: number;
  pageLimit: number;
}): number | undefined {
  if (!linkedToLive || rangeEnd === eventCount || eventCount - rangeEnd > pageLimit) return undefined;
  return eventCount;
}

export type OysterunTouchGestureGate = {
  attach: (target: Window, getScrollElement: () => HTMLElement | null) => () => void;
  isIdle: () => boolean;
  whenIdle: () => Promise<void>;
};

export function createOysterunTouchGestureGate(): OysterunTouchGestureGate {
  let touches = 0;
  let settling = false;
  let frame: number | undefined;
  let waiters: Array<() => void> = [];
  let scrollElementOf: () => HTMLElement | null = () => null;
  const isIdle = () => touches === 0 && !settling;
  const release = () => {
    if (!isIdle()) return;
    const ready = waiters;
    waiters = [];
    ready.forEach((resolve) => resolve());
  };
  const stopSettling = () => {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    settling = false;
  };
  const settle = () => {
    stopSettling();
    settling = true;
    let last = scrollElementOf()?.scrollTop;
    let stillFrames = 0;
    const step = () => {
      const now = scrollElementOf()?.scrollTop;
      stillFrames = now === last ? stillFrames + 1 : 0;
      last = now;
      if (stillFrames >= 2) {
        frame = undefined;
        settling = false;
        release();
        return;
      }
      frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
  };
  const onTouchStart = (event: TouchEvent) => {
    stopSettling();
    touches = event.touches.length;
  };
  const onTouchEnd = (event: TouchEvent) => {
    touches = event.touches.length;
    if (touches === 0) settle();
  };
  return {
    attach(target, getScrollElement) {
      scrollElementOf = getScrollElement;
      const options = { capture: true, passive: true } as const;
      target.addEventListener('touchstart', onTouchStart, options);
      target.addEventListener('touchend', onTouchEnd, options);
      target.addEventListener('touchcancel', onTouchEnd, options);
      return () => {
        target.removeEventListener('touchstart', onTouchStart, options);
        target.removeEventListener('touchend', onTouchEnd, options);
        target.removeEventListener('touchcancel', onTouchEnd, options);
        stopSettling();
        touches = 0;
        release();
      };
    },
    isIdle,
    whenIdle: () => (isIdle() ? Promise.resolve() : new Promise<void>((resolve) => waiters.push(resolve))),
  };
}

export type OysterunTimelinePage = {
  timeline: EventTimeline;
  backwards: boolean;
  token: string | null;
  start: string;
  end?: string;
  chunk: Partial<IEvent>[];
  state?: Partial<IEvent>[];
  // The Host's has_more (Route C /messages): false when this page reaches the start of history.
  hasMore?: boolean;
};

// The Route C Host reports whether a /messages page has more events beyond it; matrix-js-sdk does not type it.
const hostHasMore = (response: unknown): boolean | undefined => {
  const value = (response as { has_more?: unknown }).has_more;
  return typeof value === 'boolean' ? value : undefined;
};

const unsafeProp = (value: unknown) =>
  value === '__proto__' || value === 'prototype' || value === 'constructor';
const safeEvent = (event: Partial<IEvent>) =>
  !(unsafeProp(event.room_id) || unsafeProp(event.sender) || unsafeProp(event.event_id));

// Fetch only. The SDK timeline is not touched until applyOysterunTimelinePage runs.
export async function fetchOysterunTimelinePage(
  mx: MatrixClient,
  timeline: EventTimeline,
  backwards: boolean,
  limit: number,
): Promise<OysterunTimelinePage> {
  const direction = backwards ? Direction.Backward : Direction.Forward;
  const token = timeline.getPaginationToken(direction);
  const response = await mx.createMessagesRequest(
    timeline.getRoomId() ?? '',
    token,
    limit,
    direction,
    timeline.getFilter(),
  );
  return {
    timeline,
    backwards,
    token,
    start: response.start,
    end: response.end,
    chunk: response.chunk,
    state: response.state,
    hasMore: hostHasMore(response),
  };
}

export function isOysterunTimelinePageCurrent(room: Room, page: OysterunTimelinePage): boolean {
  const direction = page.backwards ? Direction.Backward : Direction.Forward;
  return (
    page.timeline.getPaginationToken(direction) === page.token &&
    room.getUnfilteredTimelineSet().getTimelines().includes(page.timeline)
  );
}

// The same steps as matrix-js-sdk 38 MatrixClient.paginateEventTimeline (room branch), run synchronously by the
// caller in the same block as its React state update. Returns false when the Host reported the end of history.
export function applyOysterunTimelinePage(
  mx: MatrixClient,
  room: Room,
  page: OysterunTimelinePage,
): boolean {
  const direction = page.backwards ? Direction.Backward : Direction.Forward;
  const eventTimeline = page.timeline;
  if (page.state) {
    eventTimeline
      .getState(direction)
      ?.setUnknownStateEvents(page.state.filter(safeEvent).map(mx.getEventMapper()));
  }
  const matrixEvents = page.chunk.filter(safeEvent).map(mx.getEventMapper());
  const [timelineEvents, , unknownRelations] = room.partitionThreadedEvents(matrixEvents);
  eventTimeline
    .getTimelineSet()
    .addEventsToTimeline(timelineEvents, page.backwards, false, eventTimeline, page.end);
  mx.processAggregatedTimelineEvents(room, timelineEvents);
  mx.processThreadRoots(
    room,
    timelineEvents.filter((event) => event.getServerAggregatedRelation(THREAD_RELATION_TYPE.name)),
    false,
  );
  unknownRelations.forEach((event: MatrixEvent) => room.relations.aggregateChildEvent(event));
  // P330 (S-15): the page that reaches the start of history ends it in the same commit that inserts it, so the
  // loading rows give way to its own rows instead of to an extra empty page (which left only a blank to keep the
  // reader in place).
  const atEnd =
    page.end === undefined || page.end === page.start || (page.backwards && page.hasMore === false);
  if (page.backwards && atEnd) eventTimeline.setPaginationToken(null, direction);
  return !atEnd;
}

// R1-6: a focus or "Jump to Latest" must not depend on a live timeline that the SDK left stale (a /context
// timeline that overlapped it, or a limited sync that skipped events it already held). The latest Host page is
// fetched first; then, in one synchronous block, every timeline is reset and the new live timeline is filled, so
// it holds the Host's newest events and links to later /sync results. Live events that /sync delivered while the
// page was in flight are newer than the page by Host stream order and are carried over to its end.
let rebuildingRoomId: string | undefined;

export function isOysterunLiveTimelineRebuildInProgress(roomId: string): boolean {
  return rebuildingRoomId === roomId;
}

const routeCStreamSeq = (unsigned: unknown): number => {
  const seq = (unsigned as { routec_stream_seq?: unknown } | undefined)?.routec_stream_seq;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) {
    throw new Error('Route C event is missing unsigned.routec_stream_seq');
  }
  return seq;
};

export async function rebuildOysterunLiveTimeline(
  mx: MatrixClient,
  room: Room,
  limit: number,
): Promise<EventTimeline> {
  const timelineSet = room.getUnfilteredTimelineSet();
  const response = await mx.createMessagesRequest(
    room.roomId,
    null,
    limit,
    Direction.Backward,
    timelineSet.getLiveTimeline().getFilter(),
  );
  const pageNewestSeq = response.chunk.reduce(
    (newest, event) => Math.max(newest, routeCStreamSeq(event.unsigned)),
    0,
  );
  const carried = timelineSet
    .getLiveTimeline()
    .getEvents()
    .filter((event) => event.getId()?.startsWith('$'))
    .filter((event) => routeCStreamSeq(event.getUnsigned()) > pageNewestSeq);
  // P410: this tab's pending local echoes stay at the end of the rebuilt live timeline, so the Host commit later
  // turns the same row confirmed in place (before, the row disappeared until the commit). One the page already
  // holds (committed while the page was loading) is not carried.
  const pageTransactionIds = new Set<string>();
  response.chunk.forEach((event: IEvent) => {
    const txnId = (event.unsigned as { transaction_id?: unknown } | undefined)?.transaction_id;
    if (typeof txnId === 'string') pageTransactionIds.add(txnId);
  });
  const carriedLocal = timelineSet
    .getLiveTimeline()
    .getEvents()
    .filter(
      (event: MatrixEvent) =>
        event.status !== null &&
        !pageTransactionIds.has(event.getUnsigned().transaction_id ?? event.getTxnId() ?? ''),
    );
  rebuildingRoomId = room.roomId;
  try {
    room.resetLiveTimeline(response.end ?? null, null);
  } finally {
    rebuildingRoomId = undefined;
  }
  const liveTimeline = timelineSet.getLiveTimeline();
  applyOysterunTimelinePage(mx, room, {
    timeline: liveTimeline,
    backwards: true,
    token: null,
    start: response.start,
    end: response.end,
    chunk: response.chunk,
    state: response.state,
    hasMore: hostHasMore(response),
  });
  carried.forEach((event) => timelineSet.addLiveEvent(event, { addToState: false }));
  carriedLocal.forEach((event: MatrixEvent) =>
    timelineSet.addEventToTimeline(event, liveTimeline, {
      toStartOfTimeline: false,
      addToState: false,
    }),
  );
  return liveTimeline;
}
