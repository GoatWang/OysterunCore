// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dispatchProductCommand } from "./cli/product-cli.mjs";

// P702 verifies a loopback Host through its listener binding. This test checks the request each command sends, not
// the Host route, so it uses the CLI's in-process route seam (argv and the environment cannot reach it) to send the
// request to the given origin through the fake fetch.
const viaFetchRoute = {
  route: (spec, { fetchFn }) => ({ hostId: null, permanent: spec.origin, request: (path, init) => fetchFn(spec.origin + path, { ...init, redirect: "error" }) }),
};

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");

function read(relativePath) {
  return readFileSync(join(repoRoot, relativePath), "utf-8");
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function assertIncludesAll(value, snippets, message) {
  for (const snippet of snippets) {
    assert.ok(value.includes(snippet), `${message}: missing ${snippet}`);
  }
}

function functionBody(sourceText, functionName) {
  const marker = `function ${functionName}`;
  const start = sourceText.indexOf(marker);
  assert.ok(start >= 0, `missing function ${functionName}`);
  const open = sourceText.indexOf("{", start);
  assert.ok(open >= 0, `missing body for ${functionName}`);
  let depth = 0;
  for (let index = open; index < sourceText.length; index += 1) {
    const char = sourceText[index];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return sourceText.slice(open + 1, index);
    }
  }
  throw new Error(`unterminated function ${functionName}`);
}

async function testWebsiteUrlCliUsesCanonicalRouteAndFolderAuthority() {
  const calls = [];
  const result = await dispatchProductCommand({
    module: "website",
    action: "url",
    rest: [],
    options: {
      host: "http://127.0.0.1:2322",
      token: "dashboard-token",
      agentId: "direct-child-project",
      agentFolder: "/tmp/Direct Child Project",
    },
    env: {},
    transport: viaFetchRoute,
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      return response(200, {
        status: "website_url",
        agent_id: "direct-child-project",
        project_id: "direct-child-project",
        canonical_url:
          "https://h-example.tunnel.oysterun.com/sites/direct-child-project/",
        website: {
          available: true,
          canonical_entry_path: "/sites/direct-child-project/",
        },
      });
    },
  });

  assert.equal(result.status, "website_url");
  assert.equal(
    result.canonical_url,
    "https://h-example.tunnel.oysterun.com/sites/direct-child-project/"
  );
  assert.equal(
    calls[0].url,
    "http://127.0.0.1:2322/website/url?agent_id=direct-child-project&agent_folder=%2Ftmp%2FDirect+Child+Project"
  );
}

function testSourceContracts() {
  const server = read("host-service/server.mjs");
  const productCli = read("host-service/cli/product-cli.mjs");

  assertIncludesAll(
    functionBody(server, "resolveP86WebsiteAgentFolder"),
    [
      "browserRootProjectIndex.resolveWebsiteProjectForFolder",
      "browserRootProjectIndex.resolveProjectFolder",
      "Requested website folder does not match target authority",
    ],
    "R10 P86 Website direct-child resolver"
  );
  assertIncludesAll(
    functionBody(server, "buildP86WebsiteStatusPayload"),
    [
      "const metadata = buildAgentWebsiteMetadata(agentId, folder)",
      "project_id: agentId",
      "metadata.available === true",
      "metadata.canonical_entry_path || metadata.entry_path",
      "raw_local_path_returned: false",
    ],
    "R10/R11 Website status canonical URL payload"
  );
  // P690: the friendly 404 is now one explanation page (website-error-page.mjs).
  const websiteRoute404 = server.slice(server.indexOf("function respondWebsiteError("), server.indexOf("function readSiteVisitorAccess("));
  assertIncludesAll(
    websiteRoute404,
    ["buildWebsiteErrorPage({ reason, requestedPath, suggestion })", '"Cache-Control": "no-store"'],
    "R11 friendly Website 404 helper"
  );
  const websiteErrorPage = readFileSync(new URL("./website-error-page.mjs", import.meta.url), "utf8");
  assertIncludesAll(
    websiteErrorPage,
    ["This website or page cannot be opened", "Reason: <code>${escapeHtml(reason)}</code>"],
    "R11 friendly Website 404 page"
  );
  assert.ok(
    !websiteErrorPage.includes("Unknown agent folder") &&
      !websiteErrorPage.includes("Website asset does not exist"),
    "R11 friendly Website 404 must not expose internal lookup or filesystem text"
  );
  assertIncludesAll(
    productCli,
    [
      'action === "status"',
      'action === "url"',
      '`/website/url${query({',
      'agent_folder: optionalOption(options, "agentFolder", "folder")',
      'path: optionalOption(options, "path")',
    ],
    "R11 Website CLI URL route"
  );
}

await testWebsiteUrlCliUsesCanonicalRouteAndFolderAuthority();
testSourceContracts();
console.log("p124-c1-chat-website-repair: ok");
