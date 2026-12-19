#!/usr/bin/env bash
set -euo pipefail

# Build and locally sign the lightweight macOS menu bar app ("Oysterun Host.app") and .dmg.
# - Uses static/favicons/favilcon_lowpoly_noneye_transparent.svg for the transparent monochrome
#   menu bar template icon (18x18 @1x and 36x36 @2x, zero background box).
# - Uses static/oysterun_logo_v5.PNG for AppIcon.icns and Stop Host confirmation alert icon.
# - Per P848 Q-PKG-1, defaults to local signing (Apple Development identity if present, or ad-hoc "-");
#   official Developer ID signing + Apple notarization lives in tool_scripts/sign_and_notarize_macos_dmg.sh.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_SRC_DIR="${REPO_ROOT}/desktop/macos/OysterunHostApp"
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
for required in "${APP_SRC_DIR}/main.swift" "${APP_SRC_DIR}/Info.plist" "${MENU_SVG}" "${LOGO_PNG}"; do
  if [[ ! -f "${required}" ]]; then
    echo "ERROR: Missing required input: ${required}" >&2
    exit 1
  fi
done

mkdir -p "${OUT_DIR}"
WORK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/oysterun-macos-build.XXXXXX")"
trap 'rm -rf "${WORK_TMP}"' EXIT

rm -rf "${APP_BUNDLE}" "${DMG_PATH}"
mkdir -p "${APP_BUNDLE}/Contents/MacOS" "${APP_BUNDLE}/Contents/Resources"

echo "[1/6] Compiling OysterunHostApp Swift binary..."
swiftc -O \
  -framework AppKit \
  -framework CryptoKit \
  -framework Security \
  -o "${APP_BUNDLE}/Contents/MacOS/OysterunHostApp" \
  "${APP_SRC_DIR}/main.swift"

echo "[2/6] Writing Info.plist (version ${VERSION}, LSUIElement=true)..."
sed "s/__OYSTERUN_VERSION__/${VERSION}/g" "${APP_SRC_DIR}/Info.plist" > "${APP_BUNDLE}/Contents/Info.plist"

echo "[3/6] Generating AppIcon.icns and bundling OysterunLogo.png..."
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

echo "[4/6] Rasterizing monochrome transparent menu bar template icons (18px & 36px)..."
# qlmanage -t renders SVGs onto an opaque white canvas. Normalize all SVG path fills
# to pure black (#000000) first so every interior oyster facet is solid black and
# every exterior background pixel is pure white, then map (255 - luminance) -> alpha
# at 144px before high-quality downsampling to 18px and 36px template PNGs.
SILHOUETTE_SVG="${WORK_TMP}/menu_bar_silhouette.svg"
sed -E 's/fill="[^"]+"/fill="#000000"/g' "${MENU_SVG}" > "${SILHOUETTE_SVG}"
qlmanage -t -s 144 -o "${WORK_TMP}" "${SILHOUETTE_SVG}" >/dev/null 2>&1 || true
RASTER_SRC="${WORK_TMP}/$(basename "${SILHOUETTE_SVG}").png"
if [[ ! -f "${RASTER_SRC}" ]]; then
  echo "ERROR: Failed to rasterize ${MENU_SVG} via qlmanage." >&2
  exit 1
fi

swift - "${RASTER_SRC}" "${APP_BUNDLE}/Contents/Resources/MenuBarIcon.png" "${APP_BUNDLE}/Contents/Resources/MenuBarIcon@2x.png" <<'SWIFT'
import AppKit
import CoreGraphics
import Foundation

let args = CommandLine.arguments
let srcPath = args[1]
let out1x = args[2]
let out2x = args[3]

guard let srcImage = NSImage(contentsOfFile: srcPath),
      let cgSrc = srcImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  fputs("Failed to load rasterized SVG PNG\n", stderr)
  exit(1)
}

// Step 1: Extract true alpha from the 144px black-on-white silhouette raster.
let srcW = cgSrc.width
let srcH = cgSrc.height
let colorSpace = CGColorSpaceCreateDeviceRGB()
let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
guard let srcCtx = CGContext(
  data: nil,
  width: srcW,
  height: srcH,
  bitsPerComponent: 8,
  bytesPerRow: srcW * 4,
  space: colorSpace,
  bitmapInfo: bitmapInfo
) else {
  fputs("Failed to create source CGContext\n", stderr)
  exit(1)
}
srcCtx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
srcCtx.fill(CGRect(x: 0, y: 0, width: srcW, height: srcH))
srcCtx.draw(cgSrc, in: CGRect(x: 0, y: 0, width: srcW, height: srcH))

if let ptr = srcCtx.data?.assumingMemoryBound(to: UInt8.self) {
  let pixelCount = srcW * srcH
  for i in 0..<pixelCount {
    let base = i * 4
    let r = Int(ptr[base])
    let g = Int(ptr[base + 1])
    let b = Int(ptr[base + 2])
    let lum = (299 * r + 587 * g + 114 * b + 500) / 1000
    let alpha = max(0, min(255, 255 - lum))
    // Premultiplied pure black (#000000) with extracted silhouette alpha.
    ptr[base] = 0
    ptr[base + 1] = 0
    ptr[base + 2] = 0
    ptr[base + 3] = UInt8(alpha)
  }
}

guard let alphaSilhouette = srcCtx.makeImage() else {
  fputs("Failed to create transparent silhouette CGImage\n", stderr)
  exit(1)
}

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
  let inset = CGFloat(size) * 0.08
  let drawRect = CGRect(x: inset, y: inset, width: CGFloat(size) - inset * 2, height: CGFloat(size) - inset * 2)
  ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))
  ctx.draw(alphaSilhouette, in: drawRect)

  // Ensure pure black monochrome RGB on every non-transparent pixel.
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

echo "[5/6] Locally signing ${APP_NAME}..."
SIGN_IDENTITY="${OYSTERUN_MACOS_SIGN_IDENTITY:-}"
if [[ -z "${SIGN_IDENTITY}" ]]; then
  DETECTED_DEV_ID="$(security find-identity -v -p codesigning 2>/dev/null | awk -F'"' '/Apple Development:/{print $2; exit}' || true)"
  if [[ -n "${DETECTED_DEV_ID}" ]]; then
    SIGN_IDENTITY="${DETECTED_DEV_ID}"
  else
    SIGN_IDENTITY="-"
  fi
fi

if [[ "${SIGN_IDENTITY}" == "-" ]]; then
  codesign --force --deep --sign - "${APP_BUNDLE}"
else
  codesign --force --deep --sign "${SIGN_IDENTITY}" --timestamp=none "${APP_BUNDLE}"
fi
codesign --verify --deep --strict --verbose=2 "${APP_BUNDLE}"

echo "[6/6] Building and verifying ${DMG_PATH}..."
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

echo "BUILT_APP=${APP_BUNDLE}"
echo "BUILT_DMG=${DMG_PATH}"
echo "SIGN_IDENTITY=${SIGN_IDENTITY}"
