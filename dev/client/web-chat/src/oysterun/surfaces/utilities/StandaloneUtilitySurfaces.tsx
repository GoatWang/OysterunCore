import { OysterunArrow } from '../../OysterunControls';
import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { redirectToOysterunCapacitorBootstrapAfterLogout } from '../../OysterunCapacitorDashboardAuth';
import { isOysterunHostRequestSignInRejected } from '../../OysterunHostAuthBoundary';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { OysterunPageSidebarToggle } from '../../OysterunSessionSwitcher';
import { SessionSurfaceStatus } from '../SessionSurfaceStatus';
import './StandaloneUtilitySurfaces.css';
import { subscribeToolDetailLiveGroup } from './ToolDetailLiveAdapter';
import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';

export const isStandaloneUtilityAppPath = (pathname = window.location.pathname) =>
  /^\/app\/(change-password|tool-detail|terminal)\/?$/.test(pathname);

export function UtilityShell({
  title,
  subtitle,
  children,
  backPath,
  className,
  sidebarToggle = false,
  chatTitle = false,
}: {
  backPath?: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  className?: string;
  // P421: a first-level page (Terminal) starts with the sidebar toggle.
  sidebarToggle?: boolean;
  // P526 (Owner): the title uses the Chat title style (Terminal).
  chatTitle?: boolean;
}) {
  const navigate = useNavigate();
  return (
    <main className={className ? `oysterun-utility-surface ${className}` : 'oysterun-utility-surface'}>
      <header className="utility-topbar">
        {sidebarToggle ? (
          <OysterunPageSidebarToggle />
        ) : (
        <OysterunArrow
          type="button"
          aria-label="Back"
          onClick={() =>
            backPath ? navigate(backPath) : window.history.state?.idx > 0
              // A React entry has same-document history even after a cold entry
              // with no document referrer. Cold/legacy fallbacks remain below.
              ? navigate(-1) : window.history.length > 1 &&
            document.referrer.startsWith(window.location.origin + '/app')
              ? window.history.back()
              : navigate('/app/sessions')
          } />
        )}
        <div className="page-title">
          <strong
            data-oysterun-page-title={chatTitle ? 'chat' : undefined}
            style={chatTitle ? OYSTERUN_CHAT_TITLE_STYLE : undefined}
          >
            {title}
          </strong>
          {subtitle ? <span>{subtitle}</span> : null}
        </div>
      </header>
      <SessionSurfaceStatus />
      <div className="utility-content">{children}</div>
    </main>
  );
}

export const utilityErrorMessage = (error: unknown): string =>
  oysterunTranslateUserError(error);

// Successful password changes invalidate the Host cookie and all dashboard sessions.
// Expired auth follows the same login destination/notice as the original consumer.
// In the iOS App (beta.32 doLogout, index.template.html:31663-31683 and 22806-22831) both
// forget the Keychain token and open the App's own sign-in page (R1027-OW18).
export function returnToDashboardLogin(changed: boolean) {
  if (redirectToOysterunCapacitorBootstrapAfterLogout()) return;
  window.localStorage.removeItem('oysterun_token');
  window.sessionStorage.setItem(
    'oysterun.utility-login-notice',
    changed ? 'password_changed' : 'expired'
  );
  window.location.assign('/app/sessions');
}

