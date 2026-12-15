# Updates, releases and signing

## How automatic updates work

- Releases are published on GitHub: <https://github.com/VanVolen/mlvmail/releases>.
- Every installed MLV Mail checks
  `https://github.com/VanVolen/mlvmail/releases/latest/download/latest.json`
  20 seconds after it starts and then every 6 hours. When a newer version
  exists, a notice offers **Install and restart**. Settings → Updates & about
  has a manual **Check for updates** button.
- The update installs silently (per-user install, no admin prompt) and MLV Mail
  restarts. Accounts, settings, signatures and the mail cache are kept: they
  live in `%LOCALAPPDATA%\me.studiomlv.mail`, not in the program folder.
- Every update is **signed** with the project's private updater key. The app
  contains only the public key and refuses any file not signed with the
  private key, so nobody can push a fake update even with access to the
  download location.

The repository is public so that installed apps can download releases without
any token. It contains no passwords or keys: mail passwords live only in each
PC's Windows Credential Manager.

## Publishing a new version

1. Commit your changes and push them:

   ```bash
   git add -A
   git commit -m "Describe the change"
   git push
   ```

2. Release (pick a higher version number than the current one):

   ```bash
   npm run release -- 1.2.0
   ```

   This sets the version everywhere, commits, tags `v1.2.0` and pushes.
3. GitHub Actions ("Release" workflow) runs the tests, builds the installer,
   signs it and publishes the release with `latest.json`. It takes about
   15 minutes. Follow it at <https://github.com/VanVolen/mlvmail/actions>.
4. Installed apps pick the update up at their next check (within 6 hours, or
   right away with **Check for updates**).

Version numbers: `1.2.0` → `1.2.1` for fixes, `1.3.0` for new features.

## The signing key (important)

- Private key: `%USERPROFILE%\.tauri\mlv-mail.key` (on the PC where the
  update system was set up). Public key: same folder, `.pub`, and copied
  into `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`.
- The private key is also stored as the GitHub repository secret
  `TAURI_SIGNING_PRIVATE_KEY` (Settings → Secrets and variables → Actions).
  It has no password, so `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is not needed.
- **Back the private key up** (password manager or a USB stick in a safe
  place). If it is lost, already installed apps can never accept another
  update; every PC would need a manual reinstall with a new key.
- **Never commit it** (`*.key` is in `.gitignore`) and never send it by email.

## Building locally

`npm run app:build` builds the app with the updater. Signing the updater
files needs the key in the environment (PowerShell):

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content "$env:USERPROFILE\.tauri\mlv-mail.key" -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npx tauri build --bundles nsis
```

Without the key the build stops at the signing step; use the GitHub release
instead.

## Windows SmartScreen (Authenticode)

The installer is not Authenticode-signed, so the first manual install shows
"Windows protected your PC" → **More info** → **Run anyway**. Updates
installed by the app itself do not show this. To remove the warning, buy a
code-signing certificate and add to `tauri.conf.json` → `bundle.windows`:

```json
"certificateThumbprint": "<SHA1 thumbprint>",
"timestampUrl": "http://timestamp.digicert.com"
```
