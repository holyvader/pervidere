import { FAKE_JIRA_ADDRESSES, FAKE_JIRA_FILES, fakeJira, readBasic } from "./fakeJira.ts";
import { byRange, fakePng } from "./fakeMedia.ts";
import type { NetDeps, TransportRequest, TransportResponse } from "./pluginNet.ts";

/*
 * PERVIDERE_FAKE_NET=1 (exactly "1", like fakeAgentOn): both servers give `pluginFetch` this world
 * instead of DNS and sockets (spec F0.2). Nothing leaves the machine. Public hosts "resolve" to
 * 93.184.216.x but no socket is ever opened; the hostile ones resolve to private addresses and
 * must be refused before `transport` is called. Every request that reaches a host is logged
 * (GET /api/plugins/fake-net/log), the secret never: only whether Linear's key matched, or which
 * Jira token and whether its email matched (fakeJira.ts).
 */

export const fakeNetOn = (env: Record<string, string | undefined> = process.env) => env.PERVIDERE_FAKE_NET === "1";

export const FAKE_ADDRESSES: Record<string, string[]> = {
  "api.linear.app": ["93.184.216.10"],
  "uploads.linear.app": ["93.184.216.16"],
  "echo.test": ["93.184.216.11"],
  "hop.test": ["93.184.216.12"],
  "big.test": ["93.184.216.13"],
  "slow.test": ["93.184.216.14"],
  "rebind.test": ["127.0.0.1"],
  "private.test": ["10.0.0.5", "93.184.216.15"],
  "v6.test": ["::ffff:127.0.0.1"],
  "evil.test": ["93.184.216.66"],
  ...FAKE_JIRA_ADDRESSES,
};

export interface FakeLogEntry {
  host: string;
  method: string;
  path: string;
  headers: string[];
  userAgent?: string;
  /** Linear: which known key Authorization was (FAKE_LINEAR_KEYS' values), "other" or "none". */
  key?: string;
  /** Linear: which query (issues / issue) and its variables. */
  query?: string;
  variables?: unknown;
  /** Jira: whether the Basic header's email was the fake user's (never the email itself). */
  emailOk?: boolean;
  /** Jira: the search's JQL. */
  jql?: string;
  /** A file's Range header, if any. */
  range?: string;
}

/**
 * The keys the fake Linear understands (the harness's switches): a working one, a rate-limited one,
 * a refused one, one whose connection fails (offline) and one Linear never answers (slow).
 */
export const FAKE_LINEAR_KEYS: Record<string, string> = { lin_api_test: "test", lin_api_limited: "limited", nope: "nope", lin_api_offline: "offline", lin_api_slow: "slow" };

// ── The fake Linear workspace ────────────────────────────────────────────────────────────────────

