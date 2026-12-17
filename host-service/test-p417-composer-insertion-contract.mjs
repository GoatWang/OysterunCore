// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { getCommittedSessionReferenceInsertion } from "../dev/client/session-data/composer-autocomplete-controller.mjs";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("P417 whole-prompt insertions use newlines while inline @ and @@ keep trailing spaces", () => {
  const command = read(
    "dev/client/web-chat/src/app/features/room/CommandAutocomplete.tsx"
  );
  const path = read(
    "dev/client/web-chat/src/app/features/room/RouteCPathAutocomplete.tsx"
  );
  const room = read("dev/client/web-chat/src/app/features/room/RoomInput.tsx");
  const session = read(
    "dev/client/web-chat/src/app/features/room/SessionReferenceAutocomplete.tsx"
  );
  const reference = read(
    "dev/client/web-chat/src/oysterun/OysterunMessageReference.ts"
  );

  assert.match(
    command,
    /routeCCandidate\.source === 'oysterun_builtin'[\s\S]*formatOysterunComposerInsertion/
  );
  assert.match(command, /: `\$\{routeCCandidate\.insertText\} `;/);
  assert.match(
    path,
    /`\$\{formatInsertedPath\(suggestion\.path\)\} `/
  );
  assert.match(room, /formatOysterunComposerInsertion\(insertPath\)/);
  // P523: the path insert is its own undo step, as Refer Message is.
  assert.match(room, /HistoryEditor\.withNewBatch\(editor, \(\) => \{\s*Transforms\.select\(editor, insertTarget\);\s*insertOysterunComposerText/);
  assert.match(room, /getOysterunBootstrappedProductSkillRoot/);
  assert.match(session, /replacementRange, skillRoot/);
  assert.doesNotMatch(session, /OYSTERUN_COMPOSER_INSERTION_NEWLINE/);
  assert.match(reference, /formatOysterunComposerInsertion/);
  assert.equal(getCommittedSessionReferenceInsertion("Alpha"), "@@Alpha ");
});

test("P417 Refer Message always targets the document start without deleting the current selection", () => {
  const composer = read(
    "dev/client/web-chat/src/oysterun/OysterunReferenceComposer.tsx"
  );
  assert.match(composer, /const target = Editor\.start\(editor, \[\]\)/);
  assert.doesNotMatch(composer, /Transforms\.delete/);
});
