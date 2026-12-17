// P673 (Owner 2026-11-24 ">1 min to just open this site"): a password website is cached by the browser only after
// it asks the Host (private, no-cache) and comes back as 304 when unchanged; text files are gzip-compressed; the
// access checks still run on every request; Range (P603) is unchanged. Runs a real Host (P052 method) with a
// fixture browse root holding one password website and one public website.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p673-"));
const configDir = join(tempHome, ".oysterun");
const browseRoot = join(tempHome, "browse");
const logPath = join(tempHome, "host.log");
const PASSWORD = "p673-site-password";
const HTML = `<!doctype html><title>P673</title>${"<p>Oysterun website caching test paragraph.</p>\n".repeat(400)}`;
const CSS = `${"body { color: rgb(1, 2, 3); margin: 0 auto; }\n".repeat(300)}`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4096, 7)]);

function site(agentId, access) {
  const folder = join(browseRoot, agentId);
  const root = join(folder, ".oysterun", "site");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(folder, ".oysterun", "config.json"), `${JSON.stringify({ web: { access } }, null, 2)}\n`);
  if (access === "password") {
    writeFileSync(join(folder, ".oysterun", "local.json"), `${JSON.stringify({ web: { password: PASSWORD } }, null, 2)}\n`);
  }
  writeFileSync(join(root, "index.html"), HTML);
  writeFileSync(join(root, "site.css"), CSS);
  writeFileSync(join(root, "logo.png"), PNG);
}
site("p673-private", "password");
site("p673-public", "public");

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function reservePort() {
  const server = createServer();
  await new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}
const port = await reservePort();
const sitePort = await reservePort();
// P699-B Q10=A2: sharing password/public websites requires a bound account summary.
mkdirSync(configDir, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig, writeAccountBindingSummary } = await import("./config.mjs?p673");
writeConfig({ port, site_port: sitePort, default_browse_path: browseRoot });
writeAccountBindingSummary({
  bound_provider: "google",
  bound_user_id: "test-owner",
  bound_email_display: "test@example.com",
  claimed_at: "2026-12-12T00:00:00Z",
});
delete process.env.OYSTERUN_CONFIG_DIR;
// P744: websites are served on the websites-only port.
const hostUrl = `http://127.0.0.1:${port}`;
const baseUrl = `http://127.0.0.1:${sitePort}`;
const env = {
  ...process.env, HOME: tempHome, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_SITE_PORT: String(sitePort),
  OYSTERUN_REPO_ROOT: repoRoot, OYSTERUN_BOUNDARY_TEST: "1", OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
};
for (const key of ["OYSTERUN_ROUTEC_STACK_NAME", "OYSTERUN_STACK_NAME", "OYSTERUN_STACK", "OYSTERUN_RELEASE_STACK",
  "OYSTERUN_ROUTEC_STACK_ROOT", "OYSTERUN_HOST_ORIGIN", "OYSTERUN_SESSION_ID", "OYSTERUN_AGENT_ID",
  "OYSTERUN_CAPABILITY_TOKEN", "OYSTERUN_MAIL_WRITE_TOKEN", "OYSTERUN_CLI_BIN"]) delete env[key];
const logHandle = openSync(logPath, "a");
const child = spawn(process.execPath, ["server.mjs"], { cwd: hostServiceDir, env, stdio: ["ignore", logHandle, logHandle] });
closeSync(logHandle);

test.after(async () => {
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(50);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  rmSync(tempHome, { recursive: true, force: true });
});

