import { Bell, Info, Keyboard, RefreshCw, Settings2, Shield, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink, Navigate, useParams } from "react-router-dom";
import { cn } from "@/utils/cn";
import { AccountSettings } from "@/components/settings/AccountSettings";
import {
  GeneralSettings,
  NotificationSettings,
  PrivacySettings,
  ShortcutSettings,
  SyncSettings,
  UpdatesAbout,
} from "@/components/settings/GeneralSettings";

const SECTIONS: { id: string; label: string; icon: ReactNode; render: () => ReactNode }[] = [
  { id: "general", label: "General", icon: <Settings2 size={15} />, render: () => <GeneralSettings /> },
  { id: "accounts", label: "Accounts", icon: <UserRound size={15} />, render: () => <AccountSettings /> },
  { id: "notifications", label: "Notifications", icon: <Bell size={15} />, render: () => <NotificationSettings /> },
  { id: "sync", label: "Synchronization", icon: <RefreshCw size={15} />, render: () => <SyncSettings /> },
  { id: "privacy", label: "Privacy & security", icon: <Shield size={15} />, render: () => <PrivacySettings /> },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: <Keyboard size={15} />, render: () => <ShortcutSettings /> },
  { id: "about", label: "Updates & about", icon: <Info size={15} />, render: () => <UpdatesAbout /> },
];

export function SettingsPage() {
  const { section } = useParams();
  const current = SECTIONS.find((s) => s.id === section);
  if (!section) return <Navigate to="/settings/general" replace />;
  if (!current) return <Navigate to="/settings/general" replace />;
  return (
    <div className="flex h-full bg-bg">
      <aside className="w-56 shrink-0 border-r border-border p-3">
        <h2 className="px-2 pb-3 pt-1 font-display text-[15px] font-semibold">Settings</h2>
        {SECTIONS.map((s) => (
          <NavLink
            key={s.id}
            to={`/settings/${s.id}`}
            className={({ isActive }) =>
              cn(
                "flex h-8 items-center gap-2.5 rounded px-2 text-sm transition-colors",
                isActive ? "bg-selected font-medium text-fg [&>svg]:text-accent" : "text-fg/85 hover:bg-hover",
              )
            }
          >
            {s.icon}
            {s.label}
          </NavLink>
        ))}
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-8 py-6">
          <h1 className="mb-5 font-display text-lg font-semibold">{current.label}</h1>
          {current.render()}
        </div>
      </main>
    </div>
  );
}
