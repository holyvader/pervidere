import { afterEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { PackageChange, PackageFolder } from "@pervidere/schema";
import { askingFile, folderEntries, packageEntries, packagesEntries, type PackagesActions, questionEntries } from "../src/components/packages/packagesMenus.tsx";
import { stepEntries } from "../src/components/welcome/welcomeMenus.tsx";
import { isDismissed, outdatedOf, setPackagesSetting, usePackages } from "../src/lib/packages.ts";
import { askText, causeText, chipText, differText, folderText, inText, isPackageFile, othersText, signature } from "../src/lib/packagesText.ts";
import { INSTALL, stepsOf } from "../src/lib/welcomeSteps.ts";

const change = (over: Partial<PackageChange> = {}): PackageChange => ({ name: "react", have: "19.0.0", want: "19.1.0", in: [""], ...over });
const folder = (over: Partial<PackageFolder> = {}): PackageFolder => ({ dir: "/p", path: "", manager: "pnpm", command: "pnpm install", lockfile: "pnpm-lock.yaml", changes: [change()], others: 0, ...over });
const TOOLS = folder({ dir: "/p/tools", path: "tools", changes: [change({ name: "tsx", have: undefined, want: "4.0.0" }), change({ name: "zod", in: ["a"], unlocked: true })], others: 12 });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));

describe("words", () => {
  test("the chip and the sum", () => {
    expect(chipText([folder()])).toBe("1 package to install");
    expect(chipText([folder(), TOOLS])).toBe("3 packages to install");
    expect(differText([folder()])).toBe("1 package differs from what is installed");
    expect(differText([folder(), TOOLS])).toBe("3 packages in 2 folders differ from what is installed");
    expect(chipText([folder({ changes: [], others: 4 })])).toBe("4 packages to install");
  });
  test("what moved, and where", () => {
    expect(causeText([folder()])).toBe("The lockfile changed since the last install");
    expect(causeText([TOOLS])).toBe("package.json and the lockfile changed since the last install");
    expect(causeText([folder({ changes: [change({ unlocked: true })] })])).toBe("package.json changed since the last install, the lockfile did not");
    expect(othersText(TOOLS)).toBe("and 12 packages they use");
    expect(othersText(folder({ changes: [], others: 1 }))).toBe("1 package your packages use");
    expect([inText(change()), inText(change({ in: ["packages/ui"] })), inText(change({ in: ["", "packages/ui"] }))]).toEqual([undefined, "in packages/ui", "in 2 folders"]);
    expect(folderText(TOOLS, "tools")).toBe("tools: pnpm install\n- tsx: not installed → 4.0.0\n- zod (in a): 19.0.0 → 19.1.0\n- and 12 packages they use");
    expect(askText(TOOLS, "dev")).toBe("Install 2 packages before dev starts?");
  });
  test("the files that can put them behind", () => {
    expect(["package.json", "apps/a/package.json", "bun.lock", "pnpm-workspace.yaml", "x/yarn.lock"].every(isPackageFile)).toBe(true);
    expect(["node_modules/a/package.json", "src/package.json.ts", "tsconfig.json"].some(isPackageFile)).toBe(false);
  });
  test("a package's package.json, also from a workspace opened by itself", () => {
    expect(askingFile(TOOLS, change({ in: ["a"] }))).toBe("tools/a/package.json");
    expect(askingFile(folder(), change({ in: ["../ui"] }))).toBe("../ui/package.json");
  });
});

describe("put away", () => {
  afterEach(() => setPackagesSetting("on", true));
  test("dismissed until the list changes; an ignored folder is left out", () => {
    const list = [folder(), TOOLS];
    expect(isDismissed(list, signature(list))).toBe(true);
    expect(isDismissed([folder({ changes: [change({ want: "19.2.0" })] }), TOOLS], signature(list))).toBe(false);
    expect(isDismissed([], undefined)).toBe(false);
    expect(outdatedOf(list, ["/p/tools"])).toEqual([folder()]);
    expect(outdatedOf(list, [])).toBe(list);
  });
  test("switched off: nothing is known", () => {
    usePackages.setState({ info: { "/p": [folder()] } });
    setPackagesSetting("on", false);
    expect(usePackages.getState().info).toEqual({});
  });
});

