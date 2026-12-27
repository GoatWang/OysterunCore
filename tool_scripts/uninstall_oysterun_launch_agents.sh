#!/usr/bin/env bash

set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/oysterun_service_common.sh"

# P555 & P881: end only idle Terminal tmux servers owned by this Host using the
# installation's trusted private bundled tmux (never searching user PATH),
# preserve busy/uncertain foreground jobs, remove ~/.otx/hosts/<id> only when
# no preserved sessions remain, and safely prune unused private-tmux cache copies.
remove_stack_host_terminals() {
  "$(require_node_runtime "Terminal session cleanup")" \
    "${ROOT_DIR}/host-service/cli/remove-host-terminals.mjs" \
    --config-dir "${CONFIG_DIR}" --home "${HOME}" --package-root "${ROOT_DIR}" --preserve-busy --prune-private-tmux
}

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
          TARGET_STACKS=("${STACK_NAME}")
          ;;
      esac
      shift 2
      ;;
    *)
      echo "[oysterun-service] error: unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

for stack in "${TARGET_STACKS[@]}"; do
  STACK_NAME="${stack}"
  HOST_PORT_OVERRIDE=""
  BACKEND_PORT_OVERRIDE=""
  configure_stack_runtime

  if ! is_macos; then
    echo "[oysterun-service] Linux stack ${STACK_NAME} has no launchd LaunchAgent to uninstall."
    if [[ "${STACK_NAME}" == production ]]; then
      # P494: remove the start-at-boot item; linger is a user setting and stays.
      "$(require_node_runtime "start-at-boot removal")" "${ROOT_DIR}/host-service/cli/linux-boot-autostart.mjs" remove
    fi
    stop_stale_stack_host_state_holders "during service uninstall"
    remove_stack_host_terminals
    rm -f "${HOST_PID_FILE}"
    clear_host_origin_file
    echo "[oysterun-service] Cleaned runtime service state for ${STACK_NAME}."
    continue
  fi

  local_plist_path="$(launch_agent_plist_path_for_label "${HOST_LABEL}")"
  if launch_service_is_loaded "${HOST_LABEL}"; then
    bootout_launch_agent_service "${HOST_LABEL}"
  else
    echo "[oysterun-service] LaunchAgent already absent for ${STACK_NAME}: ${HOST_LABEL}"
  fi
  stop_stale_stack_host_state_holders "during LaunchAgent uninstall"
  remove_stack_host_terminals

  rm -f "${local_plist_path}" "${HOST_PID_FILE}"
  clear_host_origin_file
  echo "[oysterun-service] Removed LaunchAgent for ${STACK_NAME}: ${local_plist_path}"
done
