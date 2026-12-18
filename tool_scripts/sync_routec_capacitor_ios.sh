#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

source "${SCRIPT_DIR}/oysterun_service_common.sh"

STACK_NAME=""
PHONE_HOST=""
EXPLICIT_ORIGIN=""
CAPACITOR_START_PATH="/app"
CAPACITOR_APP_ID=""
CAPACITOR_APP_NAME=""
ALLOW_LOCALHOST=0
RUNTIME_BOOTSTRAP=1
EMPTY_DEFAULT=0
# P598: the same sync drives the Android project (tool_scripts/sync_routec_capacitor_android.sh).
CAPACITOR_PLATFORM="ios"
CAPACITOR_BUNDLE_PARITY_VALIDATOR="${ROUTEC_WEB_CHAT_DIR}/scripts/check-routec-capacitor-bundle-parity.mjs"

require_runtime_bootstrap_bundle_marker() {
  local bundle_index="$1"
  local marker="$2"
  if ! grep -Fq "${marker}" "${bundle_index}"; then
    echo "[oysterun-capacitor] error: Capacitor runtime-bootstrap bundle verification failed." >&2
    echo "[oysterun-capacitor] error: missing marker in ${bundle_index}: ${marker}" >&2
    echo "[oysterun-capacitor] error: re-run sync with runtime bootstrap enabled before building/installing a phone bundle." >&2
    exit 1
  fi
}

reject_stale_runtime_bootstrap_bundle_marker() {
  local bundle_index="$1"
  local marker="$2"
  if grep -Fq "${marker}" "${bundle_index}"; then
    echo "[oysterun-capacitor] error: Capacitor runtime-bootstrap bundle verification failed." >&2
    echo "[oysterun-capacitor] error: stale marker found in ${bundle_index}: ${marker}" >&2
    echo "[oysterun-capacitor] error: the ${CAPACITOR_PLATFORM} public bundle contains an old bootstrap page." >&2
    exit 1
  fi
}

verify_runtime_bootstrap_public_bundle() {
  local public_dir="${ROUTEC_WEB_CHAT_DIR}/ios/App/App/public"
  if [[ "${CAPACITOR_PLATFORM}" == "android" ]]; then
    public_dir="${ROUTEC_WEB_CHAT_DIR}/android/app/src/main/assets/public"
  fi
  local bundle_index="${public_dir}/index.html"
  local bundle_config="${public_dir}/oysterun-capacitor-bootstrap-config.js"
  local bundle_navigation="${public_dir}/oysterun-capacitor-bootstrap-navigation.js"
  local bundle_jsqr="${public_dir}/jsQR.js"

  if [[ "${RUNTIME_BOOTSTRAP}" -ne 1 ]]; then
    echo "[oysterun-capacitor] warning: --host-app-direct generated a direct Host app bundle; do not use this for normal phone installs." >&2
    return
  fi

  for required_file in \
    "${bundle_index}" \
    "${bundle_config}" \
    "${bundle_navigation}" \
    "${bundle_jsqr}"; do
    if [[ ! -s "${required_file}" ]]; then
      echo "[oysterun-capacitor] error: Capacitor runtime-bootstrap bundle verification failed." >&2
      echo "[oysterun-capacitor] error: missing required ${CAPACITOR_PLATFORM} public bundle file: ${required_file}" >&2
      exit 1
    fi
  done

  require_runtime_bootstrap_bundle_marker "${bundle_index}" "Host URL or IP:port"
  require_runtime_bootstrap_bundle_marker "${bundle_index}" "Scan QR code"
  require_runtime_bootstrap_bundle_marker "${bundle_index}" "id=\"qr-scanner-view\""
  require_runtime_bootstrap_bundle_marker "${bundle_index}" "oysterun_app_handoff"
  require_runtime_bootstrap_bundle_marker "${bundle_index}" "COLD_START_PUSH_REPLAY_WINDOW_MS = 250"
  require_runtime_bootstrap_bundle_marker "${bundle_index}" "bootstrapNavigation.claim('push_route'"
  require_runtime_bootstrap_bundle_marker "${bundle_navigation}" "createNavigationCoordinator"
  reject_stale_runtime_bootstrap_bundle_marker "${bundle_index}" "Use Setup QR"
  reject_stale_runtime_bootstrap_bundle_marker "${bundle_index}" "Start Camera"
  reject_stale_runtime_bootstrap_bundle_marker "${bundle_index}" "id=\"qr-panel\""
}

