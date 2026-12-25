// Typed wrappers around Tauri commands. All mail, credential and file
// operations happen in Rust; the renderer never sees stored passwords.
import { invoke } from "@tauri-apps/api/core";
import type {
  Account,
  AccountInput,
  AddressSuggestion,
  AppInfo,
  AppSettings,
  ChatBody,
  ChatMessagePage,
  ChatPage,
  ComposeRequest,
  ConnectionTest,
  Contact,
  Folder,
  ListQuery,
  LocalDraft,
  MessageDetail,
  MessagePage,
  MessageSummary,
  NavigateTarget,
  OutboxItem,
  PickedFile,
  SearchQuery,
  SearchResult,
  SendResult,
  ServerConfig,
  Signature,
  StatusInfo,
  UpdateInfo,
} from "@/types";

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    if (e && typeof e === "object" && "code" in e && "message" in e) {
      const err = e as { code: string; message: string };
      throw new ApiError(err.code, err.message);
    }
    throw new ApiError("other", typeof e === "string" ? e : "Unexpected error");
  }
}

export const api = {
  // accounts
  listAccounts: () => call<Account[]>("list_accounts"),
  discoverSettings: (email: string) => call<ServerConfig | null>("discover_settings", { email }),
  testAccount: (input: AccountInput) => call<ConnectionTest>("test_account", { input }),
  saveAccount: (input: AccountInput) => call<Account>("save_account", { input }),
  deleteAccount: (id: string) => call<void>("delete_account", { id }),
  reorderAccounts: (ids: string[]) => call<void>("reorder_accounts", { ids }),
  setFolderRole: (accountId: string, folderName: string, role: string) =>
    call<void>("set_folder_role", { accountId, folderName, role }),
  syncStatus: () => call<StatusInfo[]>("sync_status"),
  syncNow: (accountId: string | null, full = false) => call<void>("sync_now", { accountId, full }),
  resyncAccount: (id: string) => call<void>("resync_account", { id }),
  sendTestEmail: (accountId: string) => call<void>("send_test_email", { accountId }),

  // mail
  listFolders: (accountId?: string | null) => call<Folder[]>("list_folders", { accountId: accountId ?? null }),
  listMessages: (query: ListQuery) => call<MessagePage>("list_messages", { query }),
  getMessage: (id: number, loadRemote = false, opId: string | null = null) =>
    call<MessageDetail>("get_message", { id, loadRemote, opId }),
  getThread: (id: number) => call<MessageSummary[]>("get_thread", { id }),
  listChats: (query: { accountId: string | null; text: string; unread: boolean; offset: number; limit: number }) =>
    call<ChatPage>("list_chats", { query }),
  listChatMessages: (peer: string, accountId: string | null, offset: number, limit: number) =>
    call<ChatMessagePage>("list_chat_messages", { peer, accountId, offset, limit }),
  unreadInChat: (peer: string, accountId: string | null) =>
    call<MessageSummary[]>("unread_in_chat", { peer, accountId }),
  getChatBody: (id: number) => call<ChatBody>("get_chat_body", { id }),
  setFlag: (ids: number[], flag: "seen" | "flagged" | "answered", value: boolean) =>
    call<void>("set_message_flag", { ids, flag, value }),
  moveMessages: (ids: number[], targetFolderId: number) => call<void>("move_messages", { ids, targetFolderId }),
  deleteMessages: (ids: number[]) => call<void>("delete_messages", { ids }),
  createFolder: (accountId: string, parent: string | null, name: string) =>
    call<void>("create_folder", { accountId, parent, name }),
  renameFolder: (folderId: number, name: string) => call<void>("rename_folder", { folderId, name }),
  deleteFolder: (folderId: number) => call<void>("delete_folder", { folderId }),
  setFolderSubscribed: (folderId: number, subscribed: boolean) =>
    call<void>("set_folder_subscribed", { folderId, subscribed }),
  search: (query: SearchQuery, opId: string) => call<SearchResult>("search_messages", { query, opId }),
  cancelOperation: (opId: string) => call<void>("cancel_operation", { opId }),
  setSenderTrusted: (email: string, trusted: boolean) => call<void>("set_sender_trusted", { email, trusted }),
  listTrustedSenders: () => call<string[]>("list_trusted_senders"),
  getMessageSource: (id: number) => call<string>("get_message_source", { id }),

  // attachments
  saveAttachment: (messageId: number, index: number, opId: string | null = null) =>
    call<string | null>("save_attachment", { messageId, index, opId }),
  saveAllAttachments: (messageIds: number[], opId: string | null = null) =>
    call<{ folder: string; files: string[] } | null>("save_all_attachments", { messageIds, opId }),
  openAttachment: (messageId: number, index: number, opId: string | null = null) =>
    call<void>("open_attachment", { messageId, index, opId }),
  revealPath: (path: string) => call<void>("reveal_path", { path }),
  pickAttachments: () => call<PickedFile[]>("pick_attachments"),
  pickImageDataUri: (maxKb = 300) => call<string | null>("pick_image_data_uri", { maxKb }),

  // compose
  sendMessage: (request: ComposeRequest) => call<SendResult>("send_message", { request }),
  retryOutbox: (id: string, confirmUnknown = false) => call<SendResult>("retry_outbox", { id, confirmUnknown }),
  listOutbox: () => call<OutboxItem[]>("list_outbox"),
  deleteOutbox: (id: string) => call<void>("delete_outbox", { id }),
  saveDraft: (request: ComposeRequest, server: boolean) => call<string>("save_draft", { request, server }),
  listLocalDrafts: () => call<LocalDraft[]>("list_local_drafts"),
  discardDraft: (accountId: string | null, draftId: string) => call<void>("discard_draft", { accountId, draftId }),
  suggestAddresses: (query: string) => call<AddressSuggestion[]>("suggest_addresses", { query }),
  listSignatures: (accountId?: string | null) => call<Signature[]>("list_signatures", { accountId: accountId ?? null }),
  saveSignature: (signature: Signature) => call<Signature>("save_signature", { signature }),
  deleteSignature: (id: string) => call<void>("delete_signature", { id }),

  // contacts
  listContacts: (query?: string) => call<Contact[]>("list_contacts", { query: query ?? null }),
  saveContact: (contact: Contact) => call<Contact>("save_contact", { contact }),
  deleteContact: (id: string) => call<void>("delete_contact", { id }),
  importContacts: () => call<{ imported: number; skipped: number } | null>("import_contacts"),
  exportContacts: (format: "vcf" | "csv") => call<string | null>("export_contacts", { format }),

  // app
  getSettings: () => call<AppSettings>("get_settings"),
  updateSettings: (settings: AppSettings) => call<AppSettings>("update_settings", { settings }),
  getAutostart: () => call<boolean>("get_autostart"),
  setAutostart: (enabled: boolean) => call<boolean>("set_autostart", { enabled }),
  testNotification: () => call<void>("test_notification"),
  openExternalUrl: (url: string) => call<void>("open_external_url", { url }),
  takePendingNavigation: () => call<NavigateTarget | null>("take_pending_navigation"),
  clearCache: (accountId: string | null) => call<void>("clear_cache", { accountId }),
  appInfo: () => call<AppInfo>("app_info"),
  openLogFolder: () => call<void>("open_log_folder"),
  quitApp: () => call<void>("quit_app"),
  checkForUpdates: () => call<UpdateInfo>("check_for_updates"),
  installUpdate: () => call<void>("install_update"),
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

let opCounter = 0;
export function newOpId(prefix = "op"): string {
  opCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${opCounter}`;
}
