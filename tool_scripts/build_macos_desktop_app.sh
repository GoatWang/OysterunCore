#!/usr/bin/env bash
set -euo pipefail

# Build and locally sign the self-contained macOS menu bar app ("Oysterun Host.app") and .dmg.
# - Uses static/favicons/favilcon_lowpoly_noneye_transparent.svg to generate a crisp monochrome
#   cutout/line-art oyster shell template icon (18x18 @1x and 36x36 @2x, isTemplate=true,
#   preserving outer shell rim + transparent inner shell cavity in both Light and Dark Mode).
# - Uses static/oysterun_logo_v5.PNG for AppIcon.icns and confirmation alert icons.
# - Bundles a strictly private Node + npm + Oysterun Host runtime inside
#   Oysterun Host.app/Contents/Resources/runtime/ (NEVER modifies ~/.npmrc, global npm prefix,
#   user shell PATH, or user AI providers).
# - Per P848 Q-PKG-1, defaults to local signing (Apple Development identity if present, or ad-hoc "-");
#   official Developer ID signing + Apple notarization lives in tool_scripts/sign_and_notarize_macos_dmg.sh.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_SRC_DIR="${REPO_ROOT}/desktop/macos/OysterunHostApp"
CORE_LAUNCHER_SRC="${REPO_ROOT}/desktop/macos/CoreLauncher/main.swift"
NODE_RUNTIME_ENTITLEMENTS="${APP_SRC_DIR}/node-runtime.entitlements.plist"
OUT_DIR="${1:-${REPO_ROOT}/dist/macos}"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"])' "${REPO_ROOT}/host-service/package.json")"

APP_NAME="Oysterun Host.app"
APP_BUNDLE="${OUT_DIR}/${APP_NAME}"
DMG_PATH="${OUT_DIR}/Oysterun-Host-${VERSION}.dmg"
MENU_SVG="${REPO_ROOT}/static/favicons/favilcon_lowpoly_noneye_transparent.svg"
LOGO_PNG="${REPO_ROOT}/static/oysterun_logo_v5.PNG"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: build_macos_desktop_app.sh must run on macOS." >&2
  exit 1
fi
for required in \
  "${APP_SRC_DIR}/main.swift" \
  "${CORE_LAUNCHER_SRC}" \
  "${APP_SRC_DIR}/Info.plist" \
  "${NODE_RUNTIME_ENTITLEMENTS}" \
  "${MENU_SVG}" \
  "${LOGO_PNG}" \
  "${REPO_ROOT}/bin/oysterun.mjs" \
  "${REPO_ROOT}/tool_scripts/package_oysterun_npm.mjs" \
  "${REPO_ROOT}/dev/client/web-chat/dist/index.html"; do
  if [[ ! -f "${required}" ]]; then
    echo "ERROR: Missing required input: ${required}" >&2
    exit 1
  fi
done
if [[ ! -d "${REPO_ROOT}/host-service/node_modules" ]]; then
  echo "ERROR: Missing production dependencies in ${REPO_ROOT}/host-service/node_modules (install dependencies first)." >&2
  exit 1
fi

SOURCE_NODE_BIN="${OYSTERUN_BUNDLE_NODE_BIN:-${OYSTERUN_NODE_BIN:-$(command -v node || true)}}"
if [[ -z "${SOURCE_NODE_BIN}" || ! -x "${SOURCE_NODE_BIN}" ]]; then
  echo "ERROR: Could not locate macOS Node binary (set OYSTERUN_BUNDLE_NODE_BIN or OYSTERUN_NODE_BIN)." >&2
  exit 1
fi
SOURCE_NODE_REALPATH="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "${SOURCE_NODE_BIN}")"
SOURCE_NODE_PREFIX="$(cd "$(dirname "${SOURCE_NODE_REALPATH}")/.." && pwd)"
SOURCE_NPM_DIR="${SOURCE_NODE_PREFIX}/lib/node_modules/npm"
if [[ ! -f "${SOURCE_NPM_DIR}/bin/npm-cli.js" ]]; then
  echo "ERROR: Missing bundled npm directory at ${SOURCE_NPM_DIR}." >&2
  exit 1
fi

NODE_FILE_DESC="$(file -b "${SOURCE_NODE_REALPATH}")"
NODE_LIPO_ARCH="$(lipo -archs "${SOURCE_NODE_REALPATH}" 2>/dev/null || uname -m)"
echo "Bundled Node source: ${SOURCE_NODE_REALPATH}"
echo "Bundled Node file:   ${NODE_FILE_DESC}"
echo "Bundled Node arch:   ${NODE_LIPO_ARCH}"

