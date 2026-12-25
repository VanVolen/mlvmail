// Development-only stand-in for the Rust backend so the UI can be designed
// in a plain browser (`npm run dev`). Loaded only when not running inside
// Tauri and only in dev builds; never shipped in production bundles.
/* eslint-disable @typescript-eslint/no-explicit-any */

const now = Math.floor(Date.now() / 1000);
const account = {
  id: "acc-1",
  email: "info@studiomlv.me",
  displayName: "Studio MLV",
  imapHost: "mail.studiomlv.me",
  imapPort: 993,
  imapSecurity: "tls",
  imapUsername: "info@studiomlv.me",
  smtpHost: "mail.studiomlv.me",
  smtpPort: 465,
  smtpSecurity: "tls",
  smtpUsername: "info@studiomlv.me",
  smtpSeparatePassword: false,
  color: "#A52C38",
  replyTo: null,
  notifyEnabled: true,
  syncEnabled: true,
  saveSentCopy: true,
  sentFolder: "INBOX.Sent",
  draftsFolder: "INBOX.Drafts",
  trashFolder: "INBOX.Trash",
  junkFolder: "INBOX.spam",
  archiveFolder: "INBOX.Archive",
  sortOrder: 0,
  createdAt: now,
};

const folder = (id: number, name: string, displayName: string, role: string | null, unread = 0, total = 0) => ({
  id,
  accountId: "acc-1",
  name,
  displayName,
  pathDisplay: name,
  delimiter: ".",
  role,
  selectable: true,
  subscribed: true,
  uidvalidity: 1,
  uidnext: 100,
  unreadCount: unread,
  totalCount: total,
  lastSyncAt: now,
});

const folders = [
  folder(1, "INBOX", "Inbox", "inbox", 4, 32),
  folder(2, "INBOX.Drafts", "Drafts", "drafts", 0, 1),
  folder(3, "INBOX.Sent", "Sent", "sent"),
  folder(4, "INBOX.Archive", "Archive", "archive"),
  folder(5, "INBOX.spam", "spam", "junk"),
  folder(6, "INBOX.Trash", "Trash", "trash"),
  folder(7, "INBOX.Projekti", "Projekti", null, 2, 12),
  folder(8, "INBOX.Projekti.Vila Budva", "Vila Budva", null, 1, 6),
  folder(9, "INBOX.Projekti.Stambeni objekat Podgorica", "Stambeni objekat Podgorica", null, 0, 4),
  folder(10, "INBOX.Klijenti", "Klijenti", null),
];

const senders = [
  ["Marko Petrović", "marko.petrovic@inzenjering.me", "Revised architectural drawings — Vila Budva", "Hello, attached is the updated documentation for the ground floor and section A-A. Please confirm the window schedule."],
  ["Ana Jovanović", "ana@konstrukcija.rs", "Structural calculations, phase 2", "Dear colleagues, please find the structural report for phase 2. The slab thickness at axis C has been revised to 22 cm."],
  ["Opština Budva", "urbanizam@budva.me", "Urbanističko-tehnički uslovi — rješenje", "Poštovani, u prilogu dostavljamo rješenje o UTU za katastarsku parcelu 1234/5 KO Budva."],
  ["Jelena Marić", "jelena.maric@gmail.com", "Kitchen layout question", "Hi! We looked at the latest plans and wondered whether the kitchen island could be moved closer to the terrace door."],
  ["Nikola Vuković", "nikola@mep-design.me", "MEP coordination meeting Thursday", "Can we move the coordination meeting to Thursday 11:00? I will bring the updated HVAC routing for levels 2 and 3."],
  ["Geodetski biro Kotor", "info@geobiro.me", "Geodetic survey — parcel 1234/5", "Survey completed. DWG and PDF attached, coordinates in MGI 1901 / Balkans zone 7."],
  ["Ivana Đukić", "ivana@stone-supply.com", "Offer: natural stone cladding", "Please find our offer for Bianco Carrara cladding, 3 cm, approx. 240 m2. Delivery 4–6 weeks."],
  ["BIMcloud", "noreply@graphisoft.com", "Teamwork project shared with you", "Petar shared the project 'Vila Budva v14' with you. Open it in Archicad to start collaborating."],
];

