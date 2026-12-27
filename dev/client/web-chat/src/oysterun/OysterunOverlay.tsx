import React from 'react';
import { createPortal } from 'react-dom';
import '../../../session-data/oysterun-overlay.css';

export type OysterunOverlayAction = {
  label: string;
  onClick: () => void;
  kind?: 'primary' | 'danger' | 'secondary';
  disabled?: boolean;
  buttonProps?: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> &
    Record<`data-${string}`, string | undefined>;
};

type Props = {
  open: boolean;
  title: string;
  subtitle?: string;
  headerBadge?: React.ReactNode;
  headerAction?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  actions?: OysterunOverlayAction[];
  labelledBy?: string;
  testId?: string;
  dialogClassName?: string;
  backdropClassName?: string;
  onClose?: () => void;
  closeLabel?: string;
  dialogRef?: React.Ref<HTMLElement>;
  onDialogKeyDown?: React.KeyboardEventHandler<HTMLElement>;
};

/**
 * Shared P449 interaction overlay. Callers keep workflow state and may replace
 * `children` in-place with progress, countdown, or result content. Content and
 * every action fill the row. The global notice rail renders above this layer.
 */
export function OysterunOverlay({
  open,
  title,
  subtitle,
  headerBadge,
  headerAction,
  footer,
  children,
  actions = [],
  labelledBy = 'oysterun-overlay-title',
  testId = 'oysterun-overlay',
  dialogClassName = '',
  backdropClassName = '',
  onClose,
  closeLabel = 'Close',
  dialogRef,
  onDialogKeyDown,
}: Props) {
  if (!open) return null;
  const overlay = (
    <div
      className={`oysterun-overlay-backdrop ${backdropClassName}`.trim()}
      data-testid={`${testId}-backdrop`}
      onClick={
        onClose
          ? (event) => {
              if (event.target === event.currentTarget) onClose();
            }
          : undefined
      }
    >
      <section
        ref={dialogRef}
        className={`oysterun-overlay ${dialogClassName}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-testid={testId}
        onKeyDown={onDialogKeyDown}
      >
        {onClose ? (
          <>
            <div className="oysterun-overlay-header">
              <div className="oysterun-overlay-title-group">
                <h2 id={labelledBy}>
                  {title}
                  {subtitle ? <span className="oysterun-overlay-subtitle">{subtitle}</span> : null}
                </h2>
                {headerBadge}
              </div>
              <div className="oysterun-overlay-header-controls">
                {headerAction}
                <button
                  type="button"
                  className="oysterun-overlay-close"
                  aria-label={closeLabel}
                  onClick={onClose}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
            </div>
            <div className="oysterun-overlay-body">{children}</div>
            {footer ? <div className="oysterun-overlay-footer">{footer}</div> : null}
          </>
        ) : (
          <div className="oysterun-overlay-content">
            <h2 id={labelledBy}>{title}</h2>
            {children}
          </div>
        )}
        {actions.length > 0 && (
          <div className="oysterun-overlay-actions">
            {actions.map((action) => (
              <button
                key={action.label}
                {...action.buttonProps}
                className={
                  action.kind === 'danger'
                    ? 'btn-danger'
                    : action.kind === 'primary'
                    ? 'btn-primary'
                    : 'btn-ghost'
                }
                type="button"
                disabled={action.disabled}
                onClick={action.onClick}
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
  return typeof document !== 'undefined' && document.body
    ? createPortal(overlay, document.body)
    : overlay;
}
