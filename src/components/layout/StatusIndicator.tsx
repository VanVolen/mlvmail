import { AlertTriangle, CloudOff, KeyRound, Loader2, RefreshCw, Wifi } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAccounts } from "@/hooks/useMail";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { cn } from "@/utils/cn";
import { relativeTime } from "@/utils/format";
import type { ConnState } from "@/types";

const LABEL: Record<ConnState, string> = {
  connecting: "Connecting",
  connected: "Connected",
  syncing: "Synchronizing",
  offline: "Offline",
  reconnecting: "Reconnecting",
  auth_required: "Authentication required",
  error: "Sync problem",
};

/** Aggregate connection state for the title bar, with per-account detail on hover. */
export function StatusIndicator() {
  const statuses = useUi((s) => s.statuses);
  const { data: accounts } = useAccounts();
  const navigate = useNavigate();
  const list = Object.values(statuses);
  if (!accounts?.length) return null;

  const worst: ConnState = list.some((s) => s.state === "auth_required")
    ? "auth_required"
    : list.some((s) => s.state === "offline")
      ? "offline"
      : list.some((s) => s.state === "error")
        ? "error"
        : list.some((s) => s.state === "reconnecting" || s.state === "connecting")
          ? "reconnecting"
          : list.some((s) => s.state === "syncing")
            ? "syncing"
            : "connected";

  const icon = {
    connected: <Wifi size={13} />,
    syncing: <Loader2 size={13} className="animate-spin" />,
    connecting: <Loader2 size={13} className="animate-spin" />,
    reconnecting: <RefreshCw size={13} className="animate-spin" />,
    offline: <CloudOff size={13} />,
    error: <AlertTriangle size={13} />,
    auth_required: <KeyRound size={13} />,
  }[worst];

  const tone =
    worst === "connected" || worst === "syncing"
      ? "text-muted"
      : worst === "auth_required" || worst === "error"
        ? "text-danger"
        : "text-warning";

  const detail = (accounts ?? [])
    .map((a) => {
      const s = statuses[a.id];
      const state = s ? LABEL[s.state] : a.syncEnabled ? "Starting" : "Sync off";
      const extra = s?.state === "connected" ? ` · ${s.idle ? "push (IDLE)" : "polling"} · synced ${relativeTime(s.lastSync)}` : "";
      return `${a.email}: ${state}${extra}${s?.message ? `\n  ${s.message}` : ""}`;
    })
    .join("\n");

  return (
    <button
      className={cn("flex h-8 items-center gap-2 rounded-full px-3 text-[13px] transition-colors hover:bg-hover", tone)}
      title={`${detail}\n\nClick to check mail now`}
      onClick={() => {
        if (worst === "auth_required") navigate("/settings/accounts");
        else void api.syncNow(null, false);
      }}
    >
      {worst === "connected" ? <span className="h-2 w-2 rounded-full bg-success" /> : icon}
      <span className="hidden md:inline">{LABEL[worst]}</span>
    </button>
  );
}
