import assert from 'node:assert/strict';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  Direction,
  type ItemRange,
  type RemotePaginationEndResult,
  useVirtualPaginator,
} from '../src/app/hooks/useVirtualPaginator';
import {
  isOysterunRouteCRemotePaginationTransactionEnabled,
  useOysterunIOSRemotePaginationTransaction,
} from '../src/oysterun/useOysterunIOSRemotePaginationTransaction';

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

  hasWork(): boolean {
    return this.frames.length > 0 || this.timers.length > 0;
  }

  takeNext(): (() => void) | undefined {
    const scheduled = this.frames.shift() ?? this.timers.shift();
    return scheduled?.callback;
  }
}

class FakeElement {
  attributes = new Map<string, string>();

  dataset: Record<string, string> = {};

  offsetTop = Number.POSITIVE_INFINITY;

  clientHeight = 1;

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
}

class FakeMessageElement extends FakeElement {
  constructor(
    readonly eventId: string,
    public top: number,
    readonly height = 40,
  ) {
    super();
    this.setAttribute('data-message-id', eventId);
    this.setAttribute('data-message-item', 'true');
  }

  getBoundingClientRect() {
    return {
      top: this.top,
      bottom: this.top + this.height,
      height: this.height,
      left: 0,
      right: 320,
      width: 320,
      x: 0,
      y: this.top,
      toJSON: () => ({}),
    };
  }
}

class FakeScrollElement extends FakeElement {
  scrollTop = 0;

  scrollHeight = 2_000;

  clientHeight = 500;

  offsetHeight = 500;

  offsetTop = 0;

  messages: FakeMessageElement[] = [];

  paginatorAnchors: FakeElement[] = [];

  querySelectorAll<T>(_selector: string): T[] {
    return this.messages as T[];
  }

  querySelector<T>(selector: string): T | null {
    const direction = selector.includes(`\"${Direction.Backward}\"`)
      ? Direction.Backward
      : selector.includes(`\"${Direction.Forward}\"`)
        ? Direction.Forward
        : null;
    if (!direction) return null;
    return (this.paginatorAnchors.find(
      (anchor) => anchor.getAttribute('data-paginator-anchor') === direction,
    ) ?? null) as T | null;
  }

  getBoundingClientRect() {
    return {
      top: 0,
      bottom: this.clientHeight,
      height: this.clientHeight,
      left: 0,
      right: 320,
      width: 320,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  }

  scrollTo({ top }: { top?: number }): void {
    if (typeof top === 'number') this.scrollTop = top;
  }
}

class FakeScrollAwareMessageElement extends FakeMessageElement {
  constructor(
    eventId: string,
    public documentTop: number,
    readonly scrollOwner: FakeScrollElement,
    height = 40,
  ) {
    super(eventId, documentTop, height);
  }

  getBoundingClientRect() {
    const top = this.documentTop - this.scrollOwner.scrollTop;
    return {
      top,
      bottom: top + this.height,
      height: this.height,
      left: 0,
      right: 320,
      width: 320,
      x: 0,
      y: top,
      toJSON: () => ({}),
    };
  }
}

type FakeIntersectionEntry = {
  target: FakeElement;
  isIntersecting: boolean;
};

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];

  observed = new Set<FakeElement>();

  constructor(readonly callback: (entries: FakeIntersectionEntry[]) => void) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(element: FakeElement): void {
    this.observed.add(element);
  }

  unobserve(element: FakeElement): void {
    this.observed.delete(element);
  }

  disconnect(): void {
    this.observed.clear();
  }

  trigger(element: FakeElement): void {
    this.callback([{ target: element, isIntersecting: true }]);
  }
}

type FetchMode =
  | 'success'
  | 'missing-anchor'
  | 'offset-blocked'
  | 'unmaterialized'
  | 'no-change'
  | 'reject'
  | 'missing-scroll'
  | 'response-during-wheel'
  | 'response-during-touch'
  | 'retained-outside-range'
  | 'passive-precommit-scroll-reset'
  | 'correctable-commit-offset';

