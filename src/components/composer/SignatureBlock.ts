import { Node } from "@tiptap/core";

const DROP_TAGS = "script,style,iframe,frame,object,embed,link,meta,base,form,input,button,textarea,select,svg,math,template";
const SAFE_URL = /^(https?:|mailto:|tel:|data:image\/(png|jpe?g|gif|webp);|#)/i;

/**
 * Second line of defence for signature HTML (it is already sanitised when
 * saved, but a pasted or restored block could contain anything). Parsed in an
 * inert document, so nothing runs while it is cleaned.
 */
export function cleanSignatureHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  doc.body.querySelectorAll(DROP_TAGS).forEach((el) => el.remove());
  doc.body.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "formaction") el.removeAttribute(attr.name);
      else if ((name === "href" || name === "src") && !SAFE_URL.test(attr.value.trim())) el.removeAttribute(attr.name);
      else if (name === "style" && /expression\(|url\(\s*['"]?\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
    }
  });
  return doc.body.innerHTML;
}

/**
 * The signature inside the composer, kept as one untouchable block.
 *
 * The mail editor only understands simple formatting, so styled signatures
 * (logos, coloured buttons, inline CSS) would be flattened if they were
 * parsed into ordinary paragraphs. This node stores the signature's HTML
 * as-is and writes it back unchanged when the message is sent or saved.
 * The HTML comes from the app's own signature store, where it has already
 * been sanitised.
 */
export const SignatureBlock = Node.create({
  name: "signature",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      html: {
        default: "",
        parseHTML: (el) => cleanSignatureHtml((el as HTMLElement).innerHTML),
        rendered: false,
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-signature]", priority: 100 }];
  },

  renderHTML({ node }) {
    const dom = document.createElement("div");
    dom.setAttribute("data-signature", "true");
    dom.innerHTML = cleanSignatureHtml(node.attrs.html as string);
    return dom;
  },

  // Plain-text part of the mail: conventional "-- " separator, then the text.
  renderText({ node }) {
    const withBreaks = (node.attrs.html as string).replace(/<\/p>|<br\s*\/?>/gi, "$&\n");
    const doc = new DOMParser().parseFromString(`<body>${withBreaks}</body>`, "text/html");
    const text = (doc.body.textContent ?? "").replace(/\n{2,}/g, "\n").trim();
    return `\n-- \n${text}`;
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.setAttribute("data-signature", "true");
      dom.contentEditable = "false";
      dom.className = "mlv-signature";
      dom.title = "Signature: change it with the Signature menu above";
      dom.innerHTML = cleanSignatureHtml(node.attrs.html as string);
      // Links in the composer preview should not navigate the app.
      dom.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("a")) e.preventDefault();
      });
      return { dom };
    };
  },
});
