import { installUpdateNow } from "@/hooks/useAutoUpdate";
import { useEffect, useState } from "react";
import { BellRing, FolderOpen, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useAccounts, useSettings, useUpdateSettings } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { formatBytes } from "@/utils/format";
import { DEFAULT_SHORTCUTS, SHORTCUT_LABELS, eventToCombo, type ShortcutAction } from "@/hooks/useShortcuts";
import { Button } from "@/components/common/Button";
import { Input, Select, Toggle } from "@/components/common/Field";
import { Kbd } from "@/components/common/Feedback";
import { confirmDialog } from "@/components/common/Dialog";
import { MlvLogo } from "@/components/brand/MlvLogo";
import { Row, Section } from "./SettingsLayout";
import type { AppSettings } from "@/types";

function useSettingsEditor() {
  const { data } = useSettings();
  const mutation = useUpdateSettings();
  const set = (patch: (s: AppSettings) => AppSettings) => {
    if (data) mutation.mutate(patch(structuredClone(data)), { onError: (e) => toast.error("Could not save settings", errorMessage(e)) });
  };
  return { s: data, set };
}

export function GeneralSettings() {
  const { s, set } = useSettingsEditor();
  const [autostart, setAutostartState] = useState<boolean | null>(null);
  useEffect(() => {
    void api.getAutostart().then(setAutostartState).catch(() => setAutostartState(null));
  }, []);
  if (!s) return null;
  return (
    <>
      <Section title="Appearance">
        <Row label="Theme">
          <Select value={s.theme} onChange={(e) => set((x) => ({ ...x, theme: e.target.value as AppSettings["theme"] }))} className="w-40">
            <option value="system">Match Windows</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </Select>
        </Row>
        <Row label="Inbox view" description="Chat groups your mail by person, sent and received together.">
          <Select
            value={s.layout.mailView}
            onChange={(e) => set((x) => ({ ...x, layout: { ...x.layout, mailView: e.target.value as "classic" | "chat" } }))}
            className="w-40"
          >
            <option value="classic">Classic list</option>
            <option value="chat">Chat</option>
          </Select>
        </Row>
        <Row label="Message list density">
          <Select
            value={s.layout.density}
            onChange={(e) => set((x) => ({ ...x, layout: { ...x.layout, density: e.target.value as "compact" | "comfortable" } }))}
            className="w-40"
          >
            <option value="comfortable">Comfortable</option>
            <option value="compact">Compact</option>
          </Select>
        </Row>
        <Row label="Reading pane">
          <Select
            value={s.layout.readingPane}
            onChange={(e) => set((x) => ({ ...x, layout: { ...x.layout, readingPane: e.target.value as "right" | "hidden" } }))}
            className="w-40"
          >
            <option value="right">On the right</option>
            <option value="hidden">Hidden (open full view)</option>
          </Select>
        </Row>
        <Row label="Language" description="Additional languages can be added in a future version.">
          <Select value={s.language} disabled className="w-40">
            <option value="en">English</option>
          </Select>
        </Row>
      </Section>

      <Section title="Search">
        <Row
          label="Search looks in"
          description="By default, searching while Inbox is open only finds messages in Inbox. You can switch to all folders for a single search from the results bar."
        >
          <Select
            value={s.searchScope}
            onChange={(e) => set((x) => ({ ...x, searchScope: e.target.value as AppSettings["searchScope"] }))}
            className="w-52"
          >
            <option value="folder">Only the open folder</option>
            <option value="all">All folders</option>
          </Select>
        </Row>
      </Section>

      <Section title="Startup and window">
        <Row label="Start MLV Mail when Windows starts" description="Recommended, so new-mail notifications arrive without opening the app.">
          <Toggle
            checked={!!autostart}
            disabled={autostart === null}
            onChange={(v) =>
              void api
                .setAutostart(v)
                .then(setAutostartState)
                .catch((e) => toast.error("Could not change startup setting", errorMessage(e)))
            }
          />
        </Row>
        <Row label="Start minimized to the system tray" description="Applies when launched automatically at sign-in.">
          <Toggle checked={s.startMinimized} onChange={(v) => set((x) => ({ ...x, startMinimized: v }))} />
        </Row>
        <Row label="When closing the window">
          <Select
            value={s.closeToTray ? "tray" : "exit"}
            onChange={(e) => set((x) => ({ ...x, closeToTray: e.target.value === "tray" }))}
            className="w-52"
          >
            <option value="tray">Keep running in the tray</option>
            <option value="exit">Exit MLV Mail</option>
          </Select>
        </Row>
        <Row label="Confirm before sending">
          <Toggle checked={s.confirmSend} onChange={(v) => set((x) => ({ ...x, confirmSend: v }))} />
        </Row>
      </Section>
    </>
  );
}

