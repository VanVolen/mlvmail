import type { EmailAddress, MessageSummary } from "@/types";

export function parseAddresses(json: string): EmailAddress[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as EmailAddress[]) : [];
  } catch {
    return [];
  }
}

export function displayName(a: EmailAddress | null | undefined): string {
  if (!a) return "";
  return a.name?.trim() || a.email;
}

export function senderName(m: Pick<MessageSummary, "fromName" | "fromEmail">): string {
  return m.fromName?.trim() || m.fromEmail || "(unknown sender)";
}

export function formatAddress(a: EmailAddress): string {
  return a.name ? `${a.name} <${a.email}>` : a.email;
}

export function initials(name: string): string {
  const clean = name.replace(/[<>"']/g, "").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s@._-]+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? (parts[1]?.[0] ?? "") : "";
  return (first + second).toUpperCase();
}

/** Deterministic, muted avatar color from a string. */
export function avatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const hues = [8, 28, 200, 215, 160, 265, 340, 185, 45, 230];
  const hue = hues[h % hues.length] ?? 210;
  return `hsl(${hue} 32% 46%)`;
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Compact list timestamp: time today, weekday this week, date otherwise. */
export function formatListDate(unix: number, locale?: string): string {
  const d = new Date(unix * 1000);
  const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return "Yesterday";
  const diffDays = (now.getTime() - d.getTime()) / 86_400_000;
  if (diffDays < 7) return d.toLocaleDateString(locale, { weekday: "short" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(locale, { day: "numeric", month: "short" });
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
}

export function formatFullDate(unix: number | null | undefined, locale?: string): string {
  if (!unix) return "";
  return new Date(unix * 1000).toLocaleString(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function relativeTime(unix: number | null | undefined): string {
  if (!unix) return "never";
  const s = Math.round(Date.now() / 1000 - unix);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Normalizes a reply subject: "Re: Re: X" -> "Re: X". */
export function prefixSubject(prefix: "Re" | "Fwd", subject: string): string {
  const stripped = subject.replace(/^\s*((re|fw|fwd|aw|wg|odg|sv)\s*(\[\d+\])?\s*:\s*)+/i, "").trim();
  return `${prefix}: ${stripped}`;
}

export const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

/** Parses user-typed recipients ("Name <a@b.c>, d@e.f"). */
export function parseRecipientText(text: string): EmailAddress[] {
  const out: EmailAddress[] = [];
  for (const raw of text.split(/[,;\n]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = part.match(/^(.*?)<([^>]+)>$/);
    if (m) {
      const name = (m[1] ?? "").trim().replace(/^"|"$/g, "");
      out.push({ name: name || null, email: (m[2] ?? "").trim() });
    } else {
      out.push({ name: null, email: part });
    }
  }
  return out;
}
