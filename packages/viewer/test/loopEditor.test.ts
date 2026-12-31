import { beforeEach, describe, expect, test } from "bun:test";
import { CELL, groupSize, newLoop } from "../src/lib/loopGraph.ts";
import { currentGraph, draftKey, focusAfterRemove, graphKey, isUnsaved, reverseProblem, useLoopEditor } from "../src/lib/loopEditor.ts";
import { runOrder } from "../src/lib/loopEdits.ts";
import { LoopFileError } from "../src/lib/loopFiles.ts";

const st = () => useLoopEditor.getState();
const g = () => currentGraph(st())!;

describe("the loop editor's store (F3.8)", () => {
  beforeEach(() => {
    useLoopEditor.setState({ drafts: {}, history: {}, open: undefined, selected: undefined, several: [] });
    st().openLoop("/p", newLoop("dev-check"));
  });
  test("add steps: the first agent / script is the start, ids are free, the new step is selected", () => {
    expect(st().addStep("human")).toBe("checkpoint-1");
    expect(g().start).toBe("");
    expect(st().addStep("agent")).toBe("step-1");
    expect(g().start).toBe("step-1");
    expect(st().addStep("agent")).toBe("step-2");
    expect(st().addStep("end")).toBe("end");
    expect(st().addStep("end")).toBe("end-1");
    expect(st().selected).toBe("end-1");
    expect(g().nodes.map((n) => n.x)).toEqual([0, 1, 2, 3, 4].map((i) => i * CELL.w));
    expect(isUnsaved(st().drafts[draftKey("/p", "dev-check")])).toBe(true);
  });
  test("N5 a step added after a group lands clear of its frame, in either layout", () => {
    for (const layout of ["TB", "LR"] as const) {
      useLoopEditor.setState({ drafts: {}, history: {}, open: undefined, selected: undefined, several: [] });
      st().openLoop("/p", { ...newLoop("dev-check"), layout });
      const grp = st().addStep("parallel")!;
      const frame = g().nodes.find((n) => n.id === grp)!;
      const size = groupSize(2, layout);
      const added = st().addStep("agent");
      const next = g().nodes.find((n) => n.id === added)!;
      if (layout === "TB") expect(next.y).toBeGreaterThanOrEqual(frame.y + size.h);
      else expect(next.x).toBeGreaterThanOrEqual(frame.x + size.w);
    }
  });
  test("connect, when, limit, reverse, remove", () => {
    st().addStep("agent");
    st().addStep("agent");
    st().addStep("end");
    expect(st().connect("step-1", "step-1")).toBe(false);
    expect(st().connect("end", "step-1")).toBe(false);
    expect(st().connect("step-1", "step-2")).toBe(true);
    expect(st().connect("step-1", "step-2")).toBe(false);
    expect(g().edges).toEqual([{ id: "c-1", from: "step-1", to: "step-2", when: "always" }]);
    expect(st().connect("step-2", "end", "pass")).toBe(true);
    expect(st().connect("step-2", "step-1", "fail")).toBe(true);
    const back = g().edges.find((e) => e.when === "fail")!.id;
    st().setWhen(back, "pass");
    expect(g().edges.find((e) => e.id === back)!.when).toBe("fail");
    st().setLimit(back, 2);
    expect(g().edges.find((e) => e.id === back)!.max).toBe(2);
    st().setLimit(back, undefined);
    expect("max" in g().edges.find((e) => e.id === back)!).toBe(false);
    // the two forbidden reversals: into an end's source, and a condition the new source has
    const toEnd = g().edges.find((e) => e.to === "end")!.id;
    expect(reverseProblem(g(), toEnd)).toBe("An end step can't lead anywhere");
    expect(st().reverse(toEnd)).toBe(false);
    st().connect("step-1", "end", "fail");
    expect(reverseProblem(g(), back)).toBe('step-1 already has an "asks for changes" connection');
    expect(st().reverse(back)).toBe(false);
    // nit 6: reversing c-1 (step-1 → step-2) would add a second step-2 → step-1 connection: refused
    expect(reverseProblem(g(), "c-1")).toBe("step-2 already leads to step-1");
    expect(st().reverse("c-1")).toBe(false);
    expect(g().edges.filter((e) => e.from === "step-2" && e.to === "step-1")).toHaveLength(1);
    st().removeConnection(back);
    expect(st().reverse("c-1")).toBe(true);
    expect(g().edges.find((e) => e.id === "c-1")).toMatchObject({ from: "step-2", to: "step-1" });
    st().removeConnection("c-1");
    expect(g().edges.some((e) => e.id === "c-1")).toBe(false);
  });
  test("remove a step (not the start while others exist), start here, patch, move, layout", () => {
    st().addStep("agent");
    st().addStep("script");
    st().connect("step-1", "check-1");
    expect(st().removeStep("step-1")).toBe(false);
    expect(st().notice).toMatch(/Pick another start first/);
    st().setStart("check-1");
    expect(g().start).toBe("check-1");
    expect(st().removeStep("step-1")).toBe(true);
    expect(g().edges).toEqual([]);
    st().patchStep("check-1", { label: "tests", script: "test" } as never);
    expect(g().nodes[0]).toMatchObject({ label: "tests", script: "test" });
    st().addStep("agent");
    st().patchStep("step-1", { readOnly: true } as never);
    st().patchStep("step-1", { readOnly: undefined } as never);
    expect("readOnly" in g().nodes[1]!).toBe(false);
    st().move("step-1", 10.4, 20.6);
    expect(g().nodes[1]).toMatchObject({ x: 10, y: 21 });
    st().connect("check-1", "step-1");
    st().setLayout("TB");
    expect(g().layout).toBe("TB");
    expect(g().nodes[1]!.y).toBeGreaterThan(g().nodes[0]!.y);
    st().patchLoop({ handoff: ".handoff/t", max: 3 });
    expect(g()).toMatchObject({ handoff: ".handoff/t", max: 3 });
    st().patchLoop({ handoff: undefined });
    expect("handoff" in g()).toBe(false);
  });
  test("drafts survive closing (A2) and saving clears the mark", () => {
    st().addStep("agent");
    st().close();
    st().openLoop("/p", newLoop("dev-check"));
    expect(g().nodes).toHaveLength(1);
    st().markSaved(g());
    expect(isUnsaved(st().drafts[draftKey("/p", "dev-check")])).toBe(false);
    st().openLoop("/p", newLoop("other"));
    expect(g().name).toBe("other");
  });
});

