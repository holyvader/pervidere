import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { SkillDef } from "@pervidere/schema";
import { commandMenu, skillMenu } from "../src/components/agent/conversationMenu.tsx";
import { commandOf, isReport, matchCommands, slashItems } from "../src/lib/slashCommands.ts";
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

describe("Claude Code's built-in commands (2026-12-23)", () => {
  const names = (q: string, start = 0, skills: SkillDef[] = []) => slashItems({ start, query: q }, skills).map((i) => i.command?.name ?? `skill:${i.skill!.name}`);

  test("a message that is a command, by any of its names, with what follows", () => {
    expect(commandOf("/clear")?.command.name).toBe("clear");
    expect(commandOf("/new ")?.command.name).toBe("clear");
    expect(commandOf("/compact keep the API part\nand the tests")).toMatchObject({ command: { name: "compact" }, args: "keep the API part\nand the tests" });
    expect(commandOf("/src/app.ts is broken")).toBeUndefined();
    expect(commandOf("please /clear")).toBeUndefined();
    expect(commandOf("/my-skill")).toBeUndefined();
  });
  test("reports go to Claude Code alone; work and the app's own don't count", () => {
    expect(["/context", "/cost", "/compact now", "/clear", "/init", "hi"].map(isReport)).toEqual([true, true, true, false, false, false]);
  });
  test("names first, an exact other name before the rest", () => {
    expect(matchCommands("c")[0]!.name).toBe("clear");
    expect(matchCommands("new")[0]!.name).toBe("clear");
    expect(matchCommands("cost")[0]!.name).toBe("usage");
    expect(matchCommands("").length).toBeGreaterThan(10);
  });
  test("commands only at the message's start, then the skills", () => {
    const skills = [sk("clean-code"), sk("deploy")];
    expect(names("cle", 0, skills)).toEqual(["clear", "skill:clean-code"]);
    expect(names("cle", 7, skills)).toEqual(["skill:clean-code"]);
  });
  test("a command only its description matches is listed when no name does", () => {
    expect(names("bugs")).toEqual(["code-review"]);
    expect(names("proj", 0, [sk("project-rules")])).toEqual(["skill:project-rules"]);
  });
  test("your skill with a prompt command's name stands in for it, never for the app's", () => {
    expect(names("simplify", 0, [sk("simplify")])).toEqual(["skill:simplify"]);
    expect(names("clear", 0, [sk("clear")])).toEqual(["clear", "skill:clear"]);
  });
  test("a command's menu: Run (when it needs nothing) · Write · Copy", () => {
    const c = (n: string) => commandOf(`/${n}`)!.command;
    expect(labels(commandMenu(c("clear"), () => {}, () => {}))).toEqual(["Run", "|", "Write in the message box", "|", "Copy name"]);
    expect(labels(commandMenu(c("compact"), () => {}, () => {}))).toEqual(["Write in the message box", "|", "Copy name"]);
  });
});
