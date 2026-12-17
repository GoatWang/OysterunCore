import { recordSessionSetupProviderCheckDiagnostic } from '../../../connectivity/managed-host-browser.mjs';

// P467: timing of the "Checking providers..." requests, reported to the Host log
// only while debug_session_setup_provider_check_diagnostics_enabled is on.
const FLAG_ELEMENT_ID = 'host-session-setup-provider-check-diagnostics-json';

export type SessionSetupProviderCheckDiagnostics = {
  track<T>(path: string, request: (onDispatch: (pathKind: string) => void) => Promise<T>): Promise<T>;
};

let appEntry: { kind: 'opened' | 'foregrounded'; at: number } = {
  kind: 'opened',
  at: performance.timeOrigin,
};

const diagnosticsEnabled = () =>
  document.getElementById(FLAG_ELEMENT_ID)?.textContent === 'true';

/** Session Setup can open long after the App returned, so this runs at page start. */
export function installSessionSetupProviderCheckDiagnostics(): void {
  if (!diagnosticsEnabled()) return;
  const foregrounded = () => {
    appEntry = { kind: 'foregrounded', at: Date.now() };
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') foregrounded();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) foregrounded();
  });
}

function requestFailure(error: unknown): Record<string, unknown> {
  const { status, code, name } = (error ?? {}) as { status?: unknown; code?: unknown; name?: unknown };
  if (typeof status === 'number') return { result: 'http_error', status_code: status };
  return {
    result: name === 'AbortError' ? 'aborted' : 'failed',
    error_code: typeof code === 'string' ? code : name,
  };
}

/** Returns null while the flag is off, so callers take the unchanged request path. */
export function createSessionSetupProviderCheckDiagnostics(): SessionSetupProviderCheckDiagnostics | null {
  if (!diagnosticsEnabled()) return null;
  const loadStartedAt = Date.now();
  const load = {
    load_id: `${loadStartedAt.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    app_entry: appEntry.kind,
    since_app_entry_ms: Math.max(0, Math.round(loadStartedAt - appEntry.at)),
  };
  const report = (eventType: string, fields: Record<string, unknown>) =>
    recordSessionSetupProviderCheckDiagnostic({
      event_type: eventType,
      ...load,
      page_visibility_state: document.visibilityState,
      ...fields,
    });
  let pending = 0;
  let requestCount = 0;
  let allOk = true;

  return {
    async track(path, request) {
      const requestName = path
        .split('?')[0]
        .replace(/^\/+/, '')
        .replace(/[^A-Za-z0-9]+/g, '_');
      const startedAt = Date.now();
      const dispatchedPaths: string[] = [];
      pending += 1;
      requestCount += 1;
      report('session_setup_provider_check_request', {
        stage: 'started',
        request_name: requestName,
        started_at: new Date(startedAt).toISOString(),
      });
      const finish = (outcome: Record<string, unknown>) => {
        const finishedAt = Date.now();
        const selectedPath = dispatchedPaths[dispatchedPaths.length - 1];
        if (outcome.result !== 'ok') allOk = false;
        pending -= 1;
        report('session_setup_provider_check_request', {
          stage: 'finished',
          request_name: requestName,
          started_at: new Date(startedAt).toISOString(),
          finished_at: new Date(finishedAt).toISOString(),
          duration_ms: finishedAt - startedAt,
          selected_path: selectedPath,
          dispatched_paths: dispatchedPaths.join('-'),
          ...outcome,
        });
        if (pending > 0) return;
        // The last request to settle is the one that held the screen.
        report('session_setup_provider_check_summary', {
          last_request: requestName,
          selected_path: selectedPath,
          request_count: requestCount,
          result: allOk ? 'ok' : 'failed',
          started_at: new Date(loadStartedAt).toISOString(),
          finished_at: new Date(finishedAt).toISOString(),
          duration_ms: finishedAt - loadStartedAt,
        });
      };
      try {
        const value = await request((pathKind) => dispatchedPaths.push(pathKind));
        finish({ result: 'ok' });
        return value;
      } catch (error) {
        finish(requestFailure(error));
        throw error;
      }
    },
  };
}
