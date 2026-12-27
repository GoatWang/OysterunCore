#!/usr/bin/env bash
set -Eeuo pipefail

stage="startup"
platform=""
architecture=""
target_user=""
target_home=""
target_uid=""
target_gid=""
canonical_home=""
config_dir=""
setup_input_file=""
self_hosted_url=""
self_hosted_sites_url=""
test_self_hosted=false
setup_input_root_memory=false
onboarding_input_failed=false
profile_file=""
temporary_root=""
install_lock=""
lock_owned=false
dry_run=false
install_only=false
reinstall=false
modify_path=true
package_install_spec=""
requested_channel_override=""
version_compare_script='const p=v=>{const m=String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);return m?[+m[1],+m[2],+m[3],m[4]||""]:null},a=p(process.argv[1]),b=p(process.argv[2]);if(!a||!b)process.exit(2);let result=null;for(let i=0;i<3;i++){if(a[i]!==b[i]){result=a[i]>b[i]?1:-1;break}}if(result===null){if(a[3]===b[3])result=0;else if(!a[3])result=1;else if(!b[3])result=-1;else result=a[3].localeCompare(b[3],undefined,{numeric:true})>0?1:-1}console.log(result)'

cleanup() {
  local exit_status=$?
  unset setup_input_snapshot
  [[ -z "$temporary_root" ]] || rm -rf "$temporary_root"
  if [[ "$lock_owned" == true && -n "$install_lock" ]]; then
    rmdir "$install_lock" >/dev/null 2>&1 || true
  fi
  return "$exit_status"
}
print_recovery_inspection() {
  # Signal handlers only print this command. They must not inspect or mutate
  # a Host while an interrupted child may still own a lifecycle transaction.
  if [[ "${onboarding_input_failed:-false}" == true ]]; then
    cat >&2 <<'EOF'
Next (choose one):
  1. Interactive install over SSH (allocate a terminal):
       ssh -t <user>@<server> 'curl -fsSL https://oysterun.com/install.sh | bash'
  2. Unattended Local-only install with a private answers file (chmod 600):
       cat <<'CFG' > /tmp/oysterun-setup.env
       display_name=My Server
       default_browse_root=/home/<user>
       dashboard_password=your-strong-password
       daily_telemetry_enabled=true
       CFG
       chmod 600 /tmp/oysterun-setup.env
       curl -fsSL https://oysterun.com/install.sh | bash -s -- --setup-input-file /tmp/oysterun-setup.env
EOF
  elif [[ -n "${node_bin:-}" && -n "${driver_prefix:-}" && -n "${config_dir:-}" && -n "${selected_channel:-}" && \
        -f "$driver_prefix/lib/node_modules/oysterun/host-service/cli/installer-recovery-guidance.mjs" ]]; then
    printf 'Next (read-only recovery inspection):' >&2
    # Mirror capture_user's supported account routing without executing it.
    if [[ "$EUID" -eq 0 ]]; then
      if [[ "$platform" == "Darwin" ]]; then
        printf ' %q' sudo -H -u "$target_user" env "HOME=$target_home" "USER=$target_user" "LOGNAME=$target_user" >&2
      else
        printf ' %q' runuser -u "$target_user" -- env "HOME=$target_home" "USER=$target_user" "LOGNAME=$target_user" >&2
      fi
    else
      printf ' %q' env "HOME=$target_home" "USER=$target_user" "LOGNAME=$target_user" >&2
    fi
    printf ' %q' "$node_bin" "$driver_prefix/lib/node_modules/oysterun/host-service/cli/installer-recovery-guidance.mjs" \
      "$config_dir" "${active_package_root:-}" "" "$selected_channel" \
      "$canonical_home" "$target_uid" "$reinstall" >&2
    printf '\n' >&2
  elif [[ -n "${config_dir:-}" ]]; then
    printf 'Next (inspect target ownership): ls -ld -- %q\n' "$config_dir" >&2
  else
    printf 'Next (inspect platform): uname -sm\n' >&2
  fi
}
fail() {
  trap - ERR
  printf 'Oysterun installer failed during %s: %s\n' "$stage" "$1" >&2
  if [[ -n "${node_bin:-}" && -n "${driver_prefix:-}" && -n "${active_package_root:-}" && \
        -f "$driver_prefix/lib/node_modules/oysterun/host-service/cli/installer-recovery-guidance.mjs" ]]; then
    capture_user "$node_bin" "$driver_prefix/lib/node_modules/oysterun/host-service/cli/installer-recovery-guidance.mjs" \
      "$config_dir" "$active_package_root" "" "$selected_channel" \
      "$canonical_home" "$target_uid" "$reinstall" >&2 || true
  fi
  print_recovery_inspection
  exit 1
}
interrupted() {
  trap - ERR INT TERM
  printf 'Oysterun installer interrupted by %s during %s; completion and running Host readiness are unproved. Preserve the Host and lifecycle receipts.\n' "$1" "$stage" >&2
  print_recovery_inspection
  exit "$2"
}
trap 'fail "command exited with status $?"' ERR
trap cleanup EXIT
trap 'interrupted INT 130' INT
trap 'interrupted TERM 143' TERM

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) dry_run=true ;;
    --install-only) install_only=true ;;
    --reinstall) reinstall=true ;;
    --no-modify-path) modify_path=false ;;
    --channel)
      [[ $# -ge 2 ]] || fail "--channel requires latest or beta"
      requested_channel_override="$2"
      shift
      ;;
    --channel=*) requested_channel_override="${1#--channel=}" ;;
    --setup-input-file)
      [[ $# -ge 2 ]] || fail "--setup-input-file requires an absolute path"
      setup_input_file="$2"; shift
      ;;
    --setup-input-file=*) setup_input_file="${1#--setup-input-file=}" ;;
    --config-dir)
      [[ $# -ge 2 ]] || fail "--config-dir requires an absolute path"
      config_dir="$2"
      shift
      ;;
    --config-dir=*) config_dir="${1#--config-dir=}" ;;
    --self-hosted-url)
      [[ $# -ge 2 ]] || fail "--self-hosted-url requires a URL"
      self_hosted_url="$2"; shift
      ;;
    --self-hosted-url=*) self_hosted_url="${1#--self-hosted-url=}" ;;
    --self-hosted-sites-url)
      [[ $# -ge 2 ]] || fail "--self-hosted-sites-url requires a URL"
      self_hosted_sites_url="$2"; shift
      ;;
    --self-hosted-sites-url=*) self_hosted_sites_url="${1#--self-hosted-sites-url=}" ;;
    --test-self-hosted) test_self_hosted=true ;;
    *) fail "supported options: --channel latest|beta, --reinstall (preserve config; stops sessions), --dry-run, --install-only, --no-modify-path, --config-dir PATH, --setup-input-file PATH, --self-hosted-url URL, --self-hosted-sites-url URL, --test-self-hosted" ;;
  esac
  shift
done

if $reinstall && $install_only; then
  fail "--reinstall includes service restoration and cannot be combined with --install-only"
fi

case "$requested_channel_override" in
  ""|latest|beta) ;;
  *) fail "--channel must be latest or beta" ;;
esac

platform="$(uname -s)"
architecture="$(uname -m)"
case "$platform:$architecture" in
  Darwin:x86_64|Darwin:arm64|Linux:x86_64|Linux:aarch64|Linux:arm64) ;;
  Darwin:*|Linux:*) fail "unsupported CPU architecture: $architecture" ;;
  *) fail "supported operating systems: macOS and Ubuntu Linux" ;;
esac

if [[ "$platform" == "Linux" ]]; then
  os_release="/etc/os-release"
  if $dry_run && [[ -n "${P230_TEST_OS_RELEASE:-}" ]]; then
    os_release="$P230_TEST_OS_RELEASE"
  fi
  [[ -f "$os_release" ]] || fail "Linux distribution metadata is missing"
  distro_id="$(. "$os_release"; printf '%s' "${ID:-}")"
  distro_version="$(. "$os_release"; printf '%s' "${VERSION_ID:-}")"
  distro_major="${distro_version%%.*}"
  [[ "$distro_id" == "ubuntu" ]] || fail "supported Linux distribution: Ubuntu 22.04 or newer"
  [[ "$distro_major" =~ ^[0-9]+$ && "$distro_major" -ge 22 ]] || fail "Ubuntu 22.04 or newer is required"
fi

lookup_home() {
  local user="$1"
  if [[ "$platform" == "Darwin" ]]; then
    dscl . -read "/Users/$user" NFSHomeDirectory 2>/dev/null | sed 's/^NFSHomeDirectory:[[:space:]]*//'
  else
    getent passwd "$user" | cut -d: -f6
  fi
}

if [[ "$(id -u)" -eq 0 && -n "${SUDO_USER:-}" && "$SUDO_USER" != "root" ]]; then
  target_user="$SUDO_USER"
elif [[ "$(id -u)" -eq 0 && "$platform" == "Linux" ]]; then
  target_user="oysterun"
elif [[ "$(id -u)" -eq 0 ]]; then
  fail "run this installer from a non-root macOS account; if using sudo, preserve SUDO_USER"
else
  target_user="$(id -un)"
fi

stage="target account"
# BEGIN generated setup input validation
# Canonical read-only setup-file/pre-input validation; also embedded in install.sh.
setup_input_error() { printf '%s\n' "$1" >&2; return 1; }
setup_config_has() {
  local file="$1" key="$2" kind="$3" value
  [[ -f "$file" ]] || return 1
  if [[ "$(uname -s)" == Darwin ]]; then
    local expected="$kind"; [[ "$kind" != direct ]] || expected=string
    value=$(/usr/bin/plutil -extract "$key" raw -expect "$expected" -o - "$file" 2>/dev/null) || return 1
    case "$kind" in bool) return 0;; direct) [[ "$value" == direct ]];; integer) [[ "$value" =~ ^[0-9]+$ ]] && (( value > 0 && value <= 65535 ));; *) [[ "$value" =~ [^[:space:]] ]];; esac
  else
    command -v python3 >/dev/null || { setup_input_error 'Read-only Ubuntu configuration preflight requires python3; no changes made'; return 2; }
    python3 - "$file" "$key" "$kind" <<'PY'
import json,sys
try:
 c=json.load(open(sys.argv[1]));v=c.get(sys.argv[2]);kind=sys.argv[3];ok=isinstance(v,bool) if kind=='bool' else (type(v)==int and 0<v<=65535) if kind=='integer' else v=='direct' if kind=='direct' else isinstance(v,str) and bool(v.strip())
