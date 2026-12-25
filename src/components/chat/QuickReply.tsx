import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CornerUpLeft, Maximize2, Paperclip, PenLine, Send, Users, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { chatBodyOptions, keys, useSettings } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { EMPTY_DRAFT, useChatStore, type ChatDraft } from "@/stores/chat";
import { useCompose } from "@/stores/compose";
import { toast } from "@/stores/toast";
import { audience, canReplyAll, quickReplyRecipients } from "@/utils/chat";
import { cn } from "@/utils/cn";
import { displayName, EMAIL_RE, escapeHtml, formatBytes, prefixSubject } from "@/utils/format";
import { IconButton } from "@/components/common/Button";
import { confirmDialog } from "@/components/common/Dialog";
import { Spinner } from "@/components/common/Feedback";
import { FileBadge } from "@/components/attachments/AttachmentList";
import { mentionsAttachment, signatureBlock, signatureFor } from "@/components/composer/composeHelpers";
import type { Account, ChatMessage, ComposeRequest } from "@/types";

function textToHtml(text: string): string {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function htmlToPlain(html: string): string {
  const doc = new DOMParser().parseFromString(html.replace(/<\/p>|<br\s*\/?>/gi, "$&\n"), "text/html");
  return (doc.body.textContent ?? "").replace(/\n{2,}/g, "\n").trim();
}

/**
 * Message box under a chat. Answers the newest message unless another one is
 * picked, and always says who will receive it.
 */
export function QuickReply({
  peer,
  peerName,
  newest,
  accounts,
  accountId,
  onSent,
}: {
  peer: string;
  peerName: string | null;
  newest: ChatMessage | null;
  accounts: Account[];
  accountId: string | null;
  onSent: () => void;
}) {
  const draft = useChatStore((s) => s.drafts[peer]) ?? EMPTY_DRAFT;
  const setDraft = useChatStore((s) => s.setDraft);
  const { data: settings } = useSettings();
  const qc = useQueryClient();
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);

  const target = draft.target === undefined ? newest : draft.target;
  const account = accounts.find((a) => a.id === (target?.accountId ?? newest?.accountId ?? accountId)) ?? accounts[0];
  const own = account?.email ?? "";
  const allowAll = !!target && canReplyAll(target, peer, own);
  const all = draft.all && allowAll;

  // Reply-To is only in the full message; read it as soon as writing starts.
  const needsReplyTo = !!target && !target.outgoing;
  const composing = draft.text.trim() !== "" || draft.attachments.length > 0;
  const targetBody = useQuery({ ...chatBodyOptions(target?.id ?? -1), enabled: needsReplyTo && composing });
  const resolving = needsReplyTo && composing && targetBody.isLoading;
  const to = quickReplyRecipients(target, { peer, peerName, own, all, replyTo: targetBody.data?.replyTo });
  const everyone = [...to.to, ...to.cc];
  const hiddenFromThem = all && !!target && !target.outgoing && audience(target, peer, own).via === "hidden";

  const patch = (p: Partial<ChatDraft>) => setDraft(peer, p);

  useEffect(() => {
    if (draft.target !== undefined) input.current?.focus();
  }, [draft.target]);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft.text]);

  const subject = target ? prefixSubject("Re", target.subject) : draft.subject.trim();
  const references = target ? [...(target.referencesIds?.split(/\s+/).filter(Boolean) ?? []), ...(target.messageId ? [target.messageId] : [])].slice(-20) : [];

  const attach = async () => {
    try {
      const files = await api.pickAttachments();
      if (!files.length) return;
      const risky = files.filter((f) => f.dangerous);
      if (risky.length) toast.warning("Some files may be blocked by recipients", risky.map((f) => f.name).join(", "));
      const current = useChatStore.getState().drafts[peer] ?? EMPTY_DRAFT;
      patch({
        target: current.target === undefined ? newest : current.target,
        attachments: [...current.attachments, ...files.map((f) => ({ kind: "file" as const, token: f.token, name: f.name, size: f.size }))],
      });
    } catch (e) {
      toast.error("Could not attach files", errorMessage(e));
    }
  };

  /** Continue in the full composer (formatting, more recipients, Bcc). */
  const expand = async () => {
    if (!account) return;
    const sig = await signatureFor(account.id, target ? "reply" : "new");
    useCompose.getState().start({
      draftId: null,
      accountId: account.id,
      mode: target ? (all ? "replyAll" : "reply") : "new",
      to: to.to,
      cc: to.cc,
      bcc: [],
      subject,
      html: `${textToHtml(draft.text) || "<p></p>"}${signatureBlock(sig)}`,
      inReplyTo: target?.messageId ?? null,
      references,
      attachments: draft.attachments,
      replyToMessage: target && !target.outgoing ? target.id : null,
      quoted: "",
      signatureApplied: true,
    });
    useChatStore.getState().clearDraft(peer);
  };

  const send = async () => {
    if (!account || sending.current || resolving || !composing) return;
    sending.current = true;
    try {
      const text = draft.text.trim();
      const invalid = everyone.filter((r) => !EMAIL_RE.test(r.email));
      if (invalid.length) return void toast.error("Invalid address", invalid.map((r) => r.email).join(", "));
      if (!target && !subject && !(await confirmDialog({ title: "Send without a subject?", confirmLabel: "Send anyway" }))) return;
      if (
        mentionsAttachment(text) &&
        !draft.attachments.length &&
        !(await confirmDialog({ title: "No attachment", message: "Your message mentions an attachment, but nothing is attached.", confirmLabel: "Send anyway" }))
      )
        return;
      if (settings?.confirmSend && !(await confirmDialog({ title: `Send to ${everyone.map((r) => r.email).join(", ")}?`, confirmLabel: "Send" }))) return;

      const sig = await signatureFor(account.id, target ? "reply" : "new");
      const request: ComposeRequest = {
        accountId: account.id,
        draftId: null,
        to: to.to,
        cc: to.cc,
        bcc: [],
        subject,
        html: `${textToHtml(text)}${signatureBlock(sig)}`,
        text: sig ? `${text}\n\n-- \n${htmlToPlain(sig.html)}` : text,
        inReplyTo: target?.messageId ?? null,
        references,
        attachments: draft.attachments,
        replyToMessage: target && !target.outgoing ? target.id : null,
      };
      void deliver(request, text, draft);
    } catch (e) {
      toast.error("Message not sent", errorMessage(e));
    } finally {
      sending.current = false;
    }
  };

  const deliver = async (request: ComposeRequest, text: string, sent: ChatDraft) => {
    const store = useChatStore.getState();
    const key = crypto.randomUUID();
    store.addPending({
      key,
      accountId: request.accountId,
      recipients: [peer, ...[...request.to, ...request.cc].map((r) => r.email.toLowerCase())],
      subject: request.subject,
      text,
      attachments: request.attachments.length,
      createdAt: Math.floor(Date.now() / 1000),
      status: "sending",
      outboxId: null,
      messageId: null,
      note: null,
    });
    store.clearDraft(peer);
    onSent();
    try {
      const r = await api.sendMessage(request);
      store.updatePending(key, {
        status: r.status,
        outboxId: r.outboxId,
        messageId: r.messageId,
        note: r.error ?? (r.sentCopy === "failed" ? "Sent, but no copy could be saved to the Sent folder" : r.sentCopy === "skipped" ? "Sent. Saving copies is turned off for this account" : null),
      });
    } catch (e) {
      // Nothing was handed to the server: put the text back.
      store.removePending(key);
      const now = useChatStore.getState().drafts[peer];
      if (!now?.text.trim() && !now?.attachments.length) store.setDraft(peer, sent);
      toast.error("Message not sent", errorMessage(e));
    } finally {
      void qc.invalidateQueries({ queryKey: ["chats"] });
      void qc.invalidateQueries({ queryKey: keys.outbox });
    }
  };

  return (
    <div className="shrink-0 border-t border-border bg-surface px-4 pb-3 pt-2">
      <div className="mb-1.5 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        {target ? (
          <>
            <CornerUpLeft size={13} className="shrink-0" />
            <span className="min-w-0 max-w-[45%] truncate font-medium text-fg/80" title={subject}>
              {subject}
            </span>
          </>
        ) : (
          <input
            value={draft.subject}
            onChange={(e) => patch({ target: null, subject: e.target.value })}
            placeholder="Subject"
            aria-label="Subject"
            className="h-7 min-w-[180px] flex-1 rounded-md border border-border bg-surface px-2 text-[13px] font-medium text-fg placeholder:text-subtle focus:border-accent/40 focus:outline-none"
          />
        )}
        <span className="min-w-0 max-w-full truncate" title={everyone.map((r) => r.email).join(", ")}>
          to{" "}
          <b className="font-medium text-fg/80">
            {all ? everyone.map(displayName).join(", ") : `${to.to.map(displayName).join(", ")}${allowAll ? " only" : ""}`}
          </b>
          {to.to[0] && !all && to.to[0].email.toLowerCase() !== peer && <> ({to.to[0].email})</>}
          {accounts.length > 1 && account && <> · from {account.email}</>}
        </span>
        <span className="flex-1" />
        {allowAll && (
          <button
            aria-pressed={all}
            onClick={() => patch({ target, all: !all })}
            className={cn(
              "flex h-6 items-center gap-1 rounded-full border px-2 transition-colors",
              all ? "border-accent bg-accent font-medium text-white" : "border-border hover:border-subtle/60 hover:text-fg",
            )}
          >
            <Users size={12} /> Reply to all
          </button>
        )}
        {newest &&
          (target ? (
            <button className="flex h-6 items-center gap-1 rounded-full border border-border px-2 hover:border-subtle/60 hover:text-fg" onClick={() => patch({ target: null, all: false })}>
              <PenLine size={12} /> New subject
            </button>
          ) : null)}
        {newest && draft.target !== undefined && draft.target?.id !== newest.id && (
          <IconButton size="sm" label="Answer the newest message instead" onClick={() => patch({ target: undefined, all: false, subject: "" })}>
            <X size={13} />
          </IconButton>
        )}
      </div>
      {hiddenFromThem && <div className="mb-1.5 text-xs text-warning">You are not listed on that mail. Replying to all shows everyone that you received it.</div>}
      {draft.attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {draft.attachments.map((a, i) => (
            <span key={i} className="inline-flex max-w-[240px] items-center gap-2 rounded border border-border py-1 pl-1 pr-1.5 text-xs">
              <FileBadge name={a.name} size={20} />
              <span className="min-w-0 truncate">{a.name}</span>
              <span className="shrink-0 text-subtle">{formatBytes(a.size)}</span>
              <button aria-label={`Remove ${a.name}`} className="text-subtle hover:text-fg" onClick={() => patch({ attachments: draft.attachments.filter((_, j) => j !== i) })}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-end gap-1 rounded-2xl border border-border bg-bg/60 py-1 pl-1.5 pr-1 focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/10">
        <IconButton label="Attach files" className="mb-0.5" onClick={() => void attach()}>
          <Paperclip size={17} />
        </IconButton>
        <textarea
          ref={input}
          rows={1}
          value={draft.text}
          onChange={(e) =>
            // Fix what is being answered once writing starts, so mail arriving meanwhile cannot change it.
            patch(draft.target === undefined && e.target.value ? { text: e.target.value, target: newest } : { text: e.target.value })
          }
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Write a message…"
          aria-label={`Message to ${peerName ?? peer}`}
          className="max-h-[200px] min-h-[36px] flex-1 resize-none bg-transparent px-1 py-2 text-[14px] leading-5 outline-none placeholder:text-subtle"
        />
        <IconButton label="Open in the full editor" className="mb-0.5" onClick={() => void expand()}>
          <Maximize2 size={15} />
        </IconButton>
        <button
          aria-label="Send (Enter)"
          title="Send (Enter). Shift+Enter starts a new line."
          disabled={!composing || resolving}
          onClick={() => void send()}
          className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-colors hover:bg-accent-hover disabled:bg-hover disabled:text-subtle"
        >
          {resolving ? <Spinner size={14} /> : <Send size={15} />}
        </button>
      </div>
    </div>
  );
}
