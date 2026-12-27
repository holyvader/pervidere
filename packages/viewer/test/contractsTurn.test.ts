import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import type { CheckedLine, ContractFolder, ContractsCheck, LinkedTest } from "@pervidere/schema/contracts";
import { type TestResult, testId } from "@pervidere/schema/tests";
import { itemEntries } from "../src/components/agent/conversationMenu.tsx";
import { contractsItemMenu, editMenu, findingMenu, sentMenu } from "../src/components/agent/contractsItemMenu.tsx";
import { type AgentItem, useAgent } from "../src/lib/agent.ts";
import { acceptEdit } from "../src/lib/contractsGuard.ts";
import { asksWhy, linesAsked, namesTicket, briefing, checkNotes, checksOf, sentText, checkTitle, compareChecks, type ContractEdit, type ContractsItem, editsSince, foldersFor, heldTexts, idsIn, sendBackText, testsToRun, affectedLines } from "../src/lib/contractsTurn.ts";
import { conversationEntries, stepText } from "../src/lib/conversationGroups.ts";
import { feedBubbles } from "../src/lib/liteBubbles.ts";
import { threadState } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

/* Contracts around an AI's turn: what is sent, what counts as broken by it, what goes back, the menus. */

const T = "src/pay/pay.test.ts";
const linked = (title: string, over: Partial<LinkedTest> = {}): LinkedTest => ({ id: testId(T, [title]), file: T, titles: [title], ...over });
const line = (id: string, over: Partial<CheckedLine> = {}): CheckedLine => ({ id, section: "requires", text: `${id} text`, line: 3, endLine: 3, tests: [], ...over });
const folder = (dir: string, lines: CheckedLine[]): ContractFolder => ({ dir, files: [{ file: `${dir ? `${dir}/` : ""}.contracts/c.md`, title: "C", lines }], concepts: [], skills: [], exempt: [] });
const breaks = { from: "src/ui/a.ts", line: 2, to: "src/pay/ledger.ts" };
const rule = (over: Partial<CheckedLine> = {}) => line("PAY-R1", { section: "rules", checks: [{ kind: "outside", files: ["s.ts"] }], imports: { seen: 2, violations: [] }, ...over });
const check = (lines: CheckedLine[], changedAt = 1000, over: Partial<ContractsCheck> = {}): ContractsCheck => ({ info: { root: "/p", scanned: 3, problems: [], changedAt: { [T]: changedAt }, folders: [folder("", [line("APP-R1", { section: "rules", imports: { seen: 4, violations: [] } })]), folder("src/orders", [line("ORD-1")]), folder("src/pay", lines)] }, texts: {}, stamp: String(changedAt), testsAt: { [T]: 10 }, ...over });
const res = (title: string, status: TestResult["status"], at = 3000): TestResult => ({ id: testId(T, [title]), file: T, titles: [title], status, run: "r", at, ...(status === "failed" ? { errors: [{ message: "2 charges\n\n@@ -2,2 +2,3 @@\n+  25000,\n\n- Expected  - 0\n+ Received  + 1", frames: [] }] } : {}) });
const results = (...r: TestResult[]) => ({ results: Object.fromEntries(r.map((x) => [x.id, x])), fileResults: {} });
const one = line("PAY-1", { tests: [linked("PAY-1 a")] });
const two = line("PAY-2", { section: "scenario", steps: ["When twice", "Then once"], tests: [linked("PAY-2 b")] });
const none = new Set<string>();
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)));
const item = (over: Partial<ContractsItem> = {}): ContractsItem => ({ kind: "contracts", id: "c", round: 1, broken: [], earlier: [], rules: 2, tests: 3, open: [], ...over });
const finding = { id: "PAY-2", text: "charged once", file: "src/pay/.contracts/c.md", line: 3, steps: ["Then once"], why: ["Test x fails"] };

