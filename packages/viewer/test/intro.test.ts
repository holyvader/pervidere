import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { introCardEntries, introChipEntries, introOfferEntries, introStepEntries } from "../src/components/intro/introMenus.tsx";
import { rowEntries } from "../src/components/welcome/welcomeMenus.tsx";
import { threadHooks, useAgent } from "../src/lib/agent.ts";
import { refsOf } from "../src/lib/agentRefs.ts";
import { useAssistants } from "../src/lib/assistants.ts";
import { openPalette, useCodeEditor } from "../src/lib/codeEditor.ts";
import { showContracts } from "../src/lib/contracts.ts";
import { showFlows } from "../src/lib/flowRuns.ts";
import { answerOffer, closeIntro, endIntro, foldIntro, goStep, introDid, introStep, markStep, nextStep, openIntro, showMe, showSteps, skipStep, startOver, toggleIntro, unskipStep, useIntro } from "../src/lib/intro.ts";
import { type IntroContext, type IntroRecord, introSummary, nextOpen, parseRecord, placeCard, progress, shouldOffer, STEP_IDS, stateOf, stepsFor, thingsToTry } from "../src/lib/introSteps.ts";
import { useScripts } from "../src/lib/scripts.ts";
import { restore, stash } from "../src/lib/workspace.ts";
import { useExplorer } from "../src/store.ts";

/* The Tour of Pervidere: what is kept, its steps, what ticks one and what doesn't, its menus, its place. */

const node = (id: string, kind: GraphNode["kind"] = "component"): GraphNode => ({ id, kind, name: id.split("/").at(-1)!, filePath: id, file: true, exported: true, loc: { line: 1, col: 1 } }) as unknown as GraphNode;
const snap = (ids: string[], over: Partial<Snapshot> = {}, kind?: GraphNode["kind"]): Snapshot =>
  ({ schemaVersion: 3, createdAt: "2026-12-10T00:00:00.000Z", rootDir: "/w/shop", framework: "react", stats: { files: ids.length, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: Object.fromEntries(ids.map((id) => [id, node(id, kind)])), edges: [], ...over }) as unknown as Snapshot;
const FILES = ["src/App.tsx", "src/Button.tsx", "src/Card.tsx"];
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : `${"disabled" in e && e.disabled ? "-" : ""}${String("label" in e ? e.label : "")}`));

const KEYS = { file: "⌘P", commands: "⇧⌘P", inspect: "⇧⌘C" };
const ctx = (over: Partial<IntroContext> = {}): IntroContext => ({ snapshot: snap(FILES), assistantsOn: true, aiName: "Claude", desktop: false, serverUp: false, canWelcome: true, keys: KEYS, ...over });
const rec = (over: Partial<IntroRecord> = {}): IntroRecord => ({ v: 1, first: false, offered: true, state: "on", open: true, face: "step", at: "find", done: [], skipped: [], ...over });

describe("what is kept", () => {
  test("none yet: a first start only where the app never ran", () => {
    expect(parseRecord(undefined, true)).toMatchObject({ first: true, offered: false, state: "idle" });
    expect(parseRecord(undefined, false)).toMatchObject({ first: false, offered: false, state: "idle" });
  });
  test("anything unreadable is never a first start", () => {
    for (const raw of [null, "unreadable", 4, [], {}, { v: 0, first: true }, { v: 2, first: true, offered: false }]) expect(parseRecord(raw, true)).toEqual({ v: 1, first: false, offered: true, state: "idle", open: false, face: "step", done: [], skipped: [] });
  });
  test("an unknown step is dropped; a step isn't done and skipped at once", () => {
    const r = parseRecord({ v: 1, first: true, offered: true, state: "on", open: true, at: "gone", done: ["flows", "gone", "find"], skipped: ["find", "ask", 3] }, false);
    expect(r).toEqual({ v: 1, first: true, offered: true, state: "on", open: true, face: "list", done: ["find", "flows"], skipped: ["ask"] });
    const whole = rec({ at: "ask", done: ["find"], skipped: ["diagram"], open: false });
    expect(parseRecord(JSON.parse(JSON.stringify(whole)), true)).toEqual(whole);
  });
});

