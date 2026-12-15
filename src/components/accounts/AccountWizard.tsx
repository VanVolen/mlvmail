import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, ChevronLeft, Lock, Search, ServerCog, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { useAccounts, useSettings, useUpdateSettings } from "@/hooks/useMail";
import { api, errorMessage } from "@/services/api";
import { useUi } from "@/stores/ui";
import { toast } from "@/stores/toast";
import { cn } from "@/utils/cn";
import { Button } from "@/components/common/Button";
import { Dialog } from "@/components/common/Dialog";
import { Checkbox, Field, Input, Select } from "@/components/common/Field";
import { Spinner } from "@/components/common/Feedback";
import type { Account, AccountInput, ConnectionTest } from "@/types";

const COLORS = ["#A52C38", "#2E5E9E", "#2E7D6B", "#B5651D", "#6B4FA0", "#555B66"];

const identitySchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  displayName: z.string().trim().min(1, "Enter the name recipients will see"),
  password: z.string().min(1, "Enter the mailbox password"),
});

const serverSchema = z.object({
  imapHost: z.string().trim().min(3, "Required").regex(/^[a-z0-9.-]+$/i, "Host name only, no spaces or slashes"),
  imapPort: z.coerce.number().int().min(1).max(65535),
  imapSecurity: z.enum(["tls", "starttls"]),
  imapUsername: z.string().trim().min(1, "Required"),
  smtpHost: z.string().trim().min(3, "Required").regex(/^[a-z0-9.-]+$/i, "Host name only, no spaces or slashes"),
  smtpPort: z.coerce.number().int().min(1).max(65535),
  smtpSecurity: z.enum(["tls", "starttls"]),
  smtpUsername: z.string().trim().min(1, "Required"),
  smtpSeparatePassword: z.boolean(),
  smtpPassword: z.string(),
});

type Identity = z.infer<typeof identitySchema>;
type Servers = z.infer<typeof serverSchema>;
type Step = "identity" | "discover" | "servers" | "test" | "done";

export function AccountWizard() {
  const wizard = useUi((s) => s.wizard);
  const close = useUi((s) => s.closeWizard);
  const { data: accounts = [] } = useAccounts();
  const editing = accounts.find((a) => a.id === wizard.accountId) ?? null;
  if (!wizard.open) return null;
  return <WizardBody key={wizard.accountId ?? "new"} existing={editing} onClose={close} firstAccount={accounts.length === 0} />;
}

