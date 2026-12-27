#!/usr/bin/env bash

set -euo pipefail

: "${OYSTERUN_STACK:=production}"

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/oysterun_service_common.sh"

parse_common_args "$@"
configure_stack_runtime
require_host_port_configured

BOOTSTRAP_NODE="$(resolve_bootstrap_node_command_path)"
load_host_node_npm_lifecycle_bundle verify-persisted "${BOOTSTRAP_NODE}"
NODE_BIN="${NODE_NPM_BUNDLE_NODE_PATH}"
NPM_CLI="${NODE_NPM_BUNDLE_NPM_CLI_PATH}"
NODE_NPM_IDENTITY_DIGEST="${NODE_NPM_BUNDLE_IDENTITY_DIGEST}"
NODE_NPM_IDENTITY_PATH="${NODE_NPM_BUNDLE_IDENTITY_PATH}"
export OYSTERUN_NODE_BIN="${NODE_BIN}"
export OYSTERUN_NPM_CLI="${NPM_CLI}"
export OYSTERUN_NODE_NPM_IDENTITY_DIGEST="${NODE_NPM_IDENTITY_DIGEST}"
export OYSTERUN_NODE_NPM_IDENTITY_PATH="${NODE_NPM_IDENTITY_PATH}"
export OYSTERUN_BOOTSTRAP_NODE_BIN="${NODE_BIN}"

ensure_runtime_dirs
append_service_control_audit "service_start" "attempt" "script=tool_scripts/start_oysterun.sh"
cleanup_legacy_home_port_host_jobs_if_needed
sync_host_stack_port_config

STARTED_HOST=0

cleanup_failed_start() {
  trap - ERR

  append_service_control_audit "service_start" "failed" "script=tool_scripts/start_oysterun.sh;started_host=${STARTED_HOST}"
  if [[ "${STARTED_HOST}" -eq 1 ]]; then
    stop_managed_process "${HOST_LABEL}" "${HOST_PID_FILE}" "Host service" >/dev/null 2>&1 || true
  fi
  clear_host_origin_file
  invalidate_routec_stack_readiness "start_failed" "tool_scripts/start_oysterun.sh" >/dev/null 2>&1 || true
}

trap cleanup_failed_start ERR

ensure_stack_dashboard_credentials "${NODE_BIN}"
quarantine_legacy_routec_runtime_env_files_if_present "${NODE_BIN}"
cleanup_legacy_routec_spike0_synapse_processes_if_present "${NODE_BIN}"
invalidate_routec_stack_readiness "start_in_progress" "tool_scripts/start_oysterun.sh" >/dev/null

LAUNCH_PATH="$(build_launch_path)"
if is_linux && [[ "${STACK_NAME}" == production ]]; then
  # P494: an installed start-at-boot item follows this install (update,
  # reinstall); the first start of this release on a Host set up before it
  # creates the item once, like Setup (P494-B). A failure here does not stop the start.
  "${NODE_BIN}" "${ROOT_DIR}/host-service/cli/linux-boot-autostart.mjs" start \
    --node "${NODE_BIN}" --package-root "${ROOT_DIR}" --config-dir "${CONFIG_DIR}" ||
    echo "[oysterun-service] warning: the start-at-boot item could not be updated; run Setup again to repair it" >&2
fi
PERSISTENT_PLIST=""
if launch_agent_is_installed_for_label "${HOST_LABEL}"; then
  PERSISTENT_PLIST="$(launch_agent_plist_path_for_label "${HOST_LABEL}")"
fi

if [[ -z "${PERSISTENT_PLIST}" ]]; then
  ensure_process_not_running "${HOST_LABEL}" "${HOST_PID_FILE}" "Host service" "${HOST_PORT}"
  stop_stale_stack_host_state_holders "before pid-file start"
  clear_host_origin_file
else
  clear_stale_pid_file "${HOST_PID_FILE}" "Host service"
fi

ensure_dashboard_static_app "${NODE_BIN}"
ensure_routec_web_chat_static_app "${NODE_BIN}" "${NPM_CLI}"

