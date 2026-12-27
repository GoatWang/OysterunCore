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

# 1. Build fresh .app bundle & .dmg with Developer ID signing, Hardened Runtime,
#    secure timestamps, and minimal V8 JIT entitlements on bundled Node across ALL
#    nested Mach-O binaries inside Contents/Resources/runtime/.
OYSTERUN_MACOS_SIGN_IDENTITY="${DEVELOPER_ID_IDENTITY}" bash "${SCRIPT_DIR}/build_macos_desktop_app.sh" "${OUT_DIR}"

APP_BUNDLE="${OUT_DIR}/Oysterun Host.app"
DMG_PATH="${OUT_DIR}/Oysterun-Host-${VERSION}.dmg"
RUNTIME_DIR="${APP_BUNDLE}/Contents/Resources/runtime"

echo "[Notarize 1/6] Verifying Developer ID + Hardened Runtime + timestamp on .app and all nested runtime Mach-O binaries..."
VERIFIED_MACHO_COUNT=0
while IFS= read -r -d '' candidate; do
  if file -b "${candidate}" | grep -q "Mach-O"; then
    SIG_INFO="$(codesign -dvv "${candidate}" 2>&1)"
    if ! printf '%s\n' "${SIG_INFO}" | grep -q "Authority=Developer ID Application:"; then
      echo "ERROR: Nested Mach-O missing Developer ID signature: ${candidate}" >&2
      exit 1
    fi
    if ! printf '%s\n' "${SIG_INFO}" | grep -q "flags=.*runtime"; then
      echo "ERROR: Nested Mach-O missing Hardened Runtime flag: ${candidate}" >&2
      exit 1
    fi
    if ! printf '%s\n' "${SIG_INFO}" | grep -q "Timestamp="; then
      echo "ERROR: Nested Mach-O missing secure timestamp: ${candidate}" >&2
      exit 1
    fi
    VERIFIED_MACHO_COUNT=$((VERIFIED_MACHO_COUNT + 1))
  fi
done < <(find "${RUNTIME_DIR}" -type f \( -name 'node' -o -name 'tmux' -o -name '*.node' -o -name '*.dylib' -o -name '*.so' -o -perm -111 \) -print0)
if [[ "${VERIFIED_MACHO_COUNT}" -lt 1 ]]; then
  echo "ERROR: No nested Mach-O binaries verified inside ${RUNTIME_DIR}." >&2
  exit 1
fi
echo "Verified ${VERIFIED_MACHO_COUNT} Developer ID Hardened Runtime nested Mach-O binary file(s) inside runtime/."
codesign --verify --deep --strict --verbose=4 "${APP_BUNDLE}"

echo "[Notarize 2/6] Notarizing and stapling .app (so copied .app passes offline Gatekeeper)..."
WORK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/oysterun-notarize.XXXXXX")"
trap 'rm -rf "${WORK_TMP}"' EXIT
APP_ZIP="${WORK_TMP}/Oysterun-Host-app.zip"
ditto -c -k --keepParent "${APP_BUNDLE}" "${APP_ZIP}"
if [[ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
  xcrun notarytool submit "${APP_ZIP}" --keychain-profile "${NOTARY_KEYCHAIN_PROFILE}" --wait
else
  xcrun notarytool submit "${APP_ZIP}" \
    --apple-id "${APPLE_ID}" \
    --team-id "${APPLE_TEAM_ID}" \
    --password "${APPLE_APP_SPECIFIC_PASSWORD}" \
    --wait
fi
xcrun stapler staple "${APP_BUNDLE}"
xcrun stapler validate "${APP_BUNDLE}"
codesign --verify --deep --strict --verbose=4 "${APP_BUNDLE}"

echo "[Notarize 3/6] Repackaging stapled .app into .dmg and signing .dmg..."
mkdir -p "${WORK_TMP}/stage"
ditto "${APP_BUNDLE}" "${WORK_TMP}/stage/Oysterun Host.app"
ln -s /Applications "${WORK_TMP}/stage/Applications"
rm -f "${DMG_PATH}"
hdiutil create -volname "Oysterun Host" -srcfolder "${WORK_TMP}/stage" -ov -format UDZO "${DMG_PATH}" >/dev/null
codesign --force --timestamp --sign "${DEVELOPER_ID_IDENTITY}" "${DMG_PATH}"
codesign --verify --verbose=2 "${DMG_PATH}"

echo "[Notarize 4/6] Submitting .dmg to Apple notarization service..."
if [[ -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
  xcrun notarytool submit "${DMG_PATH}" --keychain-profile "${NOTARY_KEYCHAIN_PROFILE}" --wait
else
  xcrun notarytool submit "${DMG_PATH}" \
    --apple-id "${APPLE_ID}" \
    --team-id "${APPLE_TEAM_ID}" \
    --password "${APPLE_APP_SPECIFIC_PASSWORD}" \
    --wait
fi

echo "[Notarize 5/6] Stapling notarization ticket to .dmg and validating..."
xcrun stapler staple "${DMG_PATH}"
xcrun stapler validate "${DMG_PATH}"

echo "[Notarize 6/6] Verifying Gatekeeper assessment on .app and .dmg..."
spctl --assess --type execute --verbose=4 "${APP_BUNDLE}"
spctl --assess --type open --context context:primary-signature --verbose=4 "${DMG_PATH}"

echo "NOTARIZED_DMG=${DMG_PATH}"
