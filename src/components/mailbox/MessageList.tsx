import { useVirtualizer } from "@tanstack/react-virtual";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  CheckSquare,
  EyeOff,
  Flag,
  FolderInput,
  Inbox,
  ListFilter,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Reply,
  Trash2,
  X,
} from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useAccounts, useFolders, useMessages, useSettings } from "@/hooks/useMail";
import { useMailActions } from "@/hooks/useMailActions";
import { api, errorMessage, newOpId } from "@/services/api";
import { cancelSearchWork, useUi } from "@/stores/ui";
import { toast } from "@/stores/toast";
import { cn } from "@/utils/cn";
import { displayName, formatListDate, parseAddresses, senderName } from "@/utils/format";
import { Avatar, EmptyState, Skeleton, Spinner } from "@/components/common/Feedback";
import { IconButton } from "@/components/common/Button";
import { MenuButton, useContextMenu } from "@/components/common/Menu";
import { confirmDialog } from "@/components/common/Dialog";
import { searchInputRef } from "@/components/layout/TopBar";
import { folderLabel, messageMenuItems, moveTargets } from "@/components/messages/messageMenus";
import { ViewToggle } from "@/components/chat/ViewToggle";
import { AdvancedSearch } from "./AdvancedSearch";
import type { MessageSummary, SearchQuery } from "@/types";

export interface MessageListHandle {
  focusSearch: () => void;
  move: (delta: number) => void;
  selected: () => MessageSummary[];
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "flagged", label: "Flagged" },
  { id: "attachments", label: "Attachments", icon: <Paperclip size={12} /> },
] as const;

