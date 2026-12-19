#!/usr/bin/env bash
set -euo pipefail

# Reproducible official Developer ID signing + Apple notarization script for Oysterun Host.app / .dmg.
# Ready to run as soon as a "Developer ID Application" certificate and notarytool credentials
# are present in the keychain (P848 Q-PKG-1).
#
# Required environment variables:
#   DEVELOPER_ID_IDENTITY   e.g. "Developer ID Application: HsuanChung Wang (TEAMID)"
#   NOTARY_KEYCHAIN_PROFILE Keychain profile created via `xcrun notarytool store-credentials`
#                           (or APPLE_ID + APPLE_TEAM_ID + APPLE_APP_SPECIFIC_PASSWORD)
#
# Usage:
#   tool_scripts/sign_and_notarize_macos_dmg.sh [output_dir]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_DIR="${1:-${REPO_ROOT}/dist/macos-release}"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"])' "${REPO_ROOT}/host-service/package.json")"

if [[ -z "${DEVELOPER_ID_IDENTITY:-}" ]]; then
  echo "ERROR: DEVELOPER_ID_IDENTITY is required (e.g. 'Developer ID Application: ...')." >&2
  exit 2
fi

if [[ -z "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
  if [[ -z "${APPLE_ID:-}" || -z "${APPLE_TEAM_ID:-}" || -z "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
    echo "ERROR: Set NOTARY_KEYCHAIN_PROFILE or APPLE_ID + APPLE_TEAM_ID + APPLE_APP_SPECIFIC_PASSWORD." >&2
    exit 2
  fi
fi

# 1. Build fresh .app bundle first (ad-hoc before hardened Developer ID re-sign).
OYSTERUN_MACOS_SIGN_IDENTITY="-" bash "${SCRIPT_DIR}/build_macos_desktop_app.sh" "${OUT_DIR}"

APP_BUNDLE="${OUT_DIR}/Oysterun Host.app"
DMG_PATH="${OUT_DIR}/Oysterun-Host-${VERSION}.dmg"

echo "[Notarize 1/5] Signing .app with hardened runtime + secure timestamp..."
codesign --force --deep --options runtime --timestamp --sign "${DEVELOPER_ID_IDENTITY}" "${APP_BUNDLE}"
codesign --verify --deep --strict --verbose=4 "${APP_BUNDLE}"

echo "[Notarize 2/5] Repackaging signed .app into .dmg..."
WORK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/oysterun-notarize.XXXXXX")"
trap 'rm -rf "${WORK_TMP}"' EXIT
mkdir -p "${WORK_TMP}/stage"
cp -R "${APP_BUNDLE}" "${WORK_TMP}/stage/Oysterun Host.app"
ln -s /Applications "${WORK_TMP}/stage/Applications"
rm -f "${DMG_PATH}"
hdiutil create -volname "Oysterun Host" -srcfolder "${WORK_TMP}/stage" -ov -format UDZO "${DMG_PATH}" >/dev/null

echo "[Notarize 3/5] Signing .dmg..."
codesign --force --timestamp --sign "${DEVELOPER_ID_IDENTITY}" "${DMG_PATH}"
codesign --verify --verbose=2 "${DMG_PATH}"

echo "[Notarize 4/5] Submitting .dmg to Apple notarization service..."
if [[ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
  xcrun notarytool submit "${DMG_PATH}" --keychain-profile "${NOTARY_KEYCHAIN_PROFILE}" --wait
else
  xcrun notarytool submit "${DMG_PATH}" \
    --apple-id "${APPLE_ID}" \
    --team-id "${APPLE_TEAM_ID}" \
    --password "${APPLE_APP_SPECIFIC_PASSWORD}" \
    --wait
fi

echo "[Notarize 5/5] Stapling ticket and verifying Gatekeeper assessment..."
xcrun stapler staple "${DMG_PATH}"
xcrun stapler validate "${DMG_PATH}"
spctl --assess --type execute --verbose=4 "${APP_BUNDLE}"

echo "NOTARIZED_DMG=${DMG_PATH}"
