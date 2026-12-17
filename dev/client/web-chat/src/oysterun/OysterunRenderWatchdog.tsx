import React, { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  getManagedHostBrowserConnection,
  recordManagedHostBrowserDiagnostic,
} from '../../../connectivity/managed-host-browser.mjs';

// P599: after each return to the foreground, schedule one normal-priority React update
// and time when it is drawn. A lost scheduler message leaves it undrawn: after STALL_MS
// this records ui_render_stalled, and ui_render_check when it is drawn. The records go
// to the Host diagnostics only; nothing is shown to the user.
const STALL_MS = 2000;
const MIN_INTERVAL_MS = 3000;

type Check = {
  reason: string;
  started: number;
  startedAt: string;
  stalled: boolean;
  timer: number;
};
type GuardWindow = { __oysterunSchedulerGuard?: { backstops: number } };

let requestRender: (() => void) | null = null;
let check: Check | null = null;
let lastStarted = 0;
let appState = 'unknown';

const schedulerGuard = () => (window as unknown as GuardWindow).__oysterunSchedulerGuard;

function connectionFields() {
  const status = getManagedHostBrowserConnection().status() as {
    browser_peer_state?: string | null;
    browser_ice_state?: string | null;
  };
  return {
    peer_state: status.browser_peer_state || 'none',
    ice_state: status.browser_ice_state || 'none',
  };
}

function record(eventType: string, current: Check, fields: Record<string, unknown>) {
  recordManagedHostBrowserDiagnostic({
    event_type: eventType,
    reason: current.reason,
    stage: schedulerGuard() ? 'f0_on' : 'f0_missing',
    // Rescues since the page loaded; a rescue during one check is the difference to the previous record.
    f0_backstop_count: schedulerGuard()?.backstops ?? 0,
    page_visibility_state: document.visibilityState,
    app_state: appState,
    started_at: current.startedAt,
    ...connectionFields(),
    ...fields,
  });
}

function drawn() {
  const current = check;
  if (!current) return;
  check = null;
  window.clearTimeout(current.timer);
  record('ui_render_check', current, {
    result: current.stalled ? 'recovered_after_stall' : 'rendered',
    duration_ms: Math.round(performance.now() - current.started),
    finished_at: new Date().toISOString(),
  });
}

function startCheck(reason: string) {
  if (check || !requestRender || document.visibilityState !== 'visible') return;
  const now = performance.now();
  if (now - lastStarted < MIN_INTERVAL_MS) return;
  lastStarted = now;
  const current: Check = {
    reason,
    started: now,
    startedAt: new Date().toISOString(),
    stalled: false,
    timer: 0,
  };
  current.timer = window.setTimeout(() => {
    current.stalled = true;
    record('ui_render_stalled', current, { result: 'stalled', duration_ms: STALL_MS });
  }, STALL_MS);
  check = current;
  // Outside any event handler, so React gives the update default priority (scheduler path).
  window.setTimeout(() => requestRender?.(), 0);
}

function Probe() {
  const [tick, setTick] = useState(0);
  requestRender = () => setTick((value) => value + 1);
  useLayoutEffect(() => {
    if (tick > 0) drawn();
  }, [tick]);
  return null;
}

export function installOysterunRenderWatchdog(): void {
  const container = document.createElement('div');
  container.hidden = true;
  container.id = 'oysterun-render-watchdog';
  document.body.appendChild(container);
  createRoot(container).render(<Probe />);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') startCheck('page_foregrounded');
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) startCheck('page_shown');
  });
  window.addEventListener('focus', () => startCheck('page_focused'));
  // The Capacitor App (iOS and Android) fires resume at the document and reports its state.
  document.addEventListener('resume', () => startCheck('page_resumed'), { capture: true });
  type AppStatePlugin = {
    addListener?: (event: string, listener: (state: { isActive: boolean }) => void) => unknown;
  };
  const appPlugin = (window as unknown as { Capacitor?: { Plugins?: { App?: AppStatePlugin } } })
    .Capacitor?.Plugins?.App;
  appPlugin?.addListener?.('appStateChange', ({ isActive }) => {
    appState = isActive ? 'active' : 'background';
    if (isActive) startCheck('app_resumed');
  });
}