export const MessageList = forwardRef<MessageListHandle>(function MessageList(_, ref) {
  const view = useUi((s) => s.view);
  const filter = useUi((s) => s.filter);
  const sort = useUi((s) => s.sort);
  const search = useUi((s) => s.search);
  const searchText = useUi((s) => s.searchText);
  const serverSearchNonce = useUi((s) => s.serverSearchNonce);
  const selectedId = useUi((s) => s.selectedId);
  const checked = useUi((s) => s.checkedIds);
  const { select, toggleChecked, setChecked, clearChecked, setFilter, setSort, setSearch } = useUi.getState();
  const { data: folders = [] } = useFolders(null);
  const { data: accounts = [] } = useAccounts();
  const { data: settings } = useSettings();
  const actions = useMailActions();
  const menu = useContextMenu();
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastClicked = useRef<number | null>(null);
  const privacy = settings?.privacy.hideMailDetails ?? false;

  const folder = view.kind === "folder" ? folders.find((f) => f.id === view.folderId) : undefined;
  const query = useMemo(
    () =>
      view.kind === "folder"
        ? { folderId: view.folderId, accountId: view.accountId, filter, sort }
        : { role: "inbox", filter, sort },
    [view, filter, sort],
  );
  const messages = useMessages(query, !search);
  const listItems = useMemo(
    () => (search ? search.results : (messages.data?.pages.flatMap((p) => p.items) ?? [])),
    [search, messages.data],
  );
  const total = search ? search.results.length : (messages.data?.pages[0]?.total ?? 0);

  const compact = settings?.layout.density === "compact";
  const rowHeight = compact ? 62 : 84;
  const virtualizer = useVirtualizer({
    count: listItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });

  const vItems = virtualizer.getVirtualItems();
  const lastIndex = vItems[vItems.length - 1]?.index ?? 0;
  useEffect(() => {
    if (!search && lastIndex >= listItems.length - 20 && messages.hasNextPage && !messages.isFetchingNextPage) {
      void messages.fetchNextPage();
    }
  }, [lastIndex, listItems.length, messages, search]);

  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer]);

  // ---------- search (text comes from the top bar) ----------
  const searchScope = settings?.searchScope ?? "folder";
  /**
   * Quick search looks only in the open folder (or the inboxes in "All
   * inboxes") unless `all` is requested or the setting says otherwise.
   * Advanced search passes an explicit folderId (null = all folders).
   */
  const runSearch = useCallback(
    async ({ all, fromBox = false, ...q }: SearchQuery & { all?: boolean; fromBox?: boolean }) => {
      const prev = useUi.getState().search;
      cancelSearchWork(prev);
      const opId = newOpId("search");
      const everywhere = all ?? searchScope === "all";
      let scope: Pick<SearchQuery, "accountId" | "folderId" | "role">;
      if (q.folderId !== undefined) {
        scope = { accountId: q.accountId ?? null, folderId: q.folderId, role: null };
      } else if (everywhere) {
        scope = { accountId: view.kind === "folder" ? view.accountId : null, folderId: null, role: null };
      } else if (view.kind === "folder") {
        scope = { accountId: view.accountId, folderId: view.folderId, role: null };
      } else {
        scope = { accountId: null, folderId: null, role: "inbox" };
      }
      // A text search on the server first looks at sender, recipients and subject
      // (fast); that result is shown as finished, then message text is checked.
      const withText = !!q.server && !!q.text?.trim();
      const scoped: SearchQuery = { ...q, ...scope, textPass: withText ? "headers" : null };
      // Keep showing what we already have (e.g. instant local matches) while the server works.
      const keep = prev && prev.query.text === scoped.text ? prev.results : [];
      const base = { query: scoped, fromBox, textPass: null };
      setSearch({ ...base, results: keep, localOnly: !q.server, serverError: null, warning: null, running: true, opId });
      try {
        const r = await api.search(scoped, opId);
        if (useUi.getState().search?.opId !== opId) return;
        setSearch({ ...base, results: r.items, localOnly: r.localOnly, serverError: r.serverError, warning: r.warning, running: false, opId: null });
        if (withText && !r.localOnly) void checkMessageText(scoped);
      } catch (e) {
        if ((e as { code?: string }).code === "cancelled") return;
        if (useUi.getState().search?.opId !== opId) return;
        setSearch({ ...base, results: keep, localOnly: true, serverError: errorMessage(e), warning: null, running: false, opId: null });
      }
    },
    [setSearch, view, searchScope],
  );

  /** Second, slower pass: matches inside message text, merged into the finished results. */
  const checkMessageText = async (query: SearchQuery) => {
    const textOp = newOpId("text");
    const isCurrent = () => useUi.getState().search?.textPass?.opId === textOp;
    const s0 = useUi.getState().search;
    if (!s0) return;
    setSearch({ ...s0, textPass: { opId: textOp, state: "running", added: 0 } });
    try {
      const r = await api.search({ ...query, textPass: "body" }, textOp);
      if (!isCurrent()) return;
      const s = useUi.getState().search!;
      const byId = new Map(s.results.map((m) => [m.id, m]));
      let added = s.textPass?.added ?? 0;
      for (const m of r.items) {
        if (!byId.has(m.id)) added++;
        byId.set(m.id, m);
      }
      setSearch({
        ...s,
        results: [...byId.values()].sort((a, b) => b.date - a.date),
        textPass: { opId: textOp, state: r.warning ? "partial" : "done", added },
      });
    } catch (e) {
      if ((e as { code?: string }).code === "cancelled" || !isCurrent()) return;
      const s = useUi.getState().search!;
      setSearch({ ...s, textPass: { opId: textOp, state: "failed", added: s.textPass?.added ?? 0 } });
    }
  };
  const runSearchRef = useRef(runSearch);
  runSearchRef.current = runSearch;

  // Results streamed from the server while it is still searching.
  useEffect(() => {
    const un = listen<{ opId: string; items: MessageSummary[] }>("search-progress", (e) => {
      const s = useUi.getState().search;
      if (!s) return;
      const fromText = s.textPass?.opId === e.payload.opId;
      if (s.opId !== e.payload.opId && !fromText) return;
      const byId = new Map(s.results.map((m) => [m.id, m]));
      let added = 0;
      for (const m of e.payload.items) {
        if (!byId.has(m.id)) added++;
        byId.set(m.id, m);
      }
      setSearch({
        ...s,
        results: [...byId.values()].sort((a, b) => b.date - a.date),
        textPass: fromText && s.textPass ? { ...s.textPass, added: s.textPass.added + added } : s.textPass,
      });
    });
    return () => void un.then((f) => f());
  }, [setSearch]);

  // Typing: instant results from downloaded mail, then the full server search
  // once typing pauses. Neither step may cancel a newer search.
  useEffect(() => {
    const text = searchText.trim();
    if (!text) {
      const s = useUi.getState().search;
      if (s?.fromBox) {
        cancelSearchWork(s);
        setSearch(null);
      }
      return;
    }
    const sameServerSearch = () => {
      const s = useUi.getState().search;
      return !!s && s.query.server === true && s.query.text === text;
    };
    const local = window.setTimeout(() => {
      if (!sameServerSearch()) void runSearchRef.current({ text, server: false, fromBox: true });
    }, 200);
    const server =
      text.length >= 2
        ? window.setTimeout(() => {
            if (!sameServerSearch()) void runSearchRef.current({ text, server: true, fromBox: true });
          }, 900)
        : undefined;
    return () => {
      window.clearTimeout(local);
      if (server) window.clearTimeout(server);
    };
  }, [searchText, setSearch]);

  // Enter in the search box: search the server right away.
  const handledNonce = useRef(serverSearchNonce);
  useEffect(() => {
    if (serverSearchNonce === handledNonce.current) return;
    handledNonce.current = serverSearchNonce;
    const text = useUi.getState().searchText.trim();
    if (text) void runSearchRef.current({ text, server: true, fromBox: true });
  }, [serverSearchNonce]);

  // Changing folder or scope while a typed search is open: run it again there.
  useEffect(() => {
    const s = useUi.getState().search;
    const text = useUi.getState().searchText.trim();
    if (s?.fromBox && text) void runSearch({ text, server: true, fromBox: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchScope]);

  const clearSearch = () => {
    cancelSearchWork(search);
    useUi.getState().setSearchText("");
    setSearch(null);
  };

  // ---------- selection ----------
  const selectedMsgs = useCallback((): MessageSummary[] => {
    if (checked.size) return listItems.filter((m) => checked.has(m.id));
    const m = listItems.find((x) => x.id === selectedId);
    return m ? [m] : [];
  }, [checked, listItems, selectedId]);

  useImperativeHandle(
    ref,
    () => ({
      focusSearch: () => searchInputRef.current?.focus(),
      move: (delta: number) => {
        if (!listItems.length) return;
        const idx = listItems.findIndex((m) => m.id === selectedId);
        const next = Math.max(0, Math.min(listItems.length - 1, idx < 0 ? 0 : idx + delta));
        const m = listItems[next];
        if (m) {
          select(m.id);
          virtualizer.scrollToIndex(next, { align: "auto" });
        }
      },
      selected: selectedMsgs,
    }),
    [listItems, selectedId, select, virtualizer, selectedMsgs],
  );

  const onRowClick = (e: React.MouseEvent, m: MessageSummary, index: number) => {
    if (e.ctrlKey || e.metaKey) {
      toggleChecked(m.id);
      if (selectedId != null && !checked.size) toggleChecked(selectedId);
    } else if (e.shiftKey && lastClicked.current != null) {
      const [a, b] = [lastClicked.current, index].sort((x, y) => x - y) as [number, number];
      setChecked(listItems.slice(a, b + 1).map((x) => x.id));
    } else {
      clearChecked();
      select(m.id);
    }
    lastClicked.current = index;
  };

  const bulk = selectedMsgs();
  const showBulk = checked.size > 0;

  const title = search ? "Search results" : view.kind === "unified" ? "All inboxes" : folder ? folderLabel(folder) : "Mail";

  const emptyFolder = async () => {
    if (!folder) return;
    const ok = await confirmDialog({
      title: `Permanently delete all messages in ${folderLabel(folder)}?`,
      message: "They will be removed from the server for every device and cannot be recovered.",
      confirmLabel: "Delete permanently",
      danger: true,
    });
    if (!ok) return;
    try {
      const all: number[] = [];
      let offset = 0;
      for (;;) {
        const page = await api.listMessages({ folderId: folder.id, offset, limit: 1000 });
        all.push(...page.items.map((m) => m.id));
        offset += page.items.length;
        if (!page.items.length || offset >= page.total) break;
      }
      if (all.length) await api.deleteMessages(all);
      actions.refresh();
    } catch (e) {
      toast.error("Could not empty folder", errorMessage(e));
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="shrink-0 px-4 pb-3 pt-4">
        <div className="flex items-center gap-1.5">
          <h2 className="min-w-0 flex-1 truncate font-display text-[22px] font-semibold tracking-tight">{title}</h2>
          {total > 0 && <span className="mr-1 text-sm tabular-nums text-muted">{total.toLocaleString()}</span>}
          {!search && <ViewToggle />}
          <IconButton label="Check mail (F5)" onClick={() => void api.syncNow(view.kind === "folder" ? view.accountId : null, true)}>
            <RefreshCw size={17} className={cn(messages.isFetching && !search && "animate-spin")} />
          </IconButton>
          <MenuButton
            label="Sort and select"
            className="inline-flex h-8 w-8 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
            items={[
              { label: "Newest first", checked: sort === "date_desc", onSelect: () => setSort("date_desc") },
              { label: "Oldest first", checked: sort === "date_asc", onSelect: () => setSort("date_asc") },
              { label: "Sender", checked: sort === "from", onSelect: () => setSort("from") },
              { label: "Subject", checked: sort === "subject", onSelect: () => setSort("subject") },
              { separator: true, label: "" },
              {
                label: showBulk ? "Stop selecting" : "Select messages",
                icon: <CheckSquare size={14} />,
                onSelect: () => (showBulk ? clearChecked() : setChecked(listItems.slice(0, 1).map((m) => m.id))),
              },
              ...(folder && (folder.role === "trash" || folder.role === "junk") && folder.totalCount > 0
                ? [{ label: `Empty ${folderLabel(folder)}…`, icon: <Trash2 size={14} />, danger: true, onSelect: () => void emptyFolder() }]
                : []),
            ]}
          >
            <ListFilter size={17} />
          </MenuButton>
        </div>
        {!search && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition-colors",
                  filter === f.id
                    ? "border-accent bg-accent font-medium text-white"
                    : "border-border bg-surface text-fg/80 hover:border-subtle/50 hover:text-fg",
                )}
              >
                {"icon" in f && f.icon}
                {f.label}
              </button>
            ))}
          </div>
        )}
        {search && (
          <SearchBanner
            onServer={() => void runSearch({ ...search.query, server: true })}
            onClear={clearSearch}
            scopeLabel={
              search.query.folderId != null
                ? `in ${(() => {
                    const f = folders.find((x) => x.id === search.query.folderId);
                    return f ? folderLabel(f) : "this folder";
                  })()}`
                : search.query.role === "inbox"
                  ? "in all inboxes"
                  : "in all folders"
            }
            onToggleScope={
              search.query.folderId != null || search.query.role
                ? { label: "Search all folders", run: () => void runSearch({ ...search.query, folderId: undefined, role: undefined, all: true }) }
                : view.kind === "folder" || view.kind === "unified"
                  ? { label: `Only ${view.kind === "folder" && folder ? folderLabel(folder) : "inboxes"}`, run: () => void runSearch({ ...search.query, folderId: undefined, role: undefined, all: false }) }
                  : undefined
            }
          />
        )}
        {privacy && !search && (
          <div className="mt-2 flex items-center gap-1.5 text-2xs text-muted">
            <EyeOff size={12} /> Privacy mode: point at a message to reveal it
          </div>
        )}
      </div>

      {showBulk && (
        <div className="mx-3 mb-2 flex shrink-0 items-center gap-1 rounded-lg bg-accent-soft px-2 py-1 text-xs">
          <span className="mx-1 font-medium">{checked.size} selected</span>
          <IconButton size="sm" label="Mark as read" onClick={() => void actions.setFlag(bulk, "seen", true)}>
            <MailOpen size={14} />
          </IconButton>
          <IconButton size="sm" label="Mark as unread" onClick={() => void actions.setFlag(bulk, "seen", false)}>
            <Mail size={14} />
          </IconButton>
          <IconButton size="sm" label="Flag" onClick={() => void actions.setFlag(bulk, "flagged", true)}>
            <Flag size={14} />
          </IconButton>
          {bulk[0] && bulk.every((m) => m.accountId === bulk[0]?.accountId) && (
            <MenuButton
              label="Move to"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
              items={moveTargets(folders, bulk[0].accountId).map((f) => ({ label: folderLabel(f), onSelect: () => void actions.move(bulk, f.id) }))}
            >
              <FolderInput size={14} />
            </MenuButton>
          )}
          <IconButton size="sm" label="Delete" onClick={() => void actions.remove(bulk)}>
            <Trash2 size={14} />
          </IconButton>
          <div className="flex-1" />
          <button className="text-muted hover:text-fg" onClick={() => setChecked(listItems.map((m) => m.id))}>
            All
          </button>
          <IconButton size="sm" label="Clear selection" onClick={clearChecked}>
            <X size={14} />
          </IconButton>
        </div>
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" role="listbox" aria-label="Messages" aria-multiselectable>
        {messages.isLoading && !search ? (
          <ListSkeleton rowHeight={rowHeight} />
        ) : listItems.length === 0 ? (
          search?.running ? (
            <div className="flex justify-center p-8 text-muted">
              <Spinner />
            </div>
          ) : (
            <EmptyState
              icon={<Inbox size={30} strokeWidth={1.2} />}
              title={search ? "No matching messages" : filter !== "all" ? `No ${filter} messages` : "This folder is empty"}
              description={
                search?.localOnly
                  ? "Only downloaded messages were searched. Press Enter in the search box or use “Search server” to search the full mailbox."
                  : accounts.length === 0
                    ? "Add an email account to get started."
                    : undefined
              }
            />
          )
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {vItems.map((vi) => {
              const m = listItems[vi.index];
              if (!m) return null;
              const account = accounts.find((a) => a.id === m.accountId);
              return (
                <MessageRow
                  key={m.id}
                  m={m}
                  top={vi.start}
                  height={rowHeight}
                  compact={compact}
                  privacy={privacy}
                  selected={m.id === selectedId && !showBulk}
                  checked={checked.has(m.id)}
                  showCheckbox={showBulk}
                  accountColor={view.kind !== "folder" && accounts.length > 1 ? account?.color : undefined}
                  outgoing={folder?.role === "sent" || folder?.role === "drafts"}
                  onClick={(e) => onRowClick(e, m, vi.index)}
                  onCheck={() => toggleChecked(m.id)}
                  onContextMenu={(e) => {
                    const targets = checked.has(m.id) ? bulk : [m];
                    if (!checked.has(m.id)) select(m.id);
                    menu.open(e, messageMenuItems(targets, folders, actions));
                  }}
                  onToggleFlag={() => void actions.setFlag([m], "flagged", !m.flagged)}
                />
              );
            })}
          </div>
        )}
        {messages.isFetchingNextPage && (
          <div className="flex justify-center py-3 text-muted">
            <Spinner size={14} />
          </div>
        )}
      </div>
      {menu.element}
      <AdvancedSearch onSearch={(q) => void runSearch(q)} />
    </div>
  );
});