type Controller = {
  scroll: FakeScrollElement | null;
  routeCChatShell: boolean;
  modeQueue: FetchMode[];
  fetchCalls: number;
  settlementCount: number;
  settlementResults: RemotePaginationEndResult[];
  layoutCommitAnchorOffsets: number[];
  materializeAnchorShiftPx: number;
  currentRange: ItemRange;
  events: string[];
  current?: {
    triggerBackward: () => void;
    triggerForward: () => void;
    setScope: (scope: string) => void;
    handleWheel: () => void;
    setBackwardAnchorVisible: () => void;
  };
};

const scheduler = new DeterministicScheduler();
const browserWindow = {
  requestAnimationFrame: scheduler.requestAnimationFrame,
  cancelAnimationFrame: scheduler.cancelAnimationFrame,
  setTimeout: scheduler.setTimeout,
  clearTimeout: scheduler.clearTimeout,
};
Object.assign(globalThis, {
  window: browserWindow,
  IntersectionObserver: FakeIntersectionObserver,
});

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function drainScheduler(limit = 100): Promise<void> {
  let steps = 0;
  while (scheduler.hasWork()) {
    assert(steps < limit, `deterministic scheduler exceeded ${limit} steps`);
    const callback = scheduler.takeNext();
    await act(async () => {
      callback?.();
      await Promise.resolve();
    });
    steps += 1;
  }
  await flushMicrotasks();
}

