import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitCommit, GitRefs, Snapshot } from "@pervidere/schema";
import { branchMenu, commitMenu, panelHooks, tagMenu } from "../src/components/gitlog/gitLogMenus.tsx";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { useGitLog } from "../src/lib/gitLog.ts";
import { NO_FILTERS } from "../src/lib/gitLogModel.ts";
import { askCheckout, askNewBranch, askSwitch, changesToStash, checkRefusal, switchedText, switchTargetLine, closeGitWrite, confirmNewBranch, confirmSwitch, listShown, nameProblem, refusalOf, switchRefusalNow, useGitWrite, writesAllowed } from "../src/lib/gitWrite.ts";
import { useExplorer } from "../src/store.ts";

/* The Git panel's safe writes on the client (spec F11, design §3 / §7): menus, the dialog's rules. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const S = (c: string) => c.repeat(40);
const c = (s: string, parents: string[], subject: string): GitCommit => ({ sha: S(s), parents: parents.map(S), author: "Alice Example", email: "alice@example.com", authorDate: "2026-01-05T10:00:00Z", commitDate: "2026-01-05T10:00:00Z", subject });
const commits = [c("b", ["a"], "On feat"), c("a", [], "Initial commit")];
const refs = {
  repo: { root: "/r", head: S("a"), branch: "main", defaultBranch: "main" },
  head: { sha: S("a"), branch: "main" },
  local: [{ name: "main", ref: "refs/heads/main", sha: S("a"), current: true }, { name: "feat", ref: "refs/heads/feat", sha: S("b") }],
  remote: [{ name: "origin/feat", ref: "refs/remotes/origin/feat", sha: S("b"), remote: true }],
  tags: [],
  base: "main",
} as unknown as GitRefs;

type Call = { url: string; method: string; body?: unknown };
let calls: Call[] = [];
let answer: (url: string) => { status: number; body: unknown } = () => ({ status: 200, body: {} });
const realFetch = globalThis.fetch;

beforeEach(() => {
  useGitLog.setState({ dir: "/r", phase: "ready", commits, index: new Map(commits.map((x, i) => [x.sha, i])), refs, filters: NO_FILTERS, details: {}, selected: [] });
  useExplorer.setState({ snapshot: { rootDir: "/r" } as Snapshot });
  useCodeEditor.setState({ dirty: {} });
  panelHooks.newBranch = askNewBranch;
  panelHooks.switchTo = askSwitch;
  calls = [];
  answer = (url) => (url.includes("switch-check") ? { status: 200, body: { files: 3, dirty: [], clobber: [] } } : { status: 200, body: {} });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const a = answer(String(input));
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  useGitWrite.setState({ ask: undefined, check: undefined, busy: false, refusal: undefined });
  panelHooks.newBranch = undefined;
  panelHooks.switchTo = undefined;
});
const posts = () => calls.filter((x) => x.method === "POST");

describe("the menus' Git actions (design §7)", () => {
  test("a commit row ends with Git actions: New branch from here…", () => {
    const l = labels(commitMenu([S("b")]));
    expect(l.slice(-3)).toEqual(["|", "#Git actions", "New branch from here…"]);
  });
  test("a local branch: Switch to this branch… · New branch from here…; the current one's Switch is disabled; a remote one has no Switch", () => {
    expect(labels(branchMenu(refs.local[1]!)).slice(-3)).toEqual(["#Git actions", "Switch to this branch…", "New branch from here…"]);
    const cur = branchMenu(refs.local[0]!).find((e) => "value" in e && e.value === "switch");
    expect(cur && "disabled" in cur && cur.disabled).toBe(true);
    const remote = labels(branchMenu(refs.remote[0]!));
    expect(remote.includes("Switch to this branch…")).toBe(false);
    expect(remote.slice(-2)).toEqual(["Check out…", "New branch from here…"]);
  });
  test("a Claude thread's pervidere/ branch has no Switch (code review S6)", () => {
    const thread = { ...refs.local[1]!, name: "pervidere/par-abc123", ref: "refs/heads/pervidere/par-abc123" };
    expect(labels(branchMenu(thread)).slice(-2)).toEqual(["#Git actions", "New branch from here…"]);
  });
  test("a tag row: New branch from here…", () => {
    expect(labels(tagMenu({ name: "v1", sha: S("a") })).slice(-2)).toEqual(["#Git actions", "New branch from here…"]);
  });
  test("F11.12 absent (not disabled) while a comparison is shown, and without the panel's hooks", () => {
    useExplorer.setState({ snapshot: { rootDir: "/r", commit: { sha: S("b") } } as unknown as Snapshot });
    expect(writesAllowed()).toBe(false);
    for (const m of [commitMenu([S("b")]), branchMenu(refs.local[1]!), tagMenu({ name: "v1", sha: S("a") })]) expect(labels(m).some((l) => l === "#Git actions" || /Switch to|New branch/.test(l))).toBe(false);
    useExplorer.setState({ snapshot: { rootDir: "/r" } as Snapshot });
    panelHooks.newBranch = undefined;
    expect(labels(commitMenu([S("b")])).includes("New branch from here…")).toBe(false);
  });
  test("two commits selected: New branch is disabled (one commit)", () => {
    const e = commitMenu([S("b"), S("a")]).find((x) => "value" in x && x.value === "new-branch");
    expect(e && "disabled" in e && e.disabled).toBe(true);
  });
});

describe("the dialogs' rules", () => {
  test("F11.2 names checked live with the design's copy; a taken local name", () => {
    expect(nameProblem("")).toBeUndefined();
    expect(nameProblem("feat")).toBe("That name is taken");
    expect(nameProblem("a b")).toBe("Spaces aren't allowed");
    expect(nameProblem("-x")).toBe("Can't start with “-”");
    expect(nameProblem("a..b")).toBe("Can't contain “..”");
    expect(nameProblem("x.lock")).toBe("Can't end with “/” or “.lock”");
    expect(nameProblem("a".repeat(251))).toBe("Too long (250 characters at most)");
    expect(nameProblem("@")).toBe("Not a valid branch name");
    expect(nameProblem("try/x")).toBeUndefined();
  });
  test("refusals in the design's words, files listed 8 at most", () => {
    expect(refusalOf("dirty", "x", ["a"])).toEqual({ code: "dirty", text: "There are uncommitted changes: commit or stash them first.", files: ["a"] });
    expect(refusalOf("clobber", "x", [".env"])).toMatchObject({ text: "Switching would overwrite files that aren't tracked here:", after: "Move them away first." });
    expect(refusalOf("thread", "x").text).toBe("This is a thread's copy: branches are made in the project.");
    // a pervidere/ branch isn't a thread's copy: its own words (impl review N1)
    expect(refusalOf("thread_branch", "x").text).toBe("Branches under pervidere/ belong to assistant threads: switching to one isn't offered.");
    expect(refusalOf("busy", "An assistant is working in this project: try again when it's done.").text).toBe("An assistant is working in this project: try again when it's done.");
    expect(listShown(Array.from({ length: 11 }, (_, i) => `f${i}`))).toMatchObject({ more: 3 });
    expect(checkRefusal({ files: 2, dirty: [], clobber: [".env"] })?.code).toBe("clobber");
    expect(checkRefusal({ files: 2, dirty: [], clobber: [] })).toBeUndefined();
  });
  test("IDE-1 F11.6 unsaved Code buffers: the switch is refused client-side with the files; no POST", async () => {
    useCodeEditor.setState({ dirty: { "src/App.tsx": true } });
    askSwitch("feat");
    expect(switchRefusalNow()).toEqual({ code: "unsaved", text: "Save or close these files first:", files: ["src/App.tsx"] });
    expect(await confirmSwitch()).toBe(false);
    expect(posts()).toEqual([]);
  });
  test("saving the buffers lifts the refusal while the dialog is open (code review N11)", async () => {
    useCodeEditor.setState({ dirty: { "src/App.tsx": true } });
    askSwitch("feat");
    await Bun.sleep(0);
    useCodeEditor.setState({ dirty: {} });
    expect(useGitWrite.getState().refusal).toBeUndefined();
    expect(switchRefusalNow()).toBeUndefined();
  });
  test("an answer arriving after the dialog was swapped for another leaves the new one alone (code review N12)", async () => {
    let release!: () => void;
    const slow = new Promise<void>((ok) => (release = ok));
    const plain = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      if (init?.method === "POST") await slow;
      return plain(input, init);
    }) as typeof fetch;
    askSwitch("feat");
    await Bun.sleep(0);
    const going = confirmSwitch();
    closeGitWrite();
    askNewBranch(S("b"), "b");
    release();
    expect(await going).toBe(true);
    expect(useGitWrite.getState().ask).toEqual({ kind: "new", dir: "/r", sha: S("b"), label: "b" });
  });
  test("a comparison shown: Exit the comparison first; no POST", async () => {
    askSwitch("feat");
    useExplorer.setState({ snapshot: { rootDir: "/r", commit: { sha: S("b") } } as unknown as Snapshot });
    expect(await confirmSwitch()).toBe(false);
    expect(useGitWrite.getState().refusal?.text).toBe("Exit the comparison first.");
    expect(posts()).toEqual([]);
  });
  test("F11.4 Switch: /switch-check counts, then POST /api/git/switch {path, branch}", async () => {
    askSwitch("feat");
    await new Promise((ok) => setTimeout(ok, 0));
    expect(useGitWrite.getState().check).toEqual({ files: 3, dirty: [], clobber: [] });
    expect(calls[0]!.url).toBe("/api/git/switch-check?path=%2Fr&branch=feat");
    answer = () => ({ status: 200, body: { branch: "feat", from: "main", head: S("b") } });
    expect(await confirmSwitch()).toBe(true);
    expect(posts()[0]).toEqual({ url: "/api/git/switch", method: "POST", body: { path: "/r", branch: "feat" } });
    expect(useGitWrite.getState().ask).toBeUndefined();
  });
  test("a server refusal stays in the dialog", async () => {
    askSwitch("feat");
    answer = () => ({ status: 409, body: { code: "dirty", error: "…", files: ["README.md"] } });
    expect(await confirmSwitch()).toBe(false);
    expect(useGitWrite.getState().refusal).toMatchObject({ code: "dirty", files: ["README.md"] });
    expect(useGitWrite.getState().ask?.kind).toBe("switch");
  });
  test("uncommitted changes aren't a refusal: the dialog offers to stash them, and the POST says stash", async () => {
    answer = (url) => (url.includes("switch-check") ? { status: 200, body: { files: 3, dirty: ["README.md"], clobber: [] } } : { status: 200, body: { branch: "feat", from: "main", head: S("b"), stashed: "Pervidere: changes on main before checking out feat" } });
    expect(checkRefusal({ files: 2, dirty: ["a"], clobber: [] })).toBeUndefined();
    askSwitch("feat");
    await new Promise((ok) => setTimeout(ok, 0));
    expect(switchRefusalNow()).toBeUndefined();
    expect(changesToStash()).toEqual(["README.md"]);
    expect(await confirmSwitch(true)).toBe(true);
    expect(posts()[0]!.body).toEqual({ path: "/r", branch: "feat", stash: true });
  });
  test("the top bar's checkout: asks for its folder (panel never opened), over a branch view, and leaves the view once done", async () => {
    useGitLog.setState({ dir: undefined });
    useExplorer.setState({ snapshot: { rootDir: "/p", commit: { ref: "origin/main", sha: S("b") } } as unknown as Snapshot });
    askCheckout("/p", "origin/main", "feat");
    expect(useGitWrite.getState().ask).toEqual({ kind: "switch", dir: "/p", branch: "origin/main", from: "feat", leave: true });
    // an unrelated change of the panel's store doesn't close it
    useGitLog.setState({ phase: "loading" });
    expect(useGitWrite.getState().ask?.kind).toBe("switch");
    expect(switchRefusalNow()?.code).not.toBe("comparison");
    answer = (url) => (url.includes("switch-check") ? { status: 200, body: { files: 1, dirty: [], clobber: [], local: "main", behind: 2 } } : { status: 200, body: { branch: "main", from: "feat", head: S("b") } });
    expect(await confirmSwitch()).toBe(true);
    expect(posts().find((p) => p.url === "/api/git/switch")!.body).toEqual({ path: "/p", branch: "origin/main" });
  });
  test("what the dialog says for a remote branch, and the toast", () => {
    expect(switchTargetLine("origin/main", { files: 1, dirty: [], clobber: [], local: "main", create: true })).toBe("Creates the local branch main, tracking origin/main.");
    expect(switchTargetLine("origin/main", { files: 1, dirty: [], clobber: [], local: "main", behind: 2 })).toBe("Checks out your local main, 2 commits behind origin/main (Update project brings it up to date).");
    expect(switchTargetLine("origin/main", { files: 1, dirty: [], clobber: [], local: "main" })).toBe("Checks out your local main.");
    expect(switchTargetLine("feat", { files: 1, dirty: [], clobber: [] })).toBeUndefined();
    expect(switchedText("main", {})).toBe("Checked out main");
    expect(switchedText("main", { created: true, tracking: "origin/main", stashed: "Pervidere: x" })).toBe("Checked out main (a new local branch tracking origin/main). Your changes are in the stash: “Pervidere: x”");
  });
  test("F11.1 New branch: POST /api/git/branch-at {path, name, sha, switch:false}; a bad name sends nothing", async () => {
    askNewBranch(S("b"), "bbbbbbb On feat");
    expect(await confirmNewBranch("a b", false)).toBe(false);
    expect(await confirmNewBranch("feat", false)).toBe(false);
    expect(posts()).toEqual([]);
    answer = () => ({ status: 200, body: { branch: "try/x", sha: S("b"), switched: false } });
    expect(await confirmNewBranch("try/x", false)).toBe(true);
    expect(posts()[0]).toEqual({ url: "/api/git/branch-at", method: "POST", body: { path: "/r", name: "try/x", sha: S("b"), switch: false } });
  });
  test("a dialog belongs to the folder it was opened for: the folder changes, it closes and sends nothing (impl review S2)", async () => {
    askSwitch("feat");
    expect(useGitWrite.getState().ask).toMatchObject({ kind: "switch", branch: "feat", dir: "/r" });
    useGitLog.setState({ phase: "loading" }); // the same folder read again keeps it open
    expect(useGitWrite.getState().ask?.kind).toBe("switch");
    useGitLog.setState({ dir: "/other" });
    expect(useGitWrite.getState().ask).toBeUndefined();
    expect(await confirmSwitch()).toBe(false);
    useGitLog.setState({ dir: "/r" });
    askNewBranch(S("b"), "bbbbbbb On feat");
    useGitLog.setState({ dir: "/other" });
    expect(useGitWrite.getState().ask).toBeUndefined();
    expect(await confirmNewBranch("try/x", false)).toBe(false);
    expect(posts()).toEqual([]);
  });
  test("the writes go to the asked folder, not the one shown when the answer comes back (impl review S2)", async () => {
    askNewBranch(S("b"), "bbbbbbb On feat");
    const asked = useGitWrite.getState().ask!;
    // the store is swapped under the dialog without the folder subscription seeing it (the check's answer arrives late)
    useGitLog.setState({ dir: "/other" });
    useGitWrite.setState({ ask: asked });
    answer = () => ({ status: 200, body: { branch: "try/x", sha: S("b"), switched: false } });
    expect(await confirmNewBranch("try/x", false)).toBe(true);
    expect(posts().map((p) => (p.body as { path: string }).path)).toEqual(["/r"]);
  });
  test("F11.11 closing (Esc / Cancel) sends nothing", () => {
    askNewBranch(S("b"), "x");
    closeGitWrite();
    expect(useGitWrite.getState().ask).toBeUndefined();
    expect(posts()).toEqual([]);
  });
});

describe("the dialogs' own right-click menus (CLAUDE.md, design §7)", () => {
  test("Switch: Switch · Cancel │ Copy ▸ (Branch name · From → to · files)", async () => {
    const { switchDialogMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    const m = switchDialogMenu({ branch: "feat", from: "main", blocked: true, files: [".env"], confirm: () => {}, cancel: () => {} });
    expect(labels(m)).toEqual(["Switch", "Cancel", "|", "Copy"]);
    const sw = m[0]!;
    expect(sw.type === "item" && sw.disabled).toBe(true);
    const copy = m.at(-1)!;
    expect(copy.type === "submenu" && labels(copy.entries)).toEqual(["Branch name", "From → to", "The files listed"]);
  });
  test("New branch: Create branch / Create and switch · Cancel │ Copy ▸ (Hash · Name)", async () => {
    const { newBranchDialogMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    expect(labels(newBranchDialogMenu({ sha: S("b"), name: "", doSwitch: false, disabled: true, confirm: () => {}, cancel: () => {} }))).toEqual(["Create branch", "Cancel", "|", "Copy"]);
    const m = newBranchDialogMenu({ sha: S("b"), name: "try/x", doSwitch: true, disabled: false, confirm: () => {}, cancel: () => {} });
    expect(labels(m)[0]).toBe("Create and switch");
    const copy = m.at(-1)!;
    expect(copy.type === "submenu" && labels(copy.entries)).toEqual(["Hash", "Name"]);
  });
});