function SearchBanner({
  onServer,
  onClear,
  scopeLabel,
  onToggleScope,
}: {
  onServer: () => void;
  onClear: () => void;
  scopeLabel: string;
  onToggleScope?: { label: string; run: () => void } | undefined;
}) {
  const search = useUi((s) => s.search);
  if (!search) return null;
  return (
    <div className="mt-3 space-y-1">
    <div className="flex items-center gap-2 px-1 text-xs">
      <span className="text-muted">Searching {scopeLabel}</span>
      {onToggleScope && (
        <button className="font-medium text-accent hover:underline" onClick={onToggleScope.run}>
          {onToggleScope.label}
        </button>
      )}
    </div>
    <div className="flex items-center gap-2 rounded-lg bg-hover px-2.5 py-1.5 text-xs text-muted">
      {search.running ? (
        <>
          <Spinner size={12} />
          <span className="flex-1">{search.query.server ? "Searching the server…" : "Searching…"}</span>
          {search.opId && (
            <button className="font-medium text-fg hover:underline" onClick={() => void api.cancelOperation(search.opId ?? "")}>
              Cancel
            </button>
          )}
        </>
      ) : search.localOnly ? (
        <>
          <span className="flex-1">
            {search.serverError ? `Server search failed (${search.serverError}). ` : ""}
            Downloaded messages only.
          </span>
          <button className="font-medium text-accent hover:underline" onClick={onServer}>
            Search server
          </button>
        </>
      ) : (
        <span className="flex-1">
          <span className="flex items-center gap-1.5 font-medium text-fg">
            <Check size={13} className="text-success" />
            {search.results.length} result{search.results.length === 1 ? "" : "s"}
          </span>
          <TextPassNote search={search} />
          {search.warning && (
            <span className="mt-0.5 block text-warning" title={search.warning}>
              Some results may be missing: {search.warning}
            </span>
          )}
        </span>
      )}
      <button aria-label="Clear search" className="text-subtle hover:text-fg" onClick={onClear}>
        <X size={13} />
      </button>
    </div>
    </div>
  );
}

