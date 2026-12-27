# Oysterun Private Bundled `tmux` Runtime (P881)

Oysterun ships a self-contained private `tmux` runtime inside the installed package and macOS app bundle so the sidebar Terminal works immediately on clean macOS and Linux machines without requiring users to install `tmux`, Homebrew, compilers, or modify `PATH`.

- **Never added to user `PATH`** — invoked strictly by verified absolute path.
- **Never loads `~/.tmux.conf`** — always invokes `-f /dev/null` with a Host-owned private socket under `~/.otx/hosts/<host-hash>/`.
- **Never touches user `tmux` servers, `~/.npmrc`, npm prefix, Node, or AI providers.**

## Pinned Upstream Versions & Licenses

| Component | Version | Upstream Source | SHA-256 | License |
| --- | --- | --- | --- | --- |
| `tmux` | `3.8a` (`PROTOCOL_VERSION 8`) | `https://github.com/tmux/tmux/releases/download/3.8a/tmux-3.8a.tar.gz` | `fabf29af2d69e2760f3d07aed912f281907290a25ec4459e31e4b8cff154d0c9` | ISC / BSD-style (`licenses/COPYING.tmux`) |
| `libevent` | `2.1.12-stable` | `https://github.com/libevent/libevent/releases/download/release-2.1.12-stable/libevent-2.1.12-stable.tar.gz` | `92e6de1be9ec176428fd2367677e61ceffc2ee1cb119035037a27d346b0403bb` | BSD-3-Clause (`licenses/LICENSE.libevent`) |
| `ncurses` | `6.5` | `https://ftp.gnu.org/gnu/ncurses/ncurses-6.5.tar.gz` | `136d91bc269a9a5785e5f9e980bc76ab57428f604ce3e5a5a90cebc767971cc6` | MIT/X11-style (`licenses/COPYING.ncurses`) |
| `utf8proc` | `2.11.2` | `https://github.com/JuliaStrings/utf8proc/releases/download/v2.11.2/utf8proc-2.11.2.tar.gz` | `da15a8b5c1ae1b267884599c8f937a006f7c1afed5c69fba01f1bdb1abfc25ff` | MIT + Unicode (`licenses/LICENSE.utf8proc`) |
| `musl` (Linux static builds) | `1.2.5` via `tmux/tmux-builds v3.8a` | `https://github.com/tmux/tmux-builds/releases/tag/v3.8a` | arm64 `8ded7724...`; x64 `246a351a...`; licenses `8ca72575...` | MIT (`licenses/COPYRIGHT.musl`) |

Full upstream license texts are distributed alongside the binaries in `licenses/` and indexed by SHA-256 in `manifest.json`.

## Platform Targets & Portability Guarantees

- **`darwin-arm64` / `darwin-x64`**: Cross-compiled from the pinned C source tarballs on macOS with `MACOSX_DEPLOYMENT_TARGET=13.0` (`-mmacosx-version-min=13.0`), `-Werror=unguarded-availability-new`, `ac_cv_func_pipe2=no`, `--disable-jemalloc`, and statically linked `libevent_core.a`, `libncurses.a`, `libtinfo.a`, and `libutf8proc.a`. Links only `/usr/lib/libSystem.B.dylib` and `/usr/lib/libresolv.9.dylib` (zero Homebrew or developer-machine paths). Compatible with Hardened Runtime signing and Apple notarization.
- **`linux-arm64` / `linux-x64`**: Fully static musl ELF 64-bit binaries from official `tmux/tmux-builds v3.8a` (zero glibc version dependency; runs on Ubuntu 22.04+ and other Linux distributions without installing system packages).
- **`terminfo/`**: Compact compiled terminfo database (`dumb`, `vt100`, `vt220`, `ansi`, `linux`, `xterm`, `xterm-256color`, `screen`, `screen-256color`, `tmux`, `tmux-256color`) compiled from `ncurses 6.5` in both standard single-letter and macOS hex-encoded subdirectories.

## Reproducible Rebuild & Patching Procedure

1. Update version constants and pinned SHA-256 digests in `tool_scripts/build_bundled_tmux.sh` (and apply any security patch before `./configure` if patching a component).
2. Run on macOS with Xcode SDK installed:
   ```bash
   bash tool_scripts/build_bundled_tmux.sh
   ```
   This rebuilds `darwin-arm64` and `darwin-x64` from source, verifies `lipo`, `otool -L`, `otool -l` (`minos 13.0`), and `nm -u` (no `_pipe2`), extracts and SHA-256 verifies the static musl Linux binaries and licenses, compiles `terminfo/` from `ncurses 6.5`, and regenerates `manifest.json`.
3. To rebuild the Linux static musl binaries from source (instead of using `tmux/tmux-builds` release tarballs), use the official `tmux/tmux-builds` musl build scripts (`build_musl.sh`, `build_libevent.sh`, `build_ncurses.sh`, `build_utf8proc.sh`, `build_tmux.sh --enable-static`) on `linux/amd64` and `linux/arm64`, verify `file` shows `statically linked`, and update `manifest.json`.
4. Re-run `node tool_scripts/verify_oysterun_runtime.mjs` and the P881 test suite before releasing npm and macOS DMG packages.
