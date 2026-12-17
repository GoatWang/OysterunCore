import { useOysterunConfirmation } from '../../useOysterunConfirmation';
import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';
import { OysterunArrow, OysterunSwitch, OysterunEmptyState, OysterunRefreshIcon } from '../../OysterunControls';
import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';

import {
  createOysterunSessionLoop,
  deleteOysterunSessionLoop,
  getOysterunHostSessionChatPath,
  getOysterunHostSessionIdFromPathname,
  listOysterunSessionLoops,
  setOysterunSessionLoopEnabled,
  updateOysterunSessionLoop,
} from '../../OysterunHostClient';
import type { OysterunSessionLoopSchedule } from '../../OysterunHostClient';
import {
  createLoopDraft,
  formatLoopInterval,
  loopDraftChangedPayload,
  loopDraftPayload,
  loopReasonLabel,
} from './loopModel';
import type { LoopDraft } from './loopModel';
import './LoopSurface.css';
import { SessionSurfaceStatus } from '../SessionSurfaceStatus';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { useOysterunSettingsResync } from '../../useOysterunSettingsResync';
import { formatOysterunHostTime, readOysterunHostTimezone } from '../../OysterunHostTime';

const LOOP_ERROR_NOTICE_KEY = 'loop:error';
// P573: Last/Next in the Host's time zone, named (was the browser's zone since P562).
const formatLoopRunTimestamp = (value?: string | null): string => formatOysterunHostTime(value);

const loopToggleTitle = (pending: boolean, enabled: boolean): string => {
  if (pending) return 'Updating...';
  return enabled ? 'Enabled' : 'Disabled';
};

type LoopEditorProps = {
  draft: LoopDraft;
  saving: boolean;
  onChange: (draft: LoopDraft) => void;
  onCancel: () => void;
  onSave: () => void;
  // P573: the Host time zone the Start/End fields are in, named next to them.
  timezone: string;
};

