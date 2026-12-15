import { AlertTriangle, CheckCircle2, Clock, HelpCircle, Loader2, RotateCw, Trash2, Upload, XCircle } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keys, useAccounts } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { formatFullDate } from "@/utils/format";
import { Button } from "@/components/common/Button";
import { EmptyState } from "@/components/common/Feedback";
import { confirmDialog } from "@/components/common/Dialog";
import type { OutboxItem, OutboxStatus } from "@/types";

const STATUS: Record<OutboxStatus, { label: string; icon: React.ReactNode; tone: string; help: string }> = {
  queued: { label: "Not yet submitted", icon: <Clock size={15} />, tone: "text-muted", help: "Will be sent automatically when the connection returns." },
  sending: { label: "Sending", icon: <Loader2 size={15} className="animate-spin" />, tone: "text-muted", help: "Being submitted to the SMTP server." },
  accepted: { label: "Accepted by server", icon: <CheckCircle2 size={15} />, tone: "text-success", help: "The server accepted the message for delivery. This does not guarantee the recipient's server accepted it." },
  failed: { label: "Failed", icon: <XCircle size={15} />, tone: "text-danger", help: "The server did not accept the message. It was not sent." },
  unknown: { label: "Status unknown", icon: <HelpCircle size={15} />, tone: "text-warning", help: "The connection broke during sending. The message may or may not have been delivered — check your Sent folder or ask the recipient before resending." },
};

export function OutboxPage() {
  const qc = useQueryClient();
  const { data: items = [] } = useQuery({ queryKey: keys.outbox, queryFn: api.listOutbox, refetchInterval: 15_000 });
  const { data: accounts = [] } = useAccounts();

  const retry = async (item: OutboxItem) => {
    let confirmUnknown = false;
    if (item.status === "unknown") {
      confirmUnknown = await confirmDialog({
        title: "Resend a message that may already have been delivered?",
        message: "The recipient could receive it twice. Check your Sent folder first.",
        confirmLabel: "Resend anyway",
        danger: true,
      });
      if (!confirmUnknown) return;
    }
    try {
      const r = await api.retryOutbox(item.id, confirmUnknown);
      if (r.status === "accepted") toast.success("Message sent");
      else toast.error("Still not sent", r.error ?? undefined);
    } catch (e) {
      toast.error("Retry failed", errorMessage(e));
    } finally {
      void qc.invalidateQueries({ queryKey: keys.outbox });
    }
  };

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="border-b border-border px-6 py-4">
        <h1 className="font-display text-[15px] font-semibold">Outbox</h1>
        <p className="text-xs text-muted">Messages submitted from this PC in the last 7 days, and anything still pending.</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {items.length === 0 ? (
          <EmptyState icon={<Upload size={30} strokeWidth={1.2} />} title="Outbox is empty" />
        ) : (
          <ul className="divide-y divide-border">
            {items.map((item) => {
              const st = STATUS[item.status];
              const account = accounts.find((a) => a.id === item.accountId);
              return (
                <li key={item.id} className="flex items-start gap-4 px-6 py-3">
                  <span className={`mt-0.5 ${st.tone}`} title={st.help}>
                    {st.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate text-sm font-medium">{item.subject || "(no subject)"}</span>
                      <span className="shrink-0 text-2xs text-subtle">{formatFullDate(item.createdAt)}</span>
                    </div>
                    <div className="truncate text-xs text-muted">
                      To {item.recipients} {account && `· from ${account.email}`}
                    </div>
                    <div className={`mt-1 text-xs ${st.tone}`}>
                      {st.label} — <span className="text-muted">{st.help}</span>
                    </div>
                    {item.error && <div className="selectable mt-1 text-xs text-danger">{item.error}</div>}
                    {item.sentCopyStatus === "failed" && (
                      <div className="mt-1 flex items-center gap-1 text-xs text-warning">
                        <AlertTriangle size={12} /> Sent, but the copy could not be saved to the Sent folder.
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {(item.status === "failed" || item.status === "unknown" || item.status === "queued") && (
                      <Button size="sm" variant="outline" icon={<RotateCw size={13} />} onClick={() => void retry(item)}>
                        {item.status === "queued" ? "Send now" : "Retry"}
                      </Button>
                    )}
                    {item.status !== "sending" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 size={13} />}
                        onClick={() => void api.deleteOutbox(item.id).then(() => qc.invalidateQueries({ queryKey: keys.outbox }))}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
