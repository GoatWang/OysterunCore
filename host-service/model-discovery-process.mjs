import { spawn, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

// Read-only fixture diagnostics. Process-table rows are never signal authority.
export function readDiscoveryProcessTable() {
  return execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,lstart=,stat='], {
    encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
  }).trim().split('\n').filter(Boolean).map((line) => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.{24})\s+(\S+)/);
    if (!m) throw new Error('model_discovery_process_identity_unavailable');
    return { pid: +m[1], ppid: +m[2], group: +m[3], generation: m[4], state: m[5] };
  });
}
const owners = new WeakMap();
function incomplete(reason, extra = {}) {
  const error = new Error('Model discovery cleanup cannot prove complete descendant absence');
  error.code = 'model_discovery_cleanup_failed';
  error.details = { process_cleanup: { status: 'unknown', proof_scope: 'anchored_process_group_only', reason, survivor_count: null, ...extra } };
  return error;
}

export function ownDiscoveryProcess(proc) {
  return owners.get(proc) || { cleanup: async () => { throw incomplete('no_guardian_authority'); } };
}

export function spawnDiscoveryProcess(command, args, options = {}, transport = spawn) {
  const { signal, ...spawnOptions } = options;
  const guardian = transport(process.execPath, [fileURLToPath(new URL('./model-discovery-guardian.mjs', import.meta.url))], {
    ...spawnOptions, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  const proc = new EventEmitter();
  // Provider bytes never pass through IPC and the provider does not inherit
  // the private control descriptor. Root lifecycle is forwarded separately.
  Object.assign(proc, { stdin: guardian.stdin, stdout: guardian.stdout, stderr: guardian.stderr });
  let exited = false, ready = false, lost = false, rootSpawned = false, rootFailed = false;
  let closing = false, terminal = false, controlFailed = false;
  let cleanupPromise, resolveExit;
  const exit = new Promise((resolve) => { resolveExit = resolve; });
  const emitError = (error) => {
    if (terminal) return;
    terminal = true;
    clearTimeout(startup);
    proc.emit('error', error);
  };
  const emitExit = (code, exitSignal) => {
    if (terminal) return;
    terminal = true;
    proc.emit('exit', code, exitSignal);
  };
  const controlLost = (cause) => {
    const unexpected = !closing && !terminal;
    controlFailed ||= unexpected || Boolean(cause);
    lost = true;
    closing = true;
    if (unexpected) {
      const error = new Error('Model discovery guardian control lost', { cause });
      error.code = 'model_discovery_guardian_control_lost';
      emitError(error);
    }
    // The guardian's disconnect handler owns shutdown; never use its PID.
    if (guardian.connected) guardian.disconnect();
  };
  const send = (message) => {
    if (exited || lost || !guardian.connected) return false;
    try {
      guardian.send(message, (error) => { if (error) controlLost(error); });
      return !lost;
    } catch (error) { controlLost(error); return false; }
  };
  const abort = () => {
    closing = true;
    send({ type: 'cleanup' });
    const error = new Error('Model discovery aborted'); error.name = 'AbortError'; error.code = 'ABORT_ERR';
    emitError(error);
  };
  const startup = setTimeout(() => {
    closing = true;
    send({ type: 'cleanup' });
    const error = new Error('Model discovery guardian startup timed out');
    error.code = 'model_discovery_guardian_startup_timeout';
    emitError(error);
  }, 5000);
  guardian.on('message', (message) => {
    if (message?.type === 'ready' && !ready) {
      ready = true; clearTimeout(startup);
      if (closing || terminal || lost || exited) return;
      if (signal?.aborted) return abort();
      send({ type: 'start', command, args });
    } else if (message?.type === 'root_spawn') rootSpawned = true;
    else if (message?.type === 'root_error') {
      rootFailed = true;
      const error = new Error(message.message); error.code = message.code; emitError(error);
    } else if (message?.type === 'root_exit') emitExit(message.code, message.signal);
    else if (message?.type === 'control_error') controlLost(new Error('Guardian shutdown failed'));
  });
  guardian.once('error', (error) => { lost = true; controlFailed = true; emitError(error); });
  guardian.once('disconnect', () => { if (!lost) controlLost(); });
  for (const stream of [proc.stdin, proc.stdout, proc.stderr]) {
    stream?.on('error', emitError);
  }
  guardian.once('exit', (code, exitSignal) => {
    exited = true; clearTimeout(startup); signal?.removeEventListener('abort', abort);
    resolveExit({ code, signal: exitSignal });
    if (!closing) emitExit(code, exitSignal);
  });
  signal?.addEventListener('abort', abort, { once: true });
  owners.set(proc, { cleanup() {
    return cleanupPromise ||= (async () => {
      closing = true;
      const requested = send({ type: 'cleanup' });
      proc.stdin?.end();
      let timer;
      const ended = await Promise.race([exit, new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2000); })]);
      clearTimeout(timer); clearTimeout(startup); signal?.removeEventListener('abort', abort);
      if (!ended) {
        // Disconnect triggers the guardian's own shutdown. Never fall back to
        // guardian.kill(), process.kill(savedPid), or a sampled process table.
        if (guardian.connected) guardian.disconnect();
        throw incomplete('guardian_shutdown_unconfirmed');
      }
      if (rootFailed && !rootSpawned && requested && !controlFailed && ended.signal === 'SIGKILL') return { status: 'not_spawned', proof_scope: 'provider_spawn_failed' };
      throw incomplete(requested && !controlFailed && ended.signal === 'SIGKILL' ? 'detached_descendants_unprovable' : 'guardian_control_lost', {
        guardian_reaped: true, group_shutdown_requested: requested && !controlFailed, root_spawned: rootSpawned,
      });
    })();
  } });
  return proc;
}

// Catalog/protocol outcome and cleanup evidence are independent. Callers attach
// this bounded diagnostic to either their valid result or original error.
export async function collectDiscoveryCleanup(owner) {
  try { return await owner.cleanup(); }
  catch (error) {
    return error.details?.process_cleanup || {
      status: 'failed', proof_scope: 'unknown',
      reason: 'cleanup_diagnostic_unavailable', survivor_count: null,
    };
  }
}