describe("the Welcome step", () => {
  const SETUP = { dir: "/p", kind: "main" as const, stack: [], install: { command: "pnpm install", done: true } };
  const step = (p?: Parameters<typeof stepsOf>[4]) => stepsOf(SETUP, {}, undefined, [], p)[0]!;
  test("installed and in step: done; outdated: Update packages", () => {
    expect(step()).toMatchObject({ title: "Install packages", state: "done" });
    expect(step({ folders: [folder(), TOOLS] })).toMatchObject({ title: "Update packages", action: "Install all", state: "todo", detail: "3 packages in 2 folders differ from what is installed", script: INSTALL });
    expect(step({ folders: [folder()] })).toMatchObject({ action: "Install", command: "pnpm install" });
    expect(step({ folders: [folder()], busy: true }).state).toBe("running");
    expect(step({ folders: [folder()], failed: true })).toMatchObject({ state: "failed", action: "Try again" });
  });
  test("no node_modules: still Install packages", () => {
    expect(stepsOf({ ...SETUP, install: { command: "pnpm install", done: false } }, {}, undefined, [], { folders: [TOOLS] })[0]).toMatchObject({ title: "Install packages", state: "todo" });
  });
});

describe("right-click menus", () => {
  const calls: unknown[] = [];
  const log = (name: string) => (x?: unknown) => void calls.push(x === undefined ? name : [name, x]);
  const a: PackagesActions = { folders: [folder(), TOOLS], busy: false, install: log("install"), check: log("check"), welcome: log("welcome"), dismiss: log("dismiss"), ignore: log("ignore"), output: log("output") };
  const pick = (es: MenuEntry[], value: string) => {
    for (const e of es.flatMap((x) => (x.type === "submenu" ? [x, ...x.entries] : [x]))) if (e.type === "item" && e.value === value) return e.onSelect?.();
    throw new Error(`no ${value}`);
  };
  test("the notice", () => {
    const m = packagesEntries(a, () => {});
    expect(labels(m)).toEqual(["Show the packages", "Open in Welcome", "|", "Install all", "Install in", "Check again", "Package settings…", "|", "Copy the list", "|", "Ask Claude what changed", "|", "Dismiss until they change"]);
    calls.length = 0;
    pick(m, "install");
    pick(m, "install:tools");
    pick(m, "dismiss");
    expect(calls).toEqual(["install", ["install", ["/p/tools"]], "dismiss"]);
    expect(labels(packagesEntries({ ...a, folders: [folder()] })).slice(2, 4)).toEqual(["Install", "Check again"]);
  });
  test("a folder and a package", () => {
    expect(labels(folderEntries(folder(), a))).toEqual(["Open package.json", "Open pnpm-lock.yaml", "|", "Install here", "Show the install output", "|", "Copy the command", "Copy", "|", "Ask Claude about these updates", "|", "Ignore this folder"]);
    expect(labels(folderEntries(TOOLS, a))).not.toContain("Show the install output");
    expect(labels(packageEntries(TOOLS, TOOLS.changes[0]!, a))).toEqual(["Go to its line in package.json", "Open pnpm-lock.yaml", "|", "Install here", "|", "Copy name and version", "|", "Ask Claude about this update"]);
  });
  test("the question, and the Welcome step's", () => {
    const answers: string[] = [];
    const m = questionEntries({ root: "/p", script: "dev", folder: folder(), answer: (x) => void answers.push(x) });
    expect(labels(m)).toEqual(["Install and start", "Start anyway", "Package settings…", "|", "Copy the list", "|", "Don't start it"]);
    for (const v of ["install-start", "start", "cancel"]) pick(m, v);
    expect(answers).toEqual(["install", "start", "cancel"]);
    const s = stepsOf({ dir: "/p", kind: "main", stack: [], install: { command: "x", done: true } }, {}, undefined, [], { folders: a.folders as PackageFolder[] })[0]!;
    const w = labels(stepEntries(s, { run: () => {}, output: () => {}, skip: () => {}, packages: a }));
    expect(w.slice(0, 3)).toEqual(["Install all", "Install in", "Check again"]);
    expect(w).toContain("Skip this step");
    expect(w).toContain("Package settings…");
  });
});