describe("what goes with a message", () => {
  const { folders } = check([one, two, rule()]).info;
  test("the folder of a path, a name or an ID; else the project's own", () => {
    expect(foldersFor(folders, "make it faster", ["src/pay/service.ts"])).toEqual(["src/pay"]);
    expect(foldersFor(folders, "look at src/orders/order.ts please", [])).toEqual(["src/orders"]);
    expect(foldersFor(folders, "Change the orders", [])).toEqual(["src/orders"]);
    expect(foldersFor(folders, "PAY-2 is wrong", [])).toEqual(["src/pay"]);
    expect(foldersFor(folders, "hello", ["README.md"])).toEqual([""]);
    expect(foldersFor(folders, "pay it", [])).toEqual([""]); // too short a word to mean the folder
  });
  test("one folder's lines and the rules above it, none of its neighbours'; once a session", () => {
    const b = briefing(folders, ["src/pay"], new Map())!;
    expect(b.text).toContain("Scenario PAY-2");
    expect(b.text).toContain("APP-R1");
    expect(b.text).not.toContain("ORD-1");
    expect(b.text).toContain("src/orders");
    expect(b.sent).toMatchObject({ folders: ["src/pay"], lines: 4 });
    expect(briefing(folders, ["src/pay"], b.now)).toBeUndefined();
    expect(briefing(folders, ["src/orders", "src/pay"], b.now)!.sent.folders).toEqual(["src/orders"]);
    const changed = check([one]).info.folders;
    expect(briefing(changed, ["src/pay"], b.now)!.sent.lines).toBe(2);
  });
  test("it names no AI tool", () => expect(briefing(folders, ["src/pay"], new Map())!.text).not.toMatch(/claude|codex|gemini/i));
});

describe("what a turn broke", () => {
  const before = check([one, two, rule()]);
  const was = results(res("PAY-1 a", "passed", 2000), res("PAY-2 b", "passed", 2000));
  test("only tests whose code changed run again, and none that ran since", () => {
    expect(affectedLines(before, check([one, two, rule()]), none)).toEqual([]);
    const now = check([one, two, rule()], 2500);
    const lines = affectedLines(before, now, none);
    expect(lines.map((l) => l.line.id)).toEqual(["PAY-1", "PAY-2"]);
    expect(testsToRun(lines, now, was).map((t) => t.titles[0])).toEqual(["PAY-1 a", "PAY-2 b"]);
    expect(testsToRun(lines, now, results(res("PAY-1 a", "passed"), res("PAY-2 b", "failed")))).toEqual([]);
    // an ID in the message: its line counts though nothing changed
    expect(affectedLines(before, before, idsIn("fix PAY-1")).map((l) => l.line.id)).toEqual(["PAY-1"]);
  });
  test("a failing test and a new import are broken, with the reason", () => {
    const now = check([one, two, rule({ imports: { seen: 3, violations: [breaks] } })], 2500);
    const c = compareChecks(before, was, now, results(res("PAY-1 a", "passed"), res("PAY-2 b", "failed")), none, ["src/pay"]);
    expect(c.broken.map((b) => [b.id, b.why])).toEqual([
      ["PAY-2", ["Test src/pay/pay.test.ts fails: 2 charges\n+  25000,"]],
      ["PAY-R1", ["src/ui/a.ts:2 imports src/pay/ledger.ts"]],
    ]);
    expect(c).toMatchObject({ tests: 1, rules: 2, missing: 0, earlier: [] });
  });
  test("what was broken before is said, not sent back, unless the message names it", () => {
    const bad = check([one, two, rule({ imports: { seen: 2, violations: [breaks] } })]);
    const now = check([one, two, rule({ imports: { seen: 2, violations: [breaks] } })], 2500);
    const failed = results(res("PAY-1 a", "passed", 2000), res("PAY-2 b", "failed", 2000));
    const still = results(res("PAY-1 a", "passed"), res("PAY-2 b", "failed"));
    expect(compareChecks(bad, failed, now, still, none, [])).toMatchObject({ broken: [], earlier: ["PAY-2", "PAY-R1"] });
    expect(compareChecks(bad, failed, now, still, idsIn("Fix PAY-2"), []).broken.map((b) => b.id)).toEqual(["PAY-2"]);
  });
  test("IDE-10 a test renamed, removed or skipped doesn't pass a check", () => {
    const why = (tests: LinkedTest[]) => compareChecks(before, was, check([one, { ...two, tests }, rule()], 2500), results(res("PAY-1 a", "passed")), none, []).broken;
    expect(why([])[0]!.why[0]).toContain("Its test is gone");
    expect(why([linked("PAY-2 b", { mode: "skip" })])[0]!.why[0]).toBe("Its test is skipped now");
  });
  test("a rule that can't be checked any more is broken; one that never could be isn't", () => {
    const gone = rule({ unchecked: "There is no s.ts in src/pay" });
    expect(compareChecks(before, was, check([one, two, gone]), was, none, []).broken[0]!.why[0]).toContain("There is no s.ts");
    expect(compareChecks(check([gone]), was, check([gone]), was, none, []).broken).toEqual([]);
  });
  test("a test with no result is missing, never passed; a changed test file is named", () => {
    const c = compareChecks(before, was, check([one, two, rule()], 2500, { testsAt: { [T]: 11 } }), was, none, []);
    expect(c).toMatchObject({ missing: 2, tests: 0, broken: [], testFiles: [{ file: T, ids: ["PAY-1", "PAY-2"] }] });
  });
  test("lines without proof are named only for the folders worked in", () => {
    const c = compareChecks(before, was, check([one, two, line("PAY-3")], 2500), results(res("PAY-1 a", "passed"), res("PAY-2 b", "passed")), none, []);
    expect(c.open).toEqual(["PAY-3"]);
  });
});

