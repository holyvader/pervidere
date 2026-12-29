import { afterEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { PackageChange, PackageFolder } from "@pervidere/schema";
import { askingFile, failureEntries, folderEntries, packageEntries, packagesEntries, type PackagesActions } from "../src/components/packages/packagesMenus.tsx";
import { stepEntries } from "../src/components/welcome/welcomeMenus.tsx";
import { beforeScript, failureOf, isDismissed, outdatedOf, setPackagesSetting, usePackages } from "../src/lib/packages.ts";
import { causeText, chipText, differText, failedText, folderText, inText, isPackageFile, othersText, remedyText, signature } from "../src/lib/packagesText.ts";
import { culpritsOf, packageOf } from "../src/lib/packagesFailure.ts";
import type { RunView } from "../src/lib/scripts.ts";
import { INSTALL, stepsOf } from "../src/lib/welcomeSteps.ts";

const change = (over: Partial<PackageChange> = {}): PackageChange => ({ name: "react", have: "19.0.0", want: "19.1.0", in: [""], ...over });
const folder = (over: Partial<PackageFolder> = {}): PackageFolder => ({ dir: "/p", path: "", manager: "pnpm", command: "pnpm install", lockfile: "pnpm-lock.yaml", changes: [change()], others: 0, ...over });
const TOOLS = folder({ dir: "/p/tools", path: "tools", changes: [change({ name: "tsx", have: undefined, want: "4.0.0" }), change({ name: "zod", in: ["a"], unlocked: true })], others: 12 });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));

/** /p asks for tsx (missing), react 19.1.0 (19.0.0 is there) and typescript (missing); deep is one they use. */
const BEHIND = folder({ changes: [change(), change({ name: "tsx", have: undefined, want: "4.0.0" }), change({ name: "typescript", have: undefined, want: "7.0.0" })], others: 1, otherNames: ["@s/deep"] });
const run = (log: string, status: RunView["summary"]["status"] = "failed"): RunView => ({ summary: { id: "r1", dir: "/p", script: "dev", command: "x", status, exitCode: 1, startedAt: 0, endedAt: 1, url: null }, log, next: 1 });
const state = (over: Partial<Parameters<typeof failureOf>[2]> = {}): Parameters<typeof failureOf>[2] => ({ on: true, start: "ask", info: { "/p": [BEHIND] }, ignored: [], never: {}, notNow: [], ...over });

