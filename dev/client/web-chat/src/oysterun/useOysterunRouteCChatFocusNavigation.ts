import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import {
  getOysterunHostSessionChatFocusEventId,
  getOysterunHostSessionChatPath,
  getOysterunHostSessionId,
} from './OysterunHostClient';
import { rememberOysterunChatOpenedFocus } from './oysterunReadOnlyResume';

const trimTrailingSlash = (path: string): string => path.replace(/\/+$/, '') || '/';

// P311: the retained Chat (P286) stays mounted while Search is open, so a
// focus_event_id that arrives by router navigation must be consumed here, once
// per navigation (location.key). The mount-time focus stays owned by Room's
// eventId prop. The URL is then cleaned so Back/Forward cannot replay it and the
// same target can be opened again (no URL-equal no-op).
export function useOysterunRouteCChatFocusNavigation(
  enabled: boolean,
  onFocus: (eventId: string) => void
): void {
  const location = useLocation();
  const handledLocationKeyRef = useRef(location.key);
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;

  useEffect(() => {
    if (!enabled || handledLocationKeyRef.current === location.key) return;
    handledLocationKeyRef.current = location.key;
    const chatPath = getOysterunHostSessionChatPath();
    if (!chatPath) return;
    if (trimTrailingSlash(window.location.pathname) !== trimTrailingSlash(chatPath)) return;
    const eventId = getOysterunHostSessionChatFocusEventId();
    if (!eventId) return;
    rememberOysterunChatOpenedFocus(getOysterunHostSessionId() ?? '', eventId);
    onFocusRef.current(eventId);
    window.history.replaceState(window.history.state, '', chatPath);
  }, [enabled, location.key]);
}
