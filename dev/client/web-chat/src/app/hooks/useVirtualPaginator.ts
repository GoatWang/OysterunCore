import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { OnIntersectionCallback, useIntersectionObserver } from './useIntersectionObserver';
import {
  canFitInScrollView,
  getScrollInfo,
  isInScrollView,
  isIntersectingScrollView,
} from '../utils/dom';

const PAGINATOR_ANCHOR_ATTR = 'data-paginator-anchor';

export enum Direction {
  Backward = 'B',
  Forward = 'F',
}

export type ItemRange = {
  start: number;
  end: number;
};

export type ScrollToOptions = {
  offset?: number;
  align?: 'start' | 'center' | 'end';
  behavior?: 'auto' | 'instant' | 'smooth';
  stopInView?: boolean;
};

/**
 * Scrolls the page to a specified element in the DOM.
 *
 * @param {HTMLElement} element - The DOM element to scroll to.
 * @param {ScrollToOptions} [opts] - Optional configuration for the scroll behavior (e.g., smooth scrolling, alignment).
 * @returns {boolean} - Returns `true` if the scroll was successful, otherwise returns `false`.
 */
export type ScrollToElement = (element: HTMLElement, opts?: ScrollToOptions) => boolean;

/**
 * Scrolls the page to an item at the specified index within a scrollable container.
 *
 * @param {number} index - The index of the item to scroll to.
 * @param {ScrollToOptions} [opts] - Optional configuration for the scroll behavior (e.g., smooth scrolling, alignment).
 * @returns {boolean} - Returns `true` if the scroll was successful, otherwise returns `false`.
 */
export type ScrollToItem = (index: number, opts?: ScrollToOptions) => boolean;

// P330: a remote page has committed (or the edge produced nothing new); the paginator re-checks the edge
// sentinel and keeps loading while it is visible.
export type RemotePaginationEndResult = {
  recheckVisibleEnd: boolean;
};

type HandleObserveAnchor = (element: HTMLElement | null) => void;

type VirtualPaginatorOptions<TScrollElement extends HTMLElement> = {
  count: number;
  limit: number;
  range: ItemRange;
  // preserveAnchor: the change comes from scroll pagination, so the reader's message must stay in place.
  onRangeChange: (range: ItemRange, preserveAnchor?: boolean) => void;
  getScrollElement: () => TScrollElement | null;
  getItemElement: (index: number) => HTMLElement | undefined;
  onEnd?: (back: boolean) => void | Promise<RemotePaginationEndResult | void>;
  remoteEndTransaction?: boolean;
  // P330 R2-5: range changes that move rows wait while a touch or its momentum is active (iOS WebKit replaces a
  // script scroll write made during a touch); the edge is checked again once the gate is idle.
  gestureGate?: { isIdle: () => boolean; whenIdle: () => Promise<void> };
};

type VirtualPaginator = {
  getItems: () => number[];
  scrollToElement: ScrollToElement;
  scrollToItem: ScrollToItem;
  observeBackAnchor: HandleObserveAnchor;
  observeFrontAnchor: HandleObserveAnchor;
};

const generateItems = (range: ItemRange) => {
  const items: number[] = [];
  for (let i = range.start; i < range.end; i += 1) {
    items.push(i);
  }

  return items;
};

export const getDropIndex = (
  scrollEl: HTMLElement,
  range: ItemRange,
  dropDirection: Direction,
  getItemElement: (index: number) => HTMLElement | undefined,
  pageThreshold = 1
): number | undefined => {
  const fromBackward = dropDirection === Direction.Backward;
  const items = fromBackward ? generateItems(range) : generateItems(range).reverse();

  const { viewHeight, top, height } = getScrollInfo(scrollEl);
  const { offsetTop: sOffsetTop } = scrollEl;
  const bottom = top + viewHeight;
  const dropEdgePx = fromBackward
    ? Math.max(top - viewHeight * pageThreshold, 0)
    : Math.min(bottom + viewHeight * pageThreshold, height);
  if (dropEdgePx === 0 || dropEdgePx === height) return undefined;

  let dropIndex: number | undefined;

  items.find((item) => {
    const el = getItemElement(item);
    if (!el) {
      dropIndex = item;
      return false;
    }
    const { clientHeight } = el;
    const offsetTop = el.offsetTop - sOffsetTop;
    const offsetBottom = offsetTop + clientHeight;
    const isInView = fromBackward ? offsetBottom > dropEdgePx : offsetTop < dropEdgePx;
    if (isInView) return true;
    dropIndex = item;
    return false;
  });

  return dropIndex;
};

