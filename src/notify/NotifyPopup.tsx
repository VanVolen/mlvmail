import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Mail, X } from "lucide-react";
import { useEffect, useState } from "react";

interface PopupItem {
  id: number;
  title: string;
  subject: string;
  body: string | null;
  createdAt: number;
}

const MAX_VISIBLE = 4;

function timeLabel(unix: number): string {
  return new Date(unix * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * New-mail popup shown in its own always-on-top window. Cards stay until
 * closed with ✕ (or "Dismiss all"); clicking a card opens the message.
 */
export function NotifyPopup() {
  const [items, setItems] = useState<PopupItem[]>([]);

  useEffect(() => {
    const resync = () => void invoke<PopupItem[]>("list_popups").then(setItems).catch(() => {});
    resync();
    const un = listen<PopupItem[]>("popups-changed", (e) => setItems(e.payload));
    // Re-read the queue whenever the window is shown or resized, so the cards
    // can never drift from what the app actually has queued.
    window.addEventListener("focus", resync);
    window.addEventListener("resize", resync);
    document.addEventListener("visibilitychange", resync);
    return () => {
      void un.then((f) => f());
      window.removeEventListener("focus", resync);
      window.removeEventListener("resize", resync);
      document.removeEventListener("visibilitychange", resync);
    };
  }, []);

  // Remove cards immediately on click; the app confirms with "popups-changed".
  const dismiss = (id: number) => {
    setItems((list) => list.filter((i) => i.id !== id));
    void invoke("dismiss_popup", { id });
  };
  const dismissAll = () => {
    setItems([]);
    void invoke("dismiss_all_popups");
  };
  const open = (id: number) => {
    setItems((list) => list.filter((i) => i.id !== id));
    void invoke("open_popup", { id });
  };
  const visible = items.slice(0, MAX_VISIBLE);
  const hidden = items.length - visible.length;

  return (
    <div className="flex h-screen select-none flex-col justify-end gap-2 p-2 font-sans">
      {items.length > 1 && (
        <div className="flex items-center justify-between rounded-md bg-[#7E1F29] px-3 py-1 text-xs text-white shadow-lg">
          <span>
            {items.length} new messages{hidden > 0 ? ` (${hidden} more not shown)` : ""}
          </span>
          <button className="font-semibold hover:underline" onClick={dismissAll}>
            Dismiss all
          </button>
        </div>
      )}
      {visible.map((item) => (
        <div
          key={item.id}
          role="alert"
          onClick={() => open(item.id)}
          className="relative flex h-[110px] shrink-0 cursor-pointer animate-pop-in gap-3 overflow-hidden rounded-lg border border-white/15 bg-[#B3202E] px-4 py-3 text-white shadow-[0_8px_24px_rgba(0,0,0,0.35)] transition-colors hover:bg-[#A11B28]"
          title="Click to open this message"
        >
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15">
            <Mail size={16} />
          </div>
          <div className="min-w-0 flex-1 pr-6">
            <div className="flex items-baseline gap-2">
              <span className="text-[10px] font-bold uppercase tracking-widest text-white/80">MLV Mail</span>
              <span className="text-[10px] text-white/70">{timeLabel(item.createdAt)}</span>
            </div>
            <div className="truncate text-[13px] font-semibold leading-snug">{item.title}</div>
            <div className="truncate text-[13px] leading-snug">{item.subject}</div>
            {item.body && <div className="mt-0.5 line-clamp-2 whitespace-pre-line text-xs leading-snug text-white/85">{item.body}</div>}
          </div>
          <button
            aria-label="Close notification"
            title="Close"
            onClick={(e) => {
              e.stopPropagation();
              dismiss(item.id);
            }}
            className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded text-white/90 hover:bg-white/20 hover:text-white"
          >
            <X size={15} strokeWidth={2.5} />
          </button>
        </div>
      ))}
    </div>
  );
}
