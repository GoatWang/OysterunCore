import { OysterunChevron, OysterunMoreButton } from './OysterunControls';
import { oysterunRestoreFailureTag } from './OysterunRestoreFailureText';
import { getProviderAvatar } from '../../../provider-avatars/provider-avatar.mjs';
import classNames from 'classnames';
import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Icon, IconButton, Icons } from 'folds';
import { dispatchSessionReference } from '../../../session-data/session-reference-dispatch.mjs';
import {
  deriveSessionSwitcherViewportBounds,
  hasOtherUnreadSession,
} from '../../../connectivity/session-switcher-state.mjs';
import {
  canonicalClientSessionTags,
  groupRunningSessionsByPrimaryTag,
  getSessionTagExpansionStateOwner,
  isSessionTagGroupExpanded,
  isStoppedSessionsGroupExpanded,
  normalizeSessionTagIdentity,
  STOPPED_SESSIONS_GROUP_IDENTITY,
} from '../../../session-data/session-tag-groups.mjs';
import {
  classifyPostStopPage,
  resolvePostStopDestination,
} from '../../../session-data/post-stop-navigation.mjs';
import {
  getOysterunCleanSessionSurfaceFromPathname,
  getOysterunHostSessionChatPathForSession,
  fetchOysterunBugReportDraft,
  getOysterunHostSessionIdFromPathname,
  isOysterunCleanSessionAppPath,
  markOysterunSessionStopJump,
  oysterunHostPageErrorText,
  refreshOysterunSessionDecoration,
  refreshOysterunSessionMetadata,
  subscribeOysterunBugReportDraftEvent,
  type OysterunBugReportDraftEvent,
  subscribeOysterunSessionData,
  type OysterunSessionDataView,
  type OysterunSessionSwitcherRow,
} from './OysterunHostClient';
import * as css from './OysterunSessionSwitcher.css';
import './OysterunPageHeader.css';
import { focusOysterunComposerElement } from './OysterunShortcutKeyboard';
import {
  createOysterunPaletteSwitch,
  createOysterunSidebarKeyboardFocus,
  focusOysterunDrawerOnOpen,
  settleOysterunComposerFocus,
  settleOysterunPaletteSwitch,
} from './OysterunSidebarKeyboardFocus';
import { OysterunShellNoticeRegion } from './OysterunShellNotice';
import { OYSTERUN_TRAFFIC_LIMIT_MESSAGE, OYSTERUN_TRAFFIC_LIMIT_TITLE } from './oysterunTrafficLimit';
import { OysterunNotice } from './OysterunNotice';
import { useOysterunActionNotice } from './useOysterunActionNotice';
import { OysterunTransitionNotice } from './OysterunTransitionNotice';
import { OysterunTelegramListenerReminder } from './OysterunTelegramListenerReminder';
import { ScreenSize, useScreenSizeContext } from '../app/hooks/useScreenSize';
import { isOysterunPinnedSidebarLayout } from './device/OysterunDevicePolicy';
import {
  classifySessionChatNavigationFromUrls,
  SESSION_CHAT_NAVIGATION_OUTCOMES,
} from '../../../connectivity/session-navigation-intent.mjs';
import {
  calculateSessionActionMenuSafeRect,
  calculateSessionActionMenuPlacement,
  getSessionActionMenuNavigationIndex,
  installSessionActionMenuDismissListeners,
} from '../../../session-data/session-action-menu-interaction.mjs';
import {
  readDesktopChatSidebarPreference,
  subscribeDesktopChatSidebarPreference,
  writeDesktopChatSidebarPreference,
} from '../../../connectivity/desktop-chat-sidebar-preference.mjs';
import { OysterunSessionSelectContext } from './OysterunSessionSelect';
import {
  markSessionRowUnread,
  openSessionSetupForRow,
  RUNNING_SESSION_ROW_ACTIONS,
  runSessionLifecycleAction,
  SessionActionIcon,
  HISTORY_SESSION_ROW_ACTIONS,
  resumeUnavailableReason,
} from './sessionRowActions';
import {
  readOysterunDesiredOpenRestore,
  readOysterunStoppedSessionPreviews,
  readOysterunStoppedSessions,
  whenOysterunConnectionSettled,
  withOysterunStoppedSessionPreview,
} from './OysterunStoppedSessions';
import {
  createSessionSidebarFocusOrigin,
  holdSessionSidebarOrder,
  sessionSidebarFocusHoldsOrder,
  SESSION_SIDEBAR_STOPPED_GROUP_KEY,
  sessionSidebarEntryKey,
  sessionSidebarFocusAfterChange,
  sessionSidebarKeyDecision,
  type SessionSidebarItem,
} from '../../../session-data/session-sidebar-navigation.mjs';
import { REFRESH_ICON_PATH } from '../../../icons/refresh-icon.mjs';
import { OysterunShortcutController } from './OysterunShortcutController';
import { OysterunShortcutReference } from './OysterunShortcutReference';
import { OysterunNotificationHistoryModal } from './OysterunNotificationHistoryModal';
import { OysterunBugReportModal } from './OysterunBugReportModal';
import { recordOysterunNotificationHistory } from './OysterunNotificationHistory';
import { oysterunHostActionErrorText } from './oysterunUserError';
import {
  getOysterunActiveFunctionTile,
  OYSTERUN_FUNCTION_BLOCK_COLUMNS,
  OYSTERUN_FUNCTION_BLOCK_HEADER_KEY,
  OYSTERUN_FUNCTION_TILES,
  oysterunFunctionTileKey,
  OysterunSidebarAccountMenu,
  OysterunSidebarFunctionBlock,
  useOysterunFunctionBlockExpanded,
} from './OysterunSidebarFunctionBlock';
import { clearRecoveredSessionSwitcherError } from './sessionSwitcherError.mjs';
import { reopenOysterunSessionChat } from './OysterunInAppNavigation';
import { selectRunningDesiredOpenSessions } from '../../../session-data/desired-open-running.mjs';
import { useOysterunCapacitorSwipeBack } from './useOysterunCapacitorSwipeBack';
import {
  OYSTERUN_POST_STOP_STATE,
  OYSTERUN_SESSIONS_ENTRY_PATH,
  rememberOysterunLastChat,
} from './OysterunEntryDestination';

type Props = { currentSessionId: string };

type RowActionMenuState = {
  row: OysterunSessionSwitcherRow;
  returnFocus: HTMLElement;
  returnFocusKind: 'row' | 'actions';
  anchor: HTMLElement;
  point?: { x: number; y: number };
  left: number;
  top: number;
};

type ShellContextValue = {
  triggerRef: React.RefObject<HTMLButtonElement>;
  open: boolean;
  hasOtherUnread: boolean;
  transitionPending: boolean;
  transitionError?: string | null;
  retryTransition?: () => void;
  toggle: () => void;
  desktop: boolean;
  openSidebar: () => void;
  closeSidebar: () => void;
  handleSessionStopped: (stoppedSessionId: string) => Promise<void>;
  handleSessionRestarted: (sessionId: string, restartedSessionId?: string | null) => void;
};

export type OysterunSelectSessionOptions = { source?: string; retireSource?: boolean };

const ShellContext = createContext<ShellContextValue | null>(null);

const sessionItemId = (row: OysterunSessionSwitcherRow) => `session:${row.session_id}`;
const tagGroupItemKey = (identity: string) => `tag:${identity}`;