describe("contracts the AI changed", () => {
  test("IDE-10 the check keeps the version from before until it's accepted", () => {
    const edits = editsSince({ a: "1", b: "1" }, { a: "2", c: "3" });
    expect(edits.map((e) => [e.file, e.before, e.after])).toEqual([["a", "1", "2"], ["b", "1", null], ["c", null, "3"]]);
    expect(heldTexts({ a: "2", c: "3", d: "4" }, edits)).toEqual({ a: "1", b: "1", d: "4" });
  });
  test("accepting one", () => {
    const e: ContractEdit = { file: "a", before: "1", after: "2", state: "waiting" };
    const items = useAgent.getState().items;
    useAgent.setState({ items: [item({ edits: [e] })] });
    acceptEdit("a", (useAgent.getState().items[0] as ContractsItem).id);
    expect((useAgent.getState().items[0] as ContractsItem).edits![0]!.state).toBe("accepted");
    useAgent.setState({ items });
  });
});

describe("words", () => {
  test("what goes back: meaning, reason, place, and not to edit the contract", () => {
    const t = sendBackText([finding], () => ["Never imports react"]);
    expect(t).toContain("PAY-2 charged once\n  Then once\n  Never imports react\n  → Test x fails\n  (contract: src/pay/.contracts/c.md:3)");
    expect(t).toContain("Don't edit a contract");
  });
  test("titles and notes", () => {
    expect(checkTitle(item())).toBe("Nothing is broken");
    expect(checkTitle(item({ round: 2 }))).toBe("Nothing is broken any more");
    expect(checkTitle(item({ broken: [finding, { ...finding, id: "PAY-3" }] }))).toBe("PAY-2 and PAY-3 broke");
    expect(checkTitle(item({ unrun: { tests: 1, why: "x" } }))).toBe("The import rules hold");
    expect(checkTitle(item({ rules: 0, unrun: { tests: 1, why: "x" } }))).toBe("Contracts not checked");
    expect(checkNotes(item({ broken: [finding], sent: true }), "Codex")[0]).toBe("Sent back to Codex, round 1 of 3");
    expect(checkNotes(item({ broken: [finding], round: 4 }), "Codex")[0]).toBe("Still broken after 3 rounds, so it's yours to look at");
    expect(checkNotes(item({ open: ["PAY-3"], earlier: ["PAY-4"], unrun: { tests: 1, why: "no runner" } }), "Codex")).toEqual(["2 import rules checked, 3 tests passed", "1 test not run: no runner", "PAY-4 was broken before this", "No test proves PAY-3 yet"]);
  });
});