usage() {
  cat <<'EOF'
Usage:
  tool_scripts/sync_routec_capacitor_ios.sh --empty-default [--app-id <bundle>] [--app-name <name>]
  tool_scripts/sync_routec_capacitor_ios.sh --stack <stack> [options]
  tool_scripts/sync_routec_capacitor_android.sh <same arguments>

Options:
  --platform <ios|android>
                        Native project to sync. Defaults to ios;
                        sync_routec_capacitor_android.sh passes android.
  --empty-default      Host-free production/App Store bootstrap. Incompatible
                        with stack, port, origin, phone-host and direct mode.
  --stack <stack>       Required Host stack name, for example beta or test4.
  --port <port>         Optional custom-stack Host port, required before a new
                        custom stack has a saved port.
  --phone-host <host>   Phone-reachable host name or IP. Writes
                        http://<host>:<stack-port> to public_base_url.
  --origin <origin>     Phone-reachable http(s) origin. Writes this exact origin
                        to public_base_url.
  --start-path <path>   Capacitor start path. Defaults to /app.
  --runtime-bootstrap   Use bundled Route C Capacitor bootstrap shell first,
                        then navigate to the selected Host /app after login.
                        This is the default.
  --host-app-direct     Directly open the selected Host /app with Capacitor
                        server.url. Use only for targeted web-login checks.
  --app-id <bundle>     Optional iOS bundle id / Android applicationId for this Capacitor sync,
                        for example com.example.oysteruncore.beta.
  --app-name <name>     Optional app display name for this Capacitor sync,
                        for example OysterunCoreBeta.
  --allow-localhost     Allow generated localhost/loopback URLs. Use only for
                        simulator checks, not real iPhone installs.
  -h, --help            Show this help.

Examples:
  tool_scripts/sync_routec_capacitor_ios.sh --stack beta --port 9903 --phone-host 192.168.0.188
  tool_scripts/sync_routec_capacitor_ios.sh --stack beta
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --platform)
      if [[ $# -lt 2 || ( "$2" != "ios" && "$2" != "android" ) ]]; then
        echo "[oysterun-capacitor] error: --platform requires ios or android" >&2
        exit 1
      fi
      CAPACITOR_PLATFORM="$2"
      shift 2
      ;;
    --stack|-stack|-s)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-capacitor] error: --stack requires a value" >&2
        exit 1
      fi
      STACK_NAME="$2"
      shift 2
      ;;
    --port|-port|-p)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-capacitor] error: --port requires a value" >&2
        exit 1
      fi
      HOST_PORT_OVERRIDE="$2"
      shift 2
      ;;
    --phone-host)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-capacitor] error: --phone-host requires a value" >&2
        exit 1
      fi
      PHONE_HOST="$2"
      shift 2
      ;;
    --origin)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-capacitor] error: --origin requires a value" >&2
        exit 1
      fi
      EXPLICIT_ORIGIN="$2"
      shift 2
      ;;
    --start-path)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-capacitor] error: --start-path requires a value" >&2
        exit 1
      fi
      CAPACITOR_START_PATH="$2"
      shift 2
      ;;
    --runtime-bootstrap)
      RUNTIME_BOOTSTRAP=1
      shift
      ;;
    --empty-default)
      EMPTY_DEFAULT=1
      shift
      ;;
    --host-app-direct)
      RUNTIME_BOOTSTRAP=0
      shift
      ;;
    --app-id)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-capacitor] error: --app-id requires a value" >&2
        exit 1
      fi
      CAPACITOR_APP_ID="$2"
      shift 2
      ;;
    --app-name)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-capacitor] error: --app-name requires a value" >&2
        exit 1
      fi
      CAPACITOR_APP_NAME="$2"
      shift 2
      ;;
    --allow-localhost)
      ALLOW_LOCALHOST=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[oysterun-capacitor] error: unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "${EMPTY_DEFAULT}" -eq 1 ]]; then
  if [[ -n "${STACK_NAME}${HOST_PORT_OVERRIDE}${PHONE_HOST}${EXPLICIT_ORIGIN}" || "${RUNTIME_BOOTSTRAP}" -ne 1 || "${ALLOW_LOCALHOST}" -eq 1 ]]; then
    echo "[oysterun-capacitor] error: --empty-default cannot select a Host or direct mode" >&2
    exit 1
  fi
