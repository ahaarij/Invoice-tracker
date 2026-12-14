"""E-Invoicing Tracker launcher (the installed EInvoicingTracker.exe).

Starts two local-only servers and opens the tracker in the browser:
  * the tracker page   http://127.0.0.1:8765   (the browser keeps the data, per this address)
  * the Tally connector http://127.0.0.1:8770  (forwards confirmed deals to Tally)

  EInvoicingTracker.exe          start (or, if already running, just open the page)
  EInvoicingTracker.exe --stop   stop the running tracker

User data folder (config.json, post_log.jsonl, launcher.log):
  Windows %APPDATA%\\EInvoicingTracker   macOS ~/Library/Application Support/EInvoicingTracker
Run from source:  python launcher/tracker.py
"""
from __future__ import annotations

import functools
import hashlib
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from version import MANIFEST_URL, VERSION  # noqa: E402

APP_PORT = 8765          # do not change: the browser stores the tracker's data per address
APP_URL = f"http://127.0.0.1:{APP_PORT}/index.html"
APP_NAME = "EInvoicingTracker"


def resource_dir() -> Path:
    """Folder holding app/ and tally-connector/: the PyInstaller bundle, or the repo when run from source."""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return HERE.parent


def data_dir() -> Path:
    if sys.platform.startswith("win"):
        base = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    d = base / APP_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


DATA = data_dir()
logging.basicConfig(filename=str(DATA / "launcher.log"), level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("tracker")


def message(text: str, title: str = "E-Invoicing Tracker", yes_no: bool = False) -> bool:
    """Native message box on Windows (no console in the installed app); stdout elsewhere."""
    if sys.platform.startswith("win"):
        import ctypes
        flags = 0x04 | 0x20 if yes_no else 0x40      # MB_YESNO|MB_ICONQUESTION or MB_ICONINFORMATION
        return ctypes.windll.user32.MessageBoxW(None, text, title, flags | 0x40000) == 6   # 6 = IDYES; 0x40000 = topmost
    print(text)
    return False


# ---------------------------------------------------------------- tracker page server
class AppHandler(SimpleHTTPRequestHandler):
    stop_event: threading.Event = None

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")          # always serve the installed version's files
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_GET(self):
        if self.path == "/__tracker":
            body = json.dumps({"app": APP_NAME, "version": VERSION}).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body); return
        super().do_GET()

    def do_POST(self):
        # Stop request from "EInvoicingTracker.exe --stop". Browsers cannot send this custom header cross-site
        # without a CORS preflight, which this server never approves, so a web page cannot stop the tracker.
        if self.path == "/__stop" and self.headers.get("X-Tracker-Stop") == "1" and self.headers.get("Origin") is None:
            self.send_response(204); self.end_headers()
            self.stop_event.set(); return
        self.send_response(404); self.end_headers()

    def log_message(self, *a):
        pass


def running_instance() -> dict | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{APP_PORT}/__tracker", timeout=2) as r:
            info = json.loads(r.read().decode())
            return info if info.get("app") == APP_NAME else None
    except Exception:
        return None


def stop_running() -> bool:
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{APP_PORT}/__stop", method="POST", headers={"X-Tracker-Stop": "1"})
        urllib.request.urlopen(req, timeout=3)
        return True
    except Exception:
        return False


# ---------------------------------------------------------------- Tally connector
def start_connector(threads: list) -> None:
    cfg = DATA / "config.json"
    default = resource_dir() / "tally-connector" / "config.default.json"
    if not cfg.exists() and default.exists():
        shutil.copyfile(default, cfg)
    os.environ["TRACKER_DATA_DIR"] = str(DATA)
    sys.path.insert(0, str(resource_dir() / "tally-connector"))
    try:
        import tally_bridge
        srv = tally_bridge.make_server()
    except OSError as e:
        log.warning("Tally connector not started (port in use?): %s", e)
        return
    except Exception:
        log.exception("Tally connector failed to start")
        return
    t = threading.Thread(target=srv.serve_forever, name="tally", daemon=True); t.start(); threads.append(srv)
    log.info("Tally connector on 127.0.0.1:%s -> %s", tally_bridge.CFG["port"], tally_bridge.CFG["tally_url"])


# ---------------------------------------------------------------- self-update (same scheme as AMail's updater)
def _ver(v: str):
    try:
        return tuple(int(x) for x in str(v).strip().split("."))
    except (ValueError, AttributeError):
        return None


def is_newer(remote: str, local: str) -> bool:
    r, l = _ver(remote), _ver(local)
    return bool(r and l and r > l)


def check_for_update() -> None:
    """Windows installed build only. Never raises; being offline never blocks start-up."""
    if not (getattr(sys, "frozen", False) and sys.platform.startswith("win") and MANIFEST_URL):
        return
    try:
        with urllib.request.urlopen(MANIFEST_URL, timeout=8) as r:
            m = json.loads(r.read().decode())
        url, sha = str(m.get("win_url", "")).strip(), str(m.get("win_sha256", "")).strip().lower()
        if not is_newer(str(m.get("version", "")), VERSION) or not url.startswith("https://") or len(sha) != 64:
            return
        if not message(f"Version {m['version']} of the E-Invoicing Tracker is available (you have {VERSION}).\n\n"
                       "Install it now? The tracker closes, updates and reopens. Your data is kept.", yes_no=True):
            return
        dest = Path(tempfile.gettempdir()) / f"EInvoicingTracker-Setup-{m['version']}.exe"
        h = hashlib.sha256()
        with urllib.request.urlopen(url, timeout=120) as r, open(dest, "wb") as f:
            for chunk in iter(lambda: r.read(65536), b""):
                f.write(chunk); h.update(chunk)
        if h.hexdigest() != sha:
            dest.unlink(missing_ok=True)
            log.error("Update download failed the checksum; not installed.")
            message("The update download did not pass its integrity check, so it was not installed.")
            return
        subprocess.Popen([str(dest), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", "/NORESTART"], close_fds=True)
        log.info("Update %s started", m["version"])
        os._exit(0)
    except Exception:
        log.exception("Update check failed")


# ---------------------------------------------------------------- main
def main(argv: list[str]) -> int:
    if "--stop" in argv:
        ok = stop_running()
        if "--quiet" not in argv:
            message("The E-Invoicing Tracker has been stopped." if ok else "The E-Invoicing Tracker was not running.")
        return 0
    if "--version" in argv:
        print(VERSION); return 0
    if running_instance():
        webbrowser.open(APP_URL)
        return 0
    app_dir = resource_dir() / "app"
    if not (app_dir / "index.html").exists():
        message(f"Tracker files are missing ({app_dir}). Reinstall the E-Invoicing Tracker.")
        return 1
    stop = threading.Event()
    AppHandler.stop_event = stop
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", APP_PORT), functools.partial(AppHandler, directory=str(app_dir)))
    except OSError:
        message(f"Port {APP_PORT} is used by another program, so the tracker cannot start.\n"
                "Close that program and start the tracker again.")
        return 1
    servers = [srv]
    threading.Thread(target=srv.serve_forever, name="app", daemon=True).start()
    start_connector(servers)
    log.info("Tracker %s serving %s at %s", VERSION, app_dir, APP_URL)
    webbrowser.open(APP_URL)
    threading.Thread(target=check_for_update, name="update", daemon=True).start()
    try:
        while not stop.wait(1):
            pass
    except KeyboardInterrupt:
        pass
    for s in servers:
        s.shutdown()
    log.info("Tracker stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
