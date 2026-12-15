import { Pencil, Plus, Trash2, ImagePlus, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { useAccounts, useFolders, keys } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { useUi } from "@/stores/ui";
import { toast } from "@/stores/toast";
import { cn } from "@/utils/cn";
import { relativeTime } from "@/utils/format";
import { Button, IconButton } from "@/components/common/Button";
import { Checkbox, Field, Input, Select, Toggle } from "@/components/common/Field";
import { confirmDialog, Dialog } from "@/components/common/Dialog";
import { EditorToolbar, MailEditor, useMailEditor } from "@/components/composer/RichEditor";
import { folderLabel } from "@/components/messages/messageMenus";
import { EmailFrame } from "@/components/messages/EmailFrame";
import { Row, Section } from "./SettingsLayout";
import type { Account, Signature } from "@/types";

const STATE_LABEL: Record<string, string> = {
  connected: "Connected",
  syncing: "Synchronizing",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  offline: "Offline",
  auth_required: "Password required",
  error: "Error",
};

export function AccountSettings() {
  const { data: accounts = [] } = useAccounts();
  const [params] = useSearchParams();
  const [selected, setSelected] = useState<string | null>(params.get("id"));
  const openWizard = useUi((s) => s.openWizard);
  const statuses = useUi((s) => s.statuses);
  const account = accounts.find((a) => a.id === selected) ?? accounts[0];

  return (
    <>
      <Section title="Email accounts" description="Accounts configured on this PC only. Other PCs keep their own configuration.">
        {accounts.map((a) => {
          const st = statuses[a.id];
          return (
            <button
              key={a.id}
              onClick={() => setSelected(a.id)}
              className={cn("-mx-4 flex w-[calc(100%+2rem)] items-center gap-3 px-4 py-3 text-left hover:bg-hover/60", account?.id === a.id && "bg-hover/60")}
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: a.color }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{a.email}</span>
                <span className="block truncate text-xs text-muted">
                  {a.displayName} · {a.imapHost}
                </span>
              </span>
              <span className={cn("text-xs", st?.state === "auth_required" || st?.state === "error" ? "text-danger" : "text-muted")}>
                {!a.syncEnabled ? "Sync off" : st ? `${STATE_LABEL[st.state] ?? st.state}${st.state === "connected" ? ` · ${relativeTime(st.lastSync)}` : ""}` : "Starting"}
              </span>
            </button>
          );
        })}
        <div className="py-3">
          <Button size="sm" variant="outline" icon={<Plus size={14} />} onClick={() => openWizard()}>
            Add account
          </Button>
        </div>
      </Section>
      {account && <AccountDetail key={account.id} account={account} />}
    </>
  );
}

