import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  APP_ACCOUNT_BIND_RETURN_URL,
  buildHostAccountReturnUrl,
  startHostAccountBinding,
} from "./host-account-binding.mjs";

test("P814: buildHostAccountReturnUrl supports controlled oysterun://account-bind and keeps desktop web unchanged", () => {
  assert.equal(
    buildHostAccountReturnUrl({
      clientKind: "app",
      returnOrigin: "https://demo-host.tunnel.oysterun.com",
    }),
    APP_ACCOUNT_BIND_RETURN_URL
  );
  assert.equal(
    buildHostAccountReturnUrl({
      returnUrl: APP_ACCOUNT_BIND_RETURN_URL,
      returnOrigin: "https://demo-host.tunnel.oysterun.com",
    }),
    APP_ACCOUNT_BIND_RETURN_URL
  );
  assert.equal(
    buildHostAccountReturnUrl({
      clientKind: "app",
      returnUrl: APP_ACCOUNT_BIND_RETURN_URL,
    }),
    APP_ACCOUNT_BIND_RETURN_URL
  );

  // Desktop / mobile web browsers keep exact existing return URL.
  assert.equal(
    buildHostAccountReturnUrl({
      returnOrigin: "https://demo-host.tunnel.oysterun.com",
    }),
    "https://demo-host.tunnel.oysterun.com/app/settings?account_bind_return=1"
  );

  // Arbitrary oysterun:// deep links must be rejected with 400 invalid_return_url.
  assert.throws(
    () =>
      buildHostAccountReturnUrl({
        clientKind: "app",
        returnUrl: "oysterun://evil/redirect",
      }),
    (err) => err?.code === "invalid_return_url" && err?.httpStatus === 400
  );
  assert.throws(
    () =>
      buildHostAccountReturnUrl({
        returnUrl: "oysterun://other/path",
      }),
    (err) => err?.code === "invalid_return_url" && err?.httpStatus === 400
  );
});

test("P814: startHostAccountBinding sends oysterun://account-bind to Cloud when clientKind=app", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "p814-host-bind-"));
  const prevConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = scratch;
  try {
    mkdirSync(scratch, { recursive: true });
    writeFileSync(
      join(scratch, "config.json"),
      JSON.stringify({
        port: 19814,
        display_name: "P814 Test Host",
        managed_endpoint: "https://p814.tunnel.oysterun.com",
      })
    );
    writeFileSync(
      join(scratch, "cloud_identity.json"),
      JSON.stringify({
        host_id: "host-p814-1",
        host_credential: "tok-p814-secret",
      })
    );

    const captured = [];
    const fakeFetch = async (url, init) => {
      captured.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            login_url: "https://api.oysterun.com/account/login?intent=bind&bind_code=abc",
            host_id: "host-p814-1",
            expires_at: "2026-12-15T00:00:00Z",
            expires_in_seconds: 600,
          }),
      };
    };

    const appResult = await startHostAccountBinding({
      clientKind: "app",
      returnUrl: APP_ACCOUNT_BIND_RETURN_URL,
      returnOrigin: "https://p814.tunnel.oysterun.com",
      fetchFn: fakeFetch,
    });
    assert.equal(appResult.return_url, APP_ACCOUNT_BIND_RETURN_URL);
    assert.equal(captured[0].body.return_url, APP_ACCOUNT_BIND_RETURN_URL);

    const webResult = await startHostAccountBinding({
      returnOrigin: "https://p814.tunnel.oysterun.com",
      fetchFn: fakeFetch,
    });
    assert.equal(
      webResult.return_url,
      "https://p814.tunnel.oysterun.com/app/settings?account_bind_return=1"
    );
    assert.equal(
      captured[1].body.return_url,
      "https://p814.tunnel.oysterun.com/app/settings?account_bind_return=1"
    );
  } finally {
    if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
    rmSync(scratch, { recursive: true, force: true });
  }
});
