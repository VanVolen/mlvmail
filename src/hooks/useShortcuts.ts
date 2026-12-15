import { useEffect, useRef } from "react";

export type ShortcutAction =
  | "compose"
  | "reply"
  | "replyAll"
  | "forward"
  | "search"
  | "advancedSearch"
  | "delete"
  | "settings"
  | "toggleRead"
  | "toggleFlag"
  | "nextMessage"
  | "prevMessage"
  | "escape"
  | "refresh";

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  compose: "Ctrl+N",
  reply: "Ctrl+R",
  replyAll: "Ctrl+Shift+R",
  forward: "Ctrl+L",
  search: "Ctrl+F",
  advancedSearch: "Ctrl+Shift+F",
  delete: "Delete",
  settings: "Ctrl+,",
  toggleRead: "Ctrl+Q",
  toggleFlag: "Ctrl+Shift+G",
  nextMessage: "ArrowDown",
  prevMessage: "ArrowUp",
  escape: "Escape",
  refresh: "F5",
};

export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  compose: "New email",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
  search: "Search",
  advancedSearch: "Advanced search",
  delete: "Move to Trash",
  settings: "Settings",
  toggleRead: "Mark read / unread",
  toggleFlag: "Flag / unflag",
  nextMessage: "Next message",
  prevMessage: "Previous message",
  escape: "Close dialog / composer",
  refresh: "Check mail now",
};

export function eventToCombo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  let key = e.key;
  if (key === " ") key = "Space";
  if (key.length === 1) key = key.toUpperCase();
  if (!["Control", "Shift", "Alt", "Meta"].includes(key)) parts.push(key);
  return parts.join("+");
}

function isTextTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
}

/**
 * Global shortcuts. Plain-key shortcuts (Delete, arrows) are ignored while
 * typing so they never interfere with text editing.
 */
export function useShortcuts(
  handlers: Partial<Record<ShortcutAction, () => void>>,
  overrides: Record<string, string> | undefined,
  enabled = true,
) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    if (!enabled) return;
    const map = { ...DEFAULT_SHORTCUTS, ...(overrides ?? {}) } as Record<ShortcutAction, string>;
    const onKey = (e: KeyboardEvent) => {
      const combo = eventToCombo(e);
      const typing = isTextTarget(e.target);
      for (const [action, binding] of Object.entries(map) as [ShortcutAction, string][]) {
        if (binding.toLowerCase() !== combo.toLowerCase()) continue;
        const hasModifier = combo.includes("Ctrl") || combo.includes("Alt");
        if (typing && !hasModifier && action !== "escape") return;
        if (typing && (action === "search" || action === "toggleRead")) return;
        const fn = ref.current[action];
        if (fn) {
          e.preventDefault();
          fn();
        }
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overrides, enabled]);
}