elif [[ -n "${CAPACITOR_APP_ID}" ]] && [[ "$(printf '%s' "${CAPACITOR_APP_ID}" | tr '[:upper:]' '[:lower:]')" != *.dev ]]; then
  echo "[oysterun-capacitor] error: production Oysterun requires --empty-default" >&2
  exit 1
elif [[ -z "${STACK_NAME}" ]]; then
  echo "[oysterun-capacitor] error: --stack is required" >&2
  usage >&2
  exit 1
fi

if [[ -n "${PHONE_HOST}" && -n "${EXPLICIT_ORIGIN}" ]]; then
  echo "[oysterun-capacitor] error: use only one of --phone-host or --origin" >&2
  exit 1
fi

if [[ "${EMPTY_DEFAULT}" -ne 1 ]]; then
  configure_stack_runtime
  require_host_port_configured
  ensure_runtime_dirs
  sync_host_stack_port_config
fi

NODE_BIN="$(require_node_runtime "Capacitor sync")"
if [[ -z "${NODE_BIN}" ]]; then
  echo "[oysterun-capacitor] error: node is required but was not found in PATH" >&2
  exit 1
fi

if [[ -n "${PHONE_HOST}" ]]; then
  if [[ "${PHONE_HOST}" == *"://"* || "${PHONE_HOST}" == *"/"* ]]; then
    echo "[oysterun-capacitor] error: --phone-host must be a host name or IP without scheme/path; use --origin for full URLs" >&2
    exit 1
  fi
  EXPLICIT_ORIGIN="http://${PHONE_HOST}:${HOST_PORT}"
fi

if [[ -n "${EXPLICIT_ORIGIN}" ]]; then
  (
    cd "${ROOT_DIR}"
    OYSTERUN_CONFIG_DIR="${CONFIG_DIR}" \
    OYSTERUN_CAPACITOR_PUBLIC_BASE_URL="${EXPLICIT_ORIGIN}" \
      "${NODE_BIN}" --input-type=module <<'NODE'
import { normalizePublicBaseUrlInput, readConfig, writeConfig } from "./host-service/config.mjs";

const updates = {};
const publicBaseUrlInput = process.env.OYSTERUN_CAPACITOR_PUBLIC_BASE_URL || "";
if (publicBaseUrlInput.trim()) {
  const publicBaseUrl = normalizePublicBaseUrlInput(publicBaseUrlInput);
  if (!publicBaseUrl) {
    throw new Error("public_base_url must not be empty for phone sync");
  }
  updates.public_base_url = publicBaseUrl;
}

writeConfig(updates);
const saved = readConfig();
process.stdout.write(`${JSON.stringify({
  ok: true,
  public_base_url: saved.public_base_url,
})}\n`);
NODE
  )
fi

CAPACITOR_ENV=(
  env
  -u OYSTERUN_CONFIG_DIR
  -u OYSTERUN_STACK
  -u OYSTERUN_CAPACITOR_STACK
  -u OYSTERUN_CAPACITOR_HOST_ORIGIN
  -u OYSTERUN_CAPACITOR_HOST_CONFIG
  -u OYSTERUN_CAPACITOR_LOCAL_HOST
  -u OYSTERUN_STACKS_DIR
  -u OYSTERUN_RELEASE_STACK
  "OYSTERUN_CAPACITOR_APP_ID=${CAPACITOR_APP_ID}"
  "OYSTERUN_CAPACITOR_APP_NAME=${CAPACITOR_APP_NAME}"
  "OYSTERUN_CAPACITOR_START_PATH=${CAPACITOR_START_PATH}"
  "OYSTERUN_CAPACITOR_RUNTIME_BOOTSTRAP=${RUNTIME_BOOTSTRAP}"
)
if [[ "${EMPTY_DEFAULT}" -eq 1 ]]; then
  CAPACITOR_ENV+=("OYSTERUN_CAPACITOR_BOOTSTRAP_MODE=empty-default")
else
  CAPACITOR_ENV+=("OYSTERUN_CAPACITOR_BOOTSTRAP_MODE=development-host" "OYSTERUN_CAPACITOR_HOST_CONFIG=${CONFIG_PATH}")