function AccountDetail({ account }: { account: Account }) {
  const qc = useQueryClient();
  const { data: folders = [] } = useFolders(account.id);
  const openWizard = useUi((s) => s.openWizard);
  const status = useUi((s) => s.statuses[account.id]);
  const [replyTo, setReplyTo] = useState(account.replyTo ?? "");

  const save = async (patch: Partial<Account>) => {
    try {
      await api.saveAccount({ ...account, ...patch, password: null, smtpPassword: null });
      void qc.invalidateQueries({ queryKey: keys.accounts });
    } catch (e) {
      toast.error("Could not save account", errorMessage(e));
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: `Remove ${account.email} from this PC?`,
      message: "Its saved password and local cache are deleted from this computer. Messages on the server and other PCs are not affected.",
      confirmLabel: "Remove account",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteAccount(account.id);
      void qc.invalidateQueries();
      toast.success("Account removed");
    } catch (e) {
      toast.error("Could not remove account", errorMessage(e));
    }
  };

  const roles: { role: string; label: string; value: string | null }[] = [
    { role: "sent", label: "Sent", value: account.sentFolder },
    { role: "drafts", label: "Drafts", value: account.draftsFolder },
    { role: "trash", label: "Trash", value: account.trashFolder },
    { role: "junk", label: "Spam", value: account.junkFolder },
    { role: "archive", label: "Archive", value: account.archiveFolder },
  ];

  return (
    <>
      {status?.state === "auth_required" && (
        <div className="mb-4 flex items-center justify-between rounded-lg border border-danger/30 bg-danger/5 px-4 py-3 text-sm">
          <span>The server rejected the saved password for {account.email}.</span>
          <Button size="sm" variant="primary" onClick={() => openWizard(account.id)}>
            Update password
          </Button>
        </div>
      )}
      <Section title={account.email}>
        <Row label="Server settings and password" description={`${account.imapHost}:${account.imapPort} (IMAP) · ${account.smtpHost}:${account.smtpPort} (SMTP)`}>
          <Button size="sm" variant="outline" icon={<Pencil size={14} />} onClick={() => openWizard(account.id)}>
            Edit / test
          </Button>
        </Row>
        <Row label="Reply-To address" description="Optional. Replies go here instead of the sending address.">
          <Input value={replyTo} onChange={(e) => setReplyTo(e.target.value)} onBlur={() => replyTo !== (account.replyTo ?? "") && void save({ replyTo: replyTo || null })} className="w-64" placeholder="none" />
        </Row>
        <Row label="Synchronize this account">
          <Toggle checked={account.syncEnabled} onChange={(v) => void save({ syncEnabled: v })} />
        </Row>
        <Row label="Save sent messages to the server Sent folder" description="Turn off only if your provider stores sent mail automatically (cPanel does not).">
          <Toggle checked={account.saveSentCopy} onChange={(v) => void save({ saveSentCopy: v })} />
        </Row>
        <Row label="Remove account">
          <Button size="sm" variant="ghost" className="text-danger" icon={<Trash2 size={14} />} onClick={() => void remove()}>
            Remove from this PC
          </Button>
        </Row>
      </Section>

      <Section title="Folder mapping" description="Which server folders MLV Mail uses for sent mail, drafts, deleted items, spam and archive. Detected automatically; change if needed.">
        {roles.map((r) => (
          <Row key={r.role} label={r.label}>
            <Select
              className="w-60"
              value={r.value ?? ""}
              onChange={(e) =>
                void api
                  .setFolderRole(account.id, e.target.value, r.role)
                  .then(() => {
                    void qc.invalidateQueries({ queryKey: keys.accounts });
                    void qc.invalidateQueries({ queryKey: ["folders"] });
                  })
                  .catch((err) => toast.error("Could not change mapping", errorMessage(err)))
              }
            >
              <option value="">Not set</option>
              {folders
                .filter((f) => f.selectable && f.role !== "inbox")
                .map((f) => (
                  <option key={f.id} value={f.name}>
                    {f.role ? f.pathDisplay : folderLabel(f)}
                  </option>
                ))}
            </Select>
          </Row>
        ))}
      </Section>

      <SignatureSettings account={account} />
    </>
  );
}