/** One quiet line about the message-text check that runs after the results are shown. */
function TextPassNote({ search }: { search: NonNullable<ReturnType<typeof useUi.getState>["search"]> }) {
  const p = search.textPass;
  if (!p) return null;
  const found = p.added > 0 ? `${p.added} more found in message text` : null;
  const text =
    p.state === "running"
      ? found
        ? `${found} · still checking message text`
        : "Also checking message text…"
      : p.state === "done"
        ? found ?? "Message text checked, nothing more found"
        : p.state === "partial"
          ? `${found ? `${found}. ` : ""}Message text could only be partly checked (server too slow)`
          : "Message text could not be checked";
  return (
    <span className="mt-0.5 flex items-center gap-2 text-2xs text-subtle">
      {text}
      {p.state === "running" && (
        <button className="text-muted underline-offset-2 hover:text-fg hover:underline" onClick={() => void api.cancelOperation(p.opId)}>
          Stop
        </button>
      )}
    </span>
  );
}

function MessageRow({
  m,
  top,
  height,
  compact,
  privacy,
  selected,
  checked,
  showCheckbox,
  accountColor,
  outgoing,
  onClick,
  onCheck,
  onContextMenu,
  onToggleFlag,
}: {
  m: MessageSummary;
  top: number;
  height: number;
  compact: boolean;
  privacy: boolean;
  selected: boolean;
  checked: boolean;
  showCheckbox: boolean;
  accountColor?: string | undefined;
  outgoing: boolean;
  onClick: (e: React.MouseEvent) => void;
  onCheck: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onToggleFlag: () => void;
}) {
  const who = outgoing ? `To: ${parseAddresses(m.toJson).map(displayName).join(", ") || "(no recipients)"}` : senderName(m);
  const unread = !m.seen;
  // Privacy mode hides details until the row is pointed at or opened.
  const hide = privacy && !selected;
  const veil = hide ? "blur-[6px] transition-[filter] duration-150 group-hover:blur-0" : "";
  // Three clearly different looks:
  //  - open (selected): solid brand red with white text
  //  - unread: light tint, accent bar, bold text, dot on the avatar
  //  - read: plain, quieter text, softened avatar
  return (
    <div
      role="option"
      aria-selected={selected || checked}
      data-state={selected ? "open" : unread ? "unread" : "read"}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={cn(
        "group absolute left-0 right-0 flex cursor-default gap-3 rounded-xl px-3 transition-[background-color,box-shadow] duration-150",
        compact ? "items-center" : "items-start pt-3",
        selected
          ? "bg-accent text-accent-fg shadow-[0_2px_8px_-2px_rgb(var(--accent)/0.55)]"
          : checked
            ? "bg-accent-soft"
            : unread
              ? "bg-unread hover:bg-hover/80"
              : "hover:bg-hover/70",
      )}
      style={{ top, height: height - 2 }}
    >
      {unread && !selected && <span className="absolute inset-y-3 left-0 w-[3px] rounded-r bg-accent" aria-hidden />}
      <div className="relative flex w-10 shrink-0 justify-center">
        {showCheckbox ? (
          <input
            type="checkbox"
            checked={checked}
            onClick={(e) => e.stopPropagation()}
            onChange={onCheck}
            className="mt-1.5 h-4 w-4 accent-[rgb(var(--accent))]"
            aria-label="Select message"
          />
        ) : compact ? (
          unread ? (
            <span className={cn("h-2.5 w-2.5 rounded-full ring-2", selected ? "bg-white ring-white/30" : "bg-accent ring-accent/20")} aria-label="Unread" />
          ) : accountColor ? (
            <span className="h-2 w-2 rounded-full" style={{ background: accountColor }} />
          ) : null
        ) : hide ? (
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-hover text-subtle group-hover:hidden">
            <Mail size={16} />
          </div>
        ) : null}
        {!showCheckbox && !compact && (
          <div
            className={cn(
              "relative transition-[filter,opacity] duration-150",
              hide && "hidden group-hover:block",
              !unread && !selected && "opacity-75 saturate-[0.55] group-hover:opacity-100 group-hover:saturate-100",
            )}
          >
            <Avatar name={who.replace(/^To: /, "")} seed={m.fromEmail ?? who} size={40} />
            {unread && (
              <span
                className={cn(
                  "absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full ring-2",
                  selected ? "bg-white ring-[rgb(var(--accent))]" : "bg-accent ring-[rgb(var(--unread))]",
                )}
                aria-label="Unread"
              />
            )}
            {accountColor && (
              <span
                className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-surface"
                style={{ background: accountColor }}
                aria-hidden
              />
            )}
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[14.5px]",
              selected ? "font-semibold text-white" : unread ? "font-bold text-fg" : "font-normal text-fg/75",
              veil,
            )}
          >
            {who}
          </span>
          <span className={cn("shrink-0 text-xs tabular-nums", selected ? "text-white/85" : unread ? "font-bold text-accent" : "text-subtle")}>
            {formatListDate(m.date)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[13.5px]",
              selected ? "text-white" : unread ? "font-semibold text-fg" : "text-muted",
              veil,
            )}
          >
            {m.subject || "(no subject)"}
          </span>
          <span className={cn("flex shrink-0 items-center gap-1", selected ? "text-white/80" : "text-subtle")}>
            {m.answered && <Reply size={13} aria-label="Replied" />}
            {m.hasAttachments && <Paperclip size={13} aria-label="Has attachments" />}
            <button
              onClick={(e) => {
                e.stopPropagation();
                onToggleFlag();
              }}
              className={cn(m.flagged ? (selected ? "text-white" : "text-accent") : "hidden group-hover:block")}
              aria-label={m.flagged ? "Remove flag" : "Flag"}
            >
              <Flag size={13} className={cn(m.flagged && (selected ? "fill-white" : "fill-accent"))} />
            </button>
          </span>
        </div>
        {!compact && (
          <div className={cn("mt-0.5 truncate text-[12.5px]", selected ? "text-white/75" : unread ? "text-fg/65" : "text-subtle", veil)}>
            {m.preview || " "}
          </div>
        )}
      </div>
    </div>
  );
}

function ListSkeleton({ rowHeight }: { rowHeight: number }) {
  return (
    <div>
      {Array.from({ length: 9 }).map((_, i) => (
        <div key={i} className="flex gap-3 px-3 pt-3" style={{ height: rowHeight }}>
          <Skeleton className="h-10 w-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}
