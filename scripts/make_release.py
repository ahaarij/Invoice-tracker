"""Prepare an update release (same flow as AMail's version.json).

  1. Bump VERSION in launcher/version.py, run build_exe.bat and build_installer.bat.
  2. python scripts/make_release.py
     -> writes version.json with the installer's download URL and SHA-256.
  3. On GitHub: create release v<version> and attach installer_output/EInvoicingTracker-Setup-<version>.exe
  4. Commit and push version.json. Installed trackers offer the update the next time they start.
     Upload the installer (step 3) BEFORE pushing version.json, or trackers will try to fetch a missing file.
"""
import hashlib, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPO = "ahaarij/Invoice-tracker"
ver = re.search(r'^VERSION\s*=\s*"([^"]+)"', (ROOT / "launcher" / "version.py").read_text(), re.M).group(1)
exe = ROOT / "installer_output" / f"EInvoicingTracker-Setup-{ver}.exe"
if not exe.exists():
    sys.exit(f"{exe.name} not found. Run build_exe.bat and build_installer.bat first.")
h = hashlib.sha256()
with open(exe, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)
manifest = {"version": ver, "win_url": f"https://github.com/{REPO}/releases/download/v{ver}/{exe.name}", "win_sha256": h.hexdigest()}
(ROOT / "version.json").write_text(json.dumps(manifest, indent=2) + "\n")
print(json.dumps(manifest, indent=2))
print(f"\nNext: create GitHub release v{ver}, attach {exe.name}, then commit and push version.json.")
