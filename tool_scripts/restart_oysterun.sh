#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

: "${OYSTERUN_STACK:=production}"

source "${SCRIPT_DIR}/oysterun_service_common.sh"

ALLOW_OPERATION_ID="${OYSTERUN_LIFECYCLE_OPERATION_ID:-}"
EXPECTED_RETAINED_CURRENT_HOST_CWD=""
SERVICE_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --expected-retained-current-host-cwd)
      [[ $# -ge 2 ]] || { echo "[oysterun-service] error: --expected-retained-current-host-cwd requires a value" >&2; exit 2; }
      EXPECTED_RETAINED_CURRENT_HOST_CWD="$2"
      shift 2
      ;;
    *)
      SERVICE_ARGS+=("$1")
      shift
      ;;
  esac
done

if [[ "${#SERVICE_ARGS[@]}" -gt 0 ]]; then
  parse_common_args "${SERVICE_ARGS[@]}"
else
  parse_common_args
fi
configure_stack_runtime

EXPECTED_HOST_PID="$(pid_from_file "${HOST_PID_FILE}" || true)"
if [[ -z "${EXPECTED_HOST_PID}" ]]; then
  EXPECTED_HOST_PID="$(origin_host_pid_from_file "${HOST_ORIGIN_FILE}" || true)"
fi

preflight_host_restart_readiness \
  "${EXPECTED_HOST_PID}" \
  "${ALLOW_OPERATION_ID}" \
  "${EXPECTED_RETAINED_CURRENT_HOST_CWD}"

if [[ "${#SERVICE_ARGS[@]}" -gt 0 ]]; then
  "${SCRIPT_DIR}/stop_oysterun.sh" "${SERVICE_ARGS[@]}"
  "${SCRIPT_DIR}/start_oysterun.sh" "${SERVICE_ARGS[@]}"
else
  "${SCRIPT_DIR}/stop_oysterun.sh"
  "${SCRIPT_DIR}/start_oysterun.sh"
fi
