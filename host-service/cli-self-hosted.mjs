// P852 §2.3 & §2.1.1 (D2-B): CLI subcommands `oysterun self-hosted ...` and explicit `oysterun show-qr`.

import { createInterface } from "node:readline";
import { writeTerminalQr } from "./terminal-qr.mjs";
import {
  getConfigDir,
  readConfig,
  resolveLocalHostIdentity,
  writeConfig,
} from "./config.mjs";
import { DEFAULT_USER_HOST_PORT } from "./host-port-resolution.mjs";
import {
  isNonLoopbackHttpUrl,
  readSelfHostedConfig,
  resolveDirectPairingQrTarget,
  validateSelfHostedConfig,
} from "./self-hosted.mjs";
import {
  LOCAL_SERVICE_CONTROL_HEADER,
  readLocalServiceControlToken,
} from "./service-control-token.mjs";

export const SELF_HOSTED_USAGE = `Oysterun self-hosted

Usage:
  oysterun self-hosted status [--json]
  oysterun self-hosted set --url <url> [--sites-url <url>]
                           [--agent-url self_hosted|managed_tunnel]
                           [--qr-target self_hosted|managed_tunnel] [--json]
  oysterun self-hosted enable [--json]
  oysterun self-hosted disable [--json]
  oysterun self-hosted test [--url <url>] [--sites-url <url>] [--json]
  oysterun self-hosted clear --confirm [--json]
  oysterun self-hosted --help

Manages Self-Hosted HTTPS Domain / Fixed IP configuration without requiring an
Oysterun account or Managed Tunnel. Applies live to the running Host without
restarting.
`;

function isHelpArg(arg) {
  return arg === "--help" || arg === "-h";
}

function readLocalPort(config = readConfig()) {
  const port = Number(config?.port);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_USER_HOST_PORT;
}

function localControlHeaders(configDir = getConfigDir()) {
  let token = null;
  try {
    const record = readLocalServiceControlToken({ configDir });
    token = typeof record === "string" ? record : record?.token || null;
  } catch {
    token = null;
  }
  return {
    Accept: "application/json",
    ...(token ? { [LOCAL_SERVICE_CONTROL_HEADER]: token } : {}),
  };
}

async function probeVerifiedLocalHost({
  port,
  configDir = getConfigDir(),
  fetchFn = globalThis.fetch,
} = {}) {
  const cfg = readConfig();
  const resolvedPort = port || readLocalPort(cfg);
  const expectedLocalHostId = resolveLocalHostIdentity(cfg);
  let res;
  try {
    res = await fetchFn(`http://127.0.0.1:${resolvedPort}/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    return {
      ok: false,
      running: false,
      code: "host_not_running",
      message: `Oysterun Host is not running on port ${resolvedPort} (${err?.message || "unreachable"}). Start it with 'oysterun start' first.`,
      port: resolvedPort,
    };
  }
  const health = await res.json().catch(() => null);
  if (!res.ok || !health || typeof health !== "object") {
    return {
      ok: false,
      running: true,
      code: "host_health_invalid",
      message: `Local Host on port ${resolvedPort} returned an invalid health response (HTTP ${res.status}).`,
      port: resolvedPort,
    };
  }
  if (health.host_local_ready !== true) {
    return {
      ok: false,
      running: true,
      code: "host_not_ready",
      message: `Oysterun Host on port ${resolvedPort} is starting or degraded; wait until it is ready and try again.`,
      port: resolvedPort,
      health,
    };
  }
  if (expectedLocalHostId && health.local_host_id && health.local_host_id !== expectedLocalHostId) {
    return {
      ok: false,
      running: true,
      code: "host_identity_mismatch",
      message: `The service listening on port ${resolvedPort} does not match this Host's identity (${expectedLocalHostId}). Refusing to issue a QR code.`,
      port: resolvedPort,
      health,
    };
  }
  return {
    ok: true,
    running: true,
    port: resolvedPort,
    baseUrl: `http://127.0.0.1:${resolvedPort}`,
    health,
    configDir,
  };
}

