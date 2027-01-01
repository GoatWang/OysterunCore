/**
 * A6 (UAT-15) & P851 A010 (2A): Zero-localhost remote SSH/CLI account binding
 * and single-scan local device enrollment via the running local Host.
 *
 * Shared by `oysterun bind` (bin/oysterun.mjs) and interactive `oysterun setup`
 * (host-service/setup.mjs when Host is confirmed ready and user answers `y`).
 *
 * Strictly NEVER runs during Local-only / `n` / `--non-interactive` /
 * `--setup-input-file` / `--local-only` / `--no-start-service` flows, and NEVER
 * bypasses the local Host with a Cloud-only fallback (P851 A010 2A).
 */

import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { encodeQrWirePayload } from "./qr-wire.mjs";
import { planTerminalQrRender } from "./terminal-qr.mjs";
import {
  getConfigDir,
  readCloudIdentity,
  readConfig,
} from "./config.mjs";
import { DEFAULT_USER_HOST_PORT } from "./host-port-resolution.mjs";
import {
  LOCAL_SERVICE_CONTROL_HEADER,
  readLocalServiceControlToken,
} from "./service-control-token.mjs";

export const OYSTERUN_APP_DOWNLOAD_URL = "https://oysterun.com/download";
const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_TUNNEL_READY_GRACE_MS = 60_000;
const DEFAULT_HOST_START_TIMEOUT_MS = 20_000;
const HEALTH_PROBE_TIMEOUT_MS = 2000;
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(__dirname);
const RELEASE_SERVICE_SCRIPT = join(
  REPO_ROOT,
  "tool_scripts",
  "oysterun_release_service.sh"
);

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolvePollIntervalMs(explicitMs) {
  if (Number.isFinite(explicitMs) && explicitMs >= 50) return explicitMs;
  const fromEnv = Number(process.env.OYSTERUN_CLI_BIND_POLL_INTERVAL_MS);
  if (Number.isFinite(fromEnv) && fromEnv >= 50 && fromEnv <= 10_000) {
    return fromEnv;
  }
  return DEFAULT_POLL_INTERVAL_MS;
}