function Harness({ controller }: { controller: Controller }) {
  const [scope, setScope] = useState('room-a');
  const [layout, setLayout] = useState<{ range: ItemRange; count: number }>({
    range: { start: 0, end: 80 },
    count: 80,
  });
  const scroll = controller.scroll;
  const getScrollElement = useCallback(
    () => controller.scroll as unknown as HTMLElement | null,
    [controller, scroll],
  );
  const transactionEnabled = isOysterunRouteCRemotePaginationTransactionEnabled(
    controller.routeCChatShell,
  );
  const transaction = useOysterunIOSRemotePaginationTransaction({
    enabled: transactionEnabled,
    scopeKey: scope,
    range: layout.range,
    count: layout.count,
    getScrollElement,
  });
  controller.currentRange = layout.range;
  const fetchPage = useCallback(
    async (backwards: boolean) => {
      controller.fetchCalls += 1;
      const mode = controller.modeQueue.shift() ?? 'no-change';
      if (mode === 'reject') throw new Error('P081 deterministic fetch rejection');
      if (mode === 'no-change') return false;
      if (mode === 'missing-scroll') controller.scroll = null;
      if (mode === 'missing-anchor' && controller.scroll) controller.scroll.messages = [];
      if (mode === 'offset-blocked' && controller.scroll) {
        controller.scroll.messages.forEach((message) => {
          message.top = 320;
        });
      }
      if (
        (mode === 'response-during-wheel' || mode === 'response-during-touch') &&
        controller.scroll
      ) {
        const requestAnchor = controller.scroll.messages.find(
          (message) => message.eventId === '$request-anchor',
        );
        const inputAnchor = controller.scroll.messages.find(
          (message) => message.eventId === '$input-anchor',
        );
        assert(requestAnchor, `${mode} request anchor`);
        assert(inputAnchor, `${mode} input anchor`);
        requestAnchor.top = 450;
        inputAnchor.top = 200;
        if (mode === 'response-during-wheel') {
          transaction.handleWheel({} as React.WheelEvent<HTMLElement>);
          await transaction.beforeRemoteCommit();
        } else {
          transaction.handleTouchStart({} as React.TouchEvent<HTMLElement>);
          const beforeCommit = transaction.beforeRemoteCommit();
          window.requestAnimationFrame(() =>
            transaction.handleTouchEnd({} as React.TouchEvent<HTMLElement>),
          );
          await beforeCommit;
        }
      }
      if (mode === 'correctable-commit-offset' && controller.scroll) {
        await transaction.beforeRemoteCommit();
        controller.scroll.messages.forEach((message) => {
          assert(
            message instanceof FakeScrollAwareMessageElement,
            'correctable commit fixture must use a scroll-aware anchor',
          );
          message.documentTop += 1_000;
        });
      }
      if (mode === 'passive-precommit-scroll-reset' && controller.scroll) {
        controller.scroll.scrollTop = 0;
        await transaction.beforeRemoteCommit();
        controller.scroll.messages.forEach((message) => {
          assert(
            message instanceof FakeScrollAwareMessageElement,
            'passive reset fixture must use a scroll-aware anchor',
          );
          message.documentTop += 1_000;
        });
      }
      if (mode !== 'unmaterialized') {
        const page = backwards
          ? [`$older-${controller.fetchCalls}-1`, `$older-${controller.fetchCalls}-2`]
          : [`$newer-${controller.fetchCalls}-1`, `$newer-${controller.fetchCalls}-2`];
        controller.events = backwards
          ? [...page, ...controller.events]
          : [...controller.events, ...page];
        setLayout((current) => {
          const nextCount = current.count + page.length;
          return {
            range:
              mode === 'retained-outside-range'
                ? backwards
                  ? { start: page.length, end: nextCount }
                  : { start: 0, end: current.count }
                : { start: 0, end: current.range.end + page.length },
            count: nextCount,
          };
        });
      }
      return true;
    },
    [controller],
  );
  const paginateRemote = transaction.paginateRemote;
  const handleEnd = useCallback(
    (backwards: boolean) => {
      const result = paginateRemote(backwards, fetchPage);
      result?.then((outcome) => {
        controller.settlementCount += 1;
        controller.settlementResults.push(outcome ?? { autoFill: false });
      });
      return result;
    },
    [controller, fetchPage, paginateRemote],
  );
  const handleRangeChange = useCallback(
    (range: ItemRange) => {
      if (
        range.start === 0 &&
        controller.currentRange.start > 0 &&
        controller.materializeAnchorShiftPx !== 0 &&
        controller.scroll
      ) {
        controller.scroll.messages.forEach((message) => {
          assert(
            message instanceof FakeScrollAwareMessageElement,
            'retained materialization fixture must use a scroll-aware anchor',
          );
          message.documentTop += controller.materializeAnchorShiftPx;
        });
        controller.materializeAnchorShiftPx = 0;
      }
      setLayout((current) => ({ ...current, range }));
    },
    [controller],
  );
  const getItemElement = useCallback(() => undefined, []);
  const paginator = useVirtualPaginator({
    count: layout.count,
    limit: 80,
    range: layout.range,
    onRangeChange: handleRangeChange,
    getScrollElement,
    getItemElement,
    onEnd: handleEnd,
    remoteEndTransaction: transactionEnabled,
  });
  const backwardAnchor = useMemo(() => new FakeElement(), [scope]);
  const forwardAnchor = useMemo(() => new FakeElement(), [scope]);
  useLayoutEffect(() => {
    if (layout.count <= 80 || !controller.scroll) return;
    const transactionAnchorEventId =
      controller.scroll.dataset.oysterunRoutecIosRemotePaginationAnchorEventId;
    if (!transactionAnchorEventId) return;
    const transactionAnchor = controller.scroll.messages.find(
      (message) => message.eventId === transactionAnchorEventId,
    );
    if (!transactionAnchor) return;
    controller.layoutCommitAnchorOffsets.push(transactionAnchor.getBoundingClientRect().top);
  }, [controller, layout.count]);
  useEffect(() => {
    controller.scroll?.paginatorAnchors.push(backwardAnchor, forwardAnchor);
    paginator.observeBackAnchor(backwardAnchor as unknown as HTMLElement);
    paginator.observeFrontAnchor(forwardAnchor as unknown as HTMLElement);
    controller.current = {
      triggerBackward: () => {
        const observer = FakeIntersectionObserver.instances.at(-1);
        assert(observer, 'paginator observer must exist');
        observer.trigger(backwardAnchor);
      },
      triggerForward: () => {
        const observer = FakeIntersectionObserver.instances.at(-1);
        assert(observer, 'paginator observer must exist');
        observer.trigger(forwardAnchor);
      },
      setScope,
      handleWheel: () => transaction.handleWheel({} as React.WheelEvent<HTMLElement>),
      setBackwardAnchorVisible: () => {
        backwardAnchor.offsetTop = controller.scroll?.scrollTop ?? 0;
      },
    };
  }, [backwardAnchor, controller, forwardAnchor, paginator, scope, transaction]);
  return null;
}

