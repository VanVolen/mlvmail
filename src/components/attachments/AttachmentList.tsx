import { AlertTriangle, Download, ExternalLink, FolderDown, Paperclip, X } from "lucide-react";
import { useState } from "react";
import { api, errorMessage, newOpId } from "@/services/api";
import { toast, useToasts } from "@/stores/toast";
import { useUi } from "@/stores/ui";
import { cn } from "@/utils/cn";
import { formatBytes } from "@/utils/format";
import { fileKind } from "@/utils/fileTypes";
import { IconButton } from "@/components/common/Button";
import { Spinner } from "@/components/common/Feedback";
import type { AttachmentInfo } from "@/types";

export function FileBadge({ name, size = 32 }: { name: string; size?: number }) {
  const kind = fileKind(name);
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded font-semibold text-white"
      style={{ width: size, height: size, background: kind.color, fontSize: size * 0.28 }}
      aria-hidden
    >
      {kind.label}
    </div>
  );
}

/**
 * Attachments of a message. "side" is the panel beside the message text;
 * "below" is the grid under it (used when the reading pane is narrow).
 */
export function AttachmentList({
  messageId,
  attachments,
  layout = "below",
}: {
  messageId: number;
  attachments: AttachmentInfo[];
  layout?: "side" | "below";
}) {
  const side = layout === "side";
  const visible = attachments.filter((a) => !a.inline);
  const [busy, setBusy] = useState<Record<number, string>>({});
  const downloads = useUi((s) => s.downloads);
  if (!visible.length) return null;
  const total = visible.reduce((n, a) => n + a.size, 0);

  const run = async (index: number, kind: "save" | "open") => {
    const opId = newOpId("att");
    setBusy((b) => ({ ...b, [index]: opId }));
    try {
      if (kind === "save") {
        const path = await api.saveAttachment(messageId, index, opId);
        if (path) announceSaved(path);
      } else {
        await api.openAttachment(messageId, index, opId);
      }
    } catch (e) {
      if ((e as { code?: string }).code !== "cancelled") toast.error(kind === "save" ? "Could not save attachment" : "Could not open attachment", errorMessage(e));
    } finally {
      setBusy((b) => {
        const n = { ...b };
        delete n[index];
        return n;
      });
      useUi.getState().clearDownload(opId);
    }
  };

  const saveAll = async () => {
    try {
      const res = await api.saveAllAttachments([messageId]);
      if (res) toast.success(`Saved ${res.files.length} file${res.files.length === 1 ? "" : "s"}`, res.folder);
    } catch (e) {
      toast.error("Could not save attachments", errorMessage(e));
    }
  };

  return (
    <section className={cn(!side && "mt-4")} aria-label="Attachments">
      {side ? (
        <div className="mb-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-fg">
            <Paperclip size={14} className="text-muted" /> Attachments
            <span className="rounded-full bg-surface px-1.5 text-2xs font-medium text-muted">{visible.length}</span>
          </div>
          <div className="mt-0.5 text-2xs text-muted">{formatBytes(total)} total</div>
          {visible.length > 1 && (
            <button
              onClick={() => void saveAll()}
              className="mt-3 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-surface text-xs font-medium text-fg transition-colors hover:border-accent/40 hover:text-accent"
            >
              <FolderDown size={14} /> Save all
            </button>
          )}
        </div>
      ) : (
        <div className="mb-2 flex items-center justify-between">
          <div className="text-xs font-medium text-muted">
            {visible.length} attachment{visible.length === 1 ? "" : "s"} · {formatBytes(total)}
          </div>
          {visible.length > 1 && (
            <button onClick={() => void saveAll()} className="flex items-center gap-1 text-xs font-medium text-accent hover:underline">
              <FolderDown size={13} /> Save all
            </button>
          )}
        </div>
      )}
      <div className={side ? "flex flex-col gap-2" : "grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2"}>
        {visible.map((a) => {
          const op = busy[a.index];
          const progress = op ? downloads[op] : undefined;
          return (
            <div
              key={a.index}
              className={cn(
                "group flex items-center gap-2.5 rounded-lg border border-border bg-surface p-2 transition-colors hover:border-subtle/50",
                a.dangerous && "border-warning/50",
              )}
            >
              <FileBadge name={a.filename} />
              <button
                className="min-w-0 flex-1 text-left"
                onDoubleClick={() => !a.dangerous && void run(a.index, "open")}
                title={a.filename}
              >
                <div className={cn("text-sm", side ? "line-clamp-2 break-all leading-snug" : "truncate")}>{a.filename}</div>
                <div className="flex items-center gap-1 text-2xs text-muted">
                  {a.dangerous && <AlertTriangle size={11} className="text-warning" />}
                  {progress ? `${Math.round((progress.received / Math.max(progress.total, 1)) * 100)}%` : formatBytes(a.size)}
                  {a.dangerous && " · potentially unsafe"}
                </div>
              </button>
              {op ? (
                <div className="flex items-center gap-1">
                  <Spinner size={14} className="text-muted" />
                  <IconButton size="sm" label="Cancel download" onClick={() => void api.cancelOperation(op)}>
                    <X size={14} />
                  </IconButton>
                </div>
              ) : (
                <div className="flex opacity-70 transition-opacity group-hover:opacity-100">
                  <IconButton
                    size="sm"
                    label={a.dangerous ? "Dangerous file types are not opened automatically" : "Open"}
                    disabled={a.dangerous}
                    onClick={() => void run(a.index, "open")}
                  >
                    <ExternalLink size={14} />
                  </IconButton>
                  <IconButton size="sm" label="Save as…" onClick={() => void run(a.index, "save")}>
                    <Download size={14} />
                  </IconButton>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function announceSaved(path: string) {
  const name = path.split(/[\\/]/).pop() ?? path;
  useToasts.getState().push({
    kind: "success",
    title: `Saved ${name}`,
    action: { label: "Show in folder", run: () => void api.revealPath(path) },
  });
}
