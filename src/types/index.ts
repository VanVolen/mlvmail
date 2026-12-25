// Types mirroring the Rust backend (serde camelCase).

export type Security = "tls" | "starttls";

export interface Account {
  id: string;
  email: string;
  displayName: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  imapUsername: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  smtpUsername: string;
  smtpSeparatePassword: boolean;
  color: string;
  replyTo: string | null;
  notifyEnabled: boolean;
  syncEnabled: boolean;
  saveSentCopy: boolean;
  sentFolder: string | null;
  draftsFolder: string | null;
  trashFolder: string | null;
  junkFolder: string | null;
  archiveFolder: string | null;
  sortOrder: number;
  createdAt: number;
}

export interface AccountInput extends Omit<Account, "id" | "sortOrder" | "createdAt"> {
  id?: string | null;
  password?: string | null;
  smtpPassword?: string | null;
}

export type FolderRole = "inbox" | "sent" | "drafts" | "trash" | "junk" | "archive";

export interface Folder {
  id: number;
  accountId: string;
  name: string;
  displayName: string;
  pathDisplay: string;
  delimiter: string | null;
  role: FolderRole | null;
  selectable: boolean;
  subscribed: boolean;
  uidvalidity: number | null;
  uidnext: number | null;
  unreadCount: number;
  totalCount: number;
  lastSyncAt: number | null;
}

export interface EmailAddress {
  name: string | null;
  email: string;
}

export interface MessageSummary {
  id: number;
  accountId: string;
  folderId: number;
  uidvalidity: number;
  uid: number;
  messageId: string | null;
  inReplyTo: string | null;
  referencesIds: string | null;
  threadId: string | null;
  subject: string;
  fromName: string | null;
  fromEmail: string | null;
  toJson: string;
  ccJson: string;
  date: number;
  size: number;
  preview: string;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  hasAttachments: boolean;
  attachmentNames: string;
  bodyCached: boolean;
}

export interface MessagePage {
  items: MessageSummary[];
  total: number;
}

/** All mail with one person. `peer` is their lower-case address ("" = unknown sender). */
export interface Chat {
  peer: string;
  name: string | null;
  total: number;
  unread: number;
  lastOutgoing: boolean;
  last: MessageSummary;
}

export interface ChatPage {
  items: Chat[];
  hasMore: boolean;
}

export interface ChatMessage extends MessageSummary {
  /** Known only for our own sent mail; null when not read from the server yet. */
  bccJson: string | null;
  outgoing: boolean;
}

export interface ChatMessagePage {
  /** Newest first. */
  items: ChatMessage[];
  hasMore: boolean;
}

export interface ChatBody {
  text: string;
  /** Quoted history or a signature was left out. */
  trimmed: boolean;
  replyTo: EmailAddress[];
  attachments: AttachmentInfo[];
}

export interface AttachmentInfo {
  index: number;
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  inline: boolean;
  dangerous: boolean;
}

export interface ParsedMessage {
  subject: string;
  from: EmailAddress[];
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  replyTo: EmailAddress[];
  date: number | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  html: string | null;
  text: string | null;
  hasRemoteContent: boolean;
  attachments: AttachmentInfo[];
  headers: [string, string][];
}

export interface MessageDetail {
  summary: MessageSummary;
  parsed: ParsedMessage;
  remoteAllowed: boolean;
  senderTrusted: boolean;
  folderRole: FolderRole | null;
  accountEmail: string;
}

export type ConnState =
  | "connecting"
  | "connected"
  | "syncing"
  | "offline"
  | "reconnecting"
  | "auth_required"
  | "error";

export interface StatusInfo {
  accountId: string;
  state: ConnState;
  message: string | null;
  lastSync: number | null;
  idle: boolean;
}

export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