{
  const { controller, renderer } = await createHarness(['success'], false, false);
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, 'non-Route C paginator must retain its existing fetch');
  assert.equal(
    controller.scroll?.dataset.oysterunRoutecIosRemotePagination,
    undefined,
    'non-Route C paginator must not create a Route C transaction proof',
  );
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['response-during-touch']);
  assert(controller.scroll, 'response-during-touch scroll');
  controller.scroll.messages = [
    new FakeMessageElement('$request-anchor', 220),
    new FakeMessageElement('$input-anchor', 100),
  ];
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, 'response-during-touch fetch count');
  assert.equal(controller.settlementCount, 1, 'response-during-touch settlement count');
  assert.equal(
    controller.scroll.dataset.oysterunRoutecIosRemotePaginationAnchorEventId,
    '$input-anchor',
    'touch release must rebase to the input-adjusted visible anchor before commit',
  );
  assert.equal(
    controller.scroll.dataset.oysterunRoutecIosRemotePagination,
    'verified',
    'response-during-touch must settle exactly once',
  );
  renderer.unmount();
}

assert.equal(
  isOysterunRouteCRemotePaginationTransactionEnabled(true),
  true,
  'Route C mobile web and desktop web must activate the remote pagination transaction',
);
assert.equal(
  isOysterunRouteCRemotePaginationTransactionEnabled(false),
  false,
  'non-Route C timelines must retain their existing paginator contract',
);

{
  const { controller, renderer } = await createHarness(['response-during-wheel']);
  assert(controller.scroll, 'response-during-wheel scroll');
  controller.scroll.messages = [
    new FakeMessageElement('$request-anchor', 220),
    new FakeMessageElement('$input-anchor', 100),
  ];
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, 'response-during-wheel fetch count');
  assert.equal(controller.settlementCount, 1, 'response-during-wheel settlement count');
  assert.equal(
    controller.scroll.dataset.oysterunRoutecIosRemotePaginationAnchorEventId,
    '$input-anchor',
    'the pre-commit transaction must rebase to the input-adjusted visible anchor',
  );
  assert.equal(
    controller.scroll.dataset.oysterunRoutecIosRemotePagination,
    'verified',
    'response-during-wheel must settle instead of leaving the paginator pending',
  );
  assert.deepEqual(
    controller.events,
    ['$older-1-1', '$older-1-2', '$existing-1', '$existing-2'],
    'response-during-wheel must prepend the fetched page exactly once',
  );
  renderer.unmount();
}

async function createHarness(modeQueue: FetchMode[], fitsViewport = false, routeCChatShell = true) {
  scheduler.frames = [];
  scheduler.timers = [];
  FakeIntersectionObserver.instances = [];
  const scroll = new FakeScrollElement();
  scroll.messages = [new FakeMessageElement('$anchor', 100)];
  if (fitsViewport) scroll.scrollHeight = scroll.clientHeight;
  const controller: Controller = {
    scroll,
    routeCChatShell,
    modeQueue: [...modeQueue],
    fetchCalls: 0,
    settlementCount: 0,
    settlementResults: [],
    layoutCommitAnchorOffsets: [],
    materializeAnchorShiftPx: 0,
    currentRange: { start: 0, end: 80 },
    events: ['$existing-1', '$existing-2'],
  };
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Harness controller={controller} />);
    await Promise.resolve();
  });
  await flushMicrotasks();
  assert(controller.current, 'harness controller must be ready');
  return { controller, renderer: renderer! };
}

