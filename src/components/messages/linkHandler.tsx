import { api, errorMessage } from "@/services/api";
import { toast } from "@/stores/toast";
import { confirmDialog } from "@/components/common/Dialog";
import { openNewComposer } from "@/components/composer/composeHelpers";
import { parseRecipientText } from "@/utils/format";

function host(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Handles a link clicked inside an email. Shows the real destination before
 * opening it in the default browser, and flags anchor text that names a
 * different site (a common phishing pattern).
 */
export async function handleEmailLink(href: string, text: string, confirmExternal: boolean, accountId?: string) {
  const lower = href.trim().toLowerCase();
  if (lower.startsWith("mailto:")) {
    const addr = decodeURIComponent(href.slice(7).split("?")[0] ?? "");
    await openNewComposer({ accountId: accountId ?? null, to: parseRecipientText(addr) });
    return;
  }
  if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
    toast.warning("This link type is blocked", href.slice(0, 200));
    return;
  }
  const textHost = /^\s*(https?:\/\/)?[\w.-]+\.[a-z]{2,}(\/|\s*$)/i.test(text) ? host(text.includes("://") ? text.trim() : `https://${text.trim()}`) : null;
  const realHost = host(href);
  const mismatch = textHost && realHost && !realHost.endsWith(textHost.replace(/^www\./, ""));
  if (confirmExternal || mismatch) {
    const ok = await confirmDialog({
      title: mismatch ? "This link goes somewhere else" : "Open link in browser?",
      message: (
        <div className="space-y-2">
          {mismatch && (
            <p className="text-warning">
              The link text shows <b>{textHost}</b>, but it actually opens <b>{realHost}</b>.
            </p>
          )}
          <p className="break-all rounded bg-hover px-2 py-1.5 font-mono text-xs text-fg selectable">{href}</p>
        </div>
      ),
      confirmLabel: "Open link",
      danger: !!mismatch,
    });
    if (!ok) return;
  }
  try {
    await api.openExternalUrl(href);
  } catch (e) {
    toast.error("Could not open link", errorMessage(e));
  }
}
