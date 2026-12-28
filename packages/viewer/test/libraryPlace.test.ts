import { describe, expect, test } from "bun:test";
import type { AgentDef, AgentLibrary, SkillDef } from "@pervidere/schema";
import { entryEntries, pinEntry } from "../src/components/flows/entryMenu.tsx";
import { flowEntries } from "../src/components/flows/flowsMenu.tsx";
import type { FormState } from "../src/lib/agentLibrary.ts";
import { draftKey, emptyForm, isPinned, type Page, pageForm, pageKey, type PlaceItem, placeItems, placeList, rank, savedPage, setDraft, togglePin, unsavedNew, usePlace } from "../src/lib/libraryPlace.ts";
import type { LoopEntry } from "../src/lib/loopFiles.ts";
import { newLoop } from "../src/lib/loopGraph.ts";

const agent = (name: string, title: string, source: AgentDef["source"], description = ""): AgentDef => ({ name, title, description, prompt: "P", source });
const skill = (name: string, title: string, source: AgentDef["source"], description = ""): SkillDef => ({ name, title, description, source, file: "", body: "B" }) as SkillDef;
const flow = (name: string, title: string, scope: "project" | "user"): LoopEntry => ({ name, scope, steps: 1, graph: newLoop(name, title) });
const lib = {
  agents: [agent("reviewer", "Reviewer", "builtin", "Reviews the changes"), agent("cart", "Żółw checkout", "project")],
  skills: [skill("b", "Beta", "user", "Previews and reviews"), skill("a10", "Alpha 10", "project"), skill("a2", "Alpha 2", "project"), skill("prev", "Preview pages", "user", "Opens them")],
} as unknown as AgentLibrary;
const items = placeItems(lib, [flow("nightly", "Nightly review", "user"), flow("ship", "Ship it", "project")]);
const none = () => false;
const names = (l: ReturnType<typeof placeList>) => l.groups.map((g) => [g.kind, g.pinned, g.items.map((i) => i.name)]);
const values = (es: { type?: string; value?: string }[]) => es.filter((e) => e.type !== "separator").map((e) => e.value);
const it = (name: string): PlaceItem => items.find((i) => i.name === name)!;

describe("IDE-57 the list of Agents & flows", () => {
  test("IDE-57 one kind at a time, pinned first and the rest A to Z, each with where it comes from", () => {
    const l = placeList(items, { tab: "skill", query: "", from: "all", pinned: (x) => x.id === "b" });
    expect(names(l)).toEqual([["skill", true, ["Beta"]], ["skill", false, ["Alpha 2", "Alpha 10", "Preview pages"]]]);
    expect(l.counts).toEqual({ flow: 2, agent: 2, skill: 4 });
    expect(l.from).toEqual({ all: 4, project: 2, user: 2, builtin: 0 });
    expect(items.map((i) => i.source)).toEqual(["user", "project", "builtin", "project", "user", "project", "project", "user"]);
  });
  test("IDE-57 a search looks through every kind by name, ID and description, the closest first", () => {
    const l = placeList(items, { tab: "flow", query: "review", from: "all", pinned: none });
    expect(names(l)).toEqual([["flow", false, ["Nightly review"]], ["agent", false, ["Reviewer"]], ["skill", false, ["Preview pages", "Beta"]]]);
    expect(placeList(items, { tab: "flow", query: "review", from: "user", pinned: none }).counts).toEqual({ flow: 1, agent: 0, skill: 2 });
    expect(rank(it("Żółw checkout"), "zolw")).toBe(0);
    expect(rank(it("Żółw checkout"), "CART")).toBe(0);
    expect(rank(it("Żółw checkout"), "checkout żó")).toBe(1);
    expect(rank(it("Beta"), "previews beta")).toBe(3);
    expect(rank(it("Beta"), "views")).toBe(-1);
  });
  test("IDE-57 the project's are pinned in it alone, yours in every project", () => {
    for (const name of ["Alpha 2", "Beta"]) togglePin("/one", it(name));
    const on = (root: string) => ["Alpha 2", "Beta"].map((n) => isPinned(usePlace.getState().pins, root, it(n)));
    expect([on("/one"), on("/two")]).toEqual([[true, true], [false, true]]);
    expect((pinEntry("/one", it("Beta")) as { label: string }).label).toBe("Unpin");
    for (const name of ["Alpha 2", "Beta"]) togglePin("/one", it(name));
    expect(usePlace.getState().pins).toEqual([]);
  });
});

describe("IDE-57 its pages", () => {
  test("IDE-57 what's typed in one stays while another is open, until it's saved or cancelled", () => {
    const page: Page = { kind: "agent", at: "new" };
    const key = draftKey("/p", "claude", page);
    const form: FormState = { ...emptyForm("agent"), title: "Half", name: "half" };
    setDraft(key, form);
    usePlace.setState({ page: { kind: "skill", at: "entry", key: "skill:user:b" } });
    expect(usePlace.getState().drafts[key]).toEqual(form);
    expect(unsavedNew(usePlace.getState().drafts, "/p", "claude")).toEqual([{ page, form }]);
    expect(unsavedNew(usePlace.getState().drafts, "/other", "claude")).toEqual([]);
    expect(unsavedNew(usePlace.getState().drafts, "/p", "codex")).toEqual([]);
    setDraft(key, undefined);
    expect(usePlace.getState().drafts).toEqual({});
    usePlace.setState({ page: undefined });
  });
  test("a page opens its entry, a copy of it, or nothing once it's gone; a save goes to what it became", () => {
    const key = it("Beta").key;
    expect(pageForm({ kind: "skill", at: "entry", key }, items)).toMatchObject({ create: false, name: "b", title: "Beta" });
    expect(pageForm({ kind: "skill", at: "copy", key }, items)).toMatchObject({ create: true });
    expect(pageForm({ kind: "skill", at: "entry", key: "skill:user:gone" }, items)).toBeUndefined();
    expect(pageKey(savedPage({ ...emptyForm("skill"), name: "b", scope: "user" }))).toBe(`entry:${key}`);
  });
  test("the right-click menus: a built-in one can't be deleted, every row can be pinned", () => {
    expect(values(entryEntries("/p", it("Alpha 2"), false, () => {}))).toEqual(["open", "use", "toggle", "pin", "dup", "copy-name", "copy-id", "copy-path", "delete"]);
    expect(values(entryEntries("/p", it("Reviewer"), false, () => {}))).toEqual(["open", "use", "pin", "dup", "copy-name", "copy-id"]);
    expect(values(flowEntries("/p", newLoop("x"), "project", () => {}, pinEntry("/p", it("Ship it"))))).toContain("pin");
  });
});
