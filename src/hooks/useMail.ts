import { keepPreviousData, queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/services/api";
import type { AppSettings, ListQuery, MessageSummary } from "@/types";

export const keys = {
  accounts: ["accounts"] as const,
  folders: (accountId?: string | null) => ["folders", accountId ?? "all"] as const,
  messages: (q: ListQuery) => ["messages", q] as const,
  message: (id: number, remote: boolean) => ["message", id, remote] as const,
  thread: (id: number) => ["thread", id] as const,
  chats: (accountId: string | null, text: string, unread: boolean) => ["chats", "list", accountId, text, unread] as const,
  chatMessages: (peer: string, accountId: string | null) => ["chats", "messages", peer, accountId] as const,
  chatBody: (id: number) => ["chatBody", id] as const,
  settings: ["settings"] as const,
  outbox: ["outbox"] as const,
  signatures: (accountId?: string | null) => ["signatures", accountId ?? "all"] as const,
  contacts: (q: string) => ["contacts", q] as const,
};

export function useAccounts() {
  return useQuery({ queryKey: keys.accounts, queryFn: api.listAccounts, staleTime: 60_000 });
}

export function useFolders(accountId?: string | null) {
  return useQuery({ queryKey: keys.folders(accountId), queryFn: () => api.listFolders(accountId), staleTime: 30_000 });
}

const PAGE = 300;

export function useMessages(q: Omit<ListQuery, "offset" | "limit">, enabled = true) {
  return useInfiniteQuery({
    queryKey: keys.messages(q),
    enabled,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.listMessages({ ...q, offset: pageParam, limit: PAGE }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    staleTime: 15_000,
  });
}

export function useMessageDetail(id: number | null, loadRemote: boolean) {
  return useQuery({
    queryKey: keys.message(id ?? -1, loadRemote),
    queryFn: () => api.getMessage(id as number, loadRemote),
    enabled: id != null,
    staleTime: 5 * 60_000,
    retry: (count, err) => count < 1 && !(err as { code?: string }).code?.match(/not_found|auth/),
  });
}

export function useThread(id: number | null) {
  return useQuery({
    queryKey: keys.thread(id ?? -1),
    queryFn: () => api.getThread(id as number),
    enabled: id != null,
    staleTime: 30_000,
  });
}

const CHAT_PAGE = 100;

export function useChats(accountId: string | null, text: string, unread: boolean) {
  return useInfiniteQuery({
    queryKey: keys.chats(accountId, text, unread),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.listChats({ accountId, text, unread, offset: pageParam, limit: CHAT_PAGE }),
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length * CHAT_PAGE : undefined),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

const CHAT_MESSAGE_PAGE = 40;

export function useChatMessages(peer: string, accountId: string | null) {
  return useInfiniteQuery({
    queryKey: keys.chatMessages(peer, accountId),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.listChatMessages(peer, accountId, pageParam, CHAT_MESSAGE_PAGE),
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length * CHAT_MESSAGE_PAGE : undefined),
    staleTime: 15_000,
  });
}

/** Text of one chat bubble. A message never changes, so it is kept once loaded. */
export function chatBodyOptions(id: number) {
  return queryOptions({
    queryKey: keys.chatBody(id),
    queryFn: () => api.getChatBody(id),
    staleTime: Infinity,
    gcTime: 10 * 60_000,
  });
}

export function useSettings() {
  return useQuery({ queryKey: keys.settings, queryFn: api.getSettings, staleTime: Infinity });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: AppSettings) => api.updateSettings(s),
    onMutate: async (s) => {
      await qc.cancelQueries({ queryKey: keys.settings });
      const prev = qc.getQueryData<AppSettings>(keys.settings);
      qc.setQueryData(keys.settings, s);
      return { prev };
    },
    onError: (_e, _s, ctx) => {
      if (ctx?.prev) qc.setQueryData(keys.settings, ctx.prev);
    },
    onSuccess: (s) => qc.setQueryData(keys.settings, s),
  });
}

/** Updates cached message lists in place (used for optimistic flag display). */
export function patchMessagesInCache(qc: ReturnType<typeof useQueryClient>, ids: number[], patch: Partial<MessageSummary>) {
  const set = new Set(ids);
  for (const queryKey of [["messages"], ["chats", "messages"]]) {
    qc.setQueriesData<{ pages: { items: MessageSummary[] }[]; pageParams: unknown[] }>({ queryKey }, (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((p) => ({
              ...p,
              items: p.items.map((m) => (set.has(m.id) ? { ...m, ...patch } : m)),
            })),
          }
        : data,
    );
  }
}