describe("code-review fixes", () => {
  beforeEach(() => useLoopEditor.setState({ drafts: {}, history: {}, open: undefined, selected: undefined, several: [] }));
  test("S4: opening another loop (or a new one) keeps each loop's unsaved draft", () => {
    st().openLoop("/p", newLoop("a"));
    st().addStep("agent");
    st().close();
    st().openLoop("/p", newLoop("b"));
    expect(g().name).toBe("b");
    expect(g().nodes).toHaveLength(0);
    st().addStep("script");
    st().openLoop("/p", newLoop("a"));
    expect(g().name).toBe("a");
    expect(g().nodes.map((n) => n.kind)).toEqual(["agent"]);
    st().openLoop("/p", newLoop("b"));
    expect(g().nodes.map((n) => n.kind)).toEqual(["script"]);
    // another project's loop of the same name is its own draft
    st().openLoop("/q", newLoop("a"));
    expect(g().nodes).toHaveLength(0);
  });
  test("S5: a second save while one is in flight is ignored; a saved loop whose file is gone is saved again as new", async () => {
    st().openLoop("/p", newLoop("a"));
    st().addStep("agent");
    const calls: boolean[] = [];
    let release!: () => void;
    const slow = (_g: unknown, create: boolean) => (calls.push(create), new Promise<void>((r) => (release = r)));
    const first = st().saveDraft(slow);
    expect(st().saving).toBe(true);
    expect(await st().saveDraft(slow)).toBeUndefined();
    release();
    expect(await first).toBe("Saved");
    expect(calls).toEqual([true]);
    expect(isUnsaved(st().drafts[draftKey("/p", "a")])).toBe(false);
    // the file was deleted outside the app (git checkout): the edit's 404 becomes a create
    st().addStep("script");
    const gone: boolean[] = [];
    const answer = await st().saveDraft(async (_g, create) => {
      gone.push(create);
      if (!create) throw new LoopFileError("This flow no longer exists", 404);
    });
    expect(answer).toBe("Saved");
    expect(gone).toEqual([false, true]);
    expect(isUnsaved(st().drafts[draftKey("/p", "a")])).toBe(false);
    // a refused save says why
    st().addStep("end");
    expect(await st().saveDraft(async () => Promise.reject(new LoopFileError("x", 409)))).toBe("A flow named a already exists");
    expect(st().saving).toBe(false);
  });
  test("S5: deleting a loop from the Library drops its draft", () => {
    st().openLoop("/p", newLoop("a"));
    st().addStep("agent");
    st().close();
    st().forget("/p", "a");
    expect(st().drafts[draftKey("/p", "a")]).toBeUndefined();
  });
});

