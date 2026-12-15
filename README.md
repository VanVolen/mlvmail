# MLV Mail

Windows desktop email client for **Studio MLV**. It connects directly to the
company's existing cPanel IMAP/SMTP server — no custom server, no DNS/MX
changes, and Roundcube keeps working alongside it.

- Tauri 2 + Rust backend (IMAP, SMTP, MIME, SQLite cache, sync, notifications)
- React + TypeScript (strict) + Vite + Tailwind frontend
- Native Windows toasts, system tray, autostart, single instance
- Passwords in Windows Credential Manager; untrusted email HTML sanitized and sandboxed
- Signed automatic updates from [GitHub Releases](https://github.com/VanVolen/mlvmail/releases)

**Download:** the latest installer is on the
[Releases page](https://github.com/VanVolen/mlvmail/releases/latest)
(`MLV.Mail_<version>_x64-setup.exe`). Installed apps update themselves.

```
cPanel mail server ──IMAP/SMTP over TLS──┬── PC 1  MLV Mail
                                         ├── PC 2  MLV Mail
                                         └── PC 3  MLV Mail
```

## Documentation

| Document | Contents |
| --- | --- |
| [docs/INSTALLATION.md](docs/INSTALLATION.md) | Installing, configuring accounts from cPanel, uninstalling |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | Everyday use, shortcuts, contacts import from Roundcube, signatures |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Design, sync engine, notifications, multi-PC behaviour, known limitations |
| [docs/SECURITY.md](docs/SECURITY.md) | Credential storage, TLS, HTML isolation, local data |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Common problems and fixes, logs |
| [docs/UPDATES_AND_SIGNING.md](docs/UPDATES_AND_SIGNING.md) | Automatic updates, publishing a release (`npm run release -- x.y.z`), signing key |

## Development

Prerequisites (Windows 10/11 x64):

- Node.js 20+ and npm
- Rust (stable, MSVC toolchain) — `winget install Rustlang.Rustup`
- Visual Studio 2022 Build Tools with "Desktop development with C++"
- WebView2 runtime (preinstalled on Windows 11)

```bash
npm install
```

Run the full app with hot reload:

```bash
npm run app:dev
```

Run only the UI in a browser against a built-in fake backend (for design work; no mail access):

```bash
npm run dev
```

Checks:

```bash
npm run typecheck
```

```bash
npm test
```

```bash
cd src-tauri && cargo test
```

## Production build

```bash
npm run app:build
```

Output:

- `src-tauri/target/release/bundle/nsis/MLV Mail_1.0.0_x64-setup.exe` — recommended installer (per-user, no admin rights)
- `src-tauri/target/release/bundle/msi/MLV Mail_1.0.0_x64_en-US.msi` — alternative for managed deployment

To publish a version that installed apps update to, use
`npm run release -- x.y.z` (GitHub Actions builds and signs it; see
[docs/UPDATES_AND_SIGNING.md](docs/UPDATES_AND_SIGNING.md)). The installer is
not Authenticode-signed, so Windows SmartScreen warns on the first manual install.

Regenerate icons after changing the artwork script: `npm run icons`.

## Project layout

```
src/                     React frontend
  app/                   App shell, routing, global shortcuts
  components/            layout, sidebar, mailbox, messages, composer, attachments,
                         accounts, settings, common UI
  hooks/ stores/         React Query hooks, Zustand stores
  services/api.ts        Typed wrappers for every Tauri command
  dev/mockBackend.ts     Browser-only fake backend (dev builds only)
src-tauri/
  src/email/imap         Connection (TLS/STARTTLS), folder discovery, modified UTF-7
  src/email/synchronization  Per-account workers, UID sync engine, IDLE monitor
  src/email/smtp         Submission with explicit accepted/failed/unknown outcomes
  src/email/mime         Parsing, ammonia sanitization, message building
  src/email/actions.rs   Server-first flag/move/delete/append/search operations
  src/database           SQLite schema access (migrations in src-tauri/migrations)
  src/notifications      Windows toasts, de-duplication, quiet hours
  src/tray               Tray icon/menu, unread indicator
  src/credentials        Windows Credential Manager
  src/commands           Tauri command handlers
  capabilities/          Least-privilege window permissions
docs/                    Documentation
```
