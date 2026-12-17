// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

function readRepoFile(relativePath) {
  return readFileSync(join(__dirname, "..", relativePath), "utf-8");
}

const routeCPathAutocompleteSource = readRepoFile(
  "dev/client/web-chat/src/app/features/room/RouteCPathAutocomplete.tsx"
);
const roomInputSource = readRepoFile(
  "dev/client/web-chat/src/app/features/room/RoomInput.tsx"
);
const editorUtilsSource = readRepoFile(
  "dev/client/web-chat/src/app/components/editor/utils.ts"
);
const hostClientSource = readRepoFile(
  "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"
);

assert(
  !roomInputSource.includes("rememberOysterunRouteCRecentPath"),
  "Route C composer and Insert Path handoff must not write recent path memory"
);

const prevAutocompleteStart = editorUtilsSource.indexOf(
  "export const getPrevAutocompleteRange"
);
const prevAutocompleteEnd = editorUtilsSource.indexOf(
  "export const isEmptyEditor",
  prevAutocompleteStart
);
const prevAutocompleteSource = editorUtilsSource.slice(
  prevAutocompleteStart,
  prevAutocompleteEnd
);

assert(
  prevAutocompleteSource.includes("cursorPoint.path.slice(0, 1)") &&
    prevAutocompleteSource.includes("Editor.start(editor, blockPath)") &&
    !prevAutocompleteSource.includes("Editor.start(editor, [])"),
  "Route C @path active-token detection must stay scoped to the cursor's current Slate block instead of joining previous composer lines"
);

assert(
  !hostClientSource.includes("rememberOysterunRouteCRecentPath") &&
    !hostClientSource.includes("recentPaths:") &&
    !hostClientSource.includes("recent_paths?:") &&
    !hostClientSource.includes("ROUTE_C_RECENT_PATH_LIMIT"),
  "web-chat Host client must isolate old recent_paths storage from composer @path behavior"
);

assert(
  routeCPathAutocompleteSource.includes("getRelativeBrowseQueryTarget") &&
    routeCPathAutocompleteSource.includes("resolveRelativePathAgainstBase") &&
    routeCPathAutocompleteSource.includes(
      "normalized === '..' || normalized === '../'"
    ) &&
    routeCPathAutocompleteSource.includes(
      "resolveRelativePathAgainstBase(sessionCwd, '..')"
    ),
  "@.. and @../ must resolve through parent-relative live browse, not literal recent-path matching"
);

assert(
  routeCPathAutocompleteSource.includes("path: '/'") &&
    routeCPathAutocompleteSource.includes("query: normalized.slice(1)") &&
    routeCPathAutocompleteSource.includes("listOysterunRouteCBrowseEntries"),
  "@/ must continue to use the Host /dev/folders live browse path"
);

assert(
  routeCPathAutocompleteSource.includes("kind: 'directory' | 'file'") &&
    !routeCPathAutocompleteSource.includes("| 'path'") &&
    !routeCPathAutocompleteSource.includes("kind: 'path'"),
  "Route C @path suggestion kind must be live directory/file truth, not generic path"
);

assert(
  routeCPathAutocompleteSource.includes(
    "suggestion.kind === 'directory' ? Icons.Explore : Icons.File"
  ) &&
    routeCPathAutocompleteSource.includes(
      "data-oysterun-path-kind={suggestion.kind}"
    ) &&
    routeCPathAutocompleteSource.includes(
      "ensureDirectorySuffix(getPathBasename"
    ) &&
    routeCPathAutocompleteSource.includes(
      "formatOpenDirectoryToken(suggestion.path)"
    ) &&
    routeCPathAutocompleteSource.includes("requestRefresh()"),
  "directory suggestions must render distinctly and keep autocomplete active with a trailing slash"
);

assert(
  routeCPathAutocompleteSource.includes("sourceLabel: 'Current Folder'") &&
    routeCPathAutocompleteSource.includes(
      "id: `current-folder:${browsePath}`"
    ) &&
    routeCPathAutocompleteSource.includes("action: 'select-current-folder'") &&
    routeCPathAutocompleteSource.includes("Select current folder") &&
    routeCPathAutocompleteSource.includes("currentFolderSelectable") &&
    !routeCPathAutocompleteSource.includes("sourceLabel: 'Parent Folder'") &&
    !routeCPathAutocompleteSource.includes("parentSuggestionEnabled"),
  "confirmed folders must expose Select current folder and must not fall back to stale parent-folder looping"
);

assert(
  routeCPathAutocompleteSource.includes("findExactDirectoryEntry") &&
    routeCPathAutocompleteSource.includes("target.exactDirectoryAutoEnter") &&
    routeCPathAutocompleteSource.includes("exactDirectory.path"),
  "@folder and @~/folder must auto-enter exact live directory matches instead of stopping at a one-row suggestion"
);

assert(
  routeCPathAutocompleteSource.includes(
    "queryPath === '~' || queryPath === '~/'"
  ) &&
    routeCPathAutocompleteSource.includes(
      "filterBrowseEntries(finalPage.entries, target.excludePath)"
    ) &&
    routeCPathAutocompleteSource.includes("excludePath: sessionCwd"),
  "@, @~, and @.. must not surface noisy self/parent user-home entries unless explicitly browsed"
);

assert(
  !routeCPathAutocompleteSource.includes("suppressParentSuggestion") &&
    routeCPathAutocompleteSource.includes(
      "message: 'No matching files or folders.'"
    ),
  "P46 must show no-match copy only for filtered misses and avoid empty-folder disabled rows"
);

assert(
  routeCPathAutocompleteSource.includes("evt.key === 'ArrowDown'") &&
    routeCPathAutocompleteSource.includes("evt.key === 'ArrowUp'") &&
    routeCPathAutocompleteSource.includes(
      "evt.key === 'Enter' || evt.key === 'Tab'"
    ) &&
    routeCPathAutocompleteSource.includes(
      "handlePathSelection(pathSuggestions[selectedPathIndex]"
    ) &&
    routeCPathAutocompleteSource.includes("selectedPathIdRef") &&
    !routeCPathAutocompleteSource.includes(
      ".focus({ preventScroll: true })"
    ) &&
    routeCPathAutocompleteSource.includes("data-oysterun-path-active"),
  "web @path autocomplete must retain editor focus, navigate by stable option identity, and let Enter/Tab activate the active option"
);

assert(
  routeCPathAutocompleteSource.includes("if (!normalizedQuery) return;"),
  "empty @ must be driven by live current-folder entries, not current session/explorer/preview seed paths"
);

console.log("  PASS  P46 @path recent-path removal boundary");
