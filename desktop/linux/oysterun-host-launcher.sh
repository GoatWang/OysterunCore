#!/usr/bin/env bash
set -euo pipefail

# Lightweight Linux desktop launcher for Oysterun Host (P848 §2.2).
# - Starts the local Oysterun Host if not already running (adopts existing ~/.oysterun config).
# - Never modifies user PATH, ~/.npmrc, or global npm prefix.
# - If uninitialized (setup_required=true), creates a 0600 one-time init token and opens
#   http://localhost:<port>/app/setup?init_token=<token>; otherwise opens /app/sessions.
# - Optionally launches the lightweight desktop tray when a desktop session & AppIndicator are available
#   (falls back cleanly without crashing on GNOME without tray support).

CONFIG_DIR="${OYSTERUN_CONFIG_DIR:-${HOME}/.oysterun}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

resolve_oysterun_bin() {
  if [[ -n "${OYSTERUN_CLI_BIN:-}" && -x "${OYSTERUN_CLI_BIN}" ]]; then
    echo "${OYSTERUN_CLI_BIN}"
    return 0
  fi
  for candidate in "${HOME}/.local/bin/oysterun" "/usr/local/bin/oysterun" "/usr/bin/oysterun"; do
    if [[ -x "${candidate}" ]]; then
      echo "${candidate}"
      return 0
    fi
  done
  if command -v oysterun >/dev/null 2>&1; then
    command -v oysterun
    return 0
  fi
  return 1
}

read_port() {
  local cfg=""
  if [[ -f "${CONFIG_DIR}/config/host.json" ]]; then
    cfg="${CONFIG_DIR}/config/host.json"
  elif [[ -f "${CONFIG_DIR}/config.json" ]]; then
    cfg="${CONFIG_DIR}/config.json"
  fi
  if [[ -n "${cfg}" ]] && command -v python3 >/dev/null 2>&1; then
    python3 - "${cfg}" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
    port = int(data.get("port") or 8802)
    print(port if 0 < port < 65536 else 8802)
except Exception:
    print(8802)
PY
    return
  fi
  echo 8802
}

fetch_health() {
  local port="$1"
  curl -fsS --max-time 2 "http://127.0.0.1:${port}/health" 2>/dev/null || true
}

issue_init_token() {
  python3 - "${CONFIG_DIR}" <<'PY'
import hashlib, json, os, secrets, sys, time
cfg_dir = sys.argv[1]
state_dir = os.path.join(cfg_dir, "state")
os.makedirs(state_dir, mode=0o700, exist_ok=True)
token = secrets.token_hex(32)
digest = hashlib.sha256(token.encode("utf-8")).hexdigest()
now_ms = int(time.time() * 1000)
exp_ms = now_ms + 30 * 60 * 1000
payload = {
    "schema": "oysterun.setup_init_token.v1",
    "token_hash": digest,
    "created_at_ms": now_ms,
    "expires_at_ms": exp_ms,
    "consumed_at_ms": None,
}
path = os.path.join(state_dir, "setup-init-token.json")
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as fh:
    json.dump(payload, fh, indent=2)
    fh.write("\n")
os.chmod(path, 0o600)
print(token)
PY
}

PORT="$(read_port)"
HEALTH_JSON="$(fetch_health "${PORT}")"

if [[ -z "${HEALTH_JSON}" ]]; then
  if OYSTERUN_BIN="$(resolve_oysterun_bin)"; then
    OYSTERUN_CONFIG_DIR="${CONFIG_DIR}" "${OYSTERUN_BIN}" start >/dev/null 2>&1 &
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      sleep 1
      HEALTH_JSON="$(fetch_health "${PORT}")"
      [[ -n "${HEALTH_JSON}" ]] && break
    done
  fi
fi

SETUP_REQUIRED="false"
if [[ -n "${HEALTH_JSON}" ]] && command -v python3 >/dev/null 2>&1; then
  SETUP_REQUIRED="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print("true" if d.get("setup_required") else "false")' "${HEALTH_JSON}" 2>/dev/null || echo false)"
fi

TARGET_URL="http://localhost:${PORT}/app/sessions"
if [[ "${SETUP_REQUIRED}" == "true" ]] && command -v python3 >/dev/null 2>&1; then
  TOKEN="$(issue_init_token)"
  TARGET_URL="http://localhost:${PORT}/app/setup?init_token=${TOKEN}"
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "${TARGET_URL}" >/dev/null 2>&1 &
fi

# Best-effort optional tray icon; silently skips when headless or AppIndicator is absent.
TRAY_SCRIPT="${SCRIPT_DIR}/oysterun-host-tray.py"
if [[ -f "${TRAY_SCRIPT}" && ( -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" ) ]] && command -v python3 >/dev/null 2>&1; then
  OYSTERUN_CONFIG_DIR="${CONFIG_DIR}" python3 "${TRAY_SCRIPT}" >/dev/null 2>&1 &
fi
