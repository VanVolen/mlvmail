import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { useUi } from "@/stores/ui";
import { patchMessagesInCache } from "./useMail";
import type { MessageSummary } from "@/types";

/**
 * Mailbox actions. Each is applied on the IMAP server by the backend; the
 * list is updated optimistically for responsiveness and rolled back if the
 * server rejects the change.
 */
export function useMailActions() {
  const qc = useQueryClient();

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["messages"] });
    void qc.invalidateQueries({ queryKey: ["chats"] });
    void qc.invalidateQueries({ queryKey: ["folders"] });
    void qc.invalidateQueries({ queryKey: ["thread"] });
  }, [qc]);

  const setFlag = useCallback(
    async (msgs: MessageSummary[], flag: "seen" | "flagged", value: boolean, quiet = false) => {
      const targets = msgs.filter((m) => m[flag] !== value);
      if (!targets.length) return;
      const ids = targets.map((m) => m.id);
      patchMessagesInCache(qc, ids, { [flag]: value });
      try {
        // The backend works on one account at a time.
        for (const account of new Set(targets.map((m) => m.accountId)))
          await api.setFlag(targets.filter((m) => m.accountId === account).map((m) => m.id), flag, value);
      } catch (e) {
        patchMessagesInCache(qc, ids, { [flag]: !value });
        if (!quiet) toast.error("Could not update the message on the server", errorMessage(e));
      } finally {
        refresh();
      }
    },
    [qc, refresh],
  );

  const move = useCallback(
    async (msgs: MessageSummary[], targetFolderId: number, label = "Moved") => {
      if (!msgs.length) return;
      const byAccount = new Map<string, number[]>();
      msgs.forEach((m) => byAccount.set(m.accountId, [...(byAccount.get(m.accountId) ?? []), m.id]));
      try {
        for (const ids of byAccount.values()) await api.moveMessages(ids, targetFolderId);
        toast.success(`${label} ${msgs.length === 1 ? "message" : `${msgs.length} messages`}`);
        clearSelectionIfAffected(msgs);
      } catch (e) {
        toast.error("Move failed", errorMessage(e));
      } finally {
        refresh();
      }
    },
    [refresh],
  );

  const remove = useCallback(
    async (msgs: MessageSummary[]) => {
      if (!msgs.length) return;
      const byAccount = new Map<string, number[]>();
      msgs.forEach((m) => byAccount.set(m.accountId, [...(byAccount.get(m.accountId) ?? []), m.id]));
      try {
        for (const ids of byAccount.values()) await api.deleteMessages(ids);
        toast.success(msgs.length === 1 ? "Message deleted" : `${msgs.length} messages deleted`);
        clearSelectionIfAffected(msgs);
      } catch (e) {
        toast.error("Delete failed", errorMessage(e));
      } finally {
        refresh();
      }
    },
    [refresh],
  );

  return { setFlag, move, remove, refresh };
}

function clearSelectionIfAffected(msgs: MessageSummary[]) {
  const ui = useUi.getState();
  if (ui.selectedId != null && msgs.some((m) => m.id === ui.selectedId)) ui.select(null);
  ui.clearChecked();
}
