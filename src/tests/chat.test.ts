import { describe, expect, it } from "vitest";
import { audience, canReplyAll, peerOf, quickReplyRecipients, topic } from "../utils/chat";
import type { ChatMessage } from "../types";

const ME = "Info@studio.me";
const list = (...emails: string[]) => JSON.stringify(emails.map((email) => ({ name: null, email })));
const msg = (p: Partial<ChatMessage>): ChatMessage =>
  ({ outgoing: false, fromEmail: "mark@x.me", toJson: list(ME), ccJson: "[]", bccJson: "[]", ...p }) as ChatMessage;
const emails = (l: { email: string }[]) => l.map((a) => a.email);

const sent = msg({
  outgoing: true,
  fromEmail: ME,
  toJson: list("Mark@x.me", "peter@x.me"),
  ccJson: list("ana@x.me", "info@studio.me"),
  bccJson: list("hidden@x.me"),
});

describe("chat audience", () => {
  it("lists the other recipients of our mail, seen from each chat", () => {
    const mark = audience(sent, "mark@x.me", ME);
    expect([emails(mark.to), emails(mark.cc), emails(mark.bcc), mark.via]).toEqual([["peter@x.me"], ["ana@x.me"], ["hidden@x.me"], "to"]);
    expect(audience(sent, "ana@x.me", ME).via).toBe("cc");
    expect(audience(sent, "hidden@x.me", ME).via).toBe("bcc");
  });

  it("tells how we received a mail", () => {
    const a = audience(msg({ toJson: list("peter@x.me"), ccJson: list(ME) }), "mark@x.me", ME);
    expect([emails(a.to), a.via]).toEqual([["peter@x.me"], "cc"]);
    expect(audience(msg({ toJson: list("peter@x.me") }), "mark@x.me", ME).via).toBe("hidden");
  });
});

describe("quick reply recipients", () => {
  const opts = { peer: "mark@x.me", peerName: "Mark", own: ME, all: false };

  it("goes only to the person in the chat by default", () => {
    expect(quickReplyRecipients(sent, opts)).toEqual({ to: [{ name: "Mark", email: "mark@x.me" }], cc: [] });
    expect(emails(quickReplyRecipients(null, opts).to)).toEqual(["mark@x.me"]);
  });

  it("honours Reply-To on received mail", () => {
    const replyTo = [{ name: null, email: "office@x.me" }];
    expect(emails(quickReplyRecipients(msg({}), { ...opts, replyTo }).to)).toEqual(["office@x.me"]);
    expect(emails(quickReplyRecipients(sent, { ...opts, replyTo }).to)).toEqual(["mark@x.me"]);
  });

  it("reply all keeps To and Cc, never us or Bcc", () => {
    const r = quickReplyRecipients(sent, { ...opts, all: true });
    expect([emails(r.to), emails(r.cc)]).toEqual([["Mark@x.me", "peter@x.me"], ["ana@x.me"]]);
    const inc = quickReplyRecipients(msg({ toJson: list(ME, "peter@x.me"), ccJson: list("mark@x.me", "ana@x.me") }), { ...opts, all: true });
    expect([emails(inc.to), emails(inc.cc)]).toEqual([["mark@x.me", "peter@x.me"], ["ana@x.me"]]);
  });

  it("offers reply all only when it is safe and useful", () => {
    expect(canReplyAll(sent, "mark@x.me", ME)).toBe(true);
    expect(canReplyAll(sent, "hidden@x.me", ME)).toBe(false);
    expect(canReplyAll(msg({}), "mark@x.me", ME)).toBe(false);
  });
});

describe("chat helpers", () => {
  it("finds the chat of a message", () => {
    expect(peerOf(msg({}), ME, false)).toBe("mark@x.me");
    expect(peerOf(sent, ME, true)).toBe("mark@x.me");
    expect(peerOf(msg({ fromEmail: ME }), ME, true)).toBe("info@studio.me");
  });
  it("compares topics without prefixes", () => {
    expect(topic("RE: Odg: Ponuda")).toBe("Ponuda");
  });
});