except Exception: ok=False
sys.exit(0 if ok else 1)
PY
  fi
}
# BEGIN generated storage layout validator
# Generated from host-service/storage-layout.mjs. No credential bytes are output.
setup_storage_owned_path() {
  local path="$1" kind="$2" expected_uid="$3" owner
  [[ ! -L "$path" ]] || { setup_input_error 'Host storage path cannot be a symlink'; return 1; }
  [[ -e "$path" ]] || return 0
  if [[ "$kind" == directory ]]; then [[ -d "$path" ]] || { setup_input_error 'Invalid Host storage directory'; return 1; }
  else [[ -f "$path" ]] || { setup_input_error 'Invalid Host storage file'; return 1; }; fi
  if [[ "$(/usr/bin/uname -s)" == Darwin ]]; then owner=$(/usr/bin/stat -f %u "$path") || return 1
  else owner=$(/usr/bin/stat -c %u "$path") || return 1; fi
  [[ "$owner" == "$expected_uid" ]] || { setup_input_error 'Host storage path belongs to another user'; return 1; }
}
setup_storage_version() {
  local root="$1" manifest="$1/state/storage-layout.json" expected='{"config.json":"config/host.json","cloud_identity.json":"credentials/cloud_identity.json","service-control-token.json":"credentials/service-control-token.json","cli-profiles.json":"credentials/cli-profiles.json","voice_input.local.json":"credentials/voice_input.local.json","config.debug.json":"config/debug.json","config.dev.json":"credentials/dashboard.dev.json","params.json":"config/provider-params.json","apns.local.json":"config/apns.json","apns.devices.json":"credentials/apns.devices.json","session-notification-settings.json":"config/session-notification-settings.json","oysterun.sqlite":"data/oysterun.sqlite","routec-tool-events.sqlite":"data/routec-tool-events.sqlite","session-history.json":"data/sessions/session-history.json","session-tags.json":"data/sessions/session-tags.json","session-tag-labels.json":"data/sessions/session-tag-labels.json","routec-matrix-bindings.json":"data/sessions/routec-matrix-bindings.json","desired-open-sessions.json":"state/sessions/desired-open-sessions.json","restart-restore-state.json":"state/lifecycle/restart-restore-state.json","restart-login-gate.json":"state/lifecycle/restart-login-gate.json","update-operation-state.json":"state/lifecycle/update-operation-state.json","update-noticed-version.json":"state/updates/update-noticed-version.json","session_loop_lifecycle.json":"state/loops/session_loop_lifecycle.json","node-npm-runtime-identity.json":"state/installation/node-npm-runtime-identity.json","service-definition-authority.json":"state/installation/service-definition-authority.json","telegram-media-transactions.json":"state/telegram/telegram-media-transactions.json","connectivity/transport-usage-circuits.json":"state/connectivity/transport-usage-circuits.json","connectivity/transport-usage-circuits.json.failsafe":"state/connectivity/transport-usage-circuits.json.failsafe","matrix/homeserver.sqlite":"data/matrix/homeserver.sqlite","matrix/homeserver.db":"data/matrix/homeserver.db","matrix/homeserver.db.delta.jsonl":"data/matrix/homeserver.db.delta.jsonl","matrix/homeserver.sqlite.migration-proof.json":"state/matrix/homeserver.sqlite.migration-proof.json","matrix/homeserver.sqlite.stream-seq-conflicts.json":"state/matrix/homeserver.sqlite.stream-seq-conflicts.json","matrix/homeserver.sqlite.stream-seq-repair.json":"state/matrix/homeserver.sqlite.stream-seq-repair.json","matrix/homeserver.sqlite.migration.lock":"runtime/locks/homeserver.sqlite.migration.lock","matrix/recovery":"state/matrix/recovery","matrix/media":"data/matrix/media","transcripts":"data/transcripts","uploads":"data/uploads","tool_event_details":"data/tool_event_details","apns-runtime-observability.jsonl":"logs/diagnostics/apns-runtime-observability.jsonl","oysterun-matrix-artifacts":"logs/diagnostics/matrix","telemetry/daily-usage.json":"state/telemetry/daily-usage.json","run/host-runtime.json":"runtime/host-runtime.json","run/host-runtime-diagnostics.jsonl":"logs/diagnostics/host-runtime-diagnostics.jsonl","run/stack_readiness.json":"runtime/stack_readiness.json","run/stack_dashboard_credentials.json":"state/installation/stack_dashboard_credentials.json","run/legacy-routec-spike0-synapse-cleanup.json":"state/legacy/legacy-routec-spike0-synapse-cleanup.json","frp/frpc.toml":"credentials/connectivity/frpc.toml","legacy-routec-runtime-env-quarantine":"state/legacy/runtime-env-quarantine","routec-runtime-env.sh":"state/legacy/routec-runtime-env.sh","routec-runtime-env.json":"state/legacy/routec-runtime-env.json","default-agent-config.json":"state/legacy/default-agent-config.json","agent-registry.json":"state/legacy/agent-registry.json","deprovision-confirmation.json":"credentials/cloud/deprovision-confirmation.json","deprovision-recovery.json":"credentials/cloud/deprovision-recovery.json"}' physical ancestor expected_uid="${2:-$(id -u)}"
  setup_storage_owned_path "$root" directory "$expected_uid" || return 1
  ancestor="$root"
  while [[ ! -e "$ancestor" && "$ancestor" != / ]]; do ancestor=$(dirname "$ancestor"); done
  physical=$(cd -P "$ancestor" && pwd) || return 1
  if [[ "$physical" != "$ancestor" && !( "$(/usr/bin/uname -s)" == Darwin && ( "$ancestor" == /var || "$ancestor" == /var/* || "$ancestor" == /tmp || "$ancestor" == /tmp/* ) && "$physical" == "/private$ancestor" ) ]]; then setup_input_error 'Host storage root must be canonical'; return 1; fi
  if [[ -d "$root" ]]; then
    physical=$(cd -P "$root" && pwd) || return 1
    [[ ! -L "$root" ]] || { setup_input_error 'Host storage root must be canonical'; return 1; }
    if [[ "$physical" != "$root" ]]; then
      if [[ "$(uname -s)" == Darwin && ( "$root" == /var/* || "$root" == /tmp/* ) && "$physical" == "/private$root" ]]; then root="$physical"; else setup_input_error 'Host storage root must be canonical'; return 1; fi
    fi
  fi
  setup_storage_owned_path "$root/state" directory "$expected_uid" || return 1
  setup_storage_owned_path "$manifest" file "$expected_uid" || return 1
  [[ ! -L "$root/state" && ! -L "$manifest" ]] || { setup_input_error 'Host storage manifest cannot be a symlink'; return 1; }
  if [[ ! -e "$manifest" ]]; then printf '1\n'; return 0; fi
  [[ -f "$manifest" ]] || { setup_input_error 'Invalid Host storage manifest type'; return 1; }
  if [[ "$(uname -s)" == Darwin ]]; then
    /usr/bin/osascript -l JavaScript -e 'function run(argv) { ObjC.import("Foundation"); const text=$.NSString.stringWithContentsOfFileEncodingError(argv[0],$.NSUTF8StringEncoding,null).js; const m=JSON.parse(text),expected=JSON.parse(argv[2]); if(m.schema!=="oysterun_host_storage_layout" || m.version!==2 || m.root!==argv[1] || m.commit_state!=="committed" || !m.binding || typeof m.binding!=="object" || Array.isArray(m.binding) || typeof m.generation!=="string" || !m.generation || !m.paths || Object.keys(m.paths).length!==Object.keys(expected).length || Object.keys(expected).some(k=>m.paths[k]!==expected[k]))throw Error("invalid storage manifest"); return "2"; }' "$manifest" "$root" "$expected" 2>/dev/null || { setup_input_error 'Invalid or unsupported Host storage manifest'; return 1; }
  else
    command -v python3 >/dev/null || { setup_input_error 'Read-only Ubuntu configuration preflight requires python3; no changes made'; return 1; }
    python3 - "$manifest" "$root" "$expected" <<'PY_STORAGE'
import json,sys
try:
 m=json.load(open(sys.argv[1]));expected=json.loads(sys.argv[3]);assert m['schema']=='oysterun_host_storage_layout' and type(m['version']) in (int,float) and m['version']==2 and m['root']==sys.argv[2] and m['commit_state']=='committed' and isinstance(m['binding'],dict) and isinstance(m['generation'],str) and bool(m['generation']) and m['paths']==expected
except Exception:
 print('Invalid or unsupported Host storage manifest',file=sys.stderr);sys.exit(1)
print(2)
PY_STORAGE
  fi
}
setup_storage_paths() {
  local version
  version=$(setup_storage_version "$1" "${target_uid:-$(id -u)}") || return 1
  SETUP_CONFIG_PATH="$1/config.json"
  SETUP_DASHBOARD_PATH="$1/config.json"
  SETUP_IDENTITY_PATH="$1/cloud_identity.json"
  SETUP_DEBUG_PATH="$1/config.debug.json"
  if [[ "$version" == 2 ]]; then
    SETUP_CONFIG_PATH="$1/config/host.json"
    SETUP_DASHBOARD_PATH="$1/credentials/dashboard.json"
    SETUP_IDENTITY_PATH="$1/credentials/cloud_identity.json"
    SETUP_DEBUG_PATH="$1/config/debug.json"
  fi
}
# END generated storage layout validator
setup_config_ready() {
  local dir="$1" cfg grant
  setup_storage_paths "$dir" || return 1
  cfg="$SETUP_CONFIG_PATH"; grant="$SETUP_DASHBOARD_PATH"
  # P848: Local-first readiness requires local port, Host password, and Default Browse Root.
  # Remote access / Managed Tunnel registration is optional and never blocks local readiness.
  setup_config_has "$cfg" port integer && setup_config_has "$grant" dashboard_password_hash string && setup_config_has "$cfg" default_browse_path string
}
setup_input_validate() {
  set +x
  set +a
  unset setup_input_snapshot
  setup_input_snapshot=''
  local source="$1" uid="$2" config="$3" line key value mode owner missing='' seen='|' name='' root='' password='' consent=''
  export -n password line value
  setup_storage_paths "$config" || return 1
  local cfg="$SETUP_CONFIG_PATH" grant="$SETUP_DASHBOARD_PATH"
  if [[ -f "$cfg" && "$(uname -s)" == Linux ]] && ! command -v python3 >/dev/null; then setup_input_error "Read-only Ubuntu configuration preflight requires python3; no changes made"; return 1; fi
  if [[ -f "$cfg" ]]; then
    if [[ "$(uname -s)" == Darwin ]]; then
      /usr/bin/osascript -l JavaScript -e 'function run(argv) { ObjC.import("Foundation"); const text = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null).js; const value = JSON.parse(text); if (!value || Array.isArray(value) || typeof value !== "object") throw Error("invalid configuration"); return "valid"; }' "$cfg" >/dev/null 2>&1 || { setup_input_error 'Existing configuration is invalid JSON; preserve it and restore the configuration before retrying'; return 1; }
    else
      python3 -c 'import json,sys; value=json.load(open(sys.argv[1])); assert isinstance(value,dict)' "$cfg" >/dev/null 2>&1 || { setup_input_error 'Existing configuration is invalid JSON; preserve it and restore the configuration before retrying'; return 1; }
    fi
  fi
  if [[ -n "$source" ]]; then
    [[ "$source" == /* && -f "$source" && ! -L "$source" ]] || { setup_input_error 'Setup input must be an absolute regular file, not a symlink'; return 1; }
    local parent parent_path="${source%/*}"; [[ -n "$parent_path" ]] || parent_path=/
    parent=$(cd -P "$parent_path" && pwd) || return 1
    [[ "$parent" == "$parent_path" ]] || { setup_input_error "Setup input path must not traverse symlinks"; return 1; }
    exec 9< "$source" || { setup_input_error 'Setup input is not readable'; return 1; }
    local opened=/dev/fd/9; [[ "$(uname -s)" != Linux ]] || opened=/proc/self/fd/9
    if [[ "$(uname -s)" == Darwin ]]; then
      owner=$(/usr/bin/stat -Lf %u "$opened"); mode=$(/usr/bin/stat -Lf %Lp "$opened")
    else
      owner=$(/usr/bin/stat -Lc %u "$opened"); mode=$(/usr/bin/stat -Lc %a "$opened")
    fi
    if ! [[ -f "$opened" && -n "$uid" && "$owner" == "$uid" && ( "$mode" == 600 || "$mode" == 400 ) ]]; then
      exec 9<&-; setup_input_error 'Setup input must belong to the selected source owner and have private permissions (0600 or 0400)'; return 1
    fi
    if IFS= read -r -d '' setup_input_snapshot <&9; then
      exec 9<&-; unset setup_input_snapshot; setup_input_error 'Setup input must be UTF-8 text without NULs'; return 1
    fi
    exec 9<&-
    builtin printf '%s' "$setup_input_snapshot" | /usr/bin/iconv -f UTF-8 -t UTF-8 >/dev/null 2>&1 || { unset setup_input_snapshot; setup_input_error 'Setup input must be UTF-8 text without NULs'; return 1; }
    while IFS= read -r line || [[ -n "$line" ]]; do
      [[ -z "$line" || "$line" == \#* ]] && continue
      [[ "$line" == *=* ]] || { setup_input_error 'Invalid setup input format'; return 1; }
      key=${line%%=*}; value=${line#*=}
      case "$key" in display_name|default_browse_root|dashboard_password|daily_telemetry_enabled|self_hosted_url|self_hosted_sites_url) ;; *) setup_input_error 'Unknown setup input field'; return 1;; esac
      [[ "$seen" != *"|$key|"* ]] || { setup_input_error 'Duplicate setup input field'; return 1; }; seen="$seen$key|"
      case "$key" in
        display_name) name="$value" ;;
        default_browse_root) [[ -z "$value" || "$value" == /* ]] || { setup_input_error 'Setup Browse Root must be absolute'; return 1; }; root="$value" ;;
        dashboard_password) password="$value" ;;
        daily_telemetry_enabled) [[ "$value" == true || "$value" == false ]] || { setup_input_error 'Setup telemetry consent must be true or false'; return 1; }; consent="$value" ;;
        self_hosted_url|self_hosted_sites_url) ;;
      esac
    done < <(builtin printf '%s' "$setup_input_snapshot")
    [[ -z "$root" || -d "$root" ]] || { setup_input_error "Setup Browse Root must be an existing directory"; return 1; }
  fi
  setup_config_ready "$config" && return 0
  setup_config_has "$cfg" display_name string || [[ "$name" =~ [^[:space:]] ]] || missing="$missing display_name"
  setup_config_has "$cfg" default_browse_path string || [[ -n "$root" ]] || missing="$missing default_browse_root"
  setup_config_has "$grant" dashboard_password_hash string || [[ "$password" =~ [^[:space:]] ]] || missing="$missing dashboard_password"
  if ! { setup_config_has "$cfg" daily_telemetry_enabled bool && setup_config_has "$cfg" daily_telemetry_consent_recorded_at string; } && [[ -z "$consent" ]]; then missing="$missing daily_telemetry_enabled"; fi
  [[ -z "$missing" ]] || { setup_input_error "No interactive terminal (TTY) detected. Missing onboarding inputs:$missing. Resume the same command from a terminal or with --setup-input-file /absolute/private-file (chmod 600, with display_name, default_browse_root, dashboard_password, daily_telemetry_enabled=true|false; over SSH use ssh -t)"; return 1; }
}

# Only the invoking-root account-creation branch may emit this memory snapshot.
# Anonymous pipes retain root ownership and read-only access in the target child.
setup_input_emit_for_uid() {
  set +x
  builtin printf 'oysterun-root-setup-v1:%s\n' "$1"
  builtin printf '%s' "$setup_input_snapshot"
}
# END generated setup input validation
require_fresh_onboarding_terminal() {
  local prospective_config="$1" prospective_uid="${2:-${target_uid:-}}"
  if ! $dry_run && ! $install_only && { [[ -n "$setup_input_file" ]] || { [[ ! -t 0 ]] && ! ( : </dev/tty ) 2>/dev/null; }; }; then
    setup_input_validate "$setup_input_file" "$prospective_uid" "$prospective_config" || { onboarding_input_failed=true; fail "onboarding inputs are incomplete or unsafe; no changes made"; }
  fi
}
if [[ "$platform" == "Linux" && "$(id -u)" -eq 0 && "$target_user" == "oysterun" ]] && ! id "$target_user" >/dev/null 2>&1; then
  if ! $dry_run && ! $install_only && [[ -n "$setup_input_file" ]]; then
    setup_input_validate "$setup_input_file" 0 "${config_dir:-${OYSTERUN_CONFIG_DIR:-/home/oysterun/.oysterun}}" || { onboarding_input_failed=true; fail "onboarding inputs are incomplete or unsafe; no changes made"; }
    setup_input_root_memory=true
  else
    require_fresh_onboarding_terminal "${config_dir:-${OYSTERUN_CONFIG_DIR:-/home/oysterun/.oysterun}}"
  fi
  if $dry_run; then
    printf '+ root: useradd --create-home --home-dir /home/oysterun --shell /bin/bash oysterun\n'
  else
    useradd --create-home --home-dir /home/oysterun --shell /bin/bash oysterun
  fi
fi

stage="target identity validation"
if $dry_run && [[ "$target_user" == "oysterun" ]] && ! id "$target_user" >/dev/null 2>&1; then
  target_home="/home/oysterun"
  target_uid="1000"
  target_gid="1000"
  canonical_home="$target_home"
else
  target_home="$(lookup_home "$target_user")" || fail "target account has no home directory"
  [[ "$target_user" != "root" && "$target_home" == /* && "$target_home" != "/" && "$target_home" != "/root" ]] || fail "unsafe target user or home"
  if [[ "$(id -u)" -ne 0 && "${HOME:?HOME is required}" != "$target_home" ]]; then
    fail "HOME does not match the invoking account database home"
  fi
  target_uid="$(id -u "$target_user")" || fail "target user does not exist"
  target_gid="$(id -g "$target_user")" || fail "target user group does not exist"
  [[ "$target_uid" =~ ^[0-9]+$ && "$target_uid" -ne 0 ]] || fail "target user must have a non-root numeric UID"
  [[ -d "$target_home" && ! -L "$target_home" ]] || fail "target home must be an existing non-symlink directory"
  canonical_home="$(cd -P "$target_home" && pwd -P)"
  [[ "$canonical_home" == "$target_home" ]] || fail "target home must already be canonical"
  if [[ "$platform" == "Darwin" ]]; then
    home_uid="$(stat -f %u "$target_home")"
  else
    home_uid="$(stat -c %u "$target_home")"
  fi
  [[ "$home_uid" == "$target_uid" ]] || fail "target home must be owned by the target user"
fi

run_root() {
  if $dry_run; then
    printf '+ root:'
    printf ' %q' "$@"
    printf '\n'
  elif [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

run_user() {
  if $dry_run; then
    printf '+ user %s (HOME=%s):' "$target_user" "$target_home"
    printf ' %q' "$@"
    printf '\n'
  elif [[ "$(id -u)" -eq 0 ]]; then
    if [[ "$platform" == "Darwin" ]]; then
      sudo -H -u "$target_user" env HOME="$target_home" USER="$target_user" LOGNAME="$target_user" "$@"
    else
      runuser -u "$target_user" -- env HOME="$target_home" USER="$target_user" LOGNAME="$target_user" "$@"
    fi
  else
    HOME="$target_home" USER="$target_user" LOGNAME="$target_user" "$@"
  fi
}

capture_user() {
  if [[ "$(id -u)" -eq 0 ]]; then
    if [[ "$platform" == "Darwin" ]]; then
      sudo -H -u "$target_user" env HOME="$target_home" USER="$target_user" LOGNAME="$target_user" "$@"
    else
      runuser -u "$target_user" -- env HOME="$target_home" USER="$target_user" LOGNAME="$target_user" "$@"
    fi
  else
    HOME="$target_home" USER="$target_user" LOGNAME="$target_user" "$@"
  fi
}

if [[ -z "$config_dir" ]]; then
  config_dir="${OYSTERUN_CONFIG_DIR:-$canonical_home/.oysterun}"
fi
[[ "$config_dir" == /* ]] || fail "--config-dir must be absolute"
if [[ -e "$config_dir" ]]; then
  [[ -d "$config_dir" && ! -L "$config_dir" ]] || fail "config path must be a non-symlink directory"
  if [[ "$platform" == "Darwin" ]]; then
    config_uid="$(stat -f %u "$config_dir")"
  else
    config_uid="$(stat -c %u "$config_dir")"
  fi
  [[ "$config_uid" == "$target_uid" ]] || fail "config directory is not owned by the target user"
fi
export OYSTERUN_CONFIG_DIR="$config_dir"
# Invoking-root FILE authority survives account creation, failures and repeats.
# Target-owned files retain their ordinary target-user path below.
if ! $dry_run && ! $install_only && [[ -n "$setup_input_file" && "$setup_input_root_memory" != true && "$platform" == Linux && "$(id -u)" -eq 0 ]] && [[ "$(stat -c %u "$setup_input_file" 2>/dev/null)" == 0 ]]; then
  setup_input_validate "$setup_input_file" 0 "$config_dir" || { onboarding_input_failed=true; fail "onboarding inputs are incomplete or unsafe; no changes made"; }
  setup_input_root_memory=true
fi
if ! $dry_run && ! $install_only && [[ -n "$setup_input_file" && "$setup_input_root_memory" != true ]]; then
  run_user test -r "$setup_input_file" || { onboarding_input_failed=true; fail "setup input is not readable through the target user route; no changes made"; }
fi
if [[ "$setup_input_root_memory" != true ]]; then require_fresh_onboarding_terminal "$config_dir"; fi
if $reinstall && [[ "$config_dir" != "$canonical_home/.oysterun" ]]; then
  fail "--reinstall targets the default user Host only; it cannot remove another stack's service"
fi

stage="installer lock"
state_root="$canonical_home/.local/state/oysterun"
install_lock="$state_root/install.lock"
run_user mkdir -p "$state_root"
if $dry_run; then
  printf '+ acquire exclusive installer lock %q\n' "$install_lock"
else
  if ! run_user mkdir "$install_lock" 2>/dev/null; then
    fail "another Oysterun install, update, or repair is already running"
  fi
  lock_owned=true
fi

if [[ "$platform" == "Darwin" ]]; then
  profile_file="$canonical_home/.zprofile"
else
  profile_file="$canonical_home/.profile"
fi

# P879 Q9-6..Q9-9: macOS shared per-account standalone Core root & Oysterun Host.app
# placement/adoption/CLI-only compatibility classification (Linux completely untouched).
macos_core_root="$canonical_home/Library/Application Support/Oysterun/Core"
macos_native_arch="$architecture"
macos_os_version=""
macos_app_supported=false
macos_app_compat_cli_only=false
macos_app_adopted=false
macos_app_installed=false
macos_app_path=""
macos_system_apps_dir="/Applications"
macos_user_apps_dir="$canonical_home/Applications"

macos_version_ge_13() {
  local ver="$1"
  local major="${ver%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$major" -ge 13 ]]
}

macos_verify_app_bundle() {
  local bundle="$1"
  [[ -d "$bundle" && ! -L "$bundle" ]] || return 1
  local plist="$bundle/Contents/Info.plist"
  [[ -f "$plist" ]] || return 1
  local bid=""
  if [[ -x /usr/bin/plutil ]]; then
    bid="$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$plist" 2>/dev/null || true)"
  else
    bid="$(grep -A1 '<key>CFBundleIdentifier</key>' "$plist" 2>/dev/null | tail -n 1 | sed -E 's/.*<string>([^<]+)<\/string>.*/\1/' || true)"
  fi
  [[ "$bid" == "com.oysterun.host" ]] || return 1
  if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && "${OYSTERUN_INSTALL_TEST_MACOS_SKIP_CODESIGN:-0}" == "1" ]]; then
    return 0
  fi
  if command -v codesign >/dev/null 2>&1; then
    codesign --verify --deep --strict "$bundle" >/dev/null 2>&1 || return 1
    local sig_info=""
    sig_info="$(codesign -dv --verbose=4 "$bundle" 2>&1 || true)"
    printf '%s\n' "$sig_info" | grep -q '^Identifier=com\.oysterun\.host$' || return 1
    printf '%s\n' "$sig_info" | grep -q '^Authority=Apple Root CA$' || return 1
    if ! printf '%s\n' "$sig_info" | grep -q '^Authority=Developer ID Application:'; then
      printf '%s\n' "$sig_info" | grep -q '^Authority=Apple Development:' || return 1
    fi
    local actual_team=""
    actual_team="$(printf '%s\n' "$sig_info" | awk -F= '/^TeamIdentifier=/{print $2; exit}' | tr -d '[:space:]' || true)"
    [[ "$actual_team" =~ ^[A-Z0-9]{10}$ ]] || return 1
    if [[ -n "${OYSTERUN_EXPECTED_MACOS_TEAM_ID:-}" ]]; then
      [[ "$actual_team" == "$OYSTERUN_EXPECTED_MACOS_TEAM_ID" ]] || return 1
    else
      local expected_team_digest="3d5ad6b7a4face73299655c1765cd66f6292857f6ce64e2ea292ac39b5fb19f8"
      local actual_team_digest=""
      if command -v shasum >/dev/null 2>&1; then
        actual_team_digest="$(printf 'oysteruncore-boundary:v1:team_id:%s' "$actual_team" | shasum -a 256 | awk '{print $1}')"
      else
        return 1
      fi
      [[ "$actual_team_digest" == "$expected_team_digest" ]] || return 1
    fi
  else
    return 1
  fi
  return 0
}

macos_resolve_early_channel() {
  local recorded=""
  if [[ -n "$requested_channel_override" ]]; then
    printf '%s' "$requested_channel_override"
    return 0
  fi
  local cfg_candidate=""
  if [[ -f "$config_dir/config/host.json" ]]; then
    cfg_candidate="$config_dir/config/host.json"
  elif [[ -f "$config_dir/config.json" ]]; then
    cfg_candidate="$config_dir/config.json"
  fi
  if [[ -n "$cfg_candidate" && -x /usr/bin/python3 ]]; then
    recorded="$(/usr/bin/python3 -c 'import json,sys
try:
  c=json.load(open(sys.argv[1], encoding="utf-8"))
  v=c.get("oysterun_update_channel","")
  print(v if isinstance(v,str) else "", end="")
except Exception:
  pass' "$cfg_candidate" 2>/dev/null || true)"
  fi
  case "$recorded" in
    beta|"") printf 'beta' ;;
    latest|exact:*) printf '%s' "$recorded" ;;
    *) fail "existing update channel metadata is invalid: $recorded" ;;
  esac
}

