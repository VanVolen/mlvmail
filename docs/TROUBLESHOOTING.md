# Troubleshooting

The connection indicator in the title bar shows the overall state; hover it
for per-account details, click it to check mail now. Settings → Accounts shows
each account's state and last sync.

## Connection problems

| Message | Cause | Fix |
| --- | --- | --- |
| *Authentication failed* / *Password required* | Wrong or changed password, or account suspended | Settings → Accounts → **Update password**. Verify by logging in to Roundcube. |
| *Could not resolve 'mail.…'* | Wrong host name or no DNS/internet | Copy the host from cPanel → Connect Devices. |
| *Secure connection failed … certificate could not be verified* | Certificate does not match the host name or is expired | Use the exact host shown by cPanel *Connect Devices* (often the server's host name). Never disable verification; ask the host to renew AutoSSL if expired. |
| *Server refused STARTTLS* | Port/security mismatch | Use 993 + SSL/TLS (IMAP), 465 + SSL/TLS or 587 + STARTTLS (SMTP). |
| *The server did not respond in time* | Firewall/VPN/network | Check ports 993 and 465/587 are allowed outbound. |
| Repeated reconnecting / "too many connections" | Hosting connection limit | Each account uses 2 connections per PC. Close other mail clients on that PC; ask the host for the per-IP IMAP limit if many PCs share one public IP. |
| SMTP fails, IMAP works | Different SMTP host/port, or SMTP needs another password | Edit account → outgoing settings; enable "different password" if required. |

## Notifications

- Check **Settings → Notifications** (global switch, per-account switch, quiet
  hours, sender filter) and use **Send test notification**.
- Check Windows: Settings → System → Notifications → **MLV Mail** is on, and
  Focus / Do Not Disturb is off.
- MLV Mail must be running (tray icon visible). Enable "Start MLV Mail when
  Windows starts". Notifications do not arrive while the app is quit or the PC is off.
- In development builds (`npm run app:dev`) toasts show as "Windows PowerShell"; this is normal.
- No notification for older mail is by design: existing messages are historical
  on first setup, and backlogs after being offline are summarized.

## Sending

- **Outbox → Failed**: the server rejected the message (reason shown). Fix and Retry.
- **Status unknown**: the connection dropped while sending. Look in Sent (or
  ask the recipient) before choosing Retry — it may already have been delivered.
- "Sent, but not saved to Sent folder": the message went out; only the copy
  failed (e.g. mailbox quota full). Check the Sent folder mapping in Settings →
  Accounts → Folder mapping.
- Large attachments: cPanel commonly limits messages to ~25–50 MB (base64
  encoding adds ~33%). Use a file-transfer link for large CAD/BIM sets.

## Folders look wrong / missing messages

- Settings → Synchronization → **Sync now**, or **Rebuild** for one account
  (re-downloads the local cache; nothing on the server is touched).
- Wrong Sent/Drafts/Trash folder: Settings → Accounts → Folder mapping.
- Very old messages not listed: only the newest N per folder are cached
  (Settings → Synchronization). Use search with "Search on the mail server" to
  find older mail.
- Search says "Showing downloaded messages only": press Enter or **Search
  server** to search the whole mailbox.

## Local database problems

If the database is corrupted, MLV Mail moves it aside
(`mlv-mail.db.corrupt-<time>`), creates a new one, restores account definitions
from `accounts-backup.json` and re-downloads mail. Passwords stay in Credential
Manager. Signatures, contacts and local settings are not in the backup — export
contacts periodically if they matter.

## Logs

Settings → Privacy & security → **Open logs** (`%LOCALAPPDATA%\me.studiomlv.mail\logs`).
Turn on **Diagnostic logging** for more detail, restart, reproduce, then send
the newest `mlv-mail.*.log`. Logs never contain passwords or message bodies,
but may contain server names, folder names and email addresses.

## First-deployment verification checklist

Run once against the real studiomlv.me server before rolling out:

- [ ] Add info@studiomlv.me with cPanel settings; IMAP and SMTP tests pass.
- [ ] Folders (Inbox, Sent, Drafts, Trash, Spam, custom) map correctly.
- [ ] Send a message from webmail to the account: toast appears within seconds with the window closed to tray.
- [ ] Mark read on PC 1 → appears read in Roundcube and on PC 2.
- [ ] Move a message to a project folder in Roundcube → MLV Mail follows.
- [ ] Send from MLV Mail → arrives; copy visible in Roundcube Sent.
- [ ] Draft autosave → visible in Roundcube Drafts, only one copy.
- [ ] Save a large DWG/PDF attachment; open a PDF.
- [ ] Unplug network → offline indicator; reconnect → resumes. Sleep/resume → resumes.
- [ ] Restart the app → no repeated notifications.