const messages = Array.from({ length: 32 }).map((_, i) => {
  const s = senders[i % senders.length]!;
  const att = i % 3 === 0;
  return {
    id: i + 1,
    accountId: "acc-1",
    folderId: 1,
    uidvalidity: 1,
    uid: 100 - i,
    messageId: `m${i}@example.com`,
    inReplyTo: null,
    referencesIds: null,
    threadId: `t${i % 6}`,
    subject: i > 7 ? `${s[2]} (${Math.floor(i / 8) + 1})` : s[2],
    fromName: s[0],
    fromEmail: s[1],
    toJson: JSON.stringify([{ name: "Studio MLV", email: "info@studiomlv.me" }]),
    ccJson: "[]",
    date: now - i * 5400 - (i > 4 ? 86400 * Math.floor(i / 3) : 0),
    size: att ? 2_400_000 : 18_000,
    preview: s[3],
    seen: i >= 4,
    flagged: i === 2 || i === 9,
    answered: i === 5,
    draft: false,
    hasAttachments: att,
    attachmentNames: att ? "Vila_Budva_osnove.dwg, presjek_A-A.pdf" : "",
    bodyCached: true,
  };
});

// ---------- chat view ----------
const ME = "info@studiomlv.me";
const addr = (i: number) => ({ name: senders[i]![0], email: senders[i]![1] });
let nextId = 1000;
const sentMail = (p: { to: number[]; cc?: number[]; bcc?: number[]; subject: string; text: string; ago: number }) => ({
  ...messages[0]!,
  id: nextId++,
  folderId: 3,
  messageId: `s${nextId}@example.com`,
  subject: p.subject,
  fromName: "Studio MLV",
  fromEmail: ME,
  toJson: JSON.stringify(p.to.map(addr)),
  ccJson: JSON.stringify((p.cc ?? []).map(addr)),
  bccJson: JSON.stringify((p.bcc ?? []).map(addr)),
  date: now - p.ago,
  preview: p.text,
  seen: true,
  flagged: false,
  hasAttachments: false,
  attachmentNames: "",
});
const sentMessages = [
  sentMail({ to: [0, 1], cc: [4], bcc: [3], subject: "Vila Budva — coordination", text: "Hello both,\n\nplease align the slab openings before Friday. Model: https://example.com/vila-budva\n\nThanks!", ago: 1800 }),
  sentMail({ to: [0], subject: "Re: Revised architectural drawings — Vila Budva", text: "Received, thank you. The window schedule is fine.", ago: 3600 }),
  sentMail({ to: [3], subject: "Re: Kitchen layout question", text: "Of course, we will send two options.", ago: 9000 }),
];
// Marko also wrote to Ana, with us only in Cc.
messages.push({
  ...messages[0]!,
  id: 900,
  messageId: "cc1@example.com",
  subject: "Vila Budva — coordination",
  toJson: JSON.stringify([addr(1)]),
  ccJson: JSON.stringify([{ name: "Studio MLV", email: ME }]),
  date: now - 600,
  preview: "Ana, can you confirm the opening at axis C? I need it today.",
  seen: false,
  hasAttachments: false,
  attachmentNames: "",
});
// A long history, for paging.
for (let i = 0; i < 130; i++)
  messages.push({ ...messages[4]!, id: 2000 + i, messageId: `h${i}@example.com`, subject: `MEP notes ${Math.floor(i / 9)}`, preview: `History message ${i}. ${"Long text. ".repeat(i % 7)}`, date: now - 86400 * 20 - i * 20000, seen: true, hasAttachments: false, attachmentNames: "" });

const chatPairs = () => [
  ...messages.map((m) => ({ peer: m.fromEmail!, m: { ...m, bccJson: "[]" as string | null, outgoing: false } })),
  ...sentMessages.flatMap((m) =>
    [m.toJson, m.ccJson, m.bccJson].flatMap((l) => (JSON.parse(l) as { email: string }[]).map((a) => ({ peer: a.email, m: { ...m, outgoing: true } }))),
  ),
];
const chatWith = (peer: string) => chatPairs().filter((p) => p.peer === peer).map((p) => p.m).sort((a, b) => b.date - a.date);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const settings = {
  theme: "system",
  language: "en",
  closeToTray: true,
  startMinimized: false,
  onboardingDone: true,
  defaultView: "unified",
  confirmSend: false,
  searchScope: "folder",
  shortcuts: {},
  notifications: { enabled: true, style: "popup", sound: true, soundChoice: "Mail", showPreview: true, inboxOnly: true, quietHours: { enabled: false, start: "20:00", end: "07:00" }, catchUpThreshold: 5, senderFilter: [] },
  sync: { pollIntervalSecs: 120, folderSyncIntervalSecs: 600, maxHeadersPerFolder: 5000, bodyCacheMaxMb: 25, offlineQueue: false },
  privacy: { remoteImages: "block", confirmExternalLinks: true, debugLogging: false, hideMailDetails: false },
  layout: { sidebarWidth: 248, listWidth: 390, readingPane: "right", density: "comfortable", mailView: "classic" },
  updateChannel: "stable",
};