macos_standalone_launcher_bin=""
macos_core_node_bin=""
macos_core_cli_path=""
macos_core_app_dir=""
macos_core_version=""
macos_core_provisioned=false
was_first_setup=true
if [[ -f "$config_dir/config/host.json" || -f "$config_dir/config.json" ]]; then
  was_first_setup=false
fi

if [[ "$platform" == "Darwin" ]]; then
  stage="macOS app and shared Core preflight"
  macos_target_channel="$(macos_resolve_early_channel)"
  if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && -n "${OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR:-}" ]]; then
    macos_system_apps_dir="$OYSTERUN_INSTALL_TEST_MACOS_SYSTEM_APPS_DIR"
  fi
  if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && -n "${OYSTERUN_INSTALL_TEST_MACOS_USER_APPS_DIR:-}" ]]; then
    macos_user_apps_dir="$OYSTERUN_INSTALL_TEST_MACOS_USER_APPS_DIR"
  fi
  if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && -n "${OYSTERUN_INSTALL_TEST_MACOS_ARCH:-}" ]]; then
    macos_native_arch="$OYSTERUN_INSTALL_TEST_MACOS_ARCH"
  else
    rosetta_translated="$(sysctl -n sysctl.proc_translated 2>/dev/null || printf '0')"
    hw_arm64="$(sysctl -n hw.optional.arm64 2>/dev/null || printf '0')"
    if [[ "$architecture" == "arm64" || "$rosetta_translated" == "1" || "$hw_arm64" == "1" ]]; then
      macos_native_arch="arm64"
    else
      macos_native_arch="x86_64"
    fi
  fi
  if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && -n "${OYSTERUN_INSTALL_TEST_MACOS_VERSION:-}" ]]; then
    macos_os_version="$OYSTERUN_INSTALL_TEST_MACOS_VERSION"
  else
    macos_os_version="$(sw_vers -productVersion 2>/dev/null || printf '0.0')"
  fi

  if [[ "$macos_native_arch" == "arm64" ]] && macos_version_ge_13 "$macos_os_version"; then
    macos_app_supported=true
    sys_app_candidate="$macos_system_apps_dir/Oysterun Host.app"
    user_app_candidate="$macos_user_apps_dir/Oysterun Host.app"
    sys_app_exists=false
    user_app_exists=false
    [[ -e "$sys_app_candidate" || -L "$sys_app_candidate" ]] && sys_app_exists=true
    [[ -e "$user_app_candidate" || -L "$user_app_candidate" ]] && user_app_exists=true
    # Q9-8: Inspect BOTH /Applications and ~/Applications; refuse ambiguous dual copies
    # or unverified/foreign bundles; adopt a unique verified copy in place; on fresh
    # install prefer writable /Applications else ~/Applications without sudo.
    if [[ "$sys_app_exists" == true && "$user_app_exists" == true ]]; then
      fail "Multiple Oysterun Host.app copies exist at $sys_app_candidate and $user_app_candidate. Remove the duplicate copy before installing."
    elif [[ "$sys_app_exists" == true ]]; then
      if macos_verify_app_bundle "$sys_app_candidate"; then
        macos_app_adopted=true
        macos_app_path="$sys_app_candidate"
        macos_app_installed=true
      else
        fail "Oysterun Host.app at $sys_app_candidate could not be verified (bundle ID, signature, or publisher mismatch). It was not replaced."
      fi
    elif [[ "$user_app_exists" == true ]]; then
      if macos_verify_app_bundle "$user_app_candidate"; then
        macos_app_adopted=true
        macos_app_path="$user_app_candidate"
        macos_app_installed=true
      else
        fail "Oysterun Host.app at $user_app_candidate could not be verified (bundle ID, signature, or publisher mismatch). It was not replaced."
      fi
    elif [[ -d "$macos_system_apps_dir" && -w "$macos_system_apps_dir" ]]; then
      macos_app_path="$sys_app_candidate"
    else
      macos_app_path="$user_app_candidate"
    fi

    if $dry_run; then
      if $macos_app_adopted; then
        printf '+ adopt existing verified Oysterun Host.app at %q (channel: %q, shared Core root: %q)\n' "$macos_app_path" "$macos_target_channel" "$macos_core_root"
      else
        printf '+ install signed Oysterun Host.app at %q without admin prompt (channel: %q, shared Core root: %q)\n' "$macos_app_path" "$macos_target_channel" "$macos_core_root"
      fi
    elif ! $macos_app_adopted; then
      # Isolated test hook for verified .app bundle staging inside TEST_ROOT, OR official DMG install.
      if [[ -n "${OYSTERUN_INSTALL_TEST_MACOS_APP:-}" ]]; then
        [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" ]] || fail "OYSTERUN_INSTALL_TEST_MACOS_APP requires OYSTERUN_INSTALL_TEST_ROOT"
        [[ "$OYSTERUN_INSTALL_TEST_MACOS_APP" == /* && -d "$OYSTERUN_INSTALL_TEST_MACOS_APP" && ! -L "$OYSTERUN_INSTALL_TEST_MACOS_APP" ]] || fail "isolated test macOS app must be an absolute non-symlink directory"
        macos_verify_app_bundle "$OYSTERUN_INSTALL_TEST_MACOS_APP" || fail "Oysterun Host.app at $OYSTERUN_INSTALL_TEST_MACOS_APP could not be verified. It was not replaced."
        run_user mkdir -p "$(dirname "$macos_app_path")"
        ditto "$OYSTERUN_INSTALL_TEST_MACOS_APP" "$macos_app_path.pending"
        macos_verify_app_bundle "$macos_app_path.pending" || { rm -rf "$macos_app_path.pending"; fail "staged Oysterun Host.app failed verification"; }
        mv "$macos_app_path.pending" "$macos_app_path"
        macos_app_installed=true
        printf '  ✓ Installed Oysterun Host.app at %s\n' "$macos_app_path"
      elif [[ -n "${OYSTERUN_INSTALL_TEST_PACKAGE:-}" ]]; then
        # Isolated CLI package verification without a test .app bundle keeps app install explicit.
        :
      else
        stage="macOS Oysterun Host.app installation"
        app_tmp="$(mktemp -d)"
        chmod 700 "$app_tmp"
        artifact_manifest_url="${OYSTERUN_DOWNLOAD_MANIFEST_URL:-https://oysterun.com/manifests/download_artifacts.json}"
        dmg_meta_json="$app_tmp/download_artifacts.json"
        curl --proto '=https' --tlsv1.2 -fsSLo "$dmg_meta_json" "$artifact_manifest_url" || { rm -rf "$app_tmp"; fail "No verified Mac release manifest could be downloaded. No changes were made."; }
        dmg_resolved="$(/usr/bin/python3 - "$dmg_meta_json" "$macos_target_channel" <<'MAC_MANIFEST'
import json, sys
meta = json.load(open(sys.argv[1], encoding="utf-8"))
req = sys.argv[2]
candidates = []
if isinstance(meta.get("channels"), dict):
  ch_key = "stable" if req in ("latest", "stable") else ("beta" if req == "beta" else None)
  if ch_key and isinstance(meta["channels"].get(ch_key), dict):
    candidates.append(meta["channels"][ch_key].get("macos_dmg") or meta["channels"][ch_key])
if isinstance(meta.get("macos_dmg"), dict):
  candidates.append(meta["macos_dmg"])
chosen = None
for d in candidates:
  if not isinstance(d, dict): continue
  if d.get("arch") != "arm64": continue
  ver = str(d.get("version") or "").strip()
  pub = str(d.get("public_path") or "").strip()
  sha = str(d.get("sha256") or "").strip()
  if not (ver and pub and sha): continue
  is_pre = "-" in ver.split("+")[0]
  if req in ("latest", "stable") and is_pre:
    continue
  if req.startswith("exact:") and ver != req[len("exact:"):]:
    continue
  chosen = (pub, sha, ver)
  break
if not chosen:
  sys.exit(1)
print("\t".join(chosen))
MAC_MANIFEST
        )" || { rm -rf "$app_tmp"; fail "No verified arm64 Mac release matches requested channel ($macos_target_channel). No changes were made."; }
        IFS=$'\t' read -r dmg_public_path dmg_expected_sha dmg_version <<< "$dmg_resolved"
        [[ -n "$dmg_public_path" && -n "$dmg_expected_sha" ]] || { rm -rf "$app_tmp"; fail "No verified Mac release is available for arm64 ($macos_target_channel). No changes were made."; }
        dmg_url="https://oysterun.com${dmg_public_path}"
        dmg_file="$app_tmp/oysterun-host.dmg"
        curl --proto '=https' --tlsv1.2 -fsSLo "$dmg_file" "$dmg_url" || { rm -rf "$app_tmp"; fail "Could not download Oysterun Host disk image. No changes were made."; }
        dmg_actual_sha="$(shasum -a 256 "$dmg_file" | awk '{print $1}')"
        [[ "$dmg_actual_sha" == "$dmg_expected_sha" ]] || { rm -rf "$app_tmp"; fail "Downloaded Oysterun Host disk image checksum mismatch. No changes were made."; }
        mount_point="$app_tmp/mnt"
        mkdir -p "$mount_point"
        hdiutil attach -nobrowse -readonly -mountpoint "$mount_point" "$dmg_file" >/dev/null || { rm -rf "$app_tmp"; fail "Could not mount Oysterun Host disk image."; }
        if [[ ! -d "$mount_point/Oysterun Host.app" || -L "$mount_point/Oysterun Host.app" ]] || ! macos_verify_app_bundle "$mount_point/Oysterun Host.app"; then
          hdiutil detach "$mount_point" >/dev/null 2>&1 || true
          rm -rf "$app_tmp"
          fail "Oysterun Host.app inside disk image failed signature or publisher verification. No changes were made."
        fi
        run_user mkdir -p "$(dirname "$macos_app_path")"
        ditto "$mount_point/Oysterun Host.app" "$macos_app_path.pending"
        hdiutil detach "$mount_point" >/dev/null 2>&1 || true
        rm -rf "$app_tmp"
        macos_verify_app_bundle "$macos_app_path.pending" || { rm -rf "$macos_app_path.pending"; fail "Installed Oysterun Host.app failed verification."; }
        mv "$macos_app_path.pending" "$macos_app_path"
        macos_app_installed=true
        printf '  ✓ Verified and installed Oysterun Host.app (%s) at %s\n' "$dmg_version" "$macos_app_path"
      fi
    else
      printf '  ✓ Adopted existing verified Oysterun Host.app at %s\n' "$macos_app_path"
    fi

    # P879 §01-03: Atomically seed/adopt per-account standalone Core at ~/Library/Application Support/Oysterun/Core/
    # from the verified Oysterun Host.app bundle so App, CLI, and LaunchAgent share one pinned version.
    macos_core_node_bin=""
    macos_core_cli_path=""
    macos_core_app_dir=""
    macos_core_version=""
    if ! $dry_run && [[ "$macos_app_installed" == true && -n "$macos_app_path" ]]; then
      app_seed_node="$macos_app_path/Contents/Resources/runtime/bin/node"
      app_seed_cli="$macos_app_path/Contents/Resources/runtime/app/host-service/cli/provision-macos-core.mjs"
      app_seed_launcher="$macos_app_path/Contents/Resources/launcher/oysterun-core-launcher"
      if [[ -x "$app_seed_node" && -f "$app_seed_cli" && -x "$app_seed_launcher" ]]; then
        macos_core_provision_json="$(capture_user env OYSTERUN_PRIVATE_BUNDLED_RUNTIME=1 OYSTERUN_MACOS_CORE_ROOT="$macos_core_root" OYSTERUN_CONFIG_DIR="$config_dir" \
          "$app_seed_node" "$app_seed_cli" \
          --core-root "$macos_core_root" \
          --source-runtime "$macos_app_path/Contents/Resources/runtime" \
          --source-launcher "$app_seed_launcher" \
          --config-dir "$config_dir" \
          --channel "$macos_target_channel" \
          --app-bundle "$macos_app_path")"
        IFS=$'\t' read -r macos_core_node_bin macos_core_cli_path macos_core_app_dir macos_core_version macos_standalone_launcher_bin < <(
          "$app_seed_node" -e 'const d = JSON.parse(process.argv[1]); if (!d.ok || !d.node_bin || !d.cli_path || !d.app_dir) process.exit(1); process.stdout.write([d.node_bin, d.cli_path, d.app_dir, d.version || "", d.launcher_bin || ""].join("\t") + "\n");' "$macos_core_provision_json"
        ) || fail "Could not parse provisioned standalone macOS Core paths."
        [[ -x "$macos_standalone_launcher_bin" ]] || macos_standalone_launcher_bin="$macos_core_root/launcher/oysterun-core-launcher"
        macos_core_provisioned=true
        printf '  ✓ Shared standalone Core ready at %s (%s)\n' "$macos_core_root" "$macos_core_version"
      fi
    fi
  else
    # Q9-7: Explicit CLI-only compatibility mode ONLY for Intel (non-Rosetta) or macOS < 13.
    macos_app_compat_cli_only=true
    printf '  ○ macOS menu bar app is unavailable on this architecture/OS (%s, macOS %s); continuing in CLI + Host compatibility mode without a menu bar icon.\n' "$macos_native_arch" "$macos_os_version"
  fi
fi

if ! $dry_run && [[ "$platform" == "Darwin" && "$macos_core_provisioned" == true && -x "$macos_core_node_bin" && -f "$macos_core_cli_path" && -z "${OYSTERUN_INSTALL_TEST_PACKAGE:-}" ]]; then
  # P879 standalone macOS Core parity: App, CLI launcher, LaunchAgent service, and
  # onboarding ALL use the exact same provisioned standalone Core tree — never a
  # drifting separate npm prefix copy.
  stage="standalone macOS Core selection"
  node_bin="$macos_core_node_bin"
  node_release_dir="$(dirname "$(dirname "$node_bin")")"
  npm_cli="$node_release_dir/lib/node_modules/npm/bin/npm-cli.js"
  node_version="$("$node_bin" -v)"
  managed_runtime_path="$node_release_dir/bin:${PATH:-/usr/local/bin:/usr/bin:/bin}"
  npm_prefix="$canonical_home/.local/npm"
  active_package_root="$macos_core_app_dir"
  active_cli_module="$macos_core_cli_path"
  driver_cli_module="$macos_core_cli_path"
  installed_version="$macos_core_version"
  selected_version="$macos_core_version"
  selected_channel="$macos_target_channel"
  active_cli_usable=true
  setup_storage_paths "$config_dir" || fail "invalid Host storage layout"
  service_running=false
  service_healthy=false
  package_changed=false
  onboard_mode=()
  if [[ -f "$SETUP_CONFIG_PATH" ]]; then
    stage="existing Host service binding"
    staged_status="$(trap - ERR; capture_user env OYSTERUN_PRIVATE_BUNDLED_RUNTIME=1 OYSTERUN_MACOS_CORE_ROOT="$macos_core_root" OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_NODE_BIN="$node_bin" "$macos_standalone_launcher_bin" cli service:status)" || fail "cannot bind the existing Host service; preserve its config/runtime and resolve the reported target mismatch before retrying"
    printf '%s\n' "$staged_status" | grep -q '^health=yes$' && service_healthy=true
    if printf '%s\n' "$staged_status" | grep -q '^loaded=yes$' && printf '%s\n' "$staged_status" | grep -Eq '^pid=[0-9]+$'; then
      service_running=true
    fi
  fi
  if $reinstall; then
    stage="remove existing service while preserving configuration"
    run_user env OYSTERUN_PRIVATE_BUNDLED_RUNTIME=1 OYSTERUN_MACOS_CORE_ROOT="$macos_core_root" OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_RELEASE_STACK=production OYSTERUN_NODE_BIN="$node_bin" \
      "$macos_standalone_launcher_bin" cli uninstall --stack production --keep-config
    service_running=false
    service_healthy=false
  fi
  printf '  ✓ Using shared standalone Core %s (%s) for service & onboarding\n' "$selected_version" "$active_package_root"
else
stage="Oysterun-managed Node.js 22"
runtime_root="$canonical_home/.local/share/oysterun/runtime"
case "$platform:$architecture" in
  Darwin:arm64) node_suffix="darwin-arm64.tar.gz" ;;
  Darwin:x86_64) node_suffix="darwin-x64.tar.gz" ;;
  Linux:arm64|Linux:aarch64) node_suffix="linux-arm64.tar.gz" ;;
  Linux:x86_64) node_suffix="linux-x64.tar.gz" ;;
esac

if $dry_run; then
  node_version="v22.latest"
  node_release_dir="$runtime_root/$node_version"
  node_bin="$node_release_dir/bin/node"
  npm_cli="$node_release_dir/lib/node_modules/npm/bin/npm-cli.js"
  printf '+ download and verify official Node.js 22 %s artifact with SHASUMS256.txt\n' "$node_suffix"
  printf '+ install versioned user-owned runtime at %q\n' "$node_release_dir"
else
  temporary_root="$(mktemp -d)"
  chmod 700 "$temporary_root"
  printf '  Preparing Oysterun-managed Node.js 22 runtime (private to Oysterun; does not modify your PATH or npm config)...\n'
  curl --proto '=https' --tlsv1.2 -fsSLo "$temporary_root/SHASUMS256.txt" https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt
  node_archive="$(awk -v suffix="$node_suffix" 'index($2, suffix) == length($2) - length(suffix) + 1 { print $2; exit }' "$temporary_root/SHASUMS256.txt")"
  [[ -n "$node_archive" ]] || fail "official Node.js 22 checksum manifest has no artifact for this platform"
  node_version="${node_archive%%-$node_suffix}"
  node_release_dir="$runtime_root/$node_version"
  node_bin="$node_release_dir/bin/node"
  npm_cli="$node_release_dir/lib/node_modules/npm/bin/npm-cli.js"
  run_user mkdir -p "$runtime_root"
  if [[ ! -x "$node_bin" ]] || ! "$node_bin" -e 'if (process.versions.node.split(".")[0] !== "22") process.exit(1)'; then
    printf '  Downloading official Node.js %s (%s)...\n' "$node_version" "$node_suffix"
    curl --proto '=https' --tlsv1.2 -fsSLo "$temporary_root/$node_archive" "https://nodejs.org/dist/latest-v22.x/$node_archive"
    expected_sha="$(awk -v file="$node_archive" '$2 == file { print $1; exit }' "$temporary_root/SHASUMS256.txt")"
    if command -v shasum >/dev/null 2>&1; then
      actual_sha="$(shasum -a 256 "$temporary_root/$node_archive" | awk '{print $1}')"
    elif command -v sha256sum >/dev/null 2>&1; then
      actual_sha="$(sha256sum "$temporary_root/$node_archive" | awk '{print $1}')"
    else
      fail "SHA-256 verification tool is required (shasum or sha256sum)"
    fi
    [[ -n "$expected_sha" && "$actual_sha" == "$expected_sha" ]] || fail "official Node.js 22 artifact checksum mismatch"
    tar -xzf "$temporary_root/$node_archive" -C "$temporary_root"
    extracted="$temporary_root/${node_archive%.tar.gz}"
    [[ -x "$extracted/bin/node" && -f "$extracted/lib/node_modules/npm/bin/npm-cli.js" ]] || fail "official Node.js archive is incomplete"
    if [[ "$(id -u)" -eq 0 ]]; then
      rm -rf "$node_release_dir.pending"
      mv "$extracted" "$node_release_dir.pending"
      chown -R "$target_uid:$target_gid" "$node_release_dir.pending"
      mv "$node_release_dir.pending" "$node_release_dir"
    else
      mv "$extracted" "$node_release_dir"
    fi
  fi
  "$node_bin" -e 'if (process.versions.node.split(".")[0] !== "22") process.exit(1)'
  [[ -f "$npm_cli" ]] || fail "managed Node.js runtime does not include npm"
  run_user ln -sfn "$node_release_dir" "$runtime_root/current"
fi
printf '  ✓ Oysterun-managed Node.js 22 verified: %s\n' "$node_version"
managed_runtime_path="$node_release_dir/bin:${PATH:-/usr/local/bin:/usr/bin:/bin}"

stage="release resolution"
npm_prefix="$canonical_home/.local/npm"
active_package_root="$npm_prefix/lib/node_modules/oysterun"
active_cli_module="$active_package_root/bin/oysterun.mjs"
installed_version=""
active_cli_usable=false
if ! $dry_run && [[ -f "$active_package_root/package.json" ]]; then
  installed_version="$(capture_user "$node_bin" -p "require(process.argv[1]).version" "$active_package_root/package.json" 2>/dev/null || true)"
  if [[ -f "$active_cli_module" ]] && capture_user "$node_bin" "$active_cli_module" --version >/dev/null 2>&1; then
    active_cli_usable=true
  fi
fi

recorded_channel=""
setup_storage_paths "$config_dir" || fail "invalid Host storage layout"
if ! $dry_run && [[ -f "$SETUP_CONFIG_PATH" ]]; then
  recorded_channel="$(capture_user "$node_bin" -e 'const fs=require("fs");try{const c=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(typeof c.oysterun_update_channel==="string"?c.oysterun_update_channel:"")}catch{}' "$SETUP_CONFIG_PATH")"
fi
if [[ -n "$requested_channel_override" ]]; then
  requested_spec="$requested_channel_override"
  selected_channel="$requested_channel_override"
else
  case "$recorded_channel" in
    # Public latest cannot yet be set up by this installer, so a Host with no
    # recorded channel uses Beta; an explicit or recorded latest is kept.
    beta|"") requested_spec="beta"; selected_channel="beta" ;;
    exact:*) requested_spec="${recorded_channel#exact:}"; selected_channel="$recorded_channel" ;;
    latest) requested_spec="latest"; selected_channel="latest" ;;
    *) fail "existing update channel metadata is invalid: $recorded_channel" ;;
  esac
fi

if [[ -n "${OYSTERUN_INSTALL_TEST_PACKAGE:-}" ]]; then
  [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && -n "${OYSTERUN_INSTALL_TEST_VERSION:-}" ]] || fail "isolated test package requires TEST_ROOT and TEST_VERSION"
  [[ "$OYSTERUN_INSTALL_TEST_ROOT" == /* && "$OYSTERUN_INSTALL_TEST_PACKAGE" == /* ]] || fail "isolated test paths must be absolute"
  [[ -d "$OYSTERUN_INSTALL_TEST_ROOT" && ! -L "$OYSTERUN_INSTALL_TEST_ROOT" ]] || fail "isolated test root must be a non-symlink directory"
  [[ -f "$OYSTERUN_INSTALL_TEST_PACKAGE" && ! -L "$OYSTERUN_INSTALL_TEST_PACKAGE" ]] || fail "isolated test package must be a regular non-symlink file"
  test_root="$(cd -P "$OYSTERUN_INSTALL_TEST_ROOT" && pwd -P)"
  test_package_dir="$(cd -P "$(dirname "$OYSTERUN_INSTALL_TEST_PACKAGE")" && pwd -P)"
  test_package_path="$test_package_dir/$(basename "$OYSTERUN_INSTALL_TEST_PACKAGE")"
  [[ "$test_package_path" == "$test_root/"* ]] || fail "isolated test package must be contained by TEST_ROOT"
  [[ "$OYSTERUN_INSTALL_TEST_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$ ]] || fail "isolated test version is invalid"
  selected_version="$OYSTERUN_INSTALL_TEST_VERSION"
  selected_channel="beta"
  package_install_spec="$test_package_path"
  printf '+ isolated verification package accepted inside %q\n' "$test_root"
elif $dry_run; then
  selected_version="<resolved-$requested_spec-version>"
  package_install_spec="oysterun@$selected_version"
  printf '+ resolve one exact oysterun@%s package version\n' "$requested_spec"
else
  printf '  Checking latest Oysterun release (%s)...\n' "$requested_spec"
  selected_version="$(capture_user env PATH="$managed_runtime_path" NPM_CONFIG_PREFIX="$npm_prefix" "$node_bin" "$npm_cli" view "oysterun@$requested_spec" version --json | "$node_bin" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);process.stdout.write(Array.isArray(v)?v[v.length-1]:v)})')"
  [[ "$selected_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$ ]] || fail "npm returned an invalid Oysterun version"
  if [[ -n "$installed_version" && -z "$recorded_channel" ]]; then
    comparison="$("$node_bin" -e "$version_compare_script" "$selected_version" "$installed_version")"
    if [[ "$comparison" == "-1" ]]; then
      selected_channel="exact:$installed_version"
      selected_version="$installed_version"
      if ( : </dev/tty ) 2>/dev/null; then
        printf 'This Host runs Oysterun %s.\n' "$installed_version"
        printf 'Public latest is older and would downgrade this persistent Host.\n\n'
        printf '  1) Keep %s and repair this exact version\n' "$installed_version"
        printf '  2) Continue on the Beta channel\n'
        printf '  3) Stop without changes\n\n'
        printf 'Update choice [1]: '
        IFS= read -r downgrade_choice </dev/tty || exit 130
        case "${downgrade_choice:-1}" in
          1) ;;
          2)
            selected_channel="beta"
            selected_version="$(capture_user env PATH="$managed_runtime_path" NPM_CONFIG_PREFIX="$npm_prefix" "$node_bin" "$npm_cli" view oysterun@beta version --json | "$node_bin" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s)))')"
            ;;
          3) fail "stopped before version or service changes" ;;
          *) fail "update choice must be 1, 2, or 3" ;;
        esac
      fi
    fi
  fi
  package_install_spec="oysterun@$selected_version"
fi
printf '  ✓ Oysterun release selected: %s (%s)\n' "$selected_version" "$selected_channel"

stage="verified package staging"
driver_prefix="$canonical_home/.local/share/oysterun/bootstrap/$selected_version"
driver_cli_module="$driver_prefix/lib/node_modules/oysterun/bin/oysterun.mjs"
run_user mkdir -p "$npm_prefix" "$canonical_home/.local/bin" "$driver_prefix"
if $dry_run; then
  printf '+ stage and verify oysterun@%s at %q\n' "$selected_version" "$driver_prefix"
else
  existing_staged_version=""
  if ! $reinstall && [[ -f "$driver_prefix/lib/node_modules/oysterun/package.json" && -f "$driver_cli_module" ]]; then
    existing_staged_version="$(capture_user "$node_bin" -p "require(process.argv[1]).version" "$driver_prefix/lib/node_modules/oysterun/package.json" 2>/dev/null || true)"
  fi
  if [[ "$existing_staged_version" == "$selected_version" ]]; then
    printf '  Reusing verified staged package for oysterun@%s...\n' "$selected_version"
  else
    printf '  Downloading and verifying oysterun@%s (this may take 1-2 minutes on a fresh install)...\n' "$selected_version"
    capture_user env PATH="$managed_runtime_path" NPM_CONFIG_PREFIX="$driver_prefix" "$node_bin" "$npm_cli" install -g "$package_install_spec" --prefer-online --no-audit --no-fund
  fi
  [[ -f "$driver_cli_module" ]] || fail "staged Oysterun CLI is missing"
  staged_version="$(capture_user "$node_bin" -p "require(process.argv[1]).version" "$driver_prefix/lib/node_modules/oysterun/package.json")"
  [[ "$staged_version" == "$selected_version" ]] || fail "staged Oysterun version does not match the selected release"
  capture_user "$node_bin" --input-type=module - "$driver_prefix/lib/node_modules/oysterun" <<'PORT_CAPABILITY'
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const root = process.argv[2];
let capability;
try { capability = await import(pathToFileURL(path.join(root, 'host-service/host-port-resolution.mjs')).href); }
catch { throw new Error('Selected package cannot preserve configured Host ports. Select a published release with this capability on your chosen channel; no service or active package was changed.'); }
if (capability.USER_HOST_PORT_CAPABILITY !== 1) throw new Error('Selected package lacks the required persisted-port capability.');
PORT_CAPABILITY
  if ! $install_only && [[ -n "$setup_input_file" ]]; then
    [[ -f "$driver_prefix/lib/node_modules/oysterun/host-service/setup-input-file.mjs" && -f "$driver_prefix/lib/node_modules/oysterun/tool_scripts/oysterun_setup_input.sh" ]] || fail "Selected package cannot accept --setup-input-file; select a capable release on your chosen channel. No service or active package was changed"
  fi
  capture_user "$node_bin" "$driver_cli_module" --version
  capture_user "$node_bin" -e 'require(process.argv[1]);const Database=require(process.argv[2]);const db=new Database(":memory:");db.prepare("select 1").get();db.close()' "$driver_prefix/lib/node_modules/oysterun/node_modules/node-datachannel" "$driver_prefix/lib/node_modules/oysterun/node_modules/better-sqlite3"
fi
printf '  ✓ Package verified: %s; continuing to Host setup.\n' "$selected_version"

service_running=false
service_healthy=false
if ! $dry_run && [[ -f "$SETUP_CONFIG_PATH" ]]; then
  stage="existing Host service binding"
  # The parent supplies the contextual failure. Bash 3.2 otherwise inherits
  # ERR inside this guarded command substitution and prints recovery twice.
  staged_status="$(trap - ERR; capture_user env OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_NODE_BIN="$node_bin" "$node_bin" "$driver_cli_module" service:status)" || fail "cannot bind the existing Host service; preserve its config/runtime and resolve the reported target mismatch before retrying"
  printf '%s\n' "$staged_status" | grep -q '^health=yes$' && service_healthy=true
  if printf '%s\n' "$staged_status" | grep -q '^loaded=yes$' && printf '%s\n' "$staged_status" | grep -Eq '^pid=[0-9]+$'; then
    service_running=true
  fi
fi

# A stopped Host may still own an interrupted update. Preserve its active
# package and receipts, and use the existing exact staged recovery path before
# considering an ordinary package install. Explicit reinstall has its own
# narrower initial-preflight eligibility checks below.
if ! $dry_run && ! $reinstall && [[ "$service_running" != true && -f "$SETUP_CONFIG_PATH" ]]; then
  retained_blocking="$(capture_user "$node_bin" --input-type=module - "$driver_prefix/lib/node_modules/oysterun" "$config_dir" <<'RETAINED_LIFECYCLE'
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [driver, configDir] = process.argv.slice(2);
const { readUpdateOperationState, isUpdateOperationBlocking } = await import(pathToFileURL(path.join(driver, 'host-service/update-reminder-state.mjs')).href);
process.stdout.write(isUpdateOperationBlocking(readUpdateOperationState({ configDir })) ? 'yes' : 'no');
RETAINED_LIFECYCLE
)"
  if [[ "$retained_blocking" == yes ]]; then
    stage="recover retained lifecycle before package replacement"
    capture_user env OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_RELEASE_STACK=production \
      "$node_bin" "$driver_prefix/lib/node_modules/oysterun/host-service/cli/recover-installer-lifecycle.mjs" "$config_dir" "$active_package_root"
    staged_status="$(capture_user env OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_NODE_BIN="$node_bin" "$node_bin" "$driver_cli_module" service:status)"
    printf '%s\n' "$staged_status" | grep -q '^health=yes$' && service_healthy=true
    if printf '%s\n' "$staged_status" | grep -q '^loaded=yes$' && printf '%s\n' "$staged_status" | grep -Eq '^pid=[0-9]+$'; then
      service_running=true
    fi
    [[ "$service_running" == true && "$service_healthy" == true ]] || fail "retained lifecycle recovery did not restore a healthy bound Host; its package and receipts were preserved"
    installed_version="$(capture_user "$node_bin" -p "require(process.argv[1]).version" "$active_package_root/package.json")"
    active_cli_usable=false
    capture_user "$node_bin" "$active_cli_module" --version >/dev/null && active_cli_usable=true
  fi
fi

if $reinstall; then
  stage="preserve-config reinstall preflight"
  printf 'Reinstall requested: running sessions will stop; saved configuration, Cloud identity, history and Agent folders are preserved.\n'
  if $dry_run; then
    printf '+ verify exact installed Host and reject in-progress or post-mutation recovery before service removal\n'
  else
    [[ "$active_cli_usable" == true && -f "$SETUP_CONFIG_PATH" ]] || fail "--reinstall requires the existing usable CLI and Host configuration"
    reinstall_operation="$(capture_user "$node_bin" --input-type=module - "$driver_prefix/lib/node_modules/oysterun" "$active_package_root" "$config_dir" "$installed_version" "$selected_channel" "$canonical_home" "$target_uid" <<'REINSTALL_PREFLIGHT'
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [driver, active, configDir, version, channel, userHome, uid] = process.argv.slice(2);
const { inspectInstallerReinstall } = await import(pathToFileURL(path.join(driver, 'host-service/installer-recovery-guidance.mjs')).href);
const { operationId } = inspectInstallerReinstall({ configDir, activePackage: active, installedVersion: version, selectedChannel: channel, userHome, uid });
process.stdout.write(operationId);
REINSTALL_PREFLIGHT
)"
  fi
  stage="remove existing service while preserving configuration"
  run_user env OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_RELEASE_STACK=production OYSTERUN_NODE_BIN="$node_bin" \
    "$node_bin" "$active_cli_module" uninstall --stack production --keep-config
  if ! $dry_run && [[ -n "$reinstall_operation" ]]; then
    stage="reconcile stopped initial-preflight failure"
    run_user env OYSTERUN_CONFIG_DIR="$config_dir" "$node_bin" \
      "$driver_prefix/lib/node_modules/oysterun/host-service/cli/reconcile-initial-preflight.mjs" \
      --config-dir "$config_dir" --operation-id "$reinstall_operation"
  fi
  if ! $dry_run; then
    stage="verify stopped Host before package replacement"
    capture_user "$node_bin" --input-type=module - "$driver_prefix/lib/node_modules/oysterun" "$active_package_root" "$config_dir" <<'REINSTALL_STOPPED'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [driver, active, configDir] = process.argv.slice(2);
const load = relative => import(pathToFileURL(path.join(driver, 'host-service', relative)).href);
const { readHostRuntimeMetadata } = await load('host-runtime-diagnostics.mjs');
const { processDefinitelyAbsent } = await load('initial-preflight-recovery.mjs');
const { readUpdateOperationState, isUpdateOperationBlocking } = await load('update-reminder-state.mjs');
const runtime = readHostRuntimeMetadata(configDir);
if (!runtime || runtime.config_dir !== configDir || runtime.stack_name !== 'production' ||
    fs.realpathSync(runtime.repo_root) !== fs.realpathSync(active) || !processDefinitelyAbsent(runtime.pid)) {
  throw new Error('The original Host has not been proven stopped; its active package was not replaced.');
}
if (isUpdateOperationBlocking(readUpdateOperationState({ configDir }))) {
  throw new Error('A lifecycle operation changed during service removal; its evidence and package are preserved.');
}
REINSTALL_STOPPED
  fi
  service_running=false
  service_healthy=false
fi

package_changed=false
onboard_mode=()
[[ "$installed_version" != "$selected_version" ]] && package_changed=true
if [[ "$service_running" == true && "$service_healthy" != true ]]; then
  fail "the existing Host is still running but unhealthy; its package was preserved. Inspect its service logs and use its supported lifecycle recovery before retrying"
fi
if [[ "$service_running" == true && "$package_changed" == true && "$selected_channel" == exact:* ]]; then
  fail "the restored running version differs from the selected exact package; its working package was preserved. Choose a compatible update channel explicitly before retrying"
fi
if [[ "$service_running" == true && "$service_healthy" == true ]]; then
  if [[ "$package_changed" == true && "$selected_channel" != exact:* ]]; then
    onboard_mode+=(--update-required)
  elif [[ "$active_cli_usable" != true ]]; then
    onboard_mode+=(--repair-required)
  fi
else
  stage="active package installation"
  if $dry_run; then
    printf '+ install verified oysterun@%s into active user prefix %q\n' "$selected_version" "$npm_prefix"
  else
    capture_user "$node_bin" "$driver_prefix/lib/node_modules/oysterun/host-service/stopped-user-host-package.mjs" "$config_dir"
    if ! $reinstall && [[ "$installed_version" == "$selected_version" && "$active_cli_usable" == true ]]; then
      printf '  ✓ Active package oysterun@%s is already installed and verified.\n' "$selected_version"
    else
      printf '  Installing oysterun@%s into %s...\n' "$selected_version" "$npm_prefix"
      capture_user env PATH="$managed_runtime_path" NPM_CONFIG_PREFIX="$npm_prefix" "$node_bin" "$npm_cli" install -g "$package_install_spec" --prefer-offline --no-audit --no-fund
    fi
    [[ -f "$active_cli_module" ]] || fail "active Oysterun CLI is missing"
    active_version="$(capture_user "$node_bin" -p "require(process.argv[1]).version" "$active_package_root/package.json")"
    [[ "$active_version" == "$selected_version" ]] || fail "active Oysterun version does not match the selected release"
    capture_user "$node_bin" "$active_cli_module" --version
  fi
  if ! $reinstall && [[ "$package_changed" == true ]]; then
    onboard_mode+=(--package-changed)
  fi
fi
fi

if $reinstall; then
  stage="restore installed Host service"
  if [[ "$platform" == "Darwin" && "$macos_core_provisioned" == true && -x "$macos_standalone_launcher_bin" ]]; then
    run_user env OYSTERUN_PRIVATE_BUNDLED_RUNTIME=1 OYSTERUN_MACOS_CORE_ROOT="$macos_core_root" OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_RELEASE_STACK=production OYSTERUN_NODE_BIN="$node_bin" \
      "$macos_standalone_launcher_bin" cli service:install --stack production
  else
    # Install from the active package, never from the temporary bootstrap prefix.
    # Explicit install recreates launchd and persisted Node/npm identity; start
    # alone would leave macOS in pid-file mode after service uninstall.
    run_user env OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_RELEASE_STACK=production OYSTERUN_NODE_BIN="$node_bin" \
      "$node_bin" "$active_cli_module" service:install --stack production
  fi
fi

stage="command launcher"
launcher_dir="$canonical_home/.local/bin"
launcher_path="$launcher_dir/oysterun"
if [[ "$platform" == "Darwin" && "$macos_core_provisioned" == true && -x "$macos_standalone_launcher_bin" ]]; then
  launcher_text="#!/bin/sh
# Managed by Oysterun installer. Do not edit.
exec \"$macos_standalone_launcher_bin\" cli \"\$@\"
"
else
  launcher_text="#!/bin/sh
# Managed by Oysterun installer. Do not edit.
exec \"$node_bin\" \"$active_cli_module\" \"\$@\"
"
fi
if $dry_run; then
  printf '+ write ownership-checked managed launcher %q\n' "$launcher_path"
else
  if [[ -e "$launcher_path" || -L "$launcher_path" ]]; then
    if [[ -f "$launcher_path" ]] && grep -q 'Managed by Oysterun installer' "$launcher_path"; then
      :
    elif [[ -L "$launcher_path" ]] && [[ "$(readlink "$launcher_path")" == "$npm_prefix/bin/oysterun" || "$(readlink "$launcher_path")" == "$active_cli_module" ]]; then
      rm "$launcher_path"
    else
      fail "refused to replace a foreign command at $launcher_path"
    fi
  fi
  if [[ "$(id -u)" -eq 0 ]]; then
    temporary_launcher="$temporary_root/oysterun-user-launcher"
    printf '%s' "$launcher_text" > "$temporary_launcher"
    run_root install -o "$target_uid" -g "$target_gid" -m 755 "$temporary_launcher" "$launcher_path"
  else
    printf '%s' "$launcher_text" > "$launcher_path"
    chmod 755 "$launcher_path"
  fi
fi

path_has_launcher=false
case ":${PATH:-}:" in *":$launcher_dir:"*) path_has_launcher=true ;; esac
if [[ "$path_has_launcher" != true ]]; then
  IFS=':' read -r -a inherited_path_parts <<< "${PATH:-}"
  # Bash 3.2 treats an empty array as unset under nounset. Preserve zero
  # arguments (not one empty argument), without disabling nounset globally.
  for candidate_dir in ${inherited_path_parts[@]+"${inherited_path_parts[@]}"}; do
    [[ "$candidate_dir" == "/usr/local/bin" || "$candidate_dir" == "/opt/homebrew/bin" ]] || continue
    candidate="$candidate_dir/oysterun"
    if [[ -e "$candidate" || -L "$candidate" ]]; then
      if [[ -f "$candidate" ]] &&
        grep -q 'Managed by Oysterun installer' "$candidate" &&
        {
          ( grep -Fq -- "$node_bin" "$candidate" && grep -Fq -- "$active_cli_module" "$candidate" ) ||
          ( [[ -n "$macos_standalone_launcher_bin" ]] && grep -Fq -- "$macos_standalone_launcher_bin" "$candidate" )
        }; then
        :
      else
        continue
      fi
    fi
    if $dry_run; then
      printf '+ install narrow system launcher %q using sudo only if required\n' "$candidate"
      launcher_path="$candidate"
      path_has_launcher=true
      break
    else
      temporary_launcher="$temporary_root/oysterun-launcher"
      printf '%s' "$launcher_text" > "$temporary_launcher"
      chmod 755 "$temporary_launcher"
      if [[ -w "$candidate_dir" ]]; then
        install -m 755 "$temporary_launcher" "$candidate"
        launcher_path="$candidate"
        path_has_launcher=true
        break
      elif [[ "$(id -u)" -eq 0 ]]; then
        run_root install -m 755 "$temporary_launcher" "$candidate"
        launcher_path="$candidate"
        path_has_launcher=true
        break
      elif ! ( : </dev/tty ) 2>/dev/null; then
        if command -v sudo >/dev/null 2>&1 && sudo -n install -m 755 "$temporary_launcher" "$candidate" 2>/dev/null; then
          launcher_path="$candidate"
          path_has_launcher=true
          break
        fi
        printf '  ○ Keeping user-local launcher at %s (skipped optional sudo in non-interactive mode).\n' "$launcher_path"
        break
      else
        printf '  Oysterun is installed under ~/.local. Placing a small launcher at %s makes `oysterun` available immediately in this shell (sudo is used ONLY for this single launcher file; skip to use %s instead).\n' "$candidate" "$launcher_path"
        if ( trap - ERR; run_root install -m 755 "$temporary_launcher" "$candidate" ); then
          launcher_path="$candidate"
          path_has_launcher=true
          break
        fi
        printf '  ○ Skipped %s; Oysterun launcher remains available at %s.\n' "$candidate" "$launcher_path"
        break
      fi
    fi
  done
fi

if [[ "$modify_path" == true ]]; then
  run_user touch "$profile_file"
  managed_begin="# >>> Oysterun managed PATH >>>"
  managed_end="# <<< Oysterun managed PATH <<<"
  if ! $dry_run; then
    capture_user "$node_bin" -e 'const fs=require("fs"),p=process.argv[1],b=process.argv[2],e=process.argv[3],d=process.argv[4],esc=v=>v.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");let s=fs.readFileSync(p,"utf8");s=s.replace(new RegExp(`\\n?${esc(b)}[\\s\\S]*?${esc(e)}\\n?`,"g"),"\n").replace(/\\s*$/,"");fs.writeFileSync(p,`${s}\n\n${b}\nexport PATH="${d}:$PATH"\n${e}\n`)' "$profile_file" "$managed_begin" "$managed_end" "$launcher_dir"
  fi
  printf '  ✓ PATH configured for future terminals: %s\n' "$profile_file"
else
  printf '  ○ Shell profile unchanged (--no-modify-path)\n'
fi

if [[ "$platform" == "Linux" && -z "${SSH_CONNECTION:-}" && -z "${SSH_CLIENT:-}" && -z "${SSH_TTY:-}" && \
      ( -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" || -n "${XDG_CURRENT_DESKTOP:-}" ) ]]; then
  stage="Linux desktop entry"
  desktop_entry_installer="$active_package_root/tool_scripts/install_linux_desktop_entry.sh"
  if $dry_run; then
    printf '+ install Linux desktop entry for %s via %q\n' "$target_user" "$desktop_entry_installer"
  elif [[ -f "$desktop_entry_installer" ]]; then
    run_user env DISPLAY="${DISPLAY:-}" WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-}" XDG_CURRENT_DESKTOP="${XDG_CURRENT_DESKTOP:-}" \
      bash "$desktop_entry_installer" --dest-home "$canonical_home"
    printf '  ✓ Linux desktop entry installed for %s\n' "$target_user"
  fi
fi

stage="Oysterun onboarding"
onboard_cli_module="$driver_cli_module"
# A staged driver is needed to update an older live Host. Once the selected
# package is active, setup and service rendering must use that durable package.
if [[ "$service_running" != true || ( "$package_changed" != true && "$active_cli_usable" == true ) ]]; then
  onboard_cli_module="$active_cli_module"
fi
if $install_only; then
  printf 'Oysterun files are installed for %s; Host onboarding was intentionally not run (--install-only).\n' "$target_user"
elif $dry_run; then
  if [[ "$platform" == "Darwin" && "$macos_app_compat_cli_only" != true ]]; then
    printf '+ user %s: %q cli onboard --channel %q%s\n' "$target_user" "$macos_core_root/launcher/oysterun-core-launcher" "$selected_channel" "${onboard_mode[*]:+ ${onboard_mode[*]}}"
  else
    printf '+ user %s: %q onboard --channel %q%s\n' "$target_user" "$onboard_cli_module" "$selected_channel" "${onboard_mode[*]:+ ${onboard_mode[*]}}"
  fi
else
  # Reinstall and already-current Hosts intentionally have no mode flags.
  # The guarded expansion also works with macOS system Bash 3.2 and set -u.
  [[ -z "$setup_input_file" ]] || onboard_mode+=(--setup-input-file "$setup_input_file")
  [[ -z "$self_hosted_url" ]] || onboard_mode+=(--self-hosted-url "$self_hosted_url")
  [[ -z "$self_hosted_sites_url" ]] || onboard_mode+=(--self-hosted-sites-url "$self_hosted_sites_url")
  ! $test_self_hosted || onboard_mode+=(--test-self-hosted)
  if [[ "$platform" == "Darwin" && "$macos_core_provisioned" == true && -x "$macos_standalone_launcher_bin" ]]; then
    onboard_command=(env OYSTERUN_PRIVATE_BUNDLED_RUNTIME=1 OYSTERUN_MACOS_CORE_ROOT="$macos_core_root" OYSTERUN_CONFIG_DIR="$config_dir" OYSTERUN_NODE_BIN="$node_bin" "$macos_standalone_launcher_bin" cli onboard --channel "$selected_channel" ${onboard_mode[@]+"${onboard_mode[@]}"})
  else
    onboard_command=(env OYSTERUN_CONFIG_DIR="$config_dir" "$node_bin" "$onboard_cli_module" onboard --channel "$selected_channel" ${onboard_mode[@]+"${onboard_mode[@]}"})
  fi
  if [[ "$setup_input_root_memory" == true ]]; then
    # target_uid is the verified existing or canonically created account UID.
    # Two root-owned anonymous read pipes let onboard and setup independently
    # validate the same snapshot, with no disk copy or secret argv/environment.
    run_user env OYSTERUN_SETUP_INPUT_FD=3 OYSTERUN_SETUP_INPUT_NEXT_FD=4 "${onboard_command[@]}" \
      3< <(setup_input_emit_for_uid "$target_uid") 4< <(setup_input_emit_for_uid "$target_uid")
  elif ( : </dev/tty ) 2>/dev/null; then
    run_user "${onboard_command[@]}" </dev/tty
  else
    run_user "${onboard_command[@]}"
  fi
fi

if [[ "$platform" == "Darwin" && "$macos_app_installed" == true && -n "$macos_app_path" ]]; then
  if $dry_run; then
    if [[ "$config_dir" == "$canonical_home/.oysterun" && "$was_first_setup" == true && -z "${SSH_CONNECTION:-}" && -z "${SSH_CLIENT:-}" && -z "${SSH_TTY:-}" ]]; then
      printf '+ attach menu bar app %q (--attach-only --no-auto-open) after local first interactive setup for default Host\n' "$macos_app_path"
    fi
  elif ! $install_only; then
    # Q9-9: Open menu bar icon immediately ONLY after confirmed local first-time interactive setup
    # for the default Host (~/.oysterun) while the target account owns the foreground macOS GUI console.
    macos_console_user=""
    if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && -n "${OYSTERUN_INSTALL_TEST_CONSOLE_USER:-}" ]]; then
      macos_console_user="$OYSTERUN_INSTALL_TEST_CONSOLE_USER"
    else
      macos_console_user="$(stat -f '%Su' /dev/console 2>/dev/null || true)"
    fi
    macos_interactive_first_setup=false
    if [[ "$was_first_setup" == true && -z "$setup_input_file" && "$setup_input_root_memory" != true ]]; then
      if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && "${OYSTERUN_INSTALL_TEST_INTERACTIVE:-0}" == "1" ]]; then
        macos_interactive_first_setup=true
      elif ( : </dev/tty ) 2>/dev/null; then
        macos_interactive_first_setup=true
      fi
    fi
    if [[ -n "${SSH_CONNECTION:-}" || -n "${SSH_CLIENT:-}" || -n "${SSH_TTY:-}" ]]; then
      printf 'Installed Oysterun Host.app. No menu bar was opened over SSH.\n'
    elif [[ "$config_dir" == "$canonical_home/.oysterun" && "$macos_interactive_first_setup" == true && "$macos_console_user" == "$target_user" ]]; then
      if [[ -n "${OYSTERUN_INSTALL_TEST_ROOT:-}" && -n "${OYSTERUN_INSTALL_TEST_OPEN_LOG:-}" ]]; then
        printf '%s\t--attach-only\t--no-auto-open\n' "$macos_app_path" >> "$OYSTERUN_INSTALL_TEST_OPEN_LOG"
        printf '  ✓ Menu bar app attached: %s\n' "$macos_app_path"
      elif [[ -x /usr/bin/open ]]; then
        if run_user /usr/bin/open -g -a "$macos_app_path" --args --attach-only --no-auto-open >/dev/null 2>&1; then
          printf '  ✓ Menu bar app attached: %s\n' "$macos_app_path"
        else
          printf '  ! Oysterun Host is ready, but the menu bar app did not attach automatically. Open %s from Applications.\n' "$macos_app_path" >&2
        fi
      else
        printf '  ! Oysterun Host is ready, but /usr/bin/open is unavailable to attach %s.\n' "$macos_app_path" >&2
      fi
    fi
  fi
fi

stage="final command verification"
if ! $dry_run; then
  capture_user "$launcher_path" --version
fi
printf '  ✓ Oysterun command verified: %s\n' "$launcher_path"
if [[ "$path_has_launcher" == true ]]; then
  printf 'Current terminal command: oysterun\n'
else
  printf 'Current terminal: export PATH="%s:$PATH"\n' "$launcher_dir"
fi
