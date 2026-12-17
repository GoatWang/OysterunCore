import { guardProviderChildStdin } from "./provider-child-stdin.mjs";
import { once } from 'node:events';
import { inspectAgyCommandVersion } from './agy-version.mjs';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { resolveProviderCommand } from './provider-command-detection.mjs';
import { readConfig, getConfigDir } from './config.mjs';
import { spawnDiscoveryProcess, ownDiscoveryProcess, collectDiscoveryCleanup } from './model-discovery-process.mjs';
import { codexAppServerArgs } from './codex-app-server-command.mjs';

export const CLAUDE_USAGE_METHOD = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';
export const PLAN_LIMIT_TIMEOUT_MS = 15_000;
const timedOut = () => Object.assign(new Error('Provider quota read timed out'), { code: 'plan_limit_timeout' });
export async function quotaDeadline(operation, timeoutMs = PLAN_LIMIT_TIMEOUT_MS) {
  let timer;
  try { return await Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(timedOut()), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}

// Quota probes accept no prompt, thread, tools or billing mutation methods.
export class QuotaRpcClient {
  constructor(proc, { onNotification = () => {} } = {}) {
    this.proc = proc; this.pending = new Map(); this.nextId = 1; this.buffer = ''; this.error = null;
    guardProviderChildStdin(proc, "plan-limit-reader");
    proc.stdout.on('data', (chunk) => {
      this.buffer += String(chunk);
      if (this.buffer.length > 2 * 1024 * 1024) return this.fail(new Error('Quota response exceeds limit'));
      let end;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch { this.fail(new Error('Invalid quota protocol response')); continue; }
        if (message.id != null) {
          const pending = this.pending.get(String(message.id));
          if (!pending) continue;
          this.pending.delete(String(message.id));
          if (message.error) pending.reject(Object.assign(new Error(String(message.error.message || 'Quota query failed')), { code: message.error.code }));
          else pending.resolve(message.result);
        } else if (message.method === 'account/rateLimits/updated') onNotification(message.params);
      }
    });
    // Never retain stderr: it can contain provider auth diagnostics or account identifiers.
    proc.stderr?.on('data', () => {});
    proc.on('error', (error) => this.fail(error));
    proc.on('exit', () => this.fail(new Error('Quota provider exited')));
  }
  fail(error) { this.error ||= error; for (const request of this.pending.values()) request.reject(this.error); this.pending.clear(); }
  request(method, params = {}) {
    if (!['initialize', 'account/read', 'account/rateLimits/read', '_x.ai/billing'].includes(method)) throw new Error('Non-quota method rejected');
    if (this.error) return Promise.reject(this.error);
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  initialized() { this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }) + '\n'); }
}

// Print mode emits one JSON document. Keep only that document, and bound it
// independently of the process deadline. Provider stderr can contain account data.
async function agyQuotaOutput(stdout) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stdout) {
    bytes += chunk.length;
    if (bytes > 256 * 1024) throw new Error('Quota response exceeds limit');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Invalid quota protocol response'); }
}

