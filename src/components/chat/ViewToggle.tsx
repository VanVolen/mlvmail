import { List, MessagesSquare } from "lucide-react";
import { useChatMode } from "@/hooks/useChatMode";
import { cn } from "@/utils/cn";

const OPTIONS = [
  { id: "classic", label: "Classic view: list of messages", icon: List },
  { id: "chat", label: "Chat view: grouped by person", icon: MessagesSquare },
] as const;

/** Switches the Inbox between the message list and chats. */
export function ViewToggle() {
  const { available, mode, setMode } = useChatMode();
  if (!available) return null;
  return (
    <div role="radiogroup" aria-label="Mail view" className="mr-1 flex shrink-0 rounded-lg bg-hover p-0.5">
      {OPTIONS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          role="radio"
          aria-checked={mode === id}
          aria-label={label}
          title={label}
          onClick={() => setMode(id)}
          className={cn(
            "flex h-7 w-8 items-center justify-center rounded-md transition-colors",
            mode === id ? "bg-surface text-accent shadow-panel" : "text-muted hover:text-fg",
          )}
        >
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}
