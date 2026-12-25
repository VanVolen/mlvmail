import { api } from "@/services/api";
import { useCompose, type ComposerDraft } from "@/stores/compose";
import { useUi } from "@/stores/ui";
import { escapeHtml, formatAddress, formatFullDate, prefixSubject } from "@/utils/format";
import type { Account, ComposeRequest, EmailAddress, MessageDetail, Recipient, Signature } from "@/types";

export async function pickAccount(preferred?: string | null): Promise<Account | null> {
  const accounts = await api.listAccounts();
  if (!accounts.length) return null;
  const view = useUi.getState().view;
  const id = preferred ?? (view.kind === "folder" ? view.accountId : null);
  return accounts.find((a) => a.id === id) ?? accounts[0] ?? null;
}

export async function signatureFor(accountId: string, kind: "new" | "reply"): Promise<Signature | null> {
  const list = await api.listSignatures(accountId);
  return list.find((s) => (kind === "new" ? s.isDefaultNew : s.isDefaultReply)) ?? null;
}

export function signatureBlock(sig: Signature | null): string {
  return sig ? `<p></p><div data-signature="true">${sig.html}</div>` : "";
}

function quoteHeader(detail: MessageDetail): string {
  const from = detail.parsed.from[0];
  const who = from ? escapeHtml(from.name ? `${from.name} <${from.email}>` : from.email) : "the sender";
  return `<p>On ${escapeHtml(formatFullDate(detail.parsed.date ?? detail.summary.date))}, ${who} wrote:</p>`;
}

function bodyHtml(detail: MessageDetail): string {
  if (detail.parsed.html) return detail.parsed.html;
  const text = detail.parsed.text ?? "";
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

const toRecipient = (a: EmailAddress): Recipient => ({ name: a.name, email: a.email });

/** The text talks about an attachment (English / Montenegrin). */
export const mentionsAttachment = (text: string) => /attach|prilo[gž]|priklju/i.test(text);

export function dedupe(list: Recipient[], exclude: string[]): Recipient[] {
  const seen = new Set(exclude.map((e) => e.toLowerCase()));
  return list.filter((r) => {
    const k = r.email.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const base = (accountId: string): Omit<ComposerDraft, "key" | "mode"> => ({
  draftId: null,
  accountId,
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  html: "",
  inReplyTo: null,
  references: [],
  attachments: [],
  replyToMessage: null,
  quoted: "",
  signatureApplied: true,
});

export async function openNewComposer(opts: { accountId?: string | null; to?: Recipient[] } = {}) {
  const account = await pickAccount(opts.accountId);
  if (!account) {
    useUi.getState().openWizard();
    return;
  }
  const sig = await signatureFor(account.id, "new");
  useCompose.getState().start({
    ...base(account.id),
    mode: "new",
    to: opts.to ?? [],
    html: `<p></p>${signatureBlock(sig)}`,
  });
}

export async function openReply(detail: MessageDetail, all: boolean) {
  const own = detail.accountEmail.toLowerCase();
  const p = detail.parsed;
  const primary = (p.replyTo.length ? p.replyTo : p.from).map(toRecipient);
  let to = primary;
  let cc: Recipient[] = [];
  // Replying to our own sent message: reply to its recipients instead.
  if (primary.every((r) => r.email.toLowerCase() === own) && p.to.length) to = p.to.map(toRecipient);
  if (all) {
    to = dedupe([...to, ...p.to.map(toRecipient)], [own]);
    cc = dedupe(p.cc.map(toRecipient), [own, ...to.map((r) => r.email)]);
  }
  const sig = await signatureFor(detail.summary.accountId, "reply");
  const refs = [...p.references];
  if (p.messageId && !refs.includes(p.messageId)) refs.push(p.messageId);
  useCompose.getState().start({
    ...base(detail.summary.accountId),
    mode: all ? "replyAll" : "reply",
    to,
    cc,
    subject: prefixSubject("Re", p.subject),
    html: `<p></p>${signatureBlock(sig)}`,
    quoted: `${quoteHeader(detail)}<blockquote>${bodyHtml(detail)}</blockquote>`,
    inReplyTo: p.messageId,
    references: refs.slice(-20),
    replyToMessage: detail.summary.id,
  });
}

export async function openForward(detail: MessageDetail) {
  const p = detail.parsed;
  const sig = await signatureFor(detail.summary.accountId, "new");
  const header = [
    "<p>---------- Forwarded message ----------</p>",
    `<p>From: ${escapeHtml(p.from.map(formatAddress).join(", "))}<br>`,
    `Date: ${escapeHtml(formatFullDate(p.date ?? detail.summary.date))}<br>`,
    `Subject: ${escapeHtml(p.subject)}<br>`,
    `To: ${escapeHtml(p.to.map(formatAddress).join(", "))}</p>`,
  ].join("");
  useCompose.getState().start({
    ...base(detail.summary.accountId),
    mode: "forward",
    subject: prefixSubject("Fwd", p.subject),
    html: `<p></p>${signatureBlock(sig)}`,
    quoted: `${header}${bodyHtml(detail)}`,
    attachments: p.attachments
      .filter((a) => !a.inline)
      .map((a) => ({ kind: "forwarded" as const, messageId: detail.summary.id, index: a.index, name: a.filename, size: a.size })),
  });
}

/** Continue editing a message from the Drafts folder. */
export async function openDraft(detail: MessageDetail) {
  const p = detail.parsed;
  const draftHeader = p.headers.find(([k]) => k.toLowerCase() === "x-mlv-draft-id")?.[1]?.trim() ?? null;
  useCompose.getState().start({
    ...base(detail.summary.accountId),
    mode: "draft",
    draftId: draftHeader,
    to: p.to.map(toRecipient),
    cc: p.cc.map(toRecipient),
    bcc: p.bcc.map(toRecipient),
    subject: p.subject,
    html: bodyHtml(detail),
    inReplyTo: p.inReplyTo,
    references: p.references,
    attachments: p.attachments
      .filter((a) => !a.inline)
      .map((a) => ({ kind: "forwarded" as const, messageId: detail.summary.id, index: a.index, name: a.filename, size: a.size })),
    replyToMessage: draftHeader ? null : detail.summary.id,
  });
}

export function toRequest(d: ComposerDraft, html: string, text: string): ComposeRequest {
  const fullHtml = d.quoted ? `${html}<br>${d.quoted}` : html;
  return {
    accountId: d.accountId,
    draftId: d.draftId,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    html: fullHtml,
    text,
    inReplyTo: d.inReplyTo,
    references: d.references,
    attachments: d.attachments,
    replyToMessage: d.mode === "reply" || d.mode === "replyAll" ? d.replyToMessage : null,
  };
}
