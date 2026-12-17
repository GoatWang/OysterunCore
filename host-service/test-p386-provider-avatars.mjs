// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import vm from "node:vm";
import { buildRouteCMatrixActorRegistry } from "./matrix-room-binding.mjs";
const require = createRequire(
  new URL("../dev/client/web-chat/package.json", import.meta.url)
);
const esbuild = require("esbuild");
const assets = await import("../dev/client/provider-avatars/provider-avatar-assets.mjs");
// Same plugin as the dashboard build (dev/client/web/build-index.mjs).
async function load(relative) {
  const source = (await esbuild.build({
    entryPoints: [new URL(relative, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    // Other PNGs (Chat's brain/tool avatars) only appear in the web-chat module under test.
    loader: { ".svg": "dataurl", ".png": "dataurl" },
    plugins: [assets.providerAvatarEsbuildPlugin()],
  })).outputFiles[0].text;
  const c = { module: { exports: {} }, exports: {}, TextEncoder, URL };
  vm.runInNewContext(source, c);
  return c.module.exports;
}
const avatars = await load("../dev/client/provider-avatars/provider-avatar.mjs");
const chat = await load("../dev/client/web-chat/src/oysterun/OysterunAvatar.ts");
const semantic = (fields) => ({ "org.oysterun.semantic.v1": fields });
test("official provider assets, aliases and repeated switches retain identity", () => {
  for (const id of ["claude", "codex", "xai", "grok", "opencode", "agy", "codex", "claude"]) {
    const a = avatars.getProviderAvatar(id);
    assert.equal(a.logo, true, id);
    // R1022-OF10: Claude icon (SVG); ChatGPT and Grok App Store icons (PNG) with a baked rim.
    // P530: the OpenCode avatar (PNG, its own square) and the Antigravity icon (SVG, transparent mark).
    const svg = id === "claude" || id === "agy";
    assert.match(a.src, svg ? /^data:image\/svg\+xml/ : /^\/app\/chat-assets\/assets\/provider-avatars\/(chatgpt-appicon|grok-appicon|opencode-avatar-dark-1024)-[0-9a-f]{12}\.png$/);
    assert.equal(a.bakedRim, !svg, id);
    // Owner 0.90 circle look: each icon's own background fills the circle.
    const expectedBackground = { claude: "#D97757", codex: "#F5F5F5", xai: "#000", grok: "#000", opencode: "#0C0C0C", agy: "#FFF" }[id];
    assert.equal(a.background, expectedBackground);
    assert.deepEqual({ ...avatars.getProviderIconStyle(a.src) }, { background: expectedBackground, bakedRim: !svg });
    assert.ok(avatars.isProviderLogoSrc(a.src));
    assert.equal(
      chat.getOysterunRouteCMessageAvatarSrc({
        content: semantic({ matrix_event_sender_actor_key: "assistant:" + id }),
        senderDisplayName: id,
      }),
      a.src
    );
  }
  assert.equal(avatars.getProviderAvatar("xai").label, "Grok");
  // Packaged files are the unmodified downloads named in README.md.
  const expected = {
    "claude-icon-rounded.svg": "059e22f525d67c6258c4f64514f0b0e717c914df8a706936d0299d5e6b8082d9",
    "chatgpt-appicon.png": "8a072cc2fbabfdc5e31a82c50c04cbd69a2d84f4f55d958c66a2f88daead3f5c",
    "grok-appicon.png": "7e118198f5a91b3092e64563767d64972cd81498d3452f994f6bf7b6c49e25bb",
    "opencode-avatar-dark-1024.png": "6335c8a63b585487e31169436b8d491553139cb5e907c1b7e6046357777d9731",
    "antigravity-icon__full-color.svg": "d775965ea1f8060538c15f758a3e22487317211fcb6051333b5e023f35aa726f",
  };
  const readme = readFileSync(new URL("../dev/client/provider-avatars/README.md", import.meta.url), "utf8");
  for (const [file, sha] of Object.entries(expected)) {
    const bytes = readFileSync(new URL("../dev/client/provider-avatars/" + file, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha, file);
    assert.match(readme, new RegExp("\\| " + file.replace(".", "\\.") + " \\|"));
  }
  assert.match(readme, /trackId 6448311069/);
  assert.match(readme, /trackId 6670324846/);
  assert.match(readme, /https:\/\/opencode\.ai\/brand\/files\/opencode-avatar-dark-1024\.png/);
  assert.match(readme, /https:\/\/antigravity\.google\/assets\/image\/brand\/antigravity-icon__full-color\.svg/);
  assert.match(readme, /Not a brand-kit file/);
  assert.match(readme, /2026-10-25/);
  assert.equal(avatars.getProviderAvatar("future").bakedRim, false);
  assert.equal(avatars.getProviderAvatar("future").background, null);
  assert.equal(avatars.getProviderIconStyle(avatars.getProviderAvatar("future").src), null);
  assert.equal(
    new Set(
      ["claude", "codex", "xai", "opencode", "agy"].map((id) => avatars.getProviderAvatar(id).src)
    ).size,
    5
  );
});
test("unknown, empty, long and markup names use escaped two-letter neutral badge", () => {
  for (const [id, name, letters] of [
    ["constructor", "Constructor", "Co"],
    ["future", "   ", "Pr"],
    ["future", "Gemini CLI", "Ge"],
    ["", "", "Pr"],
    ["future", "<script>", "<s"],
    ["future", "Very long provider name", "Ve"],
  ]) {
    const a = avatars.getProviderAvatar(id, name);
    assert.equal(a.logo, false);
    assert.equal(a.letters, letters);
    assert.match(decodeURIComponent(a.src), /#81766c/);
    assert.doesNotMatch(decodeURIComponent(a.src), /<script>/);
  }
  const src = chat.getOysterunRouteCMessageAvatarSrc({
    content: semantic({
      matrix_event_sender_actor_key: "assistant:future",
      matrix_event_sender_display_name: "Future CLI",
    }),
    senderDisplayName: "Future CLI",
  });
  assert.match(decodeURIComponent(src), />Fu<\/text>/);
});
test("human, thinking, tool, Host and control take precedence over provider", () => {
  const base = { provider_id: "xai" };
  const get = (fields) =>
    chat.getOysterunRouteCMessageAvatarSrc({
      content: semantic({ ...base, ...fields }),
      senderDisplayName: "",
    });
  assert.equal(get({ matrix_event_sender_actor_key: "human" }), undefined);
  for (const fields of [
    { semantic_type: "thinking.reasoning" },
    { semantic_type: "tool.result" },
    { matrix_event_sender_actor_key: "host" },
    { matrix_event_sender_actor_key: "control:xai" },
  ])
    assert.match(get(fields), /^data:image\/png/);
  assert.equal(
    chat.getOysterunRouteCMessageAvatarSrc({
      content: {},
      senderDisplayName: "Unrelated member",
    }),
    undefined
  );
});
test("Grok actor and retained message attribution; other roles unchanged", () => {
  const r = buildRouteCMatrixActorRegistry({
    agentId: "agent",
    session: { id: "session", provider: "xai" },
    matrixUserId: "@human:localhost",
  });
  assert.equal(
    r.actors.find((a) => a.actor_key === "assistant:xai").display_name,
    "Grok"
  );
  assert.equal(
    chat.getOysterunProviderDisplayName(
      semantic({ matrix_event_sender_actor_key: "assistant:xai" }),
      "Xai"
    ),
    "Grok"
  );
  assert.equal(
    chat.getOysterunProviderDisplayName(
      semantic({ matrix_event_sender_actor_key: "tool" }),
      "Oysterun Tool"
    ),
    "Oysterun Tool"
  );
});
// P421: the Session sidebar is the only Session list (the Sessions page is gone).
test("the sidebar consumes the shared avatar mapping with unchanged running dot", () => {
  // R1022-OF12 (Owner 0.9 again, twice): App Store icons 81.65% (1.12 x 0.9^3), Claude 72.9%, both centred by padding.
  for (const file of ["../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.css.ts", "../dev/client/web-chat/src/app/features/room/message/styles.css.ts"]) {
    const css = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(css, /padding: '9\.18%'/);
    assert.match(css, /padding: '13\.55%'/);
    assert.doesNotMatch(css, /padding: '20\.75%'|padding: '5%'|padding: '4\.64%'|padding: '9\.5%'|scale\(|clipPath/);
    // Message avatars become a circle container that clips; sidebar and Sessions images round themselves.
    assert.equal(/export const ProviderIconCircle = style\(\{\n  borderRadius: '50%',/.test(css), !file.includes("SessionSwitcher"));
  }
  const message = readFileSync(new URL("../dev/client/web-chat/src/app/features/room/message/Message.tsx", import.meta.url), "utf8");
  assert.match(message, /const providerIcon = getProviderIconStyle\(oysterunRouteCMessageAvatarSrc\);/);
  assert.match(message, /className=\{classNames\(css.MessageAvatar, providerIcon && css.ProviderIconCircle\)\}/);
  assert.match(message, /style=\{providerIcon \? \{ background: providerIcon.background \} : undefined\}/);
  assert.match(message, /providerIcon \? \(providerIcon.bakedRim \? css.ProviderIconRim : css.ProviderIconInset\) : undefined/);
  const sidebar = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(sidebar, /getProviderAvatar\(row.runtime\)/);
  assert.match(sidebar, /row.running &&/);
  assert.match(sidebar, /providerAvatar.background && \(providerAvatar.bakedRim \? css.ProviderIconRim : css.ProviderIconInset\)/);
  assert.match(sidebar, /<span className=\{css.Avatar\}\n\s*style=\{providerAvatar.background \? \{ background: providerAvatar.background \} : undefined\}>/);
  assert.equal(sidebar.match(/style=\{providerAvatar.background \? \{ background: providerAvatar.background \} : undefined\}/g).length, 2);
});

test('scheduler attribution remains ahead of provider display correction', () => {
  const source = readFileSync(new URL('../dev/client/web-chat/src/app/features/room/message/Message.tsx', import.meta.url), 'utf8');
  const expression = source.slice(source.indexOf('    const senderDisplayName ='), source.indexOf('    const senderAvatarMxc ='));
  for (const attribution of ['Scheduler · Daily task', undefined]) {
    const context = vm.createContext({
      projectOysterunSchedulerVisibleAttribution: () => attribution,
      getOysterunProviderDisplayName: chat.getOysterunProviderDisplayName,
      mEvent: { getContent: () => semantic({matrix_event_sender_actor_key: 'assistant:xai'}) },
      room: {}, senderId: '@xai:test', getMemberDisplayName: () => 'Xai', getMxIdLocalPart: () => 'xai'
    });
    assert.equal(vm.runInContext(expression + '\nsenderDisplayName', context), attribution || 'Grok');
  }
});

// R1022-OF10: the App Store PNGs are emitted once by the React Chat build.
const providerDir = new URL("../dev/client/provider-avatars/", import.meta.url);
const pngFiles = ["chatgpt-appicon.png", "grok-appicon.png", "opencode-avatar-dark-1024.png"].map((f) => new URL(f, providerDir).pathname);
test("shared avatar mapping references the hashed Chat-build URL", () => {
  for (const file of pngFiles) {
    const url = assets.providerAvatarAssetUrl(file);
    assert.match(url, /^\/app\/chat-assets\/assets\/provider-avatars\/[a-z0-9-]+-[0-9a-f]{12}\.png$/);
    const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
    assert.ok(url.includes("-" + sha.slice(0, 12) + ".png"), "name carries the content hash");
  }
});
test("Chat build plugin emits each icon once at the same hashed path; other files are untouched", () => {
  assert.throws(() => assets.providerAvatarVitePlugin({ base: "./" }), /web-chat base/);
  const plugin = assets.providerAvatarVitePlugin({ base: "/app/chat-assets/" });
  assert.equal(plugin.apply, "build");
  assert.equal(plugin.load("/elsewhere/chatgpt-appicon.png"), null);
  assert.equal(plugin.load(new URL("../dev/client/web-chat/public/res/oysterun/avatars/brain.png", import.meta.url).pathname), null);
  for (const file of pngFiles) {
    assert.equal(plugin.load(file + "?import"), "export default " + JSON.stringify(assets.providerAvatarAssetUrl(file)) + ";");
  }
  plugin.load(pngFiles[0]);
  const emitted = [];
  plugin.generateBundle.call({ emitFile: (asset) => emitted.push(asset) });
  assert.deepEqual(emitted.map((a) => a.fileName).sort(), pngFiles.map((f) => assets.providerAvatarAssetFileName(f)).sort());
  for (const asset of emitted) {
    assert.equal(asset.type, "asset");
    assert.match(asset.fileName, assets.PROVIDER_AVATAR_ASSET_PATTERN);
    assert.ok(Buffer.compare(asset.source, readFileSync(pngFiles.find((f) => asset.fileName.includes(f.split("/").pop().replace(".png", ""))))) === 0, "bytes unmodified");
  }
  const vite = readFileSync(new URL("../dev/client/web-chat/vite.config.js", import.meta.url), "utf8");
  assert.match(vite, /providerAvatarVitePlugin\(\{ base: buildConfig\.base \}\)/);
});
test("Host serves the hashed icons through /app/chat-assets with image/png and an immutable cache; others stay 404 or no-store", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, statSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const pattern = /const PROVIDER_AVATAR_ASSET_PATTERN =\n  (\/.*\/);/.exec(server);
  assert.ok(pattern, "server pattern present");
  assert.equal(pattern[1], String(assets.PROVIDER_AVATAR_ASSET_PATTERN), "server and build share one pattern");
  const pick = (name) => { const a = server.indexOf("function " + name + "("); assert.ok(a > 0, name); return server.slice(a, server.indexOf("\n}\n", a) + 2); };
  const types = /const STATIC_CONTENT_TYPES = Object\.freeze\((\{[\s\S]*?\})\);/.exec(server)[1];
  const dist = mkdtempSync(path.join(tmpdir(), "of10-dist-"));
  try {
    mkdirSync(path.join(dist, "assets", "provider-avatars"), { recursive: true });
    const names = pngFiles.map((f) => assets.providerAvatarAssetFileName(f));
    for (const [i, name] of names.entries()) writeFileSync(path.join(dist, name), readFileSync(pngFiles[i]));
    writeFileSync(path.join(dist, "assets", "brain-DyPXTXZS.png"), "x");
    writeFileSync(path.join(dist, "assets", "provider-avatars", "chatgpt-appicon.png"), "x");
    writeFileSync(path.join(dist, "assets", "index-Abc12345.js"), "x");
    const c = vm.createContext({ ROUTEC_WEB_CHAT_DIST_ROOT: dist, WEB_CHAT_ASSET_BASE_PATH: "/app/chat-assets/", WEB_CHAT_SERVICE_WORKER_ALLOWED_PATH: "/app/",
      ROUTEC_WEB_CHAT_IMMUTABLE_STATIC_CACHE_CONTROL: "public, max-age=31536000, immutable", existsSync, statSync, readFileSync,
      resolve: path.resolve, relative: path.relative, extname: path.extname, basename: path.basename,
      ensureWebChatStaticBuildAvailable: () => true, buildRouteCStaticResponse: (_req, body, headers) => ({ headers, body }) });
    vm.runInContext(["const PROVIDER_AVATAR_ASSET_PATTERN = " + pattern[1] + ";", "const STATIC_CONTENT_TYPES = " + types + ";",
      ...["serveWebChatAppAsset", "resolveWebChatAppAssetPath", "getWebChatAppAssetHeaders", "getWebChatAppContentType", "normalizeWebChatDistRelativePath",
        "getWebChatDistRelativePath", "isRouteCSafeWebChatStaticPrewarmRelativePath", "getWebChatAppAssetCacheControl"].map(pick)].join("\n"), c);
    const get = (url) => { const res = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } };
      return c.serveWebChatAppAsset({}, res, url) ? res : { status: 404 }; };
    for (const [i, name] of names.entries()) {
      const res = get("/app/chat-assets/" + name);
      assert.equal(res.status, 200);
      assert.equal(res.headers["Content-Type"], "image/png");
      assert.equal(res.headers["Cache-Control"], "public, max-age=31536000, immutable");
      assert.equal(Buffer.compare(res.body, readFileSync(pngFiles[i])), 0);
    }
    // Unhashed or other images keep the existing no-store policy; hashed JS keeps its long cache.
    assert.equal(get("/app/chat-assets/assets/provider-avatars/chatgpt-appicon.png").headers["Cache-Control"], "no-store");
    assert.equal(get("/app/chat-assets/assets/brain-DyPXTXZS.png").headers["Cache-Control"], "no-store");
    assert.equal(get("/app/chat-assets/assets/index-Abc12345.js").headers["Cache-Control"], "public, max-age=31536000, immutable");
    for (const bad of ["/app/chat-assets/assets/provider-avatars/missing-0123456789ab.png", "/app/chat-assets/../server.mjs",
      "/app/chat-assets/assets/provider-avatars/..%2F..%2Fserver.mjs", "/app/chat-assets/assets/provider-avatars/", "/app/chat-assets/index.html"]) {
      assert.equal(get(bad).status, 404, bad);
    }
  } finally { rmSync(dist, { recursive: true, force: true }); }
});
