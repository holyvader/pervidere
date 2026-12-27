import { describe, expect, test } from "bun:test";
import { type FormState, startFrom } from "../src/lib/agentLibrary.ts";

const empty: FormState = { kind: "skill", create: true, scope: "project", name: "", description: "", prompt: "", model: "", toolsText: "", locked: [] };
const a = { label: "A", name: "a", description: "Does a", body: "A it" };
const b = { label: "B", name: "b", description: "Does b", body: "B it" };
const said = (f: FormState) => [f.name, f.description, f.prompt];

describe("a new skill's starting point", () => {
  test("IDE-29 it fills in the form, another takes its place, and Empty takes it back", () => {
    const one = startFrom(empty, a, undefined);
    expect(said(one)).toEqual(["a", "Does a", "A it"]);
    expect(said(startFrom(one, b, a))).toEqual(["b", "Does b", "B it"]);
    expect(said(startFrom(one, undefined, a))).toEqual(["", "", ""]);
  });
  test("IDE-29 what the user typed stays", () => {
    expect(said(startFrom({ ...empty, name: "mine" }, a, undefined))).toEqual(["mine", "Does a", "A it"]);
    expect(said(startFrom({ ...startFrom(empty, a, undefined), prompt: "A it, and more" }, b, a))).toEqual(["b", "Does b", "A it, and more"]);
  });
});
