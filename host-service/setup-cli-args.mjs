import { parseHostPort } from "./host-port-resolution.mjs";

// P337: `--help`/`-h` only prints usage, and an unknown or valueless argument
// is rejected before anything is read or written. bin/oysterun.mjs parses here
// first, so help never starts setup.mjs or onboard.mjs. A value is never
// `-h` or starts with `--`, so `--port -h` is a missing port plus help.

export const SETUP_USAGE = `Oysterun setup

Usage:
  oysterun setup [options]

Sets up this Host locally first (Host name, default project folder, Host
password, and optional daily telemetry), writes the Host config in
OYSTERUN_CONFIG_DIR (default ~/.oysterun), and installs/starts the Host
service. Remote access / phone pairing is optional and can be enabled during
setup or anytime later from Host Preferences. Without a terminal it runs
unattended and stops cleanly at Local only.

Options:
  --port <port>                     Local Host port
  --display-name <name>             Host display name
  --dashboard-password <password>   Host password (also --host-password)
  --default-browse-root <dir>       Default Browse Root
  --backend-url <url>               Cloud backend URL
  --setup-input-file <path>         Unattended answers file (absolute path)
  --service-stack <stack>           Service stack (default production)
  --local-only                      Complete Local only without Cloud pairing
  --enable-cloud                    Register with Oysterun Managed Tunnel now
  --non-interactive                 Accept defaults without prompting
  --no-start-service                Install the service without starting it
  --defer-service-activation        Install without activating the service
  --forget-deprovisioned-identity   Forget a deprovisioned Cloud identity
  --help, -h                        Print this usage only; nothing runs

Unknown arguments and options without a value are rejected.
`;

export const SHOW_QR_USAGE = `Oysterun show-qr

Usage:
  oysterun show-qr

Prints a fresh Host login QR for a Host with Remote Access enabled (bound to a
verified Apple or Google account; config in OYSTERUN_CONFIG_DIR, default
~/.oysterun). Local-only Hosts have no remote login QR until Remote Access is
enabled with 'oysterun bind', in /app/setup?step=phone, or in Host Preferences.
  --help, -h   Print this usage only; nothing runs
`;

export const BIND_USAGE = `Oysterun bind

Usage:
  oysterun bind

Enables Remote Access on an initialized Local-only Host directly from a terminal
or SSH session without requiring localhost or ssh -L port forwarding. Prints a
10-minute single-use Phone App Binding QR and a clickable Cloud login link, then
activates Managed Tunnel dynamically on the running Host (same process, no restart).
  --help, -h   Print this usage only; nothing runs
`;

export const ONBOARD_USAGE = `Oysterun onboard

Usage:
  oysterun onboard [--package-changed] [--channel latest|beta|exact:<version>]
                   [--setup-input-file <path>] [--update-required | --repair-required]

Completes Setup and starts or updates the Host service after an install.
  --help, -h   Print this usage only; nothing runs
`;

const RETIRED_SETUP_FLAGS = Object.freeze({
  "--local": "setup is Local-first by default; use --local-only to stay Local only",
  "--enable-cloud-direct": "remote access uses Oysterun Managed Tunnel (enable via Host Preferences or --enable-cloud)",
  "--direct-host-url": "remote access uses Oysterun Managed Tunnel (local access uses http://localhost:<port>)",
  "--public-base-url": "remote access uses Oysterun Managed Tunnel (local access uses http://localhost:<port>)",
  "--ngrok-domain": "remote access uses Oysterun Managed Tunnel (enable via Host Preferences or --enable-cloud)",
  "--dashboard-user": "the Host uses a password only",
});

const SETUP_FLAGS = Object.freeze({
  "--enable-cloud": { enableCloud: true, explicitEnableCloud: true },
  "--local-only": { localOnly: true },
  "--show-qr": { showQr: true },
  "--if-remote-ready": { ifRemoteReady: true },
  "--non-interactive": { nonInteractive: true },
  "--reset": { reset: true },
  "--forget-deprovisioned-identity": { forgetDeprovisionedIdentity: true },
  "--release-setup": { releaseSetup: true, installService: true },
  "--install-service": { installService: true },
  "--start-service": { startService: true, installService: true },
  "--no-start-service": { noStartService: true, installService: true },
  "--defer-service-activation": { deferServiceActivation: true, installService: true },
});

