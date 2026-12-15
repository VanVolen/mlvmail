# Installing and configuring MLV Mail

## Requirements

- Windows 10 (21H2 or later) or Windows 11, 64-bit
- Microsoft Edge WebView2 Runtime — included in Windows 11; the installer downloads it on Windows 10 if missing (needs internet)
- Network access to the company mail server on ports 993 (IMAP) and 465 or 587 (SMTP)

No administrator rights are needed: the NSIS installer installs per user into
`%LOCALAPPDATA%\MLV Mail`.

## Install

1. Download the latest `MLV.Mail_<version>_x64-setup.exe` from
   <https://github.com/VanVolen/mlvmail/releases/latest> and run it.
2. If Windows SmartScreen shows "Windows protected your PC" (expected for an
   unsigned build), choose **More info → Run anyway**. See
   [UPDATES_AND_SIGNING.md](UPDATES_AND_SIGNING.md) for removing this warning
   with a code-signing certificate.
3. Finish the wizard. MLV Mail appears in the Start menu.

After this first install, MLV Mail updates itself: it checks GitHub every few
hours and offers **Install and restart** when a new version is out.

For managed deployment, the MSI (`MLV Mail_1.0.0_x64_en-US.msi`) can be pushed
with Intune/GPO (`msiexec /i "MLV Mail_1.0.0_x64_en-US.msi" /qn`).

## Find the mail server settings in cPanel

MLV Mail needs the real mail host names, which are **not** necessarily the
server name (`sr-whm1015`), the shared IP (`185.102.77.51`) or the website
address.

1. Log in to cPanel → **Email** → **Email Accounts**.
2. Next to the mailbox (e.g. `info@studiomlv.me`) click **Connect Devices**.
3. Use the **Secure SSL/TLS Settings (Recommended)** column:

| Setting | Typical cPanel value |
| --- | --- |
| Username | the full address, e.g. `info@studiomlv.me` |
| Incoming server | `mail.studiomlv.me` (or the server's own host name) |
| IMAP port | **993**, security **SSL/TLS** |
| Outgoing server | same host as incoming |
| SMTP port | **465**, security **SSL/TLS** (or 587 with STARTTLS) |

Use the host name that cPanel lists. If the certificate on `mail.studiomlv.me`
is not valid, cPanel usually shows the server host name (e.g.
`sr-whm1015.<provider-domain>`) instead — use exactly what it shows; MLV Mail
refuses connections whose certificate does not match the host name.

## Add an account

1. Start MLV Mail → **Add email account**.
2. Enter the address, the name recipients should see and the mailbox password.
3. MLV Mail tries to discover settings automatically (cPanel autoconfig,
   Thunderbird database, or a secure probe of `mail.<domain>`). Always compare
   the result with *Connect Devices*.
4. **Test connection** signs in to IMAP and SMTP without sending anything.
5. **Save account**. On the first account you can choose to start MLV Mail
   with Windows (recommended so notifications arrive).
6. Optional: **Send a test email to myself**.

Existing messages are downloaded in the background and treated as already
seen — you will not get notifications for old mail.

### Shared mailboxes (e.g. info@)

Add the same account on every PC that should see it. All PCs read the same
server mailbox: read/unread, flags, moves, deletions and Sent items are
shared through the server. Each PC can show its own notification for a new
message.

## Uninstall

Settings → Apps → Installed apps → **MLV Mail** → Uninstall (or Control Panel
→ Programs).

The uninstaller removes the program. To also remove local data:

1. Before uninstalling, remove each account in **Settings → Accounts →
   Remove from this PC** (deletes its saved password from Credential Manager
   and its cache), **or** after uninstalling:
2. Delete `%LOCALAPPDATA%\me.studiomlv.mail` (cache database, message cache, logs).
3. Open **Credential Manager → Windows Credentials** and remove entries named
   `imap:<id>.MLV Mail` / `smtp:<id>.MLV Mail`.

Removing MLV Mail never deletes anything on the mail server.

## Updating

Install the newer setup over the existing installation. Settings, accounts and
cache in `%LOCALAPPDATA%\me.studiomlv.mail` are preserved; the database is
migrated automatically.
