import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, Clock, Copy, MessagesSquare, Pencil } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAccounts, useChatMessages, useFolders, useMessageDetail } from "@/hooks/useMail";
import { useChatMode } from "@/hooks/useChatMode";
import { useMailActions } from "@/hooks/useMailActions";
import { api, errorMessage } from "@/services/api";
import { useChatStore, type PendingSend } from "@/stores/chat";
import { toast } from "@/stores/toast";
import { useUi } from "@/stores/ui";
import { formatDay, peerOf, topic } from "@/utils/chat";
import { cn } from "@/utils/cn";
import { parseAddresses } from "@/utils/format";
import { IconButton } from "@/components/common/Button";
import { Avatar, EmptyState, Skeleton, Spinner } from "@/components/common/Feedback";
import { useContextMenu } from "@/components/common/Menu";
import { openNewComposer } from "@/components/composer/composeHelpers";
import { messageMenuItems } from "@/components/messages/messageMenus";
import { ReadingPane } from "@/components/messages/ReadingPane";
import { ChatBubble } from "./ChatBubble";
import { chatName } from "./ChatList";
import { QuickReply } from "./QuickReply";
import type { ChatMessage, ChatPage } from "@/types";

/** Right side of chat view: a conversation, or one of its mails opened in full. */
export function ChatPane({ onBack }: { onBack?: (() => void) | undefined }) {
  const peer = useUi((s) => s.chatPeer);
  const selectedId = useUi((s) => s.selectedId);
  const select = useUi((s) => s.select);
  const openChat = useUi((s) => s.openChat);

  // A mail opened from outside a chat (e.g. a notification) goes to its chat.
  const orphan = useMessageDetail(peer == null ? selectedId : null, false);
  useEffect(() => {
    const d = orphan.data;
    if (peer == null && d && d.summary.id === selectedId) openChat(peerOf(d.summary, d.accountEmail, d.folderRole === "sent"));
  }, [orphan.data, peer, selectedId, openChat]);

  if (selectedId != null && (peer != null || orphan.isError)) {
    return (
      <div className="flex h-full flex-col">
        <button
          onClick={() => select(null)}
          className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-4 text-left text-[13px] font-medium text-muted hover:text-fg"
        >
          <ArrowLeft size={15} /> Back to chat
        </button>
        <div className="min-h-0 flex-1">
          <ReadingPane />
        </div>
      </div>
    );
  }
  if (peer == null) {
    return selectedId != null ? (
      <ThreadSkeleton />
    ) : (
      <EmptyState
        icon={<MessagesSquare size={36} strokeWidth={1.2} />}
        title="No chat selected"
        description="Choose a person to see everything you wrote to each other."
      />
    );
  }
  return <ChatThread key={peer} peer={peer} onBack={onBack} />;
}