export function NotificationSettings() {
  const { s, set } = useSettingsEditor();
  const { data: accounts = [] } = useAccounts();
  if (!s) return null;
  const n = s.notifications;
  const setN = (patch: Partial<AppSettings["notifications"]>) => set((x) => ({ ...x, notifications: { ...x.notifications, ...patch } }));
  return (
    <>
      <Section
        title="Desktop notifications"
        description="New-mail notifications appear while MLV Mail is running, including when its window is closed to the tray. When you are presenting, in a full-screen app or in Focus / Do Not Disturb, MLV Mail switches to a quiet Windows notification instead of its popup."
      >
        <Row label="Show notifications for new email">
          <Toggle checked={n.enabled} onChange={(v) => setN({ enabled: v })} />
        </Row>
        <Row
          label="Notification style"
          description="The MLV Mail popup is red with white text and stays on screen until you close it with ✕. While you are presenting or in a full-screen app, the Windows notification is used instead."
        >
          <Select value={n.style} onChange={(e) => setN({ style: e.target.value as AppSettings["notifications"]["style"] })} className="w-56">
            <option value="popup">MLV popup (stays until closed)</option>
            <option value="native">Windows notification</option>
            <option value="both">Both</option>
          </Select>
        </Row>
        <Row label="Only for Inbox" description="Ignore new messages filed into other folders by server rules.">
          <Toggle checked={n.inboxOnly} onChange={(v) => setN({ inboxOnly: v })} />
        </Row>
        <Row label="Show message preview" description="Turn off to hide message text on screen (for privacy).">
          <Toggle checked={n.showPreview} onChange={(v) => setN({ showPreview: v })} />
        </Row>
        <Row label="Play a sound">
          <div className="flex items-center gap-2">
            <Select value={n.soundChoice} disabled={!n.sound} onChange={(e) => setN({ soundChoice: e.target.value })} className="w-32">
              {["Mail", "Default", "IM", "Reminder", "SMS"].map((v) => (
                <option key={v} value={v}>
                  {v === "Default" ? "Windows default" : v}
                </option>
              ))}
            </Select>
            <Toggle checked={n.sound} onChange={(v) => setN({ sound: v })} />
          </div>
        </Row>
        <Row label="Summarize when more than" description="After being offline, a large backlog is shown as one notification.">
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={50}
              value={n.catchUpThreshold}
              onChange={(e) => setN({ catchUpThreshold: Math.max(1, Math.min(50, Number(e.target.value) || 5)) })}
              className="w-16"
            />
            <span className="text-xs text-muted">messages</span>
          </div>
        </Row>
        <Row label="Only notify for senders containing" description="Comma-separated, e.g. “@client.com, petrovic”. Empty = everyone.">
          <Input
            defaultValue={n.senderFilter.join(", ")}
            onBlur={(e) => setN({ senderFilter: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
            className="w-64"
          />
        </Row>
        <Row label="Quiet hours" description="No notifications during this period (messages still arrive).">
          <div className="flex items-center gap-2">
            <Input type="time" value={n.quietHours.start} disabled={!n.quietHours.enabled} onChange={(e) => setN({ quietHours: { ...n.quietHours, start: e.target.value } })} className="w-28" />
            <span className="text-xs text-muted">to</span>
            <Input type="time" value={n.quietHours.end} disabled={!n.quietHours.enabled} onChange={(e) => setN({ quietHours: { ...n.quietHours, end: e.target.value } })} className="w-28" />
            <Toggle checked={n.quietHours.enabled} onChange={(v) => setN({ quietHours: { ...n.quietHours, enabled: v } })} />
          </div>
        </Row>
        <Row label="Test">
          <Button size="sm" variant="outline" icon={<BellRing size={14} />} onClick={() => void api.testNotification()}>
            Send test notification
          </Button>
        </Row>
      </Section>
      <Section title="Per account">
        {accounts.map((a) => (
          <Row key={a.id} label={a.email}>
            <Toggle
              checked={a.notifyEnabled}
              onChange={(v) =>
                void api
                  .saveAccount({ ...a, notifyEnabled: v, password: null, smtpPassword: null })
                  .catch((e) => toast.error("Could not save", errorMessage(e)))
              }
            />
          </Row>
        ))}
        {accounts.length === 0 && <div className="py-3 text-xs text-muted">No accounts.</div>}
      </Section>
    </>
  );
}

export function SyncSettings() {
  const { s, set } = useSettingsEditor();
  const { data: accounts = [] } = useAccounts();
  if (!s) return null;
  const y = s.sync;
  const setY = (patch: Partial<AppSettings["sync"]>) => set((x) => ({ ...x, sync: { ...x.sync, ...patch } }));
  return (
    <>
      <Section
        title="Synchronization"
        description="Inbox is monitored continuously with IMAP IDLE (push). Other folders refresh on a schedule. Each account uses at most two server connections."
      >
        <Row label="Refresh other folders every">
          <Select value={y.folderSyncIntervalSecs} onChange={(e) => setY({ folderSyncIntervalSecs: Number(e.target.value) })} className="w-36">
            {[120, 300, 600, 900, 1800].map((v) => (
              <option key={v} value={v}>
                {v / 60} minutes
              </option>
            ))}
          </Select>
        </Row>
        <Row label="Polling interval" description="Used only when the server does not support IDLE.">
          <Select value={y.pollIntervalSecs} onChange={(e) => setY({ pollIntervalSecs: Number(e.target.value) })} className="w-36">
            {[60, 120, 300, 600].map((v) => (
              <option key={v} value={v}>
                {v < 120 ? `${v} seconds` : `${v / 60} minutes`}
              </option>
            ))}
          </Select>
        </Row>
        <Row label="Messages kept per folder" description="The newest messages are cached for fast, offline browsing.">
          <Select value={y.maxHeadersPerFolder} onChange={(e) => setY({ maxHeadersPerFolder: Number(e.target.value) })} className="w-36">
            {[1000, 2500, 5000, 10000, 25000].map((v) => (
              <option key={v} value={v}>
                {v.toLocaleString()}
              </option>
            ))}
          </Select>
        </Row>
        <Row label="Cache message bodies up to">
          <Select value={y.bodyCacheMaxMb} onChange={(e) => setY({ bodyCacheMaxMb: Number(e.target.value) })} className="w-36">
            {[5, 10, 25, 50, 100].map((v) => (
              <option key={v} value={v}>
                {v} MB each
              </option>
            ))}
          </Select>
        </Row>
        <Row label="Queue messages written offline" description="Messages are submitted automatically when the connection returns. Off: sending while offline fails immediately.">
          <Toggle checked={y.offlineQueue} onChange={(v) => setY({ offlineQueue: v })} />
        </Row>
      </Section>
      <Section title="Manual resynchronization">
        {accounts.map((a) => (
          <Row key={a.id} label={a.email} description="Re-downloads folder and message lists from the server.">
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => void api.syncNow(a.id, true)}>
                Sync now
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  if (await confirmDialog({ title: `Rebuild cache for ${a.email}?`, message: "Nothing is deleted on the server.", confirmLabel: "Rebuild" }))
                    await api.resyncAccount(a.id).then(() => toast.success("Resynchronizing"));
                }}
              >
                Rebuild
              </Button>
            </div>
          </Row>
        ))}
      </Section>
    </>
  );
}

