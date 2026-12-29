import { afterEach, beforeEach, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { useExplorer } from "../src/store.ts";
import { askText, noteText, trustEntries, trustFileEntries } from "../src/components/WorkspaceTrust.tsx";
import { answerTrust, askOnce, askTrust, closeTrust, onRefused, reviewTrust, type TrustReview, useTrust } from "../src/lib/workspaceTrust.ts";

const review = (trusted: boolean, digest = "d1"): TrustReview => ({ root: "/p", digest, files: ["CLAUDE.md"], trusted });
const plain = globalThis.fetch;
let answers: { status: number; body: unknown }[], sent: unknown[];
beforeEach(() => {
  answers = [];
  sent = [];
  globalThis.fetch = (async (_: string, init?: RequestInit) => {
    if (init?.body) sent.push(JSON.parse(String(init.body)));
    const a = answers.shift() ?? { status: 200, body: review(false) };
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  closeTrust();
  useTrust.setState({ trusted: {} });
});
afterEach(() => {
  closeTrust();
  globalThis.fetch = plain;
});
const refusal = (body: object = { code: "restricted", root: "/p", error: "x" }) => new Response(JSON.stringify(body), { status: 403 });
const labels = (l: MenuEntry[]) => l.flatMap((e) => (e.type === "item" ? [e.label] : []));

test("IDE-71 a refused action opens the dialog, named; what runs by itself doesn't", async () => {
  await onRefused("/api/scripts/run", refusal(), false);
  await onRefused("/api/code/format", refusal(), true);
  await onRefused("/api/agent", refusal({ error: "Forbidden" }), true);
  expect(useTrust.getState().ask).toBeUndefined();
  await onRefused("/api/scripts/run", refusal(), true);
  expect(useTrust.getState().ask).toEqual({ root: "/p", reason: "refused", what: "Running a script" });
});

test("IDE-71 opening it asks once ever; a restricted project asked about before opens with no question, and Review project trust still asks", async () => {
  const before = globalThis.localStorage;
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
  await askOnce("/p", "opened");
  expect(useTrust.getState().ask).toEqual({ root: "/p", reason: "opened" });
  closeTrust();
  // kept with the settings, which the desktop app keeps across restarts
  expect(kept.get("pervidere.trustAsked")).toContain("/p");
  await askOnce("/p", "opened");
  expect(useTrust.getState()).toMatchObject({ ask: undefined, trusted: { "/p": false } });
  useExplorer.setState({ snapshot: { rootDir: "/p" } as never });
  reviewTrust();
  expect(useTrust.getState().ask).toEqual({ root: "/p", reason: "review" });
  useExplorer.setState({ snapshot: undefined as never });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: before });
});

test("IDE-71 the dialog says why it asks, for each reason", () => {
  expect(askText({ root: "/p", reason: "opened" }, "shop", review(false))).toContain("the app runs nothing in it until you trust it");
  expect(askText({ root: "/p", reason: "backend" }, "shop-api", review(false))).toContain("read-only either way");
  expect(askText({ root: "/p", reason: "refused", what: "Running tests" }, "shop", review(false))).toContain("Running tests needs your trust first.");
  expect(askText({ root: "/p", reason: "review" }, "shop", review(true))).toContain("until you restrict it");
  expect(noteText({ file: "CLAUDE.md", why: "outside", to: "/home/x/CLAUDE.md" })).toBe("leads out of the project, to /home/x/CLAUDE.md");
});

test("IDE-71 trusting closes it; files changed meanwhile are shown again, to look at", async () => {
  await askTrust("/p", "review");
  answers = [{ status: 403, body: { error: "Configuration changed. Review it again." } }, { status: 200, body: review(false, "d2") }];
  await answerTrust(true);
  expect(useTrust.getState()).toMatchObject({ error: "Configuration changed. Review it again.", review: { digest: "d2" }, busy: false });
  answers = [{ status: 200, body: review(true, "d2") }];
  await answerTrust(true);
  expect(sent.at(-1)).toEqual({ path: "/p", trust: true, digest: "d2" });
  expect(useTrust.getState()).toMatchObject({ ask: undefined, trusted: { "/p": true } });
});

test("a project that can't be reviewed says so in the dialog", async () => {
  answers = [{ status: 403, body: { error: "Open this folder as a project first." } }];
  await askTrust("/p", "review");
  expect(useTrust.getState()).toMatchObject({ error: "Open this folder as a project first.", ask: { root: "/p" } });
});

test("the right-click menus of the status bar's item, the dialog and a file", () => {
  expect(labels(trustEntries("/p"))).toEqual(["Review project trust", "Copy project path"]);
  expect(labels(trustEntries("/p", review(false)))).toEqual(["Copy project path", "Copy the list of assistant files"]);
  expect(labels(trustFileEntries("/p", "CLAUDE.md", true))).toEqual(["Open the file", "Copy path"]);
  expect(labels(trustFileEntries("/p", "/etc/.mcp.json", false))).toEqual(["Copy path"]);
});
