/**
 * A6 (UAT-15): Zero-localhost remote SSH/CLI account binding & dynamic tunnel activation.
 *
 * Shared by `oysterun bind` (bin/oysterun.mjs) and interactive `oysterun setup`
 * (host-service/setup.mjs when user explicitly answers `y` to remote phone pairing).
 *
 * Strictly NEVER runs during Local-only / `n` / `--non-interactive` /
 * `--setup-input-file` / `--local-only` flows.
 */

import { createInterface } from "node:readline";
import qrcode from "qrcode-terminal";
import { getConfigDir, readConfig, writeConfig } from "./config.mjs";
import {
  ensureLocalCloudDeviceRegistration,
  pollHostBindCodeStatus,
  startHostAccountBinding,
} from "./host-account-binding.mjs";
import { DEFAULT_USER_HOST_PORT } from "./host-port-resolution.mjs";
import {
  LOCAL_SERVICE_CONTROL_HEADER,
  readLocalServiceControlToken,
} from "./service-control-token.mjs";

export const OYSTERUN_APP_DOWNLOAD_URL = "https://oysterun.com/download";
const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_TUNNEL_READY_GRACE_MS = 60_000;
const HEALTH_PROBE_TIMEOUT_MS = 2000;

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
  return new Promise((resolve) => {
    if (abortSignal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function defaultPromptYesNoDefaultYes(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolve) => {
      rl.question(`  ${question} [Y/n] `, (line) => resolve(String(line || "").trim().toLowerCase()));
    });
    return !(answer === "n" || answer === "no");
  } finally {
    rl.close();
  }
}

function defaultRenderQr(text, print) {
  qrcode.generate(text, { small: true }, (rendered) => {
    print(rendered);
  });
}

