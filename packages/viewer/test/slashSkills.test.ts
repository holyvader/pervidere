import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { SkillDef } from "@pervidere/schema";
import { skillMenu } from "../src/components/agent/conversationMenu.tsx";
import { applySkill, matchSkills, slashQuery } from "../src/lib/slashSkills.ts";

/* "/" in the Claude message box lists the skills (2026-12-18). */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sk = (name: string, description = "", extra: Partial<SkillDef> = {}): SkillDef => ({ name, description, source: "project", file: `.claude/skills/${name}/SKILL.md`, ...extra });

describe("slashQuery", () => {
  test("a /word at the start or after a space, up to the caret", () => {
    expect(slashQuery("/", 1)).toEqual({ start: 0, query: "" });
    expect(slashQuery("/rev", 4)).toEqual({ start: 0, query: "rev" });
    expect(slashQuery("please /dep now", 11)).toEqual({ start: 7, query: "dep" });
  });
  test("not in a path or after the word ended", () => {
    expect(slashQuery("src/app", 7)).toBeUndefined();
    expect(slashQuery("/review ", 8)).toBeUndefined();
  });
});

describe("matchSkills", () => {
  const skills = [sk("review", "Review a PR"), sk("deploy", "Ship it"), sk("pre-review", "Before review"), sk("bad name", "", { invalid: "spaces" }), sk("docs", "Write docs about review")];
  test("names starting with the query first, then containing it, then descriptions", () => {
    expect(matchSkills(skills, "rev").map((s) => s.name)).toEqual(["review", "pre-review", "docs"]);
  });
  test("an empty query lists every usable skill; switched-off ones last", () => {
    expect(matchSkills(skills, "", ["deploy"]).map((s) => s.name)).toEqual(["docs", "pre-review", "review", "deploy"]);
  });
});

test("applySkill replaces the /word and puts the caret after the space", () => {
  expect(applySkill("/rev", 0, 4, "review")).toEqual({ text: "/review ", caret: 8 });
  expect(applySkill("go /de now", 3, 6, "deploy")).toEqual({ text: "go /deploy now", caret: 11 });
});

test("a skill's menu: Use · Show in Agents & skills · Copy · switch", () => {
  expect(labels(skillMenu(sk("review"), () => {}))).toEqual(["Use", "|", "Show in Agents & skills", "|", "Copy name", "|", "Switch off for this project"]);
});
