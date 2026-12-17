import React, { useState } from 'react';
import { OysterunNotice } from './OysterunNotice';

type Props = {
  operationId: number;
  pending: boolean;
  error?: string | null;
  drawer?: boolean;
  dismissedInstance?: string;
  onDismissInstance?: (instance: string) => void;
};

export function OysterunTransitionNotice({
  operationId,
  pending,
  error,
  drawer = false,
  dismissedInstance,
  onDismissInstance,
}: Props) {
  const instance = `${operationId}:${error ? `failed:${error}` : 'pending'}`;
  const [dismissed, setDismissed] = useState('');
  // Option A: dismiss only this presentation. The same operation's later failure
  // is a new instance with its actual cause, not cancellation of its transaction.
  if ((!pending && !error) || (dismissedInstance ?? dismissed) === instance) return null;
  return (
    <OysterunNotice
      message={error || 'Opening Session…'}
      error={Boolean(error)}
      // Owner walk 2026-11-04: no refresh icon on this message; tapping the
      // Session again (or the switcher's Retry opening Session) retries.
      onDismiss={() => (onDismissInstance ?? setDismissed)(instance)}
      dismissLabel={
        drawer ? 'Dismiss drawer transition notice' : 'Dismiss Session transition notice'
      }
      data-testid={
        drawer ? 'oysterun-drawer-transition-notice' : 'oysterun-session-transition-notice'
      }
      data-oysterun-session-transition-state={error ? 'failed' : 'pending'}
      data-oysterun-session-transition-source-usable="true"
    />
  );
}
