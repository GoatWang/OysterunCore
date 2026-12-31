// P421 (Owner 2026-11-11): the sidebar OYSTERUN block. Its nine tiles open the
// function pages in the Chat main area; the sidebar stays. Below the tiles a
// small "Keyboard shortcuts" link opens the shortcut reference table. The
// header ☰ menu holds the account actions (Change Password, Logout).
import classNames from 'classnames';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { OysterunChevron } from './OysterunControls';
import { buildOysterunMessageSearchPath } from './messageSearchPaths';
import { isOysterunCapacitorAppRuntime } from './OysterunCapacitorDashboardAuth';
import { logoutOysterunHost } from './OysterunHostAuthBoundary';
import { OysterunWorkspaceQrApproval } from './OysterunWorkspaceQrApproval';
import * as css from './OysterunSidebarFunctionBlock.css';
import { SHARED_HOST_MENU_ITEMS } from './surfaces/shared/sharedHostMenu';
import { formatMailUnreadCount, useMailUnreadCount } from './surfaces/mail/useMailUnreadCount';
import { holdKeyboardForMenuPath } from './surfaces/terminal/terminalKeyboardHandoff';
import {
  OYSTERUN_FUNCTION_BLOCK_HEADER_KEY,
  OYSTERUN_FUNCTION_TILES,
  oysterunFunctionTileKey,
  type OysterunFunctionTileId,
} from './oysterunFunctionTiles';

export {
  getOysterunActiveFunctionTile,
  OYSTERUN_FUNCTION_BLOCK_COLUMNS,
  OYSTERUN_FUNCTION_BLOCK_HEADER_KEY,
  OYSTERUN_FUNCTION_TILES,
  oysterunFunctionTileKey,
} from './oysterunFunctionTiles';

