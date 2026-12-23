import { describe, expect, test } from "bun:test";
import { ticketMenu } from "../src/components/agent/chatLinkMenu.tsx";
import { ticketTarget } from "../src/lib/openTicketLink.ts";
import { normalizeView } from "../src/lib/pluginViews.ts";
import { parseTicketLinks, ticketOfUrl, ticketSegments, type TicketSite } from "../src/lib/ticketLinks.ts";

/* Ticket numbers in the Claude chat (Bart 2026-12-23): which text is a ticket, and where it opens. */
const JIRA: TicketSite = { view: "jira/issues", name: "Jira", url: "https://acme.atlassian.net/browse/", keys: ["ACME", "MOB"] };
const LINEAR: TicketSite = { view: "linear/issues", name: "Linear", url: "https://linear.app/acme/issue/", keys: ["ENG", "MOB"] };
const keys = (text: string, sites = [JIRA, LINEAR]) => ticketSegments(text, sites).flatMap((s) => (typeof s === "string" ? [] : [s.key]));

describe("ticket numbers in text", () => {
  test("numbers of known projects, as words of their own; the text around them is kept", () => {
    const parts = ticketSegments("Fixed ACME-101, (ENG-7) and MOB-3.", [JIRA, LINEAR]);
    expect(parts.map((p) => (typeof p === "string" ? p : `<${p.key}>`)).join("")).toBe("Fixed <ACME-101>, (<ENG-7>) and <MOB-3>.");
  });
  test("what only looks like a ticket stays text", () => {
    for (const t of ["UTF-8 and SHA-256", "acme-101", "feature/ACME-101", "ACME-101-fix-login", "docs/ACME-101.md", "ACME-101.md", "https://x.dev/ACME-101", "ACME-0", "XACME-1", "ACME-101a"]) expect(keys(t)).toEqual([]);
    expect(ticketSegments("ACME-101", [])).toEqual(["ACME-101"]);
  });
  test("a ticket's own page is a ticket, with its query; another site or page isn't", () => {
    expect(ticketOfUrl("https://acme.atlassian.net/browse/OPS-5?focusedCommentId=1", [JIRA])?.key).toBe("OPS-5");
    expect(ticketOfUrl("https://linear.app/acme/issue/ENG-7/fix-login", [JIRA, LINEAR])?.key).toBe("ENG-7");
    for (const u of ["https://other.atlassian.net/browse/ACME-1", "https://acme.atlassian.net/wiki/ACME-1", "https://acme.atlassian.net/browse/ACME-1x", "https://acme.atlassian.net.evil.test/browse/ACME-1", "javascript:alert(1)"]) expect(ticketOfUrl(u, [JIRA])).toBeUndefined();
  });
});

describe("where a ticket opens", () => {
  const ref = (key: string) => ticketSegments(key, [JIRA, LINEAR])[0] as Exclude<ReturnType<typeof ticketSegments>[number], string>;
  test("in the app while its plugin runs, else in the browser", () => {
    expect(ticketTarget(ref("ACME-101"), () => true)).toEqual({ key: "ACME-101", url: "https://acme.atlassian.net/browse/ACME-101", app: { view: "jira/issues", name: "Jira" } });
    expect(ticketTarget(ref("ACME-101"), () => false)).toEqual({ key: "ACME-101", url: "https://acme.atlassian.net/browse/ACME-101" });
  });
  test("a key both trackers have: the one that runs", () => {
    expect(ticketTarget(ref("MOB-3"), (v) => v === "linear/issues").app?.name).toBe("Linear");
  });
  test("the menu: Open in browser is always there, Open in Jira only while it runs", () => {
    const labels = (on: boolean) => ticketMenu(ticketTarget(ref("ACME-101"), () => on)).map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)));
    expect(labels(true)).toEqual(["Open in Jira", "Open in browser", "|", "Copy key", "Copy link", "|", "Ask Claude about ACME-101"]);
    expect(labels(false)).toEqual(["Open in browser", "|", "Copy key", "Copy link", "|", "Ask Claude about ACME-101"]);
  });
});

describe("Settings › Ticket links", () => {
  test("each link teaches an address and a project; the rest is reported", () => {
    expect(parseTicketLinks("https://acme.atlassian.net/browse/ACME-1 https://acme.atlassian.net/browse/MOB-2, https://linear.app/my-team-2/issue/ENG-7/x")).toEqual({
      sites: [
        { url: "https://acme.atlassian.net/browse/", keys: ["ACME", "MOB"] },
        { url: "https://linear.app/my-team-2/issue/", keys: ["ENG"] },
      ],
      bad: [],
    });
    expect(parseTicketLinks("acme.atlassian.net https://acme.atlassian.net/").bad.length).toBe(2);
    expect(parseTicketLinks("")).toEqual({ sites: [], bad: [] });
  });
});

describe("a view's tickets (views.set)", () => {
  const set = (tickets: unknown) => {
    const r = normalizeView({ rows: [], search: " login ", tickets }, { commands: new Set(), links: ["acme.atlassian.net"] });
    return r.ok ? r.value : undefined;
  };
  test("only the plugin's own site, only real keys", () => {
    expect(set({ url: "https://acme.atlassian.net/browse/", keys: ["ACME", "ACME", "bad key", 3] })).toMatchObject({ search: "login", tickets: { url: "https://acme.atlassian.net/browse/", keys: ["ACME"] } });
    expect(set({ url: "https://evil.test/browse/", keys: ["ACME"] })?.tickets).toBeUndefined();
    expect(set({ url: "https://acme.atlassian.net/browse", keys: ["ACME"] })?.tickets).toBeUndefined();
  });
});
