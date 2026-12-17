// Provider App Store icons (R1022-OF10) are large PNGs. Both web builds reference one copy that
// the Chat (web-chat) build emits under its fixed base, instead of inlining the bytes into the
// dashboard page. The file name carries a content hash, so the Host can cache it immutably.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROVIDER_AVATAR_DIR = dirname(fileURLToPath(import.meta.url));
export const PROVIDER_AVATAR_PUBLIC_BASE = "/app/chat-assets/";
export const PROVIDER_AVATAR_ASSET_DIR = "assets/provider-avatars/";
export const PROVIDER_AVATAR_ASSET_PATTERN =
  /^assets\/provider-avatars\/[a-z0-9-]+-[0-9a-f]{12}\.png$/;

function isProviderAvatarAsset(file) {
  return (
    extname(file) === ".png" && dirname(resolve(file)) === PROVIDER_AVATAR_DIR
  );
}

export function providerAvatarAssetFileName(file) {
  const bytes = readFileSync(file);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return `${PROVIDER_AVATAR_ASSET_DIR}${basename(file, ".png")}-${hash}.png`;
}

export function providerAvatarAssetUrl(file) {
  return PROVIDER_AVATAR_PUBLIC_BASE + providerAvatarAssetFileName(file);
}

// Dashboard build (esbuild): the import becomes the Chat build's URL; no bytes are inlined.
export function providerAvatarEsbuildPlugin() {
  return {
    name: "oysterun-provider-avatar-assets",
    setup(build) {
      build.onLoad({ filter: /\.png$/ }, (args) =>
        isProviderAvatarAsset(args.path)
          ? {
              contents: `export default ${JSON.stringify(providerAvatarAssetUrl(args.path))};`,
              loader: "js",
            }
          : undefined
      );
    },
  };
}

// Chat build (Vite): emit each icon once at the same hashed path the dashboard references.
export function providerAvatarVitePlugin({ base = PROVIDER_AVATAR_PUBLIC_BASE } = {}) {
  if (base !== PROVIDER_AVATAR_PUBLIC_BASE) {
    throw new Error(`Provider avatar assets require the web-chat base ${PROVIDER_AVATAR_PUBLIC_BASE}`);
  }
  const files = new Map();
  return {
    name: "oysterun-provider-avatar-assets",
    apply: "build",
    enforce: "pre",
    load(id) {
      const file = id.split("?")[0];
      if (!isProviderAvatarAsset(file)) return null;
      const fileName = providerAvatarAssetFileName(file);
      files.set(fileName, file);
      return `export default ${JSON.stringify(PROVIDER_AVATAR_PUBLIC_BASE + fileName)};`;
    },
    generateBundle() {
      for (const [fileName, file] of files) {
        this.emitFile({ type: "asset", fileName, source: readFileSync(file) });
      }
    },
  };
}
