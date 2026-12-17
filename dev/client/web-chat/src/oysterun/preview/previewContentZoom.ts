import { RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

// P597 (Owner 2026-11-17, Q1 = A): Preview zooms only the previewed content - Rendered, Raw, Markdown, Edit and PDF. A
// pinch on the content (phone, iPhone App), a trackpad pinch (ctrl + wheel, Safari gesture events) and ⌘= / ⌘− / ⌘0
// change the content zoom; the toolbar, header and sidebar keep their size and the page itself is never zoomed. No
// percentage and no zoom buttons. Every file opens at 100%.
// Owner walk round 2 (R2 5/6): the zoom works like Safari's pinch - a magnification of the laid-out content (a scale,
// the text is not re-wrapped) that follows the fingers, and the magnified content pans in both directions. Every input
// uses the same model: the content box is scaled from its top-left corner and the scroll position keeps the point under
// the fingers (or the cursor, or the top of the view for the keys) in place. A gesture frame changes only the scale and
// the scroll position; the zoom value (a PDF's sharp redraw) is applied when the gesture ends.

export const PREVIEW_ZOOM_MIN = 1;
export const PREVIEW_ZOOM_MAX = 4;
export const PREVIEW_ZOOM_STEP = 1.25;
// A trackpad pinch arrives as a stream of ctrl + wheel events; the stream has ended after this long without one.
const WHEEL_END_MS = 150;

export const clampPreviewZoom = (zoom: number): number =>
  Math.min(PREVIEW_ZOOM_MAX, Math.max(PREVIEW_ZOOM_MIN, Math.round(zoom * 1000) / 1000));

export type PreviewZoomKey = 'in' | 'out' | 'reset';
export function previewZoomKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): PreviewZoomKey | undefined {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return undefined;
  if (event.key === '=' || event.key === '+') return 'in';
  if (event.key === '-' || event.key === '_') return 'out';
  if (event.key === '0') return 'reset';
  return undefined;
}

type Point = { clientX: number; clientY: number };
/** A content point (unscaled content coordinates) held under a view point while the scale changes. */
type Anchor = { contentX: number; contentY: number; originX: number; originY: number };

const distance = (touches: TouchList) =>
  Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
const midpoint = (touches: TouchList): Point => ({
  clientX: (touches[0].clientX + touches[1].clientX) / 2,
  clientY: (touches[0].clientY + touches[1].clientY) / 2,
});

export function setPreviewContentScale(element: HTMLElement, zoom: number): void {
  element.style.transformOrigin = zoom === 1 ? '' : '0 0';
  element.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
}

/**
 * The content zoom of one Preview. `body` is the Preview's scroll area (pinches are taken there), `content` the element
 * that is magnified. Returns the zoom applied at the end of the last gesture (a PDF draws its pages that sharp).
 */