export function PrivacySettings() {
  const { s, set } = useSettingsEditor();
  const { data: info, refetch } = useQuery({ queryKey: ["app-info"], queryFn: api.appInfo });
  const { data: trusted = [], refetch: refetchTrusted } = useQuery({ queryKey: ["trusted"], queryFn: api.listTrustedSenders });
  if (!s) return null;
  const p = s.privacy;
  const setP = (patch: Partial<AppSettings["privacy"]>) => set((x) => ({ ...x, privacy: { ...x.privacy, ...patch } }));
  return (
    <>
      <Section title="Privacy mode">
        <Row
          label="Hide sender and content"
          description="Notifications only say that new mail arrived. In the message list, senders, subjects and previews are hidden until you point at a message. Useful when others can see your screen."
        >
          <Toggle checked={p.hideMailDetails} onChange={(v) => setP({ hideMailDetails: v })} />
        </Row>
      </Section>
      <Section title="Email content">
        <Row label="Remote images" description="Remote images can reveal your IP address and when you read a message.">
          <Select value={p.remoteImages} onChange={(e) => setP({ remoteImages: e.target.value as "block" | "always" })} className="w-48">
            <option value="block">Ask (block by default)</option>
            <option value="always">Always load</option>
          </Select>
        </Row>
        <Row label="Confirm before opening links" description="Shows the real destination of each link before it opens in your browser.">
          <Toggle checked={p.confirmExternalLinks} onChange={(v) => setP({ confirmExternalLinks: v })} />
        </Row>
        <Row label="Trusted senders" description={trusted.length ? trusted.join(", ") : "None. Images from trusted senders load automatically."}>
          {trusted.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                for (const t of trusted) await api.setSenderTrusted(t, false);
                void refetchTrusted();
              }}
            >
              Clear
            </Button>
          )}
        </Row>
      </Section>
      <Section
        title="Local data"
        description="Passwords are stored in Windows Credential Manager. Cached messages are stored unencrypted in your Windows user profile (protected by Windows account permissions; use BitLocker for disk encryption)."
      >
        <Row label="Message cache" description={info ? `${formatBytes(info.cacheBytes)} in ${info.dataDir}` : "…"}>
          <Button
            size="sm"
            variant="outline"
            icon={<Trash2 size={14} />}
            onClick={async () => {
              if (await confirmDialog({ title: "Delete cached message bodies?", message: "They will be downloaded again when opened.", confirmLabel: "Delete cache" })) {
                await api.clearCache(null);
                void refetch();
                toast.success("Cache cleared");
              }
            }}
          >
            Clear cache
          </Button>
        </Row>
        <Row label="Diagnostic logging" description="More detailed logs for troubleshooting. Logs never contain passwords or message content.">
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" icon={<FolderOpen size={14} />} onClick={() => void api.openLogFolder()}>
              Open logs
            </Button>
            <Toggle checked={p.debugLogging} onChange={(v) => setP({ debugLogging: v })} />
          </div>
        </Row>
      </Section>
    </>
  );
}

