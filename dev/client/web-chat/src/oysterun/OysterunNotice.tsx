import React from 'react';
import '../../../session-data/session-notice.css';
import { REFRESH_ICON_PATH } from '../../../icons/refresh-icon.mjs';

type Props = React.HTMLAttributes<HTMLDivElement> & {
  message: React.ReactNode;
  error?: boolean;
  onDismiss: () => void;
  onRetry?: () => void;
  // With href the action is a link that opens a new page; the Host page stays.
  action?: { label: string; ariaLabel?: string; onClick?: () => void; href?: string };
  compact?: boolean;
  dismissLabel?: string;
};

// Same Reload/Cross glyphs as the accepted product design; one geometry for all owners.
export function OysterunNotice({
  message,
  error = false,
  onDismiss,
  onRetry,
  action,
  compact = false,
  dismissLabel = 'Dismiss notice',
  className = '',
  onKeyDown,
  ...props
}: Props) {
  return (
    <div
      {...props}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
      }}
      className={`oysterun-notice ${error ? 'oysterun-notice-error' : ''} ${
        onRetry ? 'oysterun-notice-has-retry' : ''
      } ${action ? 'oysterun-notice-has-action' : ''} ${compact ? 'oysterun-notice-compact' : ''} ${className}`}
      role={error ? 'alert' : 'status'}
      aria-live={error ? 'assertive' : 'polite'}
      aria-atomic="true"
    >
      <div className="oysterun-notice-message">{message}</div>
      <div className="oysterun-notice-controls">
        {action?.href ? (
          <a
            className="oysterun-notice-action"
            aria-label={action.ariaLabel}
            href={action.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={action.onClick}
          >
            {action.label}
          </a>
        ) : action ? (
          <button className="oysterun-notice-action" type="button" aria-label={action.ariaLabel} onClick={action.onClick}>
            {action.label}
          </button>
        ) : null}
        {onRetry && (
          <button
            className="oysterun-notice-retry"
            type="button"
            aria-label="Retry"
            onClick={onRetry}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />
            </svg>
          </button>
        )}
        <button type="button" aria-label={dismissLabel} onClick={onDismiss}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
