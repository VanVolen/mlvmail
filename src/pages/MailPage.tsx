import { useEffect, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { useAccounts, useFolders, useSettings, useUpdateSettings } from "@/hooks/useMail";
import { useChatMode } from "@/hooks/useChatMode";
import { useUi } from "@/stores/ui";
import { Button } from "@/components/common/Button";
import { EmptyState } from "@/components/common/Feedback";
import { ResizeHandle } from "@/components/layout/ResizeHandle";
import { MessageList, type MessageListHandle } from "@/components/mailbox/MessageList";
import { ChatList } from "@/components/chat/ChatList";
import { ChatPane } from "@/components/chat/ChatPane";
import { ReadingPane } from "@/components/messages/ReadingPane";
import { MlvLogo } from "@/components/brand/MlvLogo";
import { Card } from "@/components/layout/Card";

export function MailPage({ listRef }: { listRef: React.RefObject<MessageListHandle> }) {
  const { data: accounts, isLoading } = useAccounts();
  const { data: folders = [] } = useFolders(null);
  const { data: settings } = useSettings();
  const updateSettings = useUpdateSettings();
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);
  const selectedId = useUi((s) => s.selectedId);
  const fullscreen = useUi((s) => s.fullscreenMessage);
  const chat = useChatMode().active;
  const chatPeer = useUi((s) => s.chatPeer);
  const openChat = useUi((s) => s.openChat);
  const openWizard = useUi((s) => s.openWizard);
  const [listWidth, setListWidth] = useState(settings?.layout.listWidth ?? 390);
  const initialized = useRef(false);

  useEffect(() => {
    if (settings) setListWidth(settings.layout.listWidth);
  }, [settings?.layout.listWidth]); // eslint-disable-line react-hooks/exhaustive-deps

  // Single-account users start in that account's Inbox instead of "All inboxes".
  useEffect(() => {
    if (initialized.current || !accounts?.length || !folders.length) return;
    initialized.current = true;
    if (accounts.length === 1 && view.kind === "unified") {
      const inbox = folders.find((f) => f.accountId === accounts[0]?.id && f.role === "inbox");
      if (inbox) setView({ kind: "folder", accountId: inbox.accountId, folderId: inbox.id });
    }
  }, [accounts, folders, view, setView]);

  if (!isLoading && accounts && accounts.length === 0) {
    return (
      <EmptyState
        icon={<div className="mlv-sidebar-bg rounded-2xl p-3"><MlvLogo size={52} animate /></div>}
        title="Welcome to MLV Mail"
        description="Add your Studio MLV email account to get started. You will need the mailbox password and the server settings from cPanel → Email Accounts → Connect Devices."
        action={
          <Button variant="primary" icon={<Mail size={15} />} onClick={() => openWizard()}>
            Add email account
          </Button>
        }
      />
    );
  }

  const hidePane = settings?.layout.readingPane === "hidden";
  if (chat && hidePane && !fullscreen && (chatPeer != null || selectedId != null)) {
    return (
      <Card>
        <ChatPane onBack={() => openChat(null)} />
      </Card>
    );
  }
  if (fullscreen || (hidePane && selectedId != null)) {
    return (
      <Card>
        <ReadingPane />
      </Card>
    );
  }

  return (
    <div className="flex h-full min-w-0">
      <Card className={hidePane ? "flex-1" : "shrink-0"}>
        <div className="h-full" style={{ width: hidePane ? "100%" : listWidth }}>
          {chat ? <ChatList ref={listRef} /> : <MessageList ref={listRef} />}
        </div>
      </Card>
      {!hidePane && (
        <>
          <ResizeHandle
            label="Resize message list"
            width={listWidth}
            min={300}
            max={720}
            onChange={setListWidth}
            onCommit={(w) => settings && updateSettings.mutate({ ...settings, layout: { ...settings.layout, listWidth: w } })}
          />
          <Card className="min-w-0 flex-1">
            {chat ? <ChatPane /> : <ReadingPane />}
          </Card>
        </>
      )}
    </div>
  );
}