type State = { name: string; type: string };
const ST: Record<string, State> = { started: { name: "In Progress", type: "started" }, unstarted: { name: "Todo", type: "unstarted" }, backlog: { name: "Backlog", type: "backlog" }, completed: { name: "Done", type: "completed" }, canceled: { name: "Canceled", type: "canceled" } };
const USERS = [
  { id: "u-bart", name: "Bart Kowalski", displayName: "bart" },
  { id: "u-dana", name: "Dana Kim", displayName: "dana" },
  { id: "u-eve", name: "Eve Novak", displayName: "eve" },
];
const VIEWER = USERS[0]!;
interface FakeIssue {
  identifier: string;
  title: string;
  state: State;
  assignee?: (typeof USERS)[number];
  creator: (typeof USERS)[number];
  priority: number;
  priorityLabel: string;
  description: string;
  branchName: string;
  updatedAt: string;
}
const DESC_101 = `[@Bart Kowalski](https://linear.app/acme/profiles/bart) can you take this? @dana saw it on staging, \`@eve\` is code.\n\n## Steps\n\n1. Sign in and wait for the session to time out.\n2. Click any link: you land on the home page, not where you were.\n\nExpected: back to the page you came from (\`?next=\` is kept).\n\n![screenshot](https://uploads.linear.app/fake/shot.png)\n\nSee [the auth doc](https://linear.app/acme/doc/auth) and [the CDN](https://evil.test/cdn).\n\n<b>raw html stays text</b>\n`;
export const FAKE_ISSUES: FakeIssue[] = [
  { identifier: "ENG-101", title: "Fix login redirect", state: ST.started!, assignee: USERS[0], creator: USERS[1]!, priority: 2, priorityLabel: "High", description: DESC_101, branchName: "bartek/eng-101-fix-login-redirect", updatedAt: "2026-12-14T10:00:00.000Z" },
  { identifier: "ENG-107", title: "Cache the session list", state: ST.started!, assignee: USERS[0], creator: USERS[0]!, priority: 3, priorityLabel: "Medium", description: "Keep the list for 30 s.", branchName: "bartek/eng-107-cache-the-session-list", updatedAt: "2026-12-14T09:00:00.000Z" },
  { identifier: "ENG-112", title: "Empty state for search", state: ST.unstarted!, assignee: USERS[0], creator: USERS[1]!, priority: 0, priorityLabel: "No priority", description: "", branchName: "bartek/eng-112-empty-state-for-search", updatedAt: "2026-12-13T09:00:00.000Z" },
  { identifier: "ENG-115", title: "Keyboard help sheet", state: ST.unstarted!, assignee: USERS[0], creator: USERS[0]!, priority: 4, priorityLabel: "Low", description: "List every key.", branchName: "bartek/eng-115-keyboard-help-sheet", updatedAt: "2026-12-12T09:00:00.000Z" },
  { identifier: "ENG-090", title: "Old login page", state: ST.completed!, assignee: USERS[0], creator: USERS[1]!, priority: 3, priorityLabel: "Medium", description: "Done long ago.", branchName: "bartek/eng-90-old-login-page", updatedAt: "2026-11-01T09:00:00.000Z" },
  { identifier: "ENG-130", title: "Nobody owns this", state: ST.backlog!, creator: USERS[1]!, priority: 0, priorityLabel: "No priority", description: "Unassigned.", branchName: "eng-130-nobody-owns-this", updatedAt: "2026-12-10T09:00:00.000Z" },
];

