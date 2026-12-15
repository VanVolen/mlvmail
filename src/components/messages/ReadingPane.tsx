import {
  Archive,
  ChevronDown,
  ChevronUp,
  Copy,
  FileCode,
  Forward,
  Star,
  ImageOff,
  Mail,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Reply,
  ReplyAll,
  Trash2,
  Type,
  FolderInput,
  MailOpen,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccounts, useFolders, useMessageDetail, useSettings, useThread } from "@/hooks/useMail";
import { useMailActions } from "@/hooks/useMailActions";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { useUi } from "@/stores/ui";
import { cn } from "@/utils/cn";
import { displayName, formatAddress, formatFullDate, formatListDate, senderName } from "@/utils/format";
import { Button, IconButton } from "@/components/common/Button";
import { Avatar, EmptyState, Skeleton } from "@/components/common/Feedback";
import { MenuButton } from "@/components/common/Menu";
import { Dialog } from "@/components/common/Dialog";
import { AttachmentList } from "@/components/attachments/AttachmentList";
import { openDraft, openForward, openReply } from "@/components/composer/composeHelpers";
import { EmailFrame } from "./EmailFrame";
import { handleEmailLink } from "./linkHandler";
import { folderLabel, moveTargets } from "./messageMenus";
import type { EmailAddress, MessageDetail, MessageSummary } from "@/types";

export function ReadingPane() {
  const selectedId = useUi((s) => s.selectedId);
  if (selectedId == null) {
    return (
      <EmptyState
        icon={<Mail size={36} strokeWidth={1.2} />}
        title="No message selected"
        description="Choose a message from the list to read it here."
      />
    );
  }
  return <MessageView key={selectedId} id={selectedId} />;
}

function MessageView({ id }: { id: number }) {
  const [loadRemote, setLoadRemote] = useState(false);
  const [plain, setPlain] = useState(false);
  const { data: detail, isLoading, error } = useMessageDetail(id, loadRemote);
  const { data: settings } = useSettings();
  const { setFlag, refresh } = useMailActions();
  const qc = useQueryClient();
  const [rowEl, rowRef] = useState<HTMLDivElement | null>(null);
  const attachmentsBeside = useWideEnough(rowEl, SIDE_PANEL_MIN_WIDTH);

  // Mark as read on the server once the body is displayed.
  useEffect(() => {
    if (detail && !detail.summary.seen) {
      const t = window.setTimeout(() => void setFlag([detail.summary], "seen", true, true), 400);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [detail, setFlag]);

  if (isLoading) return <MessageSkeleton />;
  if (error || !detail) {
    return (
      <EmptyState
        icon={<Mail size={32} strokeWidth={1.2} />}
        title="This message could not be loaded"
        description={errorMessage(error)}
        action={
          <Button size="sm" onClick={() => void qc.invalidateQueries({ queryKey: ["message", id] }).then(refresh)}>
            Try again
          </Button>
        }
      />
    );
  }

  const html = detail.parsed.html;
  const showPlain = plain || !html;
  const hasAttachments = detail.parsed.attachments.some((a) => !a.inline);

  return (
    <div className="mlv-pane-waves flex h-full flex-col">
      <MessageToolbar detail={detail} plain={showPlain} onTogglePlain={() => setPlain(!plain)} canToggle={!!html} />
      <div ref={rowRef} className="flex min-h-0 flex-1">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <article className="max-w-[960px] px-8 pb-10 pt-6">
          <Conversation detail={detail} />
          <h1 className="selectable mb-5 font-display text-[26px] font-semibold leading-tight tracking-tight">
            {detail.parsed.subject || "(no subject)"}
          </h1>
          <MessageHeader detail={detail} />

          {detail.parsed.hasRemoteContent && !detail.remoteAllowed && (
            <RemoteContentBanner detail={detail} onLoad={() => setLoadRemote(true)} />
          )}

          <div className="mt-4">
            {showPlain ? (
              <PlainText text={detail.parsed.text ?? ""} />
            ) : (
              <EmailFrame
                title={detail.parsed.subject}
                html={html ?? ""}
                allowRemote={detail.remoteAllowed}
                onLink={(href, text) =>
                  void handleEmailLink(href, text, settings?.privacy.confirmExternalLinks ?? true, detail.summary.accountId)
                }
              />
            )}
          </div>

          {hasAttachments && !attachmentsBeside && (
            <AttachmentList messageId={detail.summary.id} attachments={detail.parsed.attachments} />
          )}
        </article>
      </div>
      {hasAttachments && attachmentsBeside && (
        <aside
          aria-label="Attachments"
          className="w-[280px] shrink-0 overflow-y-auto border-l border-border bg-bg/80 px-4 py-6 dark:bg-black/15"
        >
          <AttachmentList messageId={detail.summary.id} attachments={detail.parsed.attachments} layout="side" />
        </aside>
      )}
      </div>
    </div>
  );
}

/** Attachments go beside the message only when there is room for both. */
const SIDE_PANEL_MIN_WIDTH = 860;

function useWideEnough(el: HTMLElement | null, min: number): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWide(entry.contentRect.width >= min));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, min]);
  return wide;
}