describe("in the conversation", () => {
  const user: AgentItem = { kind: "user", text: "hi" };
  const end: AgentItem = { kind: "end", ok: true };
  test("a check ends the turn's steps, and a broken one marks the thread", () => {
    expect(conversationEntries([user, end, item(), { kind: "text", text: "x" }]).map((e) => e.type)).toEqual(["item", "files", "item", "item"]);
    expect(threadState({ items: [user, end, item()] }, false)).toBe("done");
    expect(threadState({ items: [user, end, item({ broken: [finding] })] }, false)).toBe("failed");
  });
  test("lite mode shows only what waits for you", () => {
    const feed = (it: ContractsItem) => feedBubbles({ conv: "c", seen: 0, bubbles: [] }, "c", [it]).bubbles.length;
    expect(feed(item())).toBe(0);
    expect(feed(item({ broken: [finding], sent: true }))).toBe(0);
    expect(feed(item({ broken: [finding] }))).toBe(1);
    expect(feed(item({ edits: [{ file: "a", before: "1", after: "2", state: "waiting" }] }))).toBe(1);
  });
});

describe("menus", () => {
  let was: ReturnType<typeof useExplorer.getState>;
  beforeEach(() => {
    was = useExplorer.getState();
    useExplorer.setState({ snapshot: { rootDir: "/p", nodes: {}, edges: [] } as unknown as Snapshot });
  });
  afterEach(() => useExplorer.setState({ snapshot: was.snapshot }));
  test("the check, a broken line, a changed contract, what was sent", () => {
    expect(labels(contractsItemMenu(item(), false))).toEqual(["Show Contracts", "|", "Copy the check"]);
    expect(labels(contractsItemMenu(item({ broken: [finding] }), false)).at(-1)).toBe("Ask Claude to try again");
    expect(labels(contractsItemMenu(item({ broken: [finding], sent: true }), false))).not.toContain("Ask Claude to try again");
    expect(labels(findingMenu(finding))).toEqual(["Show in Contracts", "Open in the contract", "|", "Copy the text", "Copy", "|", "Ask Claude to fix"]);
    const e: ContractEdit = { file: "a/.contracts/c.md", before: "1", after: "2", state: "waiting" };
    expect(labels(editMenu(e, "c1", false))).toEqual(["Show the change", "|", "Copy", "|", "Accept", "Put it back"]);
    expect(labels(editMenu({ ...e, before: null }, "c1", false))).toEqual(["Open the contract", "|", "Copy", "|", "Accept", "Delete it"]);
    expect(labels(editMenu({ ...e, state: "accepted" }, "c1", false))).toEqual(["Show the change", "|", "Copy"]);
    expect(labels(sentMenu({ folders: ["src/pay", ""], lines: 3, tokens: 9 }))).toEqual(["Show the contract of src/pay", "Show the contract of Whole project", "|", "Copy"]);
  });
  test("the question before running tests", () => {
    const q: AgentItem = { kind: "permission", id: "q", tool: "Contract tests", local: true, summary: "Run 2 tests to check the contracts", input: T, state: "waiting" };
    expect(labels(itemEntries(q, false)).slice(0, 3)).toEqual(["Run them", "Always allow in this project", "Not now"]);
    expect(stepText({ ...q, state: "denied" })).toBe("Run 2 tests to check the contracts: skipped");
  });
});

