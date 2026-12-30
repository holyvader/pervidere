import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import type { CheckedLine, ContractFolder, ContractsInfo, LinkedTest } from "@pervidere/schema/contracts";
import { type TestResult, type TestRunSummary, type TestsInfo, testId } from "@pervidere/schema/tests";
import { useContractsDraft } from "../src/lib/contractsDraft.ts";
import { areaMenu, draftFileMenu, draftLineMenu, draftMenu, folderContractEntry, fileContractsMenu, folderMenu, contractMenu, lineInCodeMenu, lineMenu, noteMenu, problemMenu, tagMenu, testMenu, ticketLinesEntry, ticketNoteMenu, violationMenu, cantRunMenu } from "../src/components/contracts/contractsMenu.tsx";
import { contractsCommands } from "../src/lib/commands.ts";
import { contractViews, listBy, pickFolder, pickTag, scopesFor, showBroken, useContracts, cantRunNow } from "../src/lib/contracts.ts";
import { allTags, askTagsText, askText, askWhyText, breaksIn, countLine, countParts, evidence, explain, fileContracts, folderProblems, folderViews, headline, linesByTag, NO_TAG, searchContracts, tagGroups, ticketPage, totals, cantRun } from "../src/lib/contractsView.ts";
import { useTests } from "../src/lib/tests.ts";
import { isSpaceView, useExplorer } from "../src/store.ts";

/* The Contracts view's pure parts, what Check all runs, and every menu's entries (CLAUDE.md). */

const T = "src/pay/pay.test.ts";
const linked = (title: string, file = T): LinkedTest => ({ id: testId(file, [title]), file, titles: [title], line: 5 });
const line = (id: string, over: Partial<CheckedLine> = {}): CheckedLine => ({ id, section: "requires", text: `${id} text`, line: 3, endLine: 3, tests: [], ...over });
const folder = (dir: string, lines: CheckedLine[], over: Partial<ContractFolder> = {}): ContractFolder => ({ dir, files: [{ file: `${dir ? `${dir}/` : ""}.contracts/c.md`, title: "C", lines }], concepts: [], skills: [], exempt: [], ...over });
const breaks: { from: string; line: number; to: string; known?: true } = { from: "src/ui/a.ts", line: 2, to: "src/pay/ledger.ts" };
const info: ContractsInfo = {
  root: "/p",
  scanned: 3,
  problems: [],
  changedAt: { [T]: 1000 },
  folders: [
    folder("", [line("APP-R1", { section: "rules", checks: [{ kind: "never", targets: ["react"] }], imports: { seen: 4, violations: [] } })]),
    folder("src/pay", [
      line("PAY-1", { tests: [linked("PAY-1 a")] }),
      line("PAY-2", { tests: [linked("PAY-2 b")], steps: ["When twice", "Then once"], section: "scenario" }),
      line("PAY-3"),
      line("PAY-A1", { section: "assumes", because: "they say so" }),
      line("PAY-R1", { section: "rules", checks: [{ kind: "outside", files: ["s.ts"] }], imports: { seen: 2, violations: [breaks] } }),
    ]),
    folder("src/rep", [], { exempt: [{ id: "APP-R1", reason: "old", file: "x", line: 1 }] }),
  ],
};
const res = (title: string, status: TestResult["status"], at = 2000): TestResult => ({ id: testId(T, [title]), file: T, titles: [title], status, run: "r", at, ...(status === "failed" ? { errors: [{ message: "2 charges", frames: [] }] } : {}) });
const results = (...r: TestResult[]) => ({ results: Object.fromEntries(r.map((x) => [x.id, x])), fileResults: {} });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)));
const pkg = { dir: "", runner: "bun" as const, evidence: [], state: "ready" as const, can: { run: true, debug: false, coverage: true, branches: false, live: false }, manager: "bun" as const };

