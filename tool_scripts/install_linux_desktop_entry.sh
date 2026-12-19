#!/usr/bin/env bash
set -euo pipefail

# Install the lightweight Oysterun Host desktop entry & icon on Desktop Linux (P848 §2.2).
# - Strictly skips on headless / pure SSH Linux unless --force-desktop is passed (for packaging/tests).
# - Never modifies ~/.npmrc, global npm prefix, or user PATH.
#
# Usage:
#   tool_scripts/install_linux_desktop_entry.sh [--force-desktop] [--dest-home <dir>]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
FORCE_DESKTOP=0
DEST_HOME="${HOME}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --force-desktop)
      FORCE_DESKTOP=1
      shift
      ;;
    --dest-home)
      DEST_HOME="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ "${FORCE_DESKTOP}" -ne 1 ]]; then
  if [[ -n "${SSH_CONNECTION:-}" || -n "${SSH_CLIENT:-}" || -n "${SSH_TTY:-}" ]]; then
    echo "SSH session detected; skipping Linux desktop entry install."
    exit 0
  fi
  if [[ -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" && -z "${XDG_CURRENT_DESKTOP:-}" ]]; then
    echo "Headless / SSH Linux detected (no DISPLAY, WAYLAND_DISPLAY, or XDG_CURRENT_DESKTOP); skipping desktop entry install."
    exit 0
  fi
fi

SRC_DIR="${REPO_ROOT}/desktop/linux"
LOGO_SRC="${REPO_ROOT}/static/oysterun_logo_v5.PNG"
SHARE_DIR="${DEST_HOME}/.local/share/oysterun-host"
APPS_DIR="${DEST_HOME}/.local/share/applications"
ICON_DIR="${DEST_HOME}/.local/share/icons/hicolor/256x256/apps"

mkdir -p "${SHARE_DIR}" "${APPS_DIR}" "${ICON_DIR}"

cp "${SRC_DIR}/oysterun-host-launcher.sh" "${SHARE_DIR}/oysterun-host-launcher.sh"
cp "${SRC_DIR}/oysterun-host-tray.py" "${SHARE_DIR}/oysterun-host-tray.py"
chmod 0755 "${SHARE_DIR}/oysterun-host-launcher.sh" "${SHARE_DIR}/oysterun-host-tray.py"

cp "${LOGO_SRC}" "${ICON_DIR}/oysterun-host.png"

sed "s|__OYSTERUN_LAUNCHER_PATH__|${SHARE_DIR}/oysterun-host-launcher.sh|g" \
  "${SRC_DIR}/oysterun-host.desktop" > "${APPS_DIR}/oysterun-host.desktop"
chmod 0644 "${APPS_DIR}/oysterun-host.desktop"

echo "INSTALLED_DESKTOP_ENTRY=${APPS_DIR}/oysterun-host.desktop"
echo "INSTALLED_LAUNCHER=${SHARE_DIR}/oysterun-host-launcher.sh"
echo "INSTALLED_TRAY=${SHARE_DIR}/oysterun-host-tray.py"
echo "INSTALLED_ICON=${ICON_DIR}/oysterun-host.png"