function detail(id: number) {
  const m = messages.find((x) => x.id === id) ?? sentMessages.find((x) => x.id === id) ?? messages[0]!;
  return {
    summary: m,
    parsed: {
      subject: m.subject,
      from: [{ name: m.fromName, email: m.fromEmail }],
      to: [{ name: "Studio MLV", email: "info@studiomlv.me" }],
      cc: [{ name: "Petar Lukić", email: "petar@studiomlv.me" }],
      bcc: [],
      replyTo: [],
      date: m.date,
      messageId: m.messageId,
      inReplyTo: null,
      references: [],
      html: `<p>Poštovani,</p><p>${m.preview}</p><p>Changes compared to the previous revision:</p><ul><li>Ground floor: staircase rotated 90°, new opening towards the terrace</li><li>Section A-A: parapet height corrected to 1.10 m</li><li>Window schedule updated (W04–W09)</li></ul><p>Please let me know if you need the IFC export as well.</p><p>Srdačan pozdrav,<br><b>${m.fromName}</b><br><span style="color:#888">dipl. ing. arh.</span></p>`,
      text: m.preview,
      hasRemoteContent: id % 2 === 1,
      attachments: m.hasAttachments
        ? [
            { index: 0, filename: "Vila_Budva_osnove_rev3.dwg", contentType: "image/vnd.dwg", size: 1_840_000, contentId: null, inline: false, dangerous: false },
            { index: 1, filename: "Presjek_A-A.pdf", contentType: "application/pdf", size: 512_000, contentId: null, inline: false, dangerous: false },
            { index: 2, filename: "Model_v14.ifc", contentType: "application/x-step", size: 6_200_000, contentId: null, inline: false, dangerous: false },
          ]
        : [],
      headers: [["From", `${m.fromName} <${m.fromEmail}>`], ["Subject", m.subject]],
    },
    remoteAllowed: false,
    senderTrusted: false,
    folderRole: "inbox",
    accountEmail: "info@studiomlv.me",
  };
}