fi

(
  cd "${ROUTEC_WEB_CHAT_DIR}"
  "${CAPACITOR_ENV[@]}" npm run cap:config:ios
)

CAPACITOR_PROOF="$(
  cd "${ROUTEC_WEB_CHAT_DIR}"
  "${NODE_BIN}" --input-type=module <<'NODE'
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("capacitor.config.json", "utf8"));
const serverUrl = typeof config.server?.url === "string" ? config.server.url : "";
const url = serverUrl ? new URL(serverUrl) : null;
process.stdout.write(JSON.stringify({
  appId: config.appId,
  appName: config.appName,
  webDir: config.webDir,
  runtimeBootstrap: config.webDir === "capacitor-bootstrap" && !serverUrl,
  serverUrl,
  serverHost: url ? url.hostname : "",
  serverProtocol: url ? url.protocol : "",
  allowNavigation: config.server.allowNavigation,
}));
NODE
)"

SERVER_HOST="$(
  CAPACITOR_PROOF="${CAPACITOR_PROOF}" "${NODE_BIN}" --input-type=module <<'NODE'
const proof = JSON.parse(process.env.CAPACITOR_PROOF);
process.stdout.write(proof.serverHost);
NODE
)"

GENERATED_RUNTIME_BOOTSTRAP="$(
  CAPACITOR_PROOF="${CAPACITOR_PROOF}" "${NODE_BIN}" --input-type=module <<'NODE'
const proof = JSON.parse(process.env.CAPACITOR_PROOF);
process.stdout.write(proof.runtimeBootstrap ? "1" : "0");
NODE
)"

if [[ "${RUNTIME_BOOTSTRAP}" -eq 1 && "${GENERATED_RUNTIME_BOOTSTRAP}" -ne 1 ]]; then
  echo "[oysterun-capacitor] error: runtime bootstrap was requested but generated Capacitor config is not runtime-bootstrap." >&2
  echo "[oysterun-capacitor] error: expected webDir=capacitor-bootstrap with no server.url." >&2
  exit 1
fi

if [[ "${RUNTIME_BOOTSTRAP}" -ne 1 && "${GENERATED_RUNTIME_BOOTSTRAP}" -eq 1 ]]; then
  echo "[oysterun-capacitor] error: --host-app-direct was requested but generated Capacitor config is runtime-bootstrap." >&2
  echo "[oysterun-capacitor] error: expected webDir=dist with server.url." >&2
  exit 1
fi

# The native project reads the synced App identity from an ignored file:
# ios/oysterun.sync.xcconfig for iOS (leaving ios/oysterun.local.xcconfig untouched for local
# signing overrides like OYSTERUN_DEVELOPMENT_TEAM) and android/oysterun.local.properties for Android.
IDENTITY_FILE="${ROUTEC_WEB_CHAT_DIR}/ios/oysterun.sync.xcconfig"
if [[ "${CAPACITOR_PLATFORM}" == "android" ]]; then
  IDENTITY_FILE="${ROUTEC_WEB_CHAT_DIR}/android/oysterun.local.properties"
fi
IDENTITY_FILE="${IDENTITY_FILE}" CAPACITOR_PLATFORM="${CAPACITOR_PLATFORM}" \
CAPACITOR_PROOF="${CAPACITOR_PROOF}" "${NODE_BIN}" --input-type=module <<'NODE'
import { writeFileSync } from "node:fs";

const proof = JSON.parse(process.env.CAPACITOR_PROOF);
const identityFile = process.env.IDENTITY_FILE;
const singleLine = (value, field) => {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value)) {
    throw new Error(`${field} must be a non-empty single-line string`);
  }
  return value.trim();
};
const android = process.env.CAPACITOR_PLATFORM === "android";
writeFileSync(
  identityFile,
  [
    `${android ? "#" : "//"} Generated by tool_scripts/sync_routec_capacitor_ios.sh; do not commit.`,
    `OYSTERUN_CAPACITOR_APP_ID${android ? "=" : " = "}${singleLine(proof.appId, "appId")}`,
    `OYSTERUN_CAPACITOR_APP_NAME${android ? "=" : " = "}${singleLine(proof.appName, "appName")}`,
    "",
  ].join("\n")
);
NODE