const SETUP_VALUES = Object.freeze({
  "--setup-input-file": ["setupInputFile", "--setup-input-file requires an absolute path"],
  "--backend-url": ["backendUrl", "--backend-url requires a URL"],
  "--display-name": ["displayName", "--display-name requires a name"],
  "--default-browse-root": ["defaultBrowseRoot", "--default-browse-root requires a directory"],
  "--dashboard-password": ["dashboardPassword", "--dashboard-password requires a value"],
  "--host-password": ["hostPassword", "--host-password requires a value"],
  "--port": ["port", "--port requires a port number"],
  "--service-stack": ["serviceStack", "--service-stack requires a stack name"],
});

function isHelp(arg) {
  return arg === "--help" || arg === "-h";
}

function hasValue(args, index) {
  return Boolean(args[index + 1]) && !args[index + 1].startsWith("--") && args[index + 1] !== "-h";
}

// Returns { help: true, showQr } or the setup options; throws on the first invalid
// argument when no help was requested.
export function parseSetupArgs(args) {
  const opts = {};
  let help = false;
  let error = null;
  const reject = (message) => { error ||= new Error(message); };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (isHelp(arg)) help = true;
    else if (RETIRED_SETUP_FLAGS[arg]) reject(`${arg} was removed: ${RETIRED_SETUP_FLAGS[arg]}`);
    else if (SETUP_FLAGS[arg]) Object.assign(opts, SETUP_FLAGS[arg]);
    else if (SETUP_VALUES[arg]) {
      const [key, missing] = SETUP_VALUES[arg];
      if (!hasValue(args, i)) { reject(missing); continue; }
      const value = args[++i];
      if (key === "port") {
        opts.port = parseHostPort(value);
        if (opts.port === null) reject(`Invalid port: ${value}`);
      } else opts[key] = value;
    } else reject(`unknown setup argument: ${arg}`);
  }
  if (help) return { help: true, showQr: opts.showQr === true };
  if (error) throw error;
  if (opts.setupInputFile && !opts.releaseSetup) throw new Error("--setup-input-file is for release onboarding; use onboard --setup-input-file PATH");
  // P848: Local-first by default; --enable-cloud opts into immediate Managed Tunnel registration.
  if (opts.localOnly) {
    opts.enableCloud = false;
    opts.explicitEnableCloud = false;
  } else if (opts.explicitEnableCloud === true) {
    opts.enableCloud = true;
  } else {
    opts.enableCloud = false;
  }
  return opts;
}

export function parseOnboardArgs(argv) {
  const options = {
    packageChanged: false,
    updateRequired: false,
    repairRequired: false,
    channel: "latest",
  };
  let help = false;
  let error = null;
  const reject = (message) => { error ||= new Error(message); };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (isHelp(arg)) help = true;
    else if (arg === "--package-changed") options.packageChanged = true;
    else if (arg === "--update-required") options.updateRequired = true;
    else if (arg === "--repair-required") options.repairRequired = true;
    else if (arg === "--setup-input-file") {
      if (!hasValue(argv, index)) reject("--setup-input-file requires an absolute path");
      else options.setupInputFile = argv[++index];
    }
    else if (arg === "--channel") options.channel = hasValue(argv, index) ? argv[++index] : "";
    else reject(`unknown onboard argument: ${arg}`);
  }
  if (help) return { help: true };
  if (error) throw error;
  if (
    !new Set(["latest", "beta"]).has(options.channel) &&
    !/^exact:[0-9A-Za-z.+-]+$/.test(options.channel)
  ) {
    throw new Error("--channel must be latest, beta, or exact:<version>");
  }
  if (options.updateRequired && options.repairRequired) {
    throw new Error("--update-required and --repair-required cannot be combined");
  }
  return options;
}

export function parseBindArgs(argv = []) {
  let help = false;
  let error = null;
  for (const arg of argv) {
    if (isHelp(arg)) help = true;
    else error ||= new Error(`unknown bind argument: ${arg}`);
  }
  if (help) return { help: true };
  if (error) throw error;
  return { help: false };
}
