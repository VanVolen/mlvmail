import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useEffect } from "react";
import { useAccounts, useFolders, useSettings } from "@/hooks/useMail";
import { useUi } from "@/stores/ui";
import { Button } from "@/components/common/Button";
import { Dialog } from "@/components/common/Dialog";
import { Checkbox, Field, Input, Select } from "@/components/common/Field";
import { folderLabel } from "@/components/messages/messageMenus";
import type { SearchQuery } from "@/types";

const schema = z
  .object({
    text: z.string(),
    from: z.string(),
    to: z.string(),
    subject: z.string(),
    accountId: z.string(),
    folderId: z.string(),
    dateFrom: z.string(),
    dateTo: z.string(),
    hasAttachment: z.boolean(),
    unread: z.boolean(),
    flagged: z.boolean(),
    server: z.boolean(),
  })
  .refine((v) => !v.dateFrom || !v.dateTo || v.dateFrom <= v.dateTo, { message: "Start date is after end date", path: ["dateTo"] });

type Form = z.infer<typeof schema>;

const toUnix = (d: string) => (d ? Math.floor(new Date(`${d}T00:00:00`).getTime() / 1000) : null);

export function AdvancedSearch({ onSearch }: { onSearch: (q: SearchQuery) => void }) {
  const open = useUi((s) => s.advancedSearchOpen);
  const setOpen = useUi((s) => s.setAdvancedSearchOpen);
  const { data: accounts = [] } = useAccounts();
  const { data: folders = [] } = useFolders(null);
  const { register, handleSubmit, watch, setValue, reset, formState } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: {
      text: "",
      from: "",
      to: "",
      subject: "",
      accountId: "",
      folderId: "",
      dateFrom: "",
      dateTo: "",
      hasAttachment: false,
      unread: false,
      flagged: false,
      server: true,
    },
  });
  const accountId = watch("accountId");
  const view = useUi((s) => s.view);
  const { data: settings } = useSettings();

  // Start from the open folder, matching quick search, unless the user
  // chose to search all folders by default.
  useEffect(() => {
    if (!open) return;
    const inFolder = view.kind === "folder" && (settings?.searchScope ?? "folder") === "folder";
    setValue("accountId", view.kind === "folder" ? view.accountId : "");
    setValue("folderId", inFolder ? String(view.folderId) : "");
  }, [open, view, settings?.searchScope, setValue]);

  const folderOptions = folders.filter((f) => f.selectable && (!accountId || f.accountId === accountId));

  const submit = handleSubmit((v) => {
    onSearch({
      text: v.text || undefined,
      from: v.from || undefined,
      to: v.to || undefined,
      subject: v.subject || undefined,
      accountId: v.accountId || null,
      folderId: v.folderId ? Number(v.folderId) : null,
      dateFrom: toUnix(v.dateFrom),
      dateTo: toUnix(v.dateTo),
      hasAttachment: v.hasAttachment,
      unread: v.unread,
      flagged: v.flagged,
      server: v.server,
    });
    setOpen(false);
  });

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title="Advanced search"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={() => reset()}>
            Reset
          </Button>
          <Button variant="primary" onClick={() => void submit()}>
            Search
          </Button>
        </>
      }
    >
      <form className="grid grid-cols-2 gap-3 pb-2" onSubmit={(e) => void submit(e)}>
        <Field label="Contains" className="col-span-2">
          <Input {...register("text")} placeholder="Words in subject, sender or body" data-autofocus />
        </Field>
        <Field label="From">
          <Input {...register("from")} />
        </Field>
        <Field label="To">
          <Input {...register("to")} />
        </Field>
        <Field label="Subject" className="col-span-2">
          <Input {...register("subject")} placeholder="e.g. project name" />
        </Field>
        <Field label="Account">
          <Select
            {...register("accountId")}
            onChange={(e) => {
              setValue("accountId", e.target.value);
              setValue("folderId", "");
            }}
          >
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Folder">
          <Select {...register("folderId")}>
            <option value="">All folders</option>
            {folderOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {folderLabel(f)}
                {accounts.length > 1 && !accountId ? ` (${accounts.find((a) => a.id === f.accountId)?.email ?? ""})` : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Date from">
          <Input type="date" {...register("dateFrom")} />
        </Field>
        <Field label="Date to" error={formState.errors.dateTo?.message}>
          <Input type="date" {...register("dateTo")} />
        </Field>
        <div className="col-span-2 flex flex-wrap gap-4 pt-1">
          <Checkbox checked={watch("hasAttachment")} onChange={(v) => setValue("hasAttachment", v)} label="Has attachment" />
          <Checkbox checked={watch("unread")} onChange={(v) => setValue("unread", v)} label="Unread" />
          <Checkbox checked={watch("flagged")} onChange={(v) => setValue("flagged", v)} label="Flagged" />
        </div>
        <div className="col-span-2 rounded bg-hover px-3 py-2">
          <Checkbox
            checked={watch("server")}
            onChange={(v) => setValue("server", v)}
            label="Search on the mail server (complete, slower)"
          />
          <p className="mt-1 text-2xs text-muted">
            When off, only messages already downloaded to this PC are searched.
          </p>
        </div>
      </form>
    </Dialog>
  );
}
