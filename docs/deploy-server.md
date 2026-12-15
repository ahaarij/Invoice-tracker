# Hosting the tracker on the Windows server (Cloudflare Tunnel)

Same setup as fxlog: the tracker runs on the office server on `127.0.0.1:8765` only, and the server's existing
Cloudflare Tunnel publishes it at **https://tracker.cred-desk.com** (or the name you choose). No ports are opened;
Cloudflare provides HTTPS. Everyone signs in with their own username and password.

## What runs where

- **Tracker server** (`server/`, FastAPI): the pages, sign-in, the shared data in `data\tracker.db` (SQLite), and the
  Tally bridge. Tally is reached from the server at `TALLY_URL` in `.env`, so users' PCs need nothing installed.
- **Shared data:** each part (companies, targets, invoices, bank, deals, the 2027 allocation, ...) is saved on its own
  with a version. Open pages pick up other people's saves within 20 seconds. If two people change the same part at the
  same moment, the second save is refused and that person sees the newer version, so nothing is silently overwritten.
- **Activity log:** sign-ins, saves, Tally postings and user changes, under **Users** (admins).

## Install

1. **Python 3.10+** from python.org with **Install for all users** and **Add python.exe to PATH** ticked
   (the tracker runs as SYSTEM, which can't use a per-user Python). **Git for Windows** with default options.
2. Get the code:
   ```
   git clone https://github.com/ahaarij/Invoice-tracker.git C:\invoice-tracker
   ```
3. In PowerShell **as Administrator**:
   ```
   cd C:\invoice-tracker
   powershell -ExecutionPolicy Bypass -File deploy\windows\setup-server.ps1 -Hostname tracker.cred-desk.com
   ```
   It creates `.venv` and `.env` (new `SECRET_KEY`, `TRACKER_HTTPS=1`, `TALLY_URL=http://localhost:9000`), locks `data\`
   and `.env` to Administrators/SYSTEM, registers the scheduled tasks below, starts the tracker, prints the **first admin
   password**, and adds the hostname to the Cloudflare Tunnel (`add-tunnel-route.ps1`, as for fxlog).

| Task | When | What |
|---|---|---|
| E-Invoicing Tracker | at boot | runs the tracker; restarts it if it stops. Log `data\logs\server.log` |
| E-Invoicing Tracker update | every 5 min | pulls new commits from GitHub, runs the tests, restarts; rolls back on failure. Log `data\logs\update.log` |
| E-Invoicing Tracker backup (hourly) | every hour | `data\backups\hourly\`, newest 48 kept |
| E-Invoicing Tracker backup (daily) | 02:00 | `data\backups\daily\`, newest 90 kept |

4. Open https://tracker.cred-desk.com, sign in as **admin**, then **Account** → change the password, and **Users** → add
   everyone (each gets a one-time password to change).
5. Recommended, as for fxlog: a **Cloudflare Access** application for the hostname that only lets your team's emails
   through. Failed sign-ins also block an address for 15 minutes after 5 tries.

## Moving the data in

- **Tracker data from the Mac:** on the Mac, Setup → **Download backup**. Copy the file to the server privately
  (USB or a private share, **not GitHub or email**), then on the server:
  ```
  .venv\Scripts\python.exe -m server.cli import-backup C:\path\to\einvoicing-tracker-backup.json --as admin
  ```
  Or, signed in as admin: Setup → **Restore backup**.
- **2027 allocation:** 2027 allocation tab → **Load allocation data file…** → `alloc2027-seed.json` (same private copy).

## Tally

Set `TALLY_URL` in `C:\invoice-tracker\.env` to Tally's XML port as seen from the server
(`http://localhost:9000` if Tally runs on the server, else e.g. `http://192.168.1.20:9000`), then
`deploy\windows\stop-server.ps1` and `Start-ScheduledTask -TaskName "E-Invoicing Tracker"`.
In the tracker: Setup → Tally connection → **Test connection**.

## Updates, backups, restore

Whatever is pushed to `main` goes live within about 5 minutes, after the tests pass (`tests/test_public.py`).
To restore a backup: `deploy\windows\stop-server.ps1`, copy it over `data\tracker.db` (delete `tracker.db-wal` / `-shm`),
then `Start-ScheduledTask -TaskName "E-Invoicing Tracker"`. Copy `data\backups\daily\` off the server now and then.

## Commands
```
.venv\Scripts\python -m server.cli serve [--host 127.0.0.1 --port 8765]
.venv\Scripts\python -m server.cli create-user NAME [--admin]
.venv\Scripts\python -m server.cli backup FILE|FOLDER [--keep N]
.venv\Scripts\python -m server.cli import-backup FILE.json [--as NAME]
```
