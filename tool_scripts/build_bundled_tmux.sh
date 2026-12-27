#!/usr/bin/env bash
set -euo pipefail

# Reproducible build & verification script for Oysterun's private bundled tmux assets
# (P881: macOS arm64/x64 built from pinned upstream C sources with minos=13.0 and
# static libevent/ncurses/utf8proc; Linux arm64/x64 official static musl ELF binaries
# from github.com/tmux/tmux-builds; private compiled terminfo from ncurses 6.5;
# full upstream licenses and SHA-256 manifest).
#
# Output directory: host-service/assets/private-tmux/
# Never writes to user PATH, ~/.npmrc, Homebrew, or system directories.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_DIR="${1:-${REPO_ROOT}/host-service/assets/private-tmux}"
TERMINFO_MANIFEST_ONLY=0
if [[ "${1:-}" == "--terminfo-and-manifest-only" ]]; then
  TERMINFO_MANIFEST_ONLY=1
  OUT_DIR="${2:-${REPO_ROOT}/host-service/assets/private-tmux}"
fi
CACHE_DIR="${OYSTERUN_TMUX_CACHE_DIR:-/tmp/p881-tmux-src-cache}"

TMUX_VERSION="3.8a"
TMUX_PROTOCOL_VERSION="8"
LIBEVENT_VERSION="2.1.12"
NCURSES_VERSION="6.5"
UTF8PROC_VERSION="2.11.2"
MUSL_VERSION="1.2.5"
MACOS_MIN_OS="13.0"

TMUX_SRC_URL="https://github.com/tmux/tmux/releases/download/${TMUX_VERSION}/tmux-${TMUX_VERSION}.tar.gz"
TMUX_SRC_SHA256="fabf29af2d69e2760f3d07aed912f281907290a25ec4459e31e4b8cff154d0c9"

LIBEVENT_SRC_URL="https://github.com/libevent/libevent/releases/download/release-${LIBEVENT_VERSION}-stable/libevent-${LIBEVENT_VERSION}-stable.tar.gz"
LIBEVENT_SRC_SHA256="92e6de1be9ec176428fd2367677e61ceffc2ee1cb119035037a27d346b0403bb"

NCURSES_SRC_URL="https://ftp.gnu.org/gnu/ncurses/ncurses-${NCURSES_VERSION}.tar.gz"
NCURSES_SRC_FALLBACK_URL="https://invisible-island.net/archives/ncurses/ncurses-${NCURSES_VERSION}.tar.gz"
NCURSES_SRC_SHA256="136d91bc269a9a5785e5f9e980bc76ab57428f604ce3e5a5a90cebc767971cc6"

UTF8PROC_SRC_URL="https://github.com/JuliaStrings/utf8proc/releases/download/v${UTF8PROC_VERSION}/utf8proc-${UTF8PROC_VERSION}.tar.gz"
UTF8PROC_SRC_SHA256="da15a8b5c1ae1b267884599c8f937a006f7c1afed5c69fba01f1bdb1abfc25ff"

LINUX_ARM64_URL="https://github.com/tmux/tmux-builds/releases/download/v${TMUX_VERSION}/tmux-${TMUX_VERSION}-linux-arm64.tar.gz"
LINUX_ARM64_SHA256="8ded7724c932105d36caa6a3ba841f9dd4f31ae825c4c5e1edce8fd9a30ecca2"

LINUX_X64_URL="https://github.com/tmux/tmux-builds/releases/download/v${TMUX_VERSION}/tmux-${TMUX_VERSION}-linux-x86_64.tar.gz"
LINUX_X64_SHA256="246a351ab97115f5ed73b76e34cf483e7fdfbee36ba0b1d2ccac6b3210b59c20"

LICENSES_URL="https://github.com/tmux/tmux-builds/releases/download/v${TMUX_VERSION}/LICENSES.tar.gz"
LICENSES_SHA256="8ca7257508bc598d9688cc1fe86fe50bf22666ebf700eff09bf9ddb293155753"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: tool_scripts/build_bundled_tmux.sh currently builds macOS arm64+x64 from source on macOS." >&2
  exit 1
fi

SDK_PATH="$(xcrun --show-sdk-path)"
BUILD_TRIPLE="$(uname -m)-apple-darwin"
if [[ "${BUILD_TRIPLE}" == "arm64-apple-darwin" ]]; then
  BUILD_TRIPLE="aarch64-apple-darwin"
