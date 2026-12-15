import { useEffect } from "react";
import { api, errorMessage } from "@/services/api";
import { confirmDialog } from "@/components/common/Dialog";
import { useCompose } from "@/stores/compose";
import { toast, useToasts } from "@/stores/toast";

const FIRST_CHECK_MS = 20_000;
const INTERVAL_MS = 6 * 60 * 60 * 1000;

let announced: string | null = null;
let installing = false;

/** Downloads and installs the update; MLV Mail closes and restarts itself. */
export async function installUpdateNow(version: string | null) {
  if (installing) return;
  if (useCompose.getState().open) {
    const ok = await confirmDialog({
      title: "Install the update now?",
      message: "MLV Mail will restart. Your draft is saved automatically every few seconds; you can reopen it from Drafts afterwards.",
      confirmLabel: "Install and restart",
    });
    if (!ok) return;
  }
  installing = true;
  useToasts.getState().push({ kind: "info", title: `Downloading MLV Mail ${version ?? "update"}…`, detail: "The app restarts when it is installed." }, 0);
  try {
    await api.installUpdate();
  } catch (e) {
    installing = false;
    toast.error("Could not install the update", errorMessage(e));
  }
}

/**
 * Checks GitHub Releases for a newer signed version shortly after start and
 * every 6 hours, and offers it once per version. Failures (offline, GitHub
 * unreachable) are silent; the manual check in Settings shows errors.
 */
export function useAutoUpdate() {
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      try {
        const info = await api.appInfo();
        if (!info.updaterConfigured || stopped) return;
        const u = await api.checkForUpdates();
        if (stopped || !u.available || !u.version || announced === u.version) return;
        announced = u.version;
        useToasts.getState().push(
          {
            kind: "info",
            title: `MLV Mail ${u.version} is available`,
            detail: "Install it now, or later from Settings → Updates & about.",
            action: { label: "Install and restart", run: () => void installUpdateNow(u.version) },
          },
          0,
        );
      } catch {
        /* offline or GitHub unreachable: try again next time */
      }
    };
    const first = window.setTimeout(check, FIRST_CHECK_MS);
    const every = window.setInterval(check, INTERVAL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);
}
