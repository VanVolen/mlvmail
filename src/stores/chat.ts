import { create } from "zustand";
import type { ChatMessage, ComposeAttachment, OutboxStatus } from "@/types";

/** What is being written at the bottom of a chat. Kept while switching chats. */
export interface ChatDraft {
  text: string;
  /** Message being answered. undefined = the newest one; null = start a new topic. */
  target: ChatMessage | null | undefined;
  all: boolean;
  subject: string;
  attachments: ComposeAttachment[];
}

export const EMPTY_DRAFT: ChatDraft = { text: "", target: undefined, all: false, subject: "", attachments: [] };

/** A quick reply on its way, shown until its copy appears in the chat. */
export interface PendingSend {
  key: string;
  accountId: string;
  recipients: string[];
  subject: string;
  text: string;
  attachments: number;
  createdAt: number;
  status: OutboxStatus;
  outboxId: string | null;
  messageId: string | null;
  note: string | null;
}

interface ChatState {
  drafts: Record<string, ChatDraft>;
  pending: PendingSend[];
  setDraft: (peer: string, patch: Partial<ChatDraft>) => void;
  clearDraft: (peer: string) => void;
  addPending: (p: PendingSend) => void;
  updatePending: (key: string, patch: Partial<PendingSend>) => void;
  removePending: (key: string) => void;
}

export const useChatStore = create<ChatState>((set) => ({
  drafts: {},
  pending: [],
  setDraft: (peer, patch) => set((s) => ({ drafts: { ...s.drafts, [peer]: { ...(s.drafts[peer] ?? EMPTY_DRAFT), ...patch } } })),
  clearDraft: (peer) =>
    set((s) => {
      const drafts = { ...s.drafts };
      delete drafts[peer];
      return { drafts };
    }),
  addPending: (p) => set((s) => ({ pending: [...s.pending, p] })),
  updatePending: (key, patch) => set((s) => ({ pending: s.pending.map((p) => (p.key === key ? { ...p, ...patch } : p)) })),
  removePending: (key) => set((s) => ({ pending: s.pending.filter((p) => p.key !== key) })),
}));