fi
JOBS="$(sysctl -n hw.ncpu)"
if [[ "${JOBS}" -gt 4 ]]; then
  # Respect Mac mini memory/swap budget during parallel compiles.
  JOBS=4
fi

mkdir -p "${CACHE_DIR}"

verify_sha256() {
  local file="$1" expected="$2"
  local actual
  actual="$(shasum -a 256 "${file}" | awk '{print $1}')"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "ERROR: SHA-256 mismatch for ${file}: expected ${expected}, got ${actual}" >&2
    exit 1
  fi
}

fetch_pinned() {
  local name="$1" expected="$2" url="$3" fallback="${4:-}"
  local target="${CACHE_DIR}/${name}"
  if [[ -f "${target}" ]]; then
    verify_sha256 "${target}" "${expected}"
    return 0
  fi
  echo "[fetch] ${name}"
  if ! curl -fsSL --retry 3 -o "${target}.tmp" "${url}"; then
    if [[ -n "${fallback}" ]]; then
      curl -fsSL --retry 3 -o "${target}.tmp" "${fallback}"
    else
      rm -f "${target}.tmp"
      return 1
    fi
  fi
  verify_sha256 "${target}.tmp" "${expected}"
  mv "${target}.tmp" "${target}"
}

fetch_pinned "tmux-${TMUX_VERSION}.tar.gz" "${TMUX_SRC_SHA256}" "${TMUX_SRC_URL}"
fetch_pinned "libevent-${LIBEVENT_VERSION}-stable.tar.gz" "${LIBEVENT_SRC_SHA256}" "${LIBEVENT_SRC_URL}"
fetch_pinned "ncurses-${NCURSES_VERSION}.tar.gz" "${NCURSES_SRC_SHA256}" "${NCURSES_SRC_URL}" "${NCURSES_SRC_FALLBACK_URL}"
fetch_pinned "utf8proc-${UTF8PROC_VERSION}.tar.gz" "${UTF8PROC_SRC_SHA256}" "${UTF8PROC_SRC_URL}"
fetch_pinned "tmux-${TMUX_VERSION}-linux-arm64.tar.gz" "${LINUX_ARM64_SHA256}" "${LINUX_ARM64_URL}"
fetch_pinned "tmux-${TMUX_VERSION}-linux-x86_64.tar.gz" "${LINUX_X64_SHA256}" "${LINUX_X64_URL}"
fetch_pinned "LICENSES.tar.gz" "${LICENSES_SHA256}" "${LICENSES_URL}"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/oysterun-tmux-build.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

