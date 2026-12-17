// P758 test support: a login-shell PATH source that already holds a completed read,
// for unit tests that construct a SessionManager and call its synchronous start()
// directly instead of going through a Host start path (which awaits the refresh).
// The test process PATH stands in for the user's terminal PATH.
export function readyUserLoginShellPath(path = process.env.PATH) {
  const value = { path, shell: "/bin/sh", duration_ms: 0 };
  return {
    refresh: async () => {},
    current: () => value,
  };
}
