import type { ChatMessage, EmailAddress, MessageSummary, Recipient } from "@/types";
import { parseAddresses } from "./format";

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

function without(list: EmailAddress[], ...emails: string[]): EmailAddress[] {
  const seen: string[] = [...emails];
  return list.filter((a) => {
    if (seen.some((e) => same(e, a.email))) return false;
    seen.push(a.email);
    return true;
  });
}

export interface Audience {
  /** Other people on the same message, besides us and the person in the chat. */
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  /** How the person got our message, or how we got theirs. "hidden" = address not listed. */
  via: "to" | "cc" | "bcc" | "hidden";
}

/** Who else got a message, seen from the chat with `peer`. `own` is our address in that account. */
export function audience(m: ChatMessage, peer: string, own: string): Audience {
  const to = parseAddresses(m.toJson);
  const cc = parseAddresses(m.ccJson);
  const bcc = parseAddresses(m.bccJson ?? "[]");
  const them = m.outgoing ? peer : own;
  const has = (l: EmailAddress[]) => l.some((a) => same(a.email, them));
  return {
    to: without(to, peer, own),
    cc: without(cc, peer, own, ...to.map((a) => a.email)),
    bcc: without(bcc, peer, own),
    via: has(to) ? "to" : has(cc) ? "cc" : has(bcc) ? "bcc" : "hidden",
  };
}

/**
 * Recipients of a quick reply. Without `all` only the person in the chat gets
 * it. Bcc recipients are never carried over: that would reveal them.
 */
export function quickReplyRecipients(
  target: ChatMessage | null,
  opts: { peer: string; peerName: string | null; own: string; all: boolean; replyTo?: EmailAddress[] },
): { to: Recipient[]; cc: Recipient[] } {
  const peer: Recipient = { name: opts.peerName, email: opts.peer };
  if (!target) return { to: [peer], cc: [] };
  const direct = !target.outgoing && opts.replyTo?.length ? opts.replyTo : [peer];
  if (!opts.all) return { to: direct, cc: [] };
  const own = same(opts.peer, opts.own) ? [] : [opts.own];
  const theirs = parseAddresses(target.toJson);
  const to = without(target.outgoing ? theirs : [...direct, ...theirs], ...own);
  const cc = without(parseAddresses(target.ccJson), ...own, ...to.map((a) => a.email));
  return { to, cc };
}

/** Whether "everyone" means more people than the person in the chat. */
export function canReplyAll(m: ChatMessage, peer: string, own: string): boolean {
  const a = audience(m, peer, own);
  // They got our mail as Bcc: answering everyone would drop or expose them.
  if (m.outgoing && (a.via === "bcc" || a.via === "hidden")) return false;
  return a.to.length + a.cc.length > 0;
}

/** Subject without reply/forward prefixes, for telling topics apart. */
export function topic(subject: string): string {
  return subject.replace(/^\s*((re|fw|fwd|aw|wg|odg|sv)\s*(\[\d+\])?\s*:\s*)+/i, "").trim();
}

/** The chat a message belongs to: its sender, or the first person we sent it to. */
export function peerOf(m: MessageSummary, own: string, inSent: boolean): string {
  if (!inSent && !same(m.fromEmail, own)) return (m.fromEmail ?? "").toLowerCase();
  const all = [...parseAddresses(m.toJson), ...parseAddresses(m.ccJson)];
  return (all.find((a) => !same(a.email, own))?.email ?? own).toLowerCase();
}

export function formatDay(unix: number, locale?: string): string {
  const d = new Date(unix * 1000);
  const now = new Date();
  const days = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