export function usePreviewContentZoom(
  body: RefObject<HTMLElement>,
  content: RefObject<HTMLElement>,
  resetKey: string
): number {
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);

  // The content point under `point`, at the current scale.
  const anchorAt = useCallback(
    (point: Point): Anchor | undefined => {
      const area = body.current;
      const element = content.current;
      if (!area || !element) return undefined;
      const areaRect = area.getBoundingClientRect();
      const contentRect = element.getBoundingClientRect();
      // The scale is from the content's top-left corner, so that corner is the same at every zoom.
      const originX = contentRect.left - areaRect.left + area.scrollLeft;
      const originY = contentRect.top - areaRect.top + area.scrollTop;
      return {
        originX,
        originY,
        contentX: (area.scrollLeft + point.clientX - areaRect.left - originX) / zoomRef.current,
        contentY: (area.scrollTop + point.clientY - areaRect.top - originY) / zoomRef.current,
      };
    },
    [body, content]
  );

  // Show `next` with the anchored content point under `point`.
  const show = useCallback(
    (next: number, anchor: Anchor | undefined, point: Point) => {
      const area = body.current;
      const element = content.current;
      if (!area || !element || !anchor) return;
      const value = clampPreviewZoom(next);
      zoomRef.current = value;
      setPreviewContentScale(element, value);
      const areaRect = area.getBoundingClientRect();
      area.scrollLeft = Math.max(0, anchor.originX + anchor.contentX * value - (point.clientX - areaRect.left));
      area.scrollTop = Math.max(0, anchor.originY + anchor.contentY * value - (point.clientY - areaRect.top));
    },
    [body, content]
  );
  const settle = useCallback(() => setZoom(zoomRef.current), []);

  // Another file opens at 100% (a layout effect before the one below, so its first frame is never magnified).
  useLayoutEffect(() => {
    zoomRef.current = 1;
    if (content.current) setPreviewContentScale(content.current, 1);
    setZoom(1);
  }, [resetKey, content]);

  // A re-rendered or replaced content box (Rendered / Raw / Edit of the same file) keeps the current scale.
  useLayoutEffect(() => {
    if (content.current) setPreviewContentScale(content.current, zoomRef.current);
  });

  useEffect(() => {
    const area = body.current;
    if (!area) return undefined;
    let pinch: { start: number; distance: number; anchor: Anchor | undefined } | undefined;
    let gesture: { start: number; anchor: Anchor | undefined } | undefined;
    let wheel: { anchor: Anchor | undefined; end?: number } | undefined;

    // Phone and iPhone App: two fingers on the content; moving them together also pans.
    const touchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      pinch = { start: zoomRef.current, distance: distance(event.touches), anchor: anchorAt(midpoint(event.touches)) };
    };
    const touchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      show((pinch.start * distance(event.touches)) / pinch.distance, pinch.anchor, midpoint(event.touches));
    };
    const touchEnd = (event: TouchEvent) => {
      if (!pinch || event.touches.length >= 2) return;
      pinch = undefined;
      settle();
    };
    // Safari (iOS and macOS) also reports a pinch as gesture events and would zoom the page with them; the page never
    // zooms. On a touch screen the touch pinch above already zooms the content; a Mac trackpad pinch uses the scale.
    const gestureStart = (event: Event) => {
      event.preventDefault();
      if (pinch) return;
      const { clientX, clientY } = event as Event & Point;
      gesture = { start: zoomRef.current, anchor: anchorAt({ clientX, clientY }) };
    };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      if (pinch || !gesture) return;
      const { scale, clientX, clientY } = event as Event & Point & { scale: number };
      show(gesture.start * scale, gesture.anchor, { clientX, clientY });
    };
    const gestureEnd = (event: Event) => {
      event.preventDefault();
      if (!gesture) return;
      gesture = undefined;
      settle();
    };
    // Desktop: a trackpad pinch (and ctrl + mouse wheel) is reported as ctrl + wheel.
    const wheelZoom = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const point = { clientX: event.clientX, clientY: event.clientY };
      window.clearTimeout(wheel?.end);
      wheel = { anchor: anchorAt(point) };
      show(zoomRef.current * Math.exp(-event.deltaY * 0.01), wheel.anchor, point);
      wheel.end = window.setTimeout(() => {
        wheel = undefined;
        settle();
      }, WHEEL_END_MS);
    };
    const keys = (event: KeyboardEvent) => {
      const step = previewZoomKey(event);
      if (!step) return;
      event.preventDefault();
      // Like the browser's own zoom keys, the top-left of the view stays in place.
      const rect = area.getBoundingClientRect();
      const corner = { clientX: rect.left, clientY: rect.top };
      const next = step === 'reset' ? 1 : step === 'in' ? zoomRef.current * PREVIEW_ZOOM_STEP : zoomRef.current / PREVIEW_ZOOM_STEP;
      show(next, anchorAt(corner), corner);
      settle();
    };

    area.addEventListener('touchstart', touchStart, { passive: true });
    area.addEventListener('touchmove', touchMove, { passive: false });
    area.addEventListener('touchend', touchEnd);
    area.addEventListener('touchcancel', touchEnd);
    document.addEventListener('gesturestart', gestureStart, { passive: false });
    document.addEventListener('gesturechange', gestureChange, { passive: false });
    document.addEventListener('gestureend', gestureEnd, { passive: false });
    window.addEventListener('wheel', wheelZoom, { passive: false });
    window.addEventListener('keydown', keys);
    return () => {
      window.clearTimeout(wheel?.end);
      area.removeEventListener('touchstart', touchStart);
      area.removeEventListener('touchmove', touchMove);
      area.removeEventListener('touchend', touchEnd);
      area.removeEventListener('touchcancel', touchEnd);
      document.removeEventListener('gesturestart', gestureStart);
      document.removeEventListener('gesturechange', gestureChange);
      document.removeEventListener('gestureend', gestureEnd);
      window.removeEventListener('wheel', wheelZoom);
      window.removeEventListener('keydown', keys);
    };
  }, [body, anchorAt, show, settle]);

  return zoom;
}
