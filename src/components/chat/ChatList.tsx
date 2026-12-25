import { useVirtualizer } from "@tanstack/react-virtual";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, EyeOff, MailOpen, MessagesSquare, Paperclip, Pencil, RefreshCw, Search, X } from "lucide-react";
import { forwardRef, useDeferredValue, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useAccounts, useChats, useSettings } from "@/hooks/useMail";
import { useChatMode } from "@/hooks/useChatMode";
import { useMailActions } from "@/hooks/useMailActions";
import { api, errorMessage } from "@/services/api";
import { useChatStore } from "@/stores/chat";
import { toast } from "@/stores/toast";
import { useUi } from "@/stores/ui";
import { cn } from "@/utils/cn";
import { formatListDate } from "@/utils/format";
import { IconButton } from "@/components/common/Button";
import { Avatar, EmptyState, Skeleton, Spinner } from "@/components/common/Feedback";
import { useContextMenu } from "@/components/common/Menu";
import { openNewComposer } from "@/components/composer/composeHelpers";
import type { MessageListHandle } from "@/components/mailbox/MessageList";
import { ViewToggle } from "./ViewToggle";
import type { Account, Chat, MessageDetail } from "@/types";

export function chatName(peer: string, name: string | null | undefined, ownEmail: string | undefined): string {
  if (!peer) return "(unknown sender)";
  if (peer === ownEmail?.toLowerCase()) return "Me (notes to self)";
  return name || peer;
}

