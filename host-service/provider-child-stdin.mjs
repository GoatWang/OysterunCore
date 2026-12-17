// P769: Node reports a write to the stdin of a child that has already exited
// (EPIPE, or ERR_STREAM_DESTROYED) as an asynchronous 'error' event on that
// stream. Without a listener it becomes an uncaught exception and stops the
// whole Host. Every Host-spawned provider child (Session adapter, startup check,
// model discovery, usage reader) attaches this once: the error is logged and the
// child is stopped, so its owner's existing exit path fails only that Session,
// check or read. Nothing is retried and the error is not hidden.
const GUARDED = Symbol.for("oysterun.providerChildStdinGuard");

export function guardProviderChildStdin(proc, label) {
  const stdin = proc?.stdin;
  // Test doubles without a stream have nothing to guard.
  if (!stdin || typeof stdin.on !== "function" || stdin[GUARDED]) return;
  stdin[GUARDED] = true;
  stdin.on("error", (error) => {
    console.warn(`[${label}] provider stdin write failed (${error?.code || "error"}): ${error?.message || error}`);
    if (proc.exitCode == null && proc.signalCode == null && typeof proc.kill === "function") {
      try {
        proc.kill("SIGTERM");
      } catch (killError) {
        console.warn(`[${label}] could not stop the provider after the stdin error: ${killError.message}`);
      }
    }
  });
}
