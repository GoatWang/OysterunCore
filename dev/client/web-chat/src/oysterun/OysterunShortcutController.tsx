import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { openWebsiteBrowser } from './surfaces/standalone/openWebsiteBrowser';
import {
  getOysterunCleanSessionSurfaceFromPathname,
  getOysterunHostSessionBrowserPath,
  getOysterunHostSessionChatPathForSession,
  getOysterunHostSessionIdFromPathname,
  getKnownOysterunRouteCWebsiteTarget,
  refreshOysterunRouteCWebsiteTarget,
  subscribeOysterunRouteCWebsiteTarget,
  isOysterunCurrentChatReadOnly,
  isOysterunCleanSessionAppPath,
  refreshOysterunSessionMetadata,
  type OysterunRouteCWebsiteTarget,
  type OysterunSessionSwitcherRow,
} from './OysterunHostClient';
// P598 item 9 (Owner Q2 A): the App opens Host websites and Host pages in the App on iOS and Android.
import { isOysterunNativeApp } from './device/OysterunDevice';
import { logoutOysterunHost } from './OysterunHostAuthBoundary';
import {
  OysterunShortcutPalette,
  type OysterunShortcutConfirmation,
} from './OysterunShortcutPalette';
import { runSessionLifecycleAction } from './sessionRowActions';
import {
  moveShortcutSelection,
  OYSTERUN_ACCOUNT_PALETTE_COMMANDS,
  OYSTERUN_FUNCTION_PALETTE_COMMANDS,
  filterShortcutCommandsForFunctionPage,
  filterShortcutCommandsForReadOnlyChat,
  type OysterunShortcutCommand,
  type OysterunShortcutPaletteMode,
} from './shortcutPalette';
import { buildOysterunMessageSearchPath } from './messageSearchPaths';
import { isOysterunShortcutReferenceKey } from './shortcutReference';
import {
  OYSTERUN_FOCUS_MESSAGES_EVENT,
  OYSTERUN_JUMP_TO_LATEST_EVENT,
} from './OysterunTimelineKeyboard';
import {
  blurOysterunFocusedTextControlOnEscape,
  focusOysterunComposerElement,
  getOysterunShortcutKey,
  isOysterunComposerFocusShortcut,
  isOysterunInputMethodEscape,
  shouldIgnoreOysterunShortcutEvent,
} from './OysterunShortcutKeyboard';

type Props = {
  currentSessionId: string;
  sidebarOpen: boolean;
  sessions: readonly OysterunSessionSwitcherRow[];
  openSidebar: () => void;
  focusSidebar: () => void;
  closeSidebar: () => void;
  selectSession: (row: OysterunSessionSwitcherRow) => void;
  handleSessionStopped: (sessionId: string) => Promise<void>;
  handleSessionRestarted: (sessionId: string, restartedSessionId?: string | null) => void;
  reportLifecycleError: (error: unknown) => void;
  shortcutReferenceOpen: boolean;
  openShortcutReference: () => void;
};

const isApplePlatform = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

// P421 (Owner Q5 "A"): while the cursor is in the Terminal's screen, every key
// goes to the terminal.
const isInsideTerminalScreen = (target: EventTarget | null): boolean =>
  target instanceof Element && Boolean(target.closest('.terminal-screen, .xterm'));

// P421: a function page is any page shown in the main area that is not a
// Session's Chat or one of its pages; Search opened from a Session's Chat
// stays with that Session.
const isFunctionPage = (pathname: string, search: string): boolean => {
  if (isOysterunCleanSessionAppPath(pathname)) return false;
  if (pathname.startsWith('/app/')) return true;
  return new URLSearchParams(search).get('entry') === 'all';
};