export function ChangePasswordSurface() {
  const [values, setValues] = useState({ old: '', next: '', confirm: '' });
  const [state, setState] = useState({ saving: false, error: '' });
  useEffect(() => {
    if (state.error) showOysterunShellNotice(state.error, { error: true });
  }, [state.error]);
  const clear = () => {
    setValues({ old: '', next: '', confirm: '' });
    setState({ saving: false, error: '' });
  };
  const submit = async () => {
    setState({ saving: true, error: '' });
    try {
      if (!values.old.trim()) throw new Error('Current password required');
      if (!values.next.trim()) throw new Error('New password required');
      if (values.next !== values.confirm)
        throw new Error('New password confirmation does not match');
      await requestOysterunSessionSurface('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ old_password: values.old, new_password: values.next }),
      });
      clear();
      returnToDashboardLogin(true);
    } catch (error) {
      // P481: a wrong current password is also 401; the error shows once the Host says the
      // sign-in is still valid.
      if (await isOysterunHostRequestSignInRejected(error)) {
        returnToDashboardLogin(false);
        return;
      }
      setState({ saving: false, error: utilityErrorMessage(error) });
    }
  };
  return (
    <UtilityShell
      title="Change Password"
      subtitle="Rotate the local dashboard password and sign back in."
    >
      <section id="change-password-view" className="page-screen">
        <section className="panel page-form-panel">
          <div className="page-header">
            <div>
              <span className="eyebrow">Security</span>
              <h2>Change Password</h2>
              <div className="meta-text">
                Verify the current password, then save a new one. This stays separate from Host
                Preferences so future auth steps can extend the flow cleanly.
              </div>
            </div>
            <span className="pill">Dashboard auth</span>
          </div>
          <div className="modal-grid">
            {(
              [
                ['old', 'Current Password', 'current-password'],
                ['next', 'New Password', 'new-password'],
                ['confirm', 'Confirm New Password', 'new-password'],
              ] as const
            ).map(([key, label, autocomplete]) => (
              <div className="field" key={key}>
                <label htmlFor={`change-password-${key === 'next' ? 'new' : key}`}>{label}</label>
                <input
                  id={`change-password-${key === 'next' ? 'new' : key}`}
                  type="password"
                  autoComplete={autocomplete}
                  value={values[key]}
                  disabled={state.saving}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                />
              </div>
            ))}
          </div>
          <div className="toolbar setup-actions">
            <button
              type="button"
              className="btn-ghost"
              id="change-password-clear-btn"
              disabled={state.saving}
              onClick={clear}
            >
              Clear
            </button>
            <button
              type="button"
              className="btn-primary"
              id="change-password-save-btn"
              disabled={state.saving}
              onClick={() => void submit()}
            >
              Change Password
            </button>
          </div>
        </section>
      </section>
    </UtilityShell>
  );
}

export type ToolDetailEvent = {
  type: string;
  name?: string;
  call_id?: string;
  input?: unknown;
  content?: unknown;
  text?: string;
  is_error?: boolean;
  detail_available?: boolean;
  session_id?: string;
  matrix_room_id?: string;
  matrix_event_id?: string;
};
export type ToolDetailGroup = { id: string; sessionId: string; turnId?: string; events: ToolDetailEvent[] };
const payloadText = (value: unknown) =>
  value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const groupKey = (session: string, group: string) =>
  `oysterun.tool-detail:${encodeURIComponent(session)}:${encodeURIComponent(group)}`;
const retainedGroups = new Map<string, ToolDetailGroup | null>();
export function readToolDetailGroup(session: string, group: string): ToolDetailGroup | null {
  const key = groupKey(session, group);
  if (retainedGroups.has(key)) return retainedGroups.get(key)!;
  let result = null;
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key) || 'null');
    window.sessionStorage.removeItem(key);
    result =
      value?.id === group && value.sessionId === session && Array.isArray(value.events)
        ? value
        : null;
  } catch {
    /* unavailable original client state */
  }
  retainedGroups.set(key, result);
  return result;
}
export function ToolDetailEntry({ event, index }: { event: ToolDetailEvent; index: number }) {
  const call = event.type === 'tool.call';
  const result = event.type === 'tool.result';
  const error = (result && event.is_error === true) || event.type === 'stderr';
  const title = call
    ? 'Tool Call'
    : result
    ? error
      ? 'Tool Error'
      : 'Tool Result'
    : event.type === 'stderr'
    ? 'stderr'
    : 'Tool Summary';
  const label =
    call || result
      ? event.name || `Tool ${index + 1}`
      : event.type === 'stderr'
      ? 'runtime'
      : String(index + 1);
  return (
    <article className={`tool-detail-entry${error ? ' error' : ''}`}>
      <div className="msg-header">
        <strong>{title}</strong>
        <span>{label}</span>
      </div>
      <div className="tool-detail-body">
        <pre>{payloadText(call ? event.input : result ? event.content : event.text || '')}</pre>
      </div>
    </article>
  );
}