build_macos_arch() {
  local node_arch="$1"   # arm64 | x64
  local clang_arch="$2"  # arm64 | x86_64
  local host_triple="$3" # aarch64-apple-darwin | x86_64-apple-darwin
  local arch_work="${WORK_DIR}/darwin-${node_arch}"
  local prefix="${arch_work}/prefix"
  local src="${arch_work}/src"
  mkdir -p "${prefix}" "${src}"

  local cc_flags="-arch ${clang_arch} -mmacosx-version-min=${MACOS_MIN_OS} -isysroot ${SDK_PATH} -O2 -Werror=unguarded-availability-new"
  local ld_flags="-arch ${clang_arch} -mmacosx-version-min=${MACOS_MIN_OS} -isysroot ${SDK_PATH}"

  echo "=== Building darwin-${node_arch} (${clang_arch}, minos=${MACOS_MIN_OS}) ==="

  # 1. libevent (static only, no openssl; disable pipe2 which macOS 27 SDK exposes above minos 13.0)
  tar -xzf "${CACHE_DIR}/libevent-${LIBEVENT_VERSION}-stable.tar.gz" -C "${src}"
  (
    cd "${src}/libevent-${LIBEVENT_VERSION}-stable"
    MACOSX_DEPLOYMENT_TARGET="${MACOS_MIN_OS}" \
    CC="clang ${cc_flags}" \
    CFLAGS="${cc_flags}" \
    LDFLAGS="${ld_flags}" \
    ac_cv_func_pipe2=no \
    ./configure \
      --build="${BUILD_TRIPLE}" \
      --host="${host_triple}" \
      --prefix="${prefix}" \
      --disable-shared \
      --enable-static \
      --disable-openssl \
      --disable-libevent-regress \
      --disable-samples \
      >/dev/null
    make -j"${JOBS}" >/dev/null
    make install >/dev/null
  )

  # 2. ncurses (static only, termlib split, wide-char not required for tmux -ltinfo/-lncurses)
  tar -xzf "${CACHE_DIR}/ncurses-${NCURSES_VERSION}.tar.gz" -C "${src}"
  (
    cd "${src}/ncurses-${NCURSES_VERSION}"
    MACOSX_DEPLOYMENT_TARGET="${MACOS_MIN_OS}" \
    CC="clang ${cc_flags}" \
    CFLAGS="${cc_flags}" \
    LDFLAGS="${ld_flags}" \
    ./configure \
      --build="${BUILD_TRIPLE}" \
      --host="${host_triple}" \
      --with-build-cc="clang" \
      --prefix="${prefix}" \
      --without-shared \
      --with-normal \
      --without-ada \
      --without-cxx \
      --without-cxx-binding \
      --without-tests \
      --without-manpages \
      --without-debug \
      --without-progs \
      --disable-lib-suffixes \
      --disable-db-install \
      --with-termlib \
      --with-default-terminfo-dir=/usr/share/terminfo \
      --with-terminfo-dirs=/etc/terminfo:/lib/terminfo:/usr/share/terminfo \
      >/dev/null
    make -j"${JOBS}" >/dev/null
    make install.libs install.includes >/dev/null
  )

  # 3. utf8proc (static archive only)
  tar -xzf "${CACHE_DIR}/utf8proc-${UTF8PROC_VERSION}.tar.gz" -C "${src}"
  (
    cd "${src}/utf8proc-${UTF8PROC_VERSION}"
    MACOSX_DEPLOYMENT_TARGET="${MACOS_MIN_OS}" \
    make -j"${JOBS}" CC="clang ${cc_flags}" AR="ar" libutf8proc.a >/dev/null
    mkdir -p "${prefix}/lib" "${prefix}/include"
    cp libutf8proc.a "${prefix}/lib/libutf8proc.a"
    cp utf8proc.h "${prefix}/include/utf8proc.h"
  )

  # 4. tmux (statically linked against libevent_core.a, libncurses.a, libtinfo.a, libutf8proc.a)
  tar -xzf "${CACHE_DIR}/tmux-${TMUX_VERSION}.tar.gz" -C "${src}"
  (
    cd "${src}/tmux-${TMUX_VERSION}"
    MACOSX_DEPLOYMENT_TARGET="${MACOS_MIN_OS}" \
    CC="clang" \
    CFLAGS="${cc_flags} -I${prefix}/include" \
    CPPFLAGS="-I${prefix}/include" \
    LDFLAGS="${ld_flags} -L${prefix}/lib" \
    LIBEVENT_CFLAGS="-I${prefix}/include" \
    LIBEVENT_LIBS="${prefix}/lib/libevent_core.a" \
    LIBNCURSES_CFLAGS="-I${prefix}/include/ncurses" \
    LIBNCURSES_LIBS="${prefix}/lib/libncurses.a" \
    LIBTINFO_CFLAGS="-I${prefix}/include/ncurses" \
    LIBTINFO_LIBS="${prefix}/lib/libtinfo.a" \
    LIBUTF8PROC_CFLAGS="-I${prefix}/include" \
    LIBUTF8PROC_LIBS="${prefix}/lib/libutf8proc.a" \
    ac_cv_func_pipe2=no \
    ac_cv_func_malloc_0_nonnull=yes \
    ac_cv_func_realloc_0_nonnull=yes \
    ./configure \
      --build="${BUILD_TRIPLE}" \
      --host="${host_triple}" \
      --prefix="${prefix}" \
      --enable-utf8proc \
      --disable-jemalloc \
      >/dev/null
    make -j"${JOBS}" >/dev/null
    make install >/dev/null
  )

  local built_bin="${prefix}/bin/tmux"
  strip -x "${built_bin}"
  chmod 0755 "${built_bin}"

  # Strict portability assertions:
  local actual_arch
  actual_arch="$(lipo -archs "${built_bin}")"
  if [[ "${actual_arch}" != "${clang_arch}" ]]; then
    echo "ERROR: Expected arch ${clang_arch}, got ${actual_arch} for ${built_bin}" >&2
    exit 1
  fi

  local non_system_libs
  non_system_libs="$(otool -L "${built_bin}" | tail -n +2 | awk '{print $1}' | grep -vE '^/usr/lib/(libSystem\.B\.dylib|libresolv\.9\.dylib)$' || true)"
  if [[ -n "${non_system_libs}" ]]; then
    echo "ERROR: Non-system dylib dependency found in ${built_bin}:" >&2
    echo "${non_system_libs}" >&2
    exit 1
  fi

  local minos
  minos="$(otool -l "${built_bin}" | awk '/minos/{print $2; exit}')"
  if [[ "${minos}" != "${MACOS_MIN_OS}" ]]; then
    echo "ERROR: Expected minos ${MACOS_MIN_OS}, got ${minos} for ${built_bin}" >&2
    exit 1
  fi

  if nm -u "${built_bin}" | grep -qE '^_pipe2$'; then
    echo "ERROR: Forbidden macOS >13.0 symbol _pipe2 found in ${built_bin}" >&2
    exit 1
  fi

  if [[ "${clang_arch}" == "$(uname -m)" ]]; then
    local reported_version
    reported_version="$("${built_bin}" -V)"
    if [[ "${reported_version}" != "tmux ${TMUX_VERSION}" ]]; then
      echo "ERROR: Expected 'tmux ${TMUX_VERSION}', got '${reported_version}'" >&2
      exit 1
    fi
  fi

  mkdir -p "${OUT_DIR}/bin/darwin-${node_arch}"
  cp "${built_bin}" "${OUT_DIR}/bin/darwin-${node_arch}/tmux"
  chmod 0755 "${OUT_DIR}/bin/darwin-${node_arch}/tmux"
  echo "  OK darwin-${node_arch}: $(wc -c < "${OUT_DIR}/bin/darwin-${node_arch}/tmux" | tr -d ' ') bytes, minos=${minos}, arch=${actual_arch}"
}

