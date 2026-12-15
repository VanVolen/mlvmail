import { describe, expect, it } from "vitest";
import { formatBytes, initials, parseRecipientText, prefixSubject, EMAIL_RE } from "../utils/format";
import { fileKind } from "../utils/fileTypes";
import { eventToCombo } from "../hooks/useShortcuts";

describe("format utils", () => {
  it("normalizes reply/forward prefixes", () => {
    expect(prefixSubject("Re", "Re: RE: Revised drawings")).toBe("Re: Revised drawings");
    expect(prefixSubject("Fwd", "FW: Offer")).toBe("Fwd: Offer");
    expect(prefixSubject("Re", "Odg: Ponuda")).toBe("Re: Ponuda");
  });

  it("parses typed recipients", () => {
    expect(parseRecipientText('"Marko Petrović" <marko@example.com>, ana@example.com')).toEqual([
      { name: "Marko Petrović", email: "marko@example.com" },
      { name: null, email: "ana@example.com" },
    ]);
  });

  it("validates addresses", () => {
    expect(EMAIL_RE.test("info@studiomlv.me")).toBe(true);
    expect(EMAIL_RE.test("not an address")).toBe(false);
  });

  it("formats sizes and initials", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
    expect(initials("Marko Petrović")).toBe("MP");
    expect(initials("info@studiomlv.me")).toBe("IS");
  });

  it("labels architectural file types", () => {
    expect(fileKind("plan.DWG").label).toBe("DWG");
    expect(fileKind("model.ifc").group).toBe("bim");
    expect(fileKind("archive.tar").label).toBe("TAR");
  });
});

describe("shortcuts", () => {
  it("builds key combos", () => {
    const e = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: "r" } as KeyboardEvent;
    expect(eventToCombo(e)).toBe("Ctrl+Shift+R");
  });
});