describe("a script that failed", () => {
  const names = (log: string) => culpritsOf(log, BEHIND).map((c) => `${c.name}${c.missing ? " missing" : ""}`);
  test("IDE-83 no install is suggested before a script runs, while it runs, or when it failed for something else", async () => {
    usePackages.setState({ info: { "/p": [BEHIND] } });
    expect(await beforeScript("/p", "dev")).toBe(true);
    usePackages.setState({ info: {} });
    const log = "Error: Cannot find module 'tsx'";
    for (const s of ["running", "exited", "stopped"] as const) expect(failureOf(run(log, s), "/p", state())).toBeUndefined();
    for (const other of ["Error: listen EADDRINUSE :::3000", "Cannot find module './tsx'", "Cannot find module '/p/dist/server.js'", "Cannot find module 'lodash'", "sh: docker: command not found", "sh: react: command not found", ""]) expect([other, failureOf(run(other), "/p", state())]).toEqual([other, undefined]);
    // the packages are as asked for: installing wouldn't help
    expect(failureOf(run(log), "/p", state({ info: {} }))).toBeUndefined();
  });
  test("IDE-83 it is suggested when the output blames a package that is missing or outdated", () => {
    expect(failureOf(run("Error: Cannot find module 'tsx'"), "/p", state())).toMatchObject({ root: "/p", script: "dev", run: "r1", culprits: [{ name: "tsx", missing: true }] });
    // nothing was ever installed: what package.json asks for
    expect(failureOf(run("sh: tsx: command not found"), "/p", state({ info: {}, never: { "/p": BEHIND } }))).toMatchObject({ never: true });
  });
  test("put away, switched off, set to Never or in an ignored folder: nothing", () => {
    const failed = run("Cannot find module 'tsx'");
    for (const over of [{ notNow: ["r1"] }, { on: false }, { start: "nothing" as const }, { ignored: ["/p"] }]) expect(failureOf(failed, "/p", state(over))).toBeUndefined();
  });
  test("how tools say it", () => {
    expect(names("\x1b[31mError [ERR_MODULE_NOT_FOUND]: Cannot find package '\x1b[1mtsx' imported from /p/a.ts")).toEqual(["tsx missing"]);
    expect(names("Module not found: Can't resolve '@s/deep/sub'")).toEqual(["@s/deep missing"]);
    expect(names('✘ [ERROR] Could not resolve "tsx"')).toEqual(["tsx missing"]);
    expect(names('[vite] Rollup failed to resolve import "tsx/esm" from "/p/src/a.ts"')).toEqual(["tsx missing"]);
    expect(names("a.ts(1,1): error TS2307: Cannot find module 'tsx' or its corresponding type declarations.")).toEqual(["tsx missing"]);
    for (const l of ["sh: tsc: command not found", "sh: 1: tsc: not found", "/bin/sh: line 1: tsc: command not found", "zsh: command not found: tsc", "'tsc' is not recognized as an internal or external command,", "Error: spawn tsc ENOENT"]) expect([l, names(l)]).toEqual([l, ["typescript missing"]]);
    // an older version is there
    expect(names("Cannot find module 'react/compiler-runtime'")).toEqual(["react"]);
    expect(names("SyntaxError: The requested module 'react' does not provide an export named 'use'")).toEqual(["react"]);
    expect(names('Package subpath \'./x\' is not defined by "exports" in /p/node_modules/.pnpm/react@19.0.0/node_modules/react/package.json')).toEqual(["react"]);
    expect(names(`a.ts(1,1): error TS2305: Module '"react"' has no exported member 'use'.`)).toEqual(["react"]);
  });
  test("only the end of a long output counts", () => {
    expect(names(`Cannot find module 'tsx'\n${"GET / 200\n".repeat(400)}Error: boom`)).toEqual([]);
  });
  test("a package from what the output names", () => {
    expect(["react", "react/jsx-runtime", "@s/b/c", "/p/node_modules/@s/b/x.js", "./a", "../a", "/p/a", "C:\\p\\a", "@/lib", "#a", "node:fs"].map(packageOf)).toEqual(["react", "react", "@s/b", "@s/b", undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  });
  test("the reason", () => {
    const m = (name: string) => ({ name, missing: true });
    expect(failedText("dev", [m("tsx")])).toBe("dev failed because tsx isn't installed");
    expect(failedText("dev", culpritsOf("Cannot find module 'react/x'", BEHIND))).toBe("dev failed because react is 19.0.0 and should be 19.1.0");
    expect(failedText("dev", [m("a"), m("b")])).toBe("dev failed because a and b aren't installed");
    expect(failedText("dev", [m("a"), m("b"), { name: "c", missing: false }])).toBe("dev failed because a and 2 more packages are missing or outdated");
  });
});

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
    expect(remedyText(TOOLS)).toBe("package.json and the lockfile changed since the last install: 2 packages to install.");
    expect(remedyText(TOOLS, true)).toBe("Nothing is installed in this folder yet.");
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
  test("the suggestion after a failure, and the Welcome step's", () => {
    const f = failureOf(run("Cannot find module 'tsx'"), "/p", state())!;
    const m = failureEntries(f, false);
    expect(labels(m)).toEqual(["Install and run again", "Package settings…", "|", "Copy the reason", "Copy the command", "Copy the list", "|", "Not now"]);
    pick(m, "not-now");
    expect(usePackages.getState().notNow).toEqual(["r1"]);
    expect(m.find((e) => e.type === "item" && e.value === "install-again")).toMatchObject({ disabled: false });
    expect(failureEntries(f, true).find((e) => e.type === "item" && e.value === "install-again")).toMatchObject({ disabled: true });
    const s = stepsOf({ dir: "/p", kind: "main", stack: [], install: { command: "x", done: true } }, {}, undefined, [], { folders: a.folders as PackageFolder[] })[0]!;
    const w = labels(stepEntries(s, { run: () => {}, output: () => {}, skip: () => {}, packages: a }));
    expect(w.slice(0, 3)).toEqual(["Install all", "Install in", "Check again"]);
    expect(w).toContain("Skip this step");
    expect(w).toContain("Package settings…");
  });
});
