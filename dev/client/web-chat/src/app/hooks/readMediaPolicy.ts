import type { MatrixClient } from 'matrix-js-sdk';
import { subscribeManagedHostConnectionStatus } from '../../../../connectivity/managed-host-browser.mjs';
import type { MediaConfig } from './useMediaConfig';

type PolicyListener = (config: MediaConfig) => void;
const pending = new WeakMap<MatrixClient, { revision: number; request: Promise<MediaConfig> }>();
const listeners = new WeakMap<MatrixClient, Set<PolicyListener>>();

let revision = 0;
let observing = false;

// Drafts can outlive every mounted composer. Track interruptions for the
// document lifetime so a late config read cannot authorize a later connection.
export function mediaConnectionRevision(): number {
  if (!observing) {
    observing = true;
    window.addEventListener('offline', () => { revision += 1; });
    let connected = false;
    subscribeManagedHostConnectionStatus((status) => {
      const next = status?.connection_state === 'connected';
      if (connected && !next) revision += 1;
      connected = next;
    });
  }
  return revision;
}

// Share a cold composer read with selection. A previously displayed answer
// stays available to the UI while the upload queue checks the current limit.
export function readMediaPolicy(mx: MatrixClient): Promise<MediaConfig> {
  const atStart = mediaConnectionRevision();
  const existing = pending.get(mx);
  if (existing?.revision === atStart) return existing.request;
  const request = mx.getMediaConfig().then((value) => {
    if (atStart !== mediaConnectionRevision()) {
      throw new Error('Host connection changed during the media configuration read.');
    }
    const config = { ...value, media_config_loaded: true };
    listeners.get(mx)?.forEach((listener) => listener(config));
    return config;
  }).finally(() => {
    if (pending.get(mx)?.request === request) pending.delete(mx);
  });
  pending.set(mx, { revision: atStart, request });
  return request;
}

export function observeMediaPolicy(mx: MatrixClient, listener: PolicyListener) {
  const current = listeners.get(mx) ?? new Set<PolicyListener>();
  current.add(listener);
  listeners.set(mx, current);
  return () => { current.delete(listener); };
}
