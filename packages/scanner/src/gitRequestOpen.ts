import type { RequestPlan } from "@pervidere/schema";
import { type Answer, err, isAnswer } from "./answer.ts";
import { cachedStatus, unknownHostMessage, gitTools, PROVIDER_NONE } from "./gitApi.ts";
import { repoFor } from "./gitBranch.ts";
import { git, repoOf } from "./git.ts";
import { gitBranchRequests } from "./gitMrs.ts";
import type { GitWriteCtx } from "./gitWrite.ts";
import { hostProjectPath, type HostTool, remoteRepo, run } from "./hostCli.ts";

/*
 * Opening a pull / merge request for the checked-out branch (a flow's "Open PR / MR" step):
 *   POST /api/git/open-request {path, check: true}          → RequestPlan: what would be opened; nothing is written
 *   POST /api/git/open-request {path, title, body?, head, base} → {number, url, existed?}
 * Through the host's CLI with its own login (gh, glab), with the text as a JSON body on its standard
 * input, never as an option. The branch has to be on the remote as it is here: this never pushes.
 */

export const TITLE_MAX = 250;
const BODY_MAX = 60_000;
const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

/** A title from a branch's name: `fix/pay-now` → `Fix: pay now`, `feature` → `Feature`. */
export function titleOfBranch(branch: string): string {
  const [head = "", ...rest] = branch.split("/");
  const words = (s: string) => s.replace(/[-_]+/g, " ").trim();
  const t = rest.length ? `${words(head)}: ${words(rest.join(" "))}` : words(head);
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, TITLE_MAX);
}

interface Where {
  root: string;
  remote: { host: string; path: string };
  tool: HostTool;
  plan: RequestPlan;
}

async function plan(ctx: GitWriteCtx, path: unknown): Promise<Where | Answer> {
  const at = await repoFor(ctx, path, true);
  if (isAnswer(at)) return at;
  const info = await repoOf(at.repo);
  if (!info?.branch) return err(400, "detached", "Not on a branch (detached HEAD): there's nothing to open a request for.");
  if (info.remote?.setting === "none") return err(400, "no_host", PROVIDER_NONE);
  const remote = info.remote ? remoteRepo(info.remote.url) : undefined;
  if (!remote) return err(400, "no_remote", "This repository has no remote to open a request on.");
  const tools = await gitTools(at.root);
  if (!tools.provider) return err(400, "no_host", unknownHostMessage(remote.host));
  const tool: HostTool = tools.provider === "github" ? "gh" : "glab";
  const status = await cachedStatus(tool, remote.host, info.root);
  if (!status.installed) return err(400, "no_host", `${tool} isn't installed: requests are opened through it`);
  if (!status.authed) return err(400, "no_host", status.error ?? `${tool} isn't logged in`);
  const head = info.branch;
  const base = info.defaultBranch;
  if (!base) return err(400, "no_base", "The remote's main branch isn't known here. Run git remote set-head origin --auto once.");
  if (head === base) return err(400, "on_base", `You're on ${base}: a request needs a branch of its own.`);
  const name = info.remote!.name;
  const [here, there] = await Promise.all([git(info.root, ["rev-parse", "HEAD"]), git(info.root, ["rev-parse", "--verify", "--quiet", `refs/remotes/${name}/${head}`]).catch(() => "")]);
  if (!there.trim()) return err(400, "not_pushed", `The branch ${head} isn't on ${name} yet. Push it first.`);
  if (here.trim() !== there.trim()) return err(400, "not_pushed", `The branch ${head} on ${name} isn't the same as here. Push it first.`);
  const subjects = lines(await git(info.root, ["log", "--no-merges", "--format=%s", "--max-count=50", "--end-of-options", `refs/remotes/${name}/${base}..HEAD`, "--"]).catch(() => ""));
  if (!subjects.length) return err(400, "nothing", `The branch ${head} has no commits that ${base} doesn't.`);
  const body = subjects.length === 1 ? (await git(info.root, ["log", "--no-merges", "--format=%b", "--max-count=1", "HEAD", "--"])).trim() : [...subjects].reverse().map((s) => `- ${s}`).join("\n");
  const title = (subjects.length === 1 ? subjects[0]! : titleOfBranch(head)).slice(0, TITLE_MAX);
  // one that is open already is the answer, not a second one
  const open = (await gitBranchRequests(at.root)).requests.find((r) => r.state === "open" && r.headBranch === head);
  return { root: info.root, remote, tool, plan: { provider: tools.provider, head, base, title, body: body.slice(0, BODY_MAX), commits: subjects.length, ...(open ? { open: { number: open.number, ...(open.url ? { url: open.url } : {}) } } : {}) } };
}

export async function gitOpenRequest(ctx: GitWriteCtx, b: Record<string, unknown>): Promise<Answer> {
  const w = await plan(ctx, b.path);
  if (isAnswer(w)) return w;
  if (b.check === true) return { status: 200, body: w.plan as unknown as Record<string, unknown> };
  const { title, body = "", head, base } = b;
  if (typeof title !== "string" || !title.trim() || title.length > TITLE_MAX || /[\r\n\0]/.test(title)) return err(400, "invalid", `title: one line, up to ${TITLE_MAX} characters`);
  if (typeof body !== "string" || body.length > BODY_MAX) return err(400, "invalid", "body is too long");
  // what was agreed to is what is opened
  if (head !== w.plan.head || base !== w.plan.base) return err(409, "changed", `The checked-out branch changed to ${w.plan.head} meanwhile. Nothing was opened.`);
  if (w.plan.open) return { status: 200, body: { ...w.plan.open, existed: true } };
  const post = (endpoint: string, data: unknown) => run(w.tool, ["api", "--hostname", w.remote.host, "-X", "POST", endpoint, "--input", "-", ...(w.tool === "glab" ? ["-H", "Content-Type: application/json"] : [])], w.root, 30_000, JSON.stringify(data), w.remote.host);
  try {
    if (w.tool === "gh") {
      const r = JSON.parse(await post(`repos/${w.remote.path}/pulls`, { title, body, head, base })) as { number: number; html_url?: string };
      return { status: 200, body: { number: r.number, url: r.html_url } };
    }
    const project = hostProjectPath("glab", w.remote.path) ?? w.remote.path;
    const r = JSON.parse(await post(`projects/${encodeURIComponent(project)}/merge_requests`, { title, description: body, source_branch: head, target_branch: base })) as { iid: number; web_url?: string };
    return { status: 200, body: { number: r.iid, url: r.web_url } };
  } catch (e) {
    return err(502, "host_failed", e instanceof SyntaxError ? `${w.tool} answered something unexpected` : `${w.tool}: ${(e as Error).message}`);
  }
}