function ChatThread({ peer, onBack }: { peer: string; onBack?: (() => void) | undefined }) {
  const { accountId } = useChatMode();
  const query = useChatMessages(peer, accountId);
  const { data: accounts = [] } = useAccounts();
  const { data: folders = [] } = useFolders(null);
  const actions = useMailActions();
  const qc = useQueryClient();
  const menu = useContextMenu();
  const select = useUi((s) => s.select);
  const target = useChatStore((s) => s.drafts[peer]?.target);
  const setDraft = useChatStore((s) => s.setDraft);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);

  // Oldest first, without duplicates from pages that shifted.
  const messages = useMemo(() => {
    const byId = new Map<number, ChatMessage>();
    for (const p of query.data?.pages ?? []) for (const m of p.items) byId.set(m.id, m);
    return [...byId.values()].sort((a, b) => a.date - b.date || a.id - b.id);
  }, [query.data]);
  const newest = messages[messages.length - 1] ?? null;
  const settled = query.isSuccess && !query.isFetching;

  const ownOf = useCallback((id: string | undefined) => accounts.find((a) => a.id === id)?.email ?? "", [accounts]);
  const listed = useMemo(
    () =>
      qc
        .getQueriesData<{ pages: ChatPage[] }>({ queryKey: ["chats", "list"] })
        .flatMap(([, d]) => d?.pages.flatMap((p) => p.items) ?? [])
        .find((c) => c.peer === peer)?.name,
    // Look again whenever the messages change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, peer, messages],
  );
  const realName = listed ?? nameIn(messages, peer);
  const name = chatName(peer, realName, ownOf(newest?.accountId ?? accountId ?? undefined));

  // Remember where the unread mail started, before it is marked as read.
  const [firstUnread, setFirstUnread] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    if (settled && firstUnread === undefined) setFirstUnread(messages.find((m) => !m.seen && !m.outgoing)?.id ?? null);
  }, [settled, firstUnread, messages]);

  useMarkRead(peer, accountId, settled ? (newest?.id ?? null) : null);

  // Older messages load when scrolling near the top.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    const el = topRef.current;
    if (!el || !hasNextPage || isFetchingNextPage) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && void fetchNextPage(), { root: scrollRef.current, rootMargin: "600px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
    // The page count restarts the check when the marker is still in view after a load.
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, query.data?.pages.length]);

  // Quick replies that are not in the list yet.
  const allPending = useChatStore((s) => s.pending);
  const removePending = useChatStore((s) => s.removePending);
  const pending = useMemo(
    () => allPending.filter((p) => p.recipients.includes(peer) && (!accountId || p.accountId === accountId)),
    [allPending, peer, accountId],
  );
  const arrived = useMemo(() => new Set(messages.map((m) => m.messageId)), [messages]);
  useEffect(() => {
    for (const p of pending) if (p.messageId && arrived.has(p.messageId)) removePending(p.key);
  }, [pending, arrived, removePending]);
  const waiting = pending.filter((p) => !p.messageId || !arrived.has(p.messageId));

  const onReply = useCallback(
    (m: ChatMessage) => setDraft(peer, { target: m, all: false }),
    [setDraft, peer],
  );
  const menuRef = useRef<(e: React.MouseEvent, m: ChatMessage) => void>(() => undefined);
  menuRef.current = (e, m) =>
    menu.open(e, [
      { label: "Open full mail", onSelect: () => select(m.id) },
      { separator: true, label: "" },
      ...messageMenuItems([m], folders, actions),
    ]);
  const onMenu = useCallback((e: React.MouseEvent, m: ChatMessage) => menuRef.current(e, m), []);

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-[60px] shrink-0 items-center gap-3 border-b border-border px-5">
        {onBack && (
          <IconButton label="Back to chats" onClick={onBack}>
            <ArrowLeft size={18} />
          </IconButton>
        )}
        <Avatar name={name} seed={peer} size={38} />
        <div className="min-w-0 flex-1">
          <div className="selectable truncate text-[15px] font-semibold">{name}</div>
          {peer && name !== peer && <div className="selectable truncate text-xs text-muted">{peer}</div>}
        </div>
        {peer && (
          <>
            <IconButton label="Copy address" onClick={() => void navigator.clipboard.writeText(peer).then(() => toast.success("Address copied"))}>
              <Copy size={16} />
            </IconButton>
            <IconButton
              label="New email in the full editor"
              onClick={() => void openNewComposer({ accountId: newest?.accountId ?? accountId, to: [{ name: realName ?? null, email: peer }] })}
            >
              <Pencil size={16} />
            </IconButton>
          </>
        )}
      </header>

      {/* column-reverse keeps the view at the newest message while bubbles load and grow */}
      <div ref={scrollRef} data-chat-scroll className="mlv-pane-waves flex min-h-0 flex-1 flex-col-reverse overflow-y-auto bg-bg/50">
        <div className="mx-auto w-full max-w-[1000px] px-5 pb-4 pt-3">
          {query.isLoading ? (
            <BubbleSkeletons />
          ) : query.isError ? (
            <EmptyState title="This chat could not be loaded" description={errorMessage(query.error)} />
          ) : (
            <>
              <div ref={topRef} className="[overflow-anchor:none] flex h-8 items-center justify-center text-2xs text-subtle">
                {isFetchingNextPage || hasNextPage ? <Spinner size={14} /> : messages.length ? "Start of the conversation on this PC" : "No messages yet"}
              </div>
              {messages.map((m, i) => {
                const prev = messages[i - 1];
                const day = formatDay(m.date);
                const newDay = !prev || formatDay(prev.date) !== day;
                const newTopic = !prev || topic(prev.subject).toLowerCase() !== topic(m.subject).toLowerCase();
                return (
                  <Fragment key={m.id}>
                    {newDay && (
                      <div className="my-3 flex justify-center">
                        <span className="rounded-full bg-hover px-3 py-0.5 text-2xs font-medium text-muted">{day}</span>
                      </div>
                    )}
                    {m.id === firstUnread && (
                      <div className="my-3 flex items-center gap-3 text-2xs font-semibold text-accent">
                        <span className="h-px flex-1 bg-accent/30" /> New messages <span className="h-px flex-1 bg-accent/30" />
                      </div>
                    )}
                    <ChatBubble
                      m={m}
                      peer={peer}
                      peerName={name}
                      own={ownOf(m.accountId)}
                      showSubject={newTopic}
                      joined={!newDay && !newTopic && prev?.outgoing === m.outgoing && m.date - prev.date < 600}
                      accountColor={!accountId && accounts.length > 1 ? accounts.find((a) => a.id === m.accountId)?.color : undefined}
                      isTarget={target?.id === m.id && m.id !== newest?.id}
                      onReply={onReply}
                      onContextMenu={onMenu}
                    />
                  </Fragment>
                );
              })}
              {waiting.map((p) => (
                <PendingBubble key={p.key} p={p} />
              ))}
            </>
          )}
        </div>
      </div>

      {peer && !query.isLoading && (
        <QuickReply
          peer={peer}
          peerName={realName ?? null}
          newest={newest}
          accounts={accounts}
          accountId={accountId}
          onSent={() => scrollRef.current?.scrollTo({ top: 0 })}
        />
      )}
      {menu.element}
    </div>
  );
}

