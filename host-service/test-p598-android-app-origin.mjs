// P598: the Android App's pages run at https://localhost; the Host accepts its auth-loss diagnostics like the iOS
// App's capacitor://localhost, and still refuses any other cross-origin page.
import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedRouteCAuthLossDiagnosticOrigin } from "./matrix-facade.mjs";

const HOST = "https://h-example.tunnel.oysterun.com";

test("App start screens and same-origin pages may report auth-loss diagnostics", () => {
  for (const origin of [null, HOST, "capacitor://localhost", "ionic://localhost", "https://localhost"]) {
    assert.equal(isAllowedRouteCAuthLossDiagnosticOrigin(origin, HOST), true, String(origin));
  }
});

test("other origins are refused, including look-alikes of the App origin", () => {
  for (const origin of [
    "http://localhost",
    "https://localhost:8443",
    "https://localhost.evil.example",
    "https://evil.example",
    "capacitor://evil",
  ]) {
    assert.equal(isAllowedRouteCAuthLossDiagnosticOrigin(origin, HOST), false, origin);
  }
});
