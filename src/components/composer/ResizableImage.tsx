import Image from "@tiptap/extension-image";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/utils/cn";

const MIN_WIDTH = 40;
const MAX_WIDTH = 1200;

/**
 * Image node with a stored pixel width. Rendered into the outgoing email as
 * both a `width` attribute and inline style, which mail clients respect.
 */
export const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => {
          const attr = el.getAttribute("width");
          const style = (el as HTMLElement).style?.width;
          const n = parseInt(attr ?? style ?? "", 10);
          return Number.isFinite(n) && n > 0 ? n : null;
        },
        renderHTML: (attrs) =>
          attrs.width ? { width: attrs.width, style: `width:${attrs.width}px;max-width:100%;height:auto;` } : {},
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },
}).configure({ inline: true, allowBase64: true });

function ImageView({ node, updateAttributes, selected, deleteNode, editor }: NodeViewProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = (dragWidth ?? (node.attrs.width as number | null)) || null;

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const img = imgRef.current;
    if (!img) return;
    const startX = e.clientX;
    const startW = img.getBoundingClientRect().width;
    const container = img.closest(".ProseMirror") as HTMLElement | null;
    const maxW = Math.min(MAX_WIDTH, container ? container.clientWidth - 40 : MAX_WIDTH);
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let latest = startW;
    const move = (ev: PointerEvent) => {
      latest = Math.round(Math.max(MIN_WIDTH, Math.min(maxW, startW + ev.clientX - startX)));
      setDragWidth(latest);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setDragWidth(null);
      updateAttributes({ width: latest });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  const setSize = (fraction: number | null) => {
    const img = imgRef.current;
    if (!img) return;
    if (fraction === null) return updateAttributes({ width: null });
    const container = img.closest(".ProseMirror") as HTMLElement | null;
    const full = Math.min(img.naturalWidth || MAX_WIDTH, container ? container.clientWidth - 40 : MAX_WIDTH);
    updateAttributes({ width: Math.max(MIN_WIDTH, Math.round(full * fraction)) });
  };

  const editable = editor.isEditable;

  return (
    <NodeViewWrapper as="span" className="relative inline-block max-w-full align-bottom leading-none" data-drag-handle>
      <img
        ref={imgRef}
        src={node.attrs.src as string}
        alt={(node.attrs.alt as string) ?? ""}
        title={(node.attrs.title as string) ?? undefined}
        draggable={false}
        style={{ width: width ? `${width}px` : undefined, maxWidth: "100%", height: "auto" }}
        className={cn("block rounded-sm", selected && editable && "outline outline-2 outline-offset-1 outline-accent")}
      />
      {selected && editable && (
        <>
          <span
            role="slider"
            aria-label="Resize image"
            aria-valuenow={width ?? undefined}
            onPointerDown={startResize}
            className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border-2 border-white bg-accent shadow"
          />
          <span
            contentEditable={false}
            className="absolute left-1 top-1 flex items-center gap-0.5 rounded-md bg-black/70 p-0.5 text-[11px] font-medium text-white shadow"
            onMouseDown={(e) => e.preventDefault()}
          >
            {[
              { label: "Small", f: 0.25 },
              { label: "Medium", f: 0.5 },
              { label: "Large", f: 1 },
            ].map((s) => (
              <button key={s.label} type="button" className="rounded px-1.5 py-0.5 hover:bg-white/20" onClick={() => setSize(s.f)}>
                {s.label}
              </button>
            ))}
            <button type="button" className="rounded px-1.5 py-0.5 hover:bg-white/20" onClick={() => setSize(null)}>
              Original
            </button>
            {width && <span className="px-1 tabular-nums text-white/70">{width}px</span>}
            <button type="button" aria-label="Remove image" className="rounded p-0.5 hover:bg-white/20" onClick={deleteNode}>
              <Trash2 size={12} />
            </button>
          </span>
        </>
      )}
    </NodeViewWrapper>
  );
}