if [[ "${TERMINFO_MANIFEST_ONLY}" -eq 0 ]]; then
  rm -rf "${OUT_DIR}"
  mkdir -p "${OUT_DIR}/bin" "${OUT_DIR}/terminfo" "${OUT_DIR}/licenses"

  # 1. Build macOS arm64 and x64 from pinned source tarballs
  build_macos_arch "arm64" "arm64" "aarch64-apple-darwin"
  build_macos_arch "x64" "x86_64" "x86_64-apple-darwin"

  # 2. Extract pinned official static musl Linux arm64 and x64 binaries
  echo "=== Extracting official static musl Linux binaries (tmux-builds v${TMUX_VERSION}) ==="
  mkdir -p "${OUT_DIR}/bin/linux-arm64" "${OUT_DIR}/bin/linux-x64"
  tar -xzf "${CACHE_DIR}/tmux-${TMUX_VERSION}-linux-arm64.tar.gz" -C "${OUT_DIR}/bin/linux-arm64" tmux
  tar -xzf "${CACHE_DIR}/tmux-${TMUX_VERSION}-linux-x86_64.tar.gz" -C "${OUT_DIR}/bin/linux-x64" tmux
  chmod 0755 "${OUT_DIR}/bin/linux-arm64/tmux" "${OUT_DIR}/bin/linux-x64/tmux"
  file "${OUT_DIR}/bin/linux-arm64/tmux" | grep -q "ELF 64-bit.*ARM aarch64.*statically linked"
  file "${OUT_DIR}/bin/linux-x64/tmux" | grep -q "ELF 64-bit.*x86-64.*statically linked"

  # 3. Extract upstream licenses
  tar -xzf "${CACHE_DIR}/LICENSES.tar.gz" -C "${OUT_DIR}/licenses"
  chmod 0644 "${OUT_DIR}/licenses/"*
else
  rm -rf "${OUT_DIR}/terminfo"
  mkdir -p "${OUT_DIR}/terminfo"
fi