test("IDE-24 offered once: at the first start only, never to a test browser, never twice", () => {
  const first = { first: true, offered: false, webdriver: false, project: true, away: false };
  expect(shouldOffer(first)).toBe(true);
  // already asked (answered or not), an app that ran before, a browser driven by tests, no project, a comparison
  for (const no of [{ offered: true }, { first: false }, { webdriver: true }, { project: false }, { away: true }]) expect(shouldOffer({ ...first, ...no })).toBe(false);
});

describe("the steps", () => {
  test("six, with the keys and the assistant's name", () => {
    const s = stepsFor(ctx({ aiName: "Codex" }));
    expect(s.map((x) => x.id)).toEqual([...STEP_IDS]);
    expect(s[0]!.text).toBe("Press ⌘P and type a file's name. ⇧⌘P lists every command, this tour too.");
    expect(s[3]).toMatchObject({ title: "Ask Codex about a piece of code", action: "Open Codex" });
    expect(s[5]!.text).toContain("Codex draws a draft. Nothing runs until you save it");
    expect(JSON.stringify(s)).not.toContain("Claude");
    expect(thingsToTry(s)).toBe("Six things to try on this project");
  });
  test("every assistant off: four, and none named", () => {
    const s = stepsFor(ctx({ assistantsOn: false, aiName: "Claude" }));
    expect(s.map((x) => x.id)).toEqual(["find", "diagram", "preview", "contracts"]);
    expect(JSON.stringify(s)).not.toMatch(/Claude|Codex|Gemini|assistant/i);
    expect(thingsToTry(s)).toBe("Four things to try on this project");
  });
  test("a folder without components, and an empty one, say why", () => {
    const why = (snapshot: Snapshot | undefined) => stepsFor(ctx({ snapshot })).map((x) => x.unavailable?.short);
    expect(why(snap(["src/a.ts"], {}, "function"))).toEqual([undefined, undefined, "No React components here", undefined, undefined, undefined]);
    expect(why(snap([]))).toEqual([undefined, "Nothing here to draw", "No React components here", undefined, undefined, undefined]);
    expect(why(undefined).every((x) => !x)).toBe(true);
  });
  test("the hint while nothing runs, its link only where Welcome opens; the window's tip in the desktop app", () => {
    const preview = (over: Partial<IntroContext>) => stepsFor(ctx(over))[2]!;
    expect(preview({}).hint).toEqual({ before: "Your app isn't running: start its dev server from ", link: "Welcome", after: " or the Scripts tab, or type its address in the preview." });
    expect(preview({ canWelcome: false }).hint!.link).toBeUndefined();
    expect(preview({ serverUp: true }).hint).toBeUndefined();
    expect(preview({}).tip).toBeUndefined();
    expect(preview({ desktop: true }).tip).toContain("a window of its own");
  });
  test("how far: what the project hasn't got isn't counted, skipped counts towards the end", () => {
    const steps = stepsFor(ctx({ snapshot: snap(["src/a.ts"], {}, "function") }));
    expect(progress(rec({ done: ["find", "ask"], skipped: ["diagram"] }), steps)).toEqual({ done: 2, skipped: 1, total: 5, finished: false });
    const end = rec({ done: ["find", "ask", "contracts", "flows"], skipped: ["diagram"] });
    expect(progress(end, steps)).toEqual({ done: 4, skipped: 1, total: 5, finished: true });
    expect(steps.map((s) => stateOf(end, s))).toEqual(["done", "skipped", "na", "done", "done", "done"]);
    expect(nextOpen(end, steps, "flows")).toBeUndefined();
    // round to the ones left before
    expect(nextOpen(rec({ done: ["flows"] }), steps, "flows")!.id).toBe("find");
    // the only one left is the one shown: nothing comes next
    expect(nextOpen(rec({ done: ["find", "ask", "contracts", "diagram"] }), steps, "flows")).toBeUndefined();
  });
  test("Welcome's row says how far", () => {
    const steps = stepsFor(ctx());
    expect(introSummary(rec({ state: "idle" }), steps)).toBe("Six things to try on this project");
    expect(introSummary(rec({ done: ["find", "ask"] }), steps)).toBe("2 of 6 done");
    expect(introSummary(rec({ state: "ended", done: ["find"] }), steps)).toBe("1 of 6 done");
    expect(introSummary(rec({ state: "done", done: ["find"] }), steps)).toBe("Done");
    expect(labels(rowEntries("Open the tour", () => {}))).toEqual(["Open the tour"]);
  });
});

