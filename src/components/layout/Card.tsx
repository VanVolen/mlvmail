import type { ReactNode } from "react";
import { cn } from "@/utils/cn";

/** Rounded content surface used for the main panes. */
export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cn("h-full min-h-0 overflow-hidden rounded-2xl border border-border/70 bg-surface shadow-[0_1px_3px_rgba(0,0,0,0.04)]", className)}>
      {children}
    </section>
  );
}