type Cmp = { eq?: unknown; in?: unknown[]; nin?: unknown[] };
const cmp = (v: unknown, c: Cmp | undefined) => !c || ((c.eq === undefined || c.eq === v) && (!c.in || c.in.includes(v)) && (!c.nin || !c.nin.includes(v)));
/** The subset of Linear's IssueFilter the plugin sends: assignee / creator (isMe, null, id) and state.type (eq, in, nin). */
function matches(i: FakeIssue, f: Record<string, unknown> | undefined): boolean {
  if (!f) return true;
  const person = (who: (typeof USERS)[number] | undefined, c: unknown) => {
    if (!c || typeof c !== "object") return true;
    const p = c as { isMe?: Cmp; null?: boolean; id?: Cmp };
    if (p.null === true && who) return false;
    if (p.isMe && !cmp(who?.id === VIEWER.id, p.isMe)) return false;
    if (p.id && !cmp(who?.id, p.id)) return false;
    return true;
  };
  const st = (f.state as { type?: Cmp } | undefined)?.type;
  // a custom panel's ask (the plugin's source): statuses by name, teams by key
  const stName = (f.state as { name?: Cmp } | undefined)?.name;
  const teams = (f.team as { key?: { in?: string[] } } | undefined)?.key?.in;
  if (stName && !cmp(i.state.name, stName)) return false;
  if (teams && !teams.includes(i.identifier.split("-")[0]!)) return false;
  // a search by number (`ENG-101`, or `101` in any team)
  const n = (f.number as { eq?: number } | undefined)?.eq;
  const team = (f.team as { key?: { eq?: string } } | undefined)?.key?.eq;
  if (n !== undefined && i.identifier.split("-")[1] !== String(n)) return false;
  if (team !== undefined && i.identifier.split("-")[0] !== team) return false;
  return person(i.assignee, f.assignee) && person(i.creator, f.creator) && cmp(i.state.type, st);
}
const node = (i: FakeIssue) => ({ id: `id-${i.identifier}`, identifier: i.identifier, title: i.title, url: `https://linear.app/acme/issue/${i.identifier}/${i.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, branchName: i.branchName, priority: i.priority, description: i.description, state: i.state, team: { key: "ENG", name: "Engineering" }, updatedAt: i.updatedAt, priorityLabel: i.priorityLabel, project: i.identifier === "ENG-101" ? { name: "Web app" } : null, assignee: i.assignee ? { name: i.assignee.name, isMe: i.assignee.id === VIEWER.id } : null, creator: { name: i.creator.name, isMe: i.creator.id === VIEWER.id } });

function detail(id: string) {
  const i = FAKE_ISSUES.find((x) => x.identifier === id || `id-${x.identifier}` === id);
  if (!i) return { data: { issue: null }, errors: [{ message: "Entity not found: Issue", extensions: { code: "INVALID_INPUT" } }] };
  const n = node(i);
  return {
    data: {
      viewer: { id: VIEWER.id, name: VIEWER.name, displayName: VIEWER.displayName, url: `https://linear.app/acme/profiles/${VIEWER.displayName}` },
      issue: {
        ...n,
        priorityLabel: i.priorityLabel,
        estimate: i.identifier === "ENG-101" ? 3 : null,
        dueDate: i.identifier === "ENG-101" ? "2026-12-19" : null,
        createdAt: "2026-12-01T09:00:00.000Z",
        team: { key: "ENG", name: "Engineering" },
        assignee: i.assignee ? { name: i.assignee.name } : null,
        creator: { name: i.creator.name },
        labels: { nodes: i.identifier === "ENG-101" ? [{ name: "Bug" }, { name: "Auth" }] : [] },
        project: i.identifier === "ENG-101" ? { name: "Web app" } : null,
        cycle: i.identifier === "ENG-101" ? { number: 42, name: null } : null,
        parent: null,
        children: { nodes: i.identifier === "ENG-101" ? [{ identifier: "ENG-120", title: "Keep ?next= on refresh", state: ST.unstarted }, { identifier: "ENG-121", title: "Test for expired cookie", state: ST.completed }] : [] },
        comments: {
          nodes:
            i.identifier === "ENG-101"
              ? [
                  { body: "I can reproduce it on **staging**.\n\n@bart can you look before the release?", createdAt: "2026-12-13T08:00:00.000Z", user: { name: "Dana Kim" }, botActor: null },
                  { body: "Probably the middleware drops `next`.", createdAt: "2026-12-13T09:00:00.000Z", user: { name: "Bart Kowalski" }, botActor: null },
                  { body: "Linked a pull request.", createdAt: "2026-12-13T10:00:00.000Z", user: null, botActor: { name: "GitHub" } },
                ]
              : [],
          pageInfo: { hasNextPage: false },
        },
      },
    },
  };
}

