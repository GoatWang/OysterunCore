#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMMAND="${1:-}"
if [[ $# -gt 0 ]]; then
  shift
fi

STACK_NAME="${OYSTERUN_RELEASE_STACK:-production}"
FOLLOW_LOGS=0

usage() {
  cat <<'EOF'
Usage:
  tool_scripts/oysterun_release_service.sh install [--no-start]
  tool_scripts/oysterun_release_service.sh start
  tool_scripts/oysterun_release_service.sh stop
  tool_scripts/oysterun_release_service.sh restart [--restore-sessions]
  tool_scripts/oysterun_release_service.sh update --channel latest|beta
  tool_scripts/oysterun_release_service.sh complete-update
  tool_scripts/oysterun_release_service.sh repair
  tool_scripts/oysterun_release_service.sh restore
  tool_scripts/oysterun_release_service.sh lifecycle-status
  tool_scripts/oysterun_release_service.sh status
  tool_scripts/oysterun_release_service.sh logs [--follow]
  tool_scripts/oysterun_release_service.sh uninstall [--stack production|all]

Release service commands target the production stack by default. Override only
for development with OYSTERUN_RELEASE_STACK=<stack>.

restart --restore-sessions prepares Host restart restore state before stop/start.
update and restore-aware restart ask the running local Host to schedule the
single durable lifecycle transaction using its persisted Node/npm identity.
EOF
}

run_host_lifecycle_request() {
  local action="$1"
  local kind="${2:-}"
  local channel="${3:-}"
  shift 3 || true
  local service_args=("$@")
  local target_stack="${STACK_NAME}"
  (
    source "${SCRIPT_DIR}/oysterun_service_common.sh"
    STACK_NAME="${target_stack}"
    if [[ "${#service_args[@]}" -gt 0 ]]; then
      parse_common_args "${service_args[@]}"
    else
      parse_common_args
    fi
    configure_stack_runtime
    require_host_port_configured
    if [[ "${STACK_NAME}" == production ]]; then
      local bound_pid=""
      bound_pid="$(resolve_bound_user_host_pid)"
      ensure_port_listener_matches_expected_process "${HOST_PORT}" "${bound_pid}"
      if [[ -z "${bound_pid}" ]]; then
        # P494: no live Host process (stopped, or its recorded PID vanished
        # after a reboot or kill -9) and nothing listens on its port.
        if [[ "${action}" == status ]]; then
          local boot_autostart_fields=""
          if is_linux; then
            boot_autostart_fields="$("$(resolve_bootstrap_node_command_path)" "${ROOT_DIR}/host-service/cli/linux-boot-autostart.mjs" status-fields)"
          fi
          print_stopped_lifecycle_status "${boot_autostart_fields}"
          exit 0
        fi
        echo "[oysterun-service] error: Host is not running; start it with 'oysterun service:start'" >&2
        exit 1
      fi
    fi
    local bootstrap_node=""
    local node_bin=""
    local npm_cli=""
    local identity_digest=""
    local identity_path=""
    local lifecycle_args=(--action "${action}")
    bootstrap_node="$(resolve_bootstrap_node_command_path)"
    load_host_node_npm_lifecycle_bundle verify-persisted "${bootstrap_node}"
    node_bin="${NODE_NPM_BUNDLE_NODE_PATH}"
    npm_cli="${NODE_NPM_BUNDLE_NPM_CLI_PATH}"
    identity_digest="${NODE_NPM_BUNDLE_IDENTITY_DIGEST}"
    identity_path="${NODE_NPM_BUNDLE_IDENTITY_PATH}"
    if [[ -n "${kind}" ]]; then
      lifecycle_args+=(--kind "${kind}")
    fi
    if [[ -n "${channel}" ]]; then
      lifecycle_args+=(--channel "${channel}")
    fi
    OYSTERUN_CONFIG_DIR="${CONFIG_DIR}" \
      OYSTERUN_PORT="${HOST_PORT}" \
      OYSTERUN_NODE_BIN="${node_bin}" \
      OYSTERUN_NPM_CLI="${npm_cli}" \
      OYSTERUN_NODE_NPM_IDENTITY_DIGEST="${identity_digest}" \
      OYSTERUN_NODE_NPM_IDENTITY_PATH="${identity_path}" \
      "${node_bin}" "${ROOT_DIR}/host-service/cli/run-host-lifecycle.mjs" \
        "${lifecycle_args[@]}"
  )
}

print_stopped_lifecycle_status() {
  # Linux: the boot_autostart and boot_autostart_message members, JSON-encoded
  # by linux-boot-autostart.mjs status-fields.
  local boot_autostart_fields="${1:-}"
  cat <<'EOF'
{
  "status": "stopped",
  "operation_status": null,
  "operation_id": null,
  "transaction_kind": null,
  "phase": null,
  "running": false,
  "blocking": false,
  "current_version": null,
  "target_version": null,
  "recovery_boundary": null,
  "failed_stage": null,
  "failed_check": null,
  "failure_code": null,
  "safe_message": "Host is not running. Start it with oysterun service:start.",
  "restart_attempted": false,
  "rollback_result": null,
  "recovery_result": null,
  "cleanup_result": null,
  "next_safe_action": null,
EOF
  if [[ -n "${boot_autostart_fields}" ]]; then
    printf '%s\n' "${boot_autostart_fields}"
  fi
  cat <<'EOF'
  "secret_fields_redacted": true
}
EOF
}

# P494: prints "stopped" only when the production Host has no live process and
# no listener on its port. A live recorded PID keeps every identity check, so a
# reused PID or a foreign listener fails here and is never started over.
production_host_run_state() {
  local service_args=("$@")
  local target_stack="${STACK_NAME}"
  (
    source "${SCRIPT_DIR}/oysterun_service_common.sh"
    STACK_NAME="${target_stack}"
    if [[ "${#service_args[@]}" -gt 0 ]]; then
      parse_common_args "${service_args[@]}"
    else
      parse_common_args
    fi
    configure_stack_runtime || exit 1
    require_host_port_configured || exit 1
    if [[ "${STACK_NAME}" != production ]]; then
      echo "unknown"
      exit 0
    fi
    # Called under `||`, where set -e is off: every failure must exit itself.
    local bound_pid=""
    bound_pid="$(resolve_bound_user_host_pid)" || exit 1
    ensure_port_listener_matches_expected_process "${HOST_PORT}" "${bound_pid}" || exit 1
    if [[ -z "${bound_pid}" ]]; then
      echo "stopped"
    else
      echo "running"
    fi
  )
}

print_login_qr_after_service_ready() {
  local service_args=("$@")
  local target_stack="${STACK_NAME}"
  (
    source "${SCRIPT_DIR}/oysterun_service_common.sh"
    STACK_NAME="${target_stack}"
    if [[ "${#service_args[@]}" -gt 0 ]]; then
      parse_common_args "${service_args[@]}"
    else
      parse_common_args
    fi
    configure_stack_runtime
    local bootstrap_node=""
    local node_bin=""
    bootstrap_node="$(resolve_bootstrap_node_command_path)"
    if ! load_host_node_npm_lifecycle_bundle verify-persisted "${bootstrap_node}"; then
      echo "[oysterun-service] persisted Host Node identity unavailable; cannot print login QR" >&2
      exit 1
    fi
    node_bin="${NODE_NPM_BUNDLE_NODE_PATH}"
    cd "${ROOT_DIR}"
    OYSTERUN_CONFIG_DIR="${CONFIG_DIR}" \
      OYSTERUN_PORT="${HOST_PORT}" \
      OYSTERUN_NODE_BIN="${NODE_NPM_BUNDLE_NODE_PATH}" \
      OYSTERUN_NPM_CLI="${NODE_NPM_BUNDLE_NPM_CLI_PATH}" \
      OYSTERUN_NODE_NPM_IDENTITY_DIGEST="${NODE_NPM_BUNDLE_IDENTITY_DIGEST}" \
      OYSTERUN_NODE_NPM_IDENTITY_PATH="${NODE_NPM_BUNDLE_IDENTITY_PATH}" \
      "${node_bin}" host-service/setup.mjs --show-qr --if-remote-ready
  ) || {
    echo "[oysterun-service] Login QR unavailable. Run 'oysterun show-qr' after setup." >&2
  }
}

case "${COMMAND}" in
  install)
    exec "${SCRIPT_DIR}/install_oysterun_launch_agents.sh" --stack "${STACK_NAME}" "$@"
    ;;
  start)
    "${SCRIPT_DIR}/start_oysterun.sh" --stack "${STACK_NAME}" "$@"
    print_login_qr_after_service_ready "$@"
    ;;
  stop)
    exec "${SCRIPT_DIR}/stop_oysterun.sh" --stack "${STACK_NAME}" "$@"
    ;;
  restart)
    RESTORE_SESSIONS=0
    RESTART_ARGS=()
    RESTART_QR_ARGS=()
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --restore-sessions)
          RESTORE_SESSIONS=1
          shift
          ;;
        --expected-retained-current-host-cwd)
          [[ $# -ge 2 ]] || { echo "[oysterun-service] error: $1 requires a value" >&2; exit 2; }
          RESTART_ARGS+=("$1" "$2")
          shift 2
          ;;
        --expected-target-service-definition-sha256)
          [[ $# -ge 2 ]] || { echo "[oysterun-service] error: $1 requires a value" >&2; exit 2; }
          RESTART_ARGS+=("$1" "$2")
          shift 2
          ;;
        *)
          RESTART_ARGS+=("$1")
          RESTART_QR_ARGS+=("$1")
          shift
          ;;
      esac
    done
    # An update transaction's own restart (operation ID set) keeps its
    # receipt-bound preflight; only a terminal restart takes the start route.
    HOST_RUN_STATE="unknown"
    if [[ -z "${OYSTERUN_LIFECYCLE_OPERATION_ID:-}" ]]; then
      # Any unproved state keeps the previous restart path and its preflight.
      if [[ "${#RESTART_QR_ARGS[@]}" -gt 0 ]]; then
        HOST_RUN_STATE="$(production_host_run_state "${RESTART_QR_ARGS[@]}" 2>/dev/null)" || HOST_RUN_STATE="unknown"
      else
        HOST_RUN_STATE="$(production_host_run_state 2>/dev/null)" || HOST_RUN_STATE="unknown"
      fi
    fi
    if [[ "${HOST_RUN_STATE}" == stopped ]]; then
      # P494: nothing to stop; restart is service:start. The started Host
      # restores the Sessions that were open, as on every Host start.
      echo "[oysterun-service] Host is not running; starting it"
      if [[ "${#RESTART_QR_ARGS[@]}" -gt 0 ]]; then
        "${SCRIPT_DIR}/start_oysterun.sh" --stack "${STACK_NAME}" "${RESTART_QR_ARGS[@]}"
        print_login_qr_after_service_ready "${RESTART_QR_ARGS[@]}"
      else
        "${SCRIPT_DIR}/start_oysterun.sh" --stack "${STACK_NAME}"
        print_login_qr_after_service_ready
      fi
    elif [[ "${RESTORE_SESSIONS}" -eq 1 ]]; then
      if [[ "${#RESTART_ARGS[@]}" -gt 0 ]]; then
        run_host_lifecycle_request run restart_only "" "${RESTART_ARGS[@]}"
      else
        run_host_lifecycle_request run restart_only ""
      fi
    else
      # P772 (Owner 2026-12-07): a plain restart the user asked for refuses, before
      # anything stops, a running Session whose folder was deleted, like Restart Host
      # and Update & Restart (one Host check). An update's own restart (operation ID
      # set) is not asked; a Host that cannot answer is restarted as before.
      if [[ -z "${OYSTERUN_LIFECYCLE_OPERATION_ID:-}" ]]; then
        restart_check_status=0
        run_host_lifecycle_request check "" "" || restart_check_status=$?
        if [[ "${restart_check_status}" -eq 3 ]]; then
          exit 1
        fi
      fi
      if [[ "${#RESTART_ARGS[@]}" -gt 0 ]]; then
        "${SCRIPT_DIR}/restart_oysterun.sh" --stack "${STACK_NAME}" "${RESTART_ARGS[@]}"
        if [[ "${#RESTART_QR_ARGS[@]}" -gt 0 ]]; then
          print_login_qr_after_service_ready "${RESTART_QR_ARGS[@]}"
        else
          print_login_qr_after_service_ready
        fi
      else
        "${SCRIPT_DIR}/restart_oysterun.sh" --stack "${STACK_NAME}"
        print_login_qr_after_service_ready
      fi
    fi
    ;;
  update)
    UPDATE_CHANNEL=""
    UPDATE_ARGS=()
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --channel)
          [[ $# -ge 2 ]] || { echo "[oysterun-service] error: --channel requires latest or beta" >&2; exit 2; }
          UPDATE_CHANNEL="$2"
          shift 2
          ;;
        *)
          UPDATE_ARGS+=("$1")
          shift
          ;;
      esac
    done
    case "${UPDATE_CHANNEL}" in
      latest)
        if [[ "${#UPDATE_ARGS[@]}" -gt 0 ]]; then
          run_host_lifecycle_request run update_latest_and_restart latest "${UPDATE_ARGS[@]}"
        else
          run_host_lifecycle_request run update_latest_and_restart latest
        fi
        ;;
      beta)
        if [[ "${#UPDATE_ARGS[@]}" -gt 0 ]]; then
          run_host_lifecycle_request run update_beta_and_restart beta "${UPDATE_ARGS[@]}"
        else
          run_host_lifecycle_request run update_beta_and_restart beta
        fi
        ;;
      *)
        echo "[oysterun-service] error: service:update requires --channel latest or beta" >&2
        exit 2
        ;;
    esac
    ;;
  complete-update)
    run_host_lifecycle_request run complete_update_and_restart "" "$@"
    ;;
  repair)
    run_host_lifecycle_request run repair_and_restart "" "$@"
    ;;
  restore)
    run_host_lifecycle_request run restore_and_restart "" "$@"
    ;;
  lifecycle-status)
    run_host_lifecycle_request status "" "" "$@"
    ;;
  preflight)
    exec "${SCRIPT_DIR}/preflight_oysterun_restart.sh" --stack "${STACK_NAME}" "$@"
    ;;
  status)
    exec "${SCRIPT_DIR}/status_oysterun_launch_agents.sh" --stack "${STACK_NAME}" "$@"
    ;;
  logs)
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --follow|-f)
          FOLLOW_LOGS=1
          shift
          ;;
        *)
          echo "[oysterun-service] error: unknown logs argument: $1" >&2
          exit 2
          ;;
      esac
    done
    source "${SCRIPT_DIR}/oysterun_service_common.sh"
    configure_stack_runtime
    if [[ "${FOLLOW_LOGS}" -eq 1 ]]; then
      exec tail -n 200 -f "${HOST_LOG}"
    fi
    exec tail -n 200 "${HOST_LOG}"
    ;;
  uninstall)
    exec "${SCRIPT_DIR}/uninstall_oysterun_launch_agents.sh" --stack "${STACK_NAME}" "$@"
    ;;
  ""|-h|--help|help)
    usage
    ;;
  *)
    echo "[oysterun-service] error: unknown command: ${COMMAND}" >&2
    usage >&2
    exit 2
    ;;
esac
