import { AlertTriangle, ChevronDown, Maximize2, Minimize2, Minus, Paperclip, Send, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccounts, useSettings } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { useCompose } from "@/stores/compose";
import { toast, useToasts } from "@/stores/toast";
import { cn } from "@/utils/cn";
import { EMAIL_RE, formatBytes } from "@/utils/format";
import { Button, IconButton } from "@/components/common/Button";
import { confirmDialog } from "@/components/common/Dialog";
import { MenuButton } from "@/components/common/Menu";
import { FileBadge } from "@/components/attachments/AttachmentList";
import { EmailFrame } from "@/components/messages/EmailFrame";
import { EditorToolbar, MailEditor, useMailEditor } from "./RichEditor";
import { RecipientField } from "./RecipientField";
import { mentionsAttachment, toRequest } from "./composeHelpers";
import type { Signature } from "@/types";

const LOCAL_SAVE_MS = 2500;
const SERVER_SAVE_MS = 30_000;

export function Composer() {
  const draft = useCompose((s) => s.open);
  if (!draft) return null;
  return <ComposerWindow key={draft.key} />;
}

function ComposerWindow() {
  const draft = useCompose((s) => s.open)!;
  const { update, close, minimized, maximized, setMinimized, setMaximized } = useCompose();
  const { data: accounts = [] } = useAccounts();
  const { data: settings } = useSettings();
  const qc = useQueryClient();
  const [showCc, setShowCc] = useState(draft.cc.length > 0 || draft.bcc.length > 0);
  const [sending, setSending] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [signatures, setSignatures] = useState<Signature[]>([]);
  const dirty = useRef(false);
  const lastServerSave = useRef(0);
  const htmlRef = useRef(draft.html);

  const editor = useMailEditor(draft.html, (html) => {
    htmlRef.current = html;
    dirty.current = true;
  });

  useEffect(() => {
    void api.listSignatures(draft.accountId).then(setSignatures);
  }, [draft.accountId]);

  const current = useCallback(() => {
    const d = useCompose.getState().open!;
    return toRequest(d, htmlRef.current, editor?.getText() ?? "");
  }, [editor]);

  const hasContent = () => {
    const d = useCompose.getState().open;
    if (!d) return false;
    const text = editor?.getText().trim() ?? "";
    return !!(d.to.length || d.cc.length || d.subject.trim() || d.attachments.length || text.replace(/^--\s*/m, "").length > 0);
  };

  const saving = useRef<Promise<void> | null>(null);
  const saveDraft = useCallback(
    async (server: boolean) => {
      if (!hasContent()) return;
      // Serialize saves so server-side draft replacement never races.
      while (saving.current) await saving.current;
      const run = (async () => {
        try {
          await api.saveDraft(current(), server);
          if (server) {
            lastServerSave.current = Date.now();
            setSavedAt(new Date());
          }
        } catch (e) {
          if (server) toast.warning("Draft saved on this PC only", errorMessage(e));
        }
      })();
      saving.current = run;
      await run;
      saving.current = null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [current, update],
  );

  // Autosave: locally every few seconds after changes, to the server at most every 30 s.
  useEffect(() => {
    const t = window.setInterval(() => {
      if (!dirty.current) return;
      dirty.current = false;
      const toServer = Date.now() - lastServerSave.current > SERVER_SAVE_MS;
      void saveDraft(toServer);
    }, LOCAL_SAVE_MS);
    return () => window.clearInterval(t);
  }, [saveDraft]);

  const markDirty = <T,>(fn: (v: T) => void) => (v: T) => {
    dirty.current = true;
    fn(v);
  };

  const send = async () => {
    const d = useCompose.getState().open!;
    const all = [...d.to, ...d.cc, ...d.bcc];
    if (!all.length) return toast.warning("Add at least one recipient");
    const invalid = all.filter((r) => !EMAIL_RE.test(r.email));
    if (invalid.length) return toast.error("Invalid address", invalid.map((r) => r.email).join(", "));
    const text = editor?.getText() ?? "";
    if (!d.subject.trim()) {
      const ok = await confirmDialog({ title: "Send without a subject?", confirmLabel: "Send anyway" });
      if (!ok) return;
    }
    if (mentionsAttachment(text) && !d.attachments.length) {
      const ok = await confirmDialog({
        title: "No attachment",
        message: "Your message mentions an attachment, but nothing is attached.",
        confirmLabel: "Send anyway",
      });
      if (!ok) return;
    }
    if (settings?.confirmSend) {
      const ok = await confirmDialog({ title: `Send to ${all.length} recipient${all.length === 1 ? "" : "s"}?`, confirmLabel: "Send" });
      if (!ok) return;
    }
    setSending(true);
    try {
      const res = await api.sendMessage(current());
      if (res.status === "accepted") {
        if (res.sentCopy === "failed") toast.warning("Sent, but not saved to Sent folder", res.sentCopyError ?? undefined);
        else toast.success("Message sent", "Accepted by the mail server for delivery.");
        if (d.mode === "draft" && d.replyToMessage) void api.deleteMessages([d.replyToMessage]).catch(() => undefined);
        close();
      } else if (res.status === "queued") {
        toast.info("Queued in Outbox", "It will be sent automatically when the connection returns.");
        close();
      } else if (res.status === "unknown") {
        useToasts.getState().push({
          kind: "warning",
          title: "Sending status unknown",
          detail: `${res.error ?? ""} Check your Sent folder before resending. The message is kept in the Outbox.`,
        }, 0);
        close();
      } else {
        toast.error("Message not sent", res.error ?? undefined);
      }
      void qc.invalidateQueries({ queryKey: ["outbox"] });
    } catch (e) {
      toast.error("Message not sent", errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  const discard = async () => {
    if (hasContent()) {
      const ok = await confirmDialog({ title: "Discard this draft?", message: "The draft will also be removed from the server Drafts folder.", confirmLabel: "Discard", danger: true });
      if (!ok) return;
    }
    const d = useCompose.getState().open;
    if (d?.draftId) void api.discardDraft(d.accountId, d.draftId).catch(() => undefined);
    close();
  };

  const closeKeep = async () => {
    if (hasContent()) {
      await saveDraft(true);
      toast.info("Draft saved");
    }
    close();
  };

  const attach = async () => {
    try {
      const files = await api.pickAttachments();
      if (!files.length) return;
      const dangerous = files.filter((f) => f.dangerous);
      if (dangerous.length) toast.warning("Some files may be blocked by recipients", dangerous.map((f) => f.name).join(", "));
      dirty.current = true;
      update({
        attachments: [
          ...useCompose.getState().open!.attachments,
          ...files.map((f) => ({ kind: "file" as const, token: f.token, name: f.name, size: f.size })),
        ],
      });
    } catch (e) {
      toast.error("Could not attach files", errorMessage(e));
    }
  };

  const insertSignature = (s: Signature | null) => {
    if (!editor) return;
    // Remove the current signature block(s), then add the chosen one at the end.
    const found: { pos: number; size: number }[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "signature") found.push({ pos, size: node.nodeSize });
    });
    let tr = editor.state.tr;
    for (const f of found.reverse()) tr = tr.delete(f.pos, f.pos + f.size);
    editor.view.dispatch(tr);
    if (s) editor.commands.insertContentAt(editor.state.doc.content.size, `<div data-signature="true">${s.html}</div>`);
  };

  const totalSize = draft.attachments.reduce((n, a) => n + a.size, 0);
  const fromAccount = accounts.find((a) => a.id === draft.accountId);

  if (minimized) {
    return (
      <button
        onClick={() => setMinimized(false)}
        className="fixed bottom-0 right-6 z-40 flex w-72 items-center gap-2 rounded-t-lg border border-b-0 border-border bg-raised px-3 py-2 text-left text-sm shadow-pop"
      >
        <span className="min-w-0 flex-1 truncate font-medium">{draft.subject || "New message"}</span>
        <Maximize2 size={14} className="text-muted" />
      </button>
    );
  }

  return (
    <div className={cn("fixed inset-0 z-40 flex items-end justify-end bg-black/10 p-4", maximized && "items-stretch justify-stretch")}>
      <div
        className={cn(
          "flex animate-pop-in flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-pop",
          maximized ? "h-full w-full" : "h-[min(760px,92vh)] w-[min(860px,94vw)] resize",
        )}
        role="dialog"
        aria-label="Compose email"
        onKeyDown={(e) => {
          if (e.ctrlKey && e.key === "Enter") {
            e.preventDefault();
            void send();
          } else if (e.key === "Escape" && !e.defaultPrevented) {
            e.preventDefault();
            void closeKeep();
          }
        }}
      >
        {/* Header */}
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-sidebar pl-4 pr-1">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">
            {{ new: "New message", reply: "Reply", replyAll: "Reply all", forward: "Forward", draft: "Draft" }[draft.mode]}
          </span>
          {savedAt && <span className="text-2xs text-subtle">Draft saved {savedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
          <IconButton size="sm" label="Minimize" onClick={() => setMinimized(true)}>
            <Minus size={14} />
          </IconButton>
          <IconButton size="sm" label={maximized ? "Restore" : "Maximize"} onClick={() => setMaximized(!maximized)}>
            {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </IconButton>
          <IconButton size="sm" label="Close (keeps draft)" onClick={() => void closeKeep()}>
            <X size={15} />
          </IconButton>
        </div>

        {/* Fields */}
        <div className="shrink-0">
          {accounts.length > 1 && (
            <div className="flex h-[38px] items-center gap-2 border-b border-border px-4">
              <span className="w-10 text-xs text-muted">From</span>
              <select
                value={draft.accountId}
                onChange={(e) => markDirty(update)({ accountId: e.target.value })}
                className="h-7 flex-1 bg-transparent text-sm outline-none"
                aria-label="From account"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName} &lt;{a.email}&gt;
                  </option>
                ))}
              </select>
            </div>
          )}
          <RecipientField
            label="To"
            value={draft.to}
            autoFocus={draft.mode === "new" || draft.mode === "forward"}
            onChange={markDirty((to) => update({ to }))}
            trailing={
              !showCc && (
                <button className="pt-1 text-xs text-muted hover:text-fg" onClick={() => setShowCc(true)}>
                  Cc/Bcc
                </button>
              )
            }
          />
          {showCc && (
            <>
              <RecipientField label="Cc" value={draft.cc} onChange={markDirty((cc) => update({ cc }))} />
              <RecipientField label="Bcc" value={draft.bcc} onChange={markDirty((bcc) => update({ bcc }))} />
            </>
          )}
          <div className="flex h-[38px] items-center gap-2 border-b border-border px-4">
            <span className="w-10 text-xs text-muted">Subject</span>
            <input
              value={draft.subject}
              onChange={(e) => markDirty(update)({ subject: e.target.value })}
              className="h-7 flex-1 bg-transparent text-sm font-medium outline-none"
              aria-label="Subject"
              autoFocus={draft.mode === "reply" || draft.mode === "replyAll" ? false : undefined}
            />
          </div>
        </div>

        <EditorToolbar
          editor={editor}
          extra={
            <MenuButton
              label="Signature"
              className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs text-muted hover:bg-hover hover:text-fg"
              items={[
                ...signatures.map((s) => ({ label: s.name, onSelect: () => insertSignature(s) })),
                { label: "No signature", onSelect: () => insertSignature(null) },
              ]}
            >
              Signature <ChevronDown size={12} />
            </MenuButton>
          }
        />

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" onClick={() => editor?.commands.focus()}>
          <MailEditor editor={editor} className="flex-none overflow-visible" />
          {draft.quoted && (
            <details className="mx-5 mb-4 rounded border border-border text-xs text-muted" onClick={(e) => e.stopPropagation()}>
              <summary className="cursor-pointer select-none px-3 py-1.5">Quoted message</summary>
              <div className="max-h-[300px] overflow-y-auto border-t border-border px-3 py-2">
                <EmailFrame title="Quoted message" html={draft.quoted} allowRemote={false} onLink={() => undefined} />
              </div>
            </details>
          )}
        </div>

        {draft.attachments.length > 0 && (
          <div className="flex shrink-0 flex-wrap gap-1.5 border-t border-border px-4 py-2">
            {draft.attachments.map((a, i) => (
              <span key={i} className="inline-flex max-w-[260px] items-center gap-2 rounded border border-border py-1 pl-1 pr-1.5 text-xs">
                <FileBadge name={a.name} size={22} />
                <span className="min-w-0 truncate">{a.name}</span>
                <span className="shrink-0 text-subtle">{formatBytes(a.size)}</span>
                <button
                  aria-label={`Remove ${a.name}`}
                  className="text-subtle hover:text-fg"
                  onClick={() => {
                    dirty.current = true;
                    update({ attachments: draft.attachments.filter((_, j) => j !== i) });
                  }}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            {totalSize > 20 * 1024 * 1024 && (
              <span className="flex items-center gap-1 text-2xs text-warning">
                <AlertTriangle size={12} /> {formatBytes(totalSize)} — some servers reject messages over 20–25 MB
              </span>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex h-12 shrink-0 items-center gap-2 border-t border-border px-3">
          <Button variant="primary" loading={sending} icon={<Send size={14} />} onClick={() => void send()} title="Send (Ctrl+Enter)">
            Send
          </Button>
          <IconButton label="Attach files" onClick={() => void attach()}>
            <Paperclip size={16} />
          </IconButton>
          <span className="text-2xs text-subtle">or drop files on the window</span>
          <div className="flex-1" />
          {fromAccount && accounts.length === 1 && <span className="text-2xs text-subtle">from {fromAccount.email}</span>}
          <IconButton label="Discard draft" onClick={() => void discard()}>
            <Trash2 size={16} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
