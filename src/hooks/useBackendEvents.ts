import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/services/api";
import { useCompose } from "@/stores/compose";
import { useUi } from "@/stores/ui";
import { keys } from "./useMail";
import { openNewComposer } from "@/components/composer/composeHelpers";
import type { AppSettings, NavigateTarget, PickedFile, StatusInfo } from "@/types";

/** Subscribes to backend events and keeps React Query / stores in sync. */
export function useBackendEvents() {
  const qc = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    const unlisteners: Promise<UnlistenFn>[] = [];
    let pending: number | null = null;
    const invalidateMail = () => {
      if (pending) return;
      pending = window.setTimeout(() => {
        pending = null;
        void qc.invalidateQueries({ queryKey: ["messages"] });
        void qc.invalidateQueries({ queryKey: ["chats"] });
        void qc.invalidateQueries({ queryKey: ["folders"] });
        void qc.invalidateQueries({ queryKey: ["thread"] });
      }, 250);
    };

    const handleNavigate = (t: NavigateTarget) => {
      const ui = useUi.getState();
      switch (t.kind) {
        case "message":
        case "folder":
          navigate("/");
          if (t.accountId && t.folderId != null) ui.setView({ kind: "folder", accountId: t.accountId, folderId: t.folderId });
          if (t.messageId != null) ui.select(t.messageId);
          break;
        case "compose":
          navigate("/");
          openNewComposer();
          break;
        case "settings":
          navigate("/settings");
          break;
        default:
          break;
      }
    };

    unlisteners.push(listen("mailbox-changed", invalidateMail));
    unlisteners.push(listen("folders-changed", () => void qc.invalidateQueries({ queryKey: ["folders"] })));
    unlisteners.push(listen<StatusInfo>("sync-status", (e) => useUi.getState().setStatus(e.payload)));
    unlisteners.push(listen("outbox-changed", () => void qc.invalidateQueries({ queryKey: keys.outbox })));
    unlisteners.push(listen<AppSettings>("settings-changed", (e) => qc.setQueryData(keys.settings, e.payload)));
    unlisteners.push(listen<NavigateTarget>("navigate", (e) => handleNavigate(e.payload)));
    unlisteners.push(
      listen<{ id: string; received: number; total: number }>("download-progress", (e) =>
        useUi.getState().setDownload(e.payload.id, e.payload.received, e.payload.total),
      ),
    );
    unlisteners.push(
      listen<PickedFile[]>("files-dropped", (e) => {
        const c = useCompose.getState();
        if (!c.open) return;
        c.update({
          attachments: [
            ...c.open.attachments,
            ...e.payload.map((f) => ({ kind: "file" as const, token: f.token, name: f.name, size: f.size })),
          ],
        });
      }),
    );

    void api.syncStatus().then((s) => useUi.getState().setStatuses(s));
    // A notification click may have arrived before the UI was ready.
    void api.takePendingNavigation().then((t) => t && handleNavigate(t));

    return () => {
      unlisteners.forEach((u) => void u.then((fn) => fn()));
      if (pending) window.clearTimeout(pending);
    };
  }, [qc, navigate]);
}
