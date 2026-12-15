import {
  Archive,
  BookUser,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  Inbox,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccounts, useFolders, keys } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { useUi } from "@/stores/ui";
import { toast } from "@/stores/toast";
import { cn } from "@/utils/cn";
import { useContextMenu, type MenuItem } from "@/components/common/Menu";
import { confirmDialog } from "@/components/common/Dialog";
import { PromptDialog } from "@/components/common/PromptDialog";
import { MlvLogo } from "@/components/brand/MlvLogo";
import { openNewComposer } from "@/components/composer/composeHelpers";
import type { Account, Folder, FolderRole } from "@/types";

const ROLE_ORDER: FolderRole[] = ["inbox", "drafts", "sent", "archive", "junk", "trash"];
const ROLE_ICON: Record<FolderRole, ReactNode> = {
  inbox: <Inbox size={18} strokeWidth={1.7} />,
  drafts: <FileText size={18} strokeWidth={1.7} />,
  sent: <Send size={18} strokeWidth={1.7} />,
  archive: <Archive size={18} strokeWidth={1.7} />,
  junk: <ShieldAlert size={18} strokeWidth={1.7} />,
  trash: <Trash2 size={18} strokeWidth={1.7} />,
};
const ROLE_LABEL: Record<FolderRole, string> = {
  inbox: "Inbox",
  drafts: "Drafts",
  sent: "Sent",
  archive: "Archive",
  junk: "Spam",
  trash: "Trash",
};

const COLLAPSE_KEY = "mlv.collapsedFolders";
function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export function Sidebar() {
  const { data: accounts = [] } = useAccounts();
  const { data: folders = [] } = useFolders(null);
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);
  const navigate = useNavigate();
  const location = useLocation();
  const { data: outbox = [] } = useQuery({ queryKey: keys.outbox, queryFn: api.listOutbox, staleTime: 30_000 });
  const pendingOutbox = outbox.filter((o) => o.status !== "accepted").length;
  const unifiedUnread = folders.filter((f) => f.role === "inbox").reduce((n, f) => n + f.unreadCount, 0);
  const onMail = location.pathname === "/";

  return (
    <nav className="mlv-sidebar-bg flex h-full flex-col text-white" aria-label="Mail folders">
      <div data-tauri-drag-region className="flex h-[60px] shrink-0 items-center justify-center gap-2.5">
        <MlvLogo size={26} />
        <span data-tauri-drag-region className="font-display text-[19px] font-semibold tracking-tight">
          MLV Mail
        </span>
      </div>

      <div className="px-3.5 pb-3 pt-1">
        <button
          onClick={() => void openNewComposer()}
          className="flex h-11 w-full items-center justify-center gap-2.5 rounded-xl bg-accent text-[15px] font-medium text-white shadow-[0_6px_18px_-6px_rgba(0,0,0,0.6)] transition-colors hover:bg-accent-hover"
        >
          <Pencil size={17} /> New email
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2 [scrollbar-color:rgba(255,255,255,.25)_transparent]">
        {accounts.length > 1 && (
          <NavRow
            icon={<Layers size={18} strokeWidth={1.7} />}
            label="All inboxes"
            count={unifiedUnread}
            active={onMail && view.kind === "unified"}
            onClick={() => {
              navigate("/");
              setView({ kind: "unified" });
            }}
          />
        )}
        {(pendingOutbox > 0 || location.pathname === "/outbox") && (
          <NavRow
            icon={<Upload size={18} strokeWidth={1.7} />}
            label="Outbox"
            count={pendingOutbox}
            warn
            active={location.pathname === "/outbox"}
            onClick={() => navigate("/outbox")}
          />
        )}
        {accounts.map((a) => (
          <AccountSection key={a.id} account={a} folders={folders.filter((f) => f.accountId === a.id)} showHeader={accounts.length > 1} />
        ))}
        {accounts.length === 0 && <div className="px-2 py-6 text-center text-xs text-white/60">No accounts yet.</div>}
      </div>

      <div className="mx-4 border-t border-white/10" />
      <div className="p-2.5 pb-3">
        <NavRow icon={<BookUser size={18} strokeWidth={1.7} />} label="Contacts" active={location.pathname === "/contacts"} onClick={() => navigate("/contacts")} />
        <NavRow icon={<Settings size={18} strokeWidth={1.7} />} label="Settings" active={location.pathname.startsWith("/settings")} onClick={() => navigate("/settings")} />
      </div>
    </nav>
  );
}

