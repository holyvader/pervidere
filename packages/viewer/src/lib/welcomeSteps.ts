import { INSTALL_SCRIPT, type PackageFolder, type SetupInfo } from "@pervidere/schema";
import { differText } from "./packagesText.ts";
import type { RunView } from "./scripts.ts";

/*
 * The Welcome tab's "Get it running" steps, from what the checkout needs (SetupInfo) and what has run
 * since. Pure (test/welcome.test.ts).
 */

export const INSTALL = INSTALL_SCRIPT;
export type StepId = "install" | "env" | "dev";
export interface Step {
  id: StepId;
  title: string;
  /** The button: "Install", "Copy", "Start". */
  action: string;
  /** What it runs, for the line under the title and "Copy the command" (a copied file has none). */
  command?: string;
  /** The rest of that line. */
  detail: string;
  state: "todo" | "running" | "done" | "failed" | "skipped";
  /** The package.json script behind it. */
  script?: string;
  /** The install step, once they are installed: the folders whose packages are outdated. */
  outdated?: PackageFolder[];
}

const AND = (files: readonly string[]) => (files.length < 3 ? files.join(" and ") : `${files.slice(0, -1).join(", ")} and ${files.at(-1)}`);

/** How a script's latest run stands: `up` when it's running and has printed its address. */
export function scriptRun(v: RunView | undefined): "none" | "running" | "up" | "done" | "failed" {
  if (!v) return "none";
  const { status, url } = v.summary;
  if (status === "running") return url ? "up" : "running";
  return status === "exited" ? "done" : "failed";
}

const seconds = (v: RunView) => {
  const s = Math.max(1, Math.round(((v.summary.endedAt ?? Date.now()) - v.summary.startedAt) / 1000));
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
};
const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "").replace(/^(0\.0\.0\.0|\[::1?\]|127\.0\.0\.1)/, "localhost");

export function stepsOf(s: SetupInfo & { readAt?: number }, runs: Record<string, RunView>, env?: { copying?: boolean; error?: string; copied?: "main" | "example" }, skipped: readonly StepId[] = [], packages: { folders: PackageFolder[]; busy?: boolean; failed?: boolean } = { folders: [] }): Step[] {
  const out: Step[] = [];
  if (s.install) {
    const v = runs[INSTALL];
    const run = scriptRun(v);
    const base = { id: "install" as const, title: "Install packages", action: "Install", command: s.install.command, script: INSTALL };
    const { folders, busy, failed } = packages;
    if (s.install.done && folders.length) {
      const one = folders.length === 1 ? folders[0]!.command : undefined;
      const update = { ...base, title: "Update packages", action: failed ? "Try again" : one ? "Install" : "Install all", command: one, outdated: folders };
      if (busy || run === "running") out.push({ ...update, state: "running", detail: "Installing" });
      else out.push({ ...update, state: failed ? "failed" : "todo", detail: failed ? "The install failed" : differText(folders) });
    } else if (run === "running" || run === "up") out.push({ ...base, state: "running", detail: "is running" });
    // just ended: the folder is read again in a moment
    else if (s.install.done || (run === "done" && (v!.summary.endedAt ?? 0) > (s.readAt ?? Infinity))) out.push({ ...base, state: "done", command: undefined, detail: v && run === "done" ? `Installed in ${seconds(v)}` : "They are installed" });
    else if (run === "failed") out.push({ ...base, action: "Try again", state: "failed", detail: v!.summary.status === "stopped" ? "was stopped" : "failed" });
    else out.push({ ...base, state: "todo", detail: "no node_modules here yet" });
  }
  if (s.env) {
    const files = AND(s.env.files);
    const it = s.env.files.length > 1 ? "them" : "it";
    const base = { id: "env" as const, title: s.env.from === "example" ? `Create ${files}` : s.env.from === "main" ? `Copy ${files}` : files, action: s.env.from === "example" ? "Create" : "Copy" };
    if (env?.copying) out.push({ ...base, state: "running", detail: "Copying" });
    else if (s.env.done) out.push({ ...base, title: env?.copied === "example" ? `Create ${files}` : env?.copied === "main" ? `Copy ${files}` : `Environment files`, state: "done", detail: env?.copied === "main" ? "Copied from the main checkout" : env?.copied === "example" ? "Created: fill in your values" : `${files} ${s.env.files.length > 1 ? "are" : "is"} here` });
    else if (env?.error) out.push({ ...base, action: "Try again", state: "failed", detail: env.error });
    else out.push({ ...base, state: "todo", detail: s.env.from === "main" ? `The main checkout has ${it}, this worktree does not` : `Copied from ${s.env.example}, opened for your values` });
  }
  if (s.dev) {
    const v = runs[s.dev.script];
    const run = scriptRun(v);
    const base = { id: "dev" as const, title: "Start the dev server", action: "Start", command: s.dev.command, script: s.dev.script };
    if (run === "up") out.push({ ...base, state: "done", command: undefined, detail: `Running at ${hostOf(v!.summary.url!)}` });
    else if (run === "running") out.push({ ...base, state: "running", detail: "is starting" });
    else if (run === "failed" && v!.summary.status !== "stopped") out.push({ ...base, action: "Try again", state: "failed", detail: "failed" });
    else out.push({ ...base, state: "todo", detail: "then opens the Live preview" });
  }
  return out.map((x) => (skipped.includes(x.id) && x.state === "todo" ? { ...x, state: "skipped" as const, detail: "Skipped" } : x));
}

/** The button over the steps: "Do all three", "Do both"; none with fewer than two left. */
export function doAllLabel(steps: readonly Step[]): string | undefined {
  const left = steps.filter((s) => s.state === "todo" || s.state === "failed").length;
  return left > 2 ? "Do all three" : left === 2 ? (steps.length > 2 ? "Do the other two" : "Do both") : undefined;
}