test("where the card goes", () => {
  const at = (colW: number, colH: number, panelH = 0, lite = false) => placeCard({ colW, colH, panelH, lite });
  expect(at(680, 838)).toEqual({ place: "corner", bottom: 12, maxHeight: 440 });
  // above the bottom panel, and lower than it is tall when there's little room
  expect(at(680, 838, 260)).toEqual({ place: "corner", bottom: 272, maxHeight: 440 });
  expect(at(680, 640, 260)).toEqual({ place: "corner", bottom: 272, maxHeight: 356 });
  // the lite message box: beside it when the column is wide, else at the top
  expect(at(1320, 838, 0, true).place).toBe("corner");
  expect(at(1319, 838, 0, true)).toEqual({ place: "top", maxHeight: 440 });
  expect(at(1080, 500, 0, true)).toEqual({ place: "top", maxHeight: 338 });
  // too narrow, too low, or no room at the top
  expect(at(60, 738)).toEqual({ place: "window" });
  expect(at(363, 838).place).toBe("window");
  expect(at(364, 838).place).toBe("corner");
  expect(at(680, 523, 260).place).toBe("window");
  expect(at(680, 524, 260).place).toBe("corner");
  expect(at(1080, 401, 0, true).place).toBe("window");
});

// ── on the real stores ───────────────────────────────────────────────────────────────────────────

const st = () => useExplorer.getState();
const record = () => useIntro.getState().record;
const turn = () => new Promise((r) => setTimeout(r, 5));
const before = { snapshot: st().snapshot, name: st().snapshotName, on: useAssistants.getState().on };
const show = (id: IntroRecord["at"]) => useIntro.setState({ record: rec({ at: id }) });

beforeEach(async () => {
  useIntro.setState({ record: rec({ state: "idle", open: false }), offer: false });
  useAssistants.setState({ on: ["claude"] });
  useCodeEditor.setState({ palette: undefined });
  useAgent.setState({ refs: [], insert: undefined });
  st().leavePluginSpace();
  st().setSnapshot(snap(FILES), "shop.json");
  await turn();
});
afterEach(() => useIntro.setState({ record: rec({ state: "idle", open: false }) }));
afterAll(() => {
  useAssistants.setState({ on: before.on });
  st().leavePluginSpace();
  if (before.snapshot) st().setSnapshot(before.snapshot, before.name ?? "");
});