function parseUtcTimestampMs(raw, fallbackMs) {
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(trimmed);
    const parsed = Date.parse(hasTz ? trimmed : `${trimmed}Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function delayMs(ms, abortSignal = null) {
  return new Promise((resolveDelay) => {
    if (abortSignal?.aborted) {
      resolveDelay();
      return;
    }
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolveDelay();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolveDelay();
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function defaultPromptYesNoDefaultYes(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolveAnswer) => {
      rl.question(`  ${question} [Y/n] `, (line) =>
        resolveAnswer(String(line || "").trim().toLowerCase())
      );
    });
    return !(answer === "n" || answer === "no");
  } finally {
    rl.close();
  }
}

function renderTerminalQrWithPrint(
  text,
  { print, stdout, env, reservedRows = 2, fallbackAction }
) {
  const plan = planTerminalQrRender(text, {
    stdout,
    env,
    reservedRows,
    fallbackAction,
  });
  if (plan.rendered) {
    print(plan.output.replace(/\n$/, ""));
  } else if (plan.guidance) {
    print(`  ${plan.guidance}`);
  }
  return plan;
}

function inferServiceStack(configDir) {
  if (process.env.OYSTERUN_RELEASE_STACK) return process.env.OYSTERUN_RELEASE_STACK;
  if (process.env.OYSTERUN_STACK) return process.env.OYSTERUN_STACK;
  const resolved = resolve(configDir || getConfigDir());
  if (
    basename(resolved) === "host" &&
    basename(dirname(dirname(resolved))) === ".oysterun-stacks"
  ) {
    return basename(dirname(resolved));
  }
  return "production";
}

function defaultStartLocalHost({ configDir }) {
  const stack = inferServiceStack(configDir);
  const serviceEnv = {
    ...process.env,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_RELEASE_STACK: stack,
    OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath,
  };
  try {
    execFileSync(RELEASE_SERVICE_SCRIPT, ["start"], {
      cwd: REPO_ROOT,
      env: serviceEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { started: true };
  } catch (startErr) {
    const startMsg =
      String(startErr?.stderr || startErr?.stdout || startErr?.message || "").trim();
    if (/not installed|not loaded|plist|unit|no such file/i.test(startMsg)) {
      execFileSync(RELEASE_SERVICE_SCRIPT, ["install"], {
        cwd: REPO_ROOT,
        env: serviceEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { started: true };
    }
    throw new Error(
      startMsg || "Failed to start the configured local Oysterun Host service."
    );
  }
}

function inspectConnectionRefusedTree(err, depth = 0, ancestors = new Set()) {
  if (!err || typeof err !== "object" || depth > 8 || ancestors.has(err)) {
    return { valid: false, sawRefused: false };
  }
  ancestors.add(err);
  try {
    let sawRefused = false;
    if ("code" in err && err.code !== undefined) {
      if (typeof err.code !== "string") {
        return { valid: false, sawRefused: false };
      }
      const ownCode = err.code.trim().toUpperCase();
      if (!ownCode || ownCode !== "ECONNREFUSED") {
        return { valid: false, sawRefused: false };
      }
      sawRefused = true;
    }

    if ("errors" in err && err.errors !== undefined) {
      if (!Array.isArray(err.errors) || err.errors.length === 0) {
        return { valid: false, sawRefused: false };
      }
      for (const inner of err.errors) {
        const innerRes = inspectConnectionRefusedTree(inner, depth + 1, ancestors);
        if (!innerRes.valid || !innerRes.sawRefused) {
          return { valid: false, sawRefused: false };
        }
        sawRefused = true;
      }
    }

    if (err.cause !== undefined && err.cause !== null) {
      if (typeof err.cause !== "object") {
        return { valid: false, sawRefused: false };
      }
      const causeRes = inspectConnectionRefusedTree(err.cause, depth + 1, ancestors);
      if (!causeRes.valid) {
        return { valid: false, sawRefused: false };
      }
      if (causeRes.sawRefused) {
        sawRefused = true;
      }
    }

    return { valid: true, sawRefused };
  } finally {
    ancestors.delete(err);
  }
}

function isConfirmedConnectionRefusedError(err) {
  const res = inspectConnectionRefusedTree(err, 0, new Set());
  return res.valid && res.sawRefused;
}

function extractStructuredErrorCode(err, depth = 0) {
  if (!err || typeof err !== "object" || depth > 5) return "";
  const ownCode = typeof err.code === "string" ? err.code.trim().toUpperCase() : "";
  if (ownCode) return ownCode;
  if (err.cause && typeof err.cause === "object") {
    return extractStructuredErrorCode(err.cause, depth + 1);
  }
  return "";
}

export async function probeLocalHostHealth(
  port,
  fetchFn = globalThis.fetch,
  { expectedLocalHostId = null, expectedDeviceId = null } = {}
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS);
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/health`, {
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => null);
    if (res.status === 202 || payload?.restarting === true || payload?.status === "restarting") {
      return {
        state: "restarting",
        httpStatus: res.status,
        error: `Local Oysterun Host on port ${port} is currently restarting. Wait for restart to finish and retry.`,
      };
    }
    if (res.status !== 200 || !payload || typeof payload !== "object") {
      return {
        state: "port_conflict",
        httpStatus: res.status,
        error: `Port ${port} responded with HTTP ${res.status} and is not a ready Oysterun Host.`,
      };
    }
    if (
      typeof payload.status !== "string" &&
      typeof payload.host_local_ready !== "boolean" &&
      typeof payload.ready !== "boolean"
    ) {
      return {
        state: "port_conflict",
        httpStatus: res.status,
        error: `Port ${port} is occupied by a non-Oysterun service.`,
      };
    }
    const reportedLocalHostId = normalizeString(payload.local_host_id);
    const reportedDeviceId = normalizeString(payload.device_id);
    if (expectedLocalHostId) {
      if (!reportedLocalHostId) {
        return {
          state: "identity_missing",
          payload,
          error: `Port ${port} responded on /health without local_host_id identity (expected ${expectedLocalHostId}).`,
        };
      }
      if (reportedLocalHostId !== expectedLocalHostId) {
        return {
          state: "identity_mismatch",
          payload,
          error: `Port ${port} is running a different Oysterun Host (${reportedLocalHostId} != ${expectedLocalHostId}).`,
        };
      }
    }
    if (expectedDeviceId) {
      if (!reportedDeviceId) {
        return {
          state: "identity_missing",
          payload,
          error: `Port ${port} responded on /health without device_id identity (expected ${expectedDeviceId}).`,
        };
      }
      if (reportedDeviceId !== expectedDeviceId) {
        return {
          state: "identity_mismatch",
          payload,
          error: `Port ${port} is running a different Cloud-registered Host (${reportedDeviceId} != ${expectedDeviceId}).`,
        };
      }
    }
    if (!expectedLocalHostId && !expectedDeviceId && !reportedLocalHostId && !reportedDeviceId) {
      return {
        state: "identity_missing",
        payload,
        error: `Port ${port} responded on /health without verifiable Oysterun Host identity.`,
      };
    }
    // P851 fix-r3: require positive readiness on HTTP 200 (reject status="starting",
    // status="degraded", host_local_ready=false, or any status lacking affirmative ready proof).
    const statusLower = normalizeString(payload.status)?.toLowerCase() || "";
    const statusAffirmsReady = statusLower === "ok" || statusLower === "ready";
    const flagAffirmsReady = payload.host_local_ready === true || payload.ready === true;
    const explicitlyNotReady =
      payload.host_local_ready === false ||
      payload.ready === false ||
      (Boolean(statusLower) && !statusAffirmsReady);
    if (explicitlyNotReady || (!flagAffirmsReady && !statusAffirmsReady)) {
      return {
        state: "not_ready",
        payload,
        error: `Local Oysterun Host on port ${port} is not ready yet (status=${payload.status || "not_ready"}).`,
      };
    }
    return { state: "ready", payload };
  } catch (err) {
    const code = extractStructuredErrorCode(err);
    const msg = String(err?.message || "");
    if (err?.name === "AbortError" || code === "ABORT_ERR" || code === "ETIMEDOUT") {
      return {
        state: "probe_timeout",
        error: `Timed out probing local Oysterun Host on port ${port}; refusing to guess whether the Host is stopped.`,
      };
    }
    if (code === "ECONNRESET") {
      return {
        state: "probe_uncertain",
        error: `Connection was reset while probing local Oysterun Host on port ${port}; Host state is uncertain.`,
      };
    }
    if (isConfirmedConnectionRefusedError(err)) {
      return { state: "stopped", error: msg || "ECONNREFUSED" };
    }
    return {
      state: "probe_uncertain",
      error: `Could not confirm whether local Oysterun Host on port ${port} is stopped (${code || msg || "probe error"}).`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function readServiceControlTokenSafe(configDir) {
  try {
    return normalizeString(readLocalServiceControlToken({ configDir })?.token);
  } catch {
    return null;
  }
}

function formatSessionsUrl(baseUrl) {
  const clean = normalizeString(baseUrl);
  if (!clean) return null;
  return `${clean.replace(/\/+$/, "")}/app/sessions`;
}

function printBindingInstructions({
  qrPayload,
  loginUrl,
  port,
  print,
  printQr,
  stdout,
  env,
}) {
  const localSetupUrl = `http://localhost:${port}/app/setup`;
  const undersizedFallback = `open ${localSetupUrl} on this computer or re-run 'oysterun bind' after resizing`;

  let qrWireText = null;
  let qrPlan = null;
  if (qrPayload) {
    qrWireText = encodeQrWirePayload(qrPayload, {
      allowMinimalCliFixture: true,
    });
    if (printQr) {
      qrPlan = { rendered: true, reason: "injected" };
    } else {
      qrPlan = planTerminalQrRender(qrWireText, {
        stdout,
        env,
        reservedRows: 2,
        fallbackAction: undersizedFallback,
      });
    }
  }

  print("\n  Enable Remote Access & Pair Phone (valid 10 minutes, single-use)");

  // P908 V3: When an interactive TTY cannot render the QR (too small, unknown size,
  // NO_COLOR, TERM=dumb), do NOT emit Option 2's login_url (which carries raw bind_code)
  // and do NOT reference a missing Option 2; emit only safe guidance.
  if (qrPayload && qrPlan && !qrPlan.rendered) {
    print(
      "  Waiting for account binding & Managed Tunnel activation (press Ctrl+C to leave; binding still completes in the background)..."
    );
    if (qrPlan.guidance) {
      print(`  ${qrPlan.guidance}`);
    }
    return { qrWireText, qrPlan };
  }

  if (loginUrl) {
    print(
      "\n  Option 2 — Open in any browser (binds Cloud account only; does not pre-authorize phone or browser login):"
    );
    print(`  ${loginUrl}\n`);
  }
  print(
    "  Waiting for account binding & Managed Tunnel activation (press Ctrl+C to leave; binding still completes in the background)..."
  );
  if (!qrPayload) {
    return { qrWireText: null, qrPlan: null };
  }
  print("\n  Option 1 — Scan with the Oysterun Phone App:");
  print("  (Binds your account AND pairs this phone's hardware key in one scan)");
  if (printQr) {
    printQr(qrWireText);
    return { qrWireText, qrPlan };
  }
  print(qrPlan.output.replace(/\n$/, ""));
  return { qrWireText, qrPlan };
}

export async function runCliAccountBind({
  port = null,
  configDir = getConfigDir(),
  promptYesNoDefaultYes = defaultPromptYesNoDefaultYes,
  stdout = process.stdout,
  stderr = process.stderr,
  env = process.env,
  print = null,
  printError = null,
  printQr = null,
  fetchFn = globalThis.fetch,
  pollIntervalMs = null,
  tunnelReadyGraceMs = DEFAULT_TUNNEL_READY_GRACE_MS,
  skipAppDownloadPrompt = false,
  autoStartStoppedHost = true,
  startHostFn = defaultStartLocalHost,
  startHostTimeoutMs = DEFAULT_HOST_START_TIMEOUT_MS,
} = {}) {
  const emitPrint = print || ((line) => stdout.write(`${line}\n`));
  const emitError = printError || ((line) => stderr.write(`${line}\n`));
  const intervalMs = resolvePollIntervalMs(pollIntervalMs);
  const config = readConfig();
  const cloudIdentity = readCloudIdentity();
  const expectedLocalHostId = normalizeString(config.local_host_id);
  const expectedDeviceId = normalizeString(
    cloudIdentity?.device_id || config.device_id
  );
  const resolvedPort =
    Number(port) ||
    Number(process.env.OYSTERUN_PORT) ||
    Number(config.port) ||
    DEFAULT_USER_HOST_PORT;

  emitPrint(`\n  Download Oysterun App: ${OYSTERUN_APP_DOWNLOAD_URL}`);
  if (!skipAppDownloadPrompt) {
    const hasApp = await promptYesNoDefaultYes("Do you already have the Oysterun phone App?");
    if (!hasApp) {
      emitPrint("  Scan to download the Oysterun phone App:");
      if (printQr) {
        printQr(OYSTERUN_APP_DOWNLOAD_URL);
      } else {
        renderTerminalQrWithPrint(OYSTERUN_APP_DOWNLOAD_URL, {
          print: emitPrint,
          stdout,
          env,
          reservedRows: 3,
          fallbackAction: `open ${OYSTERUN_APP_DOWNLOAD_URL}`,
        });
      }
    }
  }

  const abortController = new AbortController();
  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    abortController.abort();
  };
  process.on("SIGINT", onSigint);
  let detachResizeListener = () => {};

  try {
    if (!expectedLocalHostId && !expectedDeviceId) {
      const message =
        "No configured local Oysterun Host identity was found. Run `oysterun setup` first before running `oysterun bind`.";
      emitError(`oysterun bind: ${message}`);
      return { ok: false, mode: "error", status: "host_not_configured", error: message };
    }

    let probe = await probeLocalHostHealth(resolvedPort, fetchFn, {
      expectedLocalHostId,
      expectedDeviceId,
    });
    let autoStarted = false;

    if (probe.state === "stopped") {
      if (!autoStartStoppedHost) {
        const message =
          "Local Oysterun Host is not running. Start the Host first, then run `oysterun bind` so pairing includes local device enrollment.";
        emitError(`oysterun bind: ${message}`);
        return { ok: false, mode: "error", status: "host_not_running", error: message };
      }

      emitPrint(
        `  Oysterun Host is stopped on port ${resolvedPort}; starting the configured Host before generating the pairing QR...`
      );
      try {
        await startHostFn({ port: resolvedPort, configDir, config });
        autoStarted = true;
      } catch (startErr) {
        const message = `Could not start configured local Oysterun Host: ${startErr?.message || String(startErr)}`;
        emitError(`oysterun bind: ${message}`);
        return { ok: false, mode: "error", status: "host_start_failed", error: message };
      }

      const startDeadline = Date.now() + Math.max(500, Number(startHostTimeoutMs) || DEFAULT_HOST_START_TIMEOUT_MS);
      const startPollStepMs = Math.min(250, Math.max(40, Math.floor(intervalMs / 2)));
      while (!interrupted && Date.now() < startDeadline) {
        probe = await probeLocalHostHealth(resolvedPort, fetchFn, {
          expectedLocalHostId,
          expectedDeviceId,
        });
        if (probe.state === "ready" && readServiceControlTokenSafe(configDir)) {
          break;
        }
        if (
          probe.state === "identity_mismatch" ||
          probe.state === "identity_missing" ||
          probe.state === "port_conflict"
        ) {
          break;
        }
        await delayMs(startPollStepMs, abortController.signal);
      }
      if (interrupted) {
        return { ok: false, mode: "error", status: "interrupted", error: "Interrupted while starting Host." };
      }
    }

    if (probe.state !== "ready") {
      const message =
        probe.error ||
        `Local Oysterun Host on port ${resolvedPort} is not ready (state=${probe.state}).`;
      emitError(`oysterun bind: ${message}`);
      return { ok: false, mode: "error", status: probe.state, error: message };
    }

    const serviceToken = readServiceControlTokenSafe(configDir);
    if (!serviceToken) {
      const message =
        `Local Oysterun Host is running on port ${resolvedPort}, but its local service-control token is missing or unreadable in ${configDir}.`;
      emitError(`oysterun bind: ${message}`);
      return { ok: false, mode: "error", status: "missing_service_token", error: message };
    }

    const startRes = await fetchFn(
      `http://127.0.0.1:${resolvedPort}/setup/phone-pair/start`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [LOCAL_SERVICE_CONTROL_HEADER]: serviceToken,
        },
        body: JSON.stringify({ client_kind: "cli" }),
      }
    );
    const startPayload = await startRes.json().catch(() => ({}));
    if (!startRes.ok) {
      const message =
        startPayload?.error ||
        `Local Host rejected account binding request (HTTP ${startRes.status}).`;
      emitError(`oysterun bind: ${message}`);
      return { ok: false, mode: "daemon", status: "error", error: message };
    }

    const bindCode = normalizeString(startPayload.bind_code);
    const loginUrl = normalizeString(startPayload.login_url);
    const qrPayload = startPayload.qr_payload || null;
    if (!bindCode || (!qrPayload && !loginUrl)) {
      const message = "Local Host did not return a valid binding QR or login link.";
      emitError(`oysterun bind: ${message}`);
      return { ok: false, mode: "daemon", status: "error", error: message };
    }

    const fallbackDeadlineMs =
      Date.now() + (Number(startPayload.expires_in_seconds) || 600) * 1000;
    const expiresAtMs = parseUtcTimestampMs(startPayload.expires_at, fallbackDeadlineMs);

    const { qrWireText, qrPlan } = printBindingInstructions({
      qrPayload,
      loginUrl,
      port: resolvedPort,
      print: emitPrint,
      printQr,
      stdout,
      env,
    });

    let boundNotified = false;
    let boundSeenAt = null;
    let lastPid = null;
    let qrRenderedOnResize = false;

    if (
      qrWireText &&
      !printQr &&
      qrPlan &&
      !qrPlan.rendered &&
      (qrPlan.reason === "too_small" || qrPlan.reason === "unknown_size") &&
      stdout?.isTTY &&
      typeof stdout.on === "function"
    ) {
      const onResize = () => {
        if (interrupted || boundNotified || qrRenderedOnResize || Date.now() >= expiresAtMs) {
          if (Date.now() >= expiresAtMs) {
            detachResizeListener();
          }
          return;
        }
        const retryPlan = planTerminalQrRender(qrWireText, {
          stdout,
          env,
          reservedRows: 2,
          fallbackAction: `open http://localhost:${resolvedPort}/app/setup on this computer or re-run 'oysterun bind' after resizing`,
        });
        if (!retryPlan.rendered) return;
        qrRenderedOnResize = true;
        detachResizeListener();
        emitPrint("\n  Option 1 — Scan with the Oysterun Phone App:");
        emitPrint("  (Binds your account AND pairs this phone's hardware key in one scan)");
        emitPrint(retryPlan.output.replace(/\n$/, ""));
      };
      stdout.on("resize", onResize);
      detachResizeListener = () => {
        if (typeof stdout.off === "function") {
          stdout.off("resize", onResize);
        } else if (typeof stdout.removeListener === "function") {
          stdout.removeListener("resize", onResize);
        }
        detachResizeListener = () => {};
      };
    }

    while (!interrupted) {
      await delayMs(intervalMs, abortController.signal);
      if (interrupted) break;

      let statusPayload = null;
      try {
        const statusRes = await fetchFn(
          `http://127.0.0.1:${resolvedPort}/setup/phone-pair/status?bind_code=${encodeURIComponent(bindCode)}`,
          {
            method: "GET",
            headers: {
              [LOCAL_SERVICE_CONTROL_HEADER]: serviceToken,
            },
            signal: abortController.signal,
          }
        );
        if (statusRes.ok) {
          statusPayload = await statusRes.json().catch(() => null);
        }
      } catch {
        if (interrupted) break;
      }

      if (statusPayload) {
        if (Number.isInteger(statusPayload.pid)) lastPid = statusPayload.pid;
        if (statusPayload.status === "bound" && !boundNotified) {
          boundNotified = true;
          boundSeenAt = Date.now();
          detachResizeListener();
          emitPrint("  ✓ Account bound! Activating Managed Tunnel (no Host restart)...");
        }
        if (statusPayload.remote_ready === true) {
          detachResizeListener();
          const remoteUrl = normalizeString(statusPayload.remote_url);
          const remoteSessionsUrl = formatSessionsUrl(remoteUrl);
          emitPrint("\n  ✓ Remote Access is ready!");
          if (remoteSessionsUrl) {
            emitPrint(`  Remote URL: ${remoteSessionsUrl}`);
          }
          emitPrint("");
          return {
            ok: true,
            mode: "daemon",
            auto_started: autoStarted,
            status: "remote_ready",
            bind_code: bindCode,
            login_url: loginUrl,
            qr_payload: qrPayload,
            remote_url: remoteUrl,
            remote_sessions_url: remoteSessionsUrl,
            pid: lastPid,
          };
        }
        if (!boundNotified && statusPayload.status === "cancelled") {
          detachResizeListener();
          emitPrint("\n  Account binding was cancelled. Run `oysterun bind` to try again.\n");
          return {
            ok: false,
            mode: "daemon",
            auto_started: autoStarted,
            status: "cancelled",
            bind_code: bindCode,
          };
        }
        if (!boundNotified && statusPayload.status === "expired") {
          detachResizeListener();
          emitPrint(
            "\n  Binding QR/link expired before confirmation. Run `oysterun bind` to generate a new one.\n"
          );
          return {
            ok: false,
            mode: "daemon",
            auto_started: autoStarted,
            status: "expired",
            bind_code: bindCode,
          };
        }
      }

      if (boundNotified && boundSeenAt && Date.now() - boundSeenAt > tunnelReadyGraceMs) {
        detachResizeListener();
        emitPrint(
          "\n  ✓ Account bound! Managed Tunnel is still connecting in the background. Run `oysterun` or `oysterun service:logs` to check status.\n"
        );
        return {
          ok: true,
          mode: "daemon",
          auto_started: autoStarted,
          status: "bound_connecting",
          bind_code: bindCode,
          login_url: loginUrl,
          qr_payload: qrPayload,
          pid: lastPid,
        };
      }
      if (!boundNotified && Date.now() > expiresAtMs + 10_000) {
        detachResizeListener();
        emitPrint(
          "\n  Binding QR/link expired before confirmation. Run `oysterun bind` to generate a new one.\n"
        );
        return {
          ok: false,
          mode: "daemon",
          auto_started: autoStarted,
          status: "expired",
          bind_code: bindCode,
        };
      }
    }

    detachResizeListener();
    emitPrint(
      "\n  Stopped waiting in terminal. If you complete the link before it expires, the running Host will finish binding and enable Remote Access automatically.\n"
    );
    return {
      ok: true,
      mode: "daemon",
      auto_started: autoStarted,
      status: "interrupted",
      bind_code: bindCode,
    };
  } catch (err) {
    const message = err?.message || String(err);
    emitError(`oysterun bind: ${message}`);
    return { ok: false, mode: "error", status: "error", error: message };
  } finally {
    detachResizeListener();
    process.off("SIGINT", onSigint);
  }
}