// The bottom tab icons (Explorer, Scheduler, Mail, Web), the Sessions page
// magnifier and New Session pen, and stroke icons for the three former ☰ items.
const icons: Record<OysterunFunctionTileId, React.ReactNode> = {
  search: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path d="m15.25 15.25 5 5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  'new-session': (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M5.75 4A2.75 2.75 0 0 0 3 6.75v11.5A2.75 2.75 0 0 0 5.75 21h11.5A2.75 2.75 0 0 0 20 18.25v-5.1a.75.75 0 0 0-1.5 0v5.1c0 .69-.56 1.25-1.25 1.25H5.75c-.69 0-1.25-.56-1.25-1.25V6.75c0-.69.56-1.25 1.25-1.25h5.1a.75.75 0 0 0 0-1.5h-5.1Z"
        fill="currentColor"
      />
      <path
        d="M18.78 3.47a1.6 1.6 0 0 0-2.26 0l-6.43 6.43a.75.75 0 0 0-.19.32l-.82 2.88a.75.75 0 0 0 .92.92l2.88-.82a.75.75 0 0 0 .32-.19l6.43-6.43a1.6 1.6 0 0 0 0-2.26l-.85-.85Zm-1.2 1.06a.1.1 0 0 1 .14 0l.85.85a.1.1 0 0 1 0 .14l-6.28 6.28-1.38.39.39-1.38 6.28-6.28Z"
        fill="currentColor"
      />
    </svg>
  ),
  explorer: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 7.2c0-1 .8-1.8 1.8-1.8h4l1.8 2.1h6.6c1 0 1.8.8 1.8 1.8v7.5c0 1-.8 1.8-1.8 1.8H5.8c-1 0-1.8-.8-1.8-1.8V7.2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M8 12h8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  scheduler: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M7 2.75a.75.75 0 0 1 .75.75V5h8.5V3.5a.75.75 0 0 1 1.5 0V5h.5A2.75 2.75 0 0 1 21 7.75v10.5A2.75 2.75 0 0 1 18.25 21H5.75A2.75 2.75 0 0 1 3 18.25V7.75A2.75 2.75 0 0 1 5.75 5h.5V3.5A.75.75 0 0 1 7 2.75ZM4.5 9.5v8.75c0 .69.56 1.25 1.25 1.25h12.5c.69 0 1.25-.56 1.25-1.25V9.5h-15Zm1.25-3A1.25 1.25 0 0 0 4.5 7.75V8h15v-.25c0-.69-.56-1.25-1.25-1.25H5.75Zm2.5 5.25h2v2h-2v-2Zm3.75 0h2v2h-2v-2Zm3.75 0h2v2h-2v-2Zm-7.5 3.75h2v2h-2v-2Zm3.75 0h2v2h-2v-2Z"
        fill="currentColor"
      />
    </svg>
  ),
  mail: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4.8 6h14.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8H4.8c-1 0-1.8-.8-1.8-1.8V7.8C3 6.8 3.8 6 4.8 6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="m4.5 7.5 7.5 5.25 7.5-5.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  web: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 3.25a8.75 8.75 0 1 0 0 17.5a8.75 8.75 0 0 0 0-17.5Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M3.75 12h16.5M12 3.25c2.05 2.24 3.08 5.16 3.08 8.75S14.05 18.51 12 20.75C9.95 18.51 8.92 15.59 8.92 12S9.95 5.49 12 3.25Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  preferences: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M15 4.58152V2H9.00001V4.58151C8.3052 4.86276 7.65889 5.2388 7.07712 5.69358L4.83978 4.40186L1.83978 9.59801L4.07647 10.8894C4.02606 11.2524 4 11.6231 4 12C4 12.3768 4.02605 12.7476 4.07646 13.1105L1.83978 14.4019L4.83978 19.598L7.07702 18.3063C7.65881 18.7612 8.30516 19.1372 9.00001 19.4185V22H15V19.4185C15.6949 19.1372 16.3412 18.7611 16.923 18.3063L19.1603 19.598L22.1603 14.4019L19.9235 13.1105C19.9739 12.7475 20 12.3768 20 12C20 11.6231 19.9739 11.2524 19.9235 10.8894L22.1603 9.59801L19.1603 4.40186L16.9229 5.69361C16.3411 5.23882 15.6948 4.86278 15 4.58152ZM18.6113 6.45089L16.7964 7.49868L15.9991 6.87537C15.5259 6.50544 15.0008 6.20008 14.4372 5.97193L13.5 5.59257V3.5H10.5V5.59256L9.56283 5.97192C8.99921 6.20007 8.47415 6.50542 8.00093 6.87535L7.20358 7.49865L5.38882 6.4509L3.88882 9.04897L5.70115 10.0953L5.56221 11.0957C5.52127 11.3905 5.5 11.6924 5.5 12C5.5 12.3076 5.52126 12.6094 5.5622 12.9042L5.70112 13.9046L3.88882 14.9509L5.38882 17.549L7.2035 16.5013L8.00085 17.1246C8.47409 17.4945 8.99918 17.7999 9.56283 18.0281L10.5 18.4074V20.5H13.5V18.4074L14.4372 18.0281C15.0008 17.7999 15.5259 17.4945 15.9992 17.1246L16.7965 16.5012L18.6113 17.549L20.1113 14.9509L18.2989 13.9045L18.4378 12.9042C18.4787 12.6094 18.5 12.3076 18.5 12C18.5 11.6924 18.4787 11.3906 18.4378 11.0957L18.2989 10.0954L20.1113 9.04897L18.6113 6.45089Z"
        fill="currentColor"
      />
      <circle cx="12" cy="12" r="2.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  ),
  terminal: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fillRule="evenodd" clipRule="evenodd" d="M20.5 5.5H3.5V18.5H20.5V5.5ZM2 4V20H22V4H2Z" fill="currentColor" />
      <path d="M13 14H18V16H13V14Z" fill="currentColor" />
      <path
        d="M7.74264 7.75736L6.32843 9.17157L9.15685 12L6.32843 14.8284L7.74264 16.2426L11.9853 12L7.74264 7.75736Z"
        fill="currentColor"
      />
    </svg>
  ),
  usage: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 20h16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path
        d="M7 16.5V11M12 16.5V6.5M17 16.5v-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  ),
};

const BLOCK_EXPANDED_STORAGE_KEY = 'oysterun.sidebar_function_block_expanded.v1';

