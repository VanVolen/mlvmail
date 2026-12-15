import { useState } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Input } from "./Field";

export function PromptDialog({
  title,
  initial,
  placeholder,
  submitLabel = "Save",
  onSubmit,
  onCancel,
}: {
  title: string;
  initial: string;
  placeholder?: string;
  submitLabel?: string;
  onSubmit: (value: string) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!value.trim()) return;
    setBusy(true);
    try {
      await onSubmit(value.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onCancel}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!value.trim()} onClick={() => void submit()}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form
        className="pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Input value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} data-autofocus />
      </form>
    </Dialog>
  );
}
