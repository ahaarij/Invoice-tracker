# Deploying the E-Invoicing Tracker on a Windows PC

Same approach as AMail: build an `.exe` with PyInstaller, wrap it in an Inno Setup installer, and publish
updates through `version.json` on GitHub.

## What gets installed

- `C:\Program Files\EInvoicingTracker\EInvoicingTracker.exe`, which starts two local-only servers and opens the browser:
  - the tracker at **http://127.0.0.1:8765**
  - the Tally connector on **127.0.0.1:8770**
- Start Menu: **E-Invoicing Tracker**, **Stop E-Invoicing Tracker**, **Uninstall**. Optional desktop shortcut and
  "start with Windows".
- Settings and logs in `%APPDATA%\EInvoicingTracker`: `config.json` (Tally address), `post_log.jsonl`, `launcher.log`.

**Where the data lives:** the tracker's data (uploads, deals, the 2027 allocation and your edits) is stored in the
browser, for the address http://127.0.0.1:8765. Updating or reinstalling keeps it. Use the same browser on that PC,
and download a backup now and then (Setup → Download backup). Uninstalling doesn't delete it.

## One-time: build machine setup (the PC that builds the installer)

1. **Python 3.10+** is needed only to build, not to run the tracker. To see whether it is already there, open
   Command Prompt and run `py -0p`: it lists every installed Python with its path. If nothing is listed, install it from
   python.org with *Add python.exe to PATH* ticked. `build_exe.bat` finds it by itself (py launcher, PATH,
   `C:\Program Files\Python3*`); to use a particular one: `build_exe.bat "C:\Program Files\Python312\python.exe"`.
   It also clears `PYTHONHOME`/`PYTHONPATH` for the build, which ZKBioTime sets system-wide and which crashes Python.
2. Install **Inno Setup 6** from https://jrsoftware.org/isinfo.php
3. Install **Git**, then: `git clone https://github.com/ahaarij/Invoice-tracker.git`

## Build and install

```bat
cd Invoice-tracker
build_exe.bat          :: makes dist\EInvoicingTracker\EInvoicingTracker.exe
build_installer.bat    :: makes installer_output\EInvoicingTracker-Setup-<version>.exe
```

Run the installer (it asks for admin). It opens the tracker in the browser when it finishes.

## First run on the PC

1. **2027 allocation** tab → **Load allocation data file…** → choose `alloc2027-seed.json`.
   Client data is not in the repository or the installer; copy this file to the PC privately (USB or shared drive).
2. **Setup** → load the plan workbook and the filled buyer-seller mapping, as on the Mac.
3. **Tally:** edit `%APPDATA%\EInvoicingTracker\config.json` and set `tally_url` (e.g. `http://localhost:9000` if
   Tally runs on the same PC), then use **Stop E-Invoicing Tracker** and start it again. In the tracker:
   Setup → Tally connection → **Test connection**.
4. Moving data from the Mac: on the Mac, Setup → **Download backup**; on the PC, Setup → **Restore backup**.

## Releasing an update

1. Change `VERSION` in `launcher/version.py` (for example `1.0.1`).
2. `build_exe.bat`, then `build_installer.bat`.
3. `.venv\Scripts\python.exe scripts\make_release.py`: writes `version.json` with the download URL and SHA-256.
4. On GitHub, create release `v1.0.1` and attach `installer_output\EInvoicingTracker-Setup-1.0.1.exe`.
5. Commit and push `version.json` (only after step 4).

The next time the tracker starts on a PC, it asks whether to install the update. It downloads the installer,
checks the SHA-256 and installs it silently. If the check fails, nothing is installed.

## Troubleshooting

- **Nothing opens:** look at `%APPDATA%\EInvoicingTracker\launcher.log`.
- **"Port 8765 is used by another program":** something else is using the tracker's address. Close it; the port can't
  be changed without losing access to the data saved in the browser.
- **Tally not reachable:** check `tally_url` in `config.json`, and that Tally's XML port is on
  (TallyPrime: F1 → Settings → Connectivity → acts as *Both*, port 9000).