function MessageToolbar({
  detail,
  plain,
  onTogglePlain,
  canToggle,
}: {
  detail: MessageDetail;
  plain: boolean;
  onTogglePlain: () => void;
  canToggle: boolean;
}) {
  const { setFlag, move, remove } = useMailActions();
  const { data: folders = [] } = useFolders(null);
  const fullscreen = useUi((s) => s.fullscreenMessage);
  const setFullscreen = useUi((s) => s.setFullscreen);
  const [source, setSource] = useState<string | null>(null);
  const [headers, setHeaders] = useState(false);
  const m = detail.summary;
  const isDraft = detail.folderRole === "drafts";

  const targets = moveTargets(folders, m.accountId, m.folderId);
  const archive = folders.find((f) => f.accountId === m.accountId && f.role === "archive");

  return (
    <div className="flex h-[60px] shrink-0 items-center gap-1 border-b border-border px-5">
      {isDraft ? (
        <Button variant="primary" icon={<Pencil size={15} />} onClick={() => void openDraft(detail)}>
          Edit draft
        </Button>
      ) : (
        <>
          <ToolbarButton icon={<Reply size={18} />} label="Reply" title="Reply (Ctrl+R)" onClick={() => void openReply(detail, false)} />
          <ToolbarButton icon={<ReplyAll size={18} />} label="Reply all" title="Reply all (Ctrl+Shift+R)" onClick={() => void openReply(detail, true)} />
          <ToolbarButton icon={<Forward size={18} />} label="Forward" title="Forward (Ctrl+L)" onClick={() => void openForward(detail)} />
        </>
      )}
      <div className="mx-3 h-6 w-px bg-border" />
      {archive && archive.id !== m.folderId && (
        <IconButton label="Archive" onClick={() => void move([m], archive.id, "Archived")}>
          <Archive size={18} />
        </IconButton>
      )}
      <IconButton label="Delete (Del)" onClick={() => void remove([m])}>
        <Trash2 size={18} />
      </IconButton>
      <MenuButton
        label="Move to folder"
        className="inline-flex h-8 w-8 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
        items={targets.map((f) => ({ label: folderLabel(f), onSelect: () => void move([m], f.id) }))}
      >
        <FolderInput size={18} />
      </MenuButton>
      <MenuButton
        label="More actions"
        className="inline-flex h-8 w-8 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
        items={[
          {
            label: m.seen ? "Mark as unread" : "Mark as read",
            icon: m.seen ? <Mail size={14} /> : <MailOpen size={14} />,
            onSelect: () => void setFlag([m], "seen", !m.seen),
          },
          { separator: true, label: "" },
          ...(canToggle
            ? [{ label: plain ? "View formatted" : "View as plain text", icon: <Type size={14} />, onSelect: onTogglePlain }]
            : []),
          { label: "Show all headers", icon: <ChevronDown size={14} />, onSelect: () => setHeaders(true) },
          {
            label: "View source",
            icon: <FileCode size={14} />,
            onSelect: () =>
              void api
                .getMessageSource(m.id)
                .then(setSource)
                .catch((e) => toast.error("Could not load source", errorMessage(e))),
          },
          {
            label: "Copy message ID",
            icon: <Copy size={14} />,
            disabled: !detail.parsed.messageId,
            onSelect: () => void navigator.clipboard.writeText(`<${detail.parsed.messageId ?? ""}>`),
          },
          {
            label: "Copy sender address",
            icon: <Copy size={14} />,
            disabled: !m.fromEmail,
            onSelect: () => void navigator.clipboard.writeText(m.fromEmail ?? ""),
          },
          ...(m.fromEmail
            ? [
                {
                  label: detail.senderTrusted ? "Stop loading images from this sender" : "Always load images from this sender",
                  icon: <ImageOff size={14} />,
                  onSelect: () =>
                    void api
                      .setSenderTrusted(m.fromEmail ?? "", !detail.senderTrusted)
                      .then(() => toast.success(detail.senderTrusted ? "Sender no longer trusted" : "Sender trusted")),
                },
              ]
            : []),
        ]}
      >
        <MoreHorizontal size={18} />
      </MenuButton>
      <div className="flex-1" />
      <IconButton label={fullscreen ? "Exit full view" : "Full view"} onClick={() => setFullscreen(!fullscreen)}>
        {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </IconButton>

      <Dialog open={source != null} onClose={() => setSource(null)} title="Message source" className="max-w-4xl">
        <pre className="selectable max-h-[65vh] overflow-auto whitespace-pre-wrap break-all rounded bg-hover p-3 font-mono text-2xs">
          {source}
        </pre>
      </Dialog>
      <Dialog open={headers} onClose={() => setHeaders(false)} title="Message headers" className="max-w-3xl">
        <table className="selectable mb-3 w-full text-xs">
          <tbody>
            {detail.parsed.headers.map(([k, v], i) => (
              <tr key={i} className="border-b border-border align-top">
                <td className="whitespace-nowrap py-1 pr-3 font-medium text-muted">{k}</td>
                <td className="break-all py-1 font-mono">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Dialog>
    </div>
  );
}

function ToolbarButton({ icon, label, title, onClick }: { icon: React.ReactNode; label: string; title: string; onClick: () => void }) {
  return (
    <button
      title={title}
      onClick={onClick}
      className="inline-flex h-9 items-center gap-2 rounded-lg px-3 text-[14.5px] font-medium text-fg/90 transition-colors hover:bg-hover hover:text-fg"
    >
      {icon}
      {label}
    </button>
  );
}

function AddressLine({ label, list }: { label: string; list: EmailAddress[] }) {
  if (!list.length) return null;
  return (
    <div className="flex gap-2 text-xs">
      <span className="w-10 shrink-0 text-subtle">{label}</span>
      <span className="selectable min-w-0 text-muted">
        {list.map((a, i) => (
          <span key={i} title={a.email}>
            {formatAddress(a)}
            {i < list.length - 1 ? ", " : ""}
          </span>
        ))}
      </span>
    </div>
  );
}

function MessageHeader({ detail }: { detail: MessageDetail }) {
  const [expanded, setExpanded] = useState(false);
  const { data: accounts = [] } = useAccounts();
  const { setFlag } = useMailActions();
  const p = detail.parsed;
  const m = detail.summary;
  const from = p.from[0];
  const account = accounts.find((a) => a.id === detail.summary.accountId);
  const toSummary = [...p.to, ...p.cc].map((a) => a.email).join(", ");

  return (
    <div className="flex items-start gap-3.5">
      <Avatar name={displayName(from) || "?"} seed={from?.email} size={46} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 truncate text-[15px]">
            <span className="selectable font-semibold">{displayName(from) || "(unknown sender)"}</span>
            {from && from.name && <span className="selectable ml-1.5 text-muted">&lt;{from.email}&gt;</span>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <span className="mr-2 text-[13px] text-muted">{formatFullDate(p.date ?? m.date)}</span>
            <IconButton label={m.flagged ? "Remove star" : "Star"} onClick={() => void setFlag([m], "flagged", !m.flagged)}>
              <Star size={18} className={cn(m.flagged && "fill-amber-400 text-amber-500")} />
            </IconButton>
          </div>
        </div>
        {!expanded ? (
          <button className="mt-0.5 flex max-w-full items-center gap-1 text-left text-[13.5px] text-muted hover:text-fg" onClick={() => setExpanded(true)}>
            <span className="truncate">to {toSummary || "(no recipients)"}</span>
            <ChevronDown size={14} className="shrink-0" />
          </button>
        ) : (
          <div className="mt-1 space-y-0.5">
            <AddressLine label="To" list={p.to} />
            <AddressLine label="Cc" list={p.cc} />
            <AddressLine label="Bcc" list={p.bcc} />
            <AddressLine label="Reply" list={p.replyTo} />
            <button className="flex items-center gap-1 text-xs text-muted hover:text-fg" onClick={() => setExpanded(false)}>
              Less <ChevronUp size={12} />
            </button>
          </div>
        )}
        {accounts.length > 1 && account && (
          <div className="mt-1.5 inline-flex items-center gap-1.5 rounded bg-hover px-1.5 py-0.5 text-2xs text-muted">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: account.color }} />
            {account.email}
          </div>
        )}
      </div>
    </div>
  );
}

function RemoteContentBanner({ detail, onLoad }: { detail: MessageDetail; onLoad: () => void }) {
  const sender = detail.summary.fromEmail;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-sidebar px-3 py-2 text-xs">
      <ImageOff size={15} className="text-muted" />
      <span className="min-w-0 flex-1 basis-[240px] text-muted">
        Remote images are blocked. Loading them can reveal your IP address and that you opened this email.
      </span>
      <Button size="sm" variant="outline" onClick={onLoad}>
        Load images
      </Button>
      {sender && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void api.setSenderTrusted(sender, true).then(onLoad)}
        >
          Always from this sender
        </Button>
      )}
    </div>
  );
}