function SignatureSettings({ account }: { account: Account }) {
  const qc = useQueryClient();
  const { data: sigs = [] } = useQuery({ queryKey: keys.signatures(account.id), queryFn: () => api.listSignatures(account.id) });
  const [editing, setEditing] = useState<Signature | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["signatures"] });

  return (
    <Section title="Signatures" description="Signatures are stored on this PC. Roundcube signatures are not copied automatically.">
      {sigs.map((s) => (
        <Row
          key={s.id}
          label={
            <span className="flex items-center gap-2">
              {s.name}
              {s.isDefaultNew && <span className="rounded bg-hover px-1.5 text-2xs text-muted">New messages</span>}
              {s.isDefaultReply && <span className="rounded bg-hover px-1.5 text-2xs text-muted">Replies</span>}
            </span>
          }
        >
          <div className="flex">
            <IconButton size="sm" label="Edit" onClick={() => setEditing(s)}>
              <Pencil size={14} />
            </IconButton>
            <IconButton
              size="sm"
              label="Delete"
              onClick={async () => {
                if (await confirmDialog({ title: `Delete signature “${s.name}”?`, danger: true, confirmLabel: "Delete" })) {
                  await api.deleteSignature(s.id);
                  refresh();
                }
              }}
            >
              <Trash2 size={14} />
            </IconButton>
          </div>
        </Row>
      ))}
      <div className="py-3">
        <Button
          size="sm"
          variant="outline"
          icon={<Plus size={14} />}
          onClick={() =>
            setEditing({
              id: "",
              accountId: account.id,
              name: sigs.length ? `Signature ${sigs.length + 1}` : "Default",
              html: `<p><strong>${account.displayName}</strong><br>Studio MLV<br><a href="mailto:${account.email}">${account.email}</a></p>`,
              isDefaultNew: sigs.length === 0,
              isDefaultReply: sigs.length === 0,
              createdAt: 0,
            })
          }
        >
          New signature
        </Button>
      </div>
      {editing && <SignatureEditor sig={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </Section>
  );
}

function SignatureEditor({ sig, onClose, onSaved }: { sig: Signature; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(sig.name);
  const [html, setHtml] = useState(sig.html);
  const [isNew, setIsNew] = useState(sig.isDefaultNew);
  const [isReply, setIsReply] = useState(sig.isDefaultReply);
  const [saving, setSaving] = useState(false);
  const editor = useMailEditor(sig.html, setHtml, "Name, title, phone, website…");
  useEffect(() => () => editor?.destroy(), [editor]);
  // Styled signatures (inline CSS, buttons) are edited as HTML: the visual
  // editor only keeps simple formatting and would flatten them.
  const [mode, setMode] = useState<"visual" | "html">(() => (isStyled(sig.html) ? "html" : "visual"));
  const switchMode = (next: "visual" | "html") => {
    if (next === mode) return;
    if (next === "visual") editor?.commands.setContent(html, false);
    setMode(next);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={sig.id ? "Edit signature" : "New signature"}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await api.saveSignature({ ...sig, name, html, isDefaultNew: isNew, isDefaultReply: isReply });
                onSaved();
                onClose();
              } catch (e) {
                toast.error("Could not save signature", errorMessage(e));
              } finally {
                setSaving(false);
              }
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3 pb-3">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="flex items-center justify-between">
          <div className="inline-flex rounded-lg border border-border p-0.5 text-xs">
            {(["visual", "html"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => switchMode(m)}
                className={cn(
                  "rounded-md px-2.5 py-1 font-medium transition-colors",
                  mode === m ? "bg-accent-soft text-accent" : "text-muted hover:text-fg",
                )}
              >
                {m === "visual" ? "Visual" : "Edit HTML"}
              </button>
            ))}
          </div>
          {mode === "visual" && isStyled(html) && (
            <span className="text-2xs text-warning">Visual editing may remove custom styling.</span>
          )}
        </div>
        {mode === "html" && (
          <div className="space-y-2">
            <textarea
              value={html}
              onChange={(e) => setHtml(e.target.value)}
              spellCheck={false}
              aria-label="Signature HTML"
              className="selectable h-40 w-full resize-y rounded-lg border border-border bg-surface p-3 font-mono text-xs leading-relaxed focus:border-accent/40 focus:outline-none focus:ring-2 focus:ring-accent/15"
            />
            <div className="text-2xs font-medium uppercase tracking-wide text-muted">Preview</div>
            <div className="max-h-72 overflow-y-auto rounded-lg border border-border bg-white p-3">
              <EmailFrame title="Signature preview" html={html} allowRemote onLink={() => undefined} />
            </div>
          </div>
        )}
        <div className={cn("overflow-hidden rounded-lg border border-border", mode === "html" && "hidden")}>
          <EditorToolbar
            editor={editor}
            extra={
              <IconButton
                size="sm"
                label="Insert logo image"
                onClick={async () => {
                  try {
                    const uri = await api.pickImageDataUri();
                    if (uri) editor?.chain().focus().setImage({ src: uri, alt: "Logo" }).run();
                  } catch (e) {
                    toast.error("Could not insert image", errorMessage(e));
                  }
                }}
              >
                <ImagePlus size={15} />
              </IconButton>
            }
          />
          <div className="max-h-64 overflow-y-auto">
            <MailEditor editor={editor} />
          </div>
        </div>
        <div className="flex gap-5">
          <Checkbox checked={isNew} onChange={setIsNew} label={<span className="flex items-center gap-1"><Star size={12} /> Default for new messages</span>} />
          <Checkbox checked={isReply} onChange={setIsReply} label="Default for replies and forwards" />
        </div>
      </div>
    </Dialog>
  );
}

function isStyled(html: string): boolean {
  return /\sstyle=|<span[\s>]|<table[\s>]/i.test(html);
}
