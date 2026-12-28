import { describe, expect, test } from "bun:test";
import type { AgentDef, AgentLibrary, SkillDef } from "@pervidere/schema";
import { flowEntries } from "../src/components/flows/flowsMenu.tsx";
import { agentOptions, formOf } from "../src/lib/agentLibrary.ts";
import { drawnFlow } from "../src/lib/flowDraft.ts";
import { newLoop } from "../src/lib/loopGraph.ts";
import { idFrom, savedTitle, shownName, typedTitle, withIds } from "../src/lib/shownName.ts";
import { matchSkills } from "../src/lib/slashSkills.ts";
import { fakeFlow } from "../../scanner/src/fakeFlow.ts";

const agent = (name: string, title?: string, source: AgentDef["source"] = "project"): AgentDef => ({ name, ...(title ? { title } : {}), description: "", prompt: "", source });
const values = (es: { type?: string; value?: string }[]) => es.filter((e) => e.type !== "separator").map((e) => e.value);

describe("IDE-56 a name in any words, and an ID made from it", () => {
  test("IDE-56 the ID is the name in lowercase letters, digits and dashes", () => {
    expect(idFrom("Checkout helper")).toBe("checkout-helper");
    expect(idFrom("  Żółta łódź: 2nd try!  ")).toBe("zolta-lodz-2nd-try");
    expect(idFrom("日本")).toBe("");
    expect(idFrom("-_-")).toBe("");
    const long = idFrom(`${"word ".repeat(12)}abc defg`);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).not.toMatch(/^-|-$/);
  });
  test("IDE-56 one without a name shows its ID, and a name that only says the ID isn't saved", () => {
    expect(shownName(agent("doc-writer"))).toBe("doc-writer");
    expect(shownName(agent("doc-writer", "Doc writer"))).toBe("Doc writer");
    expect(savedTitle(" doc-writer ", "doc-writer")).toBe("");
    expect(savedTitle(" Doc writer ", "doc-writer")).toBe("Doc writer");
    expect(typedTitle(`a\nb${"x".repeat(200)}`)).toHaveLength(80);
  });
  test("IDE-56 an edit keeps the ID, and your copy of a built-in skill keeps its ID too", () => {
    expect(formOf(agent("doc-writer", "Doc writer"), false)).toMatchObject({ create: false, name: "doc-writer", title: "Doc writer", id: "doc-writer" });
    expect(formOf({ name: "contracts", title: "Write contracts", description: "", source: "builtin", file: "" }, true)).toMatchObject({ create: true, name: "contracts", ownId: true });
    // a copy of an agent is a new one: its ID goes with the name it's given
    expect(formOf(agent("reviewer", "Reviewer", "builtin"), true)).not.toHaveProperty("ownId");
  });
  test("IDE-56 pickers show names and pick by ID; two of one name also say their ID", () => {
    const lib = { agents: [agent("a", "Helper"), agent("b", "Helper", "user"), agent("c")], skills: [] } as unknown as AgentLibrary;
    expect(agentOptions(lib, "").map((o) => [o.value, o.label])).toEqual([["", "Default"], ["a", "Helper (a)"], ["b", "Helper (b)"], ["c", "c"]]);
    expect(withIds([{ value: "x", label: "x" }, { value: "y", label: "x" }]).map((o) => o.label)).toEqual(["x", "x (y)"]);
  });
  test("IDE-56 / finds a skill by its name or its ID", () => {
    const skills = [{ name: "rel", title: "Release checklist", description: "", source: "user" }, { name: "other", description: "", source: "user" }] as SkillDef[];
    expect(matchSkills(skills, "checkl").map((s) => s.name)).toEqual(["rel"]);
    expect(matchSkills(skills, "rel").map((s) => s.name)).toEqual(["rel"]);
  });
  test("IDE-56 a flow's menu copies its name, and its ID when it's something else", () => {
    expect(values(flowEntries("/p", newLoop("nightly", "Nightly check"), "project", () => {}))).toContain("copy-id");
    expect(values(flowEntries("/p", newLoop("nightly"), "project", () => {}))).not.toContain("copy-id");
  });
  test("IDE-56 a flow an assistant draws has a name in words", () => {
    const drawn = drawnFlow(JSON.stringify({ ...fakeFlow("update"), title: "Update the docs" }));
    expect(typeof drawn === "string" ? drawn : [drawn.graph.name, drawn.graph.title]).toEqual([(fakeFlow("update") as { name: string }).name, "Update the docs"]);
  });
});