let was: ReturnType<typeof useExplorer.getState>;
beforeEach(() => {
  was = useExplorer.getState();
  useExplorer.setState({ snapshot: { rootDir: "/p", nodes: {}, edges: [] } as unknown as Snapshot });
  useContracts.setState({ root: "/p", info, folder: undefined, picked: undefined, checking: undefined });
  useTests.setState({ ...results(res("PAY-1 a", "passed"), res("PAY-2 b", "failed")), run: undefined, done: {}, info: { root: "/p", packages: [pkg], files: [{ file: T, package: "", tests: 2, nodes: [], sources: [] }], links: {} } as TestsInfo });
});
afterEach(() => {
  useExplorer.getState().leavePluginSpace(false);
  useExplorer.setState({ snapshot: was.snapshot });
  useContracts.setState({ root: undefined, info: undefined });
  useTests.setState({ results: {}, fileResults: {}, info: undefined, run: undefined, runs: [] });
});

describe("the view", () => {
  test("a folder's lines, counts and headline; never a score", () => {
    const [root, pay, rep] = folderViews(info, results(res("PAY-1 a", "passed"), res("PAY-2 b", "failed")));
    expect(pay!.files[0]!.lines.map((l) => l.state)).toEqual(["tested", "broken", "noproof", "assumed", "broken"]);
    expect(countLine(pay!.counts)).toBe("2 broken · 1 no proof · 1 assumed · 1 tested");
    expect(headline(pay!.counts)).toEqual({ state: "broken", text: "2 broken" });
    expect(headline(root!.counts)).toEqual({ state: "tested", text: "1 OK" });
    expect(headline(rep!.counts)).toBeUndefined();
    // what comes down from above shows, and isn't counted twice
    expect(pay!.inherited.map((l) => [l.line.id, l.from, l.state])).toEqual([["APP-R1", "", "checked"]]);
    expect(rep!.inherited.map((l) => [l.state, l.exempt])).toEqual([["exempt", "old"]]);
    expect(countLine(totals([root!, pay!, rep!]))).toBe("2 broken · 1 no proof · 1 assumed · 1 tested · 1 checked");
    // the page says how many hold first, each count in its colour
    expect(countParts(totals([root!, pay!, rep!]))).toEqual([
      { tone: "held", text: "2 hold" },
      { tone: "broken", text: "2 broken" },
      { tone: "open", text: "1 no proof" },
      { tone: "trusted", text: "1 assumed" },
    ]);
  });

  test("a pass older than the code is out of date, a failure stays broken", () => {
    const states = (at: number) => folderViews(info, results(res("PAY-1 a", "passed", at), res("PAY-2 b", "failed", at)))[1]!.files[0]!.lines.slice(0, 2).map((l) => l.state);
    expect(states(900)).toEqual(["outdated", "broken"]);
    const old = folderViews(info, results(res("PAY-2 b", "failed", 900)))[1]!.files[0]!.lines[1]!;
    expect(evidence(old)).toBe("1 test failed before the last change");
    expect(explain(old)).toContain("run it again");
  });

  test("the words beside a line", () => {
    const [one, two, three, trust, rule] = contractViews()[1]!.files[0]!.lines;
    expect([one, two, three, trust, rule].map((l) => evidence(l!))).toEqual(["1 test", "1 test failed", "No test yet", "Because they say so", "1 import breaks it"]);
    expect(explain(three!)).toContain("its name starts with PAY-3");
    expect(askText(two!)).toBe(["This is broken. Please fix the code, not the contract or its test.", "PAY-2 PAY-2 text", "When twice", "Then once", `Test ${T} fails: 2 charges`, "Contract: src/pay/.contracts/c.md, line 3"].join("\n"));
    expect(askText(three!)).toStartWith("Please write a test for this. Start the test's name with PAY-3.");
    expect(askText(rule!)).toContain("src/ui/a.ts:2 imports src/pay/ledger.ts");
  });
});