const handlers: Record<string, (a: any) => unknown> = {
  list_accounts: () => [account],
  list_folders: () => folders,
  list_messages: (a) => {
    let items = messages.filter((m) => (a.query.folderId ? m.folderId === a.query.folderId || a.query.folderId !== 1 : true));
    if (a.query.folderId && a.query.folderId !== 1) items = items.slice(0, a.query.folderId === 7 ? 6 : 0);
    if (a.query.filter === "unread") items = items.filter((m) => !m.seen);
    if (a.query.filter === "flagged") items = items.filter((m) => m.flagged);
    if (a.query.filter === "attachments") items = items.filter((m) => m.hasAttachments);
    return { items: items.slice(a.query.offset, a.query.offset + a.query.limit), total: items.length };
  },
  get_message: (a) => detail(a.id),
  get_thread: (a) => messages.filter((m) => m.threadId === messages.find((x) => x.id === a.id)?.threadId).slice(0, 3),
  list_chats: ({ query: q }) => {
    const peers = [...new Set(chatPairs().map((p) => p.peer))];
    const items = peers
      .map((peer) => {
        const list = chatWith(peer);
        return { peer, name: senders.find((s) => s[1] === peer)?.[0] ?? null, total: list.length, unread: list.filter((m) => !m.seen).length, lastOutgoing: list[0]!.outgoing, last: list[0]! };
      })
      .filter((c) => (!q.unread || c.unread) && `${c.name} ${c.peer}`.toLowerCase().includes(q.text.toLowerCase()))
      .sort((a, b) => b.last.date - a.last.date);
    return { items: items.slice(q.offset, q.offset + q.limit), hasMore: items.length > q.offset + q.limit };
  },
  list_chat_messages: (a) => {
    const all = chatWith(a.peer);
    return { items: all.slice(a.offset, a.offset + a.limit), hasMore: all.length > a.offset + a.limit };
  },
  unread_in_chat: (a) => chatWith(a.peer).filter((m) => !m.seen),
  get_chat_body: async (a) => {
    await wait(150);
    const d = detail(a.id);
    return { text: d.summary.preview + (a.id === 1 ? "\n\nBest regards" : ""), trimmed: a.id % 2 === 1, replyTo: a.id === 6 ? [{ name: null, email: "office@geobiro.me" }] : [], attachments: d.parsed.attachments };
  },
  set_message_flag: (a) => messages.filter((m) => a.ids.includes(m.id)).forEach((m) => Object.assign(m, { [a.flag]: a.value })),
  send_message: async ({ request: r }) => {
    (window as any).__sent = [...((window as any).__sent ?? []), r];
    await wait(900);
    if (/fail/.test(r.text)) return { outboxId: "o1", status: "failed", error: "Mailbox unavailable", sentCopy: null, sentCopyError: null, messageId: "x@y" };
    const m = sentMail({ to: [], subject: r.subject, text: r.text.split("\n-- ")[0].trim(), ago: 0 });
    Object.assign(m, { toJson: JSON.stringify(r.to), ccJson: JSON.stringify(r.cc), date: Math.floor(Date.now() / 1000) });
    sentMessages.push(m);
    return { outboxId: "o1", status: "accepted", error: null, sentCopy: "saved", sentCopyError: null, messageId: m.messageId };
  },
  retry_outbox: () => ({ outboxId: "o1", status: "failed", error: "Mailbox unavailable", sentCopy: null, sentCopyError: null, messageId: null }),
  get_settings: () => settings,
  update_settings: (a) => Object.assign(settings, a.settings),
  sync_status: () => [{ accountId: "acc-1", state: "connected", message: null, lastSync: now - 30, idle: true }],
  list_outbox: () => [],
  list_signatures: () => [
    {
      id: "sig-1",
      accountId: "acc-1",
      name: "Studio MLV",
      isDefaultNew: true,
      isDefaultReply: true,
      createdAt: now,
      html: '<p><img src="https://i.imgur.com/sXTDixF.jpeg" width="331" height="161" alt="Studio MLV"></p><p>Studio MLV DOO</p><p>Bulevar Veljka Vlahovića 54a, 81 000 Podgorica, Crna Gora</p><p>tel: + 382 69 47 00 75</p><p>email: <a href="mailto:info@studiomlv.me">info@studiomlv.me</a></p><p><span style="background: #303030; padding: 5px 20px;"><a style="color: white; text-decoration: none; text-transform: uppercase; font-weight: 900;" title="STUDIO MLV" href="http://www.studiomlv.me" rel="noopener noreferrer">Posjetite naš sajt ↗</a></span></p>',
    },
  ],
  list_local_drafts: () => [],
  take_pending_navigation: () => null,
  suggest_addresses: () => senders.slice(0, 4).map((s) => ({ name: s[0], email: s[1], source: "contact" })),
  list_contacts: () =>
    senders.slice(0, 6).map((s, i) => ({ id: `c${i}`, name: s[0], emailsJson: JSON.stringify([s[1]]), organization: s[1]?.split("@")[1] ?? null, phone: null, notes: null, createdAt: now, updatedAt: now })),
  app_info: () => ({ version: "1.0.0", dataDir: "C:\\Users\\you\\AppData\\Local\\me.studiomlv.mail", logDir: "", cacheBytes: 48_000_000, updaterConfigured: false }),
  list_trusted_senders: () => [],
  get_autostart: () => true,
  search_messages: (a) => ({ items: messages.filter((m) => `${m.subject} ${m.preview} ${m.fromName}`.toLowerCase().includes(String(a.query.text ?? "").toLowerCase())), localOnly: !a.query.server, serverError: null, warning: null }),
  "plugin:window|is_maximized": () => false,
};

handlers.pick_image_data_uri = () => {
  const c = document.createElement("canvas");
  c.width = 800;
  c.height = 400;
  const g = c.getContext("2d")!;
  g.fillStyle = "#e9e4e6";
  g.fillRect(0, 0, 800, 400);
  g.strokeStyle = "#A52C38";
  g.lineWidth = 6;
  g.strokeRect(60, 60, 680, 280);
  g.fillStyle = "#20242B";
  g.font = "bold 40px Segoe UI";
  g.fillText("Ground floor plan — sample", 120, 215);
  return c.toDataURL("image/png");
};

handlers.list_popups = () => [
  { id: 2, title: "New email from Marko Petrović", subject: "Revised architectural drawings — Vila Budva", body: "Hello, attached is the updated documentation for the ground floor and section A-A…\ninfo@studiomlv.me", createdAt: now },
  { id: 1, title: "New email from Ana Jovanović", subject: "Structural calculations, phase 2", body: "Dear colleagues, please find the structural report for phase 2.", createdAt: now - 300 },
];

export function installMockBackend() {
  let cb = 0;
  (window as any).__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: () => ++cb,
    unregisterCallback: () => undefined,
    invoke: async (cmd: string, args: any) => {
      const h = handlers[cmd];
      if (h) return structuredClone(await h(args ?? {}));
      if (cmd.startsWith("plugin:event|")) return cb;
      return null;
    },
  };
  (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
}
