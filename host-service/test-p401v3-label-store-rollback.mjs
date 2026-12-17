// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  SessionTagLabelsStore,
  commitSessionTagSave,
} from "./session-tags.mjs";

// P401 v3 rollback safety (Manager review 1, P412 rollback contract): the category label store that
// this version writes, with case-different tags such as "Review" and "review", stays readable and
// writable by the published 1.6.0-beta.31 Host, and this version still reads the store afterwards.
const RELEASE = "v1.6.0-beta.31";
const repo = new URL("../", import.meta.url).pathname;

// The published release's own tag module, taken from the release tag (it imports only these two).
async function releaseTagModule() {
  const dir = join(mkdtempSync(join(tmpdir(), "p401v3-beta31-")), "host-service");
  mkdirSync(dir, { recursive: true });
  for (const file of ["session-tags.mjs", "atomic-file.mjs", "storage-layout.mjs"]) {
    const source = execFileSync("git", ["-C", repo, "show", `${RELEASE}:host-service/${file}`], {
      encoding: "utf8",
    });
    writeFileSync(join(dir, file), source);
  }
  return import(pathToFileURL(join(dir, "session-tags.mjs")).href);
}

const owner = (id, tags) => ({ session_id: id, tags });

test("P401 v3 label store: beta.31 reads and saves a store written with Review and review, and v3 reads it back", async () => {
  const root = mkdtempSync(join(tmpdir(), "p401v3-labels-rollback-"));
  const store = new SessionTagLabelsStore(root);
  const owners = [owner("a", ["Review", "Tunnel"]), owner("b", ["review"])];
  store.recordSuccessfulSave(["Review", "Tunnel"], owners);
  store.recordSuccessfulSave(["review"], owners);
  const v3 = store.labelsFor(owners);
  assert.equal(v3.storeError, undefined);
  assert.equal(v3.get("Review"), "Review");
  assert.equal(v3.get("review"), "review");

  // Rollback: the published release uses the same file.
  const release = await releaseTagModule();
  const old = new release.SessionTagLabelsStore(root);
  assert.doesNotThrow(() => old.read(), "beta.31 reads the store");
  const oldLabels = old.labelsFor(owners);
  assert.equal(oldLabels.storeError, undefined, "beta.31 reports no label store error");
  // beta.31 has one group for Review/review; its label is the latest save.
  assert.equal(oldLabels.get("review"), "review");
  assert.equal(oldLabels.get("tunnel"), "Tunnel");
  let saved = null;
  assert.doesNotThrow(() =>
    release.commitSessionTagSave({
      tags: ["Tunnel", "Other"],
      writeTags: (tags) => {
        saved = tags;
        owners[0].tags = ["Review", ...tags];
      },
      rollbackTags: () => {},
      store: old,
      owners: () => owners,
    })
  , "beta.31 saves a tag on the store written by v3");
  assert.deepEqual(saved, ["Tunnel", "Other"]);
  assert.equal(old.labelsFor(owners).storeError, undefined);

  // Upgrade again: this version reads what beta.31 wrote and keeps both case groups.
  const again = new SessionTagLabelsStore(root);
  const back = again.labelsFor(owners);
  assert.equal(back.storeError, undefined, "v3 reads the store beta.31 wrote");
  assert.equal(back.get("Review"), "Review");
  assert.equal(back.get("review"), "review");
  assert.equal(back.get("Other"), "Other");
  assert.doesNotThrow(() =>
    commitSessionTagSave({
      tags: ["review", "Docs"],
      writeTags: (tags) => {
        owners[1].tags = tags;
      },
      rollbackTags: () => {},
      store: again,
      owners: () => owners,
    })
  );
  assert.equal(again.labelsFor(owners).get("Docs"), "Docs");
  // And beta.31 once more after that save.
  assert.equal(old.labelsFor(owners).storeError, undefined);
  assert.doesNotThrow(() => old.recordSuccessfulSave(["Docs"], owners));
});

test("P401 v3 label store: the file keeps the beta.31 form in `labels` and the per-case labels in `case_labels`", () => {
  const root = mkdtempSync(join(tmpdir(), "p401v3-labels-form-"));
  const store = new SessionTagLabelsStore(root);
  const owners = [owner("a", ["Review"]), owner("b", ["review"])];
  store.recordSuccessfulSave(["Review"], owners);
  store.recordSuccessfulSave(["review"], owners);
  const file = JSON.parse(readFileSync(store.path, "utf8"));
  assert.deepEqual(Object.keys(file.labels), ["review"]);
  assert.equal(file.labels.review.label, "review", "the earlier form keeps the latest spelling");
  assert.deepEqual(Object.keys(file.case_labels).sort(), ["Review", "review"]);
  assert.equal(file.case_labels.Review.label, "Review");
  // A store from the earlier version alone (no case_labels) still reads; labels move to their identity.
  writeFileSync(
    store.path,
    JSON.stringify({ contract: "oysterun.session_tag_labels.v1", sequence: 1, labels: { review: { label: "Review", sequence: 1 } } })
  );
  const labels = store.labelsFor([owner("a", ["Review"]), owner("b", ["review"])]);
  assert.equal(labels.storeError, undefined);
  assert.equal(labels.get("Review"), "Review");
  assert.equal(labels.get("review"), "review");
});