const deadline = Date.now() + 20_000;
for (;;) {
  try { if ((await fetch(`${hostUrl}/health`)).ok && (await fetch(`${baseUrl}/health`)).ok) break; } catch {}
  if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Host did not start:\n${readFileSync(logPath, "utf8")}`);
  await delay(100);
}

const get = (path, headers = {}) => fetch(`${baseUrl}${path}`, { redirect: "manual", headers });
async function signIn() {
  const response = await fetch(`${baseUrl}/sites/p673-private/__auth`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: PASSWORD, next: "/sites/p673-private/" }).toString(),
  });
  assert.equal(response.status, 302, await response.text());
  const cookie = response.headers.get("set-cookie");
  assert.ok(cookie, "website sign-in cookie");
  return cookie.split(";")[0];
}

test("P673 password website: 200 with ETag, private no-cache and gzip; then 304 with no body", async () => {
  const cookie = await signIn();
  const first = await get("/sites/p673-private/", { Cookie: cookie, Accept: "text/html", "Accept-Encoding": "gzip" });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "private, no-cache");
  assert.equal(first.headers.get("content-encoding"), "gzip");
  assert.match(first.headers.get("vary") || "", /Accept-Encoding/);
  const etag = first.headers.get("etag");
  // P744 + P803: an HTML page carries the frame bridge ("-f") and shared site footer ("s") in its ETag.
  assert.match(etag, /^"[0-9a-f]+-[0-9a-f]+-gzip-fs"$/);
  assert.ok(first.headers.get("last-modified"));
  // fetch() decodes gzip; check the page and that the wire size was smaller.
  const page = await first.text();
  assert.ok(page.startsWith(HTML) && page.includes("oysterun-site-frame"), "the page plus the P744 frame bridge");
  const raw = await new Promise((done, fail) => {
    import("node:http").then(({ get: httpGet }) => httpGet(`${baseUrl}/sites/p673-private/site.css`,
      { headers: { Cookie: cookie, "Accept-Encoding": "gzip" } }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => done({ headers: res.headers, body: Buffer.concat(chunks) }));
      }).on("error", fail));
  });
  assert.equal(raw.headers["content-encoding"], "gzip");
  assert.ok(raw.body.length < CSS.length / 4, `css ${CSS.length} -> ${raw.body.length} bytes on the wire`);
  assert.equal(gunzipSync(raw.body).toString(), CSS);

  const again = await get("/sites/p673-private/", { Cookie: cookie, Accept: "text/html", "Accept-Encoding": "gzip", "If-None-Match": etag });
  assert.equal(again.status, 304);
  assert.equal((await again.arrayBuffer()).byteLength, 0);
  assert.equal(again.headers.get("etag"), etag);
  assert.equal(again.headers.get("cache-control"), "private, no-cache");
  const byDate = await get("/sites/p673-private/logo.png", { Cookie: cookie, "If-Modified-Since": new Date(Date.now() + 60_000).toUTCString() });
  assert.equal(byDate.status, 304);
});

test("P673 access checks still run before 304: no sign-in -> login redirect or 401, never the cached page", async () => {
  const first = await get("/sites/p673-private/", { Cookie: await signIn(), Accept: "text/html" });
  const etag = first.headers.get("etag");
  await first.arrayBuffer();
  const document = await get("/sites/p673-private/", { Accept: "text/html", "If-None-Match": etag });
  assert.equal(document.status, 302);
  // P744: first the Owner handoff start on the Dashboard, which sends a non-Owner on to __login.
  assert.match(document.headers.get("location"), /\/site-owner-handoff\?target=%2Fsites%2Fp673-private%2F$/);
  const asset = await get("/sites/p673-private/site.css", { "If-None-Match": etag });
  assert.equal(asset.status, 401);
});

test("P673 images are not compressed; Range stays byte-exact (P603) and uncompressed", async () => {
  const cookie = await signIn();
  const image = await get("/sites/p673-private/logo.png", { Cookie: cookie, "Accept-Encoding": "gzip" });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-encoding"), null);
  assert.match(image.headers.get("etag"), /^"[0-9a-f]+-[0-9a-f]+"$/);
  assert.ok(Buffer.from(await image.arrayBuffer()).equals(PNG));
  const range = await get("/sites/p673-private/site.css", { Cookie: cookie, "Accept-Encoding": "gzip", Range: "bytes=0-9" });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-encoding"), null);
  assert.equal(await range.text(), CSS.slice(0, 10));
  // Without gzip in Accept-Encoding the text file is sent as is, with a different ETag.
  const identity = await get("/sites/p673-private/site.css", { Cookie: cookie, "Accept-Encoding": "identity" });
  assert.equal(identity.headers.get("content-encoding"), null);
  assert.doesNotMatch(identity.headers.get("etag"), /-gzip"$/);
  assert.equal(await identity.text(), CSS);
});

test("P673 public website keeps its short shared cache and gains the ETag", async () => {
  const response = await get("/sites/p673-public/", { Accept: "text/html", "Accept-Encoding": "gzip" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  const etag = response.headers.get("etag");
  assert.ok(etag);
  await response.arrayBuffer();
  const again = await get("/sites/p673-public/", { Accept: "text/html", "Accept-Encoding": "gzip", "If-None-Match": etag });
  assert.equal(again.status, 304);
});
