#!/usr/bin/env python3
"""Optional lightweight Linux desktop tray for Oysterun Host (P848 §2.2).

- Follows the exact Override 1 menu structure:
  - Local only: single honest item "Enable Remote Access…" -> /app/setup?step=phone (NO Copy Remote URL row).
  - Remote Ready: both "Generate QR Code" and "Copy Remote URL".
- Gracefully exits with code 0 when no graphical display or AppIndicator library is available
  (e.g. headless SSH or GNOME without AppIndicator extension).
"""

import json
import os
import subprocess
import sys
import urllib.request


def build_menu_descriptors(state):
    items = []
    if state.get("update_available"):
        ver = state.get("newest_version") or ""
        suffix = f" (v{ver})" if ver else ""
        items.append({
            "id": "update_available",
            "title": f"Update Available{suffix}",
            "enabled": True,
            "separator_before": False,
        })

    managed_ready = bool(state.get("managed_remote_ready", state.get("remote_ready")))
    self_hosted_active = bool(state.get("self_hosted_active"))
    any_remote_ready = bool(state.get("any_remote_ready", managed_ready or self_hosted_active))
    pairing_qr_available = bool(state.get("pairing_qr_available", any_remote_ready))
    effective_remote_url = state.get("remote_url") or (state.get("self_hosted_url") if self_hosted_active else None)

    if not state.get("reachable"):
        status_title = "Starting Oysterun Host…"
    elif state.get("setup_required"):
        status_title = "Setup required · Local only"
    elif managed_ready:
        status_title = "Running · Remote Ready"
    elif self_hosted_active:
        status_title = "Running · Self-Hosted"
    elif any_remote_ready:
        status_title = "Running · Remote Ready"
    else:
        status_title = "Running · Local only"

    items.append({
        "id": "status",
        "title": status_title,
        "enabled": False,
        "separator_before": bool(state.get("update_available")),
    })
    items.append({
        "id": "open_oysterun",
        "title": "Open Oysterun",
        "enabled": True,
        "separator_before": True,
    })

    if any_remote_ready:
        items.append({
            "id": "generate_qr_code",
            "title": "Generate QR Code",
            "enabled": pairing_qr_available,
            "separator_before": False,
        })
        items.append({
            "id": "copy_remote_url",
            "title": "Copy Remote URL",
            "enabled": bool(effective_remote_url),
            "separator_before": False,
        })
    else:
        items.append({
            "id": "enable_remote_access",
            "title": "Enable Remote Access…",
            "enabled": True,
            "separator_before": False,
        })

    items.append({
        "id": "host_preferences",
        "title": "Host Preferences",
        "enabled": True,
        "separator_before": False,
    })
    items.append({
        "id": "stop_host",
        "title": "Stop Oysterun Host",
        "enabled": True,
        "separator_before": True,
    })
    return items


def dump_menu_state(mode):
    is_remote = mode == "remote-ready"
    is_self_hosted = mode == "self-hosted"
    sample = {
        "reachable": True,
        "setup_required": mode == "setup-required",
        "remote_ready": is_remote,
        "managed_remote_ready": is_remote,
        "self_hosted_active": is_self_hosted,
        "any_remote_ready": is_remote or is_self_hosted,
        "pairing_qr_available": is_remote or is_self_hosted,
        "remote_url": (
            "https://example.oysterun.app"
            if is_remote
            else ("https://oysterun.example.com" if is_self_hosted else None)
        ),
        "self_hosted_url": "https://oysterun.example.com" if is_self_hosted else None,
        "update_available": mode == "update-available",
        "newest_version": "2.0.0" if mode == "update-available" else None,
    }
    print(json.dumps(build_menu_descriptors(sample), indent=2))


def read_port():
    cfg_dir = os.environ.get("OYSTERUN_CONFIG_DIR") or os.path.expanduser("~/.oysterun")
    for cfg_path in (
        os.path.join(cfg_dir, "config", "host.json"),
        os.path.join(cfg_dir, "config.json"),
    ):
        try:
            with open(cfg_path, "r", encoding="utf-8") as fh:
                port = int(json.load(fh).get("port") or 8802)
                return port if 0 < port < 65536 else 8802
        except Exception:
            continue
    return 8802


