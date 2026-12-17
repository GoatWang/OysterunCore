export const OYSTERUN_FOCUS_MESSAGES_EVENT = 'oysterun:focus-messages';
export const OYSTERUN_JUMP_TO_LATEST_EVENT = 'oysterun:jump-to-latest';
export const OYSTERUN_MESSAGE_MENU_CLOSED_EVENT = 'oysterun:message-menu-closed';
// Enter or Space on a message whose own menu is open closes that menu (Owner final case 17, 2026-11-11).
export const OYSTERUN_CLOSE_MESSAGE_MENU_EVENT = 'oysterun:close-message-menu';

export const OYSTERUN_MESSAGE_FOCUS_SELECTOR = '[data-oysterun-message-focusable="true"]';
export const OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE = 'data-oysterun-message-keyboard-focus';
export const OYSTERUN_MESSAGE_MENU_OPEN_SELECTOR = '[data-oysterun-message-menu-open="true"]';
export const OYSTERUN_MESSAGE_MENU_EVENT_ID_ATTRIBUTE = 'data-oysterun-message-menu-event-id';
// A window load can outlast any frame count: frames slow down while the page loads.
export const OYSTERUN_MESSAGE_FOCUS_FOLLOWER_MS = 15000;

export function getOysterunFocusableMessages(root: ParentNode = document): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(OYSTERUN_MESSAGE_FOCUS_SELECTOR)).sort(
    (left, right) =>
      Number(left.getAttribute('data-message-item')) -
      Number(right.getAttribute('data-message-item')),
  );
}

export function getOysterunLastVisibleMessage(
  messages: readonly HTMLElement[],
  viewport: HTMLElement,
): HTMLElement | undefined {
  const viewportRect = viewport.getBoundingClientRect();
  return [...messages]
    .reverse()
    .find((message) => {
      const rect = message.getBoundingClientRect();
      return rect.bottom > viewportRect.top && rect.top < viewportRect.bottom;
    });
}

export type OysterunTimelinePageDirection = 'up' | 'down';

export function getOysterunTimelinePageScrollTop(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  direction: OysterunTimelinePageDirection,
): number {
  const maximum = Math.max(0, scrollHeight - clientHeight);
  const amount = clientHeight / 3;
  return Math.min(maximum, Math.max(0, scrollTop + (direction === 'down' ? amount : -amount)));
}

export function getOysterunPageScrollFocusMessage(
  messages: readonly HTMLElement[],
  viewport: HTMLElement,
  direction: OysterunTimelinePageDirection,
): HTMLElement | undefined {
  const viewportRect = viewport.getBoundingClientRect();
  const visible = messages.filter((message) => {
    const rect = message.getBoundingClientRect();
    return rect.bottom > viewportRect.top && rect.top < viewportRect.bottom;
  });
  const fullyVisible = visible.filter((message) => {
    const rect = message.getBoundingClientRect();
    return rect.top >= viewportRect.top && rect.bottom <= viewportRect.bottom;
  });
  const candidates = fullyVisible.length > 0 ? fullyVisible : visible;
  return direction === 'down' ? candidates.at(0) : candidates.at(-1);
}

export function shouldHandleOysterunTimelinePageKey(
  event: Pick<
    KeyboardEvent,
    'altKey' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
  >,
): event is Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
> & { key: 'j' | 'k' } {
  return (
    (event.key === 'j' || event.key === 'k') &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.isComposing
  );
}

export function isOysterunMessageMenuOpen(root: ParentNode = document): boolean {
  return root.querySelector(OYSTERUN_MESSAGE_MENU_OPEN_SELECTOR) !== null;
}

export function isOysterunMessageMenuOpenFor(
  eventId: string | null | undefined,
  root: ParentNode = document,
): boolean {
  if (!eventId) return false;
  return Array.from(root.querySelectorAll(OYSTERUN_MESSAGE_MENU_OPEN_SELECTOR)).some(
    (menu) => menu.getAttribute(OYSTERUN_MESSAGE_MENU_EVENT_ID_ATTRIBUTE) === eventId,
  );
}

export function requestOysterunMessageMenuClose(eventId: string): void {
  window.dispatchEvent(new window.CustomEvent(OYSTERUN_CLOSE_MESSAGE_MENU_EVENT, { detail: { eventId } }));
}

export function subscribeOysterunMessageMenuCloseRequest(
  eventId: string | undefined,
  close: () => void,
): () => void {
  const onRequest = (event: Event) => {
    if (eventId && (event as CustomEvent<{ eventId?: string }>).detail?.eventId === eventId) close();
  };
  window.addEventListener(OYSTERUN_CLOSE_MESSAGE_MENU_EVENT, onRequest);
  return () => window.removeEventListener(OYSTERUN_CLOSE_MESSAGE_MENU_EVENT, onRequest);
}