export function OysterunShortcutController({
  currentSessionId,
  sidebarOpen,
  sessions,
  openSidebar,
  focusSidebar,
  closeSidebar,
  selectSession,
  handleSessionStopped,
  handleSessionRestarted,
  reportLifecycleError,
  shortcutReferenceOpen,
  openShortcutReference,
}: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const [paletteMode, setPaletteMode] = useState<OysterunShortcutPaletteMode>();
  const [confirmation, setConfirmation] = useState<OysterunShortcutConfirmation>();
  const returnFocusRef = useRef<HTMLElement>();
  const [websiteTarget, setWebsiteTarget] = useState<OysterunRouteCWebsiteTarget>();
  const functionPage = isFunctionPage(location.pathname, location.search);
  const onComposerPage = getOysterunCleanSessionSurfaceFromPathname(location.pathname) === 'chat';
  const readOnlyStoppedChat = onComposerPage && isOysterunCurrentChatReadOnly();
  const pageSessionId = getOysterunHostSessionIdFromPathname(location.pathname) || currentSessionId;
  const pageSession = sessions.find((row) => row.session_id === pageSessionId);

  const focusComposer = useCallback(() => {
    if (!onComposerPage) return false;
    const composer = document.querySelector<HTMLElement>('[data-editable-name="RoomInput"]');
    if (!composer) return false;
    return focusOysterunComposerElement(composer);
  }, [onComposerPage]);

  const focusVisibleSessionRow = useCallback(() => {
    if (!sidebarOpen) openSidebar();
    window.requestAnimationFrame(() => window.requestAnimationFrame(focusSidebar));
  }, [focusSidebar, openSidebar, sidebarOpen]);

  const closePalette = useCallback((restoreFocus = true) => {
    setPaletteMode(undefined);
    setConfirmation(undefined);
    if (restoreFocus) {
      window.setTimeout(() => returnFocusRef.current?.focus({ preventScroll: true }), 0);
    }
  }, []);

  const openPalette = useCallback((mode: OysterunShortcutPaletteMode) => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    setConfirmation(undefined);
    setPaletteMode(mode);
  }, []);

  // P682: the same per-Session Website target as the Session menu (one query, kept on failure).
  useEffect(() => {
    if (!currentSessionId) {
      setWebsiteTarget(undefined);
      return undefined;
    }
    const apply = () => setWebsiteTarget(getKnownOysterunRouteCWebsiteTarget(currentSessionId).target);
    apply();
    const unsubscribe = subscribeOysterunRouteCWebsiteTarget(apply);
    refreshOysterunRouteCWebsiteTarget(currentSessionId).catch(() => undefined);
    return unsubscribe;
  }, [currentSessionId]);

  const primaryLabel = isApplePlatform() ? '⌘' : 'Ctrl+';
  const commands = useMemo<OysterunShortcutCommand[]>(() => {
    const list: OysterunShortcutCommand[] = [
      ...OYSTERUN_FUNCTION_PALETTE_COMMANDS.map((command) => ({
        ...command,
        shortcut: command.shortcut === 'PRIMARY_SHIFT_F' ? `${primaryLabel}⇧F` : command.shortcut,
      })),
      { id: 'in-chat-explorer', label: 'Open In-Chat Explorer', detail: "This Session's files", glyph: '▣' },
      { id: 'pinned', label: 'Show Pinned Messages', glyph: '⚑' },
      { id: 'search', label: 'Search Messages', detail: 'In this Session', glyph: '⌕' },
      { id: 'loop', label: 'Open Loop', glyph: '◴' },
      { id: 'profile', label: 'Open Session Profile', glyph: '♙' },
      { id: 'switch-model', label: 'Switch model…', detail: 'This Session, from its next turn', glyph: '⇄' },
      {
        id: 'toggle-sidebar',
        label: 'Toggle Session List',
        shortcut: `${primaryLabel}B`,
        glyph: '◫',
      },
      {
        id: 'focus-sidebar',
        label: 'Focus Session List',
        shortcut: `${primaryLabel}⇧E`,
        glyph: '≡',
      },
      {
        id: 'switch-session',
        label: 'Switch Session…',
        shortcut: `${primaryLabel}P`,
        glyph: '↔',
      },
      { id: 'focus-composer', label: 'Focus Composer', shortcut: '⌃`', glyph: 'T' },
      ...OYSTERUN_ACCOUNT_PALETTE_COMMANDS,
    ];
    if (onComposerPage) {
      list.splice(
        OYSTERUN_FUNCTION_PALETTE_COMMANDS.length + 1,
        0,
        { id: 'jump-latest', label: 'Jump to Latest', glyph: '↓' },
        { id: 'focus-messages', label: 'Focus Messages',
          detail: 'Then j/k scroll 1/3 page',
          shortcut: `${primaryLabel}1 · j/k`,
          glyph: '1',
        }
      );
    }
    if (websiteTarget) list.push({ id: 'website', label: 'Open Website', glyph: '◎' });
    list.push(
      {
        id: 'restart-session',
        label: 'Restart Session',
        detail: 'Asks to confirm',
        glyph: '↻',
      },
      {
        id: 'stop-session',
        label: 'Stop Session',
        detail: 'Asks to confirm',
        glyph: '⏻',
        danger: true,
      }
    );
    if (functionPage) {
      return filterShortcutCommandsForFunctionPage(list, { hasSession: Boolean(pageSessionId) });
    }
    return readOnlyStoppedChat ? filterShortcutCommandsForReadOnlyChat(list) : list;
  }, [functionPage, onComposerPage, pageSessionId, primaryLabel, readOnlyStoppedChat, websiteTarget]);

  const navigateToChatControl = useCallback(
    (selector: string) => {
      if (!pageSessionId) return;
      const chatPath = getOysterunHostSessionChatPathForSession(pageSessionId);
      if (location.pathname !== chatPath) navigate(chatPath);
      window.setTimeout(() => document.querySelector<HTMLElement>(selector)?.click(), 0);
    },
    [location.pathname, navigate, pageSessionId]
  );

  const runCommand = useCallback(
    (command: OysterunShortcutCommand) => {
      if (command.id === 'switch-session') {
        setConfirmation(undefined);
        setPaletteMode('sessions');
        return;
      }
      if (command.id === 'toggle-sidebar') {
        closePalette(false);
        if (sidebarOpen) closeSidebar();
        else openSidebar();
        return;
      }
      if (command.id === 'focus-sidebar') {
        closePalette(false);
        focusVisibleSessionRow();
        return;
      }
      if (command.id === 'focus-composer') {
        closePalette(false);
        if (onComposerPage) window.setTimeout(focusComposer, 0);
        else if (pageSessionId) {
          navigate(getOysterunHostSessionChatPathForSession(pageSessionId));
          window.setTimeout(
            () =>
              document
                .querySelector<HTMLElement>('[data-editable-name="RoomInput"]')
                ?.focus({ preventScroll: true }),
            0
          );
        }
        return;
      }
      if (command.id === 'jump-latest' || command.id === 'focus-messages') {
        closePalette(false);
        if (!onComposerPage) return;
        window.dispatchEvent(
          new Event(
            command.id === 'jump-latest'
              ? OYSTERUN_JUMP_TO_LATEST_EVENT
              : OYSTERUN_FOCUS_MESSAGES_EVENT
          )
        );
        return;
      }
      if (command.id === 'open-new-session') {
        closePalette(false);
        navigate('/app/session-setup');
        return;
      }
      if (command.id === 'open-explorer') {
        closePalette(false);
        navigate('/app/explorer');
        return;
      }
      if (command.id === 'open-full-text-search') {
        closePalette(false);
        navigate(buildOysterunMessageSearchPath({ scope: 'all', sessionId: pageSessionId }));
        return;
      }
      if (command.id === 'change-password') {
        closePalette(false);
        navigate('/app/change-password');
        return;
      }
      if (command.id === 'logout') {
        closePalette(false);
        logoutOysterunHost().catch(() => undefined);
        return;
      }
      const functionPagePaths: Partial<Record<OysterunShortcutCommand['id'], string>> = {
        'open-scheduler': '/app/scheduler',
        'open-mail': '/app/mail',
        'open-web': '/app/web',
        'open-host-preferences': '/app/settings',
        'open-terminal': '/app/terminal',
        'open-token-usage': '/app/usage',
      };
      const functionPagePath = functionPagePaths[command.id];
      if (functionPagePath) {
        closePalette(false);
        navigate(functionPagePath);
        return;
      }
      if (!pageSessionId) return;
      if (command.id === 'in-chat-explorer' || command.id === 'loop' || command.id === 'profile') {
        closePalette(false);
        const surface = command.id === 'in-chat-explorer' ? 'explorer' : command.id;
        navigate(`/app/sessions/${encodeURIComponent(pageSessionId)}/${surface}`);
        return;
      }
      if (command.id === 'pinned') {
        closePalette(false);
        navigateToChatControl('[data-oysterun-shortcut-pinned-messages="true"]');
        return;
      }
      // P516: the same picker as the model chip in the Chat header.
      if (command.id === 'switch-model') {
        closePalette(false);
        navigateToChatControl('[data-oysterun-model-switch-chip="true"]');
        return;
      }
      if (command.id === 'search') {
        if (!pageSessionId) return;
        closePalette(false);
        navigate(buildOysterunMessageSearchPath({ scope: 'session', sessionId: pageSessionId }));
        return;
      }
      if (command.id === 'website' && websiteTarget) {
        const browserPath = getOysterunHostSessionBrowserPath(websiteTarget.entryPath);
        closePalette(false);
        if (!browserPath) return;
        openWebsiteBrowser({
          event: { preventDefault: () => undefined },
          entryPath: websiteTarget.entryPath,
          browserPath,
          access: websiteTarget.access,
          internal: isOysterunNativeApp(),
          origin: window.location.origin,
          navigate,
          openPopup: (url, target, features) => window.open(url, target, features),
        });
        return;
      }
      if (command.id === 'stop-session' || command.id === 'restart-session') {
        if (!pageSession) return;
        setConfirmation({
          action: command.id,
          sessionName: pageSession.session_name || pageSession.session_id,
        });
      }
    },
    [
      closePalette,
      closeSidebar,
      focusComposer,
      focusVisibleSessionRow,
      navigate,
      navigateToChatControl,
      onComposerPage,
      openSidebar,
      pageSession,
      pageSessionId,
      sidebarOpen,
      websiteTarget,
    ]
  );

  const confirmLifecycleAction = useCallback(async () => {
    if (!confirmation || confirmation.pending || !pageSession) return;
    const action = confirmation.action === 'stop-session' ? 'stop' : 'restart';
    setConfirmation((current) => (current ? { ...current, pending: true } : current));
    try {
      const response = await runSessionLifecycleAction(action, pageSession);
      closePalette(false);
      if (action === 'stop') await handleSessionStopped(pageSession.session_id);
      else handleSessionRestarted(pageSession.session_id, response.session_id);
      refreshOysterunSessionMetadata().catch(() => undefined);
    } catch (error) {
      closePalette(false);
      reportLifecycleError(error);
    }
  }, [
    closePalette,
    confirmation,
    handleSessionRestarted,
    handleSessionStopped,
    pageSession,
    reportLifecycleError,
  ]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (paletteMode || shortcutReferenceOpen) return;
      if (shouldIgnoreOysterunShortcutEvent(event)) return;
      if (isInsideTerminalScreen(event.target)) return;
      if (isOysterunShortcutReferenceKey(event, isApplePlatform())) {
        event.preventDefault();
        event.stopPropagation();
        openShortcutReference();
        return;
      }
      const primary = isApplePlatform() ? event.metaKey : event.ctrlKey;
      const key = getOysterunShortcutKey(event);
      if (isOysterunComposerFocusShortcut(event)) {
        if (!onComposerPage || readOnlyStoppedChat) return;
        event.preventDefault();
        event.stopPropagation();
        focusComposer();
        return;
      }
      if (!primary || event.altKey) return;
      if (key === '1' && !event.shiftKey && onComposerPage) {
        event.preventDefault();
        event.stopPropagation();
        window.dispatchEvent(new Event(OYSTERUN_FOCUS_MESSAGES_EVENT));
        return;
      }
      if (key === 'b' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (sidebarOpen) closeSidebar();
        else openSidebar();
        return;
      }
      if (key === 'e' && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        focusVisibleSessionRow();
        return;
      }
      if (key === 'p') {
        event.preventDefault();
        event.stopPropagation();
        openPalette(event.shiftKey ? 'commands' : 'sessions');
        return;
      }
      if (key === 'f' && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        navigate(buildOysterunMessageSearchPath({ scope: 'all', sessionId: pageSessionId }));
        return;
      }
    };
    document.addEventListener('keydown', handleShortcut, true);
    return () => document.removeEventListener('keydown', handleShortcut, true);
  }, [
    closeSidebar,
    focusComposer,
    focusVisibleSessionRow,
    navigate,
    onComposerPage,
    openPalette,
    openShortcutReference,
    openSidebar,
    pageSession,
    pageSessionId,
    paletteMode,
    readOnlyStoppedChat,
    shortcutReferenceOpen,
    sidebarOpen,
  ]);

  useEffect(() => {
    if (paletteMode) return undefined;
    let compositionEndedAt: number | undefined;
    const recordCompositionEnd = (event: CompositionEvent) => {
      compositionEndedAt = event.timeStamp;
    };
    const blurUnhandledEscape = (event: KeyboardEvent) => {
      if (isInsideTerminalScreen(event.target)) return;
      if (isOysterunInputMethodEscape(event, compositionEndedAt)) return;
      blurOysterunFocusedTextControlOnEscape(event);
    };
    document.addEventListener('compositionend', recordCompositionEnd, true);
    document.addEventListener('keydown', blurUnhandledEscape);
    return () => {
      document.removeEventListener('compositionend', recordCompositionEnd, true);
      document.removeEventListener('keydown', blurUnhandledEscape);
    };
  }, [paletteMode]);

  if (!paletteMode) return null;
  return (
    <OysterunShortcutPalette
      mode={paletteMode}
      commands={commands}
      sessions={sessions}
      currentSessionId={currentSessionId}
      confirmation={confirmation}
      onModeChange={(mode) => {
        setConfirmation(undefined);
        setPaletteMode(mode);
      }}
      onClose={() => closePalette(true)}
      onCancelConfirmation={() => setConfirmation(undefined)}
      onSelectSession={(row) => {
        closePalette(false);
        selectSession(row);
      }}
      onRunCommand={runCommand}
      onConfirm={confirmLifecycleAction}
    />
  );
}