export function createPlanLimitReaders({ getConfig = readConfig, cwd = getConfigDir(),
  spawnFn = spawnDiscoveryProcess, cleanupFn = (proc) => collectDiscoveryCleanup(ownDiscoveryProcess(proc)),
  queryFn = query, timeoutMs = PLAN_LIMIT_TIMEOUT_MS, onCleanup = () => {} } = {}) {
  function command(provider) {
    const result = resolveProviderCommand(provider, { config: getConfig() });
    if (!result.executable || !result.command) throw Object.assign(new Error('Provider command unavailable'), { code: 'provider_unavailable' });
    return result.command;
  }
  async function rpc(provider) {
    const proc = spawnFn(command(provider), provider === 'codex' ? codexAppServerArgs()
      : ['--no-auto-update', 'agent', '--no-leader', 'stdio'], { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    const client = new QuotaRpcClient(proc);
    try {
      return await quotaDeadline((async () => {
        if (provider === 'codex') {
          await client.request('initialize', { clientInfo: { name: 'oysterun_usage', title: 'Oysterun quota reader', version: '1' }, capabilities: { experimentalApi: true } });
          client.initialized();
          const identity = await client.request('account/read', { refreshToken: false });
          if (identity?.account?.type === 'apiKey') return { account: { type: 'apiKey' } };
          if (!identity?.account) throw Object.assign(new Error('Authentication required'), { code: 'auth_required' });
          return await client.request('account/rateLimits/read');
        }
        await client.request('initialize', { protocolVersion: 1, clientInfo: { name: 'oysterun_usage', version: '1' }, clientCapabilities: {} });
        return await client.request('_x.ai/billing');
      })(), timeoutMs);
    } finally { client.fail(new Error('Quota reader closed')); onCleanup(provider, await cleanupFn(proc)); }
  }
  async function claude() {
    const controller = new AbortController();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    // This iterable never yields a user message. The only SDK call is get_usage.
    async function* noPrompt() { await held; }
    const children = [];
    let handle;
    try {
      handle = queryFn({ prompt: noPrompt(), options: {
        cwd, pathToClaudeCodeExecutable: command('claude'), abortController: controller,
        persistSession: false, settingSources: [], tools: [], mcpServers: {},
        spawnClaudeCodeProcess: (options) => {
          const proc = spawnFn(options.command, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
          const owner = ownDiscoveryProcess(proc);
          proc.killed = false; proc.exitCode = null;
          proc.kill = () => { proc.killed = true; void owner.cleanup().catch(() => {}); return true; };
          proc.on('exit', (code) => { proc.exitCode = code; });
          guardProviderChildStdin(proc, 'plan-limit-reader');
          children.push(proc); return proc;
        },
      } });
      if (typeof handle[CLAUDE_USAGE_METHOD] !== 'function') throw Object.assign(new Error('Experimental quota method absent'), { code: -32601 });
      return await quotaDeadline(handle[CLAUDE_USAGE_METHOD]({ skipBehaviors: true }), timeoutMs);
    } finally {
      release();
      try { handle?.close(); } finally {
        controller.abort();
        for (const child of children) onCleanup('claude', await cleanupFn(child));
      }
    }
  }
  async function agy() {
    const executable = command('agy');
    const version = await inspectAgyCommandVersion(executable, { timeoutMs: Math.min(5000, timeoutMs) })
      .catch(error => { if (error.killed || error.code === 'ETIMEDOUT') throw timedOut(); throw error; });
    if (!version || version.update_required) throw Object.assign(new Error('Unsupported quota method'), { code: -32601 });

    const proc = spawnFn(executable, ['-p', '/usage', '--output-format', 'json'], {
      cwd, env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
    });
    proc.stderr.resume();
    guardProviderChildStdin(proc, 'plan-limit-reader');
    proc.stdin.end();
    let cleanup;
    const release = () => cleanup ??= Promise.resolve(cleanupFn(proc)).then(result => onCleanup('agy', result));
    try {
      // The guardian also holds stdout. Release it on root exit, then drain the final bytes.
      const [[code], result] = await quotaDeadline(Promise.all([
        once(proc, 'exit').finally(release), agyQuotaOutput(proc.stdout),
      ]), timeoutMs);
      if (result?.status === 'ERROR' && /authentication failed or timed out|authentication required|unauthenticated/i.test(result.error)) {
        throw Object.assign(new Error('Authentication required'), { code: 'auth_required' });
      }
      if (code !== 0 || result?.status === 'ERROR') throw new Error('Quota provider exited');
      if (result?.status !== 'SUCCESS' || result.num_turns !== 0 || result.command?.name !== 'usage') {
        throw new Error('Invalid quota protocol response');
      }
      return result.command.data;
    } finally { await release(); }
  }
  // P486: OpenCode has no plan or quota data over ACP.
  return { codex: () => rpc('codex'), claude, xai: () => rpc('xai'),
    agy,
    opencode: async () => { command('opencode'); return null; } };
}
