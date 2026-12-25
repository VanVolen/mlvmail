import { useMemo } from "react";
import { useSettings } from "@/hooks/useMail";
import { handleEmailLink } from "./linkHandler";

const URL_RE = /(https?:\/\/[^\s<>"')]+)/g;

/** Plain text with clickable web addresses (opened through the link check). */
export function LinkedText({ text, linkClassName = "text-accent underline" }: { text: string; linkClassName?: string }) {
  const { data: settings } = useSettings();
  const parts = useMemo(() => text.split(URL_RE), [text]);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={part}
            className={linkClassName}
            onClick={(e) => {
              e.preventDefault();
              void handleEmailLink(part, part, settings?.privacy.confirmExternalLinks ?? true);
            }}
          >
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}