// The block's fold is remembered in this browser, like the sidebar itself.
export function useOysterunFunctionBlockExpanded(): [boolean, (next: boolean) => void] {
  const [expanded, setExpanded] = useState(() => {
    try {
      return window.localStorage.getItem(BLOCK_EXPANDED_STORAGE_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const update = useCallback((next: boolean) => {
    setExpanded(next);
    try {
      window.localStorage.setItem(BLOCK_EXPANDED_STORAGE_KEY, String(next));
    } catch {
      // A browser without storage keeps the fold for this page only.
    }
  }, []);
  return [expanded, update];
}

// A device with a keyboard shows the ⌘/ mark next to the link; touch does not.
const useKeyboardDevice = (): boolean => {
  const query = '(hover: hover) and (pointer: fine)';
  const [keyboard, setKeyboard] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(query);
    const change = () => setKeyboard(list.matches);
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, []);
  return keyboard;
};

const isApplePlatform = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

export function OysterunSidebarFunctionBlock({
  expanded,
  onToggle,
  activeTile,
  currentSessionId,
  onOpen,
  onOpenShortcuts,
}: {
  expanded: boolean;
  onToggle: () => void;
  activeTile: OysterunFunctionTileId | null;
  currentSessionId: string;
  onOpen: (path: string) => void;
  onOpenShortcuts: () => void;
}) {
  const mailUnread = useMailUnreadCount(true, activeTile === 'mail' ? 'mail' : 'other');
  const keyboard = useKeyboardDevice();
  return (
    <section
      className={css.Block}
      aria-label="Oysterun"
      data-testid="oysterun-sidebar-function-block"
      data-oysterun-function-block-expanded={String(expanded)}
    >
      <button
        type="button"
        className={css.Header}
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} Oysterun functions`}
        data-oysterun-sidebar-item={OYSTERUN_FUNCTION_BLOCK_HEADER_KEY}
        onClick={onToggle}
      >
        <span className={css.Chevron} aria-hidden="true">
          <OysterunChevron variant="inline" size={14} expanded={expanded} />
        </span>
        Oysterun
      </button>
      {expanded && (
        <>
          <div className={css.Grid}>
            {OYSTERUN_FUNCTION_TILES.map((tile) => {
              const path =
                tile.path ?? buildOysterunMessageSearchPath({ scope: 'all', sessionId: currentSessionId });
              const unread = tile.id === 'mail' ? formatMailUnreadCount(mailUnread) : '';
              return (
                <button
                  key={tile.id}
                  type="button"
                  className={css.Tile}
                  aria-current={activeTile === tile.id ? 'page' : undefined}
                  aria-label={unread ? `${tile.label}, ${unread} unread` : tile.label}
                  data-oysterun-sidebar-item={oysterunFunctionTileKey(tile.id)}
                  data-oysterun-function-tile={tile.id}
                  onClick={() => {
                    // The iOS keyboard stays up for the Terminal opened in this tap.
                    holdKeyboardForMenuPath(path);
                    onOpen(path);
                  }}
                >
                  <span className={css.TileIcon}>
                    {icons[tile.id]}
                    {unread && (
                      <span className={css.Badge} data-oysterun-mail-unread-badge="true">
                        {unread}
                      </span>
                    )}
                  </span>
                  <span>
                    {tile.lines ? (
                      <>
                        {tile.lines[0]}
                        <br />
                        {tile.lines[1]}
                      </>
                    ) : (
                      tile.label
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <div className={css.Footer}>
            <button
              type="button"
              className={css.ShortcutsLink}
              data-oysterun-keyboard-ring="true"
              data-testid="oysterun-sidebar-keyboard-shortcuts"
              onClick={onOpenShortcuts}
            >
              <span className={css.ShortcutsText}>Keyboard shortcuts</span>
              {keyboard && (
                <kbd className={css.ShortcutsKey} aria-label={isApplePlatform() ? 'Command slash' : 'Control slash'}>
                  {isApplePlatform() ? '⌘/' : 'Ctrl+/'}
                </kbd>
              )}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

// Owner Q1 "A" + P902 (Owner 1059862 A / 1059886 A): the sidebar header's ☰ holds
// the account actions. In the phone App workspace, "Scan QR Code" is prepended as
// the first item (approves current Host only); regular Web browser keeps Change Password & Logout.
export function OysterunSidebarAccountMenu({ onOpen }: { onOpen: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [workspaceQrOpen, setWorkspaceQrOpen] = useState(false);
  const isPhoneApp = isOysterunCapacitorAppRuntime();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    window.setTimeout(() => menuRef.current?.querySelector<HTMLElement>('button')?.focus(), 0);
    const pointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      // After this key reaches the keyboard-ring tracker, so the ☰ shows its ring.
      window.setTimeout(() => buttonRef.current?.focus(), 0);
    };
    document.addEventListener('pointerdown', pointer, true);
    // On the window, so Esc closes only this menu, not the drawer around it.
    window.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('pointerdown', pointer, true);
      window.removeEventListener('keydown', keydown, true);
    };
  }, [open]);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={css.MenuButton}
        data-oysterun-keyboard-ring="true"
        aria-label="Open menu"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="oysterun-sidebar-account-menu-button"
        onClick={() => setOpen((value) => !value)}
      >
        ☰
      </button>
      {open && (
        <div
          ref={menuRef}
          className={css.Menu}
          role="menu"
          aria-label="Account"
          data-testid="oysterun-sidebar-account-menu"
        >
          {isPhoneApp ? (
            <button
              key="scan-qr-code"
              type="button"
              role="menuitem"
              className={classNames(css.MenuItem)}
              data-oysterun-keyboard-ring="true"
              data-testid="oysterun-sidebar-scan-qr-btn"
              onClick={() => {
                setOpen(false);
                setWorkspaceQrOpen(true);
              }}
            >
              Scan QR Code
            </button>
          ) : null}
          {SHARED_HOST_MENU_ITEMS.map(([label, path]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              className={classNames(css.MenuItem)}
              data-oysterun-keyboard-ring="true"
              onClick={() => {
                setOpen(false);
                if (path === 'logout') logoutOysterunHost().catch(() => undefined);
                else onOpen(path);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {isPhoneApp ? (
        <OysterunWorkspaceQrApproval
          open={workspaceQrOpen}
          onClose={() => setWorkspaceQrOpen(false)}
        />
      ) : null}
    </>
  );
}
