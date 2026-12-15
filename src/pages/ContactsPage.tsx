import { Download, Mail, Plus, Search, Trash2, Upload, UserRound } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { cn } from "@/utils/cn";
import { Avatar, EmptyState } from "@/components/common/Feedback";
import { Button, IconButton } from "@/components/common/Button";
import { Field, Input, Textarea } from "@/components/common/Field";
import { confirmDialog } from "@/components/common/Dialog";
import { MenuButton } from "@/components/common/Menu";
import { openNewComposer } from "@/components/composer/composeHelpers";
import type { Contact } from "@/types";

const schema = z.object({
  name: z.string().trim(),
  emails: z
    .string()
    .refine((s) => splitEmails(s).every((e) => z.string().email().safeParse(e).success), "One of the addresses is not valid"),
  organization: z.string(),
  phone: z.string(),
  notes: z.string(),
});
type Form = z.infer<typeof schema>;

function splitEmails(s: string): string[] {
  return s.split(/[\s,;]+/).map((e) => e.trim()).filter(Boolean);
}

const emptyContact = (): Contact => ({ id: "", name: "", emailsJson: "[]", organization: null, phone: null, notes: null, createdAt: 0, updatedAt: 0 });
const emailsOf = (c: Contact): string[] => {
  try {
    return JSON.parse(c.emailsJson) as string[];
  } catch {
    return [];
  }
};

export function ContactsPage() {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Contact | null>(null);
  const qc = useQueryClient();
  const { data: contacts = [] } = useQuery({ queryKey: ["contacts", query], queryFn: () => api.listContacts(query) });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["contacts"] });

  return (
    <div className="flex h-full bg-surface">
      <div className="flex w-[340px] shrink-0 flex-col border-r border-border">
        <div className="space-y-2 border-b border-border p-3">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 font-display text-[15px] font-semibold">Contacts</h2>
            <MenuButton
              label="Import or export"
              className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs text-muted hover:bg-hover hover:text-fg"
              items={[
                {
                  label: "Import vCard or CSV…",
                  icon: <Upload size={14} />,
                  onSelect: () =>
                    void api
                      .importContacts()
                      .then((r) => {
                        if (r) toast.success(`Imported ${r.imported} contacts`, r.skipped ? `${r.skipped} duplicates skipped` : undefined);
                        refresh();
                      })
                      .catch((e) => toast.error("Import failed", errorMessage(e))),
                },
                { label: "Export as vCard…", icon: <Download size={14} />, onSelect: () => void api.exportContacts("vcf").then((p) => p && toast.success("Contacts exported", p)) },
                { label: "Export as CSV…", icon: <Download size={14} />, onSelect: () => void api.exportContacts("csv").then((p) => p && toast.success("Contacts exported", p)) },
              ]}
            >
              Import / Export
            </MenuButton>
            <IconButton size="sm" label="New contact" onClick={() => setSelected(emptyContact())}>
              <Plus size={15} />
            </IconButton>
          </div>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search contacts" className="pl-8" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {contacts.length === 0 ? (
            <EmptyState
              icon={<UserRound size={28} strokeWidth={1.2} />}
              title={query ? "No matches" : "No contacts yet"}
              description="Add contacts here or import a vCard exported from Roundcube (Contacts → Export)."
            />
          ) : (
            contacts.map((c) => {
              const emails = emailsOf(c);
              return (
                <button
                  key={c.id}
                  onClick={() => setSelected(c)}
                  className={cn("flex w-full items-center gap-3 border-b border-border/60 px-3 py-2.5 text-left hover:bg-hover/60", selected?.id === c.id && "bg-selected")}
                >
                  <Avatar name={c.name || emails[0] || "?"} seed={emails[0]} size={30} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{c.name || emails[0]}</span>
                    <span className="block truncate text-xs text-muted">{[emails[0], c.organization].filter(Boolean).join(" · ")}</span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto">
        {selected ? (
          <ContactForm key={selected.id || "new"} contact={selected} onSaved={(c) => { setSelected(c); refresh(); }} onDeleted={() => { setSelected(null); refresh(); }} />
        ) : (
          <EmptyState icon={<UserRound size={36} strokeWidth={1.2} />} title="Select a contact" />
        )}
      </div>
    </div>
  );
}

function ContactForm({ contact, onSaved, onDeleted }: { contact: Contact; onSaved: (c: Contact) => void; onDeleted: () => void }) {
  const { register, handleSubmit, formState } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: contact.name,
      emails: emailsOf(contact).join(", "),
      organization: contact.organization ?? "",
      phone: contact.phone ?? "",
      notes: contact.notes ?? "",
    },
  });
  const emails = emailsOf(contact);
  const submit = handleSubmit(async (v) => {
    try {
      const saved = await api.saveContact({
        ...contact,
        name: v.name,
        emailsJson: JSON.stringify(splitEmails(v.emails)),
        organization: v.organization || null,
        phone: v.phone || null,
        notes: v.notes || null,
      });
      toast.success("Contact saved");
      onSaved(saved);
    } catch (e) {
      toast.error("Could not save contact", errorMessage(e));
    }
  });

  return (
    <form className="mx-auto max-w-xl space-y-4 px-8 py-8" onSubmit={(e) => void submit(e)}>
      <div className="flex items-center gap-4">
        <Avatar name={contact.name || emails[0] || "New contact"} seed={emails[0]} size={52} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-lg font-semibold">{contact.name || (contact.id ? emails[0] : "New contact")}</div>
          {contact.organization && <div className="text-sm text-muted">{contact.organization}</div>}
        </div>
        {emails[0] && (
          <Button type="button" variant="outline" size="sm" icon={<Mail size={14} />} onClick={() => void openNewComposer({ to: [{ name: contact.name || null, email: emails[0] ?? "" }] })}>
            Write
          </Button>
        )}
      </div>
      <Field label="Name">
        <Input {...register("name")} data-autofocus />
      </Field>
      <Field label="Email addresses" hint="Separate multiple addresses with commas" error={formState.errors.emails?.message}>
        <Input {...register("emails")} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Organization">
          <Input {...register("organization")} />
        </Field>
        <Field label="Phone">
          <Input {...register("phone")} />
        </Field>
      </div>
      <Field label="Notes">
        <Textarea rows={4} {...register("notes")} />
      </Field>
      <div className="flex justify-between pt-2">
        {contact.id ? (
          <Button
            type="button"
            variant="ghost"
            className="text-danger"
            icon={<Trash2 size={14} />}
            onClick={async () => {
              if (await confirmDialog({ title: "Delete this contact?", danger: true, confirmLabel: "Delete" })) {
                await api.deleteContact(contact.id);
                onDeleted();
              }
            }}
          >
            Delete
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" variant="primary" loading={formState.isSubmitting}>
          Save
        </Button>
      </div>
    </form>
  );
}
