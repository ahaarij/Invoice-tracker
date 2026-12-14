# -*- mode: python ; coding: utf-8 -*-
# PyInstaller spec for the E-Invoicing Tracker (same layout as AMail.spec: one folder, no console).
# Client data is never bundled: app/data, app/demo, plan, templates and test data stay out of the build,
# because installers are published as GitHub release downloads.
import sys
from pathlib import Path

IS_WIN = sys.platform == "win32"
ROOT = Path(SPECPATH)
EXCLUDE_DIRS = {"data", "demo"}

app_files = []
for p in (ROOT / "app").rglob("*"):
    rel = p.relative_to(ROOT / "app")
    if p.is_file() and rel.parts[0] not in EXCLUDE_DIRS and p.name != ".DS_Store":
        app_files.append((str(p), str(Path("app") / rel.parent)))

a = Analysis(
    [str(ROOT / "launcher" / "tracker.py")],
    pathex=[str(ROOT / "launcher"), str(ROOT / "tally-connector")],
    binaries=[],
    datas=app_files + [
        (str(ROOT / "tally-connector" / "tally_bridge.py"), "tally-connector"),
        (str(ROOT / "tally-connector" / "config.default.json"), "tally-connector"),
        (str(ROOT / "tally-connector" / "README.md"), "tally-connector"),
        (str(ROOT / "README.md"), "."),
    ],
    hiddenimports=["tally_bridge", "version"],
    excludes=["tkinter", "PySide6", "PyQt5", "numpy", "openpyxl"],
    noarchive=False,
)
pyz = PYZ(a.pure, a.zipped_data)
exe = EXE(
    pyz, a.scripts, [], exclude_binaries=True, name="EInvoicingTracker",
    debug=False, strip=False, upx=False, console=False,
    icon=str(ROOT / "assets" / "tracker.ico") if IS_WIN and (ROOT / "assets" / "tracker.ico").exists() else None,
)
coll = COLLECT(exe, a.binaries, a.zipfiles, a.datas, strip=False, upx=False, name="EInvoicingTracker")