describe("what ticks a step", () => {
  test("find: a picker opening, not closing, nor the line's and the file's own", () => {
    show("find");
    openPalette("line");
    openPalette(undefined);
    openPalette("symbols");
    openPalette(undefined);
    expect(record().done).toEqual([]);
    for (const p of ["files", "recent", "project", "commands"] as const) {
      show("find");
      openPalette(p);
      expect(record().done).toEqual(["find"]);
      openPalette(undefined);
    }
    // open already when the step came up
    openPalette("files");
    show("find");
    openPalette(undefined);
    expect(record().done).toEqual([]);
  });

  test("IDE-25 a restored diagram, a project switch and an assistant's edit tick nothing", async () => {
    show("diagram");
    // the same project read again: its diagram comes back in a second change
    useIntro.setState({ record: rec({ state: "idle" }) });
    st().addNodes(["src/App.tsx"]);
    show("diagram");
    let grew = 0;
    const stop = useExplorer.subscribe((s, p) => void (s.snapshot === p.snapshot && s.visible.length > p.visible.length && grew++));
    st().setSnapshot(snap(FILES, { createdAt: "2026-12-11T00:00:00.000Z" }), "shop.json");
    expect(st().visible).toContain("src/App.tsx");
    expect(grew).toBe(1);
    // another project, as it was left
    const other = stash();
    st().setSnapshot(snap(["src/Other.tsx"], { rootDir: "/w/other" }), "other.json");
    await turn();
    restore(other);
    expect(st().visible).toContain("src/App.tsx");
    await turn();
    // an assistant's edit draws what it brought
    st().followSnapshot(snap([...FILES, "src/New.tsx"]), st().snapshotName!, ["src/New.tsx"]);
    expect(st().visible).toContain("src/New.tsx");
    await turn();
    // a comparison puts its changes on the canvas
    const diff = { compared: "a".repeat(40), base: { ref: "main", sha: "a".repeat(40) }, head: { ref: "x", sha: "b".repeat(40) }, nodes: { "src/Card.tsx": "changed" }, edges: {}, files: {} };
    st().setSnapshot(snap(FILES, { diff } as unknown as Partial<Snapshot>), "diff.json");
    expect(st().visible.length).toBeGreaterThan(0);
    await turn();
    stop();
    expect(record().done).toEqual([]);
    // and then you add one
    st().setSnapshot(snap(FILES, { rootDir: "/w/third" }), "third.json");
    await turn();
    st().addNodes(["src/Button.tsx"]);
    expect(record().done).toEqual(["diagram"]);
  });

  test("diagram: bringing the last one back is yours; taking elements off isn't adding", () => {
    show("diagram");
    st().hideNodes(["src/App.tsx"]);
    expect(record().done).toEqual([]);
    useExplorer.setState({ lastDiagram: { visible: ["src/App.tsx"], placed: [], selectedId: undefined } });
    st().bringBackDiagram();
    expect(record().done).toEqual(["diagram"]);
  });

  test("IDE-25 only the step shown is watched, and only while the tour is on", () => {
    show("find");
    st().addNodes(["src/App.tsx"]);
    showContracts();
    introDid("preview");
    expect(record().done).toEqual([]);
    st().leavePluginSpace();
    // the list shows no step; ended, nothing is followed
    useIntro.setState({ record: rec({ at: "contracts", face: "list" }) });
    showContracts();
    st().leavePluginSpace();
    useIntro.setState({ record: rec({ at: "contracts", state: "ended", open: false }) });
    showContracts();
    st().leavePluginSpace();
    expect(record().done).toEqual([]);
    // folded, it goes on
    useIntro.setState({ record: rec({ at: "contracts", open: false }) });
    showContracts();
    expect(record()).toMatchObject({ done: ["contracts"], open: false, face: "step", at: "contracts" });
  });

  test("preview: the pick says so, once and on its own step", () => {
    show("preview");
    st().inspect("src/App.tsx");
    expect(record().done).toEqual([]);
    introDid("preview");
    introDid("preview");
    expect(record().done).toEqual(["preview"]);
  });

  test("flows and contracts: entering the view", () => {
    show("flows");
    showContracts();
    expect(record().done).toEqual([]);
    showFlows();
    expect(record().done).toEqual(["flows"]);
    // there already when the step came up
    show("flows");
    showFlows();
    expect(record().done).toEqual([]);
  });

  test("ask: what you attach, a file or a quote put in the box; no other text, nor a message taken back", () => {
    const ticks = (f: () => void) => {
      useAgent.setState({ refs: [], insert: undefined });
      show("ask");
      f();
      return record().done.includes("ask");
    };
    const a = useAgent.getState();
    expect(ticks(() => a.attach(["src/App.tsx"]))).toBe(true);
    expect(ticks(() => a.attachLines("src/App.tsx", 1, 3))).toBe(true);
    expect(ticks(() => a.insertText("@src/a.ts "))).toBe(true);
    expect(ticks(() => a.insertText("> quoted\n\n"))).toBe(true);
    expect(ticks(() => a.insertText("/skill "))).toBe(false);
    expect(ticks(() => a.insertText("Give me a short tour"))).toBe(false);
    expect(ticks(() => a.setOpen(true))).toBe(false);
    expect(
      ticks(() => {
        const key = threadHooks.key()!;
        threadHooks.update(key.root, key.thread, () => ({ queue: [{ id: "q1", text: "later", refs: refsOf(st().snapshot!, ["src/App.tsx"]) }] }));
        a.unqueue("q1", true);
        expect(useAgent.getState().refs).toHaveLength(1);
      }),
    ).toBe(false);
    useAgent.setState({ refs: [], insert: undefined });
  });
});

