import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useFolders, useSettings, useUpdateSettings } from "@/hooks/useMail";
import { useUi } from "@/stores/ui";
import { peerOf } from "@/utils/chat";
import type { AppSettings, MessageDetail } from "@/types";

/**
 * Chat view replaces the Inbox and All inboxes. Other folders, and search
 * results, always use the classic list.
 */
export function useChatMode() {
  const { data: settings } = useSettings();
  const { data: folders = [] } = useFolders(null);
  const update = useUpdateSettings();
  const qc = useQueryClient();
  const view = useUi((s) => s.view);
  const searching = useUi((s) => s.search != null || s.searchText.trim() !== "" || s.advancedSearchOpen);

  const available = view.kind === "unified" || (view.kind === "folder" && folders.find((f) => f.id === view.folderId)?.role === "inbox");
  const mode: AppSettings["layout"]["mailView"] = settings?.layout.mailView ?? "classic";

  const setMode = useCallback(
    (next: AppSettings["layout"]["mailView"]) => {
      if (!settings || next === settings.layout.mailView) return;
      const ui = useUi.getState();
      // Switching with a mail open goes to the chat with that person.
      const open =
        next === "chat" && ui.selectedId != null
          ? qc.getQueriesData<MessageDetail>({ queryKey: ["message", ui.selectedId] }).find(([, d]) => d)?.[1]
          : undefined;
      ui.clearChecked();
      ui.openChat(open ? peerOf(open.summary, open.accountEmail, open.folderRole === "sent") : null);
      update.mutate({ ...settings, layout: { ...settings.layout, mailView: next } });
    },
    [settings, update, qc],
  );

  return {
    /** Chat view is on and the current view can show it. */
    active: mode === "chat" && available && !searching,
    available,
    mode,
    setMode,
    /** Account whose mail is shown; null = all accounts. */
    accountId: view.kind === "folder" ? view.accountId : null,
  };
}