describe("IDE-52 a linked test that couldn't run says why", () => {
  const run = (over: Partial<TestRunSummary>): TestRunSummary => ({ id: "r1", root: "/p", package: "", runner: "bun", mode: "run", label: "x", status: "crashed", counts: { passed: 0, failed: 0, skipped: 0, todo: 0, total: 0 }, files: [T], startedAt: 3000, endedAt: 3100, exitCode: 1, command: "", ...over });
  const lines = (...rs: TestResult[]) => {
    useTests.setState({ ...results(...rs) });
    return contractViews()[1]!.files[0]!.lines;
  };

  test("the runner didn't start: Not run with the reason, also over an older pass; an older failure stays", () => {
    useTests.setState({ runs: [run({ note: "Error: Cannot find module 'vite'" })] });
    const [one, two] = lines(res("PAY-1 a", "passed"), res("PAY-2 b", "failed"));
    expect([one!.state, two!.state]).toEqual(["notrun", "broken"]);
    expect(evidence(one!)).toBe("1 test couldn't run");
    expect(explain(one!)).toContain("couldn't run");
    expect(cantRun([one!, two!])).toEqual([{ message: "Error: Cannot find module 'vite'", title: "Error: Cannot find module 'vite'", tests: 1, install: true }]);
    // a result that came later counts again
    expect(lines(res("PAY-1 a", "passed", 4000))[0]!.state).toBe("tested");
  });

  test("a package that isn't installed says so before any run", () => {
    const why = "vitest isn't installed here. Run install.";
    useTests.setState((s) => ({ runs: [], info: { ...s.info!, packages: [{ ...pkg, state: "notInstalled" as const, why }] } }));
    const all = lines();
    expect(cantRun(all)).toEqual([{ message: why, title: why, tests: 2, install: true }]);
    expect(all[0]!.state).toBe("notrun");
  });

  test("a test file that didn't load: its error, once for every file with the same one", () => {
    useTests.setState({ runs: [] });
    const at = (file: string) => ({ file, status: "failed" as const, run: "r9", at: 5000, errors: [{ message: `error: Cannot find package 'react' from '/p/${file}'`, frames: [] }] });
    useTests.setState({ results: {}, fileResults: { [T]: at(T), "b.test.ts": at("b.test.ts") } });
    const own = contractViews()[1]!.files[0]!.lines;
    const other = folderViews({ ...info, folders: [folder("b", [line("B-1", { tests: [linked("B-1 x", "b.test.ts")] })])] }, { results: {}, fileResults: useTests.getState().fileResults })[0]!.files[0]!.lines;
    expect(evidence(own[0]!)).toBe("1 test couldn't run");
    expect(explain(own[0]!)).toContain("before the test could run");
    expect(cantRun([...own, ...other])).toMatchObject([{ title: "error: Cannot find package 'react'", tests: 3, install: true }]);
  });

  test("only a file's last run counts, and one stopped by you says nothing", () => {
    const of = (...runs: TestRunSummary[]) => cantRunNow({ runs, fileResults: {} });
    expect(of(run({ note: "boom" }), run({ id: "r2", startedAt: 5000, status: "passed", counts: { passed: 1, failed: 0, skipped: 0, todo: 0, total: 1 } }))).toEqual({});
    expect(of(run({ status: "stopped" }))).toEqual({});
    expect(of(run({ status: "passed", note: "No test matched: refresh the tests" }))).toEqual({ [T]: { message: "No test matched: refresh the tests", at: 3100 } });
    expect(of(run({ status: "failed", installHint: { why: "Browsers aren't installed for chromium", command: "npx playwright install chromium" } }))[T]!.message).toContain("npx playwright install chromium");
  });

  test("its menu", () => {
    const r = { message: "m", title: "m", tests: 1, install: true };
    expect(labels(cantRunMenu(r))).toEqual(["Show output", "|", "Install packages", "|", "Copy the message", "|", "Ask Claude to fix"]);
    expect(labels(cantRunMenu({ ...r, install: false }))).not.toContain("Install packages");
  });
});

