// P452: the production-isolation guard runs before any product module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collectBackgroundSearch,
  isExpectedBackgroundSearchStop,
} from "../dev/client/web-chat/src/oysterun/surfaces/search/backgroundMessageSearch.ts";

const cancelledJob = {
  contract: "oysterun.background_message_search.v1",
  job_id: "cancelled-job",
  state: "cancelled",
};

test("a cancelled Host job becomes an expected stop with a writable code", async () => {
  const error = await collectBackgroundSearch({
    initial: cancelledJob,
    read: async () => cancelledJob,
    cancel: () => undefined,
    wait: async () => undefined,
  }).then(
    () => null,
    (reason) => reason
  );

  assert.equal(error?.name, "AbortError");
  assert.equal(error?.code, "SEARCH_ABORTED");
  assert.equal(isExpectedBackgroundSearchStop(error), true);
});

test("a genuine search error is not treated as an expected stop", () => {
  assert.equal(isExpectedBackgroundSearchStop(new Error("Search job not found")), false);
});
