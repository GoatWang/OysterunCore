import classNames from 'classnames';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getProviderAvatar } from '../../../provider-avatars/provider-avatar.mjs';
import type { OysterunSessionSwitcherRow } from './OysterunHostClient';
import {
  filterShortcutCommands,
  filterShortcutSessions,
  groupShortcutSessions,
  initialShortcutSessionIndex,
  moveShortcutSelection,
  type OysterunShortcutCommand,
  type OysterunShortcutPaletteMode,
} from './shortcutPalette';
import * as css from './OysterunShortcutPalette.css';

export type OysterunShortcutConfirmation = {
  action: 'stop-session' | 'restart-session';
  sessionName: string;
  pending?: boolean;
};

type Props = {
  mode: OysterunShortcutPaletteMode;
  commands: readonly OysterunShortcutCommand[];
  sessions: readonly OysterunSessionSwitcherRow[];
  currentSessionId: string;
  confirmation?: OysterunShortcutConfirmation;
  onModeChange: (mode: OysterunShortcutPaletteMode) => void;
  onClose: () => void;
  onCancelConfirmation: () => void;
  onSelectSession: (row: OysterunSessionSwitcherRow) => void;
  onRunCommand: (command: OysterunShortcutCommand) => void;
  onConfirm: () => void;
};

const sessionDetail = (row: OysterunSessionSwitcherRow): string =>
  [row.runtime || 'Claude', row.model || 'default', row.agent_folder?.split(/[\\/]/).pop()]
    .filter(Boolean)
    .join(' · ');