export function ShortcutSettings() {
  const { s, set } = useSettingsEditor();
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(null);
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      const combo = eventToCombo(e);
      set((x) => ({ ...x, shortcuts: { ...x.shortcuts, [recording]: combo } }));
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, set]);
  if (!s) return null;
  return (
    <Section title="Keyboard shortcuts" description="Click a shortcut to change it. Single-key shortcuts never fire while you are typing.">
      {(Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[]).map((a) => (
        <Row key={a} label={SHORTCUT_LABELS[a]}>
          <div className="flex items-center gap-2">
            <button onClick={() => setRecording(a)} className="rounded px-1 hover:bg-hover">
              {recording === a ? <span className="text-xs text-accent">Press keys…</span> : <Kbd>{s.shortcuts[a] ?? DEFAULT_SHORTCUTS[a]}</Kbd>}
            </button>
            {s.shortcuts[a] && (
              <button
                className="text-2xs text-muted hover:text-fg"
                onClick={() =>
                  set((x) => {
                    const next = { ...x.shortcuts };
                    delete next[a];
                    return { ...x, shortcuts: next };
                  })
                }
              >
                Reset
              </button>
            )}
          </div>
        </Row>
      ))}
    </Section>
  );
}

export function UpdatesAbout() {
  const { data: info } = useQuery({ queryKey: ["app-info"], queryFn: api.appInfo });
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  return (
    <>
      <Section title="Updates">
        <Row label={`Current version ${info?.version ?? ""}`} description={result ?? (info?.updaterConfigured ? "MLV Mail checks for signed updates from GitHub automatically every few hours." : "Automatic updates are not configured for this build. Install new versions with the provided installer.")}>
          <Button
            size="sm"
            variant="outline"
            loading={checking}
            disabled={!info?.updaterConfigured}
            onClick={async () => {
              setChecking(true);
              try {
                const u = await api.checkForUpdates();
                if (u.available) {
                  setResult(`Version ${u.version} is available.`);
                  if (await confirmDialog({ title: `Install MLV Mail ${u.version}?`, message: u.notes ?? "MLV Mail will restart.", confirmLabel: "Install and restart" }))
                    await installUpdateNow(u.version ?? null);
                } else setResult("You have the latest version.");
              } catch (e) {
                setResult(errorMessage(e));
              } finally {
                setChecking(false);
              }
            }}
          >
            Check for updates
          </Button>
        </Row>
      </Section>
      <Section title="About">
        <div className="flex items-center gap-4 py-4">
          <div className="mlv-sidebar-bg rounded-xl p-2"><MlvLogo size={40} /></div>
          <div>
            <div className="font-display text-base font-semibold">MLV Mail</div>
            <div className="text-xs text-muted">Version {info?.version} · Desktop email for Studio MLV</div>
            <div className="text-xs text-subtle">© 2026 Studio MLV. Connects directly to your IMAP/SMTP server; no third-party mail service is involved.</div>
          </div>
        </div>
      </Section>
    </>
  );
}