function NavRow({
  icon,
  label,
  count,
  warn,
  active,
  onClick,
  onContextMenu,
  depth = 0,
  muted,
  chevron,
}: {
  icon: ReactNode;
  label: string;
  count?: number;
  warn?: boolean;
  active?: boolean;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  depth?: number;
  muted?: boolean;
  chevron?: { open: boolean; toggle: () => void };
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onClick())}
      onContextMenu={onContextMenu}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group my-px flex h-10 w-full cursor-pointer items-center gap-3 rounded-lg pr-2.5 text-left text-[14.5px] outline-none transition-colors",
        "focus-visible:ring-2 focus-visible:ring-white/40",
        active ? "bg-white/[0.13] font-medium text-white" : "text-white/85 hover:bg-white/[0.07] hover:text-white",
        muted && "text-white/50",
      )}
      style={{ paddingLeft: 10 + depth * 18 }}
    >
      {chevron ? (
        <button
          aria-label={chevron.open ? "Collapse" : "Expand"}
          className="-ml-1 -mr-2 flex h-5 w-4 items-center justify-center text-white/60 hover:text-white"
          onClick={(e) => {
            e.stopPropagation();
            chevron.toggle();
          }}
        >
          {chevron.open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
      ) : null}
      <span className="shrink-0 text-white/90">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {!!count && count > 0 && (
        <span
          className={cn(
            "rounded-full px-2 py-px text-xs tabular-nums",
            warn ? "bg-amber-400/90 font-semibold text-black" : active ? "bg-white/15 font-medium text-white" : "text-white/75",
          )}
        >
          {count > 99999 ? "99999+" : count.toLocaleString()}
        </span>
      )}
    </div>
  );
}

interface TreeNode {
  folder: Folder;
  depth: number;
  children: TreeNode[];
}

function buildTree(custom: Folder[]): TreeNode[] {
  const visibleParts = (f: Folder) => {
    const parts = f.delimiter ? f.pathDisplay.split(f.delimiter) : [f.pathDisplay];
    // cPanel stores folders as INBOX.Name; show them at top level.
    return parts[0]?.toUpperCase() === "INBOX" && parts.length > 1 ? parts.slice(1) : parts;
  };
  const byKey = new Map<string, TreeNode>();
  const roots: TreeNode[] = [];
  const sorted = [...custom].sort((a, b) => visibleParts(a).length - visibleParts(b).length || a.pathDisplay.localeCompare(b.pathDisplay, undefined, { sensitivity: "base" }));
  for (const f of sorted) {
    const parts = visibleParts(f);
    const node: TreeNode = { folder: f, depth: parts.length - 1, children: [] };
    byKey.set(parts.join("\u0000"), node);
    const parent = byKey.get(parts.slice(0, -1).join("\u0000"));
    if (parts.length > 1 && parent) parent.children.push(node);
    else {
      node.depth = 0;
      roots.push(node);
    }
  }
  const sortRec = (list: TreeNode[]) => {
    list.sort((a, b) => a.folder.displayName.localeCompare(b.folder.displayName, undefined, { sensitivity: "base" }));
    list.forEach((n) => sortRec(n.children));
  };
  sortRec(roots);
  return roots;
}

