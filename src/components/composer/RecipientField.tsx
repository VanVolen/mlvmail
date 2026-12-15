import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/services/api";
import { cn } from "@/utils/cn";
import { EMAIL_RE, parseRecipientText } from "@/utils/format";
import type { AddressSuggestion, Recipient } from "@/types";

/** Chip-based recipient input with contact/history autocomplete. */
export function RecipientField({
  label,
  value,
  onChange,
  autoFocus,
  trailing,
}: {
  label: string;
  value: Recipient[];
  onChange: (v: Recipient[]) => void;
  autoFocus?: boolean;
  trailing?: React.ReactNode;
}) {
  const [text, setText] = useState("");
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      void api.suggestAddresses(q).then((s) => {
        if (!cancelled) {
          setSuggestions(s.filter((x) => !value.some((v) => v.email.toLowerCase() === x.email.toLowerCase())));
          setActive(0);
        }
      });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [text, value]);

  const commit = (raw: string) => {
    const parsed = parseRecipientText(raw);
    if (!parsed.length) return;
    const existing = new Set(value.map((v) => v.email.toLowerCase()));
    onChange([...value, ...parsed.filter((p) => !existing.has(p.email.toLowerCase()))]);
    setText("");
    setSuggestions([]);
  };

  const pick = (s: AddressSuggestion) => {
    onChange([...value, { name: s.name, email: s.email }]);
    setText("");
    setSuggestions([]);
    inputRef.current?.focus();
  };

  return (
    <div className="relative flex min-h-[38px] items-start gap-2 border-b border-border px-4 py-1.5">
      <span className="w-10 shrink-0 pt-[5px] text-xs text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1" onClick={() => inputRef.current?.focus()}>
        {value.map((r, i) => {
          const valid = EMAIL_RE.test(r.email);
          return (
            <span
              key={`${r.email}-${i}`}
              title={r.email}
              className={cn(
                "inline-flex max-w-[260px] items-center gap-1 rounded bg-hover py-0.5 pl-2 pr-1 text-xs",
                !valid && "bg-danger/10 text-danger",
              )}
            >
              <span className="truncate">{r.name || r.email}</span>
              <button
                type="button"
                aria-label={`Remove ${r.email}`}
                className="rounded text-muted hover:text-fg"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(value.filter((_, j) => j !== i));
                }}
              >
                <X size={12} />
              </button>
            </span>
          );
        })}
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          value={text}
          aria-label={label}
          onChange={(e) => {
            const v = e.target.value;
            if (/[,;]$/.test(v)) commit(v.slice(0, -1));
            else setText(v);
          }}
          onPaste={(e) => {
            const t = e.clipboardData.getData("text");
            if (/[,;\n]/.test(t)) {
              e.preventDefault();
              commit(t);
            }
          }}
          onKeyDown={(e) => {
            if (suggestions.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              setActive((a) => (a + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
            } else if ((e.key === "Enter" || e.key === "Tab") && suggestions[active] && text.trim()) {
              e.preventDefault();
              pick(suggestions[active]);
            } else if ((e.key === "Enter" || e.key === "Tab") && text.trim()) {
              if (e.key === "Enter") e.preventDefault();
              commit(text);
            } else if (e.key === "Backspace" && !text && value.length) {
              onChange(value.slice(0, -1));
            } else if (e.key === "Escape" && suggestions.length) {
              e.stopPropagation();
              setSuggestions([]);
            }
          }}
          onBlur={() => window.setTimeout(() => text.trim() && commit(text), 150)}
          className="h-6 min-w-[120px] flex-1 bg-transparent text-sm outline-none"
        />
      </div>
      {trailing}
      {suggestions.length > 0 && (
        <div className="absolute left-16 top-full z-30 mt-0.5 w-[360px] animate-pop-in overflow-hidden rounded-lg border border-border bg-raised p-1 shadow-pop">
          {suggestions.map((s, i) => (
            <button
              key={s.email}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
              className={cn("flex w-full flex-col rounded px-2 py-1.5 text-left", i === active ? "bg-hover" : "hover:bg-hover")}
            >
              <span className="truncate text-sm">{s.name || s.email}</span>
              {s.name && <span className="truncate text-2xs text-muted">{s.email}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