mkdir -p "${OUT_DIR}"
WORK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/oysterun-macos-build.XXXXXX")"
trap 'rm -rf "${WORK_TMP}"' EXIT

rm -rf "${APP_BUNDLE}" "${DMG_PATH}"
mkdir -p "${APP_BUNDLE}/Contents/MacOS" "${APP_BUNDLE}/Contents/Resources"

echo "[1/7] Compiling OysterunHostApp & CoreLauncher Swift binaries..."
swiftc -O \
  -framework AppKit \
  -framework CryptoKit \
  -framework Security \
  -o "${APP_BUNDLE}/Contents/MacOS/OysterunHostApp" \
  "${APP_SRC_DIR}/main.swift"
mkdir -p "${APP_BUNDLE}/Contents/Resources/launcher"
swiftc -O \
  -framework CryptoKit \
  -framework Foundation \
  -o "${APP_BUNDLE}/Contents/Resources/launcher/oysterun-core-launcher" \
  "${CORE_LAUNCHER_SRC}"
chmod 0755 "${APP_BUNDLE}/Contents/Resources/launcher/oysterun-core-launcher"
APP_BIN_ARCH="$(lipo -archs "${APP_BUNDLE}/Contents/MacOS/OysterunHostApp" 2>/dev/null || uname -m)"
echo "OysterunHostApp arch: ${APP_BIN_ARCH}"

echo "[2/7] Writing Info.plist (version ${VERSION}, LSUIElement=true)..."
sed "s/__OYSTERUN_VERSION__/${VERSION}/g" "${APP_SRC_DIR}/Info.plist" > "${APP_BUNDLE}/Contents/Info.plist"

echo "[3/7] Generating AppIcon.icns and bundling OysterunLogo.png..."
cp "${LOGO_PNG}" "${APP_BUNDLE}/Contents/Resources/OysterunLogo.png"
ICONSET_DIR="${WORK_TMP}/AppIcon.iconset"
mkdir -p "${ICONSET_DIR}"
for spec in \
  "16 icon_16x16.png" \
  "32 icon_16x16@2x.png" \
  "32 icon_32x32.png" \
  "64 icon_32x32@2x.png" \
  "128 icon_128x128.png" \
  "256 icon_128x128@2x.png" \
  "256 icon_256x256.png" \
  "512 icon_256x256@2x.png" \
  "512 icon_512x512.png" \
  "1024 icon_512x512@2x.png"; do
  px="${spec%% *}"
  name="${spec#* }"
  sips -z "${px}" "${px}" "${LOGO_PNG}" --out "${ICONSET_DIR}/${name}" >/dev/null
done
iconutil -c icns "${ICONSET_DIR}" -o "${APP_BUNDLE}/Contents/Resources/AppIcon.icns"

echo "[4/7] Rasterizing crisp monochrome cutout menu bar template icons (18px & 36px)..."
# Rasterize BOTH the unmodified full-color SVG (preserving dark outer shell rim vs bright
# inner cavity contrast) and a silhouette mask at 144px, then compose a monochrome cutout /
# line-art template icon with crisp outer rim, transparent inner oyster cavity, and tight
# optical framing so isTemplate=true reads sharply in both Light and Dark Mode.
SILHOUETTE_SVG="${WORK_TMP}/menu_bar_silhouette.svg"
sed -E 's/fill="[^"]+"/fill="#000000"/g' "${MENU_SVG}" > "${SILHOUETTE_SVG}"
qlmanage -t -s 144 -o "${WORK_TMP}" "${MENU_SVG}" >/dev/null 2>&1 || true
qlmanage -t -s 144 -o "${WORK_TMP}" "${SILHOUETTE_SVG}" >/dev/null 2>&1 || true
COLOR_RASTER_SRC="${WORK_TMP}/$(basename "${MENU_SVG}").png"
SIL_RASTER_SRC="${WORK_TMP}/$(basename "${SILHOUETTE_SVG}").png"
if [[ ! -f "${COLOR_RASTER_SRC}" || ! -f "${SIL_RASTER_SRC}" ]]; then
  echo "ERROR: Failed to rasterize ${MENU_SVG} via qlmanage." >&2
  exit 1
fi

