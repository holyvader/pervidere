import { create } from "zustand";
import { projectName } from "./paths.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * What a project is called wherever the app names it (the Projects panel, the folder switcher, recent
 * folders, Manage projects, the command palette): its package.json `name`, with the `version` after
 * it unless that is 0.0.0 ("my-app 1.2.0"); the folder's name when there is no package.json or it
 * has no name. The full path stays in the tooltips.
 *
 * Read through `/api/scripts` (it already reads the package.json: name, version, scripts). Kept per
 * folder in `pervidere.projectLabels` so names show at once after a reload, and read again when:
 * the project is opened or read again, its package.json changes (lib/watch.ts), the open projects'
 * 5 s poll answers (lib/runningScripts.ts), or the folder switcher opens (its recent folders).
 */

/** package.json's identity; `null`: read, and there is no package.json (or no name). */
export type PackageId = { name?: string; version?: string } | null;

const KEY = "pervidere.projectLabels";
/** Folders remembered (the most recently read ones). */
const KEEP = 100;

/** The label for a folder from what its package.json says. */
export function packageLabel(root: string, pkg: PackageId | undefined): string {
  const name = pkg?.name?.trim();
  if (!name) return projectName(root);
  const version = pkg?.version?.trim();
  return version && version !== "0.0.0" ? `${name} ${version}` : name;
}

const saved = readSetting<Record<string, PackageId>>(KEY, {});
export const useProjectLabels = create<{ pkgs: Record<string, PackageId> }>(() => ({ pkgs: saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {} }));
useProjectLabels.subscribe((s, p) => {
  if (s.pkgs === p.pkgs) return;
  const entries = Object.entries(s.pkgs);
  writeSetting(KEY, Object.fromEntries(entries.slice(-KEEP)));
});

/** A folder's label now (outside React). */
export const labelOf = (root: string) => packageLabel(root, useProjectLabels.getState().pkgs[root]);

/** A folder's label, kept up to date (a hook). */
export function useProjectLabel(root: string | undefined): string {
  const pkg = useProjectLabels((s) => (root ? s.pkgs[root] : undefined));
  return root ? packageLabel(root, pkg) : "";
}

/** Labels for several folders (a hook): `label(root)`. */
export function useLabels(): (root: string) => string {
  const pkgs = useProjectLabels((s) => s.pkgs);
  return (root) => packageLabel(root, pkgs[root]);
}

/** What `/api/scripts` answered for a folder: its name and version, or (404 / an error) none. */
export function notePackage(root: string, info: { name?: unknown; version?: unknown; error?: unknown } | undefined) {
  if (!info) return;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const name = text(info.name);
  const version = name ? text(info.version) : undefined;
  const next: PackageId = name ? { name, ...(version ? { version } : {}) } : null;
  const pkgs = useProjectLabels.getState().pkgs;
  const cur = pkgs[root];
  if (root in pkgs && (cur === next || (cur && next && cur.name === next.name && cur.version === next.version))) return;
  // moved to the end: the most recently read are the ones kept
  useProjectLabels.setState((s) => {
    const { [root]: _, ...rest } = s.pkgs;
    return { pkgs: { ...rest, [root]: next } };
  });
}

const inFlight = new Map<string, Promise<void>>();

/** Reads a folder's package.json again (one request at a time per folder). A network failure keeps what was known. */
export function refreshProjectLabel(root: string): Promise<void> {
  if (!root) return Promise.resolve();
  const running = inFlight.get(root);
  if (running) return running;
  const p = fetch(`/api/scripts?path=${encodeURIComponent(root)}`)
    .then(async (r) => (r.ok || r.status === 404 ? ((await r.json()) as { name?: unknown; version?: unknown; error?: unknown }) : undefined))
    .then((info) => notePackage(root, info))
    .catch(() => {})
    .finally(() => inFlight.delete(root));
  inFlight.set(root, p);
  return p;
}

const askedThisSession = new Set<string>();

/** Reads the folders not read yet in this session (the recent list: once each). */
export function ensureProjectLabels(roots: Iterable<string>) {
  for (const root of roots) {
    if (askedThisSession.has(root)) continue;
    askedThisSession.add(root);
    void refreshProjectLabel(root);
  }
}

/** A changed path (relative to the project, from the watcher) is its own package.json. */
export const isRootPackageJson = (rel: string) => rel.replace(/^\.\//, "") === "package.json";
