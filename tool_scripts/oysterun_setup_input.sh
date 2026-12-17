#!/usr/bin/env bash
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
  local dir="$1" cfg grant identity
  setup_storage_paths "$dir" || return 1
  cfg="$SETUP_CONFIG_PATH"; grant="$SETUP_DASHBOARD_PATH"; identity="$SETUP_IDENTITY_PATH"
  setup_config_has "$cfg" port integer && setup_config_has "$grant" dashboard_password_hash string && setup_config_has "$cfg" default_browse_path string || return 1
  # Ready means registered with a formal Tunnel URL; there is no Direct mode.
  setup_config_has "$cfg" managed_endpoint string &&
    { setup_config_has "$identity" device_id string || setup_config_has "$identity" host_id string || setup_config_has "$cfg" device_id string || setup_config_has "$cfg" host_id string; } &&
    { setup_config_has "$identity" device_token string || setup_config_has "$identity" host_credential string || setup_config_has "$cfg" device_token string || setup_config_has "$cfg" host_credential string; }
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
      case "$key" in display_name|default_browse_root|dashboard_password|daily_telemetry_enabled) ;; *) setup_input_error 'Unknown setup input field'; return 1;; esac
      [[ "$seen" != *"|$key|"* ]] || { setup_input_error 'Duplicate setup input field'; return 1; }; seen="$seen$key|"
      case "$key" in
        display_name) name="$value" ;;
        default_browse_root) [[ -z "$value" || "$value" == /* ]] || { setup_input_error 'Setup Browse Root must be absolute'; return 1; }; root="$value" ;;
        dashboard_password) password="$value" ;;
        daily_telemetry_enabled) [[ "$value" == true || "$value" == false ]] || { setup_input_error 'Setup telemetry consent must be true or false'; return 1; }; consent="$value" ;;
      esac
    done < <(builtin printf '%s' "$setup_input_snapshot")
    [[ -z "$root" || -d "$root" ]] || { setup_input_error "Setup Browse Root must be an existing directory"; return 1; }
  fi
  setup_config_ready "$config" && return 0
  setup_config_has "$cfg" display_name string || [[ "$name" =~ [^[:space:]] ]] || missing="$missing display_name"
  setup_config_has "$cfg" default_browse_path string || [[ -n "$root" ]] || missing="$missing default_browse_root"
  setup_config_has "$grant" dashboard_password_hash string || [[ "$password" =~ [^[:space:]] ]] || missing="$missing dashboard_password"
  if ! { setup_config_has "$cfg" daily_telemetry_enabled bool && setup_config_has "$cfg" daily_telemetry_consent_recorded_at string; } && [[ -z "$consent" ]]; then missing="$missing daily_telemetry_enabled"; fi
  [[ -z "$missing" ]] || { setup_input_error "Missing onboarding inputs:$missing. Resume the same command from a terminal or with --setup-input-file /absolute/private-file"; return 1; }
}

# Only the invoking-root account-creation branch may emit this memory snapshot.
# Anonymous pipes retain root ownership and read-only access in the target child.
setup_input_emit_for_uid() {
  set +x
  builtin printf 'oysterun-root-setup-v1:%s\n' "$1"
  builtin printf '%s' "$setup_input_snapshot"
}