swift - "${COLOR_RASTER_SRC}" "${SIL_RASTER_SRC}" "${APP_BUNDLE}/Contents/Resources/MenuBarIcon.png" "${APP_BUNDLE}/Contents/Resources/MenuBarIcon@2x.png" <<'SWIFT'
import AppKit
import CoreGraphics
import Foundation

let args = CommandLine.arguments
let colorPath = args[1]
let silPath = args[2]
let out1x = args[3]
let out2x = args[4]

let colorSpace = CGColorSpaceCreateDeviceRGB()
let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue

func loadRGBAOnWhite(_ path: String) -> (Int, Int, [UInt8]) {
  guard let img = NSImage(contentsOfFile: path),
        let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to load rasterized SVG PNG: \(path)\n", stderr)
    exit(1)
  }
  let w = cg.width
  let h = cg.height
  var buf = [UInt8](repeating: 255, count: w * h * 4)
  guard let ctx = CGContext(
    data: &buf,
    width: w,
    height: h,
    bitsPerComponent: 8,
    bytesPerRow: w * 4,
    space: colorSpace,
    bitmapInfo: bitmapInfo
  ) else {
    fputs("Failed to create source CGContext\n", stderr)
    exit(1)
  }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
  return (w, h, buf)
}

let (w, h, colorBuf) = loadRGBAOnWhite(colorPath)
let (sw, sh, silBuf) = loadRGBAOnWhite(silPath)
guard w == sw && h == sh else {
  fputs("Color and silhouette raster dimensions differ\n", stderr)
  exit(1)
}

var silAlpha = [UInt8](repeating: 0, count: w * h)
var lumGrid = [Double](repeating: 255.0, count: w * h)
var minX = w, maxX = 0, minY = h, maxY = 0
for y in 0..<h {
  for x in 0..<w {
    let i = y * w + x
    let b = i * 4
    let sl = (299 * Int(silBuf[b]) + 587 * Int(silBuf[b + 1]) + 114 * Int(silBuf[b + 2]) + 500) / 1000
    let a = UInt8(max(0, min(255, 255 - sl)))
    silAlpha[i] = a
    if a > 20 {
      if x < minX { minX = x }
      if x > maxX { maxX = x }
      if y < minY { minY = y }
      if y > maxY { maxY = y }
    }
    lumGrid[i] = (299.0 * Double(colorBuf[b]) + 587.0 * Double(colorBuf[b + 1]) + 114.0 * Double(colorBuf[b + 2])) / 1000.0
  }
}

// Compute distance from exterior of silhouette for a crisp, uniform outer shell rim.
let inf = 9999
var dist = [Int](repeating: inf, count: w * h)
for i in 0..<(w * h) {
  if silAlpha[i] < 128 { dist[i] = 0 }
}
for y in 1..<(h - 1) {
  for x in 1..<(w - 1) {
    let idx = y * w + x
    if dist[idx] > 0 {
      dist[idx] = min(dist[idx], dist[(y - 1) * w + x] + 1, dist[y * w + x - 1] + 1, dist[(y - 1) * w + x - 1] + 1)
    }
  }
}
for y in stride(from: h - 2, through: 1, by: -1) {
  for x in stride(from: w - 2, through: 1, by: -1) {
    let idx = y * w + x
    if dist[idx] > 0 {
      dist[idx] = min(dist[idx], dist[(y + 1) * w + x] + 1, dist[y * w + x + 1] + 1, dist[(y + 1) * w + x + 1] + 1)
    }
  }
}

// Sobel luminance gradient to preserve crisp inner oyster shell ridge lines.
var grad = [Double](repeating: 0.0, count: w * h)
for y in 1..<(h - 1) {
  for x in 1..<(w - 1) {
    let gx = -lumGrid[(y - 1) * w + (x - 1)] + lumGrid[(y - 1) * w + (x + 1)]
           - 2.0 * lumGrid[y * w + (x - 1)] + 2.0 * lumGrid[y * w + (x + 1)]
           - lumGrid[(y + 1) * w + (x - 1)] + lumGrid[(y + 1) * w + (x + 1)]
    let gy = -lumGrid[(y - 1) * w + (x - 1)] - 2.0 * lumGrid[(y - 1) * w + x] - lumGrid[(y - 1) * w + (x + 1)]
           + lumGrid[(y + 1) * w + (x - 1)] + 2.0 * lumGrid[(y + 1) * w + x] + lumGrid[(y + 1) * w + (x + 1)]
    grad[y * w + x] = sqrt(gx * gx + gy * gy) / 4.0
  }
}