test("what is run: a line's tests by id, everything by file, end-to-end only from its own line", () => {
  const E = "e2e/pay.spec.ts";
  useTests.setState((s) => ({ info: { ...s.info!, packages: [pkg, { ...pkg, runner: "playwright" as const }], files: [...s.info!.files, { file: E, package: "", tests: 1, nodes: [], sources: [], e2e: true as const }] } }));
  const lines = [{ line: line("PAY-1", { tests: [linked("PAY-1 a"), linked("PAY-1 e", E)] }) }];
  expect(scopesFor(lines, true)).toEqual([{ package: "", files: [T] }]);
  expect(scopesFor(lines, false)).toEqual([
    { package: "", tests: [testId(T, ["PAY-1 a"])] },
    { package: "", e2e: true, tests: [testId(E, ["PAY-1 e"])] },
  ]);
});

test("the status bar's item opens the first broken line", () => {
  showBroken();
  expect(isSpaceView("contracts")).toBe(true);
  expect(useExplorer.getState().pluginSpace?.view).toBe("contracts");
  expect(useContracts.getState()).toMatchObject({ folder: "src/pay", picked: "src/pay/.contracts/c.md#PAY-2" });
});

describe("menus", () => {
  const view = (i: number) => contractViews()[1]!.files[0]!.lines[i]!;
  test("a line: open, run, record, copy, ask", () => {
    expect(labels(lineMenu(view(0)))).toEqual(["Open in the contract", "Open test in pay.test.ts:5", "|", "Run its test", "Tags…", "|", "Copy", "|", "Ask Claude to write down why"]);
    expect(labels(lineMenu(view(1)))).toEqual(["Open in the contract", "Open test in pay.test.ts:5", "|", "Run its test", "Tags…", "|", "Copy", "|", "Ask Claude to fix", "Ask Claude to write down why"]);
    expect(labels(lineMenu(view(2)))).toEqual(["Open in the contract", "|", "Tags…", "|", "Copy", "|", "Ask Claude to write the test", "Ask Claude to write down why"]);
    expect(labels(lineMenu(view(4)))).toContain("Record as known");
    // a rule from above also leads to its own folder
    expect(labels(lineMenu(contractViews()[1]!.inherited[0]!))).toContain("Show in Whole project");
  });
  test("a folder, the empty space, a test, an import, a note, a problem", () => {
    expect(labels(folderMenu(contractViews()[1]!))).toEqual(["Show contract", "Open c.md", "|", "Run its tests", "Tags…", "|", "Copy", "|", "Write more of its contracts with Claude"]);
    expect(labels(areaMenu())).toEqual(["Show Contracts", "|", "Check all", "Read the contracts again", "|", "Write contracts with Claude", "Ask Claude to tag the contracts"]);
    useExplorer.getState().enterPluginSpace("contracts");
    expect(labels(areaMenu())).toEqual(["Check all", "Read the contracts again", "List by tag", "|", "Write contracts with Claude", "Ask Claude to tag the contracts"]);
    expect(labels(testMenu(view(1).proof.tests[0]!))).toEqual(["Open test", "Show in Tests", "|", "Copy", "Copy the message"]);
    expect(labels(violationMenu(breaks))).toEqual(["Open the import", "|", "Copy"]);
    expect(labels(noteMenu({ name: "n", file: "a.md" }))).toEqual(["Open", "|", "Copy"]);
    expect(labels(problemMenu({ file: "a.md", line: 1, message: "m" }))).toEqual(["Open in the contract", "|", "Copy the message", "Copy"]);
  });
  test("IDE-31 written contracts: save or let go, a contract in or out, a line and what breaks it", () => {
    const line = view(4);
    useContractsDraft.setState({ open: true, draft: undefined, off: [] });
    expect(labels(draftMenu())).toEqual(["Back to the contracts"]);
    const draft = { id: "d", engine: "claude" as const, dir: "", at: 0, files: [], problems: [], left: [] };
    useContractsDraft.setState({ open: false, draft: { ...draft, state: "working" } });
    expect(labels(draftMenu())).toEqual(["Show them", "|", "Stop"]);
    useContractsDraft.setState({ open: true, draft: { ...draft, state: "ready" } });
    expect(labels(draftMenu())).toEqual(["Back to the contracts", "|", "Save the ticked ones", "|", "Discard"]);
    const file = contractViews()[1]!.files[0]!.file;
    expect(labels(draftFileMenu(file, [line], true))).toEqual(["Leave it out", "|", "Copy its lines", "Copy its path"]);
    expect(labels(draftFileMenu(file, [line], false))[0]).toBe("Save it too");
    expect(labels(draftLineMenu(line)).slice(-2)).toEqual(["Copy the line", "Copy the ID"]);
    expect(labels(draftLineMenu(line))[0]).toStartWith("Open ");
    useContractsDraft.setState({ open: false, draft: undefined });
  });
  test("the Files tree: a folder's contract, or a first one; not inside .contracts", () => {
    expect(labels(folderContractEntry("src/pay"))).toEqual(["Show contract"]);
    expect(labels(folderContractEntry("src/ui"))).toEqual(["New contract", "Write its contract with Claude"]);
    expect(folderContractEntry("src/pay/.contracts")).toEqual([]);
  });
  test("the palette", () => {
    expect(contractsCommands().map((c) => c.id)).toEqual(["contracts.show", "contracts.checkAll", "contracts.write"]);
  });
});

