import { create } from "zustand";
import type { ComposeAttachment, Recipient } from "@/types";

export interface ComposerDraft {
  key: string;
  draftId: string | null;
  accountId: string;
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string;
  html: string;
  inReplyTo: string | null;
  references: string[];
  attachments: ComposeAttachment[];
  replyToMessage: number | null;
  mode: "new" | "reply" | "replyAll" | "forward" | "draft";
  /** HTML of the quoted original, inserted below the signature. */
  quoted: string;
  signatureApplied: boolean;
}

interface ComposeState {
  open: ComposerDraft | null;
  minimized: boolean;
  maximized: boolean;
  start: (d: Omit<ComposerDraft, "key">) => void;
  update: (patch: Partial<ComposerDraft>) => void;
  close: () => void;
  setMinimized: (v: boolean) => void;
  setMaximized: (v: boolean) => void;
}

export const useCompose = create<ComposeState>((set) => ({
  open: null,
  minimized: false,
  maximized: false,
  // The draft id is fixed up front so concurrent autosaves replace one server draft.
  start: (d) => set({ open: { ...d, draftId: d.draftId ?? crypto.randomUUID(), key: crypto.randomUUID() }, minimized: false }),
  update: (patch) => set((s) => (s.open ? { open: { ...s.open, ...patch } } : s)),
  close: () => set({ open: null, minimized: false, maximized: false }),
  setMinimized: (minimized) => set({ minimized }),
  setMaximized: (maximized) => set({ maximized }),
}));