describe("IDE-43 AI-1 reasons on demand, the same for every assistant", () => {
  const paid = line("PAY-1", { how: "it is read again", because: "two pages paid twice", tickets: ["SHOP-214", "#45"], why: { file: "src/pay/.contracts/why/c.md", line: 3 } });
  const f = [folder("src/pay", [paid, line("PAY-2", { section: "scenario", steps: ["When a"], because: "of b" }), line("PAY-A1", { section: "assumes", because: "they say so" })]), folder("src/ui", [line("UI-1", { because: "it was slow" })])];
  const said = (asked: string, dirs = ["src/pay"], has = new Map<string, string>()) => briefing(f, dirs, has, asked);
  test("a line goes with how it works and a mark; an assumption keeps what it rests on", () => {
    const b = said("make it faster")!;
    expect(b.text).toContain("- PAY-1 PAY-1 text [why]\n  How: it is read again\n");
    expect(b.text).toContain("Scenario PAY-2 PAY-2 text [why]\n  When a\n");
    expect(b.text).toContain("- PAY-A1 PAY-A1 text\n  Because they say so");
    expect(b.text).toContain("src/pay/.contracts/why/c.md, src/pay/.contracts/c.md");
    expect(b.text).not.toMatch(/twice|SHOP-214|of b/);
    expect(b.sent.reasons).toBeUndefined();
    expect(sentText(b.sent)).toBe("3 lines");
  });
  test("a line or a ticket named brings that reason; why brings the folder's; once a conversation", () => {
    const b = said("What about SHOP-214?")!;
    expect(b.text).toContain("PAY-1 PAY-1 text\n  Because two pages paid twice\n  Tickets: SHOP-214, #45");
    expect(b.text).not.toContain("of b");
    expect(sentText(b.sent)).toBe("3 lines and 1 reason");
    expect(said("PAY-1 again", ["src/pay"], b.now)).toBeUndefined();
    const later = said("Dlaczego tak?", ["src/pay"], b.now)!;
    expect(later.text).toContain("of b");
    expect(later.text).not.toContain("twice");
    expect(later.sent).toMatchObject({ folders: ["src/pay"], lines: 0, reasons: 1 });
    expect(sentText(later.sent)).toBe("1 reason");
    for (const q of ["Why is it so?", "jaki jest powód", "Skąd ta zasada", "warum?"]) expect(said(q)!.sent.reasons).toBe(2);
    for (const q of ["reasoning about it", "add a whyever field"]) expect(said(q)!.sent.reasons).toBeUndefined();
  });
  test("too long for a message: where to read it", () => {
    const long = [folder("src/pay", [line("PAY-1", { because: "x".repeat(9000), why: { file: "src/pay/.contracts/why/c.md", line: 3 } })])];
    expect(briefing(long, ["src/pay"], new Map(), "why PAY-1")!.text).toContain("PAY-1: read it in src/pay/.contracts/why/c.md");
  });
  test("a broken line goes back with its reason; a ticket brings its folder", () => {
    expect(checksOf({ info: { folders: f } } as unknown as ContractsCheck)("PAY-1")).toEqual(["How: it is read again", "Because two pages paid twice", "Tickets: SHOP-214, #45"]);
    // a reason of several paragraphs stays one finding: findings are parted by empty lines
    expect(checksOf({ info: { folders: [folder("a", [line("A-1", { because: "One.\n\nTwo.\n- three" })])] } } as unknown as ContractsCheck)("A-1")).toEqual(["Why: One.", "Two.", "- three"]);
    expect(foldersFor(f, "What came out of SHOP-214?", [])).toEqual(["src/pay"]);
    expect(foldersFor(f, "see #45", [])).toEqual(["src/pay"]);
    expect(foldersFor(f, "see #450 and SHOP-21", [])).toEqual([]);
  });
});