function AccountSection({ account, folders, showHeader }: { account: Account; folders: Folder[]; showHeader: boolean }) {
  const [collapsed, setCollapsed] = useState(false);
  const [closedFolders, setClosedFolders] = useState<Set<string>>(loadCollapsed);
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);
  const status = useUi((s) => s.statuses[account.id]);
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const menu = useContextMenu();
  const [prompt, setPrompt] = useState<{ title: string; initial: string; run: (v: string) => Promise<void> } | null>(null);

  const { system, tree } = useMemo(() => {
    const system = ROLE_ORDER.map((r) => folders.find((f) => f.role === r)).filter(Boolean) as Folder[];
    return { system, tree: buildTree(folders.filter((f) => !f.role)) };
  }, [folders]);

  const toggleFolder = (name: string) =>
    setClosedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        /* storage unavailable: collapse state is just not remembered */
      }
      return next;
    });

  const open = (f: Folder) => {
    navigate("/");
    setView({ kind: "folder", accountId: account.id, folderId: f.id });
  };
  const isActive = (f: Folder) => location.pathname === "/" && view.kind === "folder" && view.folderId === f.id;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["folders"] });

  const createFolder = (parent: Folder | null) =>
    setPrompt({
      title: parent ? `New folder in ${parent.displayName}` : "New folder",
      initial: "",
      run: async (name) => {
        await api.createFolder(account.id, parent?.name ?? null, name);
        toast.success(`Folder “${name}” created`);
        refresh();
      },
    });

  const folderMenu = (f: Folder): MenuItem[] => [
    { label: "Check for new mail", icon: <RefreshCw size={14} />, onSelect: () => void api.syncNow(account.id, true) },
    { label: "New subfolder…", icon: <FolderPlus size={14} />, onSelect: () => createFolder(f), disabled: !!f.role && f.role !== "inbox" },
    { separator: true, label: "" },
    {
      label: "Rename…",
      icon: <Pencil size={14} />,
      disabled: !!f.role,
      onSelect: () =>
        setPrompt({
          title: "Rename folder",
          initial: f.displayName,
          run: async (name) => {
            await api.renameFolder(f.id, name);
            refresh();
          },
        }),
    },
    {
      label: "Delete folder…",
      icon: <Trash2 size={14} />,
      danger: true,
      disabled: !!f.role,
      onSelect: async () => {
        const ok = await confirmDialog({
          title: `Delete “${f.displayName}”?`,
          message: "The folder and all messages in it will be permanently deleted from the server for every device.",
          confirmLabel: "Delete folder",
          danger: true,
        });
        if (!ok) return;
        try {
          await api.deleteFolder(f.id);
          refresh();
        } catch (e) {
          toast.error("Could not delete folder", errorMessage(e));
        }
      },
    },
  ];

  const renderNode = (n: TreeNode): ReactNode => {
    const f = n.folder;
    const hasChildren = n.children.length > 0;
    const isOpen = !closedFolders.has(f.name);
    return (
      <div key={f.id}>
        <NavRow
          icon={hasChildren && isOpen ? <FolderOpen size={18} strokeWidth={1.7} /> : <FolderIcon size={18} strokeWidth={1.7} />}
          label={f.displayName}
          count={f.unreadCount}
          depth={n.depth}
          active={isActive(f)}
          muted={!f.selectable || !f.subscribed}
          chevron={hasChildren ? { open: isOpen, toggle: () => toggleFolder(f.name) } : undefined}
          onClick={() => (f.selectable ? open(f) : hasChildren && toggleFolder(f.name))}
          onContextMenu={(e) => menu.open(e, folderMenu(f))}
        />
        {hasChildren && isOpen && n.children.map(renderNode)}
      </div>
    );
  };

  const statusDot =
    status?.state === "auth_required" || status?.state === "error"
      ? "bg-red-400"
      : status?.state === "offline" || status?.state === "reconnecting"
        ? "bg-amber-400"
        : "bg-emerald-400";

  return (
    <div className={cn(showHeader && "mt-3")}>
      {showHeader && (
        <button
          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs text-white/60 hover:text-white"
          onClick={() => setCollapsed(!collapsed)}
          onContextMenu={(e) =>
            menu.open(e, [
              { label: "Check for new mail", icon: <RefreshCw size={14} />, onSelect: () => void api.syncNow(account.id, true) },
              { label: "New folder…", icon: <FolderPlus size={14} />, onSelect: () => createFolder(null) },
              { label: "Account settings", icon: <Settings size={14} />, onSelect: () => navigate(`/settings/accounts?id=${account.id}`) },
            ])
          }
          title={account.email}
        >
          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: account.color }} />
          <span className="min-w-0 flex-1 truncate">{account.email}</span>
          <span className={cn("h-1.5 w-1.5 rounded-full", statusDot)} title={status?.state ?? ""} />
        </button>
      )}
      {!collapsed && (
        <div>
          {folders.length === 0 && (
            <div className="space-y-1.5 px-2 py-1">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-7 animate-pulse rounded-lg bg-white/[0.07]" />
              ))}
            </div>
          )}
          {system.map((f) => (
            <NavRow
              key={f.id}
              icon={ROLE_ICON[f.role as FolderRole]}
              label={ROLE_LABEL[f.role as FolderRole]}
              count={f.role === "drafts" ? f.totalCount : f.role === "sent" || f.role === "trash" ? 0 : f.unreadCount}
              active={isActive(f)}
              onClick={() => open(f)}
              onContextMenu={(e) => menu.open(e, folderMenu(f))}
            />
          ))}
          {tree.length > 0 && <div className="mx-2 my-2 border-t border-white/10" />}
          {tree.map(renderNode)}
          <button
            onClick={() => createFolder(null)}
            className="mt-0.5 flex h-10 w-full items-center gap-3 rounded-lg px-2.5 text-left text-[14.5px] text-white/75 hover:bg-white/[0.07] hover:text-white"
          >
            <Plus size={18} strokeWidth={1.7} /> New folder
          </button>
        </div>
      )}
      {menu.element}
      {prompt && (
        <PromptDialog
          title={prompt.title}
          initial={prompt.initial}
          onCancel={() => setPrompt(null)}
          onSubmit={async (v) => {
            try {
              await prompt.run(v);
              setPrompt(null);
            } catch (e) {
              toast.error("Folder operation failed", errorMessage(e));
            }
          }}
        />
      )}
    </div>
  );
}