case "${SERVER_HOST}" in
  "")
    ;;
  localhost|127.*|0.0.0.0|::1)
    if [[ "${ALLOW_LOCALHOST}" -ne 1 ]]; then
      echo "[oysterun-capacitor] error: generated Capacitor server.url uses loopback host '${SERVER_HOST}'." >&2
      echo "[oysterun-capacitor] error: pass --phone-host <host>, --origin <origin>, or use --allow-localhost for simulator-only builds." >&2
      exit 1
    fi
    ;;
esac

(
  cd "${ROUTEC_WEB_CHAT_DIR}"
  "${CAPACITOR_ENV[@]}" npm exec -- cap sync "${CAPACITOR_PLATFORM}"
)

verify_runtime_bootstrap_public_bundle

if [[ "${EMPTY_DEFAULT}" -eq 1 ]]; then
  "${NODE_BIN}" "${CAPACITOR_BUNDLE_PARITY_VALIDATOR}" --platform "${CAPACITOR_PLATFORM}" --require-empty-default
else
  "${NODE_BIN}" "${CAPACITOR_BUNDLE_PARITY_VALIDATOR}" --platform "${CAPACITOR_PLATFORM}"
fi

if [[ "${CAPACITOR_PLATFORM}" == "ios" ]]; then
PACKAGE_FILE="${ROUTEC_WEB_CHAT_DIR}/ios/App/CapApp-SPM/Package.swift" \
  "${NODE_BIN}" --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from "node:fs";

const packageFile = process.env.PACKAGE_FILE;
let source = readFileSync(packageFile, "utf8");
const replacements = [
  [
    /\.package\(name: "CapacitorApp", path: "[^"]*node_modules\/@capacitor\/app"\)/,
    '.package(name: "CapacitorApp", path: "../../../node_modules/@capacitor/app")',
  ],
  [
    /\.package\(name: "CapacitorBrowser", path: "[^"]*node_modules\/@capacitor\/browser"\)/,
    '.package(name: "CapacitorBrowser", path: "../../../node_modules/@capacitor/browser")',
  ],
  [
    /\.package\(name: "CapacitorLocalNotifications", path: "[^"]*node_modules\/@capacitor\/local-notifications"\)/,
    '.package(name: "CapacitorLocalNotifications", path: "../../../node_modules/@capacitor/local-notifications")',
  ],
  [
    /\.package\(name: "CapacitorPushNotifications", path: "[^"]*node_modules\/@capacitor\/push-notifications"\)/,
    '.package(name: "CapacitorPushNotifications", path: "../../../node_modules/@capacitor/push-notifications")',
  ],
  [
    /\.package\(name: "CapacitorStatusBar", path: "[^"]*node_modules\/@capacitor\/status-bar"\)/,
    '.package(name: "CapacitorStatusBar", path: "../../../node_modules/@capacitor/status-bar")',
  ],
];

for (const [pattern, replacement] of replacements) {
  if (!pattern.test(source)) {
    throw new Error(`Expected Capacitor SPM package path missing in ${packageFile}: ${pattern}`);
  }
  source = source.replace(pattern, replacement);
}

writeFileSync(packageFile, source);
NODE
fi

echo "[oysterun-capacitor] Stack:       ${STACK_NAME}"
echo "[oysterun-capacitor] Host config: ${CONFIG_PATH}"
echo "[oysterun-capacitor] Port:        ${HOST_PORT}"
CAPACITOR_PROOF="${CAPACITOR_PROOF}" "${NODE_BIN}" --input-type=module <<'NODE'
const proof = JSON.parse(process.env.CAPACITOR_PROOF);
process.stdout.write(`[oysterun-capacitor] App:         ${proof.appName} (${proof.appId})\n`);
process.stdout.write(`[oysterun-capacitor] webDir:      ${proof.webDir}\n`);
process.stdout.write(`[oysterun-capacitor] mode:        ${proof.runtimeBootstrap ? "runtime-bootstrap" : "server-url"}\n`);
process.stdout.write(`[oysterun-capacitor] server.url:  ${proof.serverUrl || "(none; local bootstrap shell)"}\n`);
NODE
echo "[oysterun-capacitor] Platform:    ${CAPACITOR_PLATFORM}"
echo "[oysterun-capacitor] Identity:    ${IDENTITY_FILE}"
