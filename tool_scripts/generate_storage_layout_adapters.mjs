import { readFileSync, writeFileSync } from "node:fs";
import { HOST_STORAGE_FAMILIES } from "../host-service/storage-layout.mjs";
const file = new URL("./oysterun_setup_input.sh", import.meta.url);
const begin = "# BEGIN generated storage layout validator";
const end = "# END generated storage layout validator";
const registry = JSON.stringify(HOST_STORAGE_FAMILIES);
const source = `${begin}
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
  local root="$1" manifest="$1/state/storage-layout.json" expected='${registry}' physical ancestor expected_uid="\${2:-$(id -u)}"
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
  if [[ ! -e "$manifest" ]]; then printf '1\\n'; return 0; fi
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
  version=$(setup_storage_version "$1" "\${target_uid:-$(id -u)}") || return 1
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
${end}`;
let current = readFileSync(file, "utf8");
if (current.includes(begin))
  current =
    current.slice(0, current.indexOf(begin)) +
    source +
    current.slice(current.indexOf(end) + end.length);
else
  current = current.replace(
    "setup_config_ready() {",
    source + "\nsetup_config_ready() {"
  );
writeFileSync(file, current);