describe("what you press", () => {
  test("a tick waits for Next; Skip goes on by itself; the last one leads to the end", () => {
    openIntro();
    expect(record()).toMatchObject({ state: "on", open: true, face: "step", at: "find" });
    markStep("find", true);
    expect(record()).toMatchObject({ face: "step", at: "find", done: ["find"] });
    nextStep();
    expect(record().at).toBe("diagram");
    skipStep("diagram");
    expect(record()).toMatchObject({ at: "preview", skipped: ["diagram"] });
    // in the list, skipping stays there
    showSteps();
    skipStep("ask");
    expect(record()).toMatchObject({ face: "list", at: "preview", skipped: ["diagram", "ask"] });
    unskipStep("ask");
    expect(record().skipped).toEqual(["diagram"]);
    for (const id of ["preview", "ask", "contracts", "flows"] as const) markStep(id, true);
    goStep("flows");
    nextStep();
    expect(record().face).toBe("finish");
    closeIntro();
    expect(record()).toMatchObject({ state: "done", open: false });
    openIntro();
    expect(record()).toMatchObject({ state: "on", open: true, face: "list" });
  });
  test("folded and back as it was; ended and opened again: the same step and ticks", () => {
    openIntro();
    goStep("contracts");
    markStep("find", true);
    foldIntro();
    expect(record()).toMatchObject({ state: "on", open: false });
    toggleIntro();
    expect(record()).toMatchObject({ open: true, face: "step", at: "contracts" });
    endIntro();
    expect(record()).toMatchObject({ state: "ended", open: false });
    openIntro();
    expect(record()).toMatchObject({ state: "on", at: "contracts", done: ["find"] });
    startOver();
    expect(record()).toMatchObject({ at: "find", face: "step", done: [], skipped: [] });
  });
  test("a done step skipped does nothing; a skipped one done isn't skipped", () => {
    show("find");
    markStep("find", true);
    skipStep("find");
    expect(record()).toMatchObject({ done: ["find"], skipped: [] });
    skipStep("ask");
    markStep("ask", true);
    expect(record()).toMatchObject({ done: ["find", "ask"], skipped: [] });
  });
  test("the assistants turned off and on: their steps come back as they were", () => {
    show("ask");
    markStep("ask", true);
    goStep("flows");
    useAssistants.setState({ on: [] });
    expect(introStep()).toBeUndefined();
    showFlows();
    expect(record().done).toEqual(["ask"]);
    useAssistants.setState({ on: ["claude"] });
    expect(introStep()!.id).toBe("flows");
  });
  test("no project: the list; Not now leaves nothing on", () => {
    st().unloadSnapshot();
    openIntro();
    expect(record()).toMatchObject({ state: "on", face: "list" });
    useIntro.setState({ record: rec({ state: "idle", open: false }), offer: true });
    answerOffer(false);
    expect(useIntro.getState()).toMatchObject({ offer: false, record: { state: "idle", open: false } });
  });
});