describe("the knowledge in them", () => {
  const known: ContractsInfo = {
    ...info,
    folders: [
      folder("src/pay", [line("PAY-1", { text: "zapłata tylko raz", because: "two pages paid twice", tickets: ["SHOP-21", "#4"] }), line("PAY-11", { how: "read again", tickets: ["SHOP-214", "#45"] })]),
      folder("", [line("APP-1")], { concepts: [{ name: "Left to pay", file: ".contracts/concepts/l.md", text: "The total minus payments." }] }),
    ],
  };
  const find = (q: string) => searchContracts(folderViews(known, results()), q).map((f) => [f.dir, ...f.lines.map((l) => l.line.id), ...f.concepts.map((c) => c.name)]);
  test("IDE-44 a ticket or an ID finds its own lines, not those it is the start of; words are looked for in all that's written", () => {
    expect(find("SHOP-21")).toEqual([["src/pay", "PAY-1"]]);
    expect(find("#45")).toEqual([["src/pay", "PAY-11"]]);
    expect(find("pay-1")).toEqual([["src/pay", "PAY-1"]]);
    expect(find("twice pages")).toEqual([["src/pay", "PAY-1"]]);
    expect(find("zaplata")).toEqual([["src/pay", "PAY-1"]]);
    expect(find("minus")).toEqual([["", "Left to pay"]]);
    expect(find("nothing like it")).toEqual([]);
    expect(find("#2")).toEqual([]);
    expect(find("SHOP-2")).toEqual([]);
    expect(find(" ")).toEqual([]);
  });
  test("an issue's number opens on the project's host; a tracker's needs the tracker", () => {
    const gh = { url: "git@github.com:acme/shop.git", provider: "github" as const };
    expect(ticketPage("#45", gh)).toBe("https://github.com/acme/shop/issues/45");
    expect(ticketPage("acme/other#2", gh)).toBe("https://github.com/acme/other/issues/2");
    expect(ticketPage("!3", { url: "https://gitlab.com/a/b", provider: "gitlab" })).toBe("https://gitlab.com/a/b/-/merge_requests/3");
    expect(ticketPage("SHOP-1", gh)).toBeUndefined();
    expect(ticketPage("#45", undefined)).toBeUndefined();
  });
  test("a ticket's menus lead to its lines, and picking a folder ends the search", () => {
    useContracts.setState({ info: known });
    expect(labels(ticketNoteMenu("#45", "https://x.dev/45"))).toEqual(["Open in browser", "|", "Show its contract lines", "|", "Copy number", "Copy link"]);
    expect(labels(ticketNoteMenu("SHOP-9"))).toEqual(["Copy number"]);
    const [entry] = ticketLinesEntry("SHOP-214");
    (entry as { onSelect: () => void }).onSelect();
    expect(useContracts.getState().query).toBe("SHOP-214");
    expect(isSpaceView(useExplorer.getState().pluginSpace!.view as never)).toBe(true);
    pickFolder("src/pay");
    expect(useContracts.getState().query).toBeUndefined();
  });
  test("a line with a reason of its own opens it; reasons between the lines can be moved; what's wrong in either file is the folder's", () => {
    const [pay] = folderViews({ ...known, folders: [folder("src/pay", [line("PAY-1", { because: "a", why: { file: "src/pay/.contracts/why/c.md", line: 3 } })])] }, results());
    expect(labels(lineMenu(pay!.files[0]!.lines[0]!))).toContain("Open its reason");
    expect(labels(folderMenu(pay!))).not.toContain("Move the reasons to their own file");
    expect(labels(folderMenu(folderViews(known, results())[0]!))).toContain("Move the reasons to their own file");
    expect(folderProblems({ problems: [{ file: "src/pay/.contracts/why/c.md", line: 1, message: "m" }, { file: ".contracts/a.md", line: 1, message: "n" }] }, "src/pay")).toHaveLength(1);
  });
  test("asking why wants a source, and nothing written without one", () => {
    const l = folderViews(known, results())[0]!.files[0]!.lines[1]!;
    expect(askWhyText(l)).toContain("only what you can point to");
    expect(askWhyText(l)).toContain("src/pay/.contracts/why/c.md");
    expect(askWhyText(l)).toContain("src/pay/.contracts/c.md, line 3");
  });
});