var outBuf = [UInt8](repeating: 0, count: w * h * 4)
for y in 0..<h {
  for x in 0..<w {
    let idx = y * w + x
    let sa = Double(silAlpha[idx]) / 255.0
    if sa <= 0.01 { continue }
    let d = dist[idx]
    let lum = lumGrid[idx]
    let g = grad[idx]
    var ink = 0.0
    if d <= 9 {
      // Crisp outer oyster shell rim
      ink = 1.0
    } else if lum < 165.0 {
      // Dark outer shell facets & shadow ridge
      ink = 1.0
    } else if lum < 205.0 {
      // Inner shell ridge / subtle contour transition
      ink = max(0.0, min(1.0, (205.0 - lum) / 36.0))
    }
    if g > 14.0 && d > 9 {
      // Inner cavity contour stroke
      let edgeInk = min(1.0, (g - 14.0) / 24.0)
      ink = max(ink, edgeInk)
    }
    let finalAlpha = UInt8(max(0, min(255, Int(round(sa * ink * 255.0)))))
    let b = idx * 4
    outBuf[b] = 0
    outBuf[b + 1] = 0
    outBuf[b + 2] = 0
    outBuf[b + 3] = finalAlpha
  }
}

guard let fullCtx = CGContext(
  data: &outBuf,
  width: w,
  height: h,
  bitsPerComponent: 8,
  bytesPerRow: w * 4,
  space: colorSpace,
  bitmapInfo: bitmapInfo
), let fullCg = fullCtx.makeImage() else {
  fputs("Failed to create cutout template CGImage\n", stderr)
  exit(1)
}

// Crop tightly around the oyster shell bounds so it fills the 18pt/36px menu bar frame cleanly.
let cropRect: CGRect
if maxX > minX && maxY > minY {
  let pad = 2
  let cx = max(0, minX - pad)
  let cy = max(0, minY - pad)
  let cw = min(w - cx, (maxX - minX + 1) + pad * 2)
  let ch = min(h - cy, (maxY - minY + 1) + pad * 2)
  cropRect = CGRect(x: cx, y: cy, width: cw, height: ch)
} else {
  cropRect = CGRect(x: 0, y: 0, width: w, height: h)
}
let croppedCg = fullCg.cropping(to: cropRect) ?? fullCg

func renderTemplatePng(size: Int, destPath: String) {
  guard let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: size * 4,
    space: colorSpace,
    bitmapInfo: bitmapInfo
  ) else {
    fputs("Failed to create CGContext\n", stderr)
    exit(1)
  }
  ctx.interpolationQuality = .high
  ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))

  let inset = CGFloat(size) * 0.06
  let avail = CGFloat(size) - inset * 2.0
  let srcW = CGFloat(croppedCg.width)
  let srcH = CGFloat(croppedCg.height)
  let scale = min(avail / max(1.0, srcW), avail / max(1.0, srcH))
  let drawW = srcW * scale
  let drawH = srcH * scale
  let drawRect = CGRect(
    x: (CGFloat(size) - drawW) / 2.0,
    y: (CGFloat(size) - drawH) / 2.0,
    width: drawW,
    height: drawH
  )
  ctx.draw(croppedCg, in: drawRect)

  // Guarantee pure monochrome black RGB on every pixel (alpha carries the cutout shape).
  if let ptr = ctx.data?.assumingMemoryBound(to: UInt8.self) {
    let pixelCount = size * size
    for i in 0..<pixelCount {
      let base = i * 4
      ptr[base] = 0
      ptr[base + 1] = 0
      ptr[base + 2] = 0
    }
  }

  guard let outCg = ctx.makeImage() else {
    fputs("Failed to extract CGImage\n", stderr)
    exit(1)
  }
  let rep = NSBitmapImageRep(cgImage: outCg)
  guard let png = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG\n", stderr)
    exit(1)
  }
  do {
    try png.write(to: URL(fileURLWithPath: destPath))
  } catch {
    fputs("Failed to write \(destPath): \(error)\n", stderr)
    exit(1)
  }
}

renderTemplatePng(size: 18, destPath: out1x)
renderTemplatePng(size: 36, destPath: out2x)
SWIFT

