import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import TextAlign from "@tiptap/extension-text-align";
import Placeholder from "@tiptap/extension-placeholder";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Table as TableIcon,
  ImagePlus,
  Underline as UnderlineIcon,
  Undo2,
  Redo2,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/utils/cn";
import { PromptDialog } from "@/components/common/PromptDialog";
import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { ResizableImage } from "./ResizableImage";
import { SignatureBlock } from "./SignatureBlock";

/** Largest image embedded directly in a message; bigger ones should be attachments. */
const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;

export function useMailEditor(initialHtml: string, onChange: (html: string) => void, placeholder = "Write your message…") {
  return useEditor({
    extensions: [
      StarterKit.configure({ heading: false, codeBlock: false, code: false }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true, protocols: ["mailto"], HTMLAttributes: { rel: "noopener noreferrer" } }),
      TextAlign.configure({ types: ["paragraph"] }),
      Placeholder.configure({ placeholder }),
      ResizableImage,
      SignatureBlock,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    content: initialHtml,
    editorProps: {
      attributes: { class: "composer-content selectable", "aria-label": "Message body", spellcheck: "true" },
      // Pasted images (screenshots, copied pictures) become inline images.
      handlePaste: (view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
        if (!files.length) return false;
        event.preventDefault();
        for (const file of files) {
          if (file.size > MAX_INLINE_IMAGE_BYTES) {
            toast.warning("Image too large to paste", "Attach it as a file instead (paperclip).");
            continue;
          }
          const reader = new FileReader();
          reader.onload = () => {
            const node = view.state.schema.nodes.image?.create({ src: reader.result as string });
            if (node) view.dispatch(view.state.tr.replaceSelectionWith(node));
          };
          reader.readAsDataURL(file);
        }
        return true;
      },
    },
    onUpdate: ({ editor }) => onChange(editor.getHTML()),
  });
}

function Btn({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 w-7 items-center justify-center rounded text-muted transition-colors hover:bg-hover hover:text-fg",
        active && "bg-hover text-fg",
      )}
    >
      {children}
    </button>
  );
}

export function EditorToolbar({ editor, extra }: { editor: Editor | null; extra?: ReactNode }) {
  const [linkPrompt, setLinkPrompt] = useState(false);
  const [, force] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const update = () => force((n) => n + 1);
    editor.on("selectionUpdate", update);
    editor.on("transaction", update);
    return () => {
      editor.off("selectionUpdate", update);
      editor.off("transaction", update);
    };
  }, [editor]);
  if (!editor) return null;
  const c = () => editor.chain().focus();
  const sep = <span className="mx-1 h-4 w-px bg-border" />;
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-border px-3 py-1">
      <Btn label="Bold (Ctrl+B)" active={editor.isActive("bold")} onClick={() => c().toggleBold().run()}>
        <Bold size={15} />
      </Btn>
      <Btn label="Italic (Ctrl+I)" active={editor.isActive("italic")} onClick={() => c().toggleItalic().run()}>
        <Italic size={15} />
      </Btn>
      <Btn label="Underline (Ctrl+U)" active={editor.isActive("underline")} onClick={() => c().toggleUnderline().run()}>
        <UnderlineIcon size={15} />
      </Btn>
      {sep}
      <Btn label="Bulleted list" active={editor.isActive("bulletList")} onClick={() => c().toggleBulletList().run()}>
        <List size={15} />
      </Btn>
      <Btn label="Numbered list" active={editor.isActive("orderedList")} onClick={() => c().toggleOrderedList().run()}>
        <ListOrdered size={15} />
      </Btn>
      <Btn label="Quote" active={editor.isActive("blockquote")} onClick={() => c().toggleBlockquote().run()}>
        <Quote size={15} />
      </Btn>
      {sep}
      <Btn label="Align left" active={editor.isActive({ textAlign: "left" })} onClick={() => c().setTextAlign("left").run()}>
        <AlignLeft size={15} />
      </Btn>
      <Btn label="Center" active={editor.isActive({ textAlign: "center" })} onClick={() => c().setTextAlign("center").run()}>
        <AlignCenter size={15} />
      </Btn>
      <Btn label="Align right" active={editor.isActive({ textAlign: "right" })} onClick={() => c().setTextAlign("right").run()}>
        <AlignRight size={15} />
      </Btn>
      {sep}
      <Btn label="Insert link" active={editor.isActive("link")} onClick={() => setLinkPrompt(true)}>
        <LinkIcon size={15} />
      </Btn>
      <Btn
        label="Insert image (or paste one)"
        onClick={() =>
          void api
            .pickImageDataUri(8192)
            .then((uri) => uri && c().setImage({ src: uri }).run())
            .catch((e) => toast.error("Could not insert image", errorMessage(e)))
        }
      >
        <ImagePlus size={15} />
      </Btn>
      <Btn label="Insert table" onClick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: false }).run()}>
        <TableIcon size={15} />
      </Btn>
      <Btn label="Clear formatting" onClick={() => c().unsetAllMarks().clearNodes().run()}>
        <RemoveFormatting size={15} />
      </Btn>
      {sep}
      <Btn label="Undo (Ctrl+Z)" onClick={() => c().undo().run()}>
        <Undo2 size={15} />
      </Btn>
      <Btn label="Redo (Ctrl+Y)" onClick={() => c().redo().run()}>
        <Redo2 size={15} />
      </Btn>
      <div className="flex-1" />
      {extra}
      {linkPrompt && (
        <PromptDialog
          title="Insert link"
          initial={(editor.getAttributes("link").href as string | undefined) ?? "https://"}
          submitLabel="Apply"
          onCancel={() => setLinkPrompt(false)}
          onSubmit={(url) => {
            const ok = /^(https?:\/\/|mailto:)/i.test(url);
            if (ok) c().extendMarkRange("link").setLink({ href: url }).run();
            else if (!url) c().unsetLink().run();
            setLinkPrompt(false);
          }}
        />
      )}
    </div>
  );
}

export function MailEditor({ editor, className }: { editor: Editor | null; className?: string }) {
  return <EditorContent editor={editor} className={cn("min-h-0 flex-1 overflow-y-auto", className)} />;
}