export function ToolDetailSurface() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const session = (params.get('session_id') || '').trim();
  const groupId = (params.get('group_id') || '').trim();
  const seed = React.useMemo(() => readToolDetailGroup(session, groupId), [session, groupId]);
  const [live, setLive] = useState<ToolDetailGroup | null>(null);
  const group = live?.id === groupId && live.sessionId === session ? live : seed;
  useEffect(() => {
    setLive(null);
    if (!seed) return;
    return subscribeToolDetailLiveGroup(seed, next => {
      retainedGroups.set(groupKey(session, groupId), next);
      setLive(next);
    }, error => {
      void isOysterunHostRequestSignInRejected(error).then((rejected) => {
        if (rejected) returnToDashboardLogin(false);
        else setSessionError(utilityErrorMessage(error));
      });
    });
  }, [session, groupId, seed]);
  const detailKey = `${session}:${groupId}`;
  const candidate = group?.events.find(
    e => e.detail_available === true && e.session_id && e.matrix_room_id && e.matrix_event_id
  );
  const fetchKey = candidate ? `${candidate.session_id}:${candidate.matrix_room_id}:${candidate.matrix_event_id}` : ''; 
  const [detail, setDetail] = useState<{
    key: string;
    loading: boolean;
    error: string;
    rows: ToolDetailEvent[];
  }>({ key: '', loading: false, error: '', rows: [] });
  const [sessionError, setSessionError] = useState('');
  useEffect(() => {
    if (!session || !groupId) {
      navigate('/app/sessions?notice=missing_tool_detail_context', { replace: true });
      return;
    }
    let active = true;
    setSessionError('');
    if (!group)
      requestOysterunSessionSurface(
        `/session/status?${new URLSearchParams({ session_id: session })}`
      ).catch(async (error) => {
        const rejected = await isOysterunHostRequestSignInRejected(error);
        if (active) {
          if (rejected) returnToDashboardLogin(false);
          else if ((error as { status?: number }).status === 404)
            navigate('/app/sessions?notice=stale_clean_chat', { replace: true });
          else setSessionError(utilityErrorMessage(error));
        }
      });
    setDetail({ key: detailKey, loading: !!candidate, error: '', rows: [] });
    if (candidate) {
      const query = new URLSearchParams({
        session_id: candidate.session_id!,
        matrix_room_id: candidate.matrix_room_id!,
        matrix_event_id: candidate.matrix_event_id!,
        page: '1',
        tool_storage_generation: 'sqlite_continuation_v1',
      });
      requestOysterunSessionSurface<{
        invocations?: { tool_call_id: string; tool_name?: string; call?: unknown;
          updates?: unknown[]; output?: unknown; result?: unknown; state?: string }[];
        items?: {
          semantic_type?: string;
          tool_name?: string;
          field?: string;
          content?: unknown;
          tool_is_error?: boolean;
        }[];
      }>(`/session/tool-event-detail?${query}`)
        .then((data) => {
          if (active)
            setDetail({
              key: detailKey,
              loading: false,
              error: '',
              rows: data.invocations?.length ? data.invocations.flatMap(invocation => [
                ...(invocation.call == null ? [] : [{ type: 'tool.call', name: invocation.tool_name,
                  call_id: invocation.tool_call_id, input: invocation.call }]),
                ...(((invocation.output == null || invocation.output === '') && invocation.result == null) ? [] : [{
                  type: 'tool.result', name: invocation.tool_name, call_id: invocation.tool_call_id,
                  content: { output: invocation.output, result: invocation.result,
                    ...(invocation.updates?.length ? { updates: invocation.updates } : {}) },
                  is_error: invocation.state === 'failed',
                }]),
              ]) : (data.items || []).map((item) => ({
                type: item.semantic_type === 'tool.call' ? 'tool.call' : 'tool.result',
                name: item.tool_name || candidate.name || item.field,
                input: item.semantic_type === 'tool.call' ? item.content : null,
                content: item.semantic_type === 'tool.call' ? null : item.content,
                is_error: item.semantic_type === 'tool.failure' || item.tool_is_error === true,
              })),
            });
        })
        .catch(async (error) => {
          const rejected = await isOysterunHostRequestSignInRejected(error);
          if (active) {
            if (rejected) {
              returnToDashboardLogin(false);
              return;
            }
            setDetail({
              key: detailKey,
              loading: false,
              error: utilityErrorMessage(error),
              rows: [],
            });
          }
        });
    }
    return () => {
      active = false;
    };
  }, [session, groupId, fetchKey, navigate]);
  const currentDetail = detail.key === detailKey ? detail : { loading: false, error: '', rows: [] };
  // P825 H28: surface session and detail fetch errors via page-top OysterunNotice without clearing one on the other's success.
  useEffect(() => {
    const key = 'tool-detail-session-error';
    if (sessionError) {
      showOysterunShellNotice(sessionError, { error: true, dedupeKey: key });
    } else {
      resolveOysterunShellNotice(key);
    }
    return () => resolveOysterunShellNotice(key);
  }, [sessionError]);
  useEffect(() => {
    const key = 'tool-detail-load-error';
    if (currentDetail.error) {
      showOysterunShellNotice(currentDetail.error, { error: true, dedupeKey: key });
    } else {
      resolveOysterunShellNotice(key);
    }
    return () => resolveOysterunShellNotice(key);
  }, [currentDetail.error]);
  const count = Math.min(group?.events.length || 0, 100);
  const rowIdentity = (event: ToolDetailEvent) => event.call_id ? `${event.type}:${event.call_id}`
    : event.matrix_event_id || JSON.stringify([event.type, event.name, event.input, event.content, event.text]);
  const seedIds = new Set(seed?.events.map(rowIdentity));
  const displayRows = new Map(currentDetail.rows.map(event => [rowIdentity(event), event]));
  group?.events.filter(event => !seedIds.has(rowIdentity(event))).forEach(event => displayRows.set(rowIdentity(event), event));
  const rows = currentDetail.rows.length ? [...displayRows.values()] : group?.events || [];
  if (!session || !groupId) return null;
  return (
    <UtilityShell title="Tool Usage" subtitle="Expanded tool activity for the selected turn."
      backPath={`/app/sessions/${encodeURIComponent(session)}/chat`}>
      <section id="tool-detail-view" className="page-screen">
        <section className="panel tool-detail-panel">
          <div className="page-header">
            <div>
              <span className="eyebrow">Tool Usage</span>
              <h2 id="tool-detail-title">{group ? 'Tool Usage' : 'Tool Usage Unavailable'}</h2>
              <div className="meta-text" id="tool-detail-subtitle">
                {group
                  ? `Showing the most recent ${count} tool-use entries for this turn.`
                  : 'The selected turn does not have tool-usage detail available in the current client state.'}
              </div>
            </div>
            <span className="pill" id="tool-detail-count-pill">
              {count} tool uses
            </span>
          </div>
          {!group ? (
            <div className="empty-state" id="tool-detail-empty">
              Tool usage details are not available for this turn.
            </div>
          ) : null}
          <div className="tool-detail-list" id="tool-detail-list">
            {currentDetail.loading ? (
              <article className="tool-detail-entry">
                <div className="msg-header">
                  <strong>Loading full detail</strong>
                </div>
              </article>
            ) : null}
            {rows.map((event, index) => (
              <ToolDetailEntry key={index} event={event} index={index} />
            ))}
          </div>
        </section>
      </section>
    </UtilityShell>
  );
}