describe("tags", () => {
  const pay = folder("src/pay", [line("PAY-1", { tests: [linked("PAY-1 a")] }), line("PAY-2", { tags: ["refunds", "Money"] })]);
  pay.files[0]!.tags = ["money"];
  const tagged: ContractsInfo = { ...info, folders: [folder("", [line("APP-1"), line("APP-2", { tags: ["Refunds"] })]), pay] };
  const views = () => folderViews(tagged, results(res("PAY-1 a", "passed")));
  const short = (gs: ReturnType<typeof tagGroups>) => gs.map((g) => `${g.name}: ${g.contracts.map((c) => `${c.dir || "/"} ${c.lines.map((l) => l.line.id).join("+")}`).join(", ")}`);

  test("IDE-51 lines come together by tag across folders, a contract's and their own; what has none is last, and never lost", () => {
    expect(short(tagGroups(views()))).toEqual(["money: src/pay PAY-1+PAY-2", "Refunds: / APP-2, src/pay PAY-2", `${NO_TAG}: / APP-1`]);
    expect(tagGroups(views())[0]!.counts).toEqual({ tested: 1, noproof: 1 });
    expect(allTags(views())).toEqual(["money", "Refunds"]);
    const empty = folder("src/new", []);
    empty.files[0]!.tags = ["new"];
    expect(short(tagGroups(folderViews({ ...info, folders: [empty] }, results())))).toEqual(["new: src/new "]);
  });
  test("a contract's lines by their own tags, the rest last", () => {
    expect(linesByTag(views()[1]!.files[0]!.lines).map((g) => [g.name, g.rows.length])).toEqual([
      ["Money", 1],
      ["refunds", 1],
      ["Other lines", 1],
    ]);
  });
  test("the search finds them", () => {
    expect(searchContracts(views(), "money").flatMap((f) => f.lines.map((l) => l.line.id))).toEqual(["PAY-1", "PAY-2"]);
  });
  test("menus: a tag, a contract, and Tags… where they are changed", () => {
    useContracts.setState({ info: tagged });
    const [money] = tagGroups(views());
    expect(labels(tagMenu(money!))).toEqual(["Show money", "|", "Run its tests", "|", "Copy the tag"]);
    expect(labels(tagMenu({ key: "money", name: "money" }))).toEqual(["Show money", "|", "Copy the tag"]);
    expect(labels(contractMenu(money!.contracts[0]!))).toEqual(expect.arrayContaining(["Open c.md", "Show src/pay", "Run its tests", "Tags…"]));
    const v = views()[1]!;
    expect(labels(lineMenu(v.files[0]!.lines[0]!))).toContain("Tags…");
    expect(labels(folderMenu(v))).toContain("Tags…");
    expect(askTagsText(views())).toContain("money, Refunds");
  });
  test("picking a tag and a folder take turns, and the list remembers how it is grouped", () => {
    useContracts.setState({ info: tagged });
    listBy("tags");
    expect([useContracts.getState().list, useContracts.getState().tag]).toEqual(["tags", "money"]);
    pickTag("refunds", "x");
    pickFolder("src/pay");
    expect([useContracts.getState().tag, useContracts.getState().tagFile]).toEqual([undefined, undefined]);
    listBy("folders");
    expect(useContracts.getState().list).toBe("folders");
  });
});

