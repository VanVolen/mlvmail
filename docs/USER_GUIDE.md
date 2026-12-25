# MLV Mail user guide

## The window

- **Left**: New email, your folders (Inbox, Drafts, Sent, Archive, Spam, Trash,
  then project folders), Contacts and Settings. With several accounts there is
  an **All inboxes** view and one section per account (coloured dot).
- **Middle**: message list with search, filters (All / Unread / Flagged /
  Attachments) and sort. Ctrl+click or Shift+click to select several messages.
- **Right**: the selected message. Drag the dividers to resize; the sizes are
  remembered. ⤢ opens a message in full view.

Closing the window keeps MLV Mail running in the tray so new-mail
notifications continue. Use the tray icon → **Quit MLV Mail** to exit
completely (or change this in Settings → General).

## Chat view

The two small icons above the Inbox switch between the **classic** message
list and **chat view** (also in Settings → General → Inbox view). Chat view
shows one row per person, with everything you wrote to each other in one
history, whichever folder it is in. Drafts, Trash and Spam are left out. Other
folders and search results always use the classic list.

- **Mail you send to several people** is in the chat of each of them. Under the
  message you see who else got it: *Also to*, *Cc* and *Bcc*. Click a name to go
  to that person's chat.
- **Mail you receive** is in the chat of the person who sent it, with the other
  recipients listed and a note when you were only in Cc or not listed at all.
- Bubbles show the text without signatures and quoted history (**•••** means
  something is hidden). Double-click a bubble, or point at it and press the
  envelope, to **open the full mail** as in classic view; **Back to chat** or Esc
  returns.
- **Write a message** at the bottom: **Enter** sends, Shift+Enter starts a new
  line. It answers the newest mail, or another one if you press its reply arrow.
  The line above the box always shows the subject and who will receive it. A
  reply goes **only to that person** unless you press **Reply to all**. People
  who were in Bcc are never added. **New subject** starts a separate mail.
- Quick replies include your reply signature but not the quoted original. Use ⤢
  to continue in the full editor.
- Opening a chat marks its messages as read.

## New-mail notifications

New mail appears as a red popup in the bottom-right corner of the screen. It
stays until you close it with **✕** (or **Dismiss all** when several are
stacked). Click a popup to open that message. You can switch to standard
Windows notifications, or use both, in Settings → Notifications → Notification
style.

## Privacy mode

For when others can see your screen. Turn it on with the bell icon (top
right) → **Privacy mode**, or in Settings → Privacy & security → **Hide
sender and content**. It is off by default.

- New-mail notifications only say "New email"; no sender, subject or text.
- In the message list, senders, subjects and previews are blurred until you
  point at a message. The message you open is shown normally.
- A "Private" badge in the top bar shows that it is on.

## Reading

- Remote images are blocked until you click **Load images** (or trust the
  sender). This prevents senders from tracking when you open their email.
- Clicking a link shows where it really goes before opening your browser.
- **More (…)**: view as plain text, all headers, source, copy sender address
  or message ID.
- Attachments: double-click or ↗ to open with the default app, ↓ to save,
  **Save all** for every attachment. CAD/BIM files (DWG, DXF, PLN, IFC, RVT…)
  are shown with type badges and can be saved normally. Executable files are
  never opened from MLV Mail.

## Writing

- **New email** (Ctrl+N), **Reply** (Ctrl+R), **Reply all** (Ctrl+Shift+R),
  **Forward** (Ctrl+L, includes attachments).
- Type names or addresses; suggestions come from your contacts, people you
  wrote to and senders in your mail.
- Attach with the paperclip or by dropping files onto the window.
- Put pictures inside the text with the image button in the toolbar, or paste
  one (Ctrl+V, e.g. a screenshot). Click a picture to resize it: drag the red
  corner handle, or choose Small / Medium / Large / Original. Pictures up to
  8 MB can be placed in the text; send larger files as attachments.
- Drafts save automatically (on this PC every few seconds, on the server about
  every 30 seconds and when you close the composer). Continue them from Drafts →
  **Edit draft**.
- **Send** (Ctrl+Enter). "Message sent" means the mail server accepted it for
  delivery. Problems appear in **Outbox** (left sidebar).

## Organizing

- Right-click a message for reply, mark read/unread, flag, archive, move to
  any folder, save attachments or delete.
- Right-click a folder to create a subfolder, rename or delete it. Use folders
  per project, e.g. *Projekti / Vila Budva*. Changes apply on the server and so
  appear in Roundcube and on the other PCs.
- **Delete** moves to Trash; deleting inside Trash/Spam is permanent.

## Search

- Search looks only in the folder you have open (e.g. searching in Inbox
  never shows Sent messages). Click **Search all folders** above the results
  to widen one search, or choose **All folders** in Settings → General →
  Search to make that the default.
- Type in the search box: matches from mail already on this PC appear at
  once, and when you pause typing MLV Mail searches the whole mailbox on the
  server and adds the rest as they are found (press **Enter** to start that
  immediately). Sender, recipient and subject matches come first; matches in
  the message text follow, which can take longer on big folders.
- **Advanced search** (Ctrl+Shift+F): sender, recipient, subject, dates,
  account/folder, attachments, unread, flagged.
- Tip: search a project name to find all related correspondence.

## Contacts

Contacts are stored on this PC.

**Import from Roundcube**: Roundcube → Contacts → select the address book →
**Export** (downloads a `.vcf` file). In MLV Mail: Contacts → Import / Export →
**Import vCard or CSV…**. Duplicate addresses are skipped. Export works the same
way, e.g. to copy contacts to another PC.

## Signatures

Settings → Accounts → choose the account → **Signatures** → New signature.
Add text, links and a logo image (≤ 300 KB). Choose which signature is the
default for new messages and for replies. In the composer, the **Signature**
menu switches or removes the signature for that message. Roundcube signatures
are not copied automatically — paste them into a new signature.

## Keyboard shortcuts

| Action | Default |
| --- | --- |
| New email | Ctrl+N |
| Reply / Reply all / Forward | Ctrl+R / Ctrl+Shift+R / Ctrl+L |
| Send | Ctrl+Enter |
| Search / Advanced search | Ctrl+F / Ctrl+Shift+F |
| Move to Trash | Delete |
| Mark read/unread | Ctrl+Q |
| Flag | Ctrl+Shift+G |
| Next / previous message | ↓ / ↑ |
| Check mail now | F5 |
| Settings | Ctrl+, |
| Close dialog / composer | Esc |

Change them in Settings → Keyboard shortcuts. Single keys (Delete, arrows)
never trigger while you are typing.
