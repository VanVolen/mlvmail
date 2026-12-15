import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/utils/cn";
import { MlvLogo } from "./MlvLogo";

const HOLD_MS = 950;
const FADE_MS = 280;
/** If the window was covered but never actually went away, uncover it. */
const COVER_TIMEOUT_MS = 1500;

type Phase = "show" | "fade" | "hidden" | "cover";

let coverNow: (() => void) | null = null;

/**
 * Draws the splash cover and resolves once it has been painted, so the
 * caller can then minimize/hide the window. Windows keeps that last frame
 * and shows it on restore, which is why the cover must come first.
 */
export function armSplashCover(): Promise<void> {
  coverNow?.();
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/**
 * Animated logo shown when MLV Mail starts and when its window comes back
 * from the tray or from being minimized.
 *
 * Restore flow: before the window is hidden ("window-will-hide" from Rust,
 * or armSplashCover() from our own minimize button) the splash is drawn as
 * a static cover. When the window becomes visible again, the animation plays
 * on top of that cover and fades into the app — no flash of the inbox. If
 * the window disappeared without warning (e.g. Win+D), nothing is replayed.
 */
export function Splash() {
  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [phase, setPhase] = useState<Phase>(reduced ? "hidden" : "show");
  const [run, setRun] = useState(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const coverTimer = useRef<number | null>(null);

  // Animate → hold → fade out.
  useEffect(() => {
    if (phase === "show") {
      const t = window.setTimeout(() => setPhase("fade"), HOLD_MS);
      return () => window.clearTimeout(t);
    }
    if (phase === "fade") {
      const t = window.setTimeout(() => setPhase("hidden"), FADE_MS);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [phase, run]);

  useEffect(() => {
    if (reduced) return;
    const play = () => {
      if (coverTimer.current) window.clearTimeout(coverTimer.current);
      setRun((r) => r + 1);
      setPhase("show");
    };
    const cover = () => {
      setPhase("cover");
      if (coverTimer.current) window.clearTimeout(coverTimer.current);
      // Safety net: if the window never actually went away, don't stay covered.
      coverTimer.current = window.setTimeout(() => {
        if (phaseRef.current === "cover" && document.visibilityState === "visible") play();
      }, COVER_TIMEOUT_MS);
    };
    const onRestore = () => {
      if (phaseRef.current === "cover") play();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && coverTimer.current) {
        window.clearTimeout(coverTimer.current);
        coverTimer.current = null;
      }
      if (document.visibilityState === "visible") onRestore();
    };
    coverNow = cover;
    document.addEventListener("visibilitychange", onVisibility);
    const unWillHide = listen("window-will-hide", cover);
    const unRestored = listen("window-restored", onRestore);
    return () => {
      coverNow = null;
      document.removeEventListener("visibilitychange", onVisibility);
      void unWillHide.then((f) => f());
      void unRestored.then((f) => f());
    };
  }, [reduced]);

  if (phase === "hidden") return null;
  const animating = phase !== "cover";
  return (
    <div
      className={cn(
        "mlv-sidebar-bg fixed inset-0 z-[200] flex flex-col items-center justify-center gap-5 transition-opacity",
        phase === "fade" && "pointer-events-none opacity-0",
      )}
      style={{ transitionDuration: phase === "fade" ? `${FADE_MS}ms` : "0ms" }}
      aria-hidden
    >
      {/* While covering, the logo waits invisible so the animation starts fresh on restore. */}
      <div className={cn(!animating && "opacity-0")}>
        <MlvLogo key={run} size={112} animate={animating} />
      </div>
      <div key={`t${run}`} className={cn("font-display text-2xl font-semibold tracking-tight text-white", animating ? "mlv-wordmark-anim" : "opacity-0")}>
        MLV Mail
      </div>
    </div>
  );
}
