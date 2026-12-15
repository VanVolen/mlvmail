import {
  Archive,
  Copy,
  Flag,
  FolderInput,
  Forward,
  Mail,
  MailOpen,
  Paperclip,
  Reply,
  ReplyAll,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import type { MenuItem } from "@/components/common/Menu";
import { openForward, openReply } from "@/components/composer/composeHelpers";
import type { Folder, MessageSummary } from "@/types";

export function moveTargets(folders: Folder[], accountId: string, excludeFolderId?: number): Folder[] {
  return folders
    .filter((f) => f.accountId === accountId && f.selectable && f.id !== excludeFolderId)
    .sort((a, b) => {
      const order = ["inbox", "archive", "drafts", "sent", "junk", "trash"];
      const ra = a.role ? order.indexOf(a.role) : 99;
      const rb = b.role ? order.indexOf(b.role) : 99;
      return ra - rb || a.pathDisplay.localeCompare(b.pathDisplay);
    });
}

export function folderLabel(f: Folder): string {
  const names: Record<string, string> = { inbox: "Inbox", sent: "Sent", drafts: "Drafts", trash: "Trash", junk: "Spam", archive: "Archive" };
  if (f.role) return names[f.role] ?? f.displayName;
  const parts = f.delimiter ? f.pathDisplay.split(f.delimiter) : [f.pathDisplay];
  if (parts[0]?.toUpperCase() === "INBOX" && parts.length > 1) parts.shift();
  return parts.join(" / ");
}

interface Actions {
  setFlag: (m: MessageSummary[], flag: "seen" | "flagged", v: boolean) => Promise<void>;
  move: (m: MessageSummary[], target: number, label?: string) => Promise<void>;
  remove: (m: MessageSummary[]) => Promise<void>;
}

export function messageMenuItems(msgs: MessageSummary[], folders: Folder[], actions: Actions): MenuItem[] {
  const first = msgs[0];
  if (!first) return [];
  const single = msgs.length === 1;
  const sameAccount = msgs.every((m) => m.accountId === first.accountId);
  const anyUnread = msgs.some((m) => !m.seen);
  const allFlagged = msgs.every((m) => m.flagged);
  const accountFolders = folders.filter((f) => f.accountId === first.accountId);
  const archive = accountFolders.find((f) => f.role === "archive");
  const junk = accountFolders.find((f) => f.role === "junk");
  const current = folders.find((f) => f.id === first.folderId);

  const withDetail = (fn: (d: Awaited<ReturnType<typeof api.getMessage>>) => Promise<void>) => async () => {
    try {
      await fn(await api.getMessage(first.id));
    } catch (e) {
      toast.error("Could not load message", errorMessage(e));
    }
  };

  const items: MenuItem[] = [];
  if (single) {
    items.push(
      { label: "Reply", icon: <Reply size={14} />, shortcut: "Ctrl+R", onSelect: withDetail((d) => openReply(d, false)) },
      { label: "Reply all", icon: <ReplyAll size={14} />, shortcut: "Ctrl+Shift+R", onSelect: withDetail((d) => openReply(d, true)) },
      { label: "Forward", icon: <Forward size={14} />, shortcut: "Ctrl+L", onSelect: withDetail(openForward) },
      { separator: true, label: "" },
    );
  }
  items.push(
    anyUnread
      ? { label: "Mark as read", icon: <MailOpen size={14} />, onSelect: () => void actions.setFlag(msgs, "seen", true) }
      : { label: "Mark as unread", icon: <Mail size={14} />, onSelect: () => void actions.setFlag(msgs, "seen", false) },
    {
      label: allFlagged ? "Remove flag" : "Flag",
      icon: <Flag size={14} />,
      onSelect: () => void actions.setFlag(msgs, "flagged", !allFlagged),
    },
  );
  if (sameAccount) {
    items.push({ separator: true, label: "" });
    if (archive && current?.id !== archive.id)
      items.push({ label: "Archive", icon: <Archive size={14} />, onSelect: () => void actions.move(msgs, archive.id, "Archived") });
    if (junk && current?.id !== junk.id)
      items.push({ label: "Move to Spam", icon: <ShieldAlert size={14} />, onSelect: () => void actions.move(msgs, junk.id) });
    for (const f of moveTargets(folders, first.accountId, current?.id).slice(0, 30)) {
      items.push({ label: `Move to ${folderLabel(f)}`, icon: <FolderInput size={14} />, onSelect: () => void actions.move(msgs, f.id) });
    }
  }
  if (msgs.some((m) => m.hasAttachments)) {
    items.push({
      label: "Save attachments…",
      icon: <Paperclip size={14} />,
      onSelect: async () => {
        try {
          const r = await api.saveAllAttachments(msgs.map((m) => m.id));
          if (r) toast.success(`Saved ${r.files.length} file${r.files.length === 1 ? "" : "s"}`, r.folder);
        } catch (e) {
          toast.error("Could not save attachments", errorMessage(e));
        }
      },
    });
  }
  if (single && first.fromEmail) {
    items.push({
      label: "Copy sender address",
      icon: <Copy size={14} />,
      onSelect: () => void navigator.clipboard.writeText(first.fromEmail ?? ""),
    });
  }
  items.push(
    { separator: true, label: "" },
    { label: "Delete", icon: <Trash2 size={14} />, shortcut: "Del", danger: true, onSelect: () => void actions.remove(msgs) },
  );
  return items;
}