export function holdOysterunTimelineScrollPosition(viewport: HTMLElement): () => void {
  const scrollTop = viewport.scrollTop;
  const scrollLeft = viewport.scrollLeft;
  let active = true;
  const restore = () => {
    if (!active) return;
    if (viewport.scrollTop !== scrollTop) viewport.scrollTop = scrollTop;
    if (viewport.scrollLeft !== scrollLeft) viewport.scrollLeft = scrollLeft;
  };
  viewport.addEventListener('scroll', restore);
  const afterFrame =
    window.requestAnimationFrame ?? ((callback: FrameRequestCallback) => window.setTimeout(callback, 0));
  afterFrame(() => {
    restore();
    afterFrame(() => {
      restore();
      active = false;
      viewport.removeEventListener('scroll', restore);
    });
  });
  return () => {
    restore();
    active = false;
    viewport.removeEventListener('scroll', restore);
  };
}

export function isOysterunMessageFocusTarget(target: EventTarget | null): target is HTMLElement {
  return target instanceof HTMLElement && target.matches(OYSTERUN_MESSAGE_FOCUS_SELECTOR);
}

export function getOysterunPointerFocusMessage(
  target: EventTarget | null,
  pointerType: string,
  selectionType?: string,
): HTMLElement | undefined {
  if (pointerType !== 'mouse' && pointerType !== 'pen') return undefined;
  if (selectionType === 'Range') return undefined;
  const element = target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null;
  return element?.closest<HTMLElement>(OYSTERUN_MESSAGE_FOCUS_SELECTOR) ?? undefined;
}

export function shouldContinueOysterunMessageFocusFollower(
  activeElement: Element | null,
  body: HTMLElement | null,
  followerOwnedElements: ReadonlySet<Element>,
): boolean {
  return activeElement === null || activeElement === body || followerOwnedElements.has(activeElement);
}

export function getOysterunMessageMenuAnchor(
  message: HTMLElement,
  viewport: HTMLElement,
): { x: number; y: number } | undefined {
  const messageRect = message.getBoundingClientRect();
  const viewportRect = viewport.getBoundingClientRect();
  const left = Math.max(messageRect.left, viewportRect.left);
  const right = Math.min(messageRect.right, viewportRect.right);
  const top = Math.max(messageRect.top, viewportRect.top);
  const bottom = Math.min(messageRect.bottom, viewportRect.bottom);
  if (right <= left || bottom <= top) return undefined;
  return {
    x: Math.min(right - 1, Math.max(left + 1, left + (right - left) / 2)),
    y: Math.min(bottom - 1, Math.max(top + 1, top + (bottom - top) / 2)),
  };
}

export function isOysterunMessagePartlyVisible(
  message: HTMLElement,
  viewport: HTMLElement,
): boolean {
  const messageRect = message.getBoundingClientRect();
  const viewportRect = viewport.getBoundingClientRect();
  return (
    messageRect.right > viewportRect.left &&
    messageRect.left < viewportRect.right &&
    messageRect.bottom > viewportRect.top &&
    messageRect.top < viewportRect.bottom
  );
}

export function openOysterunFocusedMessageMenu(
  message: HTMLElement,
  viewport?: HTMLElement,
): void {
  const trigger = message.querySelector<HTMLButtonElement>(
    '[data-oysterun-message-menu-trigger="true"]',
  );
  if (trigger && !viewport) {
    trigger.click();
    return;
  }
  const messageRect = message.getBoundingClientRect();
  const fallbackViewport = {
    getBoundingClientRect: () => messageRect,
  } as HTMLElement;
  const menuViewport = viewport ?? fallbackViewport;
  const viewportRect = menuViewport.getBoundingClientRect();
  const triggerRect = trigger?.getBoundingClientRect();
  const triggerVisible =
    triggerRect &&
    ((viewportRect.width === 0 && viewportRect.height === 0) ||
      (triggerRect.right > viewportRect.left &&
        triggerRect.left < viewportRect.right &&
        triggerRect.bottom > viewportRect.top &&
        triggerRect.top < viewportRect.bottom));
  if (trigger && triggerVisible) {
    trigger.click();
    return;
  }
  const anchor = getOysterunMessageMenuAnchor(message, menuViewport);
  if (!anchor) return;
  const { x, y } = anchor;
  const hit = document.elementFromPoint(x, y);
  const interactiveHit = hit instanceof Element
    ? hit.closest('a, button, input, textarea, select, [role="link"]')
    : null;
  const target = interactiveHit && message.contains(interactiveHit) ? message : (hit ?? message);
  const hasPointerEvent = typeof PointerEvent === 'function';
  const ContextMenuEvent = hasPointerEvent ? PointerEvent : MouseEvent;
  const event = new ContextMenuEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 2,
      ...(hasPointerEvent ? { pointerType: 'mouse' } : {}),
    });
  if (!('pointerType' in event)) Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  target.dispatchEvent(event);
}

export function notifyOysterunMessageMenuClosed(eventId: string | undefined): void {
  window.dispatchEvent(
    new window.CustomEvent(OYSTERUN_MESSAGE_MENU_CLOSED_EVENT, { detail: { eventId } }),
  );
}
