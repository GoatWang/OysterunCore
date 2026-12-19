#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/oysterun_service_common.sh"

TARGET_STACKS=(production)

while [[ $# -gt 0 ]]; do
  case "$1" in
    --stack|-stack|-s)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-service] error: --stack requires a value" >&2
        exit 1
      fi
      case "$2" in
        all)
          TARGET_STACKS=(production)
          ;;
        *)
          STACK_NAME="$2"
          validate_stack
          TARGET_STACKS=("$2")
          ;;
      esac
      shift 2
      ;;
    --port|-port|-p)
      if [[ $# -lt 2 ]]; then
        echo "[oysterun-service] error: --port requires a value" >&2
        exit 1
      fi
      HOST_PORT_OVERRIDE="$2"
      shift 2
      ;;
    *)
      echo "[oysterun-service] error: unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -n "${HOST_PORT_OVERRIDE}" && "${#TARGET_STACKS[@]}" -gt 1 ]]; then
  echo "[oysterun-service] error: --port can only be used with one --stack target" >&2
  exit 1
fi

STATUS_HOST_PORT_OVERRIDE="${HOST_PORT_OVERRIDE}"

for stack in "${TARGET_STACKS[@]}"; do
  STACK_NAME="${stack}"
  HOST_PORT_OVERRIDE="${STATUS_HOST_PORT_OVERRIDE}"
  BACKEND_PORT_OVERRIDE=""
  configure_stack_runtime
  require_host_port_configured

  service_manager="pid-file"
  plist_path="-"
  installed="no"
  loaded="no"
  host_pid=""
  healthy="no"
  linux_systemd_unit=""
  linux_boot_autostart=""

  if is_macos; then
    service_manager="launchd"
    plist_path="$(launch_agent_plist_path_for_label "${HOST_LABEL}")"
    if [[ -f "${plist_path}" ]]; then
      installed="yes"
    fi
    if launch_service_is_loaded "${HOST_LABEL}"; then
      loaded="yes"
    fi
  else
    if [[ -f "$(node_npm_runtime_identity_path)" ]]; then
      installed="yes"
    fi
    if [[ "${STACK_NAME}" == production ]]; then
      linux_systemd_unit="${HOME}/.config/systemd/user/oysterun-host.service"
      if [[ -f "${linux_systemd_unit}" ]]; then
        installed="yes"
      fi
      status_node="$(resolve_bootstrap_node_command_path 2>/dev/null || true)"
      if [[ -n "${status_node}" && -f "${ROOT_DIR}/host-service/linux-boot-autostart.mjs" ]]; then
        linux_boot_autostart="$(OYSTERUN_CONFIG_DIR="${CONFIG_DIR}" "${status_node}" -e 'import("./host-service/linux-boot-autostart.mjs").then(m=>{const s=m.bootAutostartStatus();if(s&&s.state)process.stdout.write(s.state);}).catch(()=>{})' 2>/dev/null || true)"
      fi
    fi
  fi

  host_pid="$(pid_from_file "${HOST_PID_FILE}")"
  if [[ -z "${host_pid}" ]] && is_macos; then
    host_pid="$(launchctl_pid_for_label "${HOST_LABEL}")"
  fi
  if [[ -n "${host_pid}" ]] && pid_is_running "${host_pid}"; then
    loaded="yes"
  fi

  listeners="$(listener_pids_for_port "${HOST_PORT}")"
  if [[ "${STACK_NAME}" == production && -n "${listeners}" ]]; then
    bound_pid="$(resolve_bound_user_host_pid)"
    if [[ -n "${host_pid}" && "${host_pid}" != "${bound_pid}" ]]; then
      port_node="$(require_node_runtime "Host service PID binding")"
      "${port_node}" "${ROOT_DIR}/tool_scripts/resolve_user_host_port.mjs" \
        "${CONFIG_PATH}" "${RUN_DIR}/host-runtime.json" "${CONFIG_DIR}" service-pid "${host_pid}" >/dev/null
    fi
    host_pid="${bound_pid}"
    loaded="yes"
  fi
  ensure_port_listener_matches_expected_process "${HOST_PORT}" "${host_pid}"
  if [[ -n "${host_pid}" ]] && pid_is_running "${host_pid}" && curl -fsS "${HOST_URL}/health" >/dev/null 2>&1; then
    healthy="yes"
    if ! is_macos; then
      installed="yes"
    fi
  fi

  echo "stack=${STACK_NAME}"
  echo "label=${HOST_LABEL}"
  echo "service_manager=${service_manager}"
  echo "plist=${plist_path}"
  echo "installed=${installed}"
  echo "loaded=${loaded}"
  echo "pid=${host_pid:--}"
  echo "health=${healthy}"
  echo "url=${HOST_URL}"
  echo "config=${CONFIG_PATH}"
  if ! is_macos && [[ "${STACK_NAME}" == production ]]; then
    echo "systemd_unit=${linux_systemd_unit:-"-"}"
    echo "boot_autostart=${linux_boot_autostart:-unknown}"
  fi
  echo
done