function linear(body: string | undefined): { entry: Pick<FakeLogEntry, "query" | "variables">; answer: unknown } {
  let q: { query?: string; variables?: Record<string, unknown> } = {};
  try {
    q = JSON.parse(body ?? "{}");
  } catch {
    /* answered below */
  }
  const text = q.query ?? "";
  const vars = q.variables ?? {};
  if (/\bissue\s*\(/.test(text)) return { entry: { query: "issue", variables: vars }, answer: detail(String(vars.id ?? "")) };
  if (/\bworkflowStates\s*\(/.test(text)) return { entry: { query: "names", variables: vars }, answer: { data: { workflowStates: { nodes: Object.values(ST).map((x) => ({ name: x.name })) }, teams: { nodes: [{ key: "ENG" }] } } } };
  if (/\bsearchIssues\s*\(/.test(text)) {
    const words = String(vars.term ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const nodes = FAKE_ISSUES.filter((i) => words.every((w) => `${i.title} ${i.description}`.toLowerCase().includes(w))).map(node);
    return { entry: { query: "search", variables: vars }, answer: { data: { searchIssues: { nodes, pageInfo: { hasNextPage: false } } } } };
  }
  const filter = vars.filter as Record<string, unknown> | undefined;
  const nodes = FAKE_ISSUES.filter((i) => matches(i, filter)).map(node);
  const data: Record<string, unknown> = { viewer: { id: VIEWER.id, name: VIEWER.name }, issues: { nodes, pageInfo: { hasNextPage: false } } };
  if (vars.people === true) Object.assign(data, { users: { nodes: USERS }, organization: { urlKey: "acme" }, teams: { nodes: [{ key: "ENG" }] } });
  return { entry: { query: "issues", variables: vars }, answer: { data } };
}

// ── The transport ────────────────────────────────────────────────────────────────────────────────

const enc = new TextEncoder();
async function* once(text: string) {
  yield enc.encode(text);
}
const reply = (status: number, headers: Record<string, string>, text: string): TransportResponse => ({ status, headers, body: once(text), cancel: () => {} });
const json = (status: number, v: unknown, extra: Record<string, string> = {}) => reply(status, { "content-type": "application/json; charset=utf-8", "set-cookie": "session=fake", ...extra }, JSON.stringify(v));

/** A fake file's bytes, made once: pictures in two colours, the rest a run of bytes of their size. */
const fileBytes = new Map<string, Uint8Array>();
function fakeFileBytes(id: string): Uint8Array {
  let b = fileBytes.get(id);
  if (!b) {
    const f = FAKE_JIRA_FILES[id]!;
    b = f.mimeType === "image/png" ? fakePng(480, 270, id === "10001" ? [91, 141, 239] : [231, 120, 170]) : f.mimeType === "text/plain" ? new TextEncoder().encode("x".repeat(f.size)) : new Uint8Array(f.size).fill(7);
    fileBytes.set(id, b);
  }
  return b;
}

/** A fake world: `resolve` and `transport` for pluginFetch, its request log and the bytes `big.test` handed out. */
export function fakeNet() {
  const log: FakeLogEntry[] = [];
  const stats = { pulled: 0 };
  const deps: NetDeps = {
    resolve: async (host) => FAKE_ADDRESSES[host] ?? [],
    transport: async (req: TransportRequest) => {
      const { host } = req;
      const entry: FakeLogEntry = { host, method: req.method, path: req.url.pathname + req.url.search, headers: Object.keys(req.headers).sort(), userAgent: req.headers["user-agent"] };
      log.push(entry);
      // Linear's uploads (pictures in issue text): the API key, as for the API
      if (host === "uploads.linear.app") {
        const key = req.headers.authorization;
        entry.key = FAKE_LINEAR_KEYS[key ?? ""] ?? (key ? "other" : "none");
        if (entry.key !== "test") return reply(401, { "content-type": "text/plain" }, "Unauthorized");
        if (req.url.pathname !== "/fake/shot.png") return reply(404, { "content-type": "text/plain" }, "Not found");
        const r = byRange(fakePng(480, 270, [120, 200, 140]), "image/png", req.headers.range);
        return { status: r.status, headers: r.headers, body: (async function* () { yield r.body; })(), cancel: () => {} };
      }
      if (host === "api.linear.app") {
        const key = req.headers.authorization;
        entry.key = FAKE_LINEAR_KEYS[key ?? ""] ?? (key ? "other" : "none");
        // offline: the connection fails (→ "network"); slow: Linear never answers (→ "timeout" when the proxy gives up)
        if (entry.key === "offline") throw new Error("connect ECONNREFUSED 93.184.216.10:443");
        if (entry.key === "slow")
          return new Promise<TransportResponse>((_, fail) => {
            req.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true });
          });
        if (req.method !== "POST" || req.url.pathname !== "/graphql") return json(404, { errors: [{ message: "Not found" }] });
        const r = linear(req.body);
        entry.query = r.entry.query;
        entry.variables = r.entry.variables;
        if (entry.key === "limited") return json(429, { errors: [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }] }, { "retry-after": "30", "x-ratelimit-requests-remaining": "0" });
        if (entry.key !== "test") return json(entry.key === "nope" ? 400 : 200, { errors: [{ message: "Authentication required, not authenticated", extensions: { code: "AUTHENTICATION_ERROR" } }] });
        return json(200, r.answer, { "x-complexity": "120", "x-ratelimit-requests-remaining": "2499" });
      }
      // Jira's media service: the signed link alone, never the site's token
      if (host === "api.media.atlassian.com") {
        entry.range = req.headers.range;
        const m = /^\/file\/([0-9]+)\/binary$/.exec(req.url.pathname);
        const f = m ? FAKE_JIRA_FILES[m[1]!] : undefined;
        if (req.headers.authorization) return json(400, { error: "unexpected authorization" });
        if (req.url.searchParams.get("token") !== "signed") return json(401, { error: "token required" });
        if (!f) return json(404, { error: "not found" });
        const r = byRange(fakeFileBytes(m![1]!), f.mimeType, req.headers.range);
        return { status: r.status, headers: r.headers, body: (async function* () { yield r.body; })(), cancel: () => {} };
      }
      if (host.endsWith(".atlassian.net")) {
        const b = readBasic(req.headers.authorization);
        entry.key = b.key;
        entry.emailOk = b.emailOk;
        if (req.url.pathname === "/rest/api/3/search/jql") entry.jql = req.url.searchParams.get("jql") ?? "";
        if (host === "moved.atlassian.net") return reply(302, { location: "https://acme.atlassian.net/", "content-type": "text/html" }, "");
        if (host !== "acme.atlassian.net") return reply(404, { "content-type": "text/html; charset=utf-8" }, "<html><body>Site not found</body></html>");
        if (b.key === "offline") throw new Error("connect ECONNREFUSED 93.184.216.20:443");
        if (b.key === "slow")
          return new Promise<TransportResponse>((_, fail) => {
            req.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true });
          });
        if (req.method !== "GET") return json(405, { errorMessages: ["Method not allowed"] });
        // an attachment's bytes: by default a redirect to Jira's media service; ?redirect=false sends them itself
        const file = /^\/rest\/api\/3\/attachment\/content\/([0-9]+)$/.exec(req.url.pathname);
        if (file) {
          entry.range = req.headers.range;
          if (!((b.key === "test" || b.key === "nobrowse") && b.emailOk)) return json(401, { errorMessages: ["Client must be authenticated to access this resource."] });
          const f = FAKE_JIRA_FILES[file[1]!];
          if (!f) return json(404, { errorMessages: ["The attachment doesn't exist"] });
          // like the real site: without ?redirect=false, and for the video always, a 303 to the media service's signed link
          if (req.url.searchParams.get("redirect") !== "false" || file[1] === "10003") return reply(303, { location: `https://api.media.atlassian.com/file/${file[1]}/binary?token=signed&client=fake`, "content-type": "text/plain" }, "");
          // flow.png comes unlabelled (application/octet-stream): the app tells it by its bytes
          const r = byRange(fakeFileBytes(file[1]!), file[1] === "10002" ? "application/octet-stream" : f.mimeType, req.headers.range);
          return { status: r.status, headers: r.headers, body: (async function* () { yield r.body; })(), cancel: () => {} };
        }
        const a = fakeJira(req.url.pathname, req.url.searchParams, b.key, b.emailOk);
        return json(a.status, a.body, a.headers ?? {});
      }
      if (host === "echo.test") return json(200, { method: req.method, path: entry.path, headers: req.headers, body: req.body ?? null });
      if (host === "hop.test") {
        const to = req.url.pathname === "/to-evil" ? "https://evil.test/x" : req.url.pathname === "/to-echo" ? "https://echo.test/x" : "https://hop.test/loop";
        return reply(302, { location: to, "content-type": "text/plain" }, "");
      }
      if (host === "big.test") {
        const chunk = new Uint8Array(64 * 1024).fill(97);
        let stop = false;
        async function* gen() {
          for (let sent = 0; sent < 3 * 1024 * 1024 && !stop; sent += chunk.length) {
            stats.pulled += chunk.length;
            yield chunk;
          }
        }
        return { status: 200, headers: { "content-type": "text/plain", ...(req.url.pathname === "/gzip" ? { "content-encoding": "gzip" } : {}) }, body: gen(), cancel: () => void (stop = true) };
      }
      if (host === "slow.test")
        return new Promise<TransportResponse>((_, fail) => {
          req.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true });
        });
      return reply(200, { "content-type": "text/plain" }, "reached");
    },
  };
  return { deps, log, stats };
}