const useObserveAnchorHandle = (
  intersectionObserver: ReturnType<typeof useIntersectionObserver>,
  anchorType: Direction
): HandleObserveAnchor =>
  useMemo<HandleObserveAnchor>(() => {
    let anchor: HTMLElement | null = null;
    return (element) => {
      if (element === anchor) return;
      if (anchor) intersectionObserver?.unobserve(anchor);
      if (!element) return;
      anchor = element;
      element.setAttribute(PAGINATOR_ANCHOR_ATTR, anchorType);
      intersectionObserver?.observe(element);
    };
  }, [intersectionObserver, anchorType]);

export const useVirtualPaginator = <TScrollElement extends HTMLElement>(
  options: VirtualPaginatorOptions<TScrollElement>
): VirtualPaginator => {
  const {
    count,
    limit,
    range,
    onRangeChange,
    getScrollElement,
    getItemElement,
    onEnd,
    remoteEndTransaction = false,
    gestureGate,
  } = options;

  const initialRenderRef = useRef(true);
  // One remote page per edge at a time; the top and the bottom load independently.
  const remoteEndPendingRef = useRef<Record<Direction, boolean>>({
    [Direction.Backward]: false,
    [Direction.Forward]: false,
  });
  const intersectionObserverRef = useRef<IntersectionObserver>();
  // P330 R2-4: a commit's anchor restore can move a sentinel out of view for a frame and the reader's scroll
  // bring it back before the observer samples again, so no change is ever reported. Observing the sentinels
  // anew makes the observer report their current state.
  const reobserveAnchors = useCallback((scrollElement: HTMLElement) => {
    const observer = intersectionObserverRef.current;
    if (!observer) return;
    [Direction.Backward, Direction.Forward].forEach((edge) => {
      const anchor = scrollElement.querySelector(`[${PAGINATOR_ANCHOR_ATTR}="${edge}"]`);
      if (!anchor) return;
      observer.unobserve(anchor);
      observer.observe(anchor);
    });
  }, []);
  const paginateRef = useRef<(direction: Direction) => void>();
  const gestureWaitRef = useRef<Record<Direction, boolean>>({
    [Direction.Backward]: false,
    [Direction.Forward]: false,
  });

  const scrollToItemRef = useRef<{
    index: number;
    opts?: ScrollToOptions;
  }>();

  const propRef = useRef({
    range,
    limit,
    count,
  });
  propRef.current = {
    range,
    count,
    limit,
  };

  const getItems = useMemo(() => {
    const items = generateItems(range);
    return () => items;
  }, [range]);

  const scrollToElement = useCallback<ScrollToElement>(
    (element, opts) => {
      const scrollElement = getScrollElement();
      if (!scrollElement) return false;

      if (opts?.stopInView && isInScrollView(scrollElement, element)) {
        return false;
      }
      let scrollTo = element.offsetTop;
      if (opts?.align === 'center' && canFitInScrollView(scrollElement, element)) {
        const scrollInfo = getScrollInfo(scrollElement);
        scrollTo =
          element.offsetTop -
          Math.round(scrollInfo.viewHeight / 2) +
          Math.round(element.clientHeight / 2);
      } else if (opts?.align === 'end' && canFitInScrollView(scrollElement, element)) {
        const scrollInfo = getScrollInfo(scrollElement);
        scrollTo = element.offsetTop - Math.round(scrollInfo.viewHeight) + element.clientHeight;
      }

      scrollElement.scrollTo({
        top: scrollTo - (opts?.offset ?? 0),
        behavior: opts?.behavior,
      });
      return true;
    },
    [getScrollElement]
  );

  const scrollToItem = useCallback<ScrollToItem>(
    (index, opts) => {
      const { range: currentRange, limit: currentLimit, count: currentCount } = propRef.current;

      if (index < 0 || index >= currentCount) return false;
      // index is not in range change range
      // and trigger scrollToItem in layoutEffect hook
      if (index < currentRange.start || index >= currentRange.end) {
        onRangeChange({
          start: Math.max(index - currentLimit, 0),
          end: Math.min(index + currentLimit, currentCount),
        });
        scrollToItemRef.current = {
          index,
          opts,
        };
        return true;
      }

      // find target or it's previous rendered element to scroll to
      const targetItems = generateItems({ start: currentRange.start, end: index + 1 });
      const targetItem = targetItems.reverse().find((i) => getItemElement(i) !== undefined);
      const itemElement = targetItem && getItemElement(targetItem);

      if (!itemElement) {
        const scrollElement = getScrollElement();
        scrollElement?.scrollTo({
          top: opts?.offset ?? 0,
          behavior: opts?.behavior,
        });
        return true;
      }
      return scrollToElement(itemElement, opts);
    },
    [getScrollElement, scrollToElement, getItemElement, onRangeChange]
  );

  // R2-4 / R1-6: the IntersectionObserver fires only on a visibility change, so a sentinel that stays visible
  // after a page would otherwise stall. Re-check it after every remote end.
  const continueAfterRemoteEnd = useCallback(
    (direction: Direction, outcome?: RemotePaginationEndResult | void) => {
      window.requestAnimationFrame(() => {
        const scrollElement = getScrollElement();
        if (!scrollElement) return;
        const visible = (edge: Direction) => {
          const anchor = scrollElement.querySelector(
            `[${PAGINATOR_ANCHOR_ATTR}="${edge}"]`
          ) as HTMLElement | null;
          return Boolean(anchor && isIntersectingScrollView(scrollElement, anchor));
        };
        if (outcome?.recheckVisibleEnd && visible(direction)) {
          paginateRef.current?.(direction);
          return;
        }
        reobserveAnchors(scrollElement);
      });
    },
    [getScrollElement, reobserveAnchors]
  );

  const paginate = useCallback(
    (direction: Direction) => {
      const scrollEl = getScrollElement();
      const { range: currentRange, limit: currentLimit, count: currentCount } = propRef.current;
      let { start, end } = currentRange;

      if (direction === Direction.Backward) {
        if (start === 0) {
          if (remoteEndTransaction && remoteEndPendingRef.current[Direction.Backward]) return;
          const result = onEnd?.(true);
          if (remoteEndTransaction && result) {
            remoteEndPendingRef.current[Direction.Backward] = true;
            result.then(
              (outcome) => {
                remoteEndPendingRef.current[Direction.Backward] = false;
                continueAfterRemoteEnd(Direction.Backward, outcome);
              },
              () => {
                remoteEndPendingRef.current[Direction.Backward] = false;
                continueAfterRemoteEnd(Direction.Backward);
              }
            );
          }
          return;
        }
        if (scrollEl) {
          end = getDropIndex(scrollEl, currentRange, Direction.Forward, getItemElement, 2) ?? end;
        }
        start = Math.max(start - currentLimit, 0);
      }

      if (direction === Direction.Forward) {
        if (end === currentCount) {
          if (remoteEndTransaction && remoteEndPendingRef.current[Direction.Forward]) return;
          const result = onEnd?.(false);
          if (remoteEndTransaction && result) {
            remoteEndPendingRef.current[Direction.Forward] = true;
            result.then(
              (outcome) => {
                remoteEndPendingRef.current[Direction.Forward] = false;
                continueAfterRemoteEnd(Direction.Forward, outcome);
              },
              () => {
                remoteEndPendingRef.current[Direction.Forward] = false;
                continueAfterRemoteEnd(Direction.Forward);
              }
            );
          }
          return;
        }
        end = Math.min(end + currentLimit, currentCount);
        if (scrollEl) {
          start =
            getDropIndex(scrollEl, currentRange, Direction.Backward, getItemElement, 2) ?? start;
        }
      }

      if (gestureGate && !gestureGate.isIdle()) {
        if (gestureWaitRef.current[direction]) return;
        gestureWaitRef.current[direction] = true;
        gestureGate.whenIdle().then(() => {
          gestureWaitRef.current[direction] = false;
          continueAfterRemoteEnd(direction, { recheckVisibleEnd: true });
        });
        return;
      }
      onRangeChange(
        {
          start,
          end,
        },
        true
      );
    },
    [
      gestureGate,
      continueAfterRemoteEnd,
      getScrollElement,
      getItemElement,
      onEnd,
      onRangeChange,
      remoteEndTransaction,
    ]
  );
  paginateRef.current = paginate;

  const handlePaginatorElIntersection: OnIntersectionCallback = useCallback(
    (entries) => {
      const anchorB = entries.find(
        (entry) => entry.target.getAttribute(PAGINATOR_ANCHOR_ATTR) === Direction.Backward
      );
      if (anchorB?.isIntersecting) {
        paginate(Direction.Backward);
      }
      const anchorF = entries.find(
        (entry) => entry.target.getAttribute(PAGINATOR_ANCHOR_ATTR) === Direction.Forward
      );
      if (anchorF?.isIntersecting) {
        paginate(Direction.Forward);
      }
    },
    [paginate]
  );

  const intersectionObserver = useIntersectionObserver(
    handlePaginatorElIntersection,
    useCallback(
      () => ({
        root: getScrollElement(),
      }),
      [getScrollElement]
    )
  );

  intersectionObserverRef.current = intersectionObserver;

  const observeBackAnchor = useObserveAnchorHandle(intersectionObserver, Direction.Backward);
  const observeFrontAnchor = useObserveAnchorHandle(intersectionObserver, Direction.Forward);

  // When scrollToItem index was not in range.
  // Scroll to item after range changes.
  useLayoutEffect(() => {
    if (scrollToItemRef.current === undefined) return;
    const { index, opts } = scrollToItemRef.current;
    scrollToItem(index, {
      ...opts,
      behavior: 'instant',
    });
    scrollToItemRef.current = undefined;
  }, [range, scrollToItem]);

  // Continue pagination to fill view height with scroll items
  // check if pagination anchor are in visible view height
  // and trigger pagination
  useEffect(() => {
    if (initialRenderRef.current) {
      // Do not trigger pagination on initial render
      // anchor intersection observable will trigger pagination on mount
      initialRenderRef.current = false;
      return;
    }
    const scrollElement = getScrollElement();
    if (!scrollElement) return;
    const backAnchor = scrollElement.querySelector(
      `[${PAGINATOR_ANCHOR_ATTR}="${Direction.Backward}"]`
    ) as HTMLElement | null;
    const frontAnchor = scrollElement.querySelector(
      `[${PAGINATOR_ANCHOR_ATTR}="${Direction.Forward}"]`
    ) as HTMLElement | null;

    if (backAnchor && isIntersectingScrollView(scrollElement, backAnchor)) {
      paginate(Direction.Backward);
      return;
    }
    if (frontAnchor && isIntersectingScrollView(scrollElement, frontAnchor)) {
      paginate(Direction.Forward);
      return;
    }
    reobserveAnchors(scrollElement);
  }, [range, getScrollElement, paginate, reobserveAnchors]);

  return {
    getItems,
    scrollToItem,
    scrollToElement,
    observeBackAnchor,
    observeFrontAnchor,
  };
};