{
  const { controller, renderer } = await createHarness(['retained-outside-range']);
  assert(controller.scroll, 'retained remote page scroll');
  controller.scroll.messages = [
    new FakeScrollAwareMessageElement('$retained-anchor', 220, controller.scroll),
  ];
  controller.materializeAnchorShiftPx = 1_000;
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  const firstRetainedPageCheck = scheduler.takeNext();
  assert(
    firstRetainedPageCheck,
    'retained remote page must schedule its first materialization check',
  );
  await act(async () => {
    firstRetainedPageCheck();
    await Promise.resolve();
  });
  assert.equal(
    controller.settlementCount,
    0,
    'retained remote page must remain pending until its anchor is materialized and stable',
  );
  assert.equal(
    controller.currentRange.start,
    0,
    'the pending transaction must materialize the retained earlier page before settlement',
  );
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  assert.equal(
    controller.fetchCalls,
    1,
    'a retained page awaiting anchor verification must suppress sentinel re-entry',
  );
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, 'retained remote page must not issue a duplicate fetch');
  assert.equal(controller.settlementCount, 1, 'retained remote page must settle exactly once');
  assert.equal(
    'continueLocal' in (controller.settlementResults[0] ?? {}),
    false,
    'materialization must complete inside the original transaction instead of after release',
  );
  assert.equal(
    controller.currentRange.start,
    0,
    'local paginator re-entry must materialize the retained earlier page',
  );
  assert.equal(
    controller.scroll.scrollTop,
    1_000,
    'the retained page must restore the original anchor before terminal settlement',
  );
  assert.equal(
    controller.scroll.messages[0]?.getBoundingClientRect().top,
    220,
    'the restored anchor must remain at its original viewport offset after stable checks',
  );
  assert.equal(
    controller.scroll?.dataset.oysterunRoutecIosRemotePagination,
    'verified',
    'retained remote page must release the pending transaction',
  );
  controller.modeQueue.push('retained-outside-range');
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 2, 'a second retained page must issue one new request');
  assert.equal(controller.settlementCount, 2, 'each retained page must settle exactly once');
  assert.equal(controller.currentRange.start, 0, 'each retained earlier page must materialize');
  assert.equal(
    new Set(controller.events).size,
    controller.events.length,
    'multiple retained pages must preserve exactly-once event identity',
  );
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['retained-outside-range', 'no-change']);
  controller.current?.setBackwardAnchorVisible();
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(
    controller.fetchCalls,
    2,
    'verified transaction must recheck a still-visible sentinel after releasing pending state',
  );
  assert.equal(
    controller.settlementCount,
    2,
    'the bounded visible-sentinel recheck must settle without a duplicate request loop',
  );
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['retained-outside-range']);
  await act(async () => {
    controller.current?.triggerForward();
    await Promise.resolve();
  });
  const firstForwardRetainedPageCheck = scheduler.takeNext();
  assert(
    firstForwardRetainedPageCheck,
    'retained newer page must schedule its first materialization check',
  );
  await act(async () => {
    firstForwardRetainedPageCheck();
    await Promise.resolve();
  });
  assert.equal(
    controller.settlementCount,
    0,
    'retained newer page must remain pending until its range is materialized and stable',
  );
  assert.equal(controller.currentRange.end, 82, 'the retained newer page must materialize');
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, 'retained newer page must issue one request');
  assert.equal(controller.settlementCount, 1, 'retained newer page must settle exactly once');
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['correctable-commit-offset']);
  assert(controller.scroll, 'correctable commit scroll');
  controller.scroll.messages = [
    new FakeScrollAwareMessageElement('$commit-anchor', 220, controller.scroll),
  ];
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, 'correctable commit fetch count');
  assert.equal(controller.settlementCount, 1, 'correctable commit settlement count');
  assert.equal(
    controller.layoutCommitAnchorOffsets[0],
    220,
    'the transaction must correct the committed prepend before the component layout effect returns',
  );
  assert.equal(
    controller.scroll.scrollTop,
    1_000,
    'the layout transaction must apply exact anchor error',
  );
  assert.equal(
    controller.scroll.dataset.oysterunRoutecIosRemotePagination,
    'verified',
    'pre-paint correction must still reach one verified terminal result',
  );
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['passive-precommit-scroll-reset']);
  assert(controller.scroll, 'passive pre-commit reset scroll');
  controller.scroll.scrollTop = 180;
  controller.scroll.messages = [
    new FakeScrollAwareMessageElement('$passive-reset-anchor', 237, controller.scroll),
  ];
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, 'passive pre-commit reset fetch count');
  assert.equal(controller.settlementCount, 1, 'passive pre-commit reset settlement count');
  assert.equal(
    controller.scroll.scrollTop,
    1_180,
    'a programmatic pre-commit scroll reset must not overwrite the request-time anchor',
  );
  assert.equal(
    controller.scroll.messages[0]?.getBoundingClientRect().top,
    57,
    'the request-time viewport offset must survive the remote prepend',
  );
  assert.equal(
    controller.scroll.dataset.oysterunRoutecIosRemotePagination,
    'verified',
    'the preserved request-time anchor must settle as verified',
  );
  renderer.unmount();
}

