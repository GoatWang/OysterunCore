// P516/P534: the Profile model fields' and the Chat model card's Host client,
// shell notice and settings resync, for their component test
// (scripts/test-component-suite.mjs redirects the imports).
type Runtime = {
  view: unknown;
  requests: Array<{ kind: string; body?: unknown }>;
  notices: Array<{ text: string; error: boolean }>;
  onRequest: (body: Record<string, unknown>) => unknown;
  listeners: Set<(data: { session_rows: unknown[] }) => void>;
  resync?: () => void;
};

declare global {
  /* eslint-disable-next-line vars-on-top, no-var */
  var __p516ModelSwitchTestRuntime: Runtime;
}

const runtime = () => globalThis.__p516ModelSwitchTestRuntime;

export const getOysterunHostSessionModelSwitch = async () => runtime().view;

export const requestOysterunHostSessionModelSwitch = async (_sessionId: string, body: Record<string, unknown>) => {
  runtime().requests.push({ kind: 'request', body });
  return runtime().onRequest(body);
};

export const subscribeOysterunSessionData = (listener: (data: { session_rows: unknown[] }) => void) => {
  runtime().listeners.add(listener);
  return () => runtime().listeners.delete(listener);
};

export const showOysterunShellNotice = (text: string, options?: { error?: boolean }) => {
  runtime().notices.push({ text, error: options?.error === true });
};

export const useOysterunSettingsResync = (_scope: string, reload: () => void) => {
  runtime().resync = reload;
};
