#!/usr/bin/env bash

# P598: sync the Capacitor runtime-bootstrap shell into the Android project. Same arguments and checks as the iOS
# sync; see tool_scripts/sync_routec_capacitor_ios.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${SCRIPT_DIR}/sync_routec_capacitor_ios.sh" --platform android "$@"