# 4. Compile compact private terminfo database from pinned ncurses 6.5 source
#    using ncurses 6.5's own tic built cleanly for the build host (zero Homebrew dependency).
echo "=== Compiling compact private terminfo from ncurses ${NCURSES_VERSION} ==="
TERMINFO_STAGE="${WORK_DIR}/terminfo-src"
TERMINFO_FULL="${WORK_DIR}/terminfo-full"
TIC_PREFIX="${WORK_DIR}/host-tic"
mkdir -p "${TERMINFO_STAGE}" "${TERMINFO_FULL}" "${TIC_PREFIX}"
tar -xzf "${CACHE_DIR}/ncurses-${NCURSES_VERSION}.tar.gz" -C "${TERMINFO_STAGE}"
(
  cd "${TERMINFO_STAGE}/ncurses-${NCURSES_VERSION}"
  ./configure \
    --prefix="${TIC_PREFIX}" \
    --without-shared \
    --without-ada \
    --without-cxx \
    --without-cxx-binding \
    --without-tests \
    --without-manpages \
    --without-debug \
    --disable-db-install \
    --with-termlib \
    >/dev/null
  make -j"${JOBS}" -C include >/dev/null
  make -j"${JOBS}" -C ncurses >/dev/null
  make -j"${JOBS}" -C progs tic >/dev/null
)
HOST_TIC="${TERMINFO_STAGE}/ncurses-${NCURSES_VERSION}/progs/tic"
"${HOST_TIC}" -x -o "${TERMINFO_FULL}" "${TERMINFO_STAGE}/ncurses-${NCURSES_VERSION}/misc/terminfo.src" 2>/dev/null
KEEP_TERMS=(
  "d/dumb"
  "v/vt100"
  "v/vt220"
  "a/ansi"
  "l/linux"
  "x/xterm"
  "x/xterm-256color"
  "s/screen"
  "s/screen-256color"
  "t/tmux"
  "t/tmux-256color"
)
for rel in "${KEEP_TERMS[@]}"; do
  src_ti="${TERMINFO_FULL}/${rel}"
  if [[ ! -f "${src_ti}" ]]; then
    # macOS tic uses hex-encoded subdir (e.g. 78/xterm-256color) on case-insensitive APFS
    first_char="${rel%%/*}"
    term_name="${rel#*/}"
    hex_dir="$(printf '%02x' "'${first_char}")"
    src_ti="${TERMINFO_FULL}/${hex_dir}/${term_name}"
  fi
  if [[ ! -f "${src_ti}" ]]; then
    echo "ERROR: Missing compiled terminfo entry for ${rel}" >&2
    exit 1
  fi
  # Write BOTH standard letter subdir (Linux/POSIX ncurses) AND hex subdir (macOS APFS ncurses fallback)
  first_char="${rel%%/*}"
  term_name="${rel#*/}"
  hex_dir="$(printf '%02x' "'${first_char}")"
  mkdir -p "${OUT_DIR}/terminfo/${first_char}" "${OUT_DIR}/terminfo/${hex_dir}"
  cp "${src_ti}" "${OUT_DIR}/terminfo/${first_char}/${term_name}"
  cp "${src_ti}" "${OUT_DIR}/terminfo/${hex_dir}/${term_name}"
  chmod 0644 "${OUT_DIR}/terminfo/${first_char}/${term_name}" "${OUT_DIR}/terminfo/${hex_dir}/${term_name}"
done

# 5. Generate manifest.json with exact SHA-256, bytes, and upstream provenance
python3 - "${OUT_DIR}" "${TMUX_VERSION}" "${TMUX_PROTOCOL_VERSION}" "${LIBEVENT_VERSION}" "${NCURSES_VERSION}" "${UTF8PROC_VERSION}" "${MUSL_VERSION}" "${MACOS_MIN_OS}" <<'PY'
import hashlib, json, os, sys

out_dir, tmux_ver, proto_ver, libevent_ver, ncurses_ver, utf8proc_ver, musl_ver, mac_min = sys.argv[1:9]

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()

targets_spec = [
    ("darwin-arm64", "darwin", "arm64", "Mach-O 64-bit arm64 (static libevent/ncurses/utf8proc)", mac_min, ["/usr/lib/libSystem.B.dylib", "/usr/lib/libresolv.9.dylib"]),
    ("darwin-x64", "darwin", "x64", "Mach-O 64-bit x86_64 (static libevent/ncurses/utf8proc)", mac_min, ["/usr/lib/libSystem.B.dylib", "/usr/lib/libresolv.9.dylib"]),
    ("linux-arm64", "linux", "arm64", "ELF 64-bit aarch64 static musl (tmux/tmux-builds)", "linux-any-glibc-independent", []),
    ("linux-x64", "linux", "x64", "ELF 64-bit x86_64 static musl (tmux/tmux-builds)", "linux-any-glibc-independent", []),
]

