import { Check } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/utils/cn";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  shortcut?: string;
  separator?: boolean;
  children?: MenuItem[];
}

/** Floating menu anchored at a point (context menu) or below an element. */
export function FloatingMenu({
  items,
  x,
  y,
  onClose,
}: {
  items: MenuItem[];
  x: number;
  y: number;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [active, setActive] = useState(-1);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(x, window.innerWidth - r.width - 8)),
      y: Math.max(4, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const selectable = items.filter((i) => !i.separator && !i.disabled);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((a) => (a + 1) % selectable.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((a) => (a <= 0 ? selectable.length - 1 : a - 1));
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault();
        selectable[active]?.onSelect?.();
        onClose();
      }
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onClose);
    };
  }, [items, onClose, active]);

  let selectableIndex = -1;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      className="fixed z-[90] min-w-[200px] max-w-[320px] animate-pop-in overflow-y-auto rounded-lg border border-border bg-raised p-1 shadow-pop"
      style={{ left: pos.x, top: pos.y, maxHeight: "70vh" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) => {
        if (item.separator) return <div key={`sep-${i}`} className="my-1 h-px bg-border" />;
        if (!item.disabled) selectableIndex++;
        const isActive = !item.disabled && selectableIndex === active;
        return (
          <button
            key={`${item.label}-${i}`}
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              item.onSelect?.();
              onClose();
            }}
            className={cn(
              "flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left text-sm transition-colors",
              "hover:bg-hover disabled:opacity-40",
              isActive && "bg-hover",
              item.danger && "text-danger",
            )}
          >
            <span className="flex w-4 justify-center text-muted">{item.checked ? <Check size={14} /> : item.icon}</span>
            <span className="flex-1 truncate">{item.label}</span>
            {item.shortcut && <span className="text-2xs text-subtle">{item.shortcut}</span>}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}

/** Button that opens a dropdown menu below it. */
export function MenuButton({ items, children, className, label }: { items: MenuItem[]; children: ReactNode; className?: string; label: string }) {
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        className={className}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setOpen(open ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        {children}
      </button>
      {open && <FloatingMenu items={items} x={open.x} y={open.y} onClose={() => setOpen(null)} />}
    </>
  );
}

export function useContextMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const open = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };
  const element = menu ? <FloatingMenu items={menu.items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} /> : null;
  return { open, element };
}