function LoopEditor({ draft, saving, onChange, onCancel, onSave, timezone }: LoopEditorProps) {
  const fieldId = (field: string) => `oysterun-loop-${draft.id}-${field}`;
  const change = (field: keyof LoopDraft, value: string | boolean) =>
    onChange({ ...draft, [field]: value });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave();
  };
  return (
    <form
      className="oysterun-loop-editor"
      data-loop-editor-id={draft.id}
      data-oysterun-session-loop-editor={draft.id === '__new__' ? 'new' : 'edit'}
      onSubmit={submit}
    >
      <div className="oysterun-loop-form-row">
        <label htmlFor={fieldId('hours')}>
          <span>Hours</span>
          <input
            id={fieldId('hours')}
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            value={draft.intervalHours}
            onChange={(event) => change('intervalHours', event.target.value)}
          />
        </label>
        <label htmlFor={fieldId('minutes')}>
          <span>Minutes</span>
          <input
            id={fieldId('minutes')}
            type="number"
            min="0"
            max="59"
            step="1"
            inputMode="numeric"
            value={draft.intervalMinutes}
            onChange={(event) => change('intervalMinutes', event.target.value)}
          />
        </label>
        <label htmlFor={fieldId('seconds')}>
          <span>Seconds</span>
          <input
            id={fieldId('seconds')}
            type="number"
            min="0"
            max="59"
            step="1"
            inputMode="numeric"
            value={draft.intervalSeconds}
            onChange={(event) => change('intervalSeconds', event.target.value)}
          />
        </label>
        <label htmlFor={fieldId('start')}>
          <span>Start time ({timezone})</span>
          <input
            id={fieldId('start')}
            type="datetime-local"
            value={draft.startAt}
            onChange={(event) => change('startAt', event.target.value)}
          />
        </label>
        <label htmlFor={fieldId('end')}>
          <span>End time ({timezone})</span>
          <input
            id={fieldId('end')}
            type="datetime-local"
            value={draft.endAt}
            onChange={(event) => change('endAt', event.target.value)}
          />
        </label>
      </div>
      <label className="oysterun-loop-command-field" htmlFor={fieldId('command')}>
        <span>Command / Prompt</span>
        <textarea
          id={fieldId('command')}
          rows={3}
          placeholder="Summarize the latest session updates"
          value={draft.commandText}
          onChange={(event) => change('commandText', event.target.value)}
        />
      </label>
      <label className="oysterun-loop-enabled-field" htmlFor={fieldId('enabled')}>
        <OysterunSwitch
          id={fieldId('enabled')}
          checked={draft.enabled}
          onChange={(event) => change('enabled', event.target.checked)}
        />
        <span>Enabled</span>
      </label>
      <div className="oysterun-loop-actions">
        <button
          className="oysterun-loop-primary"
          type="submit"
          disabled={saving}
          data-testid={
            draft.id === '__new__'
              ? 'oysterun-session-loop-create-save'
              : 'oysterun-session-loop-edit-save'
          }
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button className="oysterun-loop-ghost" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function LoopSurface() {
  const { ask, dialog } = useOysterunConfirmation();
  const navigate = useNavigate();
  const [rows, setRows] = useState<OysterunSessionLoopSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  // P550 (as P538 for the Scheduler): one Loop error notice at a time. A new error replaces the shown one, and a
  // cleared error (a save that passes, a reload) removes it.
  useEffect(() => {
    resolveOysterunShellNotice(LOOP_ERROR_NOTICE_KEY);
    if (error) showOysterunShellNotice(error, { error: true, dedupeKey: LOOP_ERROR_NOTICE_KEY });
  }, [error]);
  useEffect(() => {
    if (message) showOysterunShellNotice(message);
  }, [message]);
  const [draft, setDraft] = useState<LoopDraft>();
  // P573: the Loop editor's Start/End are in the Host's time zone (the zone the Host injects into the page).
  const hostTimezone = useMemo(() => readOysterunHostTimezone(), []);
  // The edit form as it opened: a save sends only what changed since (P506 G7).
  const draftBaseRef = useRef<LoopDraft>();
  const [menuId, setMenuId] = useState<string>();
  const menuAnchor = useRef<HTMLButtonElement>();
  const [menuPosition, setMenuPosition] = useState({ left: 0, top: 0 });
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const chatPath = getOysterunHostSessionChatPath() ?? '/app/sessions';

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setRows(await listOysterunSessionLoops());
      return true;
    } catch (err) {
      setError(oysterunTranslateUserError(err, { isUpload: false }));
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load().catch((err) => setError(oysterunTranslateUserError(err, { isUpload: false })));
  }, [load]);

  // P506 G7: back in the foreground, connection restored, or a Loop of this
  // Session changed anywhere: the list is read again (an open edit form stays).
  useOysterunSettingsResync(
    'loops',
    () => {
      listOysterunSessionLoops()
        .then(setRows)
        .catch(() => undefined);
    },
    getOysterunHostSessionIdFromPathname(window.location.pathname)
  );

  useEffect(() => {
    if (!menuId) return undefined;
    const close = () => setMenuId(undefined);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        if (menuAnchor.current?.isConnected) menuAnchor.current.focus();
      }
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuId]);

  const openMenu = (rowId: string, target: HTMLButtonElement) => {
    if (menuId === rowId) {
      setMenuId(undefined);
      return;
    }
    const rect = target.getBoundingClientRect();
    const width = 190;
    // Two 38px original action rows plus the panel padding and border.
    const height = 90;
    const margin = 12;
    const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
    const below = rect.bottom + 6;
    const top =
      below + height <= window.innerHeight - margin
        ? below
        : Math.max(margin, rect.top - height - 6);
    menuAnchor.current = target;
    setMenuPosition({ left: Math.round(left), top: Math.round(Math.min(top, window.innerHeight - height - margin)) });
    setMenuId(rowId);
  };

  const save = async () => {
    if (!draft) return;
    setMessage('');
    let payload;
    let changes;
    try {
      payload = loopDraftPayload(draft, hostTimezone);
      if (draft.id !== '__new__') changes = loopDraftChangedPayload(draft, draftBaseRef.current ?? draft, hostTimezone);
    } catch (err) {
      setError(oysterunTranslateUserError(err));
      return;
    }
    if (changes && Object.keys(changes).length === 0) {
      setDraft(undefined);
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (draft.id === '__new__' || !changes) await createOysterunSessionLoop(payload);
      else await updateOysterunSessionLoop(draft.id, changes);
      setDraft(undefined);
      await load();
    } catch (err) {
      setError(oysterunTranslateUserError(err));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (row: OysterunSessionLoopSchedule) => {
    if (pendingIds.includes(row.id)) return;
    setMessage('');
    setPendingIds((current) => [...current, row.id]);
    setError('');
    try {
      const committed = await setOysterunSessionLoopEnabled(row.id, !row.enabled);
      setRows((current) =>
        current.map((candidate) => (candidate.id === row.id ? committed : candidate))
      );
    } catch (err) {
      const mutationError = oysterunTranslateUserError(err);
      await load();
      setError(mutationError);
    } finally {
      setPendingIds((current) => current.filter((id) => id !== row.id));
    }
  };

  const remove = async (row: OysterunSessionLoopSchedule) => {
    setMessage('');
    setMenuId(undefined);

    if (!(await ask({ title: 'Delete this in-session loop?', action: 'Delete', danger: true }))) return;
    try {
      await deleteOysterunSessionLoop(row.id);
      await load();
    } catch (err) {
      setError(oysterunTranslateUserError(err));
    }
  };

  return (
    <section
      className="oysterun-session-surface oysterun-loop-surface"
      data-oysterun-session-surface="loop"
    >
      {dialog}
      <header className="oysterun-loop-topbar">
        <OysterunArrow aria-label="Go back" onClick={() => navigate(chatPath)} />
        <strong style={OYSTERUN_CHAT_TITLE_STYLE}>Loop</strong>
        <div>
          <button
            type="button"
            aria-label="New loop"
            data-testid="oysterun-session-loop-new"
            onClick={() => {
              setMenuId(undefined);
              setError('');
              setMessage('');
              setDraft(createLoopDraft(undefined, hostTimezone));
            }}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Refresh loops"
            data-testid="oysterun-session-loop-refresh"
            onClick={() => {
              setMessage('');
              load()
                .then((loaded) => {
                  if (loaded) setMessage('Loops refreshed.');
                })
                .catch((err) => setError(oysterunTranslateUserError(err, { isUpload: false })));
            }}
          >
            <OysterunRefreshIcon />
          </button>
        </div>
      </header>
      <SessionSurfaceStatus />
      <div className="oysterun-loop-scroll">
        <section
          className="oysterun-loop-panel"
          data-oysterun-session-loop-page="current_host_session"
        >
          {draft?.id === '__new__' && (
            <LoopEditor
              timezone={hostTimezone}
              draft={draft}
              saving={saving}
              onChange={setDraft}
              onCancel={() => {
                setDraft(undefined);
                setError('');
              }}
              onSave={() =>
                save().catch((err) => setError(oysterunTranslateUserError(err)))
              }
            />
          )}
          {loading && rows.length === 0 ? (
            <div className="oysterun-loop-empty">Loading loops...</div>
          ) : (
            <div className="oysterun-loop-list" data-oysterun-session-loop-count={rows.length}>
              {rows.length === 0 && <OysterunEmptyState title="No loops yet.">Create a loop with the + button.</OysterunEmptyState>}
              {rows.map((row) => (
                <article
                  className="oysterun-loop-row"
                  key={row.id}
                  data-loop-row-id={row.id}
                  data-oysterun-session-loop-enabled={String(row.enabled)}
                  data-oysterun-session-loop-storage-owner={
                    row.storage_owner || 'agent_folder_oysterun_loops_json'
                  }
                  data-oysterun-session-loop-runtime-owner={
                    row.runtime_state_owner || 'host_config_session_loop_lifecycle_json'
                  }
                >
                  <div className="oysterun-loop-row-main">
                    <span className="oysterun-loop-schedule">
                      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5l3.2 2" /></svg>
                      <strong>{formatLoopInterval(row.interval_token)}</strong>
                    </span>
                    <span className="oysterun-loop-command">{row.command_text || '--'}</span>
                    <span className="oysterun-loop-meta">
                      <span>Last {formatLoopRunTimestamp(row.last_run_at)}</span>
                      <span>Next {formatLoopRunTimestamp(row.next_run_at)}</span>
                    </span>
                    {loopReasonLabel(row.suspension_reason) && (
                      <div className="oysterun-loop-reason">
                        {loopReasonLabel(row.suspension_reason)}
                      </div>
                    )}
                  </div>
                  <button
                    className="oysterun-loop-menu-button"
                    type="button"
                    aria-label="Loop actions"
                    aria-haspopup="menu"
                    aria-expanded={menuId === row.id}
                    onClick={(event) => openMenu(row.id, event.currentTarget)}
                  >
                    <span aria-hidden="true" />
                  </button>
                  <button
                    className="oysterun-loop-toggle"
                    type="button"
                    role="switch"
                    aria-checked={row.enabled}
                    disabled={pendingIds.includes(row.id)}
                    title={loopToggleTitle(pendingIds.includes(row.id), row.enabled)}
                    onClick={() =>
                      toggle(row).catch((err) =>
                        setError(oysterunTranslateUserError(err))
                      )
                    }
                  >
                    <span />
                  </button>
                  {menuId === row.id && typeof document !== 'undefined'
                    ? createPortal(
                        <div className="oysterun-loop-menu-layer">
                          <button
                            className="oysterun-loop-menu-backdrop"
                            type="button"
                            aria-label="Close loop actions"
                            onClick={() => setMenuId(undefined)}
                          />
                          <div
                            className="oysterun-loop-menu"
                            role="menu"
                            tabIndex={-1}
                            style={menuPosition}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              autoFocus
                              onClick={() => {
                                const base = createLoopDraft(row, hostTimezone);
                                draftBaseRef.current = base;
                                setDraft(base);
                                setMenuId(undefined);
                                setError('');
                                setMessage('');
                              }}
                            >
                              <span className="oysterun-loop-menu-icon"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 20h4L19 9l-4-4L4 16v4Z" /><path d="M13.5 6.5l4 4" /></svg></span>
                              <span>Edit</span>
                            </button>
                            <button
                              className="danger"
                              type="button"
                              role="menuitem"
                              onClick={() =>
                                remove(row).catch((err) =>
                                  setError(oysterunTranslateUserError(err))
                                )
                              }
                            >
                              <span className="oysterun-loop-menu-icon"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 7h14" /><path d="M9 7V5.8c0-1 .8-1.8 1.8-1.8h2.4c1 0 1.8.8 1.8 1.8V7" /><path d="m7 7 1 12c.1 1 1 1.8 2 1.8h4c1 0 1.9-.8 2-1.8l1-12" /><path d="M10.5 11v6M13.5 11v6" /></svg></span>
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>,
                        document.body
                      )
                    : null}
                  {draft?.id === row.id && (
                    <LoopEditor
                      timezone={hostTimezone}
                      draft={draft}
                      saving={saving}
                      onChange={setDraft}
                      onCancel={() => {
                        setDraft(undefined);
                        setError('');
                      }}
                      onSave={() =>
                        save().catch((err) =>
                          setError(oysterunTranslateUserError(err))
                        )
                      }
                    />
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