def poll_health(port):
    state = {
        "reachable": False,
        "setup_required": False,
        "remote_ready": False,
        "managed_remote_ready": False,
        "self_hosted_active": False,
        "any_remote_ready": False,
        "pairing_qr_available": False,
        "local_url": f"http://localhost:{port}",
        "remote_url": None,
        "self_hosted_url": None,
        "update_available": False,
        "newest_version": None,
    }
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                state["reachable"] = True
                state["setup_required"] = bool(data.get("setup_required"))
                state["remote_ready"] = bool(data.get("remote_ready"))
                state["managed_remote_ready"] = bool(data.get("managed_remote_ready", state["remote_ready"]))
                state["self_hosted_active"] = bool(data.get("self_hosted_active"))
                state["any_remote_ready"] = bool(data.get("any_remote_ready", state["remote_ready"] or state["self_hosted_active"]))
                state["pairing_qr_available"] = bool(data.get("pairing_qr_available", state["any_remote_ready"]))
                state["local_url"] = data.get("local_url") or state["local_url"]
                state["self_hosted_url"] = data.get("self_hosted_url") or None
                state["remote_url"] = data.get("remote_url") or (state["self_hosted_url"] if state["self_hosted_active"] else None)
                state["update_available"] = bool(data.get("update_available"))
                state["newest_version"] = data.get("newest_version") or None
    except Exception:
        pass
    return state


def main():
    if "--dump-menu-state" in sys.argv:
        idx = sys.argv.index("--dump-menu-state")
        mode = sys.argv[idx + 1] if idx + 1 < len(sys.argv) else "local-only"
        dump_menu_state(mode)
        return 0

    if not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
        return 0

    try:
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import GLib, Gtk
        indicator_mod = None
        for ns in ("AyatanaAppIndicator3", "AppIndicator3"):
            try:
                gi.require_version(ns, "0.1")
                indicator_mod = __import__(f"gi.repository.{ns}", fromlist=[ns])
                break
            except Exception:
                continue
        if indicator_mod is None:
            return 0
    except Exception:
        # Graceful no-op when GTK/AppIndicator is absent (e.g. minimal GNOME desktop).
        return 0

    port = read_port()
    indicator = indicator_mod.Indicator.new(
        "oysterun-host",
        "oysterun-host",
        indicator_mod.IndicatorCategory.APPLICATION_STATUS,
    )
    indicator.set_status(indicator_mod.IndicatorStatus.ACTIVE)

    def open_url(url):
        subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def copy_text(text):
        for cmd in (["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
            try:
                proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
                proc.communicate(text.encode("utf-8"), timeout=2)
                return
            except Exception:
                continue

    def stop_host(_widget):
        for bin_path in (
            os.environ.get("OYSTERUN_CLI_BIN") or "",
            os.path.expanduser("~/.local/bin/oysterun"),
            "/usr/local/bin/oysterun",
        ):
            if bin_path and os.access(bin_path, os.X_OK):
                subprocess.run([bin_path, "stop"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                break
        Gtk.main_quit()

    def refresh():
        state = poll_health(port)
        base = state["local_url"].rstrip("/")
        menu = Gtk.Menu()
        for entry in build_menu_descriptors(state):
            if entry["separator_before"]:
                menu.append(Gtk.SeparatorMenuItem())
            item = Gtk.MenuItem(label=entry["title"])
            item.set_sensitive(bool(entry["enabled"]))
            item_id = entry["id"]
            if item_id == "update_available":
                item.connect("activate", lambda _w: open_url(f"{base}/app/settings#host-preferences-update-section"))
            elif item_id == "open_oysterun":
                dest = f"{base}/app/setup" if state["setup_required"] else f"{base}/app/sessions"
                item.connect("activate", lambda _w, u=dest: open_url(u))
            elif item_id == "enable_remote_access":
                item.connect("activate", lambda _w: open_url(f"{base}/app/setup?step=phone&intent=managed_bind"))
            elif item_id == "generate_qr_code":
                item.connect("activate", lambda _w: open_url(f"{base}/app/setup?step=phone&intent=direct_pair"))
            elif item_id == "copy_remote_url":
                effective_url = state.get("remote_url") or state.get("self_hosted_url") or ""
                item.connect("activate", lambda _w, u=effective_url: copy_text(u))
            elif item_id == "host_preferences":
                item.connect("activate", lambda _w: open_url(f"{base}/app/settings"))
            elif item_id == "stop_host":
                item.connect("activate", stop_host)
            menu.append(item)
        menu.show_all()
        indicator.set_menu(menu)
        return True

    refresh()
    GLib.timeout_add_seconds(5, refresh)
    Gtk.main()
    return 0


if __name__ == "__main__":
    sys.exit(main())
