import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { introCardEntries, introChipEntries, introOfferEntries, introStepEntries, onwardLabel } from "../src/components/intro/introMenus.tsx";
import { rowEntries } from "../src/components/welcome/welcomeMenus.tsx";
import { threadHooks, useAgent } from "../src/lib/agent.ts";
import { refsOf } from "../src/lib/agentRefs.ts";
import { useAssistants } from "../src/lib/assistants.ts";
import { openPalette, useCodeEditor } from "../src/lib/codeEditor.ts";
import { showContracts } from "../src/lib/contracts.ts";
import { showFlows } from "../src/lib/flowRuns.ts";
import { answerOffer, closeIntro, endIntro, foldIntro, goStep, introDid, introStep, markStep, nextStep, openIntro, showEnd, showMe, showSteps, skipStep, startIntro, startOver, toggleIntro, unskipStep, useIntro } from "../src/lib/intro.ts";
import { cardNow, type IntroContext, type IntroRecord, introSummary, moreText, nextOpen, numberOf, parseRecord, placeCard, progress, shouldOffer, STEP_IDS, stateOf, stepsFor, thingsToTry } from "../src/lib/introSteps.ts";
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
const ctx = (over: Partial<IntroContext> = {}): IntroContext => ({ snapshot: snap(FILES), assistantsOn: true, aiName: "Claude", desktop: false, running: false, canWelcome: true, keys: KEYS, ...over });
const NONE = { done: [], skipped: [] };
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
    expect(thingsToTry(NONE, s)).toBe("Six things to try on this project");
  });
  test("every assistant off: four, and none named", () => {
    const s = stepsFor(ctx({ assistantsOn: false, aiName: "Claude" }));
    expect(s.map((x) => x.id)).toEqual(["find", "diagram", "preview", "contracts"]);
    expect(JSON.stringify(s)).not.toMatch(/Claude|Codex|Gemini|assistant/i);
    expect(thingsToTry(NONE, s)).toBe("Four things to try on this project");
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
    expect(preview({ running: true }).hint).toBeUndefined();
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

describe("the same count everywhere", () => {
  test("the question, the list, a step and Welcome count what the project has", () => {
    const steps = stepsFor(ctx({ snapshot: snap(["src/a.ts"], {}, "function") }));
    const r = rec({ state: "idle" });
    expect(thingsToTry(r, steps)).toBe("Five things to try on this project");
    expect(introSummary(r, steps)).toBe("Five things to try on this project");
    expect(progress(r, steps).total).toBe(5);
    expect(steps.map((s) => numberOf(r, steps, s))).toEqual([1, 2, undefined, 3, 4, 5]);
    const empty = stepsFor(ctx({ snapshot: snap([]) }));
    expect(thingsToTry(r, empty)).toBe("Four things to try on this project");
    expect(empty.map((s) => numberOf(r, empty, s))).toEqual([1, undefined, undefined, 2, 3, 4]);
  });
});

describe("what the card is about", () => {
  const steps = stepsFor(ctx());
  const all = [...STEP_IDS];
  test("an end kept from elsewhere isn't one while steps are left", () => {
    expect(cardNow(rec({ face: "finish", done: all }), steps)).toEqual({ face: "finish", finished: true });
    expect(cardNow(rec({ face: "finish", done: all.slice(1) }), steps)).toEqual({ face: "list", finished: false });
  });
  test("with nothing left every face leads to the end", () => {
    const left = { done: all.slice(1), skipped: ["find" as const] };
    expect(onwardLabel(cardNow(rec({ ...left, face: "list" }), steps))).toBe("Finish");
    expect(onwardLabel(cardNow(rec({ ...left, at: "find" }), steps))).toBe("Finish");
    expect(onwardLabel(cardNow(rec({ ...left, at: "ask" }), steps))).toBe("Finish");
    expect(onwardLabel(cardNow(rec({ ...left, face: "finish" }), steps))).toBeUndefined();
    expect(onwardLabel(cardNow(rec({ done: all.slice(2), face: "list" }), steps))).toBeUndefined();
    const plain = stepsFor(ctx({ snapshot: snap(["src/a.ts"], {}, "function") }));
    expect(onwardLabel(cardNow(rec({ done: ["find", "diagram", "ask", "contracts", "flows"], at: "preview" }), plain))).toBe("Finish");
  });
  test("the end names only places that are there", () => {
    const o = { tests: true, panel: "⌘J", commands: "⇧⌘P" };
    expect(moreText(o)).toBe("More when you need it: Git and Tests in the activity bar, the Terminal and Debug in the bottom panel (⌘J), every command in the Command Palette (⇧⌘P).");
    expect(moreText({ ...o, tests: false })).toContain("Git in the activity bar");
    expect(moreText({ ...o, tests: false })).not.toContain("Tests");
  });
});

describe("where the card goes", () => {
  type Ask = Parameters<typeof placeCard>[0];
  // a 1440 × 900 window, its main column between the Explorer and the right sidebar
  const at = (over: Partial<Ask> = {}) => placeCard({ win: { w: 1440, h: 900 }, column: { x: 320, y: 38, w: 680, h: 838 }, panelH: 0, lite: false, card: { w: 340, h: 253 }, boxes: [], pages: [], ...over });
  const col = (w: number, h: number) => ({ x: 320, y: 38, w, h });

  test("its usual place", () => {
    expect(at()).toEqual({ spot: "corner", x: 648, bottom: 12, maxHeight: 440, covers: false });
    // above the bottom panel, and lower than it is tall when there's little room
    expect(at({ panelH: 260 })).toMatchObject({ spot: "corner", bottom: 272, maxHeight: 440 });
    expect(at({ panelH: 260, column: col(680, 640) })).toMatchObject({ bottom: 272, maxHeight: 356 });
    // the lite message box: beside it when the column is wide, else at the top
    expect(at({ lite: true, column: col(1320, 838) })!.spot).toBe("corner");
    expect(at({ lite: true, column: col(1319, 838) })).toMatchObject({ spot: "top", maxHeight: 440 });
    expect(at({ lite: true, column: col(1080, 500) })).toMatchObject({ spot: "top", maxHeight: 338 });
    // too narrow, too low, or no room at the top
    expect(at({ column: col(60, 738) })).toMatchObject({ spot: "window", x: 1088, maxHeight: 440 });
    expect(at({ column: col(363, 838) })!.spot).toBe("window");
    expect(at({ column: col(364, 838) })!.spot).toBe("corner");
    expect(at({ panelH: 260, column: col(680, 523) })!.spot).toBe("window");
    expect(at({ panelH: 260, column: col(680, 524) })!.spot).toBe("corner");
    expect(at({ lite: true, column: col(1080, 401) })!.spot).toBe("window");
  });

  test("off the live preview: over the Diagram above it, else at the left; back only when it must", () => {
    const column = col(1080, 838);
    const card = { w: 340, h: 333 };
    const under = { x: 961, y: 455, w: 439, h: 421 };
    const whole = { x: 961, y: 38, w: 439, h: 838 };
    expect(at({ column, card, pages: [under] })).toMatchObject({ spot: "top", covers: false });
    expect(at({ column, card, pages: [whole] })).toMatchObject({ spot: "corner-left", x: 332, bottom: 12, covers: false });
    // the usual place free again: it stays
    expect(at({ column, card, current: "corner-left" })!.spot).toBe("corner-left");
    // maximized: nowhere free, and it says so
    expect(at({ column, card, pages: [column] })).toMatchObject({ spot: "corner", covers: true });
    // the place that covers the least
    expect(at({ column: col(640, 838), card, pages: [{ x: 640, y: 38, w: 320, h: 838 }] })).toMatchObject({ spot: "corner-left", covers: true });
  });

  test("never over a message box, however tall it grows", () => {
    const over = (o: Partial<Ask>) => {
      const p = at(o);
      if (!p) return undefined;
      const card = { w: 340, h: Math.min(o.card?.h ?? 253, p.maxHeight) };
      const c = o.column ?? col(680, 838);
      const y = p.bottom === undefined ? (p.spot === "window" || p.spot === "beside" ? 114 : c.y + 76) : c.y + c.h - p.bottom - card.h;
      return o.boxes!.some((b) => p.x < b.x + b.w && b.x < p.x + card.w && y < b.y + b.h && b.y < y + card.h);
    };
    // the panel beside a narrow column, at 1000 × 640: over what is left of the column instead
    const small: Partial<Ask> = { win: { w: 1000, h: 640 }, column: col(240, 578), card: { w: 340, h: 301 } };
    for (let top = 610; top > 120; top -= 10) expect(over({ ...small, boxes: [{ x: 561, y: top, w: 439, h: 616 - top }] })).toBe(false);
    expect(at({ ...small, boxes: [{ x: 561, y: 310, w: 439, h: 306 }] })).toMatchObject({ spot: "beside", x: 208 });
    // (and it stays there while the box shrinks)
    expect(at({ ...small, boxes: [{ x: 561, y: 560, w: 439, h: 56 }], current: "beside" })!.spot).toBe("beside");
    // lite, across the column: cut short above the box, and gone when nothing is left of it
    const lite: Partial<Ask> = { win: { w: 1000, h: 640 }, column: col(640, 578), lite: true };
    expect(at({ ...lite, boxes: [{ x: 340, y: 330, w: 600, h: 270 }] })).toMatchObject({ spot: "top", maxHeight: 208 });
    for (let top = 540; top > 60; top -= 10) expect(over({ ...lite, boxes: [{ x: 340, y: top, w: 600, h: 600 - top }] }) ?? false).toBe(false);
    expect(at({ ...lite, boxes: [{ x: 340, y: 200, w: 600, h: 400 }] })).toBeUndefined();
  });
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
  // as another file left it: maybe a part of a snapshot, too little for setSnapshot
  useExplorer.setState({ snapshot: before.snapshot, snapshotName: before.name });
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
    // attached already: asked about all the same; but nothing to attach isn't asking
    const again = (f: () => void) => {
      a.attach(["src/App.tsx"]);
      a.attachLines("src/App.tsx", 1, 3);
      show("ask");
      f();
      return record().done.includes("ask");
    };
    expect(again(() => a.attach(["src/App.tsx"]))).toBe(true);
    expect(again(() => a.attachLines("src/App.tsx", 1, 3))).toBe(true);
    expect(again(() => a.attach(["gone.ts"]))).toBe(false);
    expect(again(() => a.detach("src/App.tsx"))).toBe(false);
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
  test("the last one settled in the list: the end is there; not before", () => {
    openIntro();
    for (const id of STEP_IDS.slice(1)) markStep(id, true);
    showSteps();
    showEnd();
    expect(record().face).toBe("list");
    skipStep("find");
    expect(record().face).toBe("list");
    showEnd();
    expect(record().face).toBe("finish");
  });
  test("Don't skip gives the keyboard to the step's button, but not from the list", () => {
    show("ask");
    useIntro.setState({ record: rec({ at: "ask", skipped: ["ask", "find"] }) });
    const focus = () => useIntro.getState().focus;
    const was = focus();
    unskipStep("find");
    expect(focus()).toBe(was);
    unskipStep("ask");
    expect(focus()).toBe(was + 1);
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

test("IDE-24 the offer is stored as it is made, comes once, and an ended tour stays ended", async () => {
  const kept = new Map<string, string>();
  const was = globalThis.localStorage;
  const stored = () => parseRecord(JSON.parse(kept.get("pervidere.intro") ?? "null"), true);
  const open = async (rootDir: string) => {
    st().setSnapshot(snap(FILES, { rootDir }), "p.json");
    await turn();
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
  try {
    st().unloadSnapshot();
    useIntro.setState({ record: rec({ first: true, offered: false, state: "idle", open: false }), offer: false });
    startIntro();
    expect(useIntro.getState().offer).toBe(false);
    await open("/w/first");
    expect(useIntro.getState().offer).toBe(true);
    // on disk before any answer: closing the app now is an answer too
    expect(stored()).toMatchObject({ first: true, offered: true, state: "idle" });
    useIntro.setState({ offer: false });
    await open("/w/second");
    expect(useIntro.getState().offer).toBe(false);
    openIntro();
    endIntro();
    await open("/w/first");
    expect(useIntro.getState()).toMatchObject({ offer: false, record: { state: "ended", open: false } });
    expect(stored().state).toBe("ended");
  } finally {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: was });
  }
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
  test("the card holds what its buttons do", () => {
    const all = stepsFor(ctx());
    const card = (r: Partial<IntroRecord>, project = true) => labels(introCardEntries(cardNow(rec(r), all), project));
    const own = ["Hide the tour", "Start over", "|", "End the tour"];
    expect(card({})).toEqual(["Show all steps", "Go to File…", "|", "Skip this step", ...own]);
    expect(card({}, false)[1]).toBe("-Go to File…");
    expect(card({ done: ["find"] })).toEqual(["Show all steps", "Next: Draw a part of the project", "|", "-Skip this step", ...own]);
    expect(card({ skipped: ["find"] })).toEqual(["Show all steps", "Go to File…", "|", "Don't skip this step", ...own]);
    expect(card({ done: [...STEP_IDS] })[1]).toBe("Finish");
    expect(card({ done: STEP_IDS.slice(1), skipped: ["find"] })).toEqual(["Show all steps", "Go to File…", "Finish", "|", "Don't skip this step", ...own]);
    expect(card({ face: "list" })).toEqual(["-Show all steps", "|", ...own]);
    expect(card({ face: "list", done: [...STEP_IDS] })).toEqual(["-Show all steps", "Finish", "|", ...own]);
    expect(card({ face: "finish", done: [...STEP_IDS] })).toEqual(["Show all steps", "|", "Hide the tour", "Start over", "|", "Close", "End the tour"]);
    const plain = stepsFor(ctx({ snapshot: snap(["src/a.ts"], {}, "function") }));
    expect(labels(introCardEntries(cardNow(rec({ at: "preview" }), plain), true))).toEqual(["Show all steps", "Skip to the next", "|", "-Skip this step", ...own]);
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