async function requestLocalHostJson({
  baseUrl,
  path,
  method = "GET",
  body = undefined,
  configDir = getConfigDir(),
  fetchFn = globalThis.fetch,
  timeoutMs = 20_000,
}) {
  const headers = localControlHeaders(configDir);
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetchFn(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function parseSelfHostedSubcommandArgs(argv) {
  if (!argv.length || argv.some(isHelpArg)) {
    return { help: true };
  }
  const sub = argv[0];
  const rest = argv.slice(1);
  const opts = { sub, json: false, confirm: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (isHelpArg(arg)) return { help: true };
    if (arg === "--json") opts.json = true;
    else if (arg === "--confirm") opts.confirm = true;
    else if (arg === "--url") {
      if (!rest[i + 1] || rest[i + 1].startsWith("--")) throw new Error("--url requires a URL");
      opts.url = rest[++i];
    } else if (arg.startsWith("--url=")) {
      opts.url = arg.slice("--url=".length);
    } else if (arg === "--sites-url") {
      if (!rest[i + 1] || rest[i + 1].startsWith("--")) throw new Error("--sites-url requires a URL");
      opts.sitesUrl = rest[++i];
    } else if (arg.startsWith("--sites-url=")) {
      opts.sitesUrl = arg.slice("--sites-url=".length);
    } else if (arg === "--agent-url") {
      if (!rest[i + 1] || rest[i + 1].startsWith("--")) throw new Error("--agent-url requires self_hosted or managed_tunnel");
      opts.agentUrl = rest[++i];
    } else if (arg.startsWith("--agent-url=")) {
      opts.agentUrl = arg.slice("--agent-url=".length);
    } else if (arg === "--qr-target") {
      if (!rest[i + 1] || rest[i + 1].startsWith("--")) throw new Error("--qr-target requires self_hosted or managed_tunnel");
      opts.qrTarget = rest[++i];
    } else if (arg.startsWith("--qr-target=")) {
      opts.qrTarget = arg.slice("--qr-target=".length);
    } else {
      throw new Error(`Unknown self-hosted option: ${arg}`);
    }
  }
  if (!["status", "set", "enable", "disable", "test", "clear"].includes(sub)) {
    throw new Error(`Unknown self-hosted subcommand: ${sub}`);
  }
  return opts;
}

function outputResult(payload, { json = false, stdout = process.stdout } = {}) {
  if (json) {
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  if (payload.summary) {
    stdout.write(`${payload.summary}\n`);
    return;
  }
  stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

export async function runCliSelfHosted(
  argv = [],
  {
    fetchFn = globalThis.fetch,
    stdout = process.stdout,
    stderr = process.stderr,
    configDir = getConfigDir(),
    port: portOverride = null,
  } = {}
) {
  let opts;
  try {
    opts = parseSelfHostedSubcommandArgs(argv);
  } catch (err) {
    stderr.write(`oysterun self-hosted: ${err.message}\nRun 'oysterun self-hosted --help' for usage.\n`);
    return 2;
  }
  if (opts.help) {
    stdout.write(SELF_HOSTED_USAGE);
    return 0;
  }

  const cfg = readConfig();
  const port = Number.isInteger(portOverride) && portOverride > 0 ? portOverride : readLocalPort(cfg);
  const probe = await probeVerifiedLocalHost({ port, configDir, fetchFn });

  if (opts.sub === "status") {
    if (probe.ok) {
      const reply = await requestLocalHostJson({
        baseUrl: probe.baseUrl,
        path: "/dev/self-hosted",
        method: "GET",
        configDir,
        fetchFn,
      });
      if (reply.ok) {
        const out = { host_running: true, ...reply.data };
        outputResult(out, { json: opts.json, stdout });
        return 0;
      }
    }
    const sh = readSelfHostedConfig(cfg);
    const qrTarget = resolveDirectPairingQrTarget({
      selfHosted: sh,
      managedEnabled: cfg?.managed_tunnel_enabled === true,
      managedReady: false,
      managedDashboardUrl: cfg?.managed_endpoint || null,
    });
    const offlinePayload = {
      host_running: false,
      self_hosted_enabled: sh.enabled,
      self_hosted_configured: sh.configured,
      self_hosted_url: sh.dashboard_url,
      self_hosted_sites_url: sh.sites_url,
      self_hosted_agent_url_preference: sh.agent_url_preference,
      self_hosted_qr_target_preference: sh.qr_target_preference,
      local_port: port,
      site_port: Number(cfg?.site_port) || null,
      effective_qr_target_url: qrTarget.url,
      pairing_qr_available: qrTarget.available,
    };
    outputResult(offlinePayload, { json: opts.json, stdout });
    return 0;
  }

  if (opts.sub === "set") {
    if (!opts.url) {
      stderr.write("oysterun self-hosted set: --url <url> is required.\n");
      return 2;
    }
    const body = {
      self_hosted_url: opts.url,
      ...(opts.sitesUrl !== undefined ? { self_hosted_sites_url: opts.sitesUrl } : {}),
      ...(opts.agentUrl !== undefined ? { self_hosted_agent_url_preference: opts.agentUrl } : {}),
      ...(opts.qrTarget !== undefined ? { self_hosted_qr_target_preference: opts.qrTarget } : {}),
      self_hosted_enabled: true,
    };
    let validated;
    try {
      validated = validateSelfHostedConfig(body);
    } catch (err) {
      const errPayload = { ok: false, error: err.message, error_code: err.code || "invalid_self_hosted_config" };
      if (opts.json) stdout.write(`${JSON.stringify(errPayload, null, 2)}\n`);
      else stderr.write(`oysterun self-hosted set: ${err.message}\n`);
      return 2;
    }
    if (probe.ok) {
      const reply = await requestLocalHostJson({
        baseUrl: probe.baseUrl,
        path: "/dev/self-hosted",
        method: "PUT",
        body,
        configDir,
        fetchFn,
      });
      if (!reply.ok) {
        if (opts.json) stdout.write(`${JSON.stringify({ ok: false, ...reply.data }, null, 2)}\n`);
        else stderr.write(`oysterun self-hosted set: ${reply.data?.error || `HTTP ${reply.status}`}\n`);
        return 1;
      }
      const { preferences: _unused, ...clean } = reply.data || {};
      outputResult({ ok: true, applied_live: true, ...clean }, { json: opts.json, stdout });
      return 0;
    }
    writeConfig({
      ...validated,
      self_hosted_dashboard_url: validated.self_hosted_enabled ? validated.self_hosted_url : null,
    });
    outputResult(
      { ok: true, applied_live: false, ...validated },
      { json: opts.json, stdout }
    );
    return 0;
  }

  if (opts.sub === "enable" || opts.sub === "disable") {
    const nextEnabled = opts.sub === "enable";
    const prev = readSelfHostedConfig(cfg);
    if (nextEnabled && !prev.dashboard_url) {
      const msg = "Configure a self-hosted Dashboard URL with 'oysterun self-hosted set --url <url>' before enabling.";
      if (opts.json) stdout.write(`${JSON.stringify({ ok: false, error: msg, error_code: "dashboard_url_required" }, null, 2)}\n`);
      else stderr.write(`oysterun self-hosted enable: ${msg}\n`);
      return 2;
    }
    if (probe.ok) {
      const reply = await requestLocalHostJson({
        baseUrl: probe.baseUrl,
        path: "/dev/self-hosted",
        method: "PUT",
        body: { self_hosted_enabled: nextEnabled },
        configDir,
        fetchFn,
      });
      if (!reply.ok) {
        if (opts.json) stdout.write(`${JSON.stringify({ ok: false, ...reply.data }, null, 2)}\n`);
        else stderr.write(`oysterun self-hosted ${opts.sub}: ${reply.data?.error || `HTTP ${reply.status}`}\n`);
        return 1;
      }
      const { preferences: _unused, ...clean } = reply.data || {};
      outputResult({ ok: true, applied_live: true, ...clean }, { json: opts.json, stdout });
      return 0;
    }
    writeConfig({
      self_hosted_enabled: nextEnabled,
      self_hosted_dashboard_url: nextEnabled ? prev.dashboard_url : null,
    });
    outputResult(
      {
        ok: true,
        applied_live: false,
        self_hosted_enabled: nextEnabled,
        self_hosted_url: prev.dashboard_url,
        self_hosted_sites_url: prev.sites_url,
      },
      { json: opts.json, stdout }
    );
    return 0;
  }

  if (opts.sub === "clear") {
    if (!opts.confirm) {
      const msg = "Clearing self-hosted configuration requires --confirm.";
      if (opts.json) stdout.write(`${JSON.stringify({ ok: false, error: msg, error_code: "confirm_required" }, null, 2)}\n`);
      else stderr.write(`oysterun self-hosted clear: ${msg}\n`);
      return 2;
    }
    if (probe.ok) {
      const reply = await requestLocalHostJson({
        baseUrl: probe.baseUrl,
        path: "/dev/self-hosted",
        method: "DELETE",
        configDir,
        fetchFn,
      });
      if (!reply.ok) {
        if (opts.json) stdout.write(`${JSON.stringify({ ok: false, ...reply.data }, null, 2)}\n`);
        else stderr.write(`oysterun self-hosted clear: ${reply.data?.error || `HTTP ${reply.status}`}\n`);
        return 1;
      }
      const { preferences: _unused, ...clean } = reply.data || {};
      outputResult({ ok: true, applied_live: true, ...clean }, { json: opts.json, stdout });
      return 0;
    }
    writeConfig({
      self_hosted_enabled: false,
      self_hosted_url: null,
      self_hosted_sites_url: null,
      self_hosted_dashboard_url: null,
      self_hosted_agent_url_preference: "self_hosted",
      self_hosted_qr_target_preference: "self_hosted",
    });
    outputResult(
      { ok: true, applied_live: false, status: "cleared", self_hosted_enabled: false, self_hosted_url: null, self_hosted_sites_url: null },
      { json: opts.json, stdout }
    );
    return 0;
  }

  if (opts.sub === "test") {
    if (!probe.ok) {
      const errPayload = { ok: false, error: probe.message, error_code: probe.code };
      if (opts.json) stdout.write(`${JSON.stringify(errPayload, null, 2)}\n`);
      else stderr.write(`oysterun self-hosted test: ${probe.message}\n`);
      return 1;
    }
    const body = {};
    if (opts.url !== undefined) body.self_hosted_url = opts.url;
    if (opts.sitesUrl !== undefined) body.self_hosted_sites_url = opts.sitesUrl;
    const reply = await requestLocalHostJson({
      baseUrl: probe.baseUrl,
      path: "/dev/self-hosted/test",
      method: "POST",
      body,
      configDir,
      fetchFn,
      timeoutMs: 20_000,
    });
    outputResult(reply.data, { json: opts.json, stdout });
    return reply.ok && reply.data?.ok === true ? 0 : 1;
  }

  return 2;
}

async function defaultConfirmHttpPairing(targetUrl, { stdin = process.stdin, stdout = process.stdout } = {}) {
  stdout.write(
    `\nPair over HTTP?\n` +
      `This QR code points to ${targetUrl}, which uses unencrypted HTTP.\n` +
      `Someone on the network could steal your credentials or take over your session when you pair or sign in.\n`
  );
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await new Promise((resolveAnswer) => {
      rl.question("Continue anyway? [y/N] ", (line) =>
        resolveAnswer(String(line || "").trim().toLowerCase())
      );
    });
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

/**
 * P852 §2.1.1 (D2-B): Explicit `oysterun show-qr`.
 * Queries ONLY the live verified local Host (never auto-starts or reads offline DB).
 * Requires interactive TTY [y/N] confirmation for non-loopback http:// targets and
 * refuses non-TTY http:// QR generation.
 */
export async function runCliShowQr(
  argv = [],
  {
    fetchFn = globalThis.fetch,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    env = process.env,
    isInteractive = Boolean(stdin?.isTTY && stdout?.isTTY),
    confirmHttp = null,
    renderQr = null,
    configDir = getConfigDir(),
    port: portOverride = null,
  } = {}
) {
  const effectiveRenderQr =
    renderQr ||
    ((text) =>
      writeTerminalQr(text, {
        stdout,
        env,
        reservedRows: 2,
        fallbackAction: "re-run 'oysterun show-qr' after resizing or open Host Preferences in your browser",
      }));
  if (argv.some(isHelpArg)) {
    const { SHOW_QR_USAGE } = await import("./setup-cli-args.mjs");
    stdout.write(SHOW_QR_USAGE);
    return 0;
  }
  const jsonOutput = argv.includes("--json");
  const unknown = argv.filter((a) => a !== "--json");
  if (unknown.length > 0) {
    stderr.write(`oysterun show-qr: unknown argument: ${unknown[0]}\nRun 'oysterun show-qr --help' for usage.\n`);
    return 2;
  }

  const probe = await probeVerifiedLocalHost({
    ...(Number.isInteger(portOverride) && portOverride > 0 ? { port: portOverride } : {}),
    configDir,
    fetchFn,
  });
  if (!probe.ok) {
    if (jsonOutput) {
      stdout.write(`${JSON.stringify({ ok: false, error: probe.message, error_code: probe.code }, null, 2)}\n`);
    } else {
      stderr.write(`oysterun show-qr: ${probe.message}\n`);
    }
    return 1;
  }

  const health = probe.health;
  if (health.setup_required) {
    const msg = "Host setup is not complete yet. Finish setup before generating a Pairing QR.";
    if (jsonOutput) stdout.write(`${JSON.stringify({ ok: false, error: msg, error_code: "setup_required" }, null, 2)}\n`);
    else stderr.write(`oysterun show-qr: ${msg}\n`);
    return 1;
  }

  const targetUrl = typeof health.pairing_qr_target_url === "string" ? health.pairing_qr_target_url.trim() : "";
  if (!health.pairing_qr_available || !targetUrl) {
    const msg =
      "No phone-reachable Pairing QR target is available right now. Enable Managed Tunnel ('oysterun bind') or configure Self-Hosted Access ('oysterun self-hosted set --url <url>') first.";
    if (jsonOutput) stdout.write(`${JSON.stringify({ ok: false, error: msg, error_code: "pairing_qr_unavailable" }, null, 2)}\n`);
    else stderr.write(`oysterun show-qr: ${msg}\n`);
    return 1;
  }

  // Non-loopback HTTP confirmation (D2-B: default NO; refuse in non-TTY / non-interactive mode).
  if (isNonLoopbackHttpUrl(targetUrl)) {
    if (!isInteractive && !confirmHttp) {
      const msg =
        `Refusing to generate a Pairing QR for unencrypted non-loopback HTTP target (${targetUrl}) without an interactive terminal confirmation. ` +
        `Use an https:// domain or re-run 'oysterun show-qr' from an interactive TTY to confirm [y/N].`;
      if (jsonOutput) stdout.write(`${JSON.stringify({ ok: false, error: msg, error_code: "http_confirmation_required_tty" }, null, 2)}\n`);
      else stderr.write(`oysterun show-qr: ${msg}\n`);
      return 1;
    }
    const agreed = confirmHttp
      ? await confirmHttp(targetUrl)
      : await defaultConfirmHttpPairing(targetUrl, { stdin, stdout });
    if (!agreed) {
      const msg = "Cancelled: no Pairing QR code was generated for unencrypted HTTP.";
      if (jsonOutput) stdout.write(`${JSON.stringify({ ok: false, error: msg, error_code: "http_pairing_cancelled" }, null, 2)}\n`);
      else stdout.write(`${msg}\n`);
      return 1;
    }
    // Re-check live target after confirmation in case the target URL changed while waiting.
    const recheck = await probeVerifiedLocalHost({ port: probe.port, configDir, fetchFn });
    if (!recheck.ok || recheck.health?.pairing_qr_target_url !== targetUrl) {
      const msg = "Pairing target changed during confirmation. Re-run 'oysterun show-qr' to confirm the new target.";
      if (jsonOutput) stdout.write(`${JSON.stringify({ ok: false, error: msg, error_code: "pairing_target_changed" }, null, 2)}\n`);
      else stderr.write(`oysterun show-qr: ${msg}\n`);
      return 1;
    }
  }

  const qrReply = await requestLocalHostJson({
    baseUrl: probe.baseUrl,
    path: "/auth/pairing-qr",
    method: "POST",
    body: {},
    configDir,
    fetchFn,
  });
  if (!qrReply.ok || !qrReply.data?.qr_payload_compact_text) {
    const msg = qrReply.data?.error || `Host refused Pairing QR generation (HTTP ${qrReply.status}).`;
    if (jsonOutput) stdout.write(`${JSON.stringify({ ok: false, error: msg }, null, 2)}\n`);
    else stderr.write(`oysterun show-qr: ${msg}\n`);
    return 1;
  }

  if (jsonOutput) {
    stdout.write(`${JSON.stringify({ ok: true, ...qrReply.data }, null, 2)}\n`);
    return 0;
  }
  stdout.write(`\nOysterun Device Pairing QR (${qrReply.data.host_url})\n`);
  stdout.write(`Single-use · Expires at ${qrReply.data.expires_at}\n`);
  stdout.write(`Scan inside the Oysterun mobile app to pair this Host.\n\n`);
  effectiveRenderQr(qrReply.data.qr_payload_compact_text);
  return 0;
}