const URL_RE = /(https?:\/\/[^\s<>"')]+)/g;

function PlainText({ text }: { text: string }) {
  const { data: settings } = useSettings();
  const parts = useMemo(() => text.split(URL_RE), [text]);
  return (
    <div className="selectable whitespace-pre-wrap break-words rounded-md bg-surface font-sans text-sm leading-relaxed">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={part}
            className="text-accent underline"
            onClick={(e) => {
              e.preventDefault();
              void handleEmailLink(part, part, settings?.privacy.confirmExternalLinks ?? true);
            }}
          >
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </div>
  );
}

/** Other messages in the same thread (References/In-Reply-To based). */
function Conversation({ detail }: { detail: MessageDetail }) {
  const { data: thread = [] } = useThread(detail.summary.id);
  const select = useUi((s) => s.select);
  const [open, setOpen] = useState(false);
  const others = thread.filter((t: MessageSummary) => t.id !== detail.summary.id);
  if (!others.length) return null;
  return (
    <div className="mb-4 rounded-lg border border-border">
      <button
        className="flex w-full items-center justify-between px-3 py-2 text-xs text-muted hover:text-fg"
        onClick={() => setOpen(!open)}
      >
        <span>{thread.length} messages in this conversation</span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>
      {open && (
        <div className="border-t border-border">
          {thread.map((t) => (
            <button
              key={t.id}
              disabled={t.id === detail.summary.id}
              onClick={() => select(t.id)}
              className={cn(
                "flex w-full items-center gap-3 px-3 py-2 text-left text-xs hover:bg-hover disabled:bg-selected",
                !t.seen && "font-semibold",
              )}
            >
              <span className="w-36 shrink-0 truncate">{senderName(t)}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{t.preview || t.subject}</span>
              <span className="shrink-0 text-subtle">{formatListDate(t.date)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MessageSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <div className="h-11 border-b border-border" />
      <div className="mx-auto w-full max-w-[920px] space-y-4 px-6 pt-5">
        <Skeleton className="h-6 w-2/3" />
        <div className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
        <div className="space-y-2 pt-4">
          {[90, 95, 80, 85, 60].map((w) => (
            <div key={w} style={{ width: `${w}%` }}>
              <Skeleton className="h-3" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