describe("a question why, in a person's words", () => {
  const shop = [
    folder("", [line("APP-1", { text: "money is shown with two decimals", because: "a customer misread 5 as 50" })]),
    folder("src/stock", [
      line("STO-1", { text: "a reserved item is let go after 30 minutes", because: "abandoned baskets blocked the shelf", tickets: ["#12"] }),
      line("STO-2", { text: "stock is counted again every night" }),
    ]),
    folder("src/mail", [line("MAI-1", { text: "a newsletter goes out at most once a week", because: "people unsubscribed", tickets: ["https://github.com/acme/shop/pull/45"] })]),
  ];
  const said = (q: string, dirs = [""]) => briefing(shop, dirs, new Map(), q)!;
  const only = (q: string) => (said(q).text.split("# Why, for what this message is about\n")[1] ?? "").match(/[A-Z]{3}-\d(?= )/g) ?? [];
  test("IDE-48 the line its words are about, in whichever folder; not the project's general ones", () => {
    expect(only("Why do we let a reserved item go so quickly?")).toEqual(["STO-1"]);
    expect(only("People complain about the newsletters going out weekly at most. What is the reason?")).toEqual(["MAI-1"]);
    expect(said("Why do we let a reserved item go so quickly?").sent).toMatchObject({ folders: [""], lines: 1, reasons: 1 });
    // the words may fit another line than the one meant, so it never comes as the answer
    expect(said("Why do we let a reserved item go so quickly?").text).toContain("the one asked about may be another");
    expect(said("What about #12?").text).not.toContain("may be another");
  });
  test("IDE-48 a line without a reason says so; nothing that fits says so, in any language", () => {
    const none = said("Why is the stock counted again each night?");
    expect(none.text).toContain("STO-2 stock is counted again every night\n  (no reason is written down; contract: src/stock/.contracts/c.md)");
    expect(none.sent.reasons).toBeUndefined();
    const polish = said("Dlaczego rezerwacja tak szybko wygasa?");
    expect(polish.text).toContain("No line fits this question by its words");
    expect(polish.text).toContain(".contracts/why/*.md");
    expect(polish.sent.reasons).toBeUndefined();
    expect(only("Dlaczego rezerwacja tak szybko wygasa?")).toEqual([]);
  });
  test("at most three, the closest first", () => {
    const many = [folder("src/a", Array.from({ length: 6 }, (_, i) => line(`A-${i}`, { text: `orders are archived nightly ${i === 4 ? "after invoices close" : ""}`, because: "x" })))];
    const all = many[0]!.files[0]!.lines.map((l) => ({ folder: "src/a", file: "f", line: l }));
    const got = linesAsked(all, "Why are orders archived nightly only after invoices close?", []).map((l) => l.line.id);
    expect(got[0]).toBe("A-4");
    expect(got.length).toBeLessThanOrEqual(3);
  });
  test("asking, and only using the word", () => {
    for (const q of ["Why?", "why is it so", "What was the reason for this?", "Explain the rationale", "jaki jest powód", "Czemu to tak działa?", "Podaj przyczynę", "warum ist das so"]) expect([q, asksWhy(q)]).toEqual([q, true]);
    for (const q of ["For some reason the test fails", "That's why I want it gone", "which is why it broke", "Add a reason field to the cancel form", "open .contracts/why/orders.md", "rename `why` to note", "> why is this so\n\nfix the typo", "Z jakiegoś powodu nie działa", "```\n// why\n```\nformat it"]) expect([q, asksWhy(q)]).toEqual([q, false]);
  });
  test("IDE-44 a ticket is found however it is written, and whole", () => {
    const yes: [string, string][] = [["see acme/shop#45", "acme/shop#45"], ["https://github.com/acme/shop/pull/45/files", "acme/shop#45"], ["https://gitlab.com/a/b/c/-/merge_requests/3", "a/b/c!3"], ["acme/shop#45?", "https://github.com/acme/shop/issues/45"], ["https://x.atlassian.net/browse/SHOP-9", "SHOP-9"], ["what is SHOP-9?", "https://x.atlassian.net/browse/SHOP-9"], ["https://notes.dev/i/7.", "https://notes.dev/i/7"], ["(#45)", "#45"]];
    for (const [text, t] of yes) expect([text, t, namesTicket(text, t)]).toEqual([text, t, true]);
    const no: [string, string][] = [["#450", "#45"], ["other/shop#45", "#45"], ["my-acme/shop#45", "acme/shop#45"], ["SHOP-90", "SHOP-9"], ["ESHOP-9", "SHOP-9"], ["https://notes.dev/i/71", "https://notes.dev/i/7"]];
    for (const [text, t] of no) expect([text, t, namesTicket(text, t)]).toEqual([text, t, false]);
    expect(foldersFor(shop, "what did https://github.com/acme/shop/pull/45 bring?", [])).toEqual(["src/mail"]);
  });
});
