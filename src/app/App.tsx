import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useAutoUpdate } from "@/hooks/useAutoUpdate";
import { useBackendEvents } from "@/hooks/useBackendEvents";
import { useSettings, useUpdateSettings } from "@/hooks/useMail";
import { useMailActions } from "@/hooks/useMailActions";
import { useShortcuts } from "@/hooks/useShortcuts";
import { useTheme } from "@/hooks/useTheme";
import { api, errorMessage } from "@/services/api";
import { useCompose } from "@/stores/compose";
import { useToasts, toast } from "@/stores/toast";
import { cancelSearchWork, useUi } from "@/stores/ui";
import { ConfirmHost } from "@/components/common/Dialog";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { Toaster } from "@/components/common/Feedback";
import { TopBar, searchInputRef } from "@/components/layout/TopBar";
import { Card } from "@/components/layout/Card";
import { Splash } from "@/components/brand/Splash";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { Composer } from "@/components/composer/Composer";
import { AccountWizard } from "@/components/accounts/AccountWizard";
import { openForward, openNewComposer, openReply } from "@/components/composer/composeHelpers";
import type { MessageListHandle } from "@/components/mailbox/MessageList";
import { MailPage } from "@/pages/MailPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { ContactsPage } from "@/pages/ContactsPage";
import { OutboxPage } from "@/pages/OutboxPage";
import type { ComposeRequest } from "@/types";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <Shell />
      </HashRouter>
    </QueryClientProvider>
  );
}

function Shell() {
  useTheme();
  useBackendEvents();
  useAutoUpdate();
  const { data: settings } = useSettings();
  const updateSettings = useUpdateSettings();
  const navigate = useNavigate();
  const location = useLocation();
  const listRef = useRef<MessageListHandle>(null);
  const actions = useMailActions();
  const [sidebarWidth, setSidebarWidth] = useState(248);

  useEffect(() => {
    if (settings) setSidebarWidth(settings.layout.sidebarWidth);
  }, [settings?.layout.sidebarWidth]); // eslint-disable-line react-hooks/exhaustive-deps

  useDraftRecovery();

  const withSelected = async (fn: (d: Awaited<ReturnType<typeof api.getMessage>>) => Promise<void>) => {
    const id = useUi.getState().selectedId;
    if (id == null) return;
    try {
      await fn(await api.getMessage(id));
    } catch (e) {
      toast.error("Could not load message", errorMessage(e));
    }
  };

  const onMail = location.pathname === "/";
  const composerOpen = useCompose((s) => s.open != null);
  const wizardOpen = useUi((s) => s.wizard.open);
  const blocked = composerOpen || wizardOpen;

  useShortcuts(
    {
      compose: () => void openNewComposer(),
      reply: () => onMail && void withSelected((d) => openReply(d, false)),
      replyAll: () => onMail && void withSelected((d) => openReply(d, true)),
      forward: () => onMail && void withSelected(openForward),
      search: () => {
        navigate("/");
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      },
      advancedSearch: () => {
        navigate("/");
        useUi.getState().setAdvancedSearchOpen(true);
      },
      delete: () => onMail && void actions.remove(listRef.current?.selected() ?? []),
      settings: () => navigate("/settings"),
      toggleRead: () => {
        const sel = listRef.current?.selected() ?? [];
        if (sel.length) void actions.setFlag(sel, "seen", sel.some((m) => !m.seen));
      },
      toggleFlag: () => {
        const sel = listRef.current?.selected() ?? [];
        if (sel.length) void actions.setFlag(sel, "flagged", !sel.every((m) => m.flagged));
      },
      nextMessage: () => onMail && listRef.current?.move(1),
      prevMessage: () => onMail && listRef.current?.move(-1),
      escape: () => {
        const ui = useUi.getState();
        if (ui.fullscreenMessage) ui.setFullscreen(false);
        else if (ui.checkedIds.size) ui.clearChecked();
        else if (ui.search) {
          cancelSearchWork(ui.search);
          ui.setSearchText("");
          ui.setSearch(null);
        } else if (ui.chatPeer != null && ui.selectedId != null) ui.select(null);
      },
      refresh: () => void api.syncNow(null, true),
    },
    settings?.shortcuts,
    !blocked,
  );

  return (
    <div className="flex h-full">
      <div className="h-full shrink-0" style={{ width: sidebarWidth }}>
        <Sidebar />
      </div>
      <ResizeHandle
        label="Resize folder pane"
        width={sidebarWidth}
        min={210}
        max={360}
        onChange={setSidebarWidth}
        onCommit={(w) => settings && updateSettings.mutate({ ...settings, layout: { ...settings.layout, sidebarWidth: w } })}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="min-h-0 flex-1 px-3 pb-3">
          <ErrorBoundary area="this view" key={location.pathname}>
            <Routes>
              <Route path="/" element={<MailPage listRef={listRef} />} />
              <Route path="/contacts" element={<Card><ContactsPage /></Card>} />
              <Route path="/outbox" element={<Card><OutboxPage /></Card>} />
              <Route path="/settings" element={<Card><SettingsPage /></Card>} />
              <Route path="/settings/:section" element={<Card><SettingsPage /></Card>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </ErrorBoundary>
        </main>
      </div>
      <Splash />
      <ErrorBoundary area="the composer">
        <Composer />
      </ErrorBoundary>
      <AccountWizard />
      <ConfirmHost />
      <Toaster />
    </div>
  );
}

/** Offers to restore drafts that were never saved to the server (e.g. after a crash). */
function useDraftRecovery() {
  useEffect(() => {
    void api.listLocalDrafts().then((drafts) => {
      const pending = drafts.filter((d) => !d.serverSavedAt);
      const latest = pending[0];
      if (!latest) return;
      useToasts.getState().push(
        {
          kind: "info",
          title: `Unsent draft recovered${pending.length > 1 ? ` (+${pending.length - 1} more)` : ""}`,
          detail: "A message you were writing was not saved to the server.",
          action: {
            label: "Open draft",
            run: () => {
              try {
                const req = JSON.parse(latest.dataJson) as ComposeRequest;
                useCompose.getState().start({
                  draftId: req.draftId ?? latest.id,
                  accountId: req.accountId,
                  to: req.to,
                  cc: req.cc,
                  bcc: req.bcc,
                  subject: req.subject,
                  html: req.html,
                  inReplyTo: req.inReplyTo,
                  references: req.references,
                  attachments: req.attachments.filter((a) => a.kind === "forwarded"),
                  replyToMessage: req.replyToMessage,
                  mode: "draft",
                  quoted: "",
                  signatureApplied: true,
                });
              } catch {
                toast.error("Draft could not be restored");
              }
            },
          },
        },
        0,
      );
    });
  }, []);
}