/** People you exchange mail with, most recent first. */
export const ChatList = forwardRef<MessageListHandle>(function ChatList(_, ref) {
  const { accountId } = useChatMode();
  const peer = useUi((s) => s.chatPeer);
  const openChat = useUi((s) => s.openChat);
  const { data: accounts = [] } = useAccounts();
  const { data: settings } = useSettings();
  const actions = useMailActions();
  const qc = useQueryClient();
  const menu = useContextMenu();
  const [text, setText] = useState("");
  const [unread, setUnread] = useState(false);
  const deferredText = useDeferredValue(text.trim());
  const chats = useChats(accountId, deferredText, unread);
  const items = useMemo(() => {
    // Pages can overlap for a moment when new mail reorders the list.
    const seen = new Set<string>();
    return (chats.data?.pages.flatMap((p) => p.items) ?? []).filter((c) => !seen.has(c.peer) && !!seen.add(c.peer));
  }, [chats.data]);
  const privacy = settings?.privacy.hideMailDetails ?? false;
  const compact = settings?.layout.density === "compact";
  const rowHeight = compact ? 60 : 78;

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });
  useEffect(() => virtualizer.measure(), [rowHeight, virtualizer]);
  const vItems = virtualizer.getVirtualItems();
  const lastIndex = vItems[vItems.length - 1]?.index ?? 0;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = chats;
  useEffect(() => {
    if (lastIndex >= items.length - 15 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [lastIndex, items.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  useImperativeHandle(
    ref,
    () => ({
      focusSearch: () => undefined,
      move: (delta) => {
        if (!items.length) return;
        const at = items.findIndex((c) => c.peer === peer);
        const next = Math.max(0, Math.min(items.length - 1, at < 0 ? 0 : at + delta));
        openChat(items[next]!.peer);
        virtualizer.scrollToIndex(next, { align: "auto" });
      },
      // Shortcuts such as Delete act only on a mail opened from a chat.
      selected: () => {
        const id = useUi.getState().selectedId;
        const open = id == null ? undefined : qc.getQueriesData<MessageDetail>({ queryKey: ["message", id] }).find(([, d]) => d)?.[1];
        return open ? [open.summary] : [];
      },
    }),
    [items, peer, openChat, virtualizer, qc],
  );

  const markRead = async (c: Chat) => {
    try {
      await actions.setFlag(await api.unreadInChat(c.peer, accountId), "seen", true);
    } catch (e) {
      toast.error("Could not mark the chat as read", errorMessage(e));
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 px-4 pb-3 pt-4">
        <div className="flex items-center gap-1.5">
          <h2 className="min-w-0 flex-1 truncate font-display text-[22px] font-semibold tracking-tight">Chats</h2>
          <ViewToggle />
          <IconButton label="Check mail (F5)" onClick={() => void api.syncNow(accountId, true)}>
            <RefreshCw size={17} className={cn(chats.isFetching && "animate-spin")} />
          </IconButton>
        </div>
        <div className="mt-3 flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle" />
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setText("")}
              placeholder="Find a person"
              aria-label="Find a person"
              className="h-7 w-full rounded-full border border-border bg-surface pl-8 pr-7 text-[12.5px] placeholder:text-subtle focus:border-accent/40 focus:outline-none"
            />
            {text && (
              <button aria-label="Clear" className="absolute right-2 top-1/2 -translate-y-1/2 text-subtle hover:text-fg" onClick={() => setText("")}>
                <X size={13} />
              </button>
            )}
          </div>
          <button
            aria-pressed={unread}
            onClick={() => setUnread(!unread)}
            className={cn(
              "h-7 shrink-0 rounded-full border px-3 text-[12.5px] transition-colors",
              unread ? "border-accent bg-accent font-medium text-white" : "border-border bg-surface text-fg/80 hover:border-subtle/50 hover:text-fg",
            )}
          >
            Unread
          </button>
        </div>
        {privacy && (
          <div className="mt-2 flex items-center gap-1.5 text-2xs text-muted">
            <EyeOff size={12} /> Privacy mode: point at a chat to reveal it
          </div>
        )}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" role="listbox" aria-label="Chats">
        {chats.isLoading ? (
          Array.from({ length: 9 }).map((_, i) => (
            <div key={i} className="flex gap-3 px-3 pt-3" style={{ height: rowHeight }}>
              <Skeleton className="h-11 w-11 rounded-full" />
              <div className="flex-1 space-y-2 pt-1">
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-3 w-4/5" />
              </div>
            </div>
          ))
        ) : chats.error ? (
          <EmptyState title="Chats could not be loaded" description={errorMessage(chats.error)} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<MessagesSquare size={30} strokeWidth={1.2} />}
            title={deferredText ? "Nobody found" : unread ? "No unread chats" : "No chats yet"}
            description={deferredText ? "To search inside messages, use the search box at the top." : undefined}
          />
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {vItems.map((vi) => {
              const c = items[vi.index];
              if (!c) return null;
              return (
                <ChatRow
                  key={c.peer}
                  c={c}
                  top={vi.start}
                  height={rowHeight}
                  compact={compact}
                  privacy={privacy}
                  selected={c.peer === peer}
                  account={accounts.find((a) => a.id === c.last.accountId)}
                  showAccount={!accountId && accounts.length > 1}
                  onClick={() => openChat(c.peer)}
                  onContextMenu={(e) =>
                    menu.open(e, [
                      { label: "Mark as read", icon: <MailOpen size={14} />, disabled: !c.unread, onSelect: () => void markRead(c) },
                      {
                        label: "New email…",
                        icon: <Pencil size={14} />,
                        disabled: !c.peer,
                        onSelect: () => void openNewComposer({ accountId: c.last.accountId, to: [{ name: c.name, email: c.peer }] }),
                      },
                      {
                        label: "Copy address",
                        icon: <Copy size={14} />,
                        disabled: !c.peer,
                        onSelect: () => void navigator.clipboard.writeText(c.peer),
                      },
                    ])
                  }
                />
              );
            })}
          </div>
        )}
        {isFetchingNextPage && (
          <div className="flex justify-center py-3 text-muted">
            <Spinner size={14} />
          </div>
        )}
      </div>
      {menu.element}
    </div>
  );
});

function ChatRow({
  c,
  top,
  height,
  compact,
  privacy,
  selected,
  account,
  showAccount,
  onClick,
  onContextMenu,
}: {
  c: Chat;
  top: number;
  height: number;
  compact: boolean;
  privacy: boolean;
  selected: boolean;
  account: Account | undefined;
  showAccount: boolean;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const unread = c.unread > 0;
  const draft = useChatStore((s) => s.drafts[c.peer]?.text.trim());
  const name = chatName(c.peer, c.name, account?.email);
  const hide = privacy && !selected;
  const veil = hide ? "blur-[6px] transition-[filter] duration-150 group-hover:blur-0" : "";
  const size = compact ? 38 : 46;
  return (
    <div
      role="option"
      aria-selected={selected}
      onClick={onClick}
      onContextMenu={onContextMenu}
      title={hide ? undefined : c.peer}
      className={cn(
        "group absolute left-0 right-0 flex cursor-default items-center gap-3 rounded-xl px-3 transition-[background-color,box-shadow] duration-150",
        selected
          ? "bg-accent text-accent-fg shadow-[0_2px_8px_-2px_rgb(var(--accent)/0.55)]"
          : unread
            ? "bg-unread hover:bg-hover/80"
            : "hover:bg-hover/70",
      )}
      style={{ top, height: height - 2 }}
    >
      <div className={cn("relative shrink-0", veil)}>
        <Avatar name={name} seed={c.peer} size={size} />
        {showAccount && account && (
          <span
            className="absolute bottom-0 right-0 h-3 w-3 rounded-full ring-2 ring-surface"
            style={{ background: account.color }}
            title={account.email}
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={cn("min-w-0 flex-1 truncate text-[14.5px]", selected || unread ? "font-semibold" : "font-medium", veil)}>{name}</span>
          {c.last.hasAttachments && <Paperclip size={12} className={cn("shrink-0 self-center", selected ? "text-white/80" : "text-subtle")} aria-label="Has attachments" />}
          <span className={cn("shrink-0 text-xs tabular-nums", selected ? "text-white/85" : unread ? "font-semibold text-accent" : "text-subtle")}>
            {formatListDate(c.last.date)}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 text-[12.5px] leading-[17px]",
              compact ? "truncate" : "line-clamp-2",
              selected ? "text-white/80" : unread ? "text-fg/80" : "text-muted",
              veil,
            )}
          >
            {draft && !selected ? (
              <>
                <span className="font-medium text-accent">Not sent: </span>
                {draft}
              </>
            ) : (
              <>
                {c.lastOutgoing && <span className={selected ? "text-white" : "text-fg/70"}>You: </span>}
                {c.last.preview || c.last.subject || "(empty message)"}
              </>
            )}
          </span>
          {unread && (
            <span
              className={cn(
                "flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-2xs font-semibold tabular-nums",
                selected ? "bg-white text-accent" : "bg-accent text-white",
              )}
              aria-label={`${c.unread} unread`}
            >
              {c.unread > 99 ? "99+" : c.unread}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
