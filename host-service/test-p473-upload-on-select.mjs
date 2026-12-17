// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const mediaRoot = mkdtempSync(join(tmpdir(), "oysterun-p473-media-"));
process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT = mediaRoot;
const {
  ROUTEC_MATRIX_UNSENT_MEDIA_TTL_MS,
  claimRouteCMatrixUnsentMedia,
  createRouteCMatrixMediaUpload,
  deleteRouteCMatrixUnsentMedia,
  readRouteCMatrixMediaStore,
  resolveRouteCMatrixMediaContentUri,
  sweepExpiredRouteCMatrixUnsentMedia,
} = await import("./routec-matrix-media-store.mjs");
test.after(() => rmSync(mediaRoot, { recursive: true, force: true }));

const binding = { host_session_id: "session-a", matrix_room_id: "!a:oysterun.local" };
const otherRoom = { host_session_id: "session-b", matrix_room_id: "!b:oysterun.local" };
let serial = 0;
const upload = ({ key = `oysterun-unsent-${(serial += 1)}`, unsent = true, body = "bytes", owner = binding } = {}) => ({
  key,
  ...createRouteCMatrixMediaUpload({
    bodyBuffer: Buffer.from(body),
    filename: "photo.png",
    contentType: "image/png",
    binding: owner,
    idempotencyKey: key,
    unsent,
  }),
});
const stored = (contentUri) => readRouteCMatrixMediaStore().media_by_content_uri[contentUri];
const afterTtl = () => Date.now() + ROUTEC_MATRIX_UNSENT_MEDIA_TTL_MS + 1000;

test("removing an unsent upload deletes its bytes and index entries", () => {
  const { key, entry } = upload();
  assert.equal(existsSync(entry.saved_path), true);
  assert.deepEqual(deleteRouteCMatrixUnsentMedia({ idempotencyKey: key, binding }), { removed: true });
  assert.equal(existsSync(entry.saved_path), false);
  assert.equal(stored(entry.content_uri), undefined);
  assert.equal(readRouteCMatrixMediaStore().media_by_idempotency_key[key], undefined);
  assert.throws(() => resolveRouteCMatrixMediaContentUri({ contentUri: entry.content_uri, binding }), { status: 404 });
});

test("another Session cannot remove an upload", () => {
  const { key, entry } = upload();
  assert.throws(() => deleteRouteCMatrixUnsentMedia({ idempotencyKey: key, binding: otherRoom }), { status: 403 });
  assert.equal(existsSync(entry.saved_path), true);
});

test("a sent upload can be neither removed nor expired", () => {
  const { key, entry } = upload();
  assert.equal(claimRouteCMatrixUnsentMedia({ contentUris: [entry.content_uri], binding }), 1);
  assert.throws(() => deleteRouteCMatrixUnsentMedia({ idempotencyKey: key, binding }), { status: 409 });
  sweepExpiredRouteCMatrixUnsentMedia({ now: afterTtl() });
  assert.equal(existsSync(entry.saved_path), true);
  assert.equal(stored(entry.content_uri).unsent_expires_at, undefined);
});

test("a send from another Session does not claim the upload", () => {
  const { entry } = upload();
  assert.equal(claimRouteCMatrixUnsentMedia({ contentUris: [entry.content_uri], binding: otherRoom }), 0);
  assert.ok(stored(entry.content_uri).unsent_expires_at);
});

test("an upload that finishes after its removal is refused", () => {
  const key = "oysterun-unsent-removed-first";
  assert.deepEqual(deleteRouteCMatrixUnsentMedia({ idempotencyKey: key, binding }), { removed: false });
  assert.throws(() => upload({ key }), { status: 409 });
  assert.equal(readRouteCMatrixMediaStore().media_by_idempotency_key[key], undefined);
});

test("a retry after a lost response returns the same upload", () => {
  const first = upload();
  const again = upload({ key: first.key });
  assert.equal(again.entry.content_uri, first.entry.content_uri);
  assert.equal(again.response_body.routec_media_idempotent_reuse, true);
});

test("the sweep removes only unsent uploads past 24 hours", () => {
  const unsent = upload();
  const ordinary = upload({ unsent: false });
  assert.ok(Date.parse(stored(unsent.entry.content_uri).unsent_expires_at) > Date.now() + ROUTEC_MATRIX_UNSENT_MEDIA_TTL_MS - 60_000);
  sweepExpiredRouteCMatrixUnsentMedia();
  assert.equal(existsSync(unsent.entry.saved_path), true, "younger than 24 hours");
  assert.ok(sweepExpiredRouteCMatrixUnsentMedia({ now: afterTtl() }) >= 1);
  assert.equal(existsSync(unsent.entry.saved_path), false);
  assert.equal(stored(unsent.entry.content_uri), undefined);
  assert.equal(existsSync(ordinary.entry.saved_path), true, "uploads not made on select never expire");
  assert.equal(stored(ordinary.entry.content_uri).unsent_expires_at, undefined);
});

test("uploading again after the sweep restores the same content URI", () => {
  const first = upload();
  sweepExpiredRouteCMatrixUnsentMedia({ now: afterTtl() });
  const again = upload({ key: first.key });
  assert.equal(again.entry.content_uri, first.entry.content_uri);
  assert.equal(existsSync(again.entry.saved_path), true);
});

test("an unsent upload requires a key", () => {
  assert.throws(
    () => createRouteCMatrixMediaUpload({ bodyBuffer: Buffer.from("x"), filename: "a", contentType: "text/plain", binding, unsent: true }),
    { status: 400 }
  );
});

test("the facade claims every URI in the message before it commits", () => {
  const source = readFileSync(new URL("./matrix-facade.mjs", import.meta.url), "utf8");
  const claim = source.indexOf("claimRouteCMatrixUnsentMedia({\n          contentUris: collectRouteCMediaContentUris(requestBody)");
  const commit = source.indexOf("const proxied = await routeCMatrixStorageRequest({", claim);
  const describe = source.lastIndexOf("describeRouteCSendProviderDelivery({", claim);
  assert.ok(describe > 0 && claim > describe && commit > claim);
});

test("the facade routes the removal by its endpoint key", () => {
  const source = readFileSync(new URL("./matrix-facade.mjs", import.meta.url), "utf8");
  assert.match(source, /matrixEndpointKey\(req, path\) === "DELETE \/_matrix\/media\/v3\/unsent\/:key"/);
  assert.match(source, /"DELETE \/_matrix\/media\/v3\/unsent\/:key",\n/);
});

test("composer upload manager", () => {
  const webRoot = resolve(import.meta.dirname, "../dev/client/web-chat");
  const result = spawnSync(
    process.execPath,
    [resolve(webRoot, "node_modules/.bin/vite-node"), "--script", resolve(webRoot, "scripts/test-p473-draft-uploads.ts")],
    { cwd: webRoot, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" }
  );
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