if [[ -n "${PERSISTENT_PLIST}" ]]; then
  current_pid="$(launchctl_pid_for_label "${HOST_LABEL}")"
  if [[ -n "${current_pid}" ]] && pid_is_running "${current_pid}"; then
    echo "[oysterun-service] error: Host service is already running with PID ${current_pid}" >&2
    exit 1
  fi
  if launch_service_is_loaded "${HOST_LABEL}"; then
    bootout_launch_agent_service "${HOST_LABEL}"
  fi
  rm -f "${HOST_PID_FILE}"
  stop_stale_stack_host_state_holders "before launchd start"
  clear_host_origin_file
  ensure_port_available "${HOST_PORT}"
  prepare_host_log_for_service_start "${HOST_LOG}" "Host service"
  prepare_host_storage_layout "${NODE_BIN}"

  echo "[oysterun-service] Starting ${STACK_NAME} persistent LaunchAgent on ${HOST_URL}..."
  bootstrap_launch_agent_plist "${PERSISTENT_PLIST}"
  STARTED_HOST=1
  HOST_PID="$(launchctl_pid_for_label "${HOST_LABEL}")"
  if [[ -z "${HOST_PID}" ]]; then
    # P879 two-role execution agents set RunAtLoad=false and start on explicit kickstart.
    launchctl kickstart "$(launchd_gui_domain)/${HOST_LABEL}" >/dev/null 2>&1 || true
    HOST_PID="$(launchctl_pid_for_label "${HOST_LABEL}")"
  fi
  wait_for_http "${HOST_URL}/health" "Host service" "${HOST_PID}" "${HOST_LOG}" "${HOST_LABEL}"
  HOST_PID="$(wait_for_host_identity_files "Host service" "${HOST_DIR}")"
else
  prepare_host_storage_layout "${NODE_BIN}"
  if [[ "${STACK_NAME}" == "production" ]]; then
    unset OYSTERUN_EXPECTED_CLOUD_URL OYSTERUN_BACKEND_URL OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST OYSTERUN_MANAGED_TUNNEL_DOMAIN
  fi
  collect_routec_host_env_args
  echo "[oysterun-service] Starting ${STACK_NAME} pid-file Host service on ${HOST_URL}..."
  start_pid_file_host_process \
    "${HOST_PID_FILE}" \
    "${HOST_LOG}" \
    "${HOST_DIR}" \
    "${LAUNCH_PATH}" \
    "${CONFIG_DIR}" \
    "${HOST_PORT}" \
    "${ROOT_DIR}" \
    "${NODE_BIN}" \
    "OYSTERUN_NPM_CLI=${NPM_CLI}" \
    "OYSTERUN_NODE_NPM_IDENTITY_DIGEST=${NODE_NPM_IDENTITY_DIGEST}" \
    "OYSTERUN_NODE_NPM_IDENTITY_PATH=${NODE_NPM_IDENTITY_PATH}" \
    "${ROUTEC_HOST_ENV_ARGS[@]}"
  STARTED_HOST=1
  HOST_PID="$(pid_from_file "${HOST_PID_FILE}")"
  wait_for_http "${HOST_URL}/health" "Host service" "${HOST_PID}" "${HOST_LOG}"
  verify_process_cwd "${HOST_PID}" "${HOST_DIR}" "Host service"
  write_host_origin_file "${HOST_PID}" "${HOST_LABEL}"
  if [[ -d "${CONFIG_DIR}/runtime" ]]; then
    "${NODE_BIN}" -e '
      const fs = require("fs");
      const out = process.argv[1];
      const payload = { pid: Number(process.argv[2]), port: Number(process.argv[3]), config_dir: process.argv[4], started_at: new Date().toISOString() };
      fs.writeFileSync(out, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
    ' "${CONFIG_DIR}/runtime/desktop-host.pid" "${HOST_PID}" "${HOST_PORT}" "${CONFIG_DIR}" || true
  fi
fi

write_current_routec_stack_readiness "tool_scripts/start_oysterun.sh" >/dev/null
append_service_control_audit "service_start" "done" "script=tool_scripts/start_oysterun.sh;host_pid=${HOST_PID}"

trap - ERR

echo
if [[ -n "${PERSISTENT_PLIST}" ]]; then
  echo "[oysterun-service] LaunchAgent:      ${PERSISTENT_PLIST}"
else
  echo "[oysterun-service] Service manager: pid-file"
fi
echo "[oysterun-service] Stack:          ${STACK_NAME}"
echo "[oysterun-service] Host health:    ${HOST_URL}/health"
echo "[oysterun-service] Web Client:    ${HOST_URL}/app/sessions"
echo "[oysterun-service] Host config:    ${CONFIG_DIR}"
echo "[oysterun-service] Host log:       ${HOST_LOG}"
echo "[oysterun-service] Host origin:    ${HOST_ORIGIN_FILE}"
echo "[oysterun-service] Host PID:       ${HOST_PID}"