const DESKTOP_SIDEBAR_BODY_CLASS = 'oysterun-session-sidebar-expanded';
const readOysterunSafeAreaTopPx = (): number => {
  if (typeof document === 'undefined' || !document.body) return 0;
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:var(--oysterun-safe-area-top, env(safe-area-inset-top, 0px));pointer-events:none;visibility:hidden;';
  document.body.appendChild(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return Number.isFinite(height) && height > 0 ? height : 0;
};
const readPinnedSidebarViewportSize = () => ({
  width: document.body?.clientWidth || window.innerWidth,
  height: document.body?.clientHeight || window.innerHeight,
});
const desktopSidebarBodyOwners = new Set<symbol>();

const setDesktopSidebarBodyOwnership = (owner: symbol, expanded: boolean) => {
  if (expanded) desktopSidebarBodyOwners.add(owner);
  else desktopSidebarBodyOwners.delete(owner);
  document.body.classList.toggle(DESKTOP_SIDEBAR_BODY_CLASS, desktopSidebarBodyOwners.size > 0);
};

// P421: Chat keeps its header mounted (hidden) while a function page is shown,
// so the sidebar toggle that takes focus back is the one on screen.
const focusVisibleSidebarToggle = (fallback: HTMLElement | null) => {
  const visible = Array.from(
    document.querySelectorAll<HTMLElement>('[data-oysterun-sidebar-toggle="true"]')
  ).find((toggle) => toggle.getClientRects().length > 0);
  (visible ?? fallback)?.focus();
};

// P421 (Owner 2026-11-11 "A"): the sidebar toggle shows |< while the sidebar
// is open and >| while it is closed, in the box of the former three bars.
function SidebarToggleGlyph({ open }: { open: boolean }) {
  return (
    <svg className={css.ToggleGlyph} viewBox="0 0 24 24" aria-hidden="true">
      {open ? (
        <>
          <path d="M4.5 5v14" />
          <path d="M20 12H9m4.5-5L8.5 12l5 5" />
        </>
      ) : (
        <>
          <path d="M19.5 5v14" />
          <path d="M4 12h11m-4.5-5 5 5-5 5" />
        </>
      )}
    </svg>
  );
}

const sidebarToggleLabel = (open: boolean) => (open ? 'Collapse sidebar' : 'Open sidebar');

// P658: on phones and tablets a <button aria-haspopup> loses the row's ••• for screen readers. iOS WebKit (the
// iPhone App, Safari on iPhone and iPad) gives it no button role, so VoiceOver did not announce it as a button
// (Simulator: element type "other"; without aria-haspopup: "button"; any aria-haspopup value does it); Android's
// WebView leaves it out of the accessibility tree, so TalkBack never reached it (Pixel: absent; without
// aria-haspopup: a focusable Button). There the ••• omits aria-haspopup; desktop keeps it. aria-expanded still
// tells whether its menu is open.
function sessionActionsHasPopup(): 'menu' | undefined {
  if (typeof navigator === 'undefined') return 'menu';
  const userAgent = String(navigator.userAgent || '');
  const touchWebView =
    /\b(iPhone|iPad|iPod|Android)\b/.test(userAgent) ||
    (/\bMacintosh\b/.test(userAgent) && Number(navigator.maxTouchPoints) > 1);
  return touchWebView ? undefined : 'menu';
}

const displayTime = (value: string | null): string => {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    const hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const period = hours >= 12 ? 'PM' : 'AM';
    return `${period} ${hours % 12 || 12}:${minutes}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
};



const runtimeLabel = (runtime: string | null): string => {
  const normalized = String(runtime ?? '')
    .trim()
    .toLowerCase();
  if (normalized === 'matrix') return 'Matrix';
  if (normalized === 'xai' || normalized === 'grok') return 'Grok';
  if (normalized === 'agy') return 'Antigravity';
  if (normalized === 'opencode') return 'OpenCode';
  if (normalized === 'codex') return 'Codex';
  if (normalized === 'debug-fixture') return 'Fake';
  if (normalized === 'debug-large-tool-spillover') return 'Spillover Fake';
  if (normalized === 'debug-p135-codex-replay') return 'P135 Codex Replay';
  return 'Claude';
};

const folderName = (value: string | null): string => {
  const normalized = String(value ?? '').replace(/[\\/]+$/, '');
  return normalized.split(/[\\/]/).pop() || 'No folder';
};

// The provider avatar with its running dot, shared by the Session rows and the
// "Restoring…" rows (P421 Q-D "B").
function SessionAvatar({ row }: { row: { runtime: string | null; running?: boolean } }) {
  const providerAvatar = getProviderAvatar(row.runtime);
  return (
    /* The circle takes the icon's background so no accent colour fringes its edge. */
    <span className={css.Avatar}
      style={providerAvatar.background ? { background: providerAvatar.background } : undefined}>
      <img src={providerAvatar.src} alt={providerAvatar.label}
        className={classNames(css.ProviderAvatar,
          providerAvatar.background && (providerAvatar.bakedRim ? css.ProviderIconRim : css.ProviderIconInset))}
        style={providerAvatar.background ? { background: providerAvatar.background } : undefined} />
      {row.running && <span className={css.RuntimeDot} aria-label="Running" />}
    </span>
  );
}

function SessionRow({
  row,
  current,
  highlighted,
  unread,
  onSelect,
  onOpenActions,
  actionsExpanded,
}: {
  row: OysterunSessionSwitcherRow;
  current: boolean;
  highlighted: boolean;
  unread: boolean;
  actionsExpanded: boolean;
  onSelect: (row: OysterunSessionSwitcherRow) => void;
  onOpenActions: (
    row: OysterunSessionSwitcherRow,
    anchor: HTMLElement,
    point?: { x: number; y: number }
  ) => void;
}) {
  const title = row.session_name || row.session_id;
  const activity =
    row.kind === 'running'
      ? row.provider_activity ?? (row.provider_lifecycle_active === true ? 'typing' : null)
      : null;
  const activityLabel = activity === 'working' ? 'Working' : 'Typing';
  const preview =
    row.last_message_preview ||
    `${runtimeLabel(row.runtime)} · ${row.model || 'default model'} · ${folderName(
      row.agent_folder
    )}`;
  let stateDescription = row.kind === 'running' ? 'running' : 'stopped';
  if (current) stateDescription = 'current Session';
  const openKeyboardMenu = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    event.stopPropagation();
    onOpenActions(row, event.currentTarget);
  };
  return (
    <div
      className={classNames(css.Row, highlighted && css.CurrentRow)}
      data-testid={`oysterun-session-switcher-row-${row.session_id}`}
      data-oysterun-session-kind={row.kind}
      data-oysterun-session-unread={String(unread)}
      data-oysterun-session-running={String(row.running)}
      data-oysterun-session-resume-supported={String(row.resume_supported)}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const returnFocus = event.currentTarget.querySelector<HTMLElement>(`.${css.RowMain}`);
        onOpenActions(row, returnFocus ?? event.currentTarget, {
          x: event.clientX,
          y: event.clientY,
        });
      }}
    >
      <button
        type="button"
        className={css.RowMain}
        data-oysterun-session-row-main="true"
        data-oysterun-sidebar-item={sessionItemId(row)}
        aria-disabled="false"
        aria-current={highlighted ? 'page' : undefined}
        aria-label={`${title}, ${stateDescription}${activity ? `, ${activity}` : ''}${
          unread ? ', unread completed message' : ''
        }`}
        onClick={() => onSelect(row)}
        onKeyDown={openKeyboardMenu}
      >
        <span className={css.UnreadSlot} aria-hidden="true">
          {unread && <span className={css.UnreadDot} />}
        </span>
        <SessionAvatar row={row} />
        <span className={css.RowCopy}>
          <span className={classNames(css.RowTitle, unread && css.UnreadText)}>{title}</span>
          <span className={classNames(css.RowPreview, unread && css.UnreadText)}>{preview}</span>
        </span>
        <span className={classNames(css.RowMeta, unread && css.UnreadMeta)}>
          <span>{displayTime(row.last_active_at || row.started_at)}</span>
          {(current || activity || row.restore_failed) && (
            <span className={css.StatusTags}>
              {/* P361 (Owner 2026-10-23 A): a Session the Host could not restore. */}
              {row.restore_failed && (
                <span className={css.FailureTag}>
                  {oysterunRestoreFailureTag(row.restore_failed_reason, row.restore_failed_oom_confirmed)}
                </span>
              )}
              {current && <span className={css.Tag}>Current</span>}
              {activity && (
                <span className={classNames(css.Tag, css.TypingTag)} role="status">
                  {activityLabel}
                </span>
              )}
            </span>
          )}
        </span>
      </button>
      <OysterunMoreButton
        type="button"
        className={css.RowActions}
        aria-label={`Session actions for ${title}`}
        aria-haspopup={sessionActionsHasPopup()}
        aria-expanded={actionsExpanded}
        title="Session actions"
        onClick={(event) => {
          event.stopPropagation();
          onOpenActions(row, event.currentTarget);
        }}
        onKeyDown={openKeyboardMenu}
       />
    </div>
  );
}

type DesiredOpenEntry = {
  session_id: string;
  session_name?: string;
  agent_folder?: string;
  provider?: string;
  model?: string;
  state?: string;
};

// P361 (Owner 2026-10-23 A), moved from the former Sessions page (P421, Owner
// Q-D "B"): while a Host restart restores Sessions, each one still restoring
// shows once as "Restoring…" at the bottom of Running Sessions. It is not a
// Session yet, so it opens nothing.
function RestoringRow({ entry }: { entry: DesiredOpenEntry }) {
  const title = entry.session_name || entry.session_id || 'Previous Session';
  return (
    <div
      className={css.Row}
      data-desired-open-session-id={entry.session_id}
      data-desired-open-session-state={entry.state || 'restoring'}
    >
      <div className={css.RowMain}>
        <span className={css.UnreadSlot} aria-hidden="true" />
        <SessionAvatar row={{ runtime: entry.provider ?? null, running: false }} />
        <span className={css.RowCopy}>
          <span className={css.RowTitle}>{title}</span>
          <span className={css.RowPreview}>
            {`${runtimeLabel(entry.provider ?? null)} · ${entry.model || 'default model'} · ${folderName(
              entry.agent_folder ?? null
            )}`}
          </span>
        </span>
        <span className={css.RowMeta}>
          <span className={css.StatusTags}>
            <span className={css.Tag} role="status">
              Restoring…
            </span>
          </span>
        </span>
      </div>
    </div>
  );
}

// P632: Session Setup reads source_session_id, resume and folder once per mount (SessionSetupSurface
// remounts on a different combination); '' when the address is not Session Setup.
export const readSessionSetupEntryKey = (pathname: string, search: string): string => {
  if (pathname !== '/app/session-setup') return '';
  const params = new URLSearchParams(search);
  return JSON.stringify([
    params.get('source_session_id')?.trim() || '',
    params.get('resume') === '1',
    params.get('folder')?.trim() || '',
  ]);
};

export function OysterunSessionShellProvider({
  currentSessionId,
  onSelectSession,
  transitionPending,
  transitionError,
  transitionOperationId = 0,
  onRetryTransition,
  children,
}: {
  currentSessionId: string;
  onSelectSession: (sessionId: string, options?: OysterunSelectSessionOptions) => void;
  transitionPending: boolean;
  transitionError?: string | null;
  transitionOperationId?: number;
  onRetryTransition?: () => void;
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const rowActionMenuRef = useRef<HTMLDivElement>(null);
  // P657: where the open menu's anchor was when the menu was placed.
  const rowActionAnchorPlacedRef = useRef<{ element: HTMLElement; top: number; left: number } | null>(null);
  const rowActionMenuStateRef = useRef<RowActionMenuState>();
  const requestGenerationRef = useRef(0);
  const desktopSidebarBodyOwnerRef = useRef(Symbol('desktop-session-sidebar'));
  const [viewportSize, setViewportSize] = useState(readPinnedSidebarViewportSize);
  useEffect(() => {
    const sync = () => {
      const next = readPinnedSidebarViewportSize();
      setViewportSize((current) =>
        current.width === next.width && current.height === next.height ? current : next
      );
    };
    sync();
    window.addEventListener('resize', sync);
    let observer: ResizeObserver | undefined;
    if (
      typeof ResizeObserver !== 'undefined' &&
      typeof Element !== 'undefined' &&
      document.body instanceof Element
    ) {
      observer = new ResizeObserver(sync);
      observer.observe(document.body);
    }
    return () => {
      window.removeEventListener('resize', sync);
      observer?.disconnect();
    };
  }, []);
  const screenSize = useScreenSizeContext();
  // P770: unfolded foldables and mid-width screens (>= 660px, height > 479px) pin the Session sidebar
  // beside the full Chat page; other width-based components remain on OYSTERUN_DESKTOP_MIN_WIDTH (925px).
  const desktop =
    screenSize === ScreenSize.Desktop ||
    (screenSize === ScreenSize.Tablet &&
      isOysterunPinnedSidebarLayout(viewportSize.width, viewportSize.height));
  const phone = screenSize === ScreenSize.Mobile;
  const [functionBlockExpanded, setFunctionBlockExpanded] = useOysterunFunctionBlockExpanded();
  const [shortcutReferenceOpen, setShortcutReferenceOpen] = useState(false);
  const [notificationHistoryOpen, setNotificationHistoryOpen] = useState(false);
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [hasBugReportDraft, setHasBugReportDraft] = useState(false);
  const [externalBugReportEvent, setExternalBugReportEvent] =
    useState<OysterunBugReportDraftEvent | null>(null);
  const handleCloseBugReport = useCallback(() => setBugReportOpen(false), []);
  const handleBugReportDraftPresenceChange = useCallback((hasDraft: boolean) => {
    setHasBugReportDraft((prev) => (prev === hasDraft ? prev : hasDraft));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchOysterunBugReportDraft()
      .then((draft) => {
        if (!cancelled) setHasBugReportDraft(Boolean(draft));
      })
      .catch(() => undefined);
    const unsubscribe = subscribeOysterunBugReportDraftEvent((event) => {
      if (event.kind === 'bug_report.draft_ready') {
        setHasBugReportDraft((prev) => (prev === event.has_draft ? prev : event.has_draft));
        if (event.is_self) return;
        setExternalBugReportEvent(event);
        if (event.open && typeof document !== 'undefined' && document.visibilityState === 'visible') {
          setBugReportOpen(true);
        }
      } else if (event.kind === 'bug_report.draft_cleared' || event.kind === 'bug_report.submitted') {
        setHasBugReportDraft(false);
        if (event.is_self) return;
        setExternalBugReportEvent(event);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  const [openPreference, setOpen] = useState(() =>
    desktop ? readDesktopChatSidebarPreference(window) : false
  );
  const [projection, setProjection] = useState<OysterunSessionDataView>();
  const [loading, setLoading] = useState(false);
  type OwnedSidebarError = {
    owner: 'collection' | 'activity';
    message: string;
    displayMessage: string;
    instanceId: number;
  };
  const [ownedError, setOwnedError] = useState<OwnedSidebarError | null>(null);
  const ownedErrorRef = useRef<OwnedSidebarError | null>(null);
  ownedErrorRef.current = ownedError;
  const errorInstanceIdRef = useRef(0);
  const error = ownedError?.message ?? '';
  const errorOwner = ownedError?.owner ?? 'collection';
  const [activityLoading, setActivityLoading] = useState(false);
  const [dismissedTransitionInstance, setDismissedTransitionInstance] = useState('');
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>();
  const [rowActionMenu, setRowActionMenu] = useState<RowActionMenuState>();
  rowActionMenuStateRef.current = rowActionMenu;
  const [rowActionPending, setRowActionPending] = useState(false);
  const { actionNotice, showActionNotice, dismissActionNotice } = useOysterunActionNotice();
  const [dismissedCollectionNoticeInstanceId, dismissCollectionNoticeInstanceId] = useState<number | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  // P421: the sidebar belongs to every page (Chat, its sub-pages and the
  // function pages shown in the Chat main area). A function page leaves the
  // Session rows unhighlighted; the Current tag stays on the last Chat.
  const open = openPreference;
  const onSessionPage = isOysterunCleanSessionAppPath(location.pathname);
  // A function page (or the "No sessions yet" screen, or Search all Sessions)
  // has no composer on screen.
  const onFunctionPage =
    !onSessionPage &&
    (location.pathname.startsWith('/app/') ||
      location.pathname.startsWith('/oysterun-no-session/') ||
      new URLSearchParams(location.search).get('entry') === 'all');
  const sessionTagExpansionScope = window.location.origin;
  const tagExpansionOwner = useMemo(
    () => getSessionTagExpansionStateOwner(window.localStorage, sessionTagExpansionScope, window),
    [sessionTagExpansionScope]
  );
  const [tagExpansionState, setTagExpansionState] = useState<Record<string, boolean>>(() =>
    tagExpansionOwner.getState()
  );
  const [allStoppedRows, setAllStoppedRows] = useState<OysterunSessionSwitcherRow[]>([]);
  const [stoppedStatus, setStoppedStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const stoppedStatusRef = useRef(stoppedStatus);
  const pendingStoppedJumpRef = useRef(false);
  const focusedSidebarKeyRef = useRef<string>();
  // P528: when a pointer was last pressed inside the drawer; a focus right after it is a mouse or touch focus.
  const [sidebarFocusOrigin] = useState(() => createSessionSidebarFocusOrigin());
  const [sidebarKeyboardFocus] = useState(() => createOysterunSidebarKeyboardFocus());
  const [heldOrder, setHeldOrder] = useState<string[]>();
  const [viewportBounds, setViewportBounds] = useState<{
    top: number;
    height: number;
    bottomInset: number;
  }>();

  // P421 (Owner Q2 "A"): /app and sign-in reopen the last Chat viewed here.
  useEffect(() => {
    const chatSessionId =
      getOysterunCleanSessionSurfaceFromPathname(location.pathname) === 'chat'
        ? getOysterunHostSessionIdFromPathname(location.pathname)
        : undefined;
    if (chatSessionId) rememberOysterunLastChat(chatSessionId);
  }, [location.pathname]);

  // P421 (P488 rule): the phone and tablet drawer closes when the page changes. P632: a Duplicate
  // or New Session opened while Session Setup is shown changes only the query; a different Setup
  // entry (the entry key of SessionSetupSurface) is a page change too.
  const sessionSetupEntryKey = readSessionSetupEntryKey(location.pathname, location.search);
  useEffect(() => {
    if (!desktop) setOpen(false);
  }, [desktop, location.pathname, sessionSetupEntryKey]);

  useEffect(() => {
    if (!desktop) {
      setOpen(false);
      return undefined;
    }
    setOpen(readDesktopChatSidebarPreference(window));
    return subscribeDesktopChatSidebarPreference(setOpen, window);
  }, [desktop]);

  useEffect(
    () => tagExpansionOwner.subscribe((next) => setTagExpansionState(next)),
    [tagExpansionOwner]
  );

  const recordOwnedError = useCallback(
    (
      owner: 'collection' | 'activity',
      err: unknown,
      { forceNewInstance = false }: { forceNewInstance?: boolean } = {}
    ) => {
      const rawMessage =
        err instanceof Error && err.message
          ? err.message
          : owner === 'activity'
          ? 'Could not load Session activity.'
          : 'Could not load Sessions.';
      const displayMessage =
        owner === 'activity'
          ? oysterunHostActionErrorText("Couldn't update Session status", err, { isUpload: false })
          : oysterunHostPageErrorText(err, { isUpload: false });
      const current = ownedErrorRef.current;
      const isNewFailureEvent =
        forceNewInstance ||
        !current ||
        current.owner !== owner ||
        current.displayMessage !== displayMessage;
      const instanceId = isNewFailureEvent
        ? (errorInstanceIdRef.current += 1)
        : current.instanceId;
      const next: OwnedSidebarError = {
        owner,
        message: rawMessage,
        displayMessage,
        instanceId,
      };
      ownedErrorRef.current = next;
      setOwnedError(next);
      // P821 H5 (Owner Q4 = A): keep inline sidebar rendering (P459) and sync valid new
      // Activity failures to the P816 bell without flooding or P781 429 loops.
      if (
        owner === 'activity' &&
        isNewFailureEvent &&
        displayMessage &&
        displayMessage !== OYSTERUN_TRAFFIC_LIMIT_MESSAGE
      ) {
        recordOysterunNotificationHistory({
          message: displayMessage,
          error: true,
          dedupeKey: `error:${displayMessage}`,
          createdAt: new Date().toISOString(),
        });
      }
    },
    []
  );

  const retryActivityInBackground = useCallback(async () => {
    if (ownedErrorRef.current?.owner !== 'activity') return;
    const generation = requestGenerationRef.current;
    try {
      await refreshOysterunSessionDecoration({ changed: true });
      if (requestGenerationRef.current !== generation) return;
      setOwnedError((current) => (current?.owner === 'activity' ? null : current));
    } catch (err) {
      if (requestGenerationRef.current !== generation) return;
      if (ownedErrorRef.current?.owner !== 'activity') return;
      // Same-cause background retry reuses the current errorInstanceId so a dismissed
      // notice never re-pops; a changed cause issues a new instanceId.
      recordOwnedError('activity', err, { forceNewInstance: false });
    }
  }, [recordOwnedError]);

  const load = useCallback(async (force = false) => {
    requestGenerationRef.current += 1;
    const generation = requestGenerationRef.current;
    setLoading(true);
    setActivityLoading(false);
    if (force) {
      ownedErrorRef.current = null;
      setOwnedError(null);
    }
    try {
      const next = await refreshOysterunSessionMetadata(force);
      if (requestGenerationRef.current !== generation) return;
      setProjection(next);
      setLoading(false);
      setActivityLoading(true);
      try {
        await refreshOysterunSessionDecoration({ changed: force });
        if (requestGenerationRef.current !== generation) return;
        ownedErrorRef.current = null;
        setOwnedError(null);
      } catch (err) {
        if (requestGenerationRef.current !== generation) return;
        recordOwnedError('activity', err, { forceNewInstance: force });
      }
    } catch (err) {
      if (requestGenerationRef.current !== generation) return;
      recordOwnedError('collection', err, { forceNewInstance: force });
    } finally {
      if (requestGenerationRef.current === generation) {
        setLoading(false);
        setActivityLoading(false);
      }
    }
  }, [recordOwnedError]);

  useEffect(
    () =>
      subscribeOysterunSessionData((view) => {
        if (view.core_status === 'ready') setProjection(view);
        setOwnedError((current) => {
          const next = clearRecoveredSessionSwitcherError(current, view);
          ownedErrorRef.current = next;
          return next;
        });
        if (view.decoration_status !== 'ready') return;
        setUnreadSessionIds(
          new Set(
            view.previews
              .filter((preview) => preview.has_unread_completed_message === true)
              .map((preview) => preview.session_id)
          )
        );
      }),
    []
  );

  useEffect(() => {
    const retryIfActivityFailed = () => {
      if (ownedErrorRef.current?.owner === 'activity') {
        void retryActivityInBackground();
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        retryIfActivityFailed();
      }
    };
    window.addEventListener('online', retryIfActivityFailed);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('online', retryIfActivityFailed);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [retryActivityInBackground]);

  useEffect(() => {
    load(false).catch(() => undefined);
    return () => {
      requestGenerationRef.current += 1;
    };
  }, [load]);

  const setExplicitPresentationOpen = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (desktop) writeDesktopChatSidebarPreference(nextOpen, window);
    },
    [desktop]
  );

  const close = useCallback(
    (returnFocus = true, persistPreference = false) => {
      requestGenerationRef.current += 1;
      // Closing invalidates this presentation generation, including its busy glyph.
      setLoading(false);
      setActivityLoading(false);
      setOpen(false);
      if (persistPreference && desktop) writeDesktopChatSidebarPreference(false, window);
      setRowActionMenu(undefined);
      if (returnFocus) window.setTimeout(() => focusVisibleSidebarToggle(triggerRef.current), 0);
    },
    [desktop]
  );

  const closeRowActions = useCallback((restoreFocus = true) => {
    setRowActionMenu((current) => {
      if (restoreFocus)
        window.setTimeout(() => {
          if (!current) return;
          const currentRow = document.querySelector<HTMLElement>(
            `[data-testid="oysterun-session-switcher-row-${CSS.escape(current.row.session_id)}"]`
          );
          const fallback = currentRow?.querySelector<HTMLElement>(
            current.returnFocusKind === 'actions' ? `.${css.RowActions}` : `.${css.RowMain}`
          );
          sidebarKeyboardFocus.focus(current.returnFocus.isConnected ? current.returnFocus : fallback);
        }, 0);
      return undefined;
    });
  }, [sidebarKeyboardFocus]);

  const readSafeAreaInset = useCallback((propertyName: string) => {
    const parsed = Number.parseFloat(
      window.getComputedStyle(document.documentElement).getPropertyValue(propertyName)
    );
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  }, []);

  const openRowActions = useCallback(
    (row: OysterunSessionSwitcherRow, anchor: HTMLElement, point?: { x: number; y: number }) => {
      setRowActionMenu({
        row,
        returnFocus: anchor,
        returnFocusKind: anchor.matches(`.${css.RowActions}`) ? 'actions' : 'row',
        anchor,
        point,
        left: 0,
        top: 0,
      });
      window.setTimeout(
        () =>
          document
            .querySelector<HTMLElement>('[data-oysterun-session-action-menu] button:not(:disabled)')
            ?.focus(),
        0
      );
    },
    []
  );

  const positionRowActionMenu = useCallback(() => {
    const state = rowActionMenu;
    const panel = rowActionMenuRef.current;
    if (!state || !panel) return;
    const currentRow = document.querySelector<HTMLElement>(
      `[data-testid="oysterun-session-switcher-row-${CSS.escape(state.row.session_id)}"]`
    );
    const currentAnchor = state.anchor.isConnected
      ? state.anchor
      : currentRow?.querySelector<HTMLElement>(
          state.returnFocusKind === 'actions' ? `.${css.RowActions}` : `.${css.RowMain}`
        );
    if (!currentAnchor) {
      closeRowActions(false);
      return;
    }
    const composerRect = document
      .querySelector<HTMLElement>('[data-oysterun-routec-p020-composer-ime-transaction]')
      ?.getBoundingClientRect();
    const safeRect = calculateSessionActionMenuSafeRect({
      viewport: window.visualViewport,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      safeAreaInsets: {
        left: readSafeAreaInset('--safe-area-left'),
        top: readSafeAreaInset('--safe-area-top'),
        right: readSafeAreaInset('--safe-area-right'),
        bottom: readSafeAreaInset('--safe-area-bottom'),
      },
      bottomObstructionTop: composerRect && composerRect.height > 0 ? composerRect.top : undefined,
    });
    panel.style.maxWidth = `${Math.max(1, safeRect.right - safeRect.left)}px`;
    panel.style.maxHeight = `${Math.max(1, safeRect.bottom - safeRect.top)}px`;
    panel.style.overflowY = 'auto';
    const panelRect = panel.getBoundingClientRect();
    const panelWidth = panelRect.width;
    const panelHeight = panelRect.height;
    const anchorRect = currentAnchor.getBoundingClientRect();
    rowActionAnchorPlacedRef.current = { element: currentAnchor, top: anchorRect.top, left: anchorRect.left };
    const placement = calculateSessionActionMenuPlacement({
      anchorRect: state.point
        ? {
            left: state.point.x,
            right: state.point.x,
            top: state.point.y,
            bottom: state.point.y,
          }
        : anchorRect,
      panelWidth,
      panelHeight,
      safeRect,
      pointer: Boolean(state.point),
    });
    const { left, top } = placement;
    setRowActionMenu((current) => {
      if (!current || (current.left === left && current.top === top)) return current;
      return { ...current, left, top };
    });
  }, [closeRowActions, readSafeAreaInset, rowActionMenu]);

  useLayoutEffect(() => {
    if (!rowActionMenu) return undefined;
    positionRowActionMenu();
    return installSessionActionMenuDismissListeners({
      windowTarget: window,
      documentTarget: document,
      isMenuOrTriggerTarget: (target) =>
        target instanceof Element &&
        Boolean(
          target.closest('[data-oysterun-session-action-menu]') ||
            target.closest(`.${css.RowActions}`)
        ),
      // P657: the Session list updating while it is scrolled down makes the browser move its scroll position so
      // the rows stay where they are; that scroll does not move the menu's row and keeps the menu open.
      ignoreScroll: () => {
        const placed = rowActionAnchorPlacedRef.current;
        if (!placed || !placed.element.isConnected) return false;
        const rect = placed.element.getBoundingClientRect();
        return Math.abs(rect.top - placed.top) < 1 && Math.abs(rect.left - placed.left) < 1;
      },
      dismiss: ({ restoreFocus }) => closeRowActions(restoreFocus),
    });
  }, [closeRowActions, positionRowActionMenu, rowActionMenu]);

  useEffect(() => {
    if (!rowActionMenu) return undefined;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        const items = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-oysterun-session-action-menu] [role="menuitem"]:not(:disabled)'
          )
        );
        if (items.length === 0) return;
        event.preventDefault();
        const nextIndex = getSessionActionMenuNavigationIndex({
          key: event.key,
          currentIndex: items.indexOf(document.activeElement as HTMLElement),
          itemCount: items.length,
        });
        // P665: arrow keys are keyboard use, so the item takes the marker ring (also in WebKit).
        sidebarKeyboardFocus.fromKey();
        sidebarKeyboardFocus.focus(items[nextIndex]);
      }
    };
    document.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('keydown', keydown, true);
    };
  }, [closeRowActions, rowActionMenu, sidebarKeyboardFocus]);

  useEffect(() => {
    if (!open || desktop) {
      setViewportBounds(undefined);
      return undefined;
    }
    const updateViewportBounds = () => {
      setViewportBounds(
        deriveSessionSwitcherViewportBounds({
          viewport: window.visualViewport,
          innerHeight: window.innerHeight,
          headerHeight: 56 + readOysterunSafeAreaTopPx(),
          bottomObstructionHeight:
            document
              .querySelector<HTMLElement>('[data-oysterun-routec-p020-composer-ime-transaction]')
              ?.getBoundingClientRect().height ?? 0,
        })
      );
    };
    updateViewportBounds();
    window.addEventListener('resize', updateViewportBounds);
    window.addEventListener('orientationchange', updateViewportBounds);
    window.visualViewport?.addEventListener('resize', updateViewportBounds);
    window.visualViewport?.addEventListener('scroll', updateViewportBounds);
    return () => {
      window.removeEventListener('resize', updateViewportBounds);
      window.removeEventListener('orientationchange', updateViewportBounds);
      window.visualViewport?.removeEventListener('resize', updateViewportBounds);
      window.visualViewport?.removeEventListener('scroll', updateViewportBounds);
    };
  }, [desktop, open]);

  useEffect(() => {
    if (!open || desktop) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (rowActionMenuStateRef.current || (event.target instanceof Element && event.target.closest('.oysterun-notice'))) return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
      if (event.key === 'Tab' && drawerRef.current) {
        const focusable = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>('button:not(:disabled)')
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    window.setTimeout(() => focusOysterunDrawerOnOpen(drawerRef.current), 0);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [close, desktop, open]);

  useLayoutEffect(() => {
    const owner = desktopSidebarBodyOwnerRef.current;
    setDesktopSidebarBodyOwnership(owner, desktop && open);
    const observer = new MutationObserver(() => {
      if (
        desktopSidebarBodyOwners.size > 0 &&
        !document.body.classList.contains(DESKTOP_SIDEBAR_BODY_CLASS)
      ) {
        document.body.classList.add(DESKTOP_SIDEBAR_BODY_CLASS);
      }
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => {
      observer.disconnect();
      setDesktopSidebarBodyOwnership(owner, false);
    };
  }, [desktop, open]);

  const rows = useMemo(() => projection?.session_rows ?? [], [projection]);
  const runningRows = useMemo(() => rows.filter((row) => row.kind === 'running'), [rows]);
  const runningIdsKey = runningRows.map((row) => row.session_id).sort().join(',');
  const stoppedRowsExpanded = isStoppedSessionsGroupExpanded(tagExpansionState);
  const stoppedCountValue = projection?.stopped_count;
  // P459: the header draws from the Host's count. The list is read once Stopped
  // is expanded and the connection has settled, and again when a Session starts
  // or stops; previews wait until Stopped is opened.
  useEffect(() => {
    if (!open) return undefined;
    const status = stoppedRowsExpanded ? 'loading' : 'idle';
    setStoppedStatus(status);
    stoppedStatusRef.current = status;
    if (!stoppedRowsExpanded || stoppedCountValue === undefined) return undefined;
    let active = true;
    whenOysterunConnectionSettled()
      .then(readOysterunStoppedSessions)
      .then((next) => {
        if (!active) return;
        setAllStoppedRows(next);
        setStoppedStatus('ready');
        stoppedStatusRef.current = 'ready';
      })
      .catch(() => {
        if (!active) return;
        setStoppedStatus('failed');
        stoppedStatusRef.current = 'failed';
      });
    return () => {
      active = false;
    };
  }, [open, runningIdsKey, stoppedCountValue, stoppedRowsExpanded]);
  // P361 / P421 Q-D "B": the Host's restore after a restart, read while the
  // sidebar is open, when the running set changes, and every 5 s while it runs.
  const [desiredOpenRestore, setDesiredOpenRestore] = useState<unknown>(null);
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    let timer = 0;
    const read = () => {
      readOysterunDesiredOpenRestore()
        .then((restore) => {
          if (!active) return;
          setDesiredOpenRestore(restore);
          if (selectRunningDesiredOpenSessions(restore).length > 0) timer = window.setTimeout(read, 5_000);
        })
        .catch(() => undefined);
    };
    read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, runningIdsKey, stoppedCountValue]);
  const restoringEntries = useMemo(() => {
    const live = new Set(runningRows.map((row) => row.session_id));
    return (selectRunningDesiredOpenSessions(desiredOpenRestore) as DesiredOpenEntry[]).filter(
      (entry) => entry.session_id && !live.has(entry.session_id)
    );
  }, [desiredOpenRestore, runningRows]);
  const stoppedPreviewsPending = allStoppedRows.some((row) => row.status === 'loading');
  useEffect(() => {
    if (!open || !stoppedRowsExpanded || !stoppedPreviewsPending) return undefined;
    let active = true;
    readOysterunStoppedSessionPreviews()
      .then((previews) => {
        if (!active) return;
        setAllStoppedRows((current) =>
          current.map((row) => withOysterunStoppedSessionPreview(row, previews.get(row.session_id)))
        );
      })
      .catch(() => {
        if (active) {
          setAllStoppedRows((current) => current.map((row) => ({ ...row, status: 'unavailable' })));
        }
      });
    return () => {
      active = false;
    };
  }, [open, stoppedPreviewsPending, stoppedRowsExpanded]);
  const stoppedRows = useMemo(() => {
    const running = new Set(runningRows.map((row) => row.session_id));
    // A Session still restoring stays out of Stopped (P361).
    restoringEntries.forEach((entry) => running.add(entry.session_id));
    return allStoppedRows
      .filter((row) => !running.has(row.session_id))
      .sort(
        (a, b) =>
          Date.parse(b.last_active_at || b.started_at || '') -
          Date.parse(a.last_active_at || a.started_at || '')
      );
  }, [allStoppedRows, restoringEntries, runningRows]);
  useEffect(() => {
    if (
      rowActionMenu &&
      ![...runningRows, ...stoppedRows].some(
        (row) => row.session_id === rowActionMenu.row.session_id
      )
    ) {
      closeRowActions(true);
    }
  }, [closeRowActions, rowActionMenu, runningRows, stoppedRows]);
  const groupedRunningRows = useMemo(
    () => groupRunningSessionsByPrimaryTag(runningRows),
    [runningRows]
  );
  // P459: while focus is in the list its order holds; content still updates.
  const shownUntagged = holdSessionSidebarOrder(groupedRunningRows.untagged, heldOrder, sessionItemId);
  const shownGroups = holdSessionSidebarOrder(
    groupedRunningRows.groups,
    heldOrder,
    (group) => tagGroupItemKey(group.identity)
  ).map((group) => ({ ...group, rows: holdSessionSidebarOrder(group.rows, heldOrder, sessionItemId) }));
  const shownStoppedRows = holdSessionSidebarOrder(stoppedRows, heldOrder, sessionItemId);
  const stoppedExpanded = isStoppedSessionsGroupExpanded(tagExpansionState);
  const stoppedCount = stoppedCountValue ?? shownStoppedRows.length;
  const stoppedShown = stoppedCount > 0 || stoppedStatus === 'failed';
  const sidebarItems: SessionSidebarItem[] = [
    {
      key: OYSTERUN_FUNCTION_BLOCK_HEADER_KEY,
      type: 'blockHeader' as const,
      expanded: functionBlockExpanded,
    },
    ...(functionBlockExpanded
      ? OYSTERUN_FUNCTION_TILES.map((tile, index) => ({
          key: oysterunFunctionTileKey(tile.id),
          type: 'tile' as const,
          row: Math.floor(index / OYSTERUN_FUNCTION_BLOCK_COLUMNS),
          column: index % OYSTERUN_FUNCTION_BLOCK_COLUMNS,
        }))
      : []),
    ...shownUntagged.map((row) => ({ key: sessionItemId(row), type: 'session' as const })),
    ...shownGroups.flatMap((group) => {
      const groupKey = tagGroupItemKey(group.identity);
      const expanded = isSessionTagGroupExpanded(tagExpansionState, group.identity);
      return [
        { key: groupKey, type: 'group' as const, expanded },
        ...(expanded
          ? group.rows.map((row) => ({
              key: sessionItemId(row),
              type: 'session' as const,
              groupKey,
            }))
          : []),
      ];
    }),
    ...(stoppedShown
      ? [
          {
            key: SESSION_SIDEBAR_STOPPED_GROUP_KEY,
            type: 'group' as const,
            expanded: stoppedExpanded,
            stoppedGroup: true,
          },
          ...(stoppedExpanded
            ? shownStoppedRows.map((row) => ({
                key: sessionItemId(row),
                type: 'session' as const,
                groupKey: SESSION_SIDEBAR_STOPPED_GROUP_KEY,
                stopped: true,
              }))
            : []),
        ]
      : []),
  ];
  const sidebarItemsRef = useRef(sidebarItems);
  const previousSidebarItemsRef = useRef(sidebarItems);
  sidebarItemsRef.current = sidebarItems;
  const focusSidebarItem = useCallback((
    key: string | null | undefined,
    holdIfAlreadyFocused = false
  ) => {
    if (!key) return;
    const item = drawerRef.current?.querySelector<HTMLElement>(
      `[data-oysterun-sidebar-item="${CSS.escape(key)}"]`
    );
    // focus() does not emit another event when a pointer-focused row is
    // already active. Cmd+Shift+E still changes that row to keyboard mode.
    if (
      holdIfAlreadyFocused &&
      document.activeElement === item &&
      sessionSidebarFocusHoldsOrder({ fromPointer: sidebarFocusOrigin.current() })
    ) {
      setHeldOrder((held) => held ?? sidebarItemsRef.current.map((entry) => entry.key));
    }
    sidebarKeyboardFocus.focus(item);
    item?.scrollIntoView({ block: 'nearest' });
  }, [sidebarFocusOrigin, sidebarKeyboardFocus]);
  // Cmd+Shift+E and a Cmd+P switch land on the current Session, or the header it is folded under.
  const currentSidebarEntryKey = useCallback(() => {
    const currentRow = [...runningRows, ...stoppedRows].find(
      (row) => row.session_id === currentSessionId
    );
    const primaryTag = currentRow ? canonicalClientSessionTags(currentRow)[0] : undefined;
    let currentGroupKey: string | undefined;
    // A collapsed Stopped has no rows yet: a Session that is not running is in it.
    if (currentRow?.kind === 'history' || (currentSessionId && !currentRow)) {
      currentGroupKey = SESSION_SIDEBAR_STOPPED_GROUP_KEY;
    }
    else if (primaryTag) currentGroupKey = tagGroupItemKey(normalizeSessionTagIdentity(primaryTag));
    return sessionSidebarEntryKey({
      items: sidebarItemsRef.current,
      currentKey: currentRow ? sessionItemId(currentRow) : undefined,
      currentGroupKey,
    });
  }, [currentSessionId, runningRows, stoppedRows]);
  const focusSidebarEntry = useCallback(() => {
    sidebarFocusOrigin.keyboard();
    sidebarKeyboardFocus.fromKey();
    focusSidebarItem(currentSidebarEntryKey(), true);
  }, [currentSidebarEntryKey, focusSidebarItem, sidebarFocusOrigin, sidebarKeyboardFocus]);
  useLayoutEffect(() => {
    const previousItems = previousSidebarItemsRef.current;
    previousSidebarItemsRef.current = sidebarItems;
    const focusedKey = focusedSidebarKeyRef.current;
    if (!focusedKey) return;
    // A Session that stopped keeps its key but gets a new element under Stopped.
    if (
      !sidebarItems.some((item) => item.key === focusedKey) ||
      document.activeElement === document.body
    ) {
      focusSidebarItem(
        sessionSidebarFocusAfterChange({ previousItems, items: sidebarItems, focusedKey })
      );
    }
  });
  // Cmd+Down waits for Stopped: it jumps once the list is known.
  useEffect(() => {
    if (!pendingStoppedJumpRef.current || stoppedStatus === 'loading') return;
    if (stoppedExpanded && stoppedStatus === 'idle') return;
    if (stoppedCount > 0 && !stoppedExpanded) {
      tagExpansionOwner.setExpanded(STOPPED_SESSIONS_GROUP_IDENTITY, true);
      return;
    }
    pendingStoppedJumpRef.current = false;
    const last = shownStoppedRows[shownStoppedRows.length - 1];
    if (last) focusSidebarItem(sessionItemId(last));
    else if (stoppedStatus === 'failed') focusSidebarItem(SESSION_SIDEBAR_STOPPED_GROUP_KEY);
  });
  useEffect(() => {
    const handleSidebarKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const focusedKey = target?.getAttribute('data-oysterun-sidebar-item');
      if (!target || !focusedKey || rowActionMenuStateRef.current) return;
      if (event.key === 'Escape' && !desktop) return;
      const decision = sessionSidebarKeyDecision({
        items: sidebarItemsRef.current,
        focusedKey,
        key: event.key,
        meta: event.metaKey,
      });
      if (!decision) return;
      event.preventDefault();
      event.stopPropagation();
      sidebarKeyboardFocus.fromKey(decision.blur ? null : target);
      if (decision.blur) {
        focusedSidebarKeyRef.current = undefined;
        target.blur();
      } else if (decision.activate || decision.toggle) {
        target.click();
      } else if (decision.expandStopped) {
        pendingStoppedJumpRef.current = true;
        tagExpansionOwner.setExpanded(STOPPED_SESSIONS_GROUP_IDENTITY, true);
      } else {
        if (event.metaKey && event.key === 'ArrowDown' && stoppedStatusRef.current === 'loading') {
          pendingStoppedJumpRef.current = decision.focus === focusedKey;
        }
        focusSidebarItem(decision.focus);
      }
    };
    document.addEventListener('keydown', handleSidebarKey, true);
    return () => document.removeEventListener('keydown', handleSidebarKey, true);
  }, [desktop, focusSidebarItem, sidebarKeyboardFocus, tagExpansionOwner]);
  useEffect(() => sidebarKeyboardFocus.install(), [sidebarKeyboardFocus]);
  const shortcutSessionRows = useMemo(
    () => [
      ...groupedRunningRows.untagged,
      ...groupedRunningRows.groups.flatMap((group) => group.rows),
    ],
    [groupedRunningRows]
  );
  const hasOtherUnread = hasOtherUnreadSession({
    currentSessionId,
    previews: unreadSessionIds
      ? [...unreadSessionIds].map((sessionId) => ({
          session_id: sessionId,
          has_unread_completed_message: true,
        }))
      : rows,
  });

  const openSwitcher = useCallback(() => {
    setExplicitPresentationOpen(true);
    if (projection === undefined) {
      load(false).catch(() => undefined);
      return;
    }
    if (ownedErrorRef.current?.owner === 'activity') {
      void retryActivityInBackground();
    }
  }, [load, projection, retryActivityInBackground, setExplicitPresentationOpen]);

  // P421: a block tile or a ☰ menu item opens its page in the main area; the
  // phone and tablet drawer closes (P488 rule).
  const openFunctionPath = (path: string) => {
    if (!desktop) close(false);
    if (`${window.location.pathname}${window.location.search}` !== path) navigate(path);
  };
  const activeFunctionTile = getOysterunActiveFunctionTile(location.pathname, location.search);

  const toggleTagGroupExpanded = (identity: string) => {
    tagExpansionOwner.toggleExpanded(identity);
  };

  const selectRow = (row: OysterunSessionSwitcherRow) => {
    const targetPath = `/app/sessions/${encodeURIComponent(row.session_id.trim())}/chat`;
    // P421: from a function page a row opens that Chat as the former Sessions
    // page did; the Chat already loaded in the background is shown again.
    if (!isOysterunCleanSessionAppPath(window.location.pathname)) {
      if (!desktop) close(false);
      navigate(targetPath);
      return;
    }
    const outcome = classifySessionChatNavigationFromUrls({
      committedSessionId: currentSessionId,
      currentUrl: `${window.location.pathname}${window.location.search}`,
      targetUrl: targetPath,
      source: 'session_switcher',
      historyPolicy: 'push',
    });
    if (outcome === SESSION_CHAT_NAVIGATION_OUTCOMES.NOOP_EQUIVALENT) {
      // P293: this row refers to the committed Chat, even while another intent
      // is pending. Preserve its context and presentation; ClientRoot remains
      // the owner of the pending transaction and explicit navigation intents.
      // R1109 walk fix (P488 B1/A1): the phone overlay still closes, as for any
      // other Session; nothing navigates or reloads.
      if (!desktop) close(false);
      return;
    }
    // ROUND_20261117 walk W6B (Owner): on this Session's Explorer, File Preview, Profile or Loop page, its row opens
    // its Chat (it is the committed Session, so nothing switches).
    if (outcome === SESSION_CHAT_NAVIGATION_OUTCOMES.SAME_SESSION_CONTEXT_NAVIGATION) {
      if (!desktop) close(false);
      navigate(targetPath);
      return;
    }
    if (outcome !== SESSION_CHAT_NAVIGATION_OUTCOMES.CROSS_SESSION_TRANSITION) return;
    if (!desktop) close(false);
    // P236/P217: this projection UI only expresses selection intent. ClientRoot
    // owns the binding-ready switch and browser Back transaction; composer
    // draft, attachments and timeline scroll remain with their existing owners.
    onSelectSession(row.session_id);
  };

  // P485: after a Cmd+P switch the sidebar shows the new Session and the
  // composer takes the focus. The switch is ClientRoot's; this waits for it to
  // commit (at once when the current Session was chosen, P241).
  const [paletteSwitch] = useState(createOysterunPaletteSwitch);
  const settlePaletteSwitch = useCallback(() => {
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        const key = currentSidebarEntryKey();
        settleOysterunPaletteSwitch({
          sidebarOpen: open,
          entryItem: key
            ? drawerRef.current?.querySelector<HTMLElement>(
                `[data-oysterun-sidebar-item="${CSS.escape(key)}"]`
              )
            : null,
          keyboardFocus: sidebarKeyboardFocus,
          focusComposer: focusOysterunComposerElement,
        });
      })
    );
  }, [currentSidebarEntryKey, open, sidebarKeyboardFocus]);
  useEffect(() => {
    if (paletteSwitch.committed(currentSessionId)) settlePaletteSwitch();
  }, [currentSessionId, paletteSwitch, settlePaletteSwitch]);
  const selectRowFromPalette = (row: OysterunSessionSwitcherRow) => {
    const settleNow = paletteSwitch.select(row.session_id, currentSessionId);
    selectRow(row);
    if (settleNow) settlePaletteSwitch();
  };

  // P400: a stop made on the Session's Chat page moves to the top live
  // Session of the sidebar, or (P421) to the "No sessions yet" screen when
  // none is left. A stop
  // made on one of its sub-pages returns to its Chat (Owner Q10(b)). Stopping
  // any other Session, or a stop made elsewhere, leaves the page as it is
  // (Owner Q2 A, Q10(a) A).
  const handleSessionStopped = useCallback(
    async (stoppedSessionId: string) => {
      const stopped = stoppedSessionId.trim();
      const { pathname } = window.location;
      const page = classifyPostStopPage({
        stoppedSessionId: stopped,
        currentSessionId,
        pageSessionId: getOysterunHostSessionIdFromPathname(pathname),
        pageSurface: getOysterunCleanSessionSurfaceFromPathname(pathname),
        // P421: Search all Sessions is a function page, where a stop leaves the page.
        chatClientPage:
          !pathname.startsWith('/app/') &&
          new URLSearchParams(window.location.search).get('entry') !== 'all',
      });
      if (page === 'other') return;
      if (page === 'chat') markOysterunSessionStopJump(stopped);
      if (page === 'subpage') {
        if (!desktop) close(false);
        navigate(getOysterunHostSessionChatPathForSession(stopped));
        return;
      }
      // /app/sessions opens the next running Session, or the "No sessions
      // yet" screen; the stopped Session is never chosen there again.
      const openEntry = () =>
        navigate(OYSTERUN_SESSIONS_ENTRY_PATH, { state: { [OYSTERUN_POST_STOP_STATE]: stopped } });
      let view: OysterunSessionDataView;
      try {
        view = await refreshOysterunSessionMetadata(true);
      } catch {
        // The entry page reports its own load error.
        openEntry();
        return;
      }
      const destination = resolvePostStopDestination({
        rows: view.session_rows,
        stoppedSessionId: stopped,
        tagExpansionState: tagExpansionOwner.getState(),
      });
      if (destination.kind === 'no_session') {
        if (!desktop) close(false);
        openEntry();
        return;
      }
      if (!desktop) close(false);
      onSelectSession(destination.sessionId, { source: 'post_stop', retireSource: true });
    },
    [close, currentSessionId, desktop, navigate, onSelectSession, tagExpansionOwner]
  );

  // P429 (Owner Q10(b)): restarting the Session from its Chat or one of its
  // sub-pages reopens its Chat, as the Chat menu Restart does; restarting any
  // other Session leaves the page as it is.
  const handleSessionRestarted = useCallback(
    (sessionId: string, restartedSessionId?: string | null) => {
      const restarted = sessionId.trim();
      const { pathname } = window.location;
      const page = classifyPostStopPage({
        stoppedSessionId: restarted,
        currentSessionId,
        pageSessionId: getOysterunHostSessionIdFromPathname(pathname),
        pageSurface: getOysterunCleanSessionSurfaceFromPathname(pathname),
        chatClientPage: !pathname.startsWith('/app/'),
      });
      if (page === 'other') return;
      const reopened = restartedSessionId?.trim() || restarted;
      if (!desktop) close(false);
      reopenOysterunSessionChat(reopened, getOysterunHostSessionChatPathForSession(reopened));
    },
    [close, currentSessionId, desktop]
  );

  // P429: the Sessions page row actions, run from the sidebar row menu.
  const runRowLifecycleAction = async (
    action: 'stop' | 'restart',
    row: OysterunSessionSwitcherRow
  ) => {
    closeRowActions(false);
    try {
      const response = await runSessionLifecycleAction(action, row);
      if (action === 'stop') await handleSessionStopped(row.session_id);
      else handleSessionRestarted(row.session_id, response.session_id);
      refreshOysterunSessionMetadata(true).catch(() => undefined);
    } catch (err) {
      showActionNotice(oysterunHostPageErrorText(err), true);
    }
  };

  const markRowUnread = async (row: OysterunSessionSwitcherRow) => {
    if (!row.matrix_room_id || rowActionPending) return;
    setRowActionPending(true);
    try {
      const result = await markSessionRowUnread(row);
      showActionNotice(
        result.changed
          ? `${row.session_name || row.session_id} marked as unread.`
          : result.disabled_reason === 'already_unread'
          ? 'Session is already unread.'
          : 'No completed reply is available to mark unread.'
      );
      closeRowActions(true);
    } catch (err) {
      showActionNotice(
        oysterunHostActionErrorText("Couldn't mark Session as unread", err),
        true
      );
    } finally {
      setRowActionPending(false);
    }
  };

  const closeShortcutReference = useCallback(() => setShortcutReferenceOpen(false), []);

  // P487/P488 swipes on every page (P421): right opens the drawer, left closes
  // it; a right swipe with the drawer open, or at desktop width, does nothing.
  const closeSidebarFromGesture = useCallback(() => close(false, true), [close]);
  useOysterunCapacitorSwipeBack({
    enabled: true,
    sidebarOpen: open,
    wide: desktop,
    onOpenSidebar: openSwitcher,
    onCloseSidebar: closeSidebarFromGesture,
    onBack: () => undefined,
    back: false,
  });

  const contextValue = useMemo<ShellContextValue>(
    () => ({
      triggerRef,
      open,
      hasOtherUnread,
      transitionPending,
      transitionError,
      retryTransition: onRetryTransition,
      toggle: open ? () => close(true, true) : openSwitcher,
      desktop,
      openSidebar: openSwitcher,
      closeSidebar: () => close(false, true),
      handleSessionStopped,
      handleSessionRestarted,
    }),
    [
      close,
      desktop,
      handleSessionRestarted,
      handleSessionStopped,
      hasOtherUnread,
      open,
      openSwitcher,
      transitionPending,
      transitionError,
      onRetryTransition,
    ]
  );
  const actionRowUnread = rowActionMenu
    ? unreadSessionIds?.has(rowActionMenu.row.session_id) ??
      rowActionMenu.row.has_unread_completed_message === true
    : false;
  const markUnreadDisabledReason = !rowActionMenu
    ? ''
    : unreadSessionIds === undefined
    ? 'Session unread status is still loading'
    : actionRowUnread
    ? 'Session is already unread'
    : !rowActionMenu.row.latest_completed_event_id
    ? 'No completed reply is available to mark unread'
    : !rowActionMenu.row.matrix_room_id
    ? 'Session unread status is unavailable'
    : '';

  // P421 (Owner Q-A "B"): on a function page no composer is on screen, so
  // Reference is disabled like the current Session's own row.
  const referenceUnavailableReason = !rowActionMenu
    ? ''
    : rowActionMenu.row.session_id === currentSessionId
    ? 'Current Session cannot reference itself'
    : onFunctionPage
    ? 'Open a chat to reference'
    : '';

  const noticeInDrawer = open && !desktop;
  // P317: the Telegram listener reminder belongs to this Session's Chat only.
  const onCurrentChat =
    Boolean(currentSessionId) &&
    location.pathname === `/app/sessions/${encodeURIComponent(currentSessionId)}/chat`;
  const telegramReminder = onCurrentChat && (
    <OysterunTelegramListenerReminder
      sessionId={currentSessionId}
      alert={rows.find((row) => row.session_id === currentSessionId)?.telegram_listener_alert}
    />
  );
  // The transaction's presentation identity stays with this shell when its
  // single notice moves between the phone drawer and floating Chat context.
  const transitionNotice = (
    <OysterunTransitionNotice
      operationId={transitionOperationId}
      pending={transitionPending}
      error={transitionError}
      drawer={noticeInDrawer}
      dismissedInstance={dismissedTransitionInstance}
      onDismissInstance={setDismissedTransitionInstance}
    />
  );
  const rowNotice = actionNotice && (
    <OysterunNotice
      message={actionNotice.message}
      error={actionNotice.error}
      dismissLabel="Dismiss Session action notice"
      data-oysterun-action-notice-id={actionNotice.id}
      data-oysterun-action-notice-duration-ms={actionNotice.durationMs ?? 'state-owned'}
      onDismiss={dismissActionNotice}
    />
  );
  const collectionDetail = ownedError &&
    (errorOwner === 'activity' || error !== 'Failed to fetch') &&
    dismissedCollectionNoticeInstanceId !== ownedError.instanceId && (
      <div className={css.Error}>
        <OysterunNotice
          message={ownedError.displayMessage}
          error
          dismissLabel="Dismiss Sessions collection error"
          data-oysterun-notice-owner="collection"
          onDismiss={() => dismissCollectionNoticeInstanceId(ownedError.instanceId)}
        />
      </div>
    );

  return (
    <ShellContext.Provider value={contextValue}>
      <OysterunSessionSelectContext.Provider value={onSelectSession}>
      {children}
      <OysterunShortcutController
        currentSessionId={currentSessionId}
        sidebarOpen={open}
        sessions={shortcutSessionRows}
        openSidebar={openSwitcher}
        focusSidebar={focusSidebarEntry}
        closeSidebar={() => close(true, true)}
        selectSession={selectRowFromPalette}
        handleSessionStopped={handleSessionStopped}
        handleSessionRestarted={handleSessionRestarted}
        reportLifecycleError={(cause) => showActionNotice(oysterunHostPageErrorText(cause), true)}
        shortcutReferenceOpen={shortcutReferenceOpen}
        openShortcutReference={() => setShortcutReferenceOpen(true)}
      />
      {shortcutReferenceOpen && (
        <OysterunShortcutReference
          phone={screenSize === ScreenSize.Mobile}
          onClose={closeShortcutReference}
        />
      )}
      <OysterunNotificationHistoryModal
        open={notificationHistoryOpen}
        onClose={() => setNotificationHistoryOpen(false)}
      />
      <OysterunBugReportModal
        open={bugReportOpen}
        externalEvent={externalBugReportEvent}
        sidebarOpen={open}
        phone={phone}
        onClose={handleCloseBugReport}
        onDraftPresenceChange={handleBugReportDraftPresenceChange}
      />
      {/* P788 (Owner 2026-12-10 A): while the phone drawer is open the page-top notices sit behind it; they are
          not removed, dismissed or re-timed, and return on top when it closes (session-notice.css). */}
      <div
        className="oysterun-notice-rail"
        data-oysterun-notice-context="active"
        data-oysterun-notice-behind-drawer={noticeInDrawer ? 'true' : undefined}
      >
        <OysterunShellNoticeRegion className="" errorClassName="" />
        {!noticeInDrawer && rowNotice}
        {!noticeInDrawer && transitionNotice}
        {!noticeInDrawer && telegramReminder}
      </div>
      {open &&
        createPortal(
          <>
            {!desktop && (
              <button
                type="button"
                className={classNames(css.Backdrop, phone && css.PhoneBackdrop)}
                aria-label="Close Session switcher"
                onClick={() => close(true)}
              />
            )}
            <aside
              id="oysterun-session-switcher-drawer"
              ref={drawerRef}
              className={classNames(css.Drawer, desktop && css.DesktopSidebar, phone && css.PhoneDrawer)}
              style={
                viewportBounds && !desktop
                  ? ({
                      // P535: a phone drawer is pinned to the screen edges (PhoneDrawer); the measured visible height is
                      // shorter than the page in the iOS App and left a band at the bottom.
                      ...(phone ? {} : { top: viewportBounds.top, height: viewportBounds.height }),
                      '--p216-bottom-obstruction': `${viewportBounds.bottomInset}px`,
                    } as React.CSSProperties)
                  : {}
              }
              role={desktop ? 'navigation' : 'dialog'}
              aria-modal={desktop ? undefined : 'true'}
              aria-label="Session switcher"
              data-oysterun-session-switcher-presentation={
                desktop ? 'desktop-sidebar' : 'phone-overlay'
              }
              data-oysterun-session-switcher-backdrop={String(!desktop)}
              data-testid="oysterun-session-switcher-drawer"
              onPointerDownCapture={() => {
                sidebarFocusOrigin.pointer();
              }}
              onKeyDownCapture={() => {
                sidebarFocusOrigin.keyboard();
              }}
              onFocusCapture={(event) => {
                const target = event.target as HTMLElement;
                const fromPointer = sidebarFocusOrigin.consume();
                const key = target.getAttribute('data-oysterun-sidebar-item');
                if (!key) return;
                focusedSidebarKeyRef.current = key;
                // P528: only keyboard focus holds the order (P459).
                if (!sessionSidebarFocusHoldsOrder({ fromPointer })) return;
                setHeldOrder((held) => held ?? sidebarItems.map((item) => item.key));
              }}
              onBlurCapture={(event) => {
                const next = event.relatedTarget as HTMLElement | null;
                if (next?.hasAttribute('data-oysterun-sidebar-item')) return;
                const left = event.target as HTMLElement;
                window.setTimeout(() => {
                  // A row taken out of the list keeps its place for the move to its neighbour.
                  if (!left.isConnected) return;
                  if (document.activeElement?.hasAttribute('data-oysterun-sidebar-item')) return;
                  focusedSidebarKeyRef.current = undefined;
                  setHeldOrder(undefined);
                }, 0);
              }}
            >
              <div className={css.Heading}>
                <div className={css.HeadingCopy}>
                  <OysterunSidebarAccountMenu onOpen={openFunctionPath} />
                  {error && (
                    <span
                      className={css.FailureTag}
                      role="alert"
                      data-oysterun-collection-error-owner={errorOwner}
                    >
                      {errorOwner === 'activity'
                        ? 'Activity failed'
                        : error === OYSTERUN_TRAFFIC_LIMIT_MESSAGE
                        ? OYSTERUN_TRAFFIC_LIMIT_TITLE
                        : error === 'Failed to fetch'
                        ? error
                        : 'Load failed'}
                    </span>
                  )}
                  {(loading || activityLoading) && (
                    <span
                      className={css.TitleStatus}
                      role="status"
                      aria-label={
                        activityLoading ? 'Updating Session activity' : 'Loading Sessions'
                      }
                    >
                      <span className={css.TitleSpinner} aria-hidden="true" />
                      <span>
                        {activityLoading
                          ? 'Activity updating'
                          : projection
                          ? 'Refreshing'
                          : 'Loading'}
                      </span>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className={classNames(
                    css.TitleControl,
                    css.HeadingRefresh,
                    css.HeadingBugButton,
                    bugReportOpen && css.HeadingBellActive
                  )}
                  onClick={() => setBugReportOpen((current) => !current)}
                  aria-label="Report a Bug"
                  title="Report a Bug"
                  aria-expanded={bugReportOpen}
                  data-testid="oysterun-sidebar-bug-report"
                  data-has-draft={hasBugReportDraft ? 'true' : 'false'}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M8 6.5a4 4 0 0 1 8 0" />
                    <path d="M9.5 4.2L8 2.5M14.5 4.2L16 2.5" />
                    <rect x="7" y="7" width="10" height="12" rx="5" />
                    <path d="M12 7v12M7 11H4M7 15H4M17 11h3M17 15h3M8 8.5L5.5 7M16 8.5L18.5 7M8 17.5L5.5 19M16 17.5L18.5 19" />
                  </svg>
                  {hasBugReportDraft && (
                    <span
                      className={css.HeadingBugDraftDot}
                      data-testid="oysterun-sidebar-bug-draft-dot"
                      aria-hidden="true"
                    />
                  )}
                </button>
                <button
                  type="button"
                  className={classNames(
                    css.TitleControl,
                    css.HeadingRefresh,
                    notificationHistoryOpen && css.HeadingBellActive
                  )}
                  onClick={() => setNotificationHistoryOpen((current) => !current)}
                  aria-label="Notification history"
                  title="Notifications"
                  aria-expanded={notificationHistoryOpen}
                  data-testid="oysterun-sidebar-notification-bell"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={classNames(css.TitleControl, css.HeadingRefresh)}
                  onClick={() => void load(true).catch(() => undefined)}
                  aria-label="Refresh Sessions list"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />
                  </svg>
                </button>
                <button
                  type="button"
                  className={classNames(css.TitleControl, css.HeadingClose)}
                  onClick={() => close(true, true)}
                  aria-label="Close Session switcher"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
              <div className={css.Scroll} data-testid="oysterun-session-switcher-scroll">
                <OysterunSidebarFunctionBlock
                  expanded={functionBlockExpanded}
                  onToggle={() => setFunctionBlockExpanded(!functionBlockExpanded)}
                  activeTile={activeFunctionTile}
                  currentSessionId={currentSessionId}
                  onOpen={openFunctionPath}
                  onOpenShortcuts={() => setShortcutReferenceOpen(true)}
                />
                {noticeInDrawer && (
                  <div className={css.DrawerFeedback}>
                    {transitionNotice}
                    {rowNotice}
                  </div>
                )}
                {loading && !projection && !error && (
                  <div aria-label="Loading Sessions" aria-busy="true">
                    <div className={css.SectionLabel}>Running Sessions</div>
                    {[0, 1, 2].map((index) => (
                      <div key={index} className={classNames(css.Row, css.Placeholder)}>
                        <span />
                        <span className={css.Avatar}>…</span>
                        <span>Loading Session…</span>
                        <span />
                      </div>
                    ))}
                  </div>
                )}
                {!projection && collectionDetail}
                {projection && (
                  <>
                    {/* P421 (design D13): with nothing running, the block is followed by Stopped. */}
                    {(runningRows.length > 0 || restoringEntries.length > 0) && (
                      <div className={css.SectionLabel}>Running Sessions</div>
                    )}
                    {shownUntagged.map((row) => (
                      <SessionRow
                        key={row.session_id}
                        row={row}
                        current={row.session_id === currentSessionId}
                        highlighted={onSessionPage && row.session_id === currentSessionId}
                        unread={
                          unreadSessionIds?.has(row.session_id) ??
                          row.has_unread_completed_message === true
                        }
                        actionsExpanded={rowActionMenu?.row.session_id === row.session_id}
                        onSelect={selectRow}
                        onOpenActions={openRowActions}
                      />
                    ))}
                    {shownGroups.map((group) => {
                      const expanded = isSessionTagGroupExpanded(tagExpansionState, group.identity);
                      return (
                        <section
                          key={group.identity}
                          data-oysterun-session-tag-group={group.identity}
                        >
                          <button
                            type="button"
                            className={css.GroupHeader}
                            aria-expanded={expanded}
                            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${
                              group.label
                            } Sessions`}
                            title={`${expanded ? 'Collapse' : 'Expand'} ${group.label}`}
                            data-oysterun-session-tag-group-toggle={group.identity}
                            data-oysterun-sidebar-item={tagGroupItemKey(group.identity)}
                            onClick={() => toggleTagGroupExpanded(group.identity)}
                          >
                            <span
                              className={css.GroupChevron}
                              data-oysterun-session-tag-group-part="chevron"
                              aria-hidden="true"
                            >
                              <OysterunChevron variant="inline" size={14} expanded={expanded} />
                            </span>
                            <span
                              className={css.GroupLabel}
                              data-oysterun-session-tag-group-part="blank"
                            >
                              <span data-oysterun-session-tag-group-part="label">
                                {group.label}
                              </span>
                            </span>
                            <span
                              className={css.GroupCount}
                              data-oysterun-session-tag-group-part="count"
                            >
                              {group.rows.length}
                            </span>
                          </button>
                          {expanded &&
                            group.rows.map((row) => (
                              <SessionRow
                                key={row.session_id}
                                row={row}
                                current={row.session_id === currentSessionId}
                        highlighted={onSessionPage && row.session_id === currentSessionId}
                                unread={
                                  unreadSessionIds?.has(row.session_id) ??
                                  row.has_unread_completed_message === true
                                }
                                actionsExpanded={rowActionMenu?.row.session_id === row.session_id}
                                onSelect={selectRow}
                                onOpenActions={openRowActions}
                              />
                            ))}
                        </section>
                      );
                    })}
                    {/* Owner Q-D (2026-11-13): at the bottom of Running Sessions,
                      after the tag groups and before Stopped, as on the former Sessions page. */}
                    {restoringEntries.map((entry) => (
                      <RestoringRow key={`restoring:${entry.session_id}`} entry={entry} />
                    ))}
                    {stoppedShown && (
                      <section data-oysterun-session-stopped-group="true">
                        <button
                          type="button"
                          className={classNames(css.GroupHeader, css.StoppedGroupHeader)}
                          aria-expanded={stoppedExpanded}
                          aria-label={`${stoppedExpanded ? 'Collapse' : 'Expand'} Stopped Sessions`}
                          title={`${stoppedExpanded ? 'Collapse' : 'Expand'} Stopped`}
                          data-oysterun-sidebar-item={SESSION_SIDEBAR_STOPPED_GROUP_KEY}
                          onClick={() =>
                            tagExpansionOwner.setExpanded(
                              STOPPED_SESSIONS_GROUP_IDENTITY,
                              !stoppedExpanded
                            )
                          }
                        >
                          <span className={css.GroupChevron} aria-hidden="true">
                            <OysterunChevron variant="inline" size={14} expanded={stoppedExpanded} />
                          </span>
                          <span className={css.GroupLabel}>Stopped</span>
                          <span className={css.GroupCount}>
                            {stoppedStatus === 'failed' ? 'Load failed' : stoppedCount}
                          </span>
                        </button>
                        {stoppedExpanded &&
                          shownStoppedRows.map((row) => (
                            <SessionRow
                              key={row.session_id}
                              row={row}
                              current={row.session_id === currentSessionId}
                        highlighted={onSessionPage && row.session_id === currentSessionId}
                              unread={false}
                              actionsExpanded={rowActionMenu?.row.session_id === row.session_id}
                              onSelect={selectRow}
                              onOpenActions={openRowActions}
                            />
                          ))}
                      </section>
                    )}
                    {collectionDetail}
                  </>
                )}
              </div>
            </aside>
            {rowActionMenu && (
              <div
                ref={rowActionMenuRef}
                className={css.ActionMenu}
                role="menu"
                aria-label={`Session actions for ${
                  rowActionMenu.row.session_name || rowActionMenu.row.session_id
                }`}
                data-oysterun-session-action-menu="true"
                style={{ left: rowActionMenu.left, top: rowActionMenu.top }}
              >
                {rowActionMenu.row.kind === 'running' && (
                <button
                  type="button"
                  role="menuitem"
                  data-oysterun-keyboard-ring="true"
                  className={css.ActionMenuButton}
                  disabled={Boolean(referenceUnavailableReason)}
                  aria-disabled={Boolean(referenceUnavailableReason)}
                  title={referenceUnavailableReason || 'Insert an @@ Session reference'}
                  aria-label={
                    referenceUnavailableReason
                      ? `Reference unavailable. ${referenceUnavailableReason}`
                      : 'Reference. Insert an @@ Session reference'
                  }
                  onClick={() => {
                    const inserted = dispatchSessionReference({
                      sessionId: rowActionMenu.row.session_id,
                      sessionName: rowActionMenu.row.session_name || rowActionMenu.row.session_id,
                    });
                    if (!inserted) {
                      showActionNotice('Could not insert the Session reference.', true);
                      return;
                    }
                    closeRowActions(false);
                    if (!desktop) close(false);
                    settleOysterunComposerFocus({ focusComposer: focusOysterunComposerElement });
                  }}
                >
                  <span className={css.ActionMenuIcon} aria-hidden="true">
                    <Icon size="100" src={Icons.Link} />
                  </span>
                  <span className={css.ActionMenuLabel}>Reference</span>
                </button>
                )}
                {rowActionMenu.row.kind !== 'running' &&
                  HISTORY_SESSION_ROW_ACTIONS.map((action) => {
                    const { row } = rowActionMenu;
                    const unavailable = action.id === 'resume' && !row.resume_supported;
                    return (
                      <button
                        key={action.id}
                        type="button"
                        role="menuitem"
                        data-oysterun-keyboard-ring="true"
                        className={css.ActionMenuButton}
                        disabled={unavailable}
                        aria-disabled={unavailable}
                        onClick={() => {
                          closeRowActions(false);
                          if (!desktop) close(false);
                          openSessionSetupForRow(action.id as 'duplicate' | 'resume', row, navigate);
                        }}
                      >
                        <span className={css.ActionMenuIcon} aria-hidden="true">
                          <SessionActionIcon name={action.icon} />
                        </span>
                        <span
                          className={classNames(
                            css.ActionMenuLabel,
                            unavailable && css.ActionMenuUnavailableReason
                          )}
                        >
                          {unavailable ? resumeUnavailableReason(row) : action.label}
                        </span>
                      </button>
                    );
                  })}
                {rowActionMenu.row.kind === 'running' && RUNNING_SESSION_ROW_ACTIONS.map((action) => {
                  const { row } = rowActionMenu;
                  if (action.id === 'mark_unread') {
                    return (
                      <button
                        key={action.id}
                        type="button"
                        role="menuitem"
                        data-oysterun-keyboard-ring="true"
                        className={css.ActionMenuButton}
                        disabled={Boolean(markUnreadDisabledReason) || rowActionPending}
                        aria-disabled={Boolean(markUnreadDisabledReason) || rowActionPending}
                        aria-label={
                          markUnreadDisabledReason
                            ? `${action.label}. ${markUnreadDisabledReason}`
                            : action.label
                        }
                        title={markUnreadDisabledReason || action.label}
                        onClick={() => void markRowUnread(row)}
                      >
                        <span className={css.ActionMenuIcon} aria-hidden="true">
                          <SessionActionIcon name={action.icon} />
                        </span>
                        <span className={css.ActionMenuLabel}>
                          {rowActionPending ? 'Marking as unread…' : action.label}
                        </span>
                      </button>
                    );
                  }
                  return (
                    <button
                      key={action.id}
                      type="button"
                      role="menuitem"
                      data-oysterun-keyboard-ring="true"
                      className={classNames(
                        css.ActionMenuButton,
                        action.danger && css.ActionMenuButtonDanger
                      )}
                      onClick={() => {
                        if (action.id === 'duplicate') {
                          closeRowActions(false);
                          const returnPath =
                            getOysterunCleanSessionSurfaceFromPathname(location.pathname) === 'chat'
                              ? `${location.pathname}${location.search}${location.hash}`
                              : undefined;
                          openSessionSetupForRow('duplicate', row, navigate, { returnPath });
                        } else if (action.id === 'stop' || action.id === 'restart') {
                          runRowLifecycleAction(action.id, row).catch(() => undefined);
                        }
                      }}
                    >
                      <span className={css.ActionMenuIcon} aria-hidden="true">
                        <SessionActionIcon name={action.icon} />
                      </span>
                      <span className={css.ActionMenuLabel}>{action.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>,
          document.body
        )}
      </OysterunSessionSelectContext.Provider>
    </ShellContext.Provider>
  );
}

/** P400: the shared post-stop jump for every Stop entry inside the Chat client. */
export function useOysterunPostStopNavigation(): (stoppedSessionId: string) => Promise<void> {
  const shell = useContext(ShellContext);
  return (
    shell?.handleSessionStopped ??
    (async () => {
      throw new Error('The Session shell is required to stop a Session from Chat.');
    })
  );
}


export function OysterunSessionSwitcher({ currentSessionId: _currentSessionId }: Props) {
  const shell = useContext(ShellContext);
  if (!shell) return null;
  return (
    <IconButton
      ref={shell.triggerRef}
      fill="None"
      className={css.Trigger}
      onClick={shell.toggle}
      aria-label={sidebarToggleLabel(shell.open)}
      title={sidebarToggleLabel(shell.open)}
      aria-expanded={shell.open}
      aria-controls="oysterun-session-switcher-drawer"
      aria-busy={shell.transitionPending}
      data-testid="oysterun-routec-room-header-session-switcher"
      data-oysterun-session-switcher-trigger="true"
      data-oysterun-sidebar-toggle="true"
    >
      <SidebarToggleGlyph open={shell.open} />
      {shell.hasOtherUnread && <span className={css.AggregateDot} aria-hidden="true" />}
    </IconButton>
  );
}

/**
 * P421: the same sidebar toggle at the top left of a first-level function
 * page (it replaces that page's ☰ menu or its ← to the Sessions page). The
 * Host pages keep their own button reset, so the box is restated inline.
 */
export function OysterunPageSidebarToggle() {
  const shell = useContext(ShellContext);
  if (!shell) return null;
  return (
    <IconButton
      fill="None"
      className={css.Trigger}
      style={{
        margin: 0,
        padding: 0,
        border: 0,
        background: 'transparent',
        color: 'inherit',
        flexShrink: 0,
      }}
      onClick={shell.toggle}
      aria-label={sidebarToggleLabel(shell.open)}
      title={sidebarToggleLabel(shell.open)}
      aria-expanded={shell.open}
      aria-controls="oysterun-session-switcher-drawer"
      data-testid="oysterun-page-sidebar-toggle"
      data-oysterun-sidebar-toggle="true"
    >
      <SidebarToggleGlyph open={shell.open} />
      {shell.hasOtherUnread && <span className={css.AggregateDot} aria-hidden="true" />}
    </IconButton>
  );
}

export function OysterunSessionOpeningStatus() {
  const shell = useContext(ShellContext);
  // Owner UI-REVISION-02: failed opening keeps its full notice/Retry, without a title pill.
  if (!shell?.transitionPending || shell.transitionError) return null;
  return (
    <span
      className={css.TitleStatus}
      role="status"
      aria-label="Opening Session"
      data-oysterun-session-opening-status="true"
    >
      <span className={css.TitleSpinner} aria-hidden="true" />
      <span>Opening</span>
    </span>
  );
}

export function OysterunSessionOpeningRetry() {
  const shell = useContext(ShellContext);
  if (!shell?.transitionError || !shell.retryTransition) return null;
  return (
    <button
      type="button"
      className={css.TitleControl}
      aria-label="Retry opening Session"
      onClick={shell.retryTransition}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />
      </svg>
    </button>
  );
}