targets = {}
for key, platform, arch, linking, min_os, allowed_dylibs in targets_spec:
    rel = f"bin/{key}/tmux"
    abs_path = os.path.join(out_dir, rel)
    targets[key] = {
        "platform": platform,
        "arch": arch,
        "relative_path": rel,
        "sha256": sha256_file(abs_path),
        "bytes": os.path.getsize(abs_path),
        "linking": linking,
        "min_os": min_os,
        "allowed_dylibs": allowed_dylibs,
    }

terminfo_entries = {}
ti_root = os.path.join(out_dir, "terminfo")
for root, _, files in sorted(os.walk(ti_root)):
    for name in sorted(files):
        full = os.path.join(root, name)
        rel = os.path.relpath(full, out_dir).replace(os.sep, "/")
        terminfo_entries[rel] = sha256_file(full)

license_entries = {}
lic_root = os.path.join(out_dir, "licenses")
for name in sorted(os.listdir(lic_root)):
    full = os.path.join(lic_root, name)
    if os.path.isfile(full):
        rel = os.path.relpath(full, out_dir).replace(os.sep, "/")
        license_entries[rel] = sha256_file(full)

manifest = {
    "schema_version": 1,
    "tmux_version": tmux_ver,
    "protocol_version": int(proto_ver),
    "terminfo_dir": "terminfo",
    "licenses_dir": "licenses",
    "build_recipe": "tool_scripts/build_bundled_tmux.sh",
    "upstream_sources": {
        "tmux": {
            "version": tmux_ver,
            "url": f"https://github.com/tmux/tmux/releases/download/{tmux_ver}/tmux-{tmux_ver}.tar.gz",
            "sha256": "fabf29af2d69e2760f3d07aed912f281907290a25ec4459e31e4b8cff154d0c9",
            "license": "ISC / BSD-style (see licenses/COPYING.tmux)",
        },
        "libevent": {
            "version": f"{libevent_ver}-stable",
            "url": f"https://github.com/libevent/libevent/releases/download/release-{libevent_ver}-stable/libevent-{libevent_ver}-stable.tar.gz",
            "sha256": "92e6de1be9ec176428fd2367677e61ceffc2ee1cb119035037a27d346b0403bb",
            "license": "BSD-3-Clause (see licenses/LICENSE.libevent)",
        },
        "ncurses": {
            "version": ncurses_ver,
            "url": f"https://ftp.gnu.org/gnu/ncurses/ncurses-{ncurses_ver}.tar.gz",
            "sha256": "136d91bc269a9a5785e5f9e980bc76ab57428f604ce3e5a5a90cebc767971cc6",
            "license": "MIT/X11-style (see licenses/COPYING.ncurses)",
        },
        "utf8proc": {
            "version": utf8proc_ver,
            "url": f"https://github.com/JuliaStrings/utf8proc/releases/download/v{utf8proc_ver}/utf8proc-{utf8proc_ver}.tar.gz",
            "sha256": "da15a8b5c1ae1b267884599c8f937a006f7c1afed5c69fba01f1bdb1abfc25ff",
            "license": "MIT + Unicode (see licenses/LICENSE.utf8proc)",
        },
        "tmux_builds_linux_static": {
            "version": f"v{tmux_ver}",
            "musl_version": musl_ver,
            "linux_arm64_url": f"https://github.com/tmux/tmux-builds/releases/download/v{tmux_ver}/tmux-{tmux_ver}-linux-arm64.tar.gz",
            "linux_arm64_sha256": "8ded7724c932105d36caa6a3ba841f9dd4f31ae825c4c5e1edce8fd9a30ecca2",
            "linux_x64_url": f"https://github.com/tmux/tmux-builds/releases/download/v{tmux_ver}/tmux-{tmux_ver}-linux-x86_64.tar.gz",
            "linux_x64_sha256": "246a351ab97115f5ed73b76e34cf483e7fdfbee36ba0b1d2ccac6b3210b59c20",
            "licenses_url": f"https://github.com/tmux/tmux-builds/releases/download/v{tmux_ver}/LICENSES.tar.gz",
            "licenses_sha256": "8ca7257508bc598d9688cc1fe86fe50bf22666ebf700eff09bf9ddb293155753",
            "license": "MIT musl + component licenses (see licenses/COPYRIGHT.musl)",
        },
    },
    "targets": targets,
    "terminfo_entries": terminfo_entries,
    "licenses": license_entries,
}

with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PY

echo "=== Built private tmux bundle at ${OUT_DIR} ==="
ls -lh "${OUT_DIR}/bin/"*/tmux
