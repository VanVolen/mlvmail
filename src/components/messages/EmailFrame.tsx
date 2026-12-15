import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Renders sanitized email HTML in an isolated iframe:
 *  - `sandbox` without `allow-scripts`: nothing in the email can execute;
 *    `allow-same-origin` only lets the parent measure height and intercept
 *    link clicks (safe because scripts are disabled).
 *  - a per-document CSP blocks all network loads except, when the user has
 *    allowed it, remote images.
 *  - email CSS cannot affect the app because it lives in its own document.
 */
export function EmailFrame({
  html,
  allowRemote,
  onLink,
  title,
}: {
  html: string;
  allowRemote: boolean;
  onLink: (href: string, text: string) => void;
  title: string;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const onLinkRef = useRef(onLink);
  onLinkRef.current = onLink;

  const srcDoc = useMemo(() => {
    const img = allowRemote ? "data: https: http:" : "data:";
    const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:; script-src 'none'; form-action 'none'; base-uri 'none'`;
    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<style>
  html,body{margin:0;padding:0;background:#fff;color:#20242B;}
  body{font-family:"Segoe UI",Arial,sans-serif;font-size:14px;line-height:1.5;padding:4px 2px 16px;word-wrap:break-word;overflow-wrap:anywhere;}
  img{max-width:100%;height:auto;}
  table{max-width:100%;}
  pre{white-space:pre-wrap;}
  blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #d5d9df;color:#555;}
  a{color:#A52C38;}
</style></head><body>${html}</body></html>`;
  }, [html, allowRemote]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const onLoad = () => {
      const doc = frame.contentDocument;
      if (!doc) return;
      const measure = () => setHeight(Math.max(60, doc.documentElement.scrollHeight + 4));
      measure();
      observer = new ResizeObserver(measure);
      observer.observe(doc.body);
      doc.addEventListener("click", (e) => {
        const a = (e.target as Element | null)?.closest?.("a");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href") ?? "";
        if (href.startsWith("#")) return;
        onLinkRef.current(href, a.textContent ?? "");
      });
      // Block form submissions and middle-click navigation entirely.
      doc.addEventListener("submit", (e) => e.preventDefault(), true);
      doc.addEventListener("auxclick", (e) => e.preventDefault(), true);
    };
    frame.addEventListener("load", onLoad);
    return () => {
      frame.removeEventListener("load", onLoad);
      observer?.disconnect();
    };
  }, [srcDoc]);

  return (
    <iframe
      ref={ref}
      title={title}
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      className="block w-full rounded-md border-0 bg-white"
      style={{ height }}
    />
  );
}
