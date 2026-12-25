import { create } from "zustand";
import { api } from "@/services/api";
import type { MessageSummary, SearchQuery, StatusInfo } from "@/types";

export type MailView =
  | { kind: "unified" }
  | { kind: "folder"; accountId: string; folderId: number }
  | { kind: "search" };

export interface SearchState {
  query: SearchQuery;
  results: MessageSummary[];
  localOnly: boolean;
  serverError: string | null;
  /** Parts of a server search that were incomplete (e.g. a slow folder). */
  warning: string | null;
  running: boolean;
  opId: string | null;
  /** Started from the search box (cleared when the box is emptied). */
  fromBox: boolean;
  /** Follow-up check of message text, run after the fast results are shown. */
  textPass: { opId: string; state: "running" | "done" | "partial" | "failed"; added: number } | null;
}

interface UiState {
  view: MailView;
  selectedId: number | null;
  /** Chat view: address of the person whose chat is open ("" = unknown sender). */
  chatPeer: string | null;
  checkedIds: Set<number>;
  filter: "all" | "unread" | "flagged" | "attachments";
  sort: "date_desc" | "date_asc" | "from" | "subject";
  search: SearchState | null;
  searchText: string;
  serverSearchNonce: number;
  fullscreenMessage: boolean;
  advancedSearchOpen: boolean;
  wizard: { open: boolean; accountId: string | null };
  statuses: Record<string, StatusInfo>;
  downloads: Record<string, { received: number; total: number }>;

  setView: (v: MailView) => void;
  select: (id: number | null) => void;
  openChat: (peer: string | null) => void;
  toggleChecked: (id: number) => void;
  setChecked: (ids: number[]) => void;
  clearChecked: () => void;
  setFilter: (f: UiState["filter"]) => void;
  setSort: (s: UiState["sort"]) => void;
  setSearch: (s: SearchState | null) => void;
  setSearchText: (t: string) => void;
  requestServerSearch: () => void;
  setFullscreen: (v: boolean) => void;
  setAdvancedSearchOpen: (v: boolean) => void;
  openWizard: (accountId?: string | null) => void;
  closeWizard: () => void;
  setStatus: (s: StatusInfo) => void;
  setStatuses: (list: StatusInfo[]) => void;
  setDownload: (id: string, received: number, total: number) => void;
  clearDownload: (id: string) => void;
}

export const useUi = create<UiState>((set) => ({
  view: { kind: "unified" },
  selectedId: null,
  chatPeer: null,
  checkedIds: new Set(),
  filter: "all",
  sort: "date_desc",
  search: null,
  searchText: "",
  serverSearchNonce: 0,
  fullscreenMessage: false,
  advancedSearchOpen: false,
  wizard: { open: false, accountId: null },
  statuses: {},
  downloads: {},

  setView: (view) => set({ view, selectedId: null, chatPeer: null, checkedIds: new Set(), search: null, searchText: "", fullscreenMessage: false }),
  select: (selectedId) => set({ selectedId }),
  openChat: (peer) => set({ chatPeer: peer?.toLowerCase() ?? null, selectedId: null, fullscreenMessage: false }),
  toggleChecked: (id) =>
    set((s) => {
      const next = new Set(s.checkedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { checkedIds: next };
    }),
  setChecked: (ids) => set({ checkedIds: new Set(ids) }),
  clearChecked: () => set({ checkedIds: new Set() }),
  setFilter: (filter) => set({ filter }),
  setSort: (sort) => set({ sort }),
  setSearch: (search) => set({ search }),
  setSearchText: (searchText) => set({ searchText }),
  requestServerSearch: () => set((s) => ({ serverSearchNonce: s.serverSearchNonce + 1 })),
  setFullscreen: (fullscreenMessage) => set({ fullscreenMessage }),
  setAdvancedSearchOpen: (advancedSearchOpen) => set({ advancedSearchOpen }),
  openWizard: (accountId = null) => set({ wizard: { open: true, accountId } }),
  closeWizard: () => set({ wizard: { open: false, accountId: null } }),
  setStatus: (s) => set((st) => ({ statuses: { ...st.statuses, [s.accountId]: s } })),
  setStatuses: (list) => set({ statuses: Object.fromEntries(list.map((s) => [s.accountId, s])) }),
  setDownload: (id, received, total) => set((s) => ({ downloads: { ...s.downloads, [id]: { received, total } } })),
  clearDownload: (id) =>
    set((s) => {
      const next = { ...s.downloads };
      delete next[id];
      return { downloads: next };
    }),
}));

/** Stops any server work belonging to a search (main pass and message-text pass). */
export function cancelSearchWork(s: SearchState | null | undefined) {
  if (!s) return;
  if (s.opId) void api.cancelOperation(s.opId);
  if (s.textPass?.state === "running") void api.cancelOperation(s.textPass.opId);
}
