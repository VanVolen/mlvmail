// In-app transient feedback (operation results). New-mail alerts use native
// Windows notifications from the Rust backend, not these toasts.
import { create } from "zustand";

export interface Toast {
  id: number;
  kind: "info" | "success" | "error" | "warning";
  title: string;
  detail?: string;
  action?: { label: string; run: () => void };
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, "id">, timeoutMs?: number) => void;
  dismiss: (id: number) => void;
}

let next = 1;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (t, timeoutMs) => {
    const id = next++;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }));
    const ms = timeoutMs ?? (t.kind === "error" ? 8000 : 4000);
    if (ms > 0) window.setTimeout(() => get().dismiss(id), ms);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  info: (title: string, detail?: string) => useToasts.getState().push({ kind: "info", title, detail }),
  success: (title: string, detail?: string) => useToasts.getState().push({ kind: "success", title, detail }),
  warning: (title: string, detail?: string) => useToasts.getState().push({ kind: "warning", title, detail }),
  error: (title: string, detail?: string) => useToasts.getState().push({ kind: "error", title, detail }),
};
