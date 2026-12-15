import { getCurrentWindow } from "@tauri-apps/api/window";
import { Bell, BellOff, Copy, EyeOff, Minus, Search, Settings, SlidersHorizontal, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSettings, useUpdateSettings } from "@/hooks/useMail";
import { cancelSearchWork, useUi } from "@/stores/ui";
import { cn } from "@/utils/cn";
import { MenuButton } from "@/components/common/Menu";
import { armSplashCover } from "@/components/brand/Splash";
import { StatusIndicator } from "./StatusIndicator";

/** Lets global shortcuts focus the search box. */
export const searchInputRef: { current: HTMLInputElement | null } = { current: null };

export function TopBar() {
  const searchText = useUi((s) => s.searchText);
  const setSearchText = useUi((s) => s.setSearchText);
  const ref = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { data: settings } = useSettings();
  const update = useUpdateSettings();

  useEffect(() => {
    searchInputRef.current = ref.current;
  }, []);

  const notificationsOn = settings?.notifications.enabled ?? true;
  const privacy = settings?.privacy.hideMailDetails ?? false;

  return (
    <header data-tauri-drag-region className="flex h-[52px] shrink-0 items-center gap-3 pl-4">
      <div className="relative w-full max-w-[560px]">
        <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle" />
        <input
          ref={ref}
          value={searchText}
          onChange={(e) => {
            navigate("/");
            setSearchText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setSearchText("");
              cancelSearchWork(useUi.getState().search);
              useUi.getState().setSearch(null);
              ref.current?.blur();
            }
            if (e.key === "Enter" && searchText.trim()) useUi.getState().requestServerSearch();
          }}
          placeholder="Search mail (Ctrl+F)"
          aria-label="Search mail"
          className="h-9 w-full rounded-full border border-border bg-surface pl-10 pr-20 text-sm shadow-panel placeholder:text-subtle focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15"
        />
        <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
          {searchText && (
            <button
              aria-label="Clear search"
              className="flex h-7 w-7 items-center justify-center rounded-full text-subtle hover:bg-hover hover:text-fg"
              onClick={() => {
                setSearchText("");
                cancelSearchWork(useUi.getState().search);
              useUi.getState().setSearch(null);
              }}
            >
              <X size={14} />
            </button>
          )}
          <button
            aria-label="Advanced search (Ctrl+Shift+F)"
            title="Advanced search (Ctrl+Shift+F)"
            className="flex h-7 w-7 items-center justify-center rounded-full text-subtle hover:bg-hover hover:text-fg"
            onClick={() => {
              navigate("/");
              useUi.getState().setAdvancedSearchOpen(true);
            }}
          >
            <SlidersHorizontal size={14} />
          </button>
        </div>
      </div>

      <div data-tauri-drag-region className="h-full flex-1" />

      <StatusIndicator />
      {privacy && (
        <span title="Privacy mode is on" className="flex items-center gap-1 rounded-full bg-accent-soft px-2 py-1 text-2xs font-medium text-accent">
          <EyeOff size={12} /> Private
        </span>
      )}
      <MenuButton
        label="Notifications"
        className="relative flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-fg"
        items={[
          {
            label: notificationsOn ? "Turn notifications off" : "Turn notifications on",
            icon: notificationsOn ? <BellOff size={14} /> : <Bell size={14} />,
            onSelect: () =>
              settings && update.mutate({ ...settings, notifications: { ...settings.notifications, enabled: !notificationsOn } }),
          },
          {
            label: "Privacy mode (hide sender and content)",
            icon: <EyeOff size={14} />,
            checked: privacy,
            onSelect: () => settings && update.mutate({ ...settings, privacy: { ...settings.privacy, hideMailDetails: !privacy } }),
          },
          { separator: true, label: "" },
          { label: "Notification settings…", icon: <Settings size={14} />, onSelect: () => navigate("/settings/notifications") },
        ]}
      >
        {notificationsOn ? <Bell size={17} /> : <BellOff size={17} />}
      </MenuButton>
      <div className="mx-1 h-5 w-px bg-border" />
      <WindowControls />
    </header>
  );
}

function WindowControls() {
  const win = getCurrentWindow();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    void win.isMaximized().then(setMaximized);
    const un = win.onResized(() => void win.isMaximized().then(setMaximized));
    return () => void un.then((f) => f());
  }, [win]);
  const ctl = "flex h-[52px] w-[46px] items-center justify-center text-muted transition-colors hover:bg-hover hover:text-fg";
  return (
    <div className="flex">
      <button
        className={ctl}
        aria-label="Minimize"
        title="Minimize"
        onClick={() => void armSplashCover().then(() => win.minimize())}
      >
        <Minus size={16} strokeWidth={1.5} />
      </button>
      <button
        className={ctl}
        aria-label={maximized ? "Restore" : "Maximize"}
        title={maximized ? "Restore" : "Maximize"}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? <Copy size={13} strokeWidth={1.5} className="-scale-x-100" /> : <Square size={13} strokeWidth={1.5} />}
      </button>
      <button
        className={cn(ctl, "hover:bg-[#C42B1C] hover:text-white")}
        aria-label="Close"
        title="Close"
        onClick={() => void win.close()}
      >
        <X size={17} strokeWidth={1.5} />
      </button>
    </div>
  );
}