test("IDE-26 Show me runs no script, changes no file and sends nothing", async () => {
  // (set in the stores, not spied on: a store's next state would carry the spy along)
  const { run } = useScripts.getState();
  const { send } = useAgent.getState();
  const called: string[] = [];
  useScripts.setState({ run: (async () => void called.push("run")) as unknown as typeof run });
  useAgent.setState({ send: (async () => void called.push("send")) as unknown as typeof send });
  const asked: string[] = [];
  const fetched = spyOn(globalThis, "fetch").mockImplementation((async (url: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${String(url)}`);
    return new Response("{}", { headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch);
  try {
    for (const id of STEP_IDS) {
      show(id);
      showMe(id);
      await turn();
    }
    expect(useCodeEditor.getState().palette).toBe("files");
    expect(st().panels).toMatchObject({ diagram: true, preview: true });
    expect(st().pluginSpace?.view).toBe("flows");
    expect(called).toEqual([]);
    expect(asked.filter((a) => !a.startsWith("GET "))).toEqual([]);
  } finally {
    useScripts.setState({ run });
    useAgent.setState({ send });
    fetched.mockRestore();
    st().setSearchOpen(false);
    st().setPanel("diagram", false);
    st().setPanel("preview", false);
  }
});

describe("right-click menus", () => {
  const step = stepsFor(ctx())[1]!;
  test("the card", () => {
    expect(labels(introCardEntries({ face: "step", step: { id: "find", state: "todo" } }))).toEqual(["Show all steps", "|", "Skip this step", "Hide the tour", "Start over", "|", "End the tour"]);
    expect(labels(introCardEntries({ face: "step", step: { id: "find", state: "done" } }))[2]).toBe("-Skip this step");
    expect(labels(introCardEntries({ face: "step", step: { id: "find", state: "na" } }))[2]).toBe("-Skip this step");
    expect(labels(introCardEntries({ face: "step", step: { id: "find", state: "skipped" } }))[2]).toBe("Don't skip this step");
    expect(labels(introCardEntries({ face: "list", step: undefined }))).toEqual(["-Show all steps", "|", "Hide the tour", "Start over", "|", "End the tour"]);
    expect(labels(introCardEntries({ face: "finish", step: undefined }))).toEqual(["Show all steps", "|", "Hide the tour", "Start over", "|", "End the tour"]);
  });
  test("a step in the list", () => {
    expect(labels(introStepEntries(step, "todo", true))).toEqual(["Open this step", "Add elements…", "|", "Mark as done", "Skip this step"]);
    expect(labels(introStepEntries(step, "done", true))).toEqual(["Open this step", "Add elements…", "|", "Mark as not done", "-Skip this step"]);
    expect(labels(introStepEntries(step, "skipped", true))).toEqual(["Open this step", "Add elements…", "|", "Mark as done", "Don't skip this step"]);
    expect(labels(introStepEntries(step, "na", true))).toEqual(["Open this step", "-Add elements…", "|", "-Mark as done", "-Skip this step"]);
    expect(labels(introStepEntries(step, "todo", false))[1]).toBe("-Add elements…");
  });
  test("the chip and the first start's question", () => {
    expect(labels(introChipEntries({ open: true, step: { id: "find", state: "todo" } }))).toEqual(["Hide the tour", "|", "Skip this step", "|", "End the tour"]);
    expect(labels(introChipEntries({ open: false, step: { id: "find", state: "done" } }))).toEqual(["Show the tour", "|", "-Skip this step", "|", "End the tour"]);
    expect(labels(introChipEntries({ open: true, step: undefined }))[2]).toBe("-Skip this step");
    expect(labels(introOfferEntries())).toEqual(["Start the tour", "Not now"]);
  });
});
