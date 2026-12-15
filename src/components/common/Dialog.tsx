import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { create } from "zustand";
import { cn } from "@/utils/cn";
import { Button } from "./Button";

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  className,
  dismissable = true,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  dismissable?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      const el = ref.current?.querySelector<HTMLElement>("[data-autofocus], input, select, textarea, button");
      el?.focus();
    }, 20);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissable) {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && ref.current) {
        const items = ref.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (!items.length) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [open, onClose, dismissable]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-black/30 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && dismissable) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        className={cn(
          "flex max-h-full w-full max-w-md animate-pop-in flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-pop",
          className,
        )}
      >
        {(title || dismissable) && (
          <div className="flex items-start justify-between gap-4 px-5 pb-2 pt-4">
            <div>
              {title && <h2 className="font-display text-base font-semibold">{title}</h2>}
              {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
            </div>
            {dismissable && (
              <button onClick={onClose} className="rounded p-1 text-subtle hover:bg-hover hover:text-fg" aria-label="Close">
                <X size={16} />
              </button>
            )}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- promise-based confirm ----------

interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface ConfirmState {
  current: (ConfirmOptions & { resolve: (v: boolean) => void }) | null;
  ask: (o: ConfirmOptions) => Promise<boolean>;
}

const useConfirmStore = create<ConfirmState>((set) => ({
  current: null,
  ask: (o) => new Promise<boolean>((resolve) => set({ current: { ...o, resolve } })),
}));

export const confirmDialog = (o: ConfirmOptions) => useConfirmStore.getState().ask(o);

export function ConfirmHost() {
  const current = useConfirmStore((s) => s.current);
  const close = (v: boolean) => {
    current?.resolve(v);
    useConfirmStore.setState({ current: null });
  };
  return (
    <Dialog
      open={!!current}
      onClose={() => close(false)}
      title={current?.title}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(false)}>
            {current?.cancelLabel ?? "Cancel"}
          </Button>
          <Button variant={current?.danger ? "danger" : "primary"} onClick={() => close(true)} data-autofocus>
            {current?.confirmLabel ?? "OK"}
          </Button>
        </>
      }
    >
      {current?.message && <div className="pb-2 text-sm text-muted">{current.message}</div>}
    </Dialog>
  );
}