export interface AppSettings {
  theme: "system" | "light" | "dark";
  language: string;
  closeToTray: boolean;
  startMinimized: boolean;
  onboardingDone: boolean;
  defaultView: string;
  confirmSend: boolean;
  searchScope: "folder" | "all";
  shortcuts: Record<string, string>;
  notifications: {
    enabled: boolean;
    style: "popup" | "native" | "both";
    sound: boolean;
    soundChoice: string;
    showPreview: boolean;
    inboxOnly: boolean;
    quietHours: QuietHours;
    catchUpThreshold: number;
    senderFilter: string[];
  };
  sync: {
    pollIntervalSecs: number;
    folderSyncIntervalSecs: number;
    maxHeadersPerFolder: number;
    bodyCacheMaxMb: number;
    offlineQueue: boolean;
  };
  privacy: {
    remoteImages: "block" | "always";
    confirmExternalLinks: boolean;
    debugLogging: boolean;
    hideMailDetails: boolean;
  };
  layout: {
    sidebarWidth: number;
    listWidth: number;
    readingPane: "right" | "hidden";
    density: "comfortable" | "compact";
    mailView: "classic" | "chat";
  };
  updateChannel: string;
}

export interface ServerConfig {
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  usernameStyle: "email" | "local";
  source: string;
}

export interface ConnectionTest {
  imapOk: boolean;
  imapError: string | null;
  imapErrorCode: string | null;
  folderCount: number;
  capabilities: { idle: boolean; move: boolean; uidplus: boolean; condstore: boolean; specialUse: boolean } | null;
  smtpOk: boolean;
  smtpError: string | null;
  smtpErrorCode: string | null;
}

export type OutboxStatus = "queued" | "sending" | "accepted" | "failed" | "unknown";

export interface OutboxItem {
  id: string;
  accountId: string;
  status: OutboxStatus;
  subject: string;
  recipients: string;
  error: string | null;
  sentCopyStatus: string | null;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

export interface SendResult {
  outboxId: string;
  status: OutboxStatus;
  error: string | null;
  sentCopy: string | null;
  sentCopyError: string | null;
  messageId: string | null;
}

export interface Recipient {
  name: string | null;
  email: string;
}

export type ComposeAttachment =
  | { kind: "file"; token: string; name: string; size: number }
  | { kind: "forwarded"; messageId: number; index: number; name: string; size: number };

export interface ComposeRequest {
  accountId: string;
  draftId: string | null;
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string;
  html: string;
  text: string;
  inReplyTo: string | null;
  references: string[];
  attachments: ComposeAttachment[];
  replyToMessage: number | null;
}

export interface Contact {
  id: string;
  name: string;
  emailsJson: string;
  organization: string | null;
  phone: string | null;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Signature {
  id: string;
  accountId: string;
  name: string;
  html: string;
  isDefaultNew: boolean;
  isDefaultReply: boolean;
  createdAt: number;
}

export interface AddressSuggestion {
  name: string | null;
  email: string;
  source: "contact" | "recent" | "history";
}

export interface PickedFile {
  token: string;
  name: string;
  size: number;
  dangerous: boolean;
}

export interface NavigateTarget {
  kind: "message" | "folder" | "compose" | "settings" | "app";
  accountId: string | null;
  folderId: number | null;
  messageId: number | null;
}

export interface AppInfo {
  version: string;
  dataDir: string;
  logDir: string;
  cacheBytes: number;
  updaterConfigured: boolean;
}

export interface LocalDraft {
  id: string;
  accountId: string | null;
  dataJson: string;
  serverSavedAt: number | null;
  updatedAt: number;
}

export interface ListQuery {
  accountId?: string | null;
  folderId?: number | null;
  role?: string | null;
  filter?: "all" | "unread" | "flagged" | "attachments";
  sort?: "date_desc" | "date_asc" | "from" | "subject";
  offset?: number;
  limit?: number;
}

export interface SearchQuery {
  text?: string;
  from?: string;
  to?: string;
  subject?: string;
  accountId?: string | null;
  folderId?: number | null;
  role?: string | null;
  dateFrom?: number | null;
  dateTo?: number | null;
  hasAttachment?: boolean;
  unread?: boolean;
  flagged?: boolean;
  server?: boolean;
  /** Server text search pass; omitted = both. */
  textPass?: "headers" | "body" | null;
}

export interface SearchResult {
  items: MessageSummary[];
  localOnly: boolean;
  serverError: string | null;
  warning: string | null;
}

export interface UpdateInfo {
  configured: boolean;
  available: boolean;
  version: string | null;
  notes: string | null;
}
