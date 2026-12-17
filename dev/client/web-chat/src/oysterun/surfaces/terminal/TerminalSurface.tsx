import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal, type ILink, type ILinkProvider } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import '@xterm/xterm/css/xterm.css';
import {
  getOysterunTerminalStreamProtocols,
  requestOysterunSessionSurface,
  subscribeOysterunSessionCollectionChange,
} from '../../OysterunHostClient';
import { hasOysterunNewTabIntent, openOysterunSameHostLink } from '../../useOysterunInlineLinkHandlers';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunHostActionErrorText } from '../../oysterunUserError';
import {
  allowOysterunProgrammaticKeyboard,
  dismissOysterunEditMenu,
  isOysterunAndroidApp,
  isOysterunIOSApp,
  isOysterunNativeApp,
  isOysterunTouchPlatform,
  presentOysterunEditMenu,
} from '../../device/OysterunDevice';
import { releaseTerminalKeyboardStandIn } from './terminalKeyboardHandoff';
import { claimOysterunTouchGesture } from '../../useOysterunCapacitorSwipeBack';
import { UtilityShell, utilityErrorMessage } from '../utilities/StandaloneUtilitySurfaces';
import {
  LINK_SCAN_RADIUS,
  computeTerminalLinks,
  isOpenableUrl,
  terminalLinkAtCell,
  type LinkSegment,
  type OscLinkLookup,
  type TerminalLink,
} from './terminalLinks';
import {
  InsertTextRecovery,
  textCutByKeypress,
  textAddedToMirror,
  LONG_PRESS_MS,
  TERMINAL_KEY_GROUPS,
  TerminalTouchGesture,
  applyCtrl,
  arrowBytes,
  normalizeTypedText,
  type ArrowCue,
  type ArrowDirection,
  type GestureEvent,
  type TerminalKey,
} from './terminalInput';
import './TerminalSurface.css';
import {
  RECONNECT_DELAYS_MS,
  TERMINAL_CONNECT_ERROR,
  TERMINAL_CONNECT_TIMEOUT_MS,
  terminalConnectionDeadline,
  terminalConnectionRemaining,
  terminalReconnectDelay,
  terminalRetryStartBody,
} from './terminalConnectionPolicy';

type HostTerminal = {
  terminal_id: string;
  state: 'running' | 'exited' | 'closed' | 'failed';
  cwd: string;
  exit_code: number | null;
  error: string;
  name: string;
  started_at: string;
  last_activity_at: string;
  process_running: boolean;
  process_name: string;
  device_count: number;
  slot: number;
};
type StreamMessage =
  | { type: 'seed'; data: string }
  | { type: 'size'; cols: number; rows: number; owner: boolean }
  | { type: 'state'; terminal: HostTerminal }
  | { type: 'error'; error: string };
type Connection = 'starting' | 'connecting' | 'live' | 'reconnecting' | 'gone' | 'empty';

const KEY_TAP_TOLERANCE_PX = 10;
// Long-press arrow cue (P415 P2 design frames): 70 px box at the press point, fades out on release.
const ARROW_CUE_SIZE_PX = 70;
const ARROW_CUE_FADE_OUT_MS = 150;
const ARROW_CUE_ROTATION: Record<ArrowDirection, number> = { right: 0, down: 90, left: 180, up: 270 };

type ArrowCueState = ArrowCue & { x: number; y: number; pulse: number; leaving: boolean };

