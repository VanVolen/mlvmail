import { useCallback, useRef } from "react";
import { cn } from "@/utils/cn";

/** Vertical drag handle between panes. Keyboard: arrow keys resize by 16px. */
export function ResizeHandle({
  width,
  min,
  max,
  onChange,
  onCommit,
  label,
}: {
  width: number;
  min: number;
  max: number;
  onChange: (w: number) => void;
  onCommit: (w: number) => void;
  label: string;
}) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const latest = useRef(width);
  latest.current = width;

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      start.current = { x: e.clientX, w: width };
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      document.body.style.cursor = "col-resize";
    },
    [width],
  );

  const onPointerMove = (e: React.PointerEvent) => {
    if (!start.current) return;
    const w = Math.max(min, Math.min(max, start.current.w + e.clientX - start.current.x));
    onChange(w);
  };

  const onPointerUp = () => {
    if (!start.current) return;
    start.current = null;
    document.body.style.cursor = "";
    onCommit(latest.current);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const w = Math.max(min, Math.min(max, width + (e.key === "ArrowLeft" ? -16 : 16)));
          onChange(w);
          onCommit(w);
        }
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      className={cn(
        "group relative z-10 w-3 shrink-0 cursor-col-resize",
        "after:absolute after:inset-y-6 after:left-[5px] after:w-0.5 after:rounded-full after:bg-transparent after:transition-colors",
        "hover:after:bg-accent/40 focus-visible:after:bg-accent",
      )}
    />
  );
}