describe("beside the code", () => {
  const ids = (ls?: { line: { id: string } }[]) => ls?.map((l) => l.line.id).join();
  test("IDE-53 a file has the lines its tests prove, those its imports break or a check names, and its folder's other rules; none of them, nothing", () => {
    const views = contractViews();
    const service = fileContracts(views, "src/pay/s.ts", [T])!;
    expect([service.dir, ids(service.about), ids(service.rules)]).toEqual(["src/pay", "PAY-2,PAY-R1,PAY-1", "APP-R1"]);
    expect(headline(service.counts)).toEqual({ state: "broken", text: "2 broken" });
    // a file nothing names: only the rules, not how the service behaves
    const other = fileContracts(views, "src/pay/other.ts", [])!;
    expect([ids(other.about), ids(other.rules)]).toEqual(["", "PAY-R1,APP-R1"]);
    // the one that breaks a rule of another folder
    expect(ids(fileContracts(views, "src/ui/a.ts", [])!.about)).toBe("PAY-R1");
    expect(ids(fileContracts(views, T, [])!.about)).toBe("PAY-2,PAY-1");
    // exempt here, and said so
    expect(fileContracts(views, "src/rep/x.ts", [])!.rules.map((l) => l.exempt)).toEqual(["old"]);
    expect(fileContracts(folderViews({ ...info, folders: [info.folders[1]!] }, results()), "lib/x.ts", [])).toBeUndefined();
  });
  test("an import that breaks a rule is said on its line; one written down as known isn't", () => {
    expect(breaksIn(contractViews(), "src/ui/a.ts").map((b) => [b.line, b.rule.line.id])).toEqual([[2, "PAY-R1"]]);
    expect(breaksIn(contractViews(), "src/pay/ledger.ts")).toEqual([]);
    breaks.known = true;
    expect(breaksIn(contractViews(), "src/ui/a.ts")).toEqual([]);
    delete breaks.known;
  });
  test("menus", () => {
    const f = fileContracts(contractViews(), "src/pay/s.ts", [T])!;
    expect(labels(fileContractsMenu(f, "src/pay/s.ts"))).toEqual(["Show the contract of src/pay", "|", "Run the tests of this file's lines", "|", "Copy"]);
    expect(labels(lineInCodeMenu(f.about[0]!)).slice(0, 3)).toEqual(["Show in Contracts", "Open in the contract", "Open test in pay.test.ts:5"]);
    expect(labels(lineInCodeMenu(f.rules[0]!))).not.toContain("Show in Whole project");
  });
});