async function probeLocalDaemon(port, fetchFn) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS);
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/health`, {
      signal: controller.signal,
    });
    return res.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function formatSessionsUrl(baseUrl) {
  const clean = normalizeString(baseUrl);
  if (!clean) return null;
  return `${clean.replace(/\/+$/, "")}/app/sessions`;
}

function printBindingInstructions({ qrPayload, loginUrl, print, printQr }) {
  print("\n  Enable Remote Access (valid 10 minutes, single-use)");
  if (qrPayload) {
    print("\n  Option 1 — Scan with the Oysterun Phone App:");
    printQr(JSON.stringify(qrPayload));
  }
  if (loginUrl) {
    print("  Option 2 — Open in any browser (no localhost or ssh -L needed):");
    print(`  ${loginUrl}\n`);
  }
}

export async function runCliAccountBind({
  port = null,
  configDir = getConfigDir(),
  promptYesNoDefaultYes = defaultPromptYesNoDefaultYes,
  print = (line) => console.log(line),
  printError = (line) => console.error(line),
  printQr = null,
  fetchFn = globalThis.fetch,
  pollIntervalMs = null,
  tunnelReadyGraceMs = DEFAULT_TUNNEL_READY_GRACE_MS,
  skipAppDownloadPrompt = false,
} = {}) {
  const renderQr = printQr || ((text) => defaultRenderQr(text, print));
  const intervalMs = resolvePollIntervalMs(pollIntervalMs);
  const config = readConfig();
  const resolvedPort =
    Number(port) ||
    Number(process.env.OYSTERUN_PORT) ||
    Number(config.port) ||
    DEFAULT_USER_HOST_PORT;

  print(`\n  Download Oysterun App: ${OYSTERUN_APP_DOWNLOAD_URL}`);
  if (!skipAppDownloadPrompt) {
    const hasApp = await promptYesNoDefaultYes("Do you already have the Oysterun phone App?");
    if (!hasApp) {
      print("  Scan to download the Oysterun phone App:");
      renderQr(OYSTERUN_APP_DOWNLOAD_URL);
    }
  }

  const abortController = new AbortController();
  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    abortController.abort();
  };
  process.on("SIGINT", onSigint);

  try {
    const daemonHealthy = await probeLocalDaemon(resolvedPort, fetchFn);
    let serviceToken = null;
    if (daemonHealthy) {
      try {
        serviceToken = readLocalServiceControlToken({ configDir }).token;
      } catch {
        serviceToken = null;
      }
    }

    if (daemonHealthy && serviceToken) {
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
        printError(`oysterun bind: ${message}`);
        return { ok: false, mode: "daemon", status: "error", error: message };
      }

      const bindCode = normalizeString(startPayload.bind_code);
      const loginUrl = normalizeString(startPayload.login_url);
      const qrPayload = startPayload.qr_payload || null;
      if (!bindCode || (!qrPayload && !loginUrl)) {
        const message = "Local Host did not return a valid binding QR or login link.";
        printError(`oysterun bind: ${message}`);
        return { ok: false, mode: "daemon", status: "error", error: message };
      }

      printBindingInstructions({ qrPayload, loginUrl, print, printQr: renderQr });
      print(
        "  Waiting for account binding & Managed Tunnel activation (press Ctrl+C to leave; binding still completes in the background)..."
      );

      const fallbackDeadlineMs =
        Date.now() + (Number(startPayload.expires_in_seconds) || 600) * 1000;
      const expiresAtMs = parseUtcTimestampMs(startPayload.expires_at, fallbackDeadlineMs);
      let boundNotified = false;
      let boundSeenAt = null;
      let lastPid = null;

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
            print("  ✓ Account bound! Activating Managed Tunnel (no Host restart)...");
          }
          if (statusPayload.remote_ready === true) {
            const remoteUrl = normalizeString(statusPayload.remote_url);
            const remoteSessionsUrl = formatSessionsUrl(remoteUrl);
            print("\n  ✓ Remote Access is ready!");
            if (remoteSessionsUrl) {
              print(`  Remote URL: ${remoteSessionsUrl}`);
            }
            print("");
            return {
              ok: true,
              mode: "daemon",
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
            print("\n  Account binding was cancelled. Run `oysterun bind` to try again.\n");
            return { ok: false, mode: "daemon", status: "cancelled", bind_code: bindCode };
          }
          if (!boundNotified && statusPayload.status === "expired") {
            print(
              "\n  Binding QR/link expired before confirmation. Run `oysterun bind` to generate a new one.\n"
            );
            return { ok: false, mode: "daemon", status: "expired", bind_code: bindCode };
          }
        }

        if (boundNotified && boundSeenAt && Date.now() - boundSeenAt > tunnelReadyGraceMs) {
          print(
            "\n  ✓ Account bound! Managed Tunnel is still connecting in the background. Run `oysterun` or `oysterun service:logs` to check status.\n"
          );
          return {
            ok: true,
            mode: "daemon",
            status: "bound_connecting",
            bind_code: bindCode,
            login_url: loginUrl,
            qr_payload: qrPayload,
            pid: lastPid,
          };
        }
        if (!boundNotified && Date.now() > expiresAtMs + 10_000) {
          print(
            "\n  Binding QR/link expired before confirmation. Run `oysterun bind` to generate a new one.\n"
          );
          return { ok: false, mode: "daemon", status: "expired", bind_code: bindCode };
        }
      }

      print(
        "\n  Stopped waiting in terminal. If you complete the link before it expires, the running Host will finish binding and enable Remote Access automatically.\n"
      );
      return { ok: true, mode: "daemon", status: "interrupted", bind_code: bindCode };
    }

    // Stopped-Host fallback (`--no-service` or Host not currently running):
    // Register minimal local Cloud identity on demand, bind directly with Cloud,
    // persist managed_tunnel_enabled=true, and instruct user to start the Host.
    await ensureLocalCloudDeviceRegistration({ config, fetchFn });
    const started = await startHostAccountBinding({
      clientKind: "cli",
      qrOnly: false,
      localUrl: null,
      fetchFn,
    });
    const bindCode = normalizeString(started.bind_code);
    const loginUrl = normalizeString(started.login_url);
    const qrPayload = started.qr_payload || null;

    printBindingInstructions({ qrPayload, loginUrl, print, printQr: renderQr });
    print("  Waiting for account binding confirmation (press Ctrl+C to cancel waiting)...");

    const fallbackDeadlineMs =
      Date.now() + (Number(started.expires_in_seconds) || 600) * 1000;
    const expiresAtMs = parseUtcTimestampMs(started.expires_at, fallbackDeadlineMs);

    while (!interrupted) {
      await delayMs(intervalMs, abortController.signal);
      if (interrupted) break;

      let polled = null;
      try {
        polled = await pollHostBindCodeStatus({ bindCode, fetchFn });
      } catch {
        if (interrupted) break;
      }

      if (polled) {
        if (polled.status === "bound" && polled.bound) {
          writeConfig({
            tunnel_provider: "frp",
            managed_tunnel_enabled: true,
            managed_tunnel_status: "pending",
          });
          print("\n  ✓ Account bound and Remote Access enabled in config!");
          print("  Start the Host to bring Managed Tunnel online:");
          print("    oysterun service:start   (or: oysterun start)\n");
          return {
            ok: true,
            mode: "stopped_fallback",
            status: "bound",
            bind_code: bindCode,
            login_url: loginUrl,
            qr_payload: qrPayload,
          };
        }
        if (polled.status === "cancelled") {
          print("\n  Account binding was cancelled. Run `oysterun bind` to try again.\n");
          return {
            ok: false,
            mode: "stopped_fallback",
            status: "cancelled",
            bind_code: bindCode,
          };
        }
        if (polled.status === "expired") {
          print(
            "\n  Binding QR/link expired before confirmation. Run `oysterun bind` to generate a new one.\n"
          );
          return {
            ok: false,
            mode: "stopped_fallback",
            status: "expired",
            bind_code: bindCode,
          };
        }
      }

      if (Date.now() > expiresAtMs + 10_000) {
        print(
          "\n  Binding QR/link expired before confirmation. Run `oysterun bind` to generate a new one.\n"
        );
        return {
          ok: false,
          mode: "stopped_fallback",
          status: "expired",
          bind_code: bindCode,
        };
      }
    }

    print(
      "\n  Stopped waiting in terminal. Run `oysterun bind` again when you are ready to enable Remote Access.\n"
    );
    return {
      ok: true,
      mode: "stopped_fallback",
      status: "interrupted",
      bind_code: bindCode,
    };
  } catch (err) {
    const message = err?.message || String(err);
    printError(`oysterun bind: ${message}`);
    return { ok: false, mode: "error", status: "error", error: message };
  } finally {
    process.off("SIGINT", onSigint);
  }
}