/** Visual cue only (no touch, not read aloud): a dot and four arrows; the active one is lit, doubled when fast. */
function TerminalArrowCue({ cue }: { cue: ArrowCueState }) {
  const half = ARROW_CUE_SIZE_PX / 2;
  return (
    <div
      className={`terminal-arrow-cue${cue.leaving ? ' terminal-arrow-cue-leaving' : ''}`}
      style={{ left: cue.x - half, top: cue.y - half }}
      aria-hidden="true"
      data-oysterun-arrow-cue={cue.direction ? `${cue.direction}-${cue.speed}` : 'rest'}
    >
      <svg viewBox="-35 -35 70 70" width={ARROW_CUE_SIZE_PX} height={ARROW_CUE_SIZE_PX}>
        <circle r="3.5" className={cue.direction ? 'cue-dim' : 'cue-ink'} />
        {(Object.keys(ARROW_CUE_ROTATION) as ArrowDirection[]).map((direction) => {
          const active = cue.direction === direction;
          const tone = active ? 'cue-active' : cue.direction ? 'cue-dim' : 'cue-ink';
          return (
            <g key={direction} transform={`rotate(${ARROW_CUE_ROTATION[direction]}) translate(22 0)`}>
              <g key={active ? cue.pulse : 'still'} className={`cue-arrow ${tone}`}>
                {active && cue.speed === 'fast' ? (
                  <>
                    <path d="M-7 -6L-1 0L-7 6" />
                    <path d="M1 -6L7 0L1 6" />
                  </>
                ) : (
                  <>
                    <path d="M-7 0H7" />
                    <path d="M2 -5L7 0L2 5" />
                  </>
                )}
              </g>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
// iOS 26 Safari floats its address pill above the keyboard; the App has none.
const SAFARI_ADDRESS_BAR_PX = 44;
const KEYBOARD_MIN_PX = 120;

// P613: a same-Host URL opens in this page, in the App as well, unless a desktop
// modifier asks for a new tab; any other URL opens outside it.
const openUrl = (url: string, event?: MouseEvent) => {
  if (!isOpenableUrl(url)) return;
  openOysterunSameHostLink(url, !isOysterunNativeApp() && !!event && hasOysterunNewTabIntent(event));
};
const streamUrl = (terminalId: string, cols: number, rows: number, opening: boolean) => {
  const url = new URL('/terminal/stream', window.location.origin);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({
    terminal_id: terminalId,
    cols: String(cols),
    rows: String(rows),
    open: opening ? '1' : '0',
  });
  url.search = params.toString();
  return url.toString();
};
const encoder = new TextEncoder();
const binaryBytes = (data: string) => Uint8Array.from(data, (char) => char.charCodeAt(0) & 0xff);
const TERMINAL_ERROR_NOTICE_KEY = 'p460-terminal-connection-error';
const SELECTION_HANDLE_REACH_PX = 28;
const HOLD_MENU_UNDO_MS = [120, 500, 1000];
const MIRROR_IDLE_MS = 2000;
const TYPING_CLEAR_IDLE_MS = 400;
// iOS repeats a held delete only if the focused field contains text when the key goes down.
const RESTING_FIELD_TEXT = ' ';
const HELD_DELETE_FAST_AFTER_MS = 2000;
const HELD_DELETE_FAST_EXTRA = '\x7f'.repeat(4);
// P618: after the finger lifts, so WebKit's own touch handling has finished.
const EDIT_MENU_AFTER_RELEASE_MS = 50;

/** P415 Host Terminal: a real terminal streamed from the Host's tmux, typed into directly. */
export function TerminalSurface() {
  const screenRef = useRef<HTMLDivElement>(null);
  const keyRowRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const oscLookupRef = useRef<OscLinkLookup>(() => undefined);
  const fitRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const terminalRef = useRef<HostTerminal | null>(null);
  const ownerRef = useRef(true);
  const ctrlRef = useRef(false);
  const reconnectRef = useRef<{ attempt: number; timer?: number }>({ attempt: 0 });
  const connectTimeoutRef = useRef<number | undefined>(undefined);
  const connectDeadlineRef = useRef(0);
  const startAbortRef = useRef<{ controller: AbortController; terminalId: string | null } | null>(null);
  const [terminal, setTerminal] = useState<HostTerminal | null>(null);
  const [connection, setConnection] = useState<Connection>('starting');
  const connectionRef = useRef<Connection>('starting');
  useEffect(() => {
    connectionRef.current = connection;
  }, [connection]);
  const [sizedBy, setSizedBy] = useState<{ cols: number; rows: number } | null>(null);
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const [error, setError] = useState('');
  const [connectFailureMessage, setConnectFailureMessage] = useState('');
  // The panel owns a connection failure; every other error is a shell notice.
  useEffect(() => {
    if (error && error !== TERMINAL_CONNECT_ERROR) {
      showOysterunShellNotice(error, { error: true, dedupeKey: TERMINAL_ERROR_NOTICE_KEY });
    } else {
      resolveOysterunShellNotice(TERMINAL_ERROR_NOTICE_KEY);
    }
  }, [error]);
  const [touch] = useState(isOysterunTouchPlatform);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const keyboardOpenRef = useRef(false);
  keyboardOpenRef.current = keyboardOpen;
  const [keyRowAtEnd, setKeyRowAtEnd] = useState(false);
  const [arrowCue, setArrowCue] = useState<ArrowCueState | null>(null);
  const followerTopRef = useRef(0);
  const mirrorRef = useRef<{ rows: string[]; wrapped: number[] }>({ rows: [], wrapped: [] });
  const mirrorTouchRef = useRef<() => void>(() => undefined);
  const mirrorEndSoonRef = useRef<() => void>(() => undefined);
  const touchActiveRef = useRef(false);
  // A hold on a URL marks all of it, on every row. iOS still selects one word on the real rows
  // and shows its menu; the native Copy then writes the whole URL.
  const [urlSelection, setUrlSelection] = useState<TerminalLink | null>(null);
  const urlSelectionRef = useRef<TerminalLink | null>(null);
  urlSelectionRef.current = urlSelection;
  const [, setViewTick] = useState(0);
  const cueTimerRef = useRef<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [terminals, setTerminals] = useState<HostTerminal[]>([]);
  const terminalsRef = useRef<HostTerminal[]>([]);
  const closingIdsRef = useRef(new Set<string>());
  const localExitIdsRef = useRef(new Set<string>());
  const typedLineRef = useRef('');

  const refreshTerminals = useCallback(async () => {
    const response = await requestOysterunSessionSurface<{ terminals: HostTerminal[] }>('/terminal/list');
    const ordered = [...response.terminals].sort((left, right) =>
      left.started_at.localeCompare(right.started_at) || left.terminal_id.localeCompare(right.terminal_id)
    );
    terminalsRef.current = ordered;
    setTerminals(ordered);
    return ordered;
  }, []);

  const setCtrl = (armed: boolean) => {
    ctrlRef.current = armed;
    setCtrlArmed(armed);
  };

  const send = useCallback((data: string | Uint8Array) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return; // never queued or replayed
    socket.send(typeof data === 'string' ? encoder.encode(data) : data);
  }, []);

  // Another device owns the size: keep its grid intact and make any local overflow scrollable.
  // Never move the grid above the viewport: that made its first rows permanently unreachable
  // when the shared-size notice reduced this page's available height.
  const alignFollower = useCallback(() => {
    const element = termRef.current?.element;
    const box = screenRef.current;
    if (!element || !box) return;
    element.style.height = '';
    element.style.marginTop = '';
    box.style.overflow = '';
    followerTopRef.current = 0;
    if (ownerRef.current) {
      box.scrollTop = 0;
      return;
    }
    element.style.height = 'auto';
    box.style.overflow = 'auto';
    const style = window.getComputedStyle(box);
    const available = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const overflow = element.offsetHeight - available;
    if (overflow <= 0) {
      box.scrollTop = 0;
      return;
    }
    const term = termRef.current;
    const rowHeight = term?.rows ? element.offsetHeight / term.rows : 0;
    const cursorBottom = rowHeight * ((term?.buffer.active.cursorY ?? term?.rows ?? 1) + 1);
    box.scrollTop = Math.min(overflow, Math.max(0, cursorBottom - available));
    followerTopRef.current = box.scrollTop;
  }, []);

  const sendResize = useCallback(() => {
    const term = termRef.current;
    const dims = fitRef.current?.proposeDimensions();
    if (!term || !dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return;
    // Only the device that owns the size draws at its own size; the others draw the shared grid.
    if (ownerRef.current && (term.cols !== dims.cols || term.rows !== dims.rows)) term.resize(dims.cols, dims.rows);
    alignFollower();
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
    }
  }, [alignFollower]);

  // `reconnecting` is the automatic retry after a dropped connection: it rejoins without taking the size.
  const connect = useCallback((hostTerminal: HostTerminal, reconnecting = false, keepDeadline = false) => {
    const term = termRef.current;
    if (!term) return;
    window.clearTimeout(reconnectRef.current.timer);
    window.clearTimeout(connectTimeoutRef.current);
    socketRef.current?.close();
    if (!reconnecting && !keepDeadline) connectDeadlineRef.current = terminalConnectionDeadline(Date.now());
    setError('');
    const remainingMs = terminalConnectionRemaining(connectDeadlineRef.current, Date.now());
    if (remainingMs <= 0) {
      setConnection('gone');
      setError(TERMINAL_CONNECT_ERROR);
      return;
    }
    const dims = fitRef.current?.proposeDimensions();
    const url = streamUrl(
      hostTerminal.terminal_id,
      dims?.cols || term.cols,
      dims?.rows || term.rows,
      !reconnecting
    );
    const socket = new WebSocket(url, getOysterunTerminalStreamProtocols(url));
    socket.binaryType = 'arraybuffer';
    socketRef.current = socket;
    let receivedContent = false;
    let streamWasLive = false;
    connectTimeoutRef.current = window.setTimeout(() => {
      if (socketRef.current !== socket || receivedContent) return;
      socket.close();
    }, remainingMs);
    setConnection((current) => (current === 'starting' ? 'connecting' : current));
    socket.onmessage = (event) => {
      if (socketRef.current !== socket) return;
      receivedContent = true;
      window.clearTimeout(connectTimeoutRef.current);
      if (typeof event.data !== 'string') {
        term.write(new Uint8Array(event.data as ArrayBuffer));
        return;
      }
      const message = JSON.parse(event.data) as StreamMessage;
      if (message.type === 'seed') {
        if (startAbortRef.current?.terminalId === hostTerminal.terminal_id) {
          startAbortRef.current.controller.abort();
          startAbortRef.current = null;
        }
        term.reset();
        term.write(message.data);
        streamWasLive = true;
        reconnectRef.current.attempt = 0;
        connectDeadlineRef.current = terminalConnectionDeadline(Date.now());
        resolveOysterunShellNotice(TERMINAL_ERROR_NOTICE_KEY);
        setError('');
        setConnection('live');
      } else if (message.type === 'size') {
        ownerRef.current = message.owner;
        if (term.cols !== message.cols || term.rows !== message.rows) term.resize(message.cols, message.rows);
        window.requestAnimationFrame(alignFollower);
        setSizedBy(message.owner ? null : { cols: message.cols, rows: message.rows });
      } else if (message.type === 'state') {
        terminalRef.current = message.terminal;
        setTerminal(message.terminal);
        if (message.terminal.state === 'closed') {
          const closedId = message.terminal.terminal_id;
          const previous = terminalsRef.current;
          const closedIndex = previous.findIndex((item) => item.terminal_id === closedId);
          const remaining = previous.filter((item) => item.terminal_id !== closedId);
          const replacement = remaining[closedIndex] ?? remaining[Math.max(0, closedIndex - 1)] ?? null;
          if (!closingIdsRef.current.has(closedId) && !localExitIdsRef.current.has(closedId)) {
            showOysterunShellNotice(`${message.terminal.name} was closed on another page`);
          }
          localExitIdsRef.current.delete(closedId);
          setError('');
          terminalsRef.current = remaining;
          setTerminals(remaining);
          terminalRef.current = replacement;
          setTerminal(replacement);
          setSizedBy(null);
          if (replacement) connect(replacement);
          else setConnection('empty');
        }
      } else if (message.type === 'error') {
        setError(TERMINAL_CONNECT_ERROR);
      }
    };
    socket.onclose = (event) => {
      if (socketRef.current !== socket) return;
      socketRef.current = null;
      window.clearTimeout(connectTimeoutRef.current);
      const current = terminalRef.current;
      // Closed on purpose, refused, or no longer on the Host (for example after a Host restart).
      if (!current || event.code === 4001 || event.code === 4004 || event.code === 4010 || current.state === 'closed') {
        connectionRef.current = current ? 'gone' : 'empty';
        setConnection(current ? 'gone' : 'empty');
        return;
      }
      // Network loss: reconnect to the same shell; nothing typed meanwhile is sent.
      setConnection('reconnecting');
      if (streamWasLive) connectDeadlineRef.current = terminalConnectionDeadline(Date.now());
      const attempt = reconnectRef.current.attempt;
      const budgetRemaining = terminalConnectionRemaining(connectDeadlineRef.current, Date.now());
      if (attempt >= RECONNECT_DELAYS_MS.length || budgetRemaining <= 0) {
        connectionRef.current = 'gone';
        setConnection('gone');
        setError(TERMINAL_CONNECT_ERROR);
        return;
      }
      reconnectRef.current.attempt = attempt + 1;
      const delay = terminalReconnectDelay(connectDeadlineRef.current, Date.now(), attempt) ?? 0;
      reconnectRef.current.timer = window.setTimeout(
        () => current && connect(current, true),
        delay
      );
    };
  }, [alignFollower]);

  const start = useCallback(
    async (createNew: boolean) => {
      setBusy(true);
      if (!createNew) {
        setError('');
        setConnectFailureMessage('');
      }
      const controller = new AbortController();
      startAbortRef.current?.controller.abort();
      startAbortRef.current = { controller, terminalId: null };
      connectDeadlineRef.current = terminalConnectionDeadline(Date.now());
      let timedOut = false;
      const timeout = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, TERMINAL_CONNECT_TIMEOUT_MS);
      try {
        const dims = fitRef.current?.proposeDimensions();
        const startBody = {
          ...(createNew ? { create_new: true } : terminalRetryStartBody()),
          ...(dims && Number.isInteger(dims.cols) && Number.isInteger(dims.rows)
            ? { cols: dims.cols, rows: dims.rows }
            : {}),
        };
        const response = await requestOysterunSessionSurface<{ terminal: HostTerminal | null }>('/terminal/start', {
          method: 'POST',
          body: JSON.stringify(startBody),
          signal: controller.signal,
        });
        let selected = response.terminal;
        if (!selected) {
          // P825 H27: for "+" createNew, an empty/null terminal answer is a creation failure, not a silent fallback.
          if (createNew) {
            throw new Error("Couldn't open a new terminal. Try again.");
          }
          const listed = await refreshTerminals();
          selected = listed[0] ?? null;
        }
        if (startAbortRef.current?.controller === controller) {
          startAbortRef.current.terminalId = selected?.terminal_id ?? null;
        }
        if (!selected) {
          terminalRef.current = null;
          setTerminal(null);
          setConnection('empty');
          return;
        }
        terminalRef.current = selected;
        setTerminal(selected);
        ownerRef.current = true;
        setSizedBy(null);
        reconnectRef.current.attempt = 0;
        setConnectFailureMessage('');
        setConnection('connecting');
        window.requestAnimationFrame(() => {
          connect(selected, false, true);
          // P548: the + button owned focus while this request was in flight.
          // Move it into xterm as soon as the new shell becomes the active one,
          // so the next typed character cannot activate + again.
          if (createNew) {
            termRef.current?.focus();
            termRef.current?.textarea?.focus();
          }
        });
        void refreshTerminals().catch(() => {});
      } catch (err) {
        // Ignore superseded/unmount manual aborts; real 35s timeout (timedOut === true) is surfaced.
        if (controller.signal.aborted && !timedOut) return;
        const actionPrefix = createNew ? "Couldn't open a new terminal" : "Couldn't connect to this terminal";
        const translated = timedOut
          ? `${actionPrefix} (request timed out). Check your connection and try again.`
          : oysterunHostActionErrorText(actionPrefix, err, { isUpload: false });
        if (createNew) {
          // P825 H27 (Owner Q7 = B): "+" new-tab failures always show a page-top pink notice while keeping open tabs.
          showOysterunShellNotice(translated, {
            error: true,
            dedupeKey: TERMINAL_ERROR_NOTICE_KEY,
          });
          void refreshTerminals().catch(() => {});
        } else {
          setConnectFailureMessage(translated);
          setError(TERMINAL_CONNECT_ERROR);
          setConnection('gone');
        }
      } finally {
        if (startAbortRef.current?.controller === controller) startAbortRef.current = null;
        window.clearTimeout(timeout);
        setBusy(false);
      }
    },
    [connect, refreshTerminals]
  );

  const retry = useCallback(async () => {
    setBusy(true);
    setError('');
    setConnectFailureMessage('');
    try {
      const listed = await refreshTerminals();
      const selected = (
        terminalRef.current && listed.find((item) => item.terminal_id === terminalRef.current?.terminal_id)
      ) || listed[0] || null;
      terminalRef.current = selected;
      setTerminal(selected);
      if (selected) connect(selected);
      else setConnection('empty');
    } catch (err) {
      setConnectFailureMessage(
        oysterunHostActionErrorText("Couldn't connect to this terminal", err, { isUpload: false })
      );
      setError(TERMINAL_CONNECT_ERROR);
      setConnection('gone');
    } finally {
      setBusy(false);
    }
  }, [connect, refreshTerminals]);

  const close = async (target = terminalRef.current) => {
    if (!target) return;
    setBusy(true);
    closingIdsRef.current.add(target.terminal_id);
    try {
      await requestOysterunSessionSurface('/terminal/close', {
        method: 'POST',
        body: JSON.stringify({ terminal_id: target.terminal_id }),
      });
      const before = terminals;
      const closedIndex = before.findIndex((item) => item.terminal_id === target.terminal_id);
      const remaining = await refreshTerminals();
      if (target.terminal_id === terminalRef.current?.terminal_id) {
        const replacement = remaining[closedIndex] ?? remaining[Math.max(0, closedIndex - 1)] ?? null;
        terminalRef.current = replacement;
        setTerminal(replacement);
        setSizedBy(null);
        if (replacement) connect(replacement);
        else {
          socketRef.current?.close();
          setError('');
          setConnection('empty');
        }
      }
    } catch (err) {
      setError(utilityErrorMessage(err));
    } finally {
      closingIdsRef.current.delete(target.terminal_id);
      setBusy(false);
    }
  };

  const openTerminal = useCallback((target: HostTerminal) => {
    terminalRef.current = target;
    setTerminal(target);
    ownerRef.current = true;
    setSizedBy(null);
    reconnectRef.current.attempt = 0;
    connect(target);
  }, [connect]);

  // Typed data: Ctrl turns the next key into its control code, then switches off.
  const typeData = useCallback(
    (data: string) => {
      const activeId = terminalRef.current?.terminal_id;
      if (activeId) {
        if (data === '\x04') {
          localExitIdsRef.current.add(activeId);
          typedLineRef.current = '';
        } else if (data.includes('\r')) {
          const line = `${typedLineRef.current}${data.split('\r', 1)[0]}`.trim();
          if (line === 'exit' || line.startsWith('exit ')) localExitIdsRef.current.add(activeId);
          typedLineRef.current = data.slice(data.lastIndexOf('\r') + 1);
        } else if (!data.includes('\x1b') && !data.includes('\n')) {
          typedLineRef.current += data;
        }
      }
      if (ctrlRef.current) {
        setCtrl(false);
        if (!ownerRef.current) sendResize();
        send(applyCtrl(data) ?? data);
        return;
      }
      // A reconnect deliberately rejoins as a follower. Refresh this device's
      // dimensions immediately before its first input so the Host can make it
      // the size owner using the current local viewport, not the stale shared grid.
      if (!ownerRef.current) sendResize();
      send(data);
    },
    [send, sendResize]
  );

  const sendArrow = useCallback(
    (direction: ArrowDirection) => {
      const term = termRef.current;
      if (term) typeData(arrowBytes(direction, term.modes.applicationCursorKeysMode));
    },
    [typeData]
  );

  const paste = useCallback(async () => {
    const term = termRef.current;
    if (!term) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) term.paste(text);
    } catch (err) {
      console.warn('[oysterun-terminal] clipboard paste failed', err);
      setError("Couldn't paste from your clipboard. Allow clipboard access or paste with the keyboard.");
    }
  }, []);

  const pressKey = useCallback(
    (key: TerminalKey) => {
      const { action } = key;
      if (action.kind === 'ctrl') setCtrl(!ctrlRef.current);
      else if (action.kind === 'paste') void paste();
      else if (action.kind === 'arrow') sendArrow(action.direction);
      else typeData(action.bytes);
    },
    [paste, sendArrow, typeData]
  );

  const focusTerminal = () => {
    const textarea = termRef.current?.textarea;
    if (!textarea || document.activeElement === textarea) return;
    termRef.current?.focus();
    textarea.focus();
  };

  // Terminal setup, links and the stream.
  useEffect(() => {
    const container = screenRef.current;
    if (!container) return undefined;
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", SFMono-Regular, Menlo, monospace',
      fontSize: touch ? 12 : 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: true,
      theme: {
        background: '#171c22',
        foreground: '#d6e6f3',
        cursor: '#e8a06e',
        selectionBackground: 'rgba(232, 160, 110, 0.35)',
        blue: '#7fb4e8',
        brightBlue: '#9cc7f0',
      },
      // OSC 8 hyperlinks from programs open their http(s) target directly (Owner Q2 A).
      linkHandler: { activate: (event, uri) => openUrl(uri, event), allowNonHttpProtocols: false },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    const provider: ILinkProvider = {
      provideLinks(lineNumber, callback) {
        const y = lineNumber - 1;
        const buffer = term.buffer.active;
        const links: ILink[] = [];
        for (const link of computeTerminalLinks(
          buffer,
          term.cols,
          Math.max(0, y - LINK_SCAN_RADIUS),
          Math.min(buffer.length, y + LINK_SCAN_RADIUS)
        )) {
          for (const segment of link.segments) {
            if (segment.y !== y) continue;
            links.push({
              range: { start: { x: segment.x1 + 1, y: lineNumber }, end: { x: segment.x2 + 1, y: lineNumber } },
              text: link.url,
              decorations: { underline: true, pointerCursor: true },
              activate: (event) => openUrl(link.url, event),
            });
          }
        }
        callback(links.length ? links : undefined);
      },
    };
    const linkRegistration = term.registerLinkProvider(provider);
    // Programs ask "request mode" (DECRQM, e.g. Claude Code's ESC [ ? 2026 $ p). tmux answers it for
    // them; xterm.js's own handler is miscompiled by the production minifier (it assigns an undeclared
    // variable and throws, which stops all drawing), so these queries end here.
    const modeQueryHandlers = [
      term.parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, () => true),
      term.parser.registerCsiHandler({ intermediates: '$', final: 'p' }, () => true),
    ];
    term.open(container);
    const textarea = term.textarea;
    if (textarea) {
      for (const [name, value] of [
        ['autocomplete', 'off'],
        ['autocorrect', 'off'],
        ['autocapitalize', 'off'],
        ['spellcheck', 'false'],
        ['writingsuggestions', 'false'],
        ['enterkeyhint', 'send'],
      ]) {
        textarea.setAttribute(name, value);
      }
    }
    termRef.current = term;
    fitRef.current = fit;
    // xterm.js 6.0.0 (pinned) keeps OSC 8 link targets in its internal link service.
    const oscLinkService = (term as unknown as {
      _core?: { _oscLinkService?: { getLinkData?: (id: number) => { uri: string } | undefined } };
    })._core?._oscLinkService;
    if (typeof oscLinkService?.getLinkData !== 'function') {
      throw new Error('xterm.js OSC 8 link service is missing (pinned 6.0.0 expected)');
    }
    oscLookupRef.current = (id) => oscLinkService.getLinkData?.(id);
    fit.fit();
    // iOS keeps typed text in xterm's hidden textarea and can send it again later (for example
    // when a key-row tap refocuses it). Empty it after each send, but never during IME composition.
    let composing = false;
    // While typing on touch the input holds the visible rows as invisible text over the real rows,
    // so iOS offers its own Select, Select All, Copy and Paste. Colours and the block cursor stay
    // xterm's, and the input's caret is hidden.
    let mirrorFrame = 0;
    let mirrorWanted = false;
    let mirrorEndTimer: number | undefined;
    // xterm.js treats any change of the field's value as typing (a shorter value sends a delete, a
    // longer one sends the difference) and reads composed text from it. It reads through this
    // property, so it sees only what the keyboard added, whenever the rows come or go.
    let mirrorText = '';
    const field = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    if (!field?.get || !field.set) throw new Error('The input field has no value property');
    const fieldValue = () => (textarea ? (field.get?.call(textarea) as string) : '');
    const setField = (value: string, mirror: string) => {
      mirrorText = mirror;
      if (textarea) field.set?.call(textarea, value);
    };
    const restField = () => setField(RESTING_FIELD_TEXT, RESTING_FIELD_TEXT);
    if (touch && textarea) {
      Object.defineProperty(textarea, 'value', {
        configurable: true,
        get: () => textAddedToMirror(fieldValue(), mirrorText),
        set: (value: string) => (value ? setField(value, '') : restField()),
      });
    }
    const mirrorRows = () => {
      mirrorFrame = 0;
      if (!mirrorWanted || !touch || !textarea || composing || document.activeElement !== textarea) return;
      if (textarea.selectionStart !== textarea.selectionEnd) return;
      const buffer = term.buffer.active;
      const rows: string[] = [];
      const wrapped: number[] = [];
      let offset = 0;
      for (let y = 0; y < term.rows; y += 1) {
        const line = buffer.getLine(buffer.viewportY + y);
        if (y > 0 && line?.isWrapped) wrapped.push(offset - 1);
        rows.push(line?.translateToString(true) ?? '');
        offset += rows[y].length + 1;
      }
      mirrorRef.current = { rows, wrapped };
      const value = rows.join('\n');
      const screen = screenRef.current?.querySelector<HTMLElement>('.xterm-screen');
      if (screen) {
        const scale = term.options.fontSize ? term.options.fontSize / 16 : 1;
        textarea.style.lineHeight = `${screen.offsetHeight / term.rows / scale}px`;
        const measure = document.createElement('canvas').getContext('2d');
        if (measure) {
          measure.font = `16px ${term.options.fontFamily}`;
          const cell = screen.offsetWidth / term.cols / scale;
          textarea.style.letterSpacing = `${cell - measure.measureText('M').width}px`;
        }
      }
      if (fieldValue() !== value) {
        setField(value, value);
        textarea.setSelectionRange(value.length, value.length);
      }
      textarea.scrollTop = 0;
    };
    const scheduleMirror = () => {
      if (!mirrorFrame) mirrorFrame = window.requestAnimationFrame(mirrorRows);
    };
    // The rows are there only around a touch on the terminal. The keyboard, its suggestions and
    // composition must find an empty field, as on a desktop: xterm.js reads their text from it.
    const endMirror = (emptyField = true) => {
      window.clearTimeout(mirrorEndTimer);
      window.cancelAnimationFrame(mirrorFrame);
      mirrorFrame = 0;
      mirrorWanted = false;
      textarea?.classList.remove('terminal-input-selected');
      if (emptyField && !composing) {
        if (touch) restField();
        else setField('', '');
      }
    };
    // Writing the field cancels text iOS has queued for a key before this one, so a key only
    // empties it of the rows. xterm.js cancels Backspace, so the resting text remains and iOS
    // keeps issuing repeat keydowns. Composition is never reset by elapsed time.
    let heldDeleteSince = 0;
    // P598 item 10: Gboard (Android) sends almost every key as keyCode 229 followed by a plain
    // insertText, with no composition. xterm.js answers a 229 key by reading the field's change in its
    // own timeout, after the input event, so that input must not also be sent from onInput (it typed
    // every letter twice).
    let xtermReadsField = false;
    const onTypingKey = (event: KeyboardEvent) => {
      xtermReadsField = event.keyCode === 229 && !composing;
      if (touch && event.key === 'Backspace' && !composing) {
        window.clearTimeout(mirrorEndTimer);
        window.clearTimeout(clearTimer);
        if (!event.repeat) heldDeleteSince = Date.now();
        else if (keyboardOpenRef.current && Date.now() - heldDeleteSince >= HELD_DELETE_FAST_AFTER_MS) {
          typeData(HELD_DELETE_FAST_EXTRA);
        }
        return;
      }
      // iOS keyCode 229 begins or continues IME composition. It must see an actually empty field;
      // no timer may later terminate a slow Zhuyin/Pinyin composition.
      if (event.keyCode === 229) {
        endMirror(false);
        if (mirrorText) setField('', '');
        return;
      }
      endMirror(Boolean(mirrorText) && mirrorText !== RESTING_FIELD_TEXT);
    };
    const onTypingKeyUp = (event: KeyboardEvent) => {
      if (touch && event.key === 'Backspace') clearTextareaSoon();
    };
    const onFieldFocus = () => {
      if (touch && !fieldValue()) restField();
    };
    const endMirrorSoon = () => {
      window.clearTimeout(mirrorEndTimer);
      // P779 (RC-4): never clear the mirror while a finger is still down.
      if (touchActiveRef.current) return;
      mirrorEndTimer = window.setTimeout(() => {
        if (!touchActiveRef.current && textarea && textarea.selectionStart === textarea.selectionEnd) endMirror();
      }, MIRROR_IDLE_MS);
    };
    mirrorEndSoonRef.current = endMirrorSoon;
    mirrorTouchRef.current = () => {
      if (!touch || !textarea || composing || document.activeElement !== textarea) return;
      mirrorWanted = true;
      mirrorRows();
      endMirrorSoon();
    };
    const clearTextarea = () => {
      if (touch) {
        endMirror();
        return;
      }
      if (!composing && textarea && textarea.value) textarea.value = '';
    };
    // iOS inserts a key's text after the key event; emptying the field at once loses the next key.
    let clearTimer: number | undefined;
    const clearTextareaSoon = () => {
      window.clearTimeout(clearTimer);
      clearTimer = window.setTimeout(clearTextarea, touch ? TYPING_CLEAR_IDLE_MS : 0);
    };
    const onCompositionStart = () => {
      composing = true;
      textarea?.classList.add('terminal-input-composing');
    };
    const onCompositionEnd = () => {
      // xterm.js reads the composed text in its own timeout, which is already queued.
      window.setTimeout(() => {
        composing = false;
        textarea?.classList.remove('terminal-input-composing');
        // Empty briefly to dismiss iOS's committed-word suggestion bar, then restore the inert
        // character after the ordinary typing-clear delay.
        if (touch) {
          setField('', '');
          clearTextareaSoon();
        } else clearTextarea();
      }, 0);
    };
    const onCompositionBlur = () => {
      // Blur is an explicit platform boundary, unlike the rejected elapsed-time reset. A
      // composition may remain active indefinitely while the field stays focused.
      if (!composing) return;
      composing = false;
      textarea?.classList.remove('terminal-input-composing');
      clearTextareaSoon();
    };
    const recovery = new InsertTextRecovery();
    if (touch) {
      term.attachCustomKeyEventHandler((event) => {
        const text = textCutByKeypress(event);
        if (!text) return true;
        event.preventDefault();
        recovery.dataSent(text);
        typeData(text);
        clearTextareaSoon();
        return false;
      });
    }
    // Copy joins rows the terminal wrapped; Cut copies too and never edits, the shell owns the text.
    const onCopyRows = (event: ClipboardEvent) => {
      if (!touch || !textarea) return;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (start === end) return;
      const wrapped = new Set(mirrorRef.current.wrapped);
      const chars = Array.from({ length: end - start }, (_, index) => start + index);
      const text = chars.filter((at) => !wrapped.has(at)).map((at) => fieldValue()[at]).join('');
      event.clipboardData?.setData('text/plain', text);
      event.preventDefault();
      event.stopPropagation();
      // P779 (Owner 2026-12-07): after Copy in the iOS App, clear selection and return to cursor.
      if (isOysterunIOSApp() && event.type === 'copy') {
        dismissOysterunEditMenu().catch(() => undefined);
        window.setTimeout(() => endMirror(), 0);
      }
    };
    const onSelectionChange = () => {
      if (!textarea || document.activeElement !== textarea) return;
      // iOS tints its handles with the caret colour, so the colour returns for a selection.
      const selected = textarea.selectionStart !== textarea.selectionEnd;
      textarea.classList.toggle('terminal-input-selected', selected);
      if (!selected && mirrorWanted) endMirrorSoon();
    };
    // Capture on the parent runs before xterm.js's own input listener on the textarea.
    const onInputCapture = (event: Event) => {
      if (event.target !== textarea) return;
      const input = event as InputEvent;
      if (!recovery.alreadySent(input.inputType, input.data, composing || input.isComposing)) return;
      event.stopImmediatePropagation();
      clearTextareaSoon();
    };
    const onInput = (event: Event) => {
      const input = event as InputEvent;
      if (touch && !composing && !fieldValue()) clearTextareaSoon();
      const readByXterm = xtermReadsField;
      xtermReadsField = false;
      if (readByXterm) return;
      const missing = recovery.missing(input.inputType, input.data, composing || input.isComposing);
      if (!missing) return;
      typeData(normalizeTypedText(missing));
      clearTextareaSoon();
    };
    textarea?.addEventListener('compositionstart', onCompositionStart);
    textarea?.addEventListener('blur', onCompositionBlur);
    textarea?.addEventListener('compositionend', onCompositionEnd);
    textarea?.parentElement?.addEventListener('input', onInputCapture, true);
    textarea?.addEventListener('input', onInput);
    // A native Paste also lands in the input; left there, the next hold selects it and iOS shows no Paste.
    const onPaste = () => clearTextareaSoon();
    textarea?.addEventListener('paste', onPaste);
    textarea?.addEventListener('keydown', onTypingKey, true);
    textarea?.addEventListener('keyup', onTypingKeyUp, true);
    textarea?.addEventListener('focus', onFieldFocus);
    textarea?.addEventListener('copy', onCopyRows);
    textarea?.addEventListener('cut', onCopyRows);
    document.addEventListener('selectionchange', onSelectionChange);
    const mirrorRender = term.onRender(scheduleMirror);
    // A double tap also reaches xterm.js as a double click; iOS's selection is the only one shown.
    const xtermSelection = term.onSelectionChange(() => {
      if (touch && document.activeElement === textarea && term.hasSelection()) term.clearSelection();
    });
    // tmux is the terminal for the program and answers its queries (device attributes, cursor
    // position, colours). xterm.js answers them too; those automatic replies must not reach the
    // program as typed input. xterm.js 6.0.0 (pinned) fires its internal user-input event right
    // before onData for everything the user typed, pasted or clicked.
    let userInput = false;
    const core = (term as unknown as {
      _core?: { coreService?: { onUserInput?: (listener: () => void) => { dispose(): void } } };
    })._core;
    const userInputHook = core?.coreService?.onUserInput?.(() => {
      userInput = true;
    });
    if (!userInputHook) throw new Error('xterm.js user-input event is missing (pinned 6.0.0 expected)');
    const data = term.onData((value) => {
      const typed = userInput;
      userInput = false;
      if (!typed) return;
      recovery.dataSent(value);
      typeData(normalizeTypedText(value));
      clearTextareaSoon();
    });
    const binary = term.onBinary((value) => send(binaryBytes(value)));
    const followOutput = term.onWriteParsed(() =>
      window.requestAnimationFrame(() => {
        // Someone reading back on this device keeps their place while another device streams.
        const box = screenRef.current;
        if (!ownerRef.current && box && box.scrollTop < followerTopRef.current - 1) return;
        alignFollower();
      })
    );
    void start(false);
    // P490: every device opens with the focus in the terminal. On the iOS App the
    // native side lets this focus show the keyboard; in a phone browser the tap
    // that opened Terminal already brought it up with a stand-in field.
    let opened = true;
    void allowOysterunProgrammaticKeyboard().then(() => {
      if (opened) focusTerminal();
    });
    return () => {
      opened = false;
      releaseTerminalKeyboardStandIn();
      window.clearTimeout(reconnectRef.current.timer);
      window.clearTimeout(connectTimeoutRef.current);
      startAbortRef.current?.controller.abort();
      startAbortRef.current = null;
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
      textarea?.parentElement?.removeEventListener('input', onInputCapture, true);
      textarea?.removeEventListener('input', onInput);
      textarea?.removeEventListener('paste', onPaste);
      textarea?.removeEventListener('keydown', onTypingKey, true);
      textarea?.removeEventListener('keyup', onTypingKeyUp, true);
      textarea?.removeEventListener('focus', onFieldFocus);
      window.clearTimeout(mirrorEndTimer);
      window.clearTimeout(clearTimer);
      textarea?.removeEventListener('copy', onCopyRows);
      textarea?.removeEventListener('cut', onCopyRows);
      document.removeEventListener('selectionchange', onSelectionChange);
      mirrorRender.dispose();
      xtermSelection.dispose();
      textarea?.removeEventListener('compositionstart', onCompositionStart);
      textarea?.removeEventListener('blur', onCompositionBlur);
      textarea?.removeEventListener('compositionend', onCompositionEnd);
      data.dispose();
      userInputHook.dispose();
      binary.dispose();
      followOutput.dispose();
      linkRegistration.dispose();
      modeQueryHandlers.forEach((handler) => handler.dispose());
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // The terminal is created once per page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Size follows the screen; on a phone the open keyboard shrinks the terminal above it.
  useEffect(() => {
    const viewport = window.visualViewport;
    // Only a browser tab has an address bar under the page; the App (iOS or Android) has none (P598 item 10).
    const safari = !isOysterunNativeApp() && !(navigator as { standalone?: boolean }).standalone;
    // P598 item 10: the Android App resizes the whole page for the keyboard, so the visual viewport stays as tall
    // as the window. There the keyboard is open when the window is clearly shorter than its tallest height at this
    // width (a width change, such as a rotation, starts over).
    const androidApp = isOysterunAndroidApp();
    let fullHeight = { width: window.innerWidth, height: window.innerHeight };
    const keyboardShown = () => {
      if (!touch || !viewport) return false;
      if (!androidApp) return window.innerHeight - viewport.height > KEYBOARD_MIN_PX;
      if (window.innerWidth !== fullHeight.width) fullHeight = { width: window.innerWidth, height: window.innerHeight };
      fullHeight.height = Math.max(fullHeight.height, window.innerHeight);
      return fullHeight.height - window.innerHeight > KEYBOARD_MIN_PX;
    };
    const layout = () => {
      const open = keyboardShown();
      setKeyboardOpen(open);
      const root = document.documentElement;
      if (open && viewport) {
        window.scrollTo(0, 0);
        root.style.setProperty('--terminal-visible-height', `${viewport.height}px`);
        root.style.setProperty('--terminal-safari-bar', safari ? `${SAFARI_ADDRESS_BAR_PX}px` : '0px');
      } else {
        root.style.removeProperty('--terminal-visible-height');
        root.style.removeProperty('--terminal-safari-bar');
      }
      window.requestAnimationFrame(sendResize);
    };
    const observer = new ResizeObserver(() => window.requestAnimationFrame(sendResize));
    if (screenRef.current) observer.observe(screenRef.current);
    viewport?.addEventListener('resize', layout);
    window.addEventListener('resize', layout);
    layout();
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', layout);
      window.removeEventListener('resize', layout);
      document.documentElement.style.removeProperty('--terminal-visible-height');
      document.documentElement.style.removeProperty('--terminal-safari-bar');
    };
  }, [sendResize, touch]);

  // Every open Terminal page observes the same Host-owned tab set through the
  // collection channel already held by the shell; terminal streams remain per-tab.
  useEffect(() => {
    let live = true;
    const sync = async () => {
      try {
        const previous = terminalsRef.current;
        const items = await refreshTerminals();
        if (!live) return;
        const current = terminalRef.current;
        if (!current && items[0]) {
          openTerminal(items[0]);
        } else if (
          current &&
          connectionRef.current === 'gone' &&
          items.some((item) => item.terminal_id === current.terminal_id)
        ) {
          // Fast connection refusals can exhaust the short retry sequence before a
          // restarted Host is ready. A successful collection sync proves the Host
          // and the same shell are back, so grant that shell one fresh connection
          // budget without taking ownership of its shared size.
          reconnectRef.current.attempt = 0;
          connectDeadlineRef.current = terminalConnectionDeadline(Date.now());
          connectionRef.current = 'reconnecting';
          setConnection('reconnecting');
          connect(current, true, true);
        } else if (current && !items.some((item) => item.terminal_id === current.terminal_id)) {
          const closedIndex = previous.findIndex((item) => item.terminal_id === current.terminal_id);
          const replacement = items[closedIndex] ?? items[Math.max(0, closedIndex - 1)] ?? null;
          showOysterunShellNotice(`${current.name} was closed on another page`);
          terminalRef.current = replacement;
          setTerminal(replacement);
          if (replacement) openTerminal(replacement);
          else {
            setError('');
            setConnection('empty');
          }
        }
      } catch {
        // The active stream owns connection errors; collection sync retries.
      }
    };
    void sync();
    const unsubscribe = subscribeOysterunSessionCollectionChange(() => { void sync(); });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [openTerminal, refreshTerminals]);

  // Touch: tap a URL to open it, tap elsewhere for the keyboard, drag to scroll,
  // and long press then drag for arrows. A stationary long press is left to
  // WebKit's native selection menu, so iOS shows one native Copy / Paste surface.
  useEffect(() => {
    const container = screenRef.current;
    if (!touch || !container) return undefined;
    let holdTimer: number | undefined;
    // When the finger went down (the touch event's own time): the page can receive a touch late while it is busy.
    let holdStartedAt = 0;
    let longPressed = false;
    let menuAnchor: { x: number; y: number; start: number; end: number } | null = null;
    let scrollX = 0;
    let scrollY = 0;
    // iOS's selection handles report touches here too; those drags belong to WebKit.
    const onSelectionHandle = (x: number, y: number) => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
      const rects = selection.getRangeAt(0).getClientRects();
      const near = (handleX: number, rect: DOMRect) =>
        Math.abs(x - handleX) <= SELECTION_HANDLE_REACH_PX &&
        y >= rect.top - SELECTION_HANDLE_REACH_PX &&
        y <= rect.bottom + SELECTION_HANDLE_REACH_PX;
      return rects.length > 0 && (near(rects[0].left, rects[0]) || near(rects[rects.length - 1].right, rects[rects.length - 1]));
    };
    // The last direction shown; the cue keeps it while it fades out after release.
    let shownCue: ArrowCue = { direction: null, speed: null };
    let cueOrigin: { x: number; y: number } | null = null;
    const cellAt = (clientX: number, clientY: number) => {
      const term = termRef.current;
      const screen = container.querySelector('.xterm-screen');
      if (!term || !screen) return null;
      const rect = screen.getBoundingClientRect();
      const x = Math.floor(((clientX - rect.left) / rect.width) * term.cols);
      const row = Math.floor(((clientY - rect.top) / rect.height) * term.rows);
      if (x < 0 || x >= term.cols || row < 0 || row >= term.rows) return null;
      return { x, y: row + term.buffer.active.viewportY };
    };
    const handle = (event: GestureEvent) => {
      if (event.type === 'long-press') {
        longPressed = true;
        // P618: this finger is the Terminal's now; it opens neither the sidebar nor the previous page.
        claimOysterunTouchGesture();
        menuAnchor = selectWordAt(event.x, event.y);
        const cell = cellAt(event.x, event.y);
        const term = termRef.current;
        if (cell && term && !(document.activeElement instanceof HTMLTextAreaElement)) {
          setUrlSelection(terminalLinkAtCell(term.buffer.active, term.cols, cell.x, cell.y, oscLookupRef.current));
        }
        shownCue = { direction: null, speed: null };
        // P779 (RC-5): compute the cue centre now, but show the arrow pad only once the finger slides.
        const card = container.parentElement ?? container;
        const cardRect = card.getBoundingClientRect();
        const screenRect = container.getBoundingClientRect();
        const half = ARROW_CUE_SIZE_PX / 2;
        const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
        cueOrigin = {
          x: clamp(event.x, screenRect.left + half + 4, screenRect.right - half - 4) - cardRect.left,
          y: clamp(event.y, screenRect.top + half + 4, screenRect.bottom - half - 4) - cardRect.top,
        };
      } else if (event.type === 'cue') {
        shownCue = event.cue;
        if (event.cue.direction !== null) {
          setArrowCue((cue) =>
            cue
              ? { ...cue, ...event.cue, leaving: false }
              : cueOrigin
                ? { x: cueOrigin.x, y: cueOrigin.y, ...event.cue, pulse: 0, leaving: false }
                : null
          );
        } else {
          setArrowCue((cue) => cue && { ...cue, ...event.cue });
        }
      } else if (event.type === 'arrow') {
        setUrlSelection(null);
        // P618: a long press that slides is the arrows (P415); the word it selected is let go.
        menuAnchor = null;
        const field = document.activeElement;
        if (field instanceof HTMLTextAreaElement && field.selectionStart !== field.selectionEnd) {
          field.setSelectionRange(field.selectionEnd, field.selectionEnd);
        }
        sendArrow(event.direction);
        setArrowCue((cue) => cue && { ...cue, pulse: cue.pulse + 1 });
      }
    };
    const gesture = new TerminalTouchGesture(handle);
    const hideCue = (last: ArrowCue) => {
      setArrowCue((cue) => cue && { ...cue, ...last, leaving: true });
      window.clearTimeout(cueTimerRef.current);
      cueTimerRef.current = window.setTimeout(() => setArrowCue(null), ARROW_CUE_FADE_OUT_MS);
    };
    // An existing selection keeps native taps and handle drags. A new still hold also works after Copy.
    let startedWithSelection = false;
    let onHandle = false;
    let handleDragActive = false;
    let handleDragTimer: number | undefined;
    const clearHandleDrag = () => {
      handleDragActive = false;
      window.clearTimeout(handleDragTimer);
      handleDragTimer = undefined;
    };
    const scheduleHandleDragMenu = (delayMs: number) => {
      window.clearTimeout(handleDragTimer);
      handleDragTimer = window.setTimeout(() => {
        handleDragTimer = undefined;
        if (!handleDragActive) return;
        handleDragActive = false;
        touchActiveRef.current = false;
        const selected = typingInput();
        if (!isOysterunIOSApp() || !selected) return;
        if (selected.selectionStart === selected.selectionEnd) {
          mirrorEndSoonRef.current();
          return;
        }
        const anchor = selectionAnchorPoint(selected);
        if (anchor) presentOysterunEditMenu({ x: anchor.x, y: anchor.y, caret: false }).catch(() => undefined);
      }, delayMs);
    };
    const onHandleSelectionChange = () => {
      if (!handleDragActive) return;
      // P779 (RC-3a): when WebKit claims a handle drag via touchcancel, selectionchange
      // tracks the drag and presenting once after it settles opens the menu reliably.
      scheduleHandleDragMenu(220);
    };
    const onInputSelectionHandle = (input: HTMLTextAreaElement, x: number, y: number) => {
      const term = termRef.current;
      const screen = container.querySelector('.xterm-screen');
      if (!term || !screen) return true;
      const rect = screen.getBoundingClientRect();
      const cellWidth = rect.width / term.cols;
      const rowHeight = rect.height / term.rows;
      const text = mirrorRef.current.rows.join('\n');
      const near = (offset: number) => {
        const lines = text.slice(0, offset).split('\n');
        // A wide character takes two cells.
        const cells = Array.from(lines[lines.length - 1]).reduce((sum, char) => sum + (char > '\u2e7f' ? 2 : 1), 0);
        return (
          Math.abs(x - (rect.left + cells * cellWidth)) <= SELECTION_HANDLE_REACH_PX &&
          Math.abs(y - (rect.top + (lines.length - 0.5) * rowHeight)) <= SELECTION_HANDLE_REACH_PX + rowHeight
        );
      };
      return near(input.selectionStart) || near(input.selectionEnd);
    };
    const typingInput = () =>
      document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : null;
    // P618 (Owner 2026-11-20 "Long press without slide, should be select behaviour"): with the keyboard up the field
    // holds the screen rows (the mirror), so the long press selects the word under the finger in the field. Returns
    // the word's range and where the App shows the edit menu: above the word.
    // P756 (Owner 2026-12-05 "Terminal fail to paste again"): a hold on blank space has no word, so the caret goes
    // there and the App shows the same menu with Paste for it.
    const selectionAnchorPoint = (input: HTMLTextAreaElement): { x: number; y: number } | null => {
      const term = termRef.current;
      const screen = container.querySelector('.xterm-screen');
      if (!term || !screen || input.selectionStart === input.selectionEnd) return null;
      const rect = screen.getBoundingClientRect();
      const text = mirrorRef.current.rows.join('\n');
      const coords = (offset: number) => {
        const clamped = Math.max(0, Math.min(offset, text.length));
        const lines = text.slice(0, clamped).split('\n');
        const cells = Array.from(lines[lines.length - 1]).reduce((sum, char) => sum + (char > '\u2e7f' ? 2 : 1), 0);
        return {
          x: rect.left + (Math.min(cells, term.cols) / term.cols) * rect.width,
          y: rect.top + ((lines.length - 1) / term.rows) * rect.height,
        };
      };
      const startPos = coords(input.selectionStart);
      const endPos = coords(input.selectionEnd);
      const x = startPos.y === endPos.y ? (startPos.x + endPos.x) / 2 : startPos.x;
      const y = Math.min(startPos.y, endPos.y);
      return {
        x: Math.min(Math.max(x, rect.left + 8), rect.right - 8),
        y: Math.min(Math.max(y, rect.top + 4), rect.bottom - 4),
      };
    };
    const anchorAt = (x: number, y: number): { x: number; y: number; start: number; end: number; caret: number } | null => {
      const held = typingInput();
      const cell = cellAt(x, y);
      const term = termRef.current;
      const screen = container.querySelector('.xterm-screen');
      if (!held || !cell || !term || !screen) return null;
      const rows = mirrorRef.current.rows;
      const row = cell.y - term.buffer.active.viewportY;
      if (row < 0 || row >= rows.length) return null;
      const line = rows[row];
      const base = rows.slice(0, row).reduce((sum, text) => sum + text.length + 1, 0);
      const caretCol = Math.min(cell.x, line.length);
      let start = caretCol;
      let end = start;
      while (start > 0 && !/\s/.test(line[start - 1])) start -= 1;
      while (end < line.length && !/\s/.test(line[end])) end += 1;
      if (end <= start) start = end = caretCol;
      const rect = screen.getBoundingClientRect();
      return {
        x: end > start ? rect.left + ((start + end) / 2 / term.cols) * rect.width : x,
        y: rect.top + (row / term.rows) * rect.height,
        start: base + start,
        end: base + end,
        caret: base + caretCol,
      };
    };

    const selectWordAt = (x: number, y: number) => {
      const anchor = anchorAt(x, y);
      if (anchor) typingInput()?.setSelectionRange(anchor.start, anchor.end);
      return anchor;
    };

    let tapOffset: number | null = null;
    const onStart = (event: TouchEvent) => {
      clearHandleDrag();
      touchActiveRef.current = true;
      tapOffset = null;
      mirrorTouchRef.current();
      const input = typingInput();
      startedWithSelection = Boolean(input && input.selectionStart !== input.selectionEnd);
      onHandle = false;
      if (startedWithSelection) {
        const point = event.touches[0];
        onHandle = Boolean(input && point && onInputSelectionHandle(input, point.clientX, point.clientY));
        claimOysterunTouchGesture();
        // P779 (RC-3b): when touching an active selection handle, leave the drag to WebKit
        // without starting holdTimer or arrow mode.
        if (onHandle && isOysterunIOSApp()) {
          handleDragActive = true;
          return;
        }
        if (!isOysterunIOSApp() || onHandle) return;
      }
      if (event.touches.length !== 1) {
        const last = shownCue;
        gesture.cancel();
        if (longPressed) hideCue(last);
        return;
      }
      const point = event.touches[0];
      if (!startedWithSelection && onSelectionHandle(point.clientX, point.clientY)) {
        // Moving a handle chooses other text, so Copy takes the selection, not the URL.
        setUrlSelection(null);
        return;
      }
      // P779 (RC-2): in the iOS App, claim touchstart on both blank cells and words
      // (leaving only active selection handles to WebKit) so WebKit's native loupe and
      // caret menu never compete with our long-press selection and single edit menu.
      if (isOysterunIOSApp() && input && event.cancelable && !(startedWithSelection && onHandle)) {
        const anchor = anchorAt(point.clientX, point.clientY);
        if (anchor) tapOffset = anchor.start === anchor.end ? anchor.start : anchor.caret;
        event.preventDefault();
      }
      longPressed = false;
      cueOrigin = null;
      setUrlSelection(null);
      window.clearTimeout(cueTimerRef.current);
      setArrowCue(null);
      scrollX = point.clientX;
      scrollY = point.clientY;
      gesture.begin(point.clientX, point.clientY);
      window.clearTimeout(holdTimer);
      holdStartedAt = event.timeStamp;
      holdTimer = window.setTimeout(() => gesture.holdElapsed(), Math.max(0, LONG_PRESS_MS - (performance.now() - event.timeStamp)));
    };
    const onMove = (event: TouchEvent) => {
      const point = event.touches[0];
      if (!point) return;
      gesture.move(point.clientX, point.clientY);
      if (startedWithSelection && (gesture.state === 'idle' || gesture.state === 'pending' || gesture.state === 'scroll')) {
        if (gesture.state === 'scroll') window.clearTimeout(holdTimer);
        if (!onHandle && event.cancelable) event.preventDefault();
        return;
      }
      // iOS commits to panning the page on the first unblocked move, before a swipe counts as a scroll.
      if (gesture.state === 'pending' && event.cancelable) event.preventDefault();
      if (gesture.state === 'scroll') {
        window.clearTimeout(holdTimer);
        // The rows and the hidden input take the touch for iOS's menus, so xterm's own scrolling gets none.
        const term = termRef.current;
        const screen = container.querySelector('.xterm-screen');
        if (term && screen) {
          event.preventDefault();
          container.scrollLeft += scrollX - point.clientX;
          scrollX = point.clientX;
          // Another device's larger grid scrolls in this box first, then the scrollback moves.
          const before = container.scrollTop;
          container.scrollTop += scrollY - point.clientY;
          if (container.scrollTop !== before) {
            scrollY = point.clientY;
          } else {
            const rowHeight = screen.getBoundingClientRect().height / term.rows;
            const lines = Math.trunc((scrollY - point.clientY) / rowHeight);
            if (lines) {
              term.scrollLines(lines);
              scrollY -= lines * rowHeight;
            }
          }
        }
      }
      if (gesture.state === 'long-press' || gesture.state === 'arrows') {
        // Arrow mode: the finger drives the cursor, not the scrollback.
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onEnd = (event: TouchEvent) => {
      touchActiveRef.current = false;
      window.clearTimeout(holdTimer);
      // P618: a still hold of LONG_PRESS_MS is a hold even when the page got the touch too late for its timer.
      if (gesture.state === 'pending' && event.timeStamp - holdStartedAt >= LONG_PRESS_MS) gesture.holdElapsed();
      const point = event.changedTouches[0];
      const mode = gesture.state;
      if (startedWithSelection && onHandle) {
        gesture.cancel();
        if (isOysterunIOSApp()) {
          // P779 (RC-3a): after dragging a selection handle, present the edit menu once if non-empty.
          handleDragActive = true;
          scheduleHandleDragMenu(EDIT_MENU_AFTER_RELEASE_MS);
        }
        return;
      }
      if (mode === 'pending' && tapOffset !== null) {
        typingInput()?.setSelectionRange(tapOffset, tapOffset);
        if (startedWithSelection) {
          dismissOysterunEditMenu().catch(() => undefined);
          mirrorEndSoonRef.current();
        }
      }
      if (startedWithSelection && (mode === 'idle' || mode === 'pending' || mode === 'scroll')) {
        gesture.cancel();
        return;
      }
      if (mode === 'pending') {
        const cell = cellAt(point.clientX, point.clientY);
        const term = termRef.current;
        const url =
          cell && term ? terminalLinkAtCell(term.buffer.active, term.cols, cell.x, cell.y, oscLookupRef.current)?.url : null;
        gesture.end(point.clientX, point.clientY);
        if (typingInput() && !url) {
          mirrorEndSoonRef.current();
          return;
        }
        event.preventDefault();
        if (url) {
          openUrl(url);
          return;
        }
        termRef.current?.clearSelection();
        // iOS shows the keyboard only when focus runs inside the tap itself (WebKit 195884).
        focusTerminal();
        return;
      }
      const last = shownCue;
      gesture.end(point.clientX, point.clientY);
      // iOS opens its menu just after a still hold; the cue fading away under the finger then stops it.
      if (mode === 'long-press') setArrowCue(null);
      else if (longPressed) hideCue(last);
      // P618 / P779: keyboard up, WebKit shows no menu for a selection the page made, so the iPhone App
      // opens WebKit's own edit menu once above the selected word (or caret on blank space).
      const selected = typingInput();
      const anchor = menuAnchor;
      menuAnchor = null;
      if (mode === 'long-press' && anchor && selected) {
        window.setTimeout(() => {
          if (typingInput() !== selected) return;
          selected.setSelectionRange(anchor.start, anchor.end);
          presentOysterunEditMenu({ x: anchor.x, y: anchor.y, caret: anchor.start === anchor.end }).catch(() => undefined);
        }, EDIT_MENU_AFTER_RELEASE_MS);
      } else if (selected && selected.selectionStart === selected.selectionEnd) {
        mirrorEndSoonRef.current();
      }
      const input = typingInput();
      // Keyboard closed, iOS also selects under this hold, after the arrows began; arrows win.
      if (!input && mode === 'arrows') {
        HOLD_MENU_UNDO_MS.forEach((ms) => window.setTimeout(() => window.getSelection()?.removeAllRanges(), ms));
      }
      if (mode === 'arrows') {
        event.preventDefault();
      }
    };
    const onCancel = () => {
      window.clearTimeout(holdTimer);
      const last = shownCue;
      gesture.cancel();
      if (longPressed) hideCue(last);
      // P779 (RC-3a): WebKit fires touchcancel when its native selection-handle drag
      // takes over. Keep handleDragActive so the menu opens once after selection settles.
      if (handleDragActive && isOysterunIOSApp()) {
        scheduleHandleDragMenu(220);
        return;
      }
      touchActiveRef.current = false;
      startedWithSelection = false;
      onHandle = false;
      cueOrigin = null;
      mirrorEndSoonRef.current();
    };
    const onCopy = (event: ClipboardEvent) => {
      const link = urlSelectionRef.current;
      if (!link) return;
      event.clipboardData?.setData('text/plain', link.url);
      event.preventDefault();
    };
    container.addEventListener('copy', onCopy);
    document.addEventListener('selectionchange', onHandleSelectionChange);
    container.addEventListener('touchstart', onStart, { passive: !isOysterunIOSApp(), capture: true });
    container.addEventListener('touchmove', onMove, { passive: false, capture: true });
    container.addEventListener('touchend', onEnd, { passive: false, capture: true });
    container.addEventListener('touchcancel', onCancel, { capture: true });
    return () => {
      clearHandleDrag();
      window.clearTimeout(holdTimer);
      window.clearTimeout(cueTimerRef.current);
      gesture.cancel();
      document.removeEventListener('selectionchange', onHandleSelectionChange);
      container.removeEventListener('touchstart', onStart, { capture: true });
      container.removeEventListener('touchmove', onMove, { capture: true });
      container.removeEventListener('touchend', onEnd, { capture: true });
      container.removeEventListener('touchcancel', onCancel, { capture: true });
      container.removeEventListener('copy', onCopy);
    };
  }, [sendArrow, touch]);

  // With the keyboard open the page can pan behind it. A vertical swipe outside the screen must not
  // move it; the screen's own handler covers swipes inside, and tabs and keys still scroll sideways.
  useEffect(() => {
    if (!keyboardOpen) return undefined;
    let start = { x: 0, y: 0 };
    const onStart = (event: TouchEvent) => {
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    };
    const onMove = (event: TouchEvent) => {
      if (screenRef.current?.contains(event.target as Node) || !event.cancelable) return;
      const point = event.touches[0];
      if (Math.abs(point.clientY - start.y) >= Math.abs(point.clientX - start.x)) event.preventDefault();
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchmove', onMove, { passive: false });
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
    };
  }, [keyboardOpen]);

  // Key row: act on touchend and keep focus in the terminal so iOS keeps the keyboard;
  // touchstart is left alone so the row still scrolls sideways.
  useEffect(() => {
    const row = keyRowRef.current;
    if (!touch || !row) return undefined;
    let start: { x: number; y: number; button: HTMLButtonElement | null } | null = null;
    const onStart = (event: TouchEvent) => {
      const point = event.touches[0];
      start = { x: point.clientX, y: point.clientY, button: (event.target as HTMLElement).closest('button') };
    };
    const onEnd = (event: TouchEvent) => {
      const point = event.changedTouches[0];
      const tapped = start;
      start = null;
      if (
        !tapped?.button ||
        Math.abs(point.clientX - tapped.x) > KEY_TAP_TOLERANCE_PX ||
        Math.abs(point.clientY - tapped.y) > KEY_TAP_TOLERANCE_PX
      )
        return;
      event.preventDefault();
      const key = TERMINAL_KEY_GROUPS.flat().find((item) => item.id === tapped.button?.dataset.key);
      // Paste leaves the keyboard as it is: opening it in the same tap hides iOS's Paste confirmation,
      // which WebKit then reports as a denied clipboard read.
      if (key?.action.kind !== 'paste') focusTerminal();
      if (key) pressKey(key);
    };
    row.addEventListener('touchstart', onStart, { passive: true });
    row.addEventListener('touchend', onEnd, { passive: false });
    return () => {
      row.removeEventListener('touchstart', onStart);
      row.removeEventListener('touchend', onEnd);
    };
  }, [pressKey, touch]);

  // Screen boxes (relative to the terminal card) of link segments in the visible rows.
  function segmentRects(segments: LinkSegment[]) {
    const term = termRef.current;
    const container = screenRef.current;
    const screen = container?.querySelector('.xterm-screen');
    const card = container?.parentElement;
    if (!term || !screen || !card) return [];
    const screenRect = screen.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const cellWidth = screenRect.width / term.cols;
    const cellHeight = screenRect.height / term.rows;
    const top = term.buffer.active.viewportY;
    return segments
      .filter((segment) => segment.y >= top && segment.y < top + term.rows)
      .map((segment) => ({
        left: screenRect.left - cardRect.left + segment.x1 * cellWidth,
        top: screenRect.top - cardRect.top + (segment.y - top) * cellHeight,
        width: (segment.x2 - segment.x1 + 1) * cellWidth,
        height: cellHeight,
      }));
  }

  // The URL selection follows scrolling and resizing, and ends when output changes that URL.
  useEffect(() => {
    const term = termRef.current;
    if (!term || !urlSelection) return undefined;
    const redraw = () => setViewTick((tick) => tick + 1);
    const [first] = urlSelection.segments;
    const subscriptions = [
      term.onScroll(redraw),
      term.onResize(() => {
        setUrlSelection(null);
      }),
      term.onWriteParsed(() => {
        const still = terminalLinkAtCell(term.buffer.active, term.cols, first.x1, first.y, oscLookupRef.current);
        if (still?.url !== urlSelection.url) {
          setUrlSelection(null);
        }
      }),
    ];
    return () => subscriptions.forEach((subscription) => subscription.dispose());
  }, [urlSelection]);

  const running = terminal?.state === 'running' && connection === 'live';
  const failureVisible = error === TERMINAL_CONNECT_ERROR || connection === 'gone';
  const emptyVisible = connection === 'empty' && !busy;
  const screenVisible = !failureVisible && !emptyVisible;

  useEffect(() => {
    if (!emptyVisible) return;
    termRef.current?.reset();
    setUrlSelection(null);
  }, [emptyVisible]);

  const classes = ['oysterun-terminal-surface'];
  if (touch) classes.push('terminal-touch');
  if (keyboardOpen) classes.push('terminal-keyboard-open');
  if (isOysterunAndroidApp()) classes.push('terminal-android-app');

  return (
    <UtilityShell title="Terminal" className={classes.join(' ')} chatTitle sidebarToggle>
      <section className="panel terminal-panel" data-oysterun-terminal-state={terminal?.state ?? 'starting'}>
        <div className="terminal-tab-row">
          <div className="terminal-tabs" role="tablist" aria-label="Open terminals">
            {terminals.map((item) => {
              const active = item.terminal_id === terminal?.terminal_id;
              return (
                <div className={`terminal-tab${active ? ' active' : ''}`} key={item.terminal_id} role="tab" aria-selected={active}>
                  <button className="terminal-tab-open" type="button" onClick={() => openTerminal(item)}>
                    {item.process_running && <span className="terminal-running-dot" aria-label="program running" />}
                    <span>{item.name}</span>
                  </button>
                  <button className="terminal-tab-close" type="button" aria-label={`Close ${item.name}`} title={`Close ${item.name}`} onClick={() => void close(item)}>×</button>
                </div>
              );
            })}
          </div>
          <button
            className="terminal-tab-add"
            type="button"
            aria-label={terminals.length >= 5 ? 'New terminal (limit reached)' : 'New terminal'}
            title={terminals.length >= 5 ? 'You can have 5 terminals. Close one to open a new one.' : 'New terminal'}
            aria-disabled={busy || terminals.length >= 5}
            onClick={() => {
              if (terminals.length >= 5) {
                showOysterunShellNotice('You can have 5 terminals. Close one to open a new one.');
              } else if (!busy) {
                void start(true);
              }
            }}
          >
            +
          </button>
        </div>
        {sizedBy && screenVisible && (
          <div className="terminal-sized-by" data-oysterun-terminal-sized-by>
            Sized by another device · {sizedBy.cols}×{sizedBy.rows}
          </div>
        )}
        <div className="terminal-card" hidden={!screenVisible} aria-hidden={!screenVisible}>
          <div
            className="terminal-screen"
            ref={screenRef}
            aria-label="Terminal"
            data-oysterun-terminal-running={running ? 'true' : 'false'}
          />
          {urlSelection &&
            segmentRects(urlSelection.segments).map((rect) => (
              <div key={`${rect.left},${rect.top}`} className="terminal-url-selection" style={rect} aria-hidden="true" />
            ))}
          {arrowCue && <TerminalArrowCue cue={arrowCue} />}
        </div>
        {failureVisible ? (
          <div className="terminal-connect-failure" role="alert">
            <strong>{connectFailureMessage || TERMINAL_CONNECT_ERROR}</strong>
            <button className="btn-soft" type="button" disabled={busy} onClick={() => void retry()}>Retry</button>
          </div>
        ) : emptyVisible ? (
          <div className="terminal-empty">
            <strong>No terminals open</strong>
            <button className="btn-soft" type="button" onClick={() => void start(true)}>New terminal</button>
          </div>
        ) : null}
        {touch && terminal && !failureVisible && (
          <div className={`terminal-keys-wrap${keyRowAtEnd ? ' terminal-keys-end' : ''}`}>
            <div
              className="terminal-keys"
              ref={keyRowRef}
              aria-label="Terminal keys"
              onScroll={(event) => {
                const row = event.currentTarget;
                setKeyRowAtEnd(row.scrollLeft + row.clientWidth >= row.scrollWidth - 2);
              }}
            >
              {TERMINAL_KEY_GROUPS.map((group, index) => (
                <React.Fragment key={group[0].id}>
                  {index > 0 && <span className="terminal-key-sep" aria-hidden="true" />}
                  {group.map((key) => (
                    <button
                      key={key.id}
                      type="button"
                      tabIndex={-1}
                      data-key={key.id}
                      aria-label={key.ariaLabel}
                      aria-pressed={key.action.kind === 'ctrl' ? ctrlArmed : undefined}
                      className={key.action.kind === 'ctrl' && ctrlArmed ? 'terminal-key terminal-key-on' : 'terminal-key'}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => pressKey(key)}
                    >
                      {key.label}
                    </button>
                  ))}
                </React.Fragment>
              ))}
            </div>
          </div>
        )}
      </section>
    </UtilityShell>
  );
}

export default TerminalSurface;