echo "[5/7] Bundling self-contained private Node + Oysterun Host runtime..."
RUNTIME_DIR="${APP_BUNDLE}/Contents/Resources/runtime"
RUNTIME_APP_DIR="${RUNTIME_DIR}/app"
mkdir -p "${RUNTIME_DIR}/bin" "${RUNTIME_DIR}/lib/node_modules"

# Copy ONLY Node + private npm library (never bin/npm or bin/npx, and never user AI providers).
cp "${SOURCE_NODE_REALPATH}" "${RUNTIME_DIR}/bin/node"
chmod 0755 "${RUNTIME_DIR}/bin/node"
ln -s "bin/node" "${RUNTIME_DIR}/node"
cp -R "${SOURCE_NPM_DIR}" "${RUNTIME_DIR}/lib/node_modules/npm"

# Stage clean production Host package into runtime/app/ (zero .git, .secrets, tests, or devDeps).
OYSTERUN_NPM_STAGING_DIR="${RUNTIME_APP_DIR}" "${SOURCE_NODE_REALPATH}" "${REPO_ROOT}/tool_scripts/package_oysterun_npm.mjs"
if [[ -d "${REPO_ROOT}/skills" ]]; then
  cp -R "${REPO_ROOT}/skills" "${RUNTIME_APP_DIR}/skills"
fi

# P881: Prune non-matching platform/arch private tmux binaries from the macOS .app bundle
# (keep ONLY the matching darwin-<arch> binary + terminfo + licenses + manifest) so DMG
# size stays lean and every nested Mach-O matches the bundle architecture.
MACOS_BUNDLE_TMUX_ARCH="arm64"
if [[ "${APP_BIN_ARCH}" == "x86_64" ]]; then
  MACOS_BUNDLE_TMUX_ARCH="x64"
fi
BUNDLED_TMUX_ROOT="${RUNTIME_APP_DIR}/host-service/assets/private-tmux"
BUNDLED_TMUX_BIN="${BUNDLED_TMUX_ROOT}/bin/darwin-${MACOS_BUNDLE_TMUX_ARCH}/tmux"
for candidate_arch_dir in "${BUNDLED_TMUX_ROOT}/bin/"*; do
  if [[ -d "${candidate_arch_dir}" && "$(basename "${candidate_arch_dir}")" != "darwin-${MACOS_BUNDLE_TMUX_ARCH}" ]]; then
    rm -rf "${candidate_arch_dir}"
  fi
done
if [[ ! -x "${BUNDLED_TMUX_BIN}" ]]; then
  echo "ERROR: Missing executable bundled private tmux at ${BUNDLED_TMUX_BIN}." >&2
  exit 1
fi
NON_SYSTEM_TMUX_LIBS="$(otool -L "${BUNDLED_TMUX_BIN}" | tail -n +2 | awk '{print $1}' | grep -vE '^/usr/lib/(libSystem\.B\.dylib|libresolv\.9\.dylib)$' || true)"
if [[ -n "${NON_SYSTEM_TMUX_LIBS}" ]]; then
  echo "ERROR: Bundled private tmux links non-system libraries:" >&2
  echo "${NON_SYSTEM_TMUX_LIBS}" >&2
  exit 1
fi

# Copy production runtime node_modules (host-service/package.json has runtime deps only; zero devDependencies).
mkdir -p "${RUNTIME_APP_DIR}/node_modules"
rsync -a \
  --exclude '.bin' \
  --exclude '@anthropic-ai/claude-agent-sdk-darwin-*' \
  --exclude '@anthropic-ai/claude-agent-sdk-linux-*' \
  --exclude '@anthropic-ai/claude-agent-sdk-win32-*' \
  "${REPO_ROOT}/host-service/node_modules/" "${RUNTIME_APP_DIR}/node_modules/"

