import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { noRepoMenu } from "../src/components/git/gitInitMenus.tsx";
import { canInitRepository, initRepository, projectRepoState, useGitInit, workingTreeRoot } from "../src/lib/gitInit.ts";
import { useGitStatus } from "../src/lib/gitStatus.ts";
import { usePluginUi } from "../src/lib/pluginBridge.ts";
import { useExplorer } from "../src/store.ts";

/* Initialize Git Repository (owner feedback OF2): when it's offered, the empty states' menu, the call. */

const ROOT = "/work/plain";
const snap = (extra: Partial<Snapshot> = {}): Snapshot =>
  ({ schemaVersion: 3, createdAt: "2026-12-10T00:00:00.000Z", rootDir: ROOT, framework: "react", stats: { files: 1, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: { "src/App.tsx": { id: "src/App.tsx", kind: "component", name: "App", filePath: "src/App.tsx", file: true, loc: { line: 1, col: 1 } } as unknown as GraphNode }, edges: [], ...extra }) as unknown as Snapshot;
const labels = (es: MenuEntry[]): unknown[] => es.map((e) => (e.type === "separator" ? "|" : e.type === "submenu" ? `${String(e.label)} ▸ ${labels(e.entries).join(", ")}` : `${String(e.label)}${e.type === "item" && e.disabled ? " (off)" : ""}`));

// the project other test files left open comes back after these (stores react to a project switch)
const before = { snapshot: useExplorer.getState().snapshot, name: useExplorer.getState().snapshotName };
afterAll(() => {
  if (before.snapshot) useExplorer.getState().setSnapshot(before.snapshot, before.name ?? "");
});

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(), "plain.json");
  useGitStatus.setState({ dir: ROOT, status: { repo: null, against: "head", files: [] } });
  usePluginUi.setState({ git: undefined });
  useGitInit.setState({ busy: false });
});

describe("Initialize Git Repository", () => {
  test("offered on a working tree git said isn't a repository, nothing running", () => {
    expect(workingTreeRoot()).toBe(ROOT);
    expect(projectRepoState()).toBe("none");
    expect(canInitRepository()).toBe(true);
    useGitInit.setState({ busy: true });
    expect(canInitRepository()).toBe(false);
    useGitInit.setState({ busy: false });
    // a repository, or git not answering: not offered
    useGitStatus.setState({ dir: ROOT, status: { repo: { root: ROOT, head: "a".repeat(40), branch: "main" }, against: "head", files: [] } });
    expect(canInitRepository()).toBe(false);
    useGitStatus.setState({ dir: ROOT, status: { repo: null, against: "head", files: [], error: "Git isn't installed" } });
    expect(canInitRepository()).toBe(false);
    // a branch's commit read from git (never the working tree): not offered
    useGitStatus.setState({ dir: ROOT, status: { repo: null, against: "head", files: [] } });
    useExplorer.getState().setSnapshot(snap({ commit: { ref: "main", sha: "b".repeat(40) } } as Partial<Snapshot>), "c.json");
    expect(workingTreeRoot()).toBeUndefined();
    expect(canInitRepository()).toBe(false);
  });

  test("the empty states' menu: own actions · Copy ▸ / Reveal · Ask Claude (nothing destructive)", () => {
    expect(labels(noRepoMenu(ROOT, () => {}))).toEqual(["Initialize Git Repository", "Refresh", "|", "Copy ▸ Name, Relative path, Absolute path", "|", "Ask Claude about setting up git here"]);
    // not offered (e.g. while it runs): the entry stays, greyed
    useGitInit.setState({ busy: true });
    expect(labels(noRepoMenu(ROOT, () => {}))[0]).toBe("Initialize Git Repository (off)");
  });

  test("the call: POST /api/git/init with the project folder; the readers asked again; a refusal said", async () => {
    const sent: { url: string; body: string }[] = [];
    const notes: string[] = [];
    const was = { fetch: globalThis.fetch, notify: useExplorer.getState().notify };
    useExplorer.setState({ notify: (m) => void notes.push(String(m)) });
    const tick = usePluginUi.getState().gitTick;
    try {
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        sent.push({ url: String(url), body: String(init?.body ?? "") });
        if (String(url) === "/api/git/init") return new Response(JSON.stringify({ root: ROOT, branch: "main" }), { status: 200 });
        if (String(url).startsWith("/api/git/status")) return new Response(JSON.stringify({ repo: null, against: "head", files: [] }), { status: 200 });
        // (anything else the stores ask meanwhile: offline, never another route's shape)
        throw new TypeError("offline");
      }) as typeof fetch;
      expect(await initRepository()).toBe(true);
      expect(sent[0]).toEqual({ url: "/api/git/init", body: JSON.stringify({ path: ROOT }) });
      expect(notes.at(-1)).toBe("Initialized a git repository in plain (branch main)");
      expect(usePluginUi.getState().gitTick).toBe(tick + 1);
      useGitStatus.setState({ dir: ROOT, status: { repo: null, against: "head", files: [] } });
      globalThis.fetch = (async (url: string) => {
        if (String(url) === "/api/git/init") return new Response(JSON.stringify({ error: "This folder is already in a git repository (/work).", code: "exists" }), { status: 409 });
        throw new TypeError("offline");
      }) as unknown as typeof fetch;
      expect(await initRepository()).toBe(false);
      expect(notes.at(-1)).toBe("Couldn't initialize a git repository: This folder is already in a git repository (/work).");
      expect(useGitInit.getState().busy).toBe(false);
    } finally {
      globalThis.fetch = was.fetch;
      useExplorer.setState({ notify: was.notify });
    }
  });
});