function nameIn(messages: ChatMessage[], peer: string): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    const found = m.outgoing
      ? [...parseAddresses(m.toJson), ...parseAddresses(m.ccJson)].find((a) => a.email.toLowerCase() === peer)?.name
      : m.fromName;
    if (found) return found;
  }
  return null;
}

/**
 * Marks a chat as read when it is opened and when new mail arrives in it, but
 * only while the window is in use. "Mark as unread" is left alone.
 */
function useMarkRead(peer: string, accountId: string | null, newestId: number | null) {
  const { setFlag } = useMailActions();
  useEffect(() => {
    if (newestId == null) return;
    const run = () =>
      void api
        .unreadInChat(peer, accountId)
        .then((list) => setFlag(list, "seen", true, true))
        .catch(() => undefined);
    let timer: number | undefined;
    const start = () => {
      timer = window.setTimeout(run, 500);
    };
    if (document.hasFocus()) start();
    else window.addEventListener("focus", start, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", start);
    };
  }, [peer, accountId, newestId, setFlag]);
}

function PendingBubble({ p }: { p: PendingSend }) {
  const update = useChatStore((s) => s.updatePending);
  const remove = useChatStore((s) => s.removePending);
  const navigate = useNavigate();
  const problem = p.status === "failed" || p.status === "unknown";

  const retry = async () => {
    if (!p.outboxId) return;
    update(p.key, { status: "sending", note: null });
    try {
      const r = await api.retryOutbox(p.outboxId);
      update(p.key, { status: r.status, note: r.error });
    } catch (e) {
      update(p.key, { status: "failed", note: errorMessage(e) });
    }
  };

  return (
    <div className="mt-3.5 flex justify-end">
      <div className={cn("max-w-[min(78%,680px)] animate-pop-in rounded-2xl rounded-br-md bg-accent-soft px-3.5 py-2", problem && "ring-1 ring-danger/60")}>
        <div className="selectable whitespace-pre-wrap text-[14px] leading-[1.45] [overflow-wrap:anywhere]">{p.text}</div>
        {p.attachments > 0 && (
          <div className="mt-1 text-xs text-muted">
            {p.attachments} attachment{p.attachments === 1 ? "" : "s"}
          </div>
        )}
        <div className={cn("mt-1 flex items-center justify-end gap-1.5 text-2xs", problem ? "text-danger" : "text-subtle")}>
          {p.status === "sending" ? (
            <>
              <Spinner size={11} /> Sending…
            </>
          ) : p.status === "accepted" ? (
            <>
              <Check size={12} /> {p.note ?? "Sent"}
            </>
          ) : p.status === "queued" ? (
            <>
              <Clock size={12} /> Waiting for connection
            </>
          ) : (
            <>
              <AlertTriangle size={12} />
              {p.status === "failed" ? "Not sent" : "May not have been sent; check the Sent folder first"}
              {p.note ? `: ${p.note}` : ""}
            </>
          )}
        </div>
        {problem && (
          <div className="mt-1 flex justify-end gap-3 text-xs font-medium text-accent">
            {p.status === "failed" && (
              <button className="hover:underline" onClick={() => void retry()}>
                Try again
              </button>
            )}
            <button className="hover:underline" onClick={() => navigate("/outbox")}>
              Open Outbox
            </button>
            <button className="text-muted hover:underline" title="The message stays in the Outbox" onClick={() => remove(p.key)}>
              Hide
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function BubbleSkeletons() {
  return (
    <div className="space-y-4 py-4">
      {[46, 60, 38, 52].map((w, i) => (
        <div key={w} className={cn("flex", i % 2 && "justify-end")}>
          <div style={{ width: `${w}%` }}>
            <Skeleton className="h-16 rounded-2xl" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ThreadSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <div className="h-[60px] border-b border-border" />
      <div className="flex-1 px-5">
        <BubbleSkeletons />
      </div>
    </div>
  );
}
