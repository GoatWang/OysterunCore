export const TERMINAL_CONNECT_TIMEOUT_MS = 35_000;
export const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000] as const;
export const TERMINAL_CONNECT_ERROR = 'Could not connect to this terminal.';

export const terminalConnectionDeadline = (now: number) => now + TERMINAL_CONNECT_TIMEOUT_MS;
export const terminalConnectionRemaining = (deadline: number, now: number) => Math.max(0, deadline - now);
export const terminalReconnectDelay = (deadline: number, now: number, attempt: number) => {
  const remaining = terminalConnectionRemaining(deadline, now);
  if (!remaining || attempt >= RECONNECT_DELAYS_MS.length) return null;
  return Math.min(RECONNECT_DELAYS_MS[attempt], remaining);
};

// A lost /terminal/start reply must recover the Host's existing active shell.
export const terminalRetryStartBody = () => ({ create_new: false });
