import React from 'react';

import {
  OYSTERUN_RECOVERY_PROMPT_COPIED,
  buildOysterunLifecycleResultNotice,
  markOysterunLifecycleResultSeen,
  openOysterunLifecycleResultHref,
  shouldShowOysterunLifecycleResultNotice,
  type OysterunLifecycleResult,
} from './OysterunLifecycleResult';
import { showOysterunShellNotice } from './OysterunShellNotice';

/**
 * P450: the one top-of-page notice for an update or Host restart result. It
 * stays until × (the one exception to the 4-second rule), is pink for a
 * failure and beige for a success, and opens Host Preferences at its Update
 * block. The Sessions page calls it after sign-in; P437 calls it in other
 * signed-in places. Each result is shown once per browser.
 */
export function showOysterunLifecycleResultNotice(
  result: OysterunLifecycleResult | null,
  navigate: (href: string) => void = openOysterunLifecycleResultHref,
  // Host Preferences shows an exception (Go back, manual check) while it lasts,
  // even when the person already saw it once on the Sessions page.
  { whileUnresolved = false }: { whileUnresolved?: boolean } = {},
): boolean {
  if (!result || (!whileUnresolved && !shouldShowOysterunLifecycleResultNotice(result))) return false;
  const notice = buildOysterunLifecycleResultNotice(result);
  // W9A (Owner walk case 9): the result counts as seen only when the person closes the notice (× or its button). Until
  // then it stays: a replaced or reloaded page shows it again (the after-restart reconnect replaces the signed-in page).
  const markSeen = () => markOysterunLifecycleResultSeen(result);
  showOysterunShellNotice(
    <span className="oysterun-lifecycle-result-notice" data-oysterun-lifecycle-result={result.outcome}>
      <strong>{notice.title}</strong>
      {notice.lines.map((line) => <span key={line} style={{ display: 'block' }}>{line}</span>)}
    </span>,
    {
      error: notice.error,
      persistent: true,
      dedupeKey: `lifecycle-result:${notice.key}`,
      suppressAfterDismiss: true,
      keepUntilDismissed: true,
      onDismiss: markSeen,
      action: notice.action ? { label: notice.action.label, onClick: () => {
        markSeen();
        const action = notice.action;
        if (!action) return;
        if ('copyText' in action) {
          void navigator.clipboard.writeText(action.copyText).then(
            () => showOysterunShellNotice(OYSTERUN_RECOVERY_PROMPT_COPIED, { compact: true }),
            () => showOysterunShellNotice('Could not copy the recovery prompt.', { error: true }),
          );
          return;
        }
        navigate(action.href);
      } } : undefined,
    },
  );
  return true;
}