async function proveTerminalFailure(mode: FetchMode, expectedProof?: string) {
  const { controller, renderer } = await createHarness([mode, 'no-change']);
  await act(async () => {
    controller.current?.triggerBackward();
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  assert.equal(controller.fetchCalls, 1, `${mode} must suppress duplicate sentinel fetch`);
  await drainScheduler();
  assert.equal(controller.settlementCount, 1, `${mode} must settle exactly once`);
  if (expectedProof) {
    assert.equal(
      controller.scroll?.dataset.oysterunRoutecIosRemotePagination,
      expectedProof,
      `${mode} terminal proof`,
    );
  }
  const uniqueEvents = new Set(controller.events);
  assert.equal(uniqueEvents.size, controller.events.length, `${mode} must keep events unique`);
  if (mode !== 'reject' && mode !== 'no-change' && mode !== 'unmaterialized') {
    assert.deepEqual(
      controller.events,
      ['$older-1-1', '$older-1-2', '$existing-1', '$existing-2'],
      `${mode} must preserve fetched event order exactly once`,
    );
  }
  if (mode === 'missing-scroll') {
    controller.scroll = new FakeScrollElement();
    controller.scroll.messages = [new FakeMessageElement('$retry-anchor', 100)];
  }
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 2, `${mode} must release pending for retry`);
  assert.equal(controller.settlementCount, 2, `${mode} retry must settle once`);
  renderer.unmount();
}

await proveTerminalFailure('missing-anchor', 'blocked');
await proveTerminalFailure('offset-blocked', 'blocked');
await proveTerminalFailure('unmaterialized', 'blocked');
await proveTerminalFailure('reject', 'blocked');
await proveTerminalFailure('missing-scroll');

for (const mode of ['success', 'no-change'] as FetchMode[]) {
  const { controller, renderer } = await createHarness([mode]);
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 1, `${mode} fetch count`);
  assert.equal(controller.settlementCount, 1, `${mode} settlement count`);
  assert.equal(
    controller.scroll?.dataset.oysterunRoutecIosRemotePagination,
    'verified',
    `${mode} must end with verified proof`,
  );
  if (mode === 'success') {
    assert.deepEqual(
      controller.events,
      ['$older-1-1', '$older-1-2', '$existing-1', '$existing-2'],
      'success must preserve fetched event order exactly once',
    );
  }
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['offset-blocked', 'success']);
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(
    controller.scroll?.dataset.oysterunRoutecIosRemotePagination,
    'blocked',
    'blocked backward transaction must terminate',
  );
  await act(async () => {
    controller.current?.triggerForward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 2, 'direction reversal must start one fresh request');
  assert.equal(controller.settlementCount, 2, 'direction reversal must settle exactly once');
  assert.deepEqual(
    controller.events,
    ['$older-1-1', '$older-1-2', '$existing-1', '$existing-2', '$newer-2-1', '$newer-2-2'],
    'direction reversal must not drop, duplicate, or reorder either page',
  );
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['success', 'no-change'], true);
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  await drainScheduler();
  assert.equal(controller.fetchCalls, 2, 'auto-fill must request at most one bounded follow-up');
  assert.equal(controller.settlementCount, 2, 'auto-fill follow-up must settle');
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['unmaterialized']);
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  controller.current?.setScope('room-b');
  await flushMicrotasks();
  assert.equal(controller.settlementCount, 1, 'scope change must settle old transaction once');
  renderer.unmount();
}

{
  const { controller, renderer } = await createHarness(['unmaterialized']);
  await act(async () => {
    controller.current?.triggerBackward();
    await Promise.resolve();
  });
  renderer.unmount();
  await flushMicrotasks();
  assert.equal(controller.settlementCount, 1, 'unmount must settle active transaction once');
  await drainScheduler();
  assert.equal(controller.settlementCount, 1, 'stale callbacks after unmount must not resettle');
}

assert.equal(
  new Set(FakeIntersectionObserver.instances).size,
  FakeIntersectionObserver.instances.length,
  'observer instances must remain distinct',
);
console.log('PASS P081 real hook and virtual paginator terminal lifecycle');