# Stamp deterministic seed metadata for atomic first-install Core provisioning (P879 §01/§05.1).
"${SOURCE_NODE_REALPATH}" --input-type=module - "${RUNTIME_DIR}" "${VERSION}" "${MACOS_BUNDLE_TMUX_ARCH}" <<'SEED_MANIFEST'
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [runtimeDir, version, arch] = process.argv.slice(2);
const mod = await import(pathToFileURL(join(runtimeDir, "app", "host-service", "macos-core-target.mjs")).href);
const digest = mod.computeSeedCoreDigest({ sourceRuntimeDir: runtimeDir, version });
const manifest = {
  schema: "oysterun.macos_core_seed_manifest.v1",
  digest,
  version,
  channel: version.includes("-") ? "beta" : "stable",
  arch,
  min_macos: "13.0",
};
writeFileSync(join(runtimeDir, "core-seed-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
SEED_MANIFEST

# Safety assertions: verify bundled runtime is self-contained and contains no forbidden artifacts.
for must_exist in \
  "${RUNTIME_DIR}/node" \
  "${RUNTIME_DIR}/bin/node" \
  "${RUNTIME_DIR}/core-seed-manifest.json" \
  "${RUNTIME_DIR}/lib/node_modules/npm/bin/npm-cli.js" \
  "${RUNTIME_APP_DIR}/bin/oysterun.mjs" \
  "${RUNTIME_APP_DIR}/host-service/macos-core-target.mjs" \
  "${RUNTIME_APP_DIR}/host-service/macos-login-preference.mjs" \
  "${RUNTIME_APP_DIR}/host-service/cli/provision-macos-core.mjs" \
  "${RUNTIME_APP_DIR}/tool_scripts/macos_core_update.mjs" \
  "${RUNTIME_APP_DIR}/host-service/server.mjs" \
  "${RUNTIME_APP_DIR}/dev/client/web-chat/dist/index.html" \
  "${BUNDLED_TMUX_BIN}" \
  "${BUNDLED_TMUX_ROOT}/manifest.json" \
  "${BUNDLED_TMUX_ROOT}/terminfo/t/tmux-256color" \
  "${BUNDLED_TMUX_ROOT}/licenses/COPYING.tmux" \
  "${RUNTIME_APP_DIR}/node_modules/better-sqlite3/package.json" \
  "${RUNTIME_APP_DIR}/node_modules/node-datachannel/package.json"; do
  if [[ ! -e "${must_exist}" ]]; then
    echo "ERROR: Missing expected bundled runtime file: ${must_exist}" >&2
    exit 1
  fi
done
for must_not_exist in \
  "${RUNTIME_DIR}/bin/npm" \
  "${RUNTIME_DIR}/bin/npx" \
  "${RUNTIME_DIR}/bin/tmux" \
  "${RUNTIME_APP_DIR}/.git" \
  "${RUNTIME_APP_DIR}/.secrets" \
  "${RUNTIME_DIR}/lib/node_modules/@openai" \
  "${RUNTIME_APP_DIR}/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64" \
  "${RUNTIME_APP_DIR}/node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64"; do
  if [[ -e "${must_not_exist}" || -L "${must_not_exist}" ]]; then
    echo "ERROR: Forbidden path found inside bundled runtime: ${must_not_exist}" >&2
    exit 1
  fi
done

echo "[6/7] Signing bundled Mach-O binaries and ${APP_NAME}..."
SIGN_IDENTITY="${OYSTERUN_MACOS_SIGN_IDENTITY:-}"
if [[ -z "${SIGN_IDENTITY}" ]]; then
  DETECTED_DEV_ID="$(security find-identity -v -p codesigning 2>/dev/null | awk -F'"' '/Apple Development:/{print $2; exit}' || true)"
  if [[ -n "${DETECTED_DEV_ID}" ]]; then
    SIGN_IDENTITY="${DETECTED_DEV_ID}"
  else
    SIGN_IDENTITY="-"
  fi
fi

sign_macho_file() {
  local target="$1"
  local entitlements="${2:-}"
  if [[ "${SIGN_IDENTITY}" == "-" ]]; then
    codesign --force --sign - "${target}"
  elif [[ "${SIGN_IDENTITY}" == Developer\ ID\ Application:* ]]; then
    if [[ -n "${entitlements}" ]]; then
      codesign --force --options runtime --timestamp --entitlements "${entitlements}" --sign "${SIGN_IDENTITY}" "${target}"
    else
      codesign --force --options runtime --timestamp --sign "${SIGN_IDENTITY}" "${target}"
    fi
  else
    codesign --force --sign "${SIGN_IDENTITY}" --timestamp=none "${target}"
  fi
}

SIGNED_MACHO_COUNT=0
while IFS= read -r -d '' candidate; do
  if file -b "${candidate}" | grep -q "Mach-O"; then
    if [[ "${candidate}" == "${RUNTIME_DIR}/bin/node" ]]; then
      sign_macho_file "${candidate}" "${NODE_RUNTIME_ENTITLEMENTS}"
    else
      sign_macho_file "${candidate}"
    fi
    SIGNED_MACHO_COUNT=$((SIGNED_MACHO_COUNT + 1))
  fi
done < <(find "${RUNTIME_DIR}" -type f \( -name 'node' -o -name 'tmux' -o -name '*.node' -o -name '*.dylib' -o -name '*.so' -o -perm -111 \) -print0)
echo "Signed ${SIGNED_MACHO_COUNT} nested Mach-O binary file(s) inside runtime/."

# P881: codesign modifies the nested tmux Mach-O signature blob, so refresh
# the app-bundle manifest.json with the exact post-signing sha256 & byte size
# (and keep only the bundled macOS arch entry) BEFORE sealing the outer .app signature.
python3 - "${BUNDLED_TMUX_ROOT}" "darwin-${MACOS_BUNDLE_TMUX_ARCH}" <<'PY'
import hashlib, json, os, sys

tmux_root, target_key = sys.argv[1], sys.argv[2]
manifest_path = os.path.join(tmux_root, "manifest.json")
with open(manifest_path, "r", encoding="utf-8") as f:
    manifest = json.load(f)
target = manifest["targets"][target_key]
bin_path = os.path.join(tmux_root, target["relative_path"])
h = hashlib.sha256()
with open(bin_path, "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""):
        h.update(chunk)
target["sha256"] = h.hexdigest()
target["bytes"] = os.path.getsize(bin_path)
manifest["targets"] = {target_key: target}
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PY

# Verify the signed bundled tmux passes Oysterun's own integrity & startup check before sealing .app.
(
  cd "${RUNTIME_APP_DIR}" && "${RUNTIME_DIR}/bin/node" --input-type=module -e '
import { verifyPrivateTmuxExecutable } from "./host-service/private-tmux-runtime.mjs";
const res = verifyPrivateTmuxExecutable({ packageRoot: process.cwd() });
if (!res.verified) process.exit(1);
console.log("Verified signed bundled private tmux:", res.targetKey, res.reportedVersion, res.sha256.slice(0, 12));
'
)

sign_macho_file "${APP_BUNDLE}/Contents/Resources/launcher/oysterun-core-launcher"
sign_macho_file "${APP_BUNDLE}/Contents/MacOS/OysterunHostApp"
if [[ "${SIGN_IDENTITY}" == "-" ]]; then
  codesign --force --sign - "${APP_BUNDLE}"
elif [[ "${SIGN_IDENTITY}" == Developer\ ID\ Application:* ]]; then
  codesign --force --options runtime --timestamp --sign "${SIGN_IDENTITY}" "${APP_BUNDLE}"
else
  codesign --force --sign "${SIGN_IDENTITY}" --timestamp=none "${APP_BUNDLE}"
fi
codesign --verify --deep --strict --verbose=2 "${APP_BUNDLE}"

echo "[7/7] Building and verifying ${DMG_PATH}..."
DMG_STAGE="${WORK_TMP}/dmg_stage"
mkdir -p "${DMG_STAGE}"
cp -R "${APP_BUNDLE}" "${DMG_STAGE}/${APP_NAME}"
ln -s /Applications "${DMG_STAGE}/Applications"
hdiutil create \
  -volname "Oysterun Host" \
  -srcfolder "${DMG_STAGE}" \
  -ov \
  -format UDZO \
  "${DMG_PATH}" >/dev/null
VERIFY_OK=0
for _attempt in 1 2 3; do
  if hdiutil verify "${DMG_PATH}" >/dev/null 2>&1; then
    VERIFY_OK=1
    break
  fi
  sleep 1
done
if [[ "${VERIFY_OK}" -ne 1 ]]; then
  hdiutil imageinfo "${DMG_PATH}" >/dev/null
fi

APP_SIZE="$(du -sh "${APP_BUNDLE}" | awk '{print $1}')"
DMG_SIZE="$(du -sh "${DMG_PATH}" | awk '{print $1}')"
echo "BUILT_APP=${APP_BUNDLE}"
echo "BUILT_DMG=${DMG_PATH}"
echo "APP_SIZE=${APP_SIZE}"
echo "DMG_SIZE=${DMG_SIZE}"
echo "BUNDLE_NODE_ARCH=${NODE_LIPO_ARCH}"
echo "APP_BIN_ARCH=${APP_BIN_ARCH}"
echo "SIGNED_MACHO_COUNT=${SIGNED_MACHO_COUNT}"
echo "SIGN_IDENTITY=${SIGN_IDENTITY}"
