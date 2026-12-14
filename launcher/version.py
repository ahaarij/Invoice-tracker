"""Single source of the version number. make_release.py updates it; build_installer.bat reads it."""
VERSION = "1.0.0"
# version.json on the main branch of the repo: the installed app checks it at start-up for a newer build.
MANIFEST_URL = "https://raw.githubusercontent.com/ahaarij/Invoice-tracker/main/version.json"