describe("focusAfterRemove (spec: after Remove step, the previous row)", () => {
  test("the previous row, else the next, else none (the list)", () => {
    expect(focusAfterRemove(["a", "b", "c"], "b")).toBe("a");
    expect(focusAfterRemove(["a", "b", "c"], "c")).toBe("b");
    expect(focusAfterRemove(["a", "b", "c"], "a")).toBe("b");
    expect(focusAfterRemove(["a"], "a")).toBeUndefined();
    expect(focusAfterRemove(["a", "b"], "x")).toBe("a");
  });
});

describe("parallel groups in the editor (F5)", () => {
  beforeEach(() => {
    useLoopEditor.setState({ drafts: {}, history: {}, open: undefined, selected: undefined, several: [] });
    st().openLoop("/p", newLoop("dev-check"));
  });
  test("a new group comes with two read-only steps and is selected; it is never the start", () => {
    st().addStep("agent");
    const id = st().addStep("parallel")!;
    expect(st().selected).toBe(id);
    expect(g().nodes.find((n) => n.id === id)).toMatchObject({ kind: "parallel", join: "all" });
    const branches = g().nodes.filter((n) => n.kind === "agent" && n.group === id);
    expect(branches.length).toBe(2);
    expect(branches.every((b) => b.kind === "agent" && b.readOnly)).toBe(true);
    st().setStart(id);
    st().setStart(branches[0]!.id);
    expect(g().start).toBe("step-1");
    expect(runOrder(g()).map((n) => n.id)).toEqual(["step-1", id, branches[0]!.id, branches[1]!.id]);
  });
  test("add step stops at 4; branches can't be connected; remove takes the group's steps and edges", () => {
    st().addStep("agent");
    const id = st().addStep("parallel")!;
    expect(st().addBranch(id)).toBeDefined();
    expect(st().addBranch(id)).toBeDefined();
    expect(st().addBranch(id)).toBeUndefined();
    expect(st().addBranch("step-1")).toBeUndefined();
    const b = g().nodes.find((n) => n.kind === "agent" && n.group === id)!.id;
    expect(st().connect("step-1", b)).toBe(false);
    expect(st().connect(b, "step-1")).toBe(false);
    expect(st().connect("step-1", id)).toBe(true);
    expect(st().connect(id, "step-1", "fail")).toBe(true);
    expect(st().removeStep(id)).toBe(true);
    expect(g().nodes.map((n) => n.id)).toEqual(["step-1"]);
    expect(g().edges).toEqual([]);
  });
  test("removing one step leaves the group; the version doesn't make a draft unsaved", () => {
    const id = st().addStep("parallel")!;
    const [a] = g().nodes.filter((n) => n.kind === "agent" && n.group === id);
    expect(st().removeStep(a!.id)).toBe(true);
    expect(g().nodes.filter((n) => n.kind === "agent" && n.group === id).length).toBe(1);
    expect(graphKey({ ...g(), version: 2 })).toBe(graphKey({ ...g(), version: 1 }));
  });
});