export function OysterunShortcutPalette({
  mode,
  commands,
  sessions,
  currentSessionId,
  confirmation,
  onModeChange,
  onClose,
  onCancelConfirmation,
  onSelectSession,
  onRunCommand,
  onConfirm,
}: Props) {
  const commandShortcut =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform)
      ? '⌘⇧P'
      : 'Ctrl+Shift+P';
  const [value, setValue] = useState(mode === 'commands' ? '>' : '');
  const [selectedCommand, setSelectedCommand] = useState(0);
  // A Session row is selected by its id, so a list that loads or changes while the palette is
  // open (any Session's activity) keeps the typed text and the selection. Until the user types
  // or moves, the selection follows the opening rule (the Session after the current one).
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionSelectionTouched, setSessionSelectionTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const query = mode === 'commands' ? value.replace(/^>\s?/, '') : value;
  const sessionGroups = useMemo(
    () => groupShortcutSessions(filterShortcutSessions(sessions, query)),
    [query, sessions]
  );
  const visibleSessions = useMemo(() => sessionGroups.flatMap((group) => group.rows), [sessionGroups]);
  const visibleCommands = useMemo(() => filterShortcutCommands(commands, query), [commands, query]);
  const count = mode === 'sessions' ? visibleSessions.length : visibleCommands.length;
  let selected = selectedCommand;
  if (mode === 'sessions') {
    const initialIndex = sessionSelectionTouched
      ? 0
      : initialShortcutSessionIndex(visibleSessions, currentSessionId);
    const chosen = visibleSessions.findIndex((row) => row.session_id === selectedSessionId);
    selected = chosen >= 0 ? chosen : initialIndex;
  }
  const setSelected = (index: number) => {
    if (mode === 'sessions') {
      setSessionSelectionTouched(true);
      setSelectedSessionId(visibleSessions[index]?.session_id ?? null);
    } else {
      setSelectedCommand(index);
    }
  };

  useEffect(() => {
    const input = inputRef.current;
    input?.focus();
    const end = input?.value.length ?? 0;
    input?.setSelectionRange(end, end);
  }, []);

  // Only switching between Sessions and commands starts a new search (Owner C23 item 2: text typed
  // while the list loads, or while a Session changes, is kept).
  const modeRef = useRef(mode);
  useEffect(() => {
    if (modeRef.current === mode) return;
    modeRef.current = mode;
    setValue(mode === 'commands' ? '>' : '');
    setSelectedCommand(0);
    setSelectedSessionId(null);
    setSessionSelectionTouched(false);
  }, [mode]);

  useEffect(() => {
    if (mode !== 'commands' || selectedCommand < count) return;
    setSelectedCommand(Math.max(0, count - 1));
  }, [count, mode, selectedCommand]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-p399-palette-index="${selected}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const activate = () => {
    if (confirmation) {
      if (!confirmation.pending) onConfirm();
      return;
    }
    if (mode === 'sessions') {
      const row = visibleSessions[selected];
      if (row) onSelectSession(row);
      return;
    }
    const command = visibleCommands[selected];
    if (command) onRunCommand(command);
  };

  const stopping = confirmation?.action === 'stop-session';
  const lifecycleVerb = stopping ? 'Stop' : 'Restart';
  const title = confirmation ? `${lifecycleVerb} “${confirmation.sessionName}”?` : undefined;
  let dialogLabel = mode === 'commands' ? 'Command Palette' : 'Switch Session';
  let inputLabel = mode === 'commands' ? 'Search commands' : 'Search Sessions';
  if (confirmation && title) {
    dialogLabel = title;
    inputLabel = title;
  }

  let listContent: React.ReactNode;
  if (confirmation) {
    const pendingLabel = stopping ? 'Stopping…' : 'Restarting…';
    const actionLabel = confirmation.pending ? pendingLabel : `${lifecycleVerb} Session`;
    const detail = stopping
      ? 'Stops the provider. Chat history stays; the Session leaves Running Sessions.'
      : 'Restarts the provider and opens the new Chat.';
    listContent = (
      <>
        <button
          type="button"
          className={classNames(css.Row, stopping && css.DangerRow, stopping && css.ConfirmDanger)}
          data-selected="true"
          onClick={activate}
          disabled={confirmation.pending}
        >
          <span className={css.Glyph} aria-hidden="true">
            {stopping ? '⏻' : '↻'}
          </span>
          <span className={css.RowCopy}>
            <span className={css.RowTitle}>{actionLabel}</span>
            <span className={css.RowDetail}>{detail}</span>
          </span>
          <span className={css.Key}>Enter</span>
        </button>
        <button type="button" className={css.Row} onClick={onCancelConfirmation}>
          <span className={css.Glyph} aria-hidden="true">
            ‹
          </span>
          <span className={css.RowTitle}>Cancel</span>
          <span className={css.Key}>Esc</span>
        </button>
      </>
    );
  } else if (mode === 'sessions') {
    let index = -1;
    listContent = sessionGroups.map((group, groupIndex) => (
      <React.Fragment key={group.label ?? '\u0000untagged'}>
        {group.label !== null && (
          <div
            role="presentation"
            className={classNames(css.GroupHeading, groupIndex > 0 && css.GroupHeadingDivider)}
            data-oysterun-shortcut-session-group={group.label}
          >
            <span className={css.GroupLabel}>{group.label}</span>
            <span className={css.GroupCount}>{group.rows.length}</span>
          </div>
        )}
        {group.rows.map((row) => {
          index += 1;
          const rowIndex = index;
          const avatar = getProviderAvatar(row.runtime);
          return (
            <button
              type="button"
              role="option"
              aria-selected={selected === rowIndex}
              className={classNames(css.Row, css.SessionRow)}
              key={row.session_id}
              data-selected={String(selected === rowIndex)}
              data-p399-palette-index={rowIndex}
              onMouseEnter={() => setSelected(rowIndex)}
              onClick={() => onSelectSession(row)}
            >
              <span
                className={css.Avatar}
                style={avatar.background ? { background: avatar.background } : undefined}
              >
                <img
                  src={avatar.src}
                  alt={avatar.label}
                  className={classNames(
                    css.ProviderAvatar,
                    avatar.background && (avatar.bakedRim ? css.ProviderIconRim : css.ProviderIconInset)
                  )}
                  style={avatar.background ? { background: avatar.background } : undefined}
                />
                {row.running && <span className={css.RunningDot} aria-label="Running" />}
              </span>
              <span className={css.RowCopy}>
                <span className={css.RowTitle}>{row.session_name || row.session_id}</span>
                <span className={css.RowDetail}>{sessionDetail(row)}</span>
              </span>
              <span className={css.RowMeta}>
                {row.session_id === currentSessionId && (
                  <span className={classNames(css.Pill, css.CurrentPill)}>Current</span>
                )}
              </span>
            </button>
          );
        })}
      </React.Fragment>
    ));
  } else {
    listContent = visibleCommands.map((command, index) => (
      <button
        type="button"
        role="option"
        aria-selected={selected === index}
        className={classNames(css.Row, command.danger && css.DangerRow)}
        key={command.id}
        data-selected={String(selected === index)}
        data-p399-palette-index={index}
        onMouseEnter={() => setSelected(index)}
        onClick={() => onRunCommand(command)}
      >
        <span className={css.Glyph} aria-hidden="true">
          {command.glyph}
        </span>
        <span className={css.RowCopy}>
          <span className={css.RowTitle}>{command.label}</span>
          {command.detail && <span className={css.RowDetail}>{command.detail}</span>}
        </span>
        {command.shortcut && <span className={css.Key}>{command.shortcut}</span>}
      </button>
    ));
  }

  let footer: React.ReactNode;
  if (confirmation) {
    footer = (
      <>
        Same action as ⋮. Nothing happens until you press <span className={css.Key}>Enter</span>{' '}
        here.
      </>
    );
  } else {
    const enterAction = mode === 'sessions' ? 'switch' : 'run';
    const alternateMode =
      mode === 'sessions' ? (
        <>
          Commands: <span className={css.Key}>{commandShortcut}</span>
        </>
      ) : (
        <>Delete &gt; to search Sessions</>
      );
    footer = (
      <>
        <span className={css.Key}>↑</span>
        <span className={css.Key}>↓</span> select
        <span className={css.Key}>Enter</span> {enterAction}
        <span className={css.Key}>Esc</span> close
        <span>·</span>
        {alternateMode}
      </>
    );
  }

  const handleInputKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (event) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (confirmation) onCancelConfirmation();
      else onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected(moveShortcutSelection(selected, count, event.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      activate();
    }
  };

  return createPortal(
    <div className={css.Backdrop}>
      <button
        type="button"
        className={css.BackdropHit}
        aria-label="Close shortcut palette"
        onClick={onClose}
      />
      <dialog
        open
        className={css.Dialog}
        aria-modal="true"
        aria-label={dialogLabel}
        data-testid="oysterun-shortcut-palette"
        data-oysterun-shortcut-palette-mode={confirmation ? confirmation.action : mode}
      >
        <div className={css.SearchWrap}>
          <svg className={css.SearchIcon} viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m15.5 15.5 5 5" />
          </svg>
          <input
            ref={inputRef}
            className={css.Search}
            value={confirmation ? title : value}
            readOnly={Boolean(confirmation)}
            aria-label={inputLabel}
            placeholder={
              mode === 'commands'
                ? 'Search commands'
                : 'Search sessions by name, tag, folder or provider'
            }
            onKeyDown={handleInputKeyDown}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (mode === 'commands' && !next.startsWith('>')) {
                onModeChange('sessions');
                return;
              }
              if (mode === 'sessions' && next.startsWith('>')) {
                onModeChange('commands');
                return;
              }
              setValue(next);
              setSelectedCommand(0);
              setSessionSelectionTouched(true);
              setSelectedSessionId(null);
            }}
          />
        </div>
        <div ref={listRef} className={css.List} role="listbox">
          {listContent}
          {!confirmation && count === 0 && <div className={css.Empty}>No matching items.</div>}
        </div>
        <footer className={css.Footer}>{footer}</footer>
      </dialog>
    </div>,
    document.body
  );
}
