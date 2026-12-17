// P492: the Host logs one line per composer send naming what sent it, with
// enumerated values and booleans only, never message text.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { routeCSendSourceLogLine } from "./matrix-facade.mjs";

test("send source log line", () => {
  const decision = { action: "newline", ios_app: true, hardware_keyboard: false, touch: true, submit_with_bare_enter: false, mod: false, extra: "secret" };
  assert.equal(
    routeCSendSourceLogLine({ correlation: { send_source: "enter", client_request_id: "routec_client_1", enter_decision: decision }, hostSessionId: "s-1" }),
    "[routec-send] source=enter session=s-1 client_request_id=routec_client_1 enter=action=newline ios_app=true hardware_keyboard=false touch=true submit_with_bare_enter=false mod=false"
  );
  for (const source of ["button", "mod_enter", "menu", "voice"]) {
    assert.match(routeCSendSourceLogLine({ correlation: { send_source: source }, hostSessionId: "s" }), new RegExp(`source=${source} .* enter=none$`));
  }
  const hostile = routeCSendSourceLogLine({
    correlation: { send_source: "enter\nsecret", client_request_id: "a b\nsecret", enter_decision: { action: "hello secret" } },
    hostSessionId: "x\ny",
  });
  assert.doesNotMatch(hostile, /secret|\n/, "nothing outside the enumerated values reaches the log");
  assert.match(hostile, /source=unknown session=none client_request_id=none enter=action=newline/);
  assert.match(routeCSendSourceLogLine({ correlation: undefined }), /source=unknown .* enter=none$/);
});
