// P421 (Owner 2026-11-11): the keyboard shortcut reference overlay, opened by
// the sidebar block's "Keyboard shortcuts" link or ⌘/. It uses the command
// palette's panel, backdrop and key styles. Esc, ✕ or the backdrop close it,
// and focus returns to where it was.
import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import * as palette from './OysterunShortcutPalette.css';
import * as css from './OysterunShortcutReference.css';
import { buildOysterunShortcutReference } from './shortcutReference';

const isApplePlatform = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

export function OysterunShortcutReference({
  phone,
  onClose,
}: {
  phone: boolean;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const groups = buildOysterunShortcutReference(isApplePlatform());

  useEffect(() => {
    const returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    closeRef.current?.focus({ preventScroll: true });
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      // The ✕ is the only control; Tab stays on it.
      if (event.key === 'Tab') {
        event.preventDefault();
        closeRef.current?.focus({ preventScroll: true });
      }
    };
    // On the window, so Esc closes only this table, not the drawer under it.
    window.addEventListener('keydown', keydown, true);
    return () => {
      window.removeEventListener('keydown', keydown, true);
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, [onClose]);

  const section = (index: number) => {
    const group = groups[index];
    return (
      <section key={group.title} className={css.Group} aria-label={group.title}>
        <div className={css.GroupTitle}>{group.title}</div>
        {group.rows.map((row) => (
          <div key={row.label} className={css.Row}>
            <span className={palette.RowCopy}>
              <span className={css.Label}>{row.label}</span>
              {row.detail && <span className={css.Detail}>{row.detail}</span>}
            </span>
            <span className={css.Keys}>
              {row.keys.map((key) => (
                <span key={key} className={palette.Key}>
                  {key}
                </span>
              ))}
            </span>
          </div>
        ))}
      </section>
    );
  };

  return createPortal(
    <div className={palette.Backdrop}>
      <button
        type="button"
        className={palette.BackdropHit}
        aria-label="Close keyboard shortcuts"
        tabIndex={-1}
        onClick={onClose}
      />
      <dialog
        open
        className={`${palette.Dialog} ${phone ? css.PhoneDialog : css.WideDialog}`}
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
        data-testid="oysterun-shortcut-reference"
        data-oysterun-shortcut-reference-columns={phone ? '1' : '2'}
      >
        <div className={css.Header}>
          <span className={css.HeaderCopy}>
            <span className={css.Title}>Keyboard Shortcuts</span>
            {phone && <span className={css.Detail}>For a connected keyboard</span>}
          </span>
          <button
            ref={closeRef}
            type="button"
            className={css.Close}
            data-oysterun-keyboard-ring="true"
            aria-label="Close keyboard shortcuts"
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className={css.Body} data-oysterun-shortcut-reference-body="true">
          {phone ? (
            groups.map((_, index) => section(index))
          ) : (
            <>
              <div>
                {section(0)}
                {section(1)}
              </div>
              <div>
                {section(2)}
                {section(3)}
              </div>
            </>
          )}
        </div>
        {!phone && (
          <footer className={palette.Footer}>
            <span className={palette.Key}>Esc</span> close
          </footer>
        )}
      </dialog>
    </div>,
    document.body
  );
}