function WizardBody({ existing, onClose, firstAccount }: { existing: Account | null; onClose: () => void; firstAccount: boolean }) {
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  const updateSettings = useUpdateSettings();
  const [step, setStep] = useState<Step>(existing ? "servers" : "identity");
  const [identity, setIdentity] = useState<Identity | null>(
    existing ? { email: existing.email, displayName: existing.displayName, password: "" } : null,
  );
  const [discoverySource, setDiscoverySource] = useState<string | null>(null);
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Account | null>(null);
  const [autostart, setAutostart] = useState(true);
  const [color, setColor] = useState(existing?.color ?? "#A52C38");

  const idForm = useForm<Identity>({
    resolver: zodResolver(existing ? identitySchema.extend({ password: z.string() }) : identitySchema),
    defaultValues: identity ?? { email: "", displayName: "", password: "" },
  });

  const srvForm = useForm<Servers>({
    resolver: zodResolver(serverSchema),
    defaultValues: existing
      ? {
          imapHost: existing.imapHost,
          imapPort: existing.imapPort,
          imapSecurity: existing.imapSecurity,
          imapUsername: existing.imapUsername,
          smtpHost: existing.smtpHost,
          smtpPort: existing.smtpPort,
          smtpSecurity: existing.smtpSecurity,
          smtpUsername: existing.smtpUsername,
          smtpSeparatePassword: existing.smtpSeparatePassword,
          smtpPassword: "",
        }
      : {
          imapHost: "",
          imapPort: 993,
          imapSecurity: "tls",
          imapUsername: "",
          smtpHost: "",
          smtpPort: 465,
          smtpSecurity: "tls",
          smtpUsername: "",
          smtpSeparatePassword: false,
          smtpPassword: "",
        },
  });

  const buildInput = (): AccountInput => {
    const s = srvForm.getValues();
    const id = identity ?? idForm.getValues();
    return {
      id: existing?.id ?? null,
      email: id.email.trim(),
      displayName: id.displayName.trim(),
      password: id.password || null,
      imapHost: s.imapHost.trim(),
      imapPort: Number(s.imapPort),
      imapSecurity: s.imapSecurity,
      imapUsername: s.imapUsername.trim(),
      smtpHost: s.smtpHost.trim(),
      smtpPort: Number(s.smtpPort),
      smtpSecurity: s.smtpSecurity,
      smtpUsername: s.smtpUsername.trim(),
      smtpSeparatePassword: s.smtpSeparatePassword,
      smtpPassword: s.smtpSeparatePassword ? s.smtpPassword || null : null,
      color,
      replyTo: existing?.replyTo ?? null,
      notifyEnabled: existing?.notifyEnabled ?? true,
      syncEnabled: existing?.syncEnabled ?? true,
      saveSentCopy: existing?.saveSentCopy ?? true,
      sentFolder: existing?.sentFolder ?? null,
      draftsFolder: existing?.draftsFolder ?? null,
      trashFolder: existing?.trashFolder ?? null,
      junkFolder: existing?.junkFolder ?? null,
      archiveFolder: existing?.archiveFolder ?? null,
    };
  };

  // Step 2: discovery
  useEffect(() => {
    if (step !== "discover" || !identity) return;
    let cancelled = false;
    void (async () => {
      try {
        const cfg = await api.discoverSettings(identity.email);
        if (cancelled) return;
        const local = identity.email.split("@")[0] ?? identity.email;
        if (cfg) {
          const user = cfg.usernameStyle === "local" ? local : identity.email;
          srvForm.reset({
            imapHost: cfg.imapHost,
            imapPort: cfg.imapPort,
            imapSecurity: cfg.imapSecurity,
            imapUsername: user,
            smtpHost: cfg.smtpHost,
            smtpPort: cfg.smtpPort,
            smtpSecurity: cfg.smtpSecurity,
            smtpUsername: user,
            smtpSeparatePassword: false,
            smtpPassword: "",
          });
          setDiscoverySource(cfg.source);
        } else {
          srvForm.setValue("imapUsername", identity.email);
          srvForm.setValue("smtpUsername", identity.email);
          setDiscoverySource(null);
        }
      } catch {
        srvForm.setValue("imapUsername", identity.email);
        srvForm.setValue("smtpUsername", identity.email);
      }
      if (!cancelled) setStep("servers");
    })();
    return () => {
      cancelled = true;
    };
  }, [step, identity, srvForm]);

  const runTest = async () => {
    setStep("test");
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testAccount(buildInput()));
    } catch (e) {
      setTest({
        imapOk: false,
        imapError: errorMessage(e),
        imapErrorCode: "other",
        folderCount: 0,
        capabilities: null,
        smtpOk: false,
        smtpError: null,
        smtpErrorCode: null,
      });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const account = await api.saveAccount(buildInput());
      if (firstAccount && settings && !settings.onboardingDone) {
        try {
          await api.setAutostart(autostart);
        } catch (e) {
          toast.warning("Could not change startup setting", errorMessage(e));
        }
        updateSettings.mutate({ ...settings, onboardingDone: true });
      }
      await qc.invalidateQueries({ queryKey: ["accounts"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      setSaved(account);
      setStep("done");
    } catch (e) {
      toast.error("Could not save account", errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const title = existing ? `Edit ${existing.email}` : "Add email account";
  const stepIndex = { identity: 0, discover: 1, servers: 1, test: 2, done: 3 }[step];

  return (
    <Dialog open onClose={onClose} title={title} className="max-w-xl" dismissable={step !== "discover"}>
      {!existing && (
        <ol className="mb-4 flex items-center gap-2 text-2xs font-medium uppercase tracking-wide text-subtle">
          {["Account", "Servers", "Test", "Done"].map((s, i) => (
            <li key={s} className="flex items-center gap-2">
              <span
                className={cn(
                  "flex h-5 w-5 items-center justify-center rounded-full border text-[10px]",
                  i < stepIndex ? "border-accent bg-accent text-white" : i === stepIndex ? "border-accent text-accent" : "border-border",
                )}
              >
                {i + 1}
              </span>
              <span className={cn(i === stepIndex && "text-fg")}>{s}</span>
              {i < 3 && <span className="h-px w-6 bg-border" />}
            </li>
          ))}
        </ol>
      )}

      {step === "identity" && (
        <form
          className="space-y-3 pb-4"
          onSubmit={idForm.handleSubmit((v) => {
            setIdentity(v);
            setStep("discover");
          })}
        >
          <Field label="Email address" error={idForm.formState.errors.email?.message}>
            <Input {...idForm.register("email")} placeholder="info@studiomlv.me" autoComplete="off" data-autofocus />
          </Field>
          <Field label="Your name" hint="Shown to recipients, e.g. “Studio MLV” or your full name" error={idForm.formState.errors.displayName?.message}>
            <Input {...idForm.register("displayName")} placeholder="Studio MLV" />
          </Field>
          <Field
            label="Password"
            hint={
              <span className="flex items-center gap-1">
                <Lock size={11} /> Stored in Windows Credential Manager, never in plain text.
              </span>
            }
            error={idForm.formState.errors.password?.message}
          >
            <Input type="password" {...idForm.register("password")} autoComplete="new-password" />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Continue
            </Button>
          </div>
        </form>
      )}

      {step === "discover" && (
        <div className="flex flex-col items-center gap-3 py-10 text-sm text-muted">
          <Search size={22} className="text-subtle" />
          <div className="flex items-center gap-2">
            <Spinner size={14} /> Looking up mail server settings…
          </div>
          <p className="max-w-sm text-center text-xs text-subtle">
            Only secure (TLS) configurations published over HTTPS or presenting a valid certificate are suggested. You can review everything next.
          </p>
        </div>
      )}

      {step === "servers" && (
        <form className="space-y-4 pb-4" onSubmit={srvForm.handleSubmit(() => void runTest())}>
          {existing && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Your name">
                <Input {...idForm.register("displayName")} onChange={(e) => setIdentity({ ...(identity as Identity), displayName: e.target.value })} />
              </Field>
              <Field label="New password" hint="Leave empty to keep the saved password">
                <Input type="password" autoComplete="new-password" onChange={(e) => setIdentity({ ...(identity as Identity), password: e.target.value })} />
              </Field>
            </div>
          )}
          <div
            className={cn(
              "flex items-start gap-2 rounded-lg px-3 py-2 text-xs",
              discoverySource ? "bg-success/10 text-success" : "bg-hover text-muted",
            )}
          >
            <ServerCog size={14} className="mt-0.5 shrink-0" />
            {existing
              ? "Changing servers restarts synchronization for this account."
              : discoverySource
                ? `Settings found (${discoverySource === "probe" ? "secure server detected" : "published configuration"}). Please verify them against cPanel → Email Accounts → Connect Devices.`
                : "Settings could not be found automatically. Copy them from cPanel → Email Accounts → Connect Devices (use the “Secure SSL/TLS” settings)."}
          </div>
          <ServerFields form={srvForm} kind="imap" />
          <ServerFields form={srvForm} kind="smtp" />
          <div className="space-y-2">
            <Checkbox
              checked={srvForm.watch("smtpSeparatePassword")}
              onChange={(v) => srvForm.setValue("smtpSeparatePassword", v)}
              label="Outgoing server uses a different password"
            />
            {srvForm.watch("smtpSeparatePassword") && (
              <Input type="password" placeholder="SMTP password" {...srvForm.register("smtpPassword")} autoComplete="new-password" />
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted">Account color</span>
            {COLORS.map((c) => (
              <button
                type="button"
                key={c}
                onClick={() => setColor(c)}
                aria-label={`Color ${c}`}
                className={cn("h-5 w-5 rounded-full ring-offset-2 ring-offset-surface", color === c && "ring-2 ring-fg/40")}
                style={{ background: c }}
              />
            ))}
          </div>
          <div className="flex justify-between gap-2 pt-1">
            {!existing ? (
              <Button type="button" variant="ghost" icon={<ChevronLeft size={14} />} onClick={() => setStep("identity")}>
                Back
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" variant="primary">
              Test connection
            </Button>
          </div>
        </form>
      )}

      {step === "test" && (
        <div className="space-y-3 pb-4">
          <TestRow
            label="Incoming mail (IMAP)"
            running={testing}
            ok={test?.imapOk}
            detail={
              test?.imapOk
                ? `Signed in · ${test.folderCount} folders · ${test.capabilities?.idle ? "push notifications (IDLE) supported" : "IDLE not supported — will poll"}`
                : test?.imapError
            }
          />
          <TestRow
            label="Outgoing mail (SMTP)"
            running={testing}
            ok={test?.smtpOk}
            detail={test?.smtpOk ? "Signed in successfully. No message was sent." : test?.smtpError}
          />
          {firstAccount && !existing && test?.imapOk && test.smtpOk && (
            <div className="rounded-lg bg-hover px-3 py-2">
              <Checkbox checked={autostart} onChange={setAutostart} label="Start MLV Mail automatically when Windows starts" />
              <p className="mt-1 text-2xs text-muted">Needed to receive new-mail notifications without opening the app manually. You can change this in Settings.</p>
            </div>
          )}
          <div className="flex justify-between gap-2 pt-1">
            <Button variant="ghost" icon={<ChevronLeft size={14} />} onClick={() => setStep("servers")}>
              Back
            </Button>
            <div className="flex gap-2">
              {test && (!test.imapOk || !test.smtpOk) && (
                <Button variant="outline" onClick={() => void runTest()} disabled={testing}>
                  Retry
                </Button>
              )}
              <Button variant="primary" loading={saving} disabled={testing || !test?.imapOk} onClick={() => void save()}>
                {test && !test.smtpOk && test.imapOk ? "Save anyway" : "Save account"}
              </Button>
            </div>
          </div>
          {test && test.imapOk && !test.smtpOk && (
            <p className="text-2xs text-warning">Reading mail works, but sending will fail until the SMTP settings are corrected.</p>
          )}
        </div>
      )}

      {step === "done" && saved && (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <CheckCircle2 size={34} className="text-success" />
          <div className="text-sm font-medium">{saved.email} is ready</div>
          <p className="max-w-sm text-xs text-muted">
            Your folders are being downloaded. Existing messages are treated as already seen, so you will only be notified about new mail.
          </p>
          <div className="flex gap-2 pt-2">
            <Button
              variant="outline"
              onClick={() =>
                void api
                  .sendTestEmail(saved.id)
                  .then(() => toast.success("Test message sent", `Check the inbox of ${saved.email}.`))
                  .catch((e) => toast.error("Test message failed", errorMessage(e)))
              }
            >
              Send a test email to myself
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function ServerFields({ form, kind }: { form: ReturnType<typeof useForm<Servers>>; kind: "imap" | "smtp" }) {
  const p = kind;
  const errs = form.formState.errors;
  const security = form.watch(`${p}Security`);
  const onSecurity = (v: "tls" | "starttls") => {
    form.setValue(`${p}Security`, v);
    const port = Number(form.getValues(`${p}Port`));
    if (kind === "imap" && (port === 993 || port === 143)) form.setValue("imapPort", v === "tls" ? 993 : 143);
    if (kind === "smtp" && (port === 465 || port === 587)) form.setValue("smtpPort", v === "tls" ? 465 : 587);
  };
  return (
    <fieldset className="grid grid-cols-[1fr_88px_120px] gap-2">
      <legend className="mb-1 text-xs font-semibold text-fg">{kind === "imap" ? "Incoming (IMAP)" : "Outgoing (SMTP)"}</legend>
      <Field label="Server" error={errs[`${p}Host`]?.message}>
        <Input {...form.register(`${p}Host`)} placeholder="mail.studiomlv.me" />
      </Field>
      <Field label="Port" error={errs[`${p}Port`]?.message}>
        <Input type="number" {...form.register(`${p}Port`)} />
      </Field>
      <Field label="Security">
        <Select value={security} onChange={(e) => onSecurity(e.target.value as "tls" | "starttls")}>
          <option value="tls">SSL/TLS</option>
          <option value="starttls">STARTTLS</option>
        </Select>
      </Field>
      <Field label="Username" className="col-span-3" error={errs[`${p}Username`]?.message}>
        <Input {...form.register(`${p}Username`)} placeholder="Usually the full email address" />
      </Field>
    </fieldset>
  );
}

function TestRow({ label, running, ok, detail }: { label: string; running: boolean; ok?: boolean | undefined; detail?: string | null | undefined }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border p-3">
      <div className="mt-0.5">
        {running ? <Spinner size={16} className="text-muted" /> : ok ? <CheckCircle2 size={16} className="text-success" /> : <XCircle size={16} className="text-danger" />}
      </div>
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className={cn("selectable break-words text-xs", ok ? "text-muted" : "text-danger")}>{running ? "Testing…" : detail}</div>
      </div>
    </div>
  );
}
