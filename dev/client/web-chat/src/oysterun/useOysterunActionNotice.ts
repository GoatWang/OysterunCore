import { useEffect, useRef, useState } from 'react';
import {
  MARK_UNREAD_NOTICE_DURATION_MS,
  createNoticeLifetimeOwner,
} from '../../../session-data/session-notice-lifetime.mjs';

export function useOysterunActionNotice() {
  const [actionNotice, setActionNotice] = useState<{
    id: number;
    message: string;
    error: boolean;
    durationMs: number | null;
  }>();
  const actionNoticeSequence = useRef(0);
  const actionNoticeLifetime = useRef(createNoticeLifetimeOwner(window));
  const showActionNotice = (message: string, error = false) => {
    setActionNotice({
      id: ++actionNoticeSequence.current,
      message,
      error,
      durationMs: error ? null : MARK_UNREAD_NOTICE_DURATION_MS,
    });
  };
  useEffect(() => {
    if (actionNotice)
      actionNoticeLifetime.current.replace(actionNotice.durationMs, () => {
        setActionNotice((current) => (current?.id === actionNotice.id ? undefined : current));
      });
    else actionNoticeLifetime.current.clear();
    return () => actionNoticeLifetime.current.clear();
  }, [actionNotice]);
  const dismissActionNotice = () => {
    const ownId = actionNotice?.id;
    setActionNotice((current) => (current?.id === ownId ? undefined : current));
  };
  return { actionNotice, showActionNotice, dismissActionNotice };
}
