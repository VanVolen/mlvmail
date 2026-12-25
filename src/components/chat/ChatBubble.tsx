import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Download, Eye, Flag, Mail, MoreHorizontal, Reply } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { chatBodyOptions } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { useUi } from "@/stores/ui";
import { audience } from "@/utils/chat";
import { cn } from "@/utils/cn";
import { displayName, formatBytes, formatFullDate } from "@/utils/format";
import { IconButton } from "@/components/common/Button";
import { Spinner } from "@/components/common/Feedback";
import { FileBadge } from "@/components/attachments/AttachmentList";
import { LinkedText } from "@/components/messages/LinkedText";
import type { AttachmentInfo, ChatMessage, EmailAddress } from "@/types";

/** Bigger mails are downloaded only when asked for. */
const AUTO_LOAD_BYTES = 1_500_000;
const LONG_TEXT = 900;
const LONG_LINES = 16;

export const ChatBubble = memo(function ChatBubble({
  m,
  peer,
  peerName,
  own,
  showSubject,
  joined,
  accountColor,
  isTarget,
  onReply,
  onContextMenu,
}: {
  m: ChatMessage;
  peer: string;
  peerName: string;
  own: string;
  showSubject: boolean;
  /** Follows a message from the same side closely: less space above. */
  joined: boolean;
  accountColor: string | undefined;
  isTarget: boolean;
  onReply: (m: ChatMessage) => void;
  onContextMenu: (e: React.MouseEvent, m: ChatMessage) => void;
}) {
  const select = useUi((s) => s.select);
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [wanted, setWanted] = useState(false);
  const [expanded, setExpanded] = useState(false);

  // Load the text only for bubbles on or near the screen.
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setNear(true), {
      root: el.closest("[data-chat-scroll]"),
      rootMargin: "500px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);

  const big = m.size > AUTO_LOAD_BYTES && !m.bodyCached;
  const body = useQuery({ ...chatBodyOptions(m.id), enabled: near && (!big || wanted) });

  const text = body.data?.text ?? m.preview;
  const long = text.length > LONG_TEXT || text.split("\n").length > LONG_LINES;
  const files = body.data?.attachments.filter((a) => !a.inline) ?? [];
  const pendingFiles = !body.data && m.hasAttachments ? m.attachmentNames : "";
  const out = m.outgoing;

  return (
    <div
      ref={ref}
      className={cn("group flex items-end gap-1.5", out ? "flex-row-reverse" : "flex-row", joined ? "mt-1" : "mt-3.5")}
      onContextMenu={(e) => onContextMenu(e, m)}
    >
      <div
        onDoubleClick={() => select(m.id)}
        className={cn(
          "min-w-0 max-w-[min(78%,680px)] rounded-2xl px-3.5 py-2 transition-shadow",
          out ? "rounded-br-md bg-accent-soft" : "rounded-bl-md border border-border/70 bg-surface shadow-panel",
          isTarget && "ring-2 ring-accent/50",
        )}
      >
        {showSubject && (
          <button
            className="selectable mb-1 block max-w-full truncate text-left text-[13px] font-semibold text-fg hover:text-accent"
            title="Open the full mail"
            onClick={() => select(m.id)}
          >
            {m.subject || "(no subject)"}
          </button>
        )}
        <div
          className={cn(
            "selectable whitespace-pre-wrap break-words text-[14px] leading-[1.45] [overflow-wrap:anywhere]",
            long && !expanded && "max-h-[300px] overflow-hidden [mask-image:linear-gradient(#000_75%,transparent)]",
          )}
        >
          {text ? <LinkedText text={text} /> : <span className="italic text-muted">{body.isLoading ? "Loading…" : "No text in this message"}</span>}
        </div>
        {long && (
          <button className="mt-1 text-xs font-medium text-accent hover:underline" onClick={() => setExpanded(!expanded)}>
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
        {big && !body.data && (
          <button
            className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-accent hover:underline disabled:no-underline"
            disabled={body.isFetching}
            onClick={() => (body.isError ? void body.refetch() : setWanted(true))}
          >
            {body.isFetching ? <Spinner size={12} /> : <Download size={12} />} Load whole message ({formatBytes(m.size)})
          </button>
        )}
        {body.isError && <div className="mt-1 text-2xs text-muted">Only the beginning is shown: {errorMessage(body.error)}</div>}

        {files.length > 0 && (
          <div className="mt-2 flex flex-col gap-1">
            {files.map((a) => (
              <FileChip key={a.index} messageId={m.id} a={a} />
            ))}
          </div>
        )}
        {pendingFiles && <div className="mt-1.5 truncate text-xs text-muted">📎 {pendingFiles}</div>}

        <AudienceNote m={m} peer={peer} peerName={peerName} own={own} />

        <div className="mt-1 flex items-center justify-end gap-1.5 text-2xs text-subtle">
          {!out && body.data?.trimmed && (
            <button
              className="mr-auto rounded-full bg-hover px-1.5 leading-[14px] tracking-widest text-muted hover:text-fg"
              title="Signature or earlier messages are hidden. Open the full mail to see them."
              aria-label="Open the full mail to see hidden text"
              onClick={() => select(m.id)}
            >
              •••
            </button>
          )}
          {m.flagged && <Flag size={11} className="fill-accent text-accent" aria-label="Flagged" />}
          {!out && m.answered && <Reply size={12} aria-label="Replied" />}
          {accountColor && <span className="h-2 w-2 rounded-full" style={{ background: accountColor }} title={own} />}
          <time title={formatFullDate(m.date)}>
            {new Date(m.date * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </time>
        </div>
      </div>
      <div className="flex shrink-0 self-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        {peer && (
          <IconButton size="sm" label="Reply to this message" onClick={() => onReply(m)}>
            <Reply size={15} />
          </IconButton>
        )}
        <IconButton size="sm" label="Open full mail" onClick={() => select(m.id)}>
          <Mail size={15} />
        </IconButton>
        <IconButton size="sm" label="More" onClick={(e) => onContextMenu(e, m)}>
          <MoreHorizontal size={15} />
        </IconButton>
      </div>
    </div>
  );
});

/** "Also sent to …" and how the message reached this person (or us). */
function AudienceNote({ m, peer, peerName, own }: { m: ChatMessage; peer: string; peerName: string; own: string }) {
  const a = audience(m, peer, own);
  const lines: React.ReactNode[] = [];
  if (a.to.length) lines.push(<People key="to" label="Also to" list={a.to} />);
  if (a.cc.length) lines.push(<People key="cc" label="Cc" list={a.cc} />);
  if (a.bcc.length) lines.push(<People key="bcc" label="Bcc (hidden from the others)" list={a.bcc} />);
  const via = m.outgoing
    ? { to: null, cc: `${peerName} got this as Cc`, bcc: `${peerName} got this as Bcc, hidden from the others`, hidden: null }[a.via]
    : { to: null, cc: "You got this as Cc", bcc: "You got this as Bcc", hidden: "You are not listed as a recipient (Bcc or mailing list)" }[a.via];
  if (via)
    lines.push(
      <div key="via" className="flex items-center gap-1">
        <Eye size={11} className="shrink-0" /> {via}
      </div>,
    );
  if (!lines.length) return null;
  return <div className="mt-1.5 space-y-0.5 border-t border-fg/10 pt-1.5 text-xs text-muted">{lines}</div>;
}

function People({ label, list }: { label: string; list: EmailAddress[] }) {
  const openChat = useUi((s) => s.openChat);
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 4);
  return (
    <div>
      {label}:{" "}
      {shown.map((p, i) => (
        <span key={p.email}>
          {i > 0 && ", "}
          <button className="font-medium text-fg/80 hover:text-accent hover:underline" title={`Open chat with ${p.email}`} onClick={() => openChat(p.email)}>
            {displayName(p)}
          </button>
        </span>
      ))}
      {shown.length < list.length && (
        <button className="ml-1 text-accent hover:underline" onClick={() => setAll(true)}>
          +{list.length - shown.length} more
        </button>
      )}
    </div>
  );
}

function FileChip({ messageId, a }: { messageId: number; a: AttachmentInfo }) {
  const [busy, setBusy] = useState(false);
  const run = async (kind: "open" | "save") => {
    setBusy(true);
    try {
      if (kind === "open") await api.openAttachment(messageId, a.index);
      else {
        const path = await api.saveAttachment(messageId, a.index);
        if (path) toast.success(`Saved ${path.split(/[\\/]/).pop() ?? ""}`);
      }
    } catch (e) {
      toast.error(kind === "open" ? "Could not open attachment" : "Could not save attachment", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex max-w-[340px] items-center gap-2 rounded-lg border border-border bg-surface p-1.5" onDoubleClick={(e) => e.stopPropagation()}>
      <FileBadge name={a.filename} size={28} />
      <button
        className="min-w-0 flex-1 text-left disabled:cursor-default"
        disabled={a.dangerous || busy}
        title={a.dangerous ? "Potentially unsafe file types are not opened from MLV Mail" : `Open ${a.filename}`}
        onClick={() => void run("open")}
      >
        <div className="truncate text-xs font-medium">{a.filename}</div>
        <div className="flex items-center gap-1 text-2xs text-muted">
          {a.dangerous && <AlertTriangle size={10} className="text-warning" />}
          {formatBytes(a.size)}
        </div>
      </button>
      {busy ? (
        <Spinner size={14} className="mx-1.5 text-muted" />
      ) : (
        <IconButton size="sm" label="Save as…" onClick={() => void run("save")}>
          <Download size={14} />
        </IconButton>
      )}
    </div>
  );
}
