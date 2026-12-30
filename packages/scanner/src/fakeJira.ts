/*
 * The fake Jira Cloud world (Jira spec F0, review A9, A10, A15), behind PERVIDERE_FAKE_NET=1 like the fake
 * Linear (fakeNet.ts). Sites: acme.atlassian.net (the site), moved.atlassian.net (every request →
 * 302), nosite.atlassian.net (404 text/html), inside.atlassian.net (resolves to 10.0.0.7: refused
 * before transport). The fake decodes the Basic header itself and logs only which known token it
 * was and whether the email matched: never the header, the token or the email.
 */

export const FAKE_JIRA_ADDRESSES: Record<string, string[]> = {
  "acme.atlassian.net": ["93.184.216.20"],
  "moved.atlassian.net": ["93.184.216.21"],
  "nosite.atlassian.net": ["93.184.216.22"],
  "inside.atlassian.net": ["10.0.0.7"],
  "api.media.atlassian.com": ["93.184.216.23"],
};

export const FAKE_JIRA_EMAIL = "bart@acme.test";
/**
 * The tokens the fake Jira understands (its own map: Linear's `nope` keeps its meaning there).
 * anon: Jira treats the bad credentials as anonymous (myself 401, the search 200 empty: A10);
 * nobrowse: no "Browse users and groups" permission (users/search 403).
 */
export const FAKE_JIRA_TOKENS: Record<string, string> = {
  jira_tok_test: "test",
  nope: "nope",
  jira_tok_limited: "limited",
  jira_tok_offline: "offline",
  jira_tok_slow: "slow",
  jira_tok_captcha: "captcha",
  jira_tok_anon: "anon",
  jira_tok_nobrowse: "nobrowse",
};

type User = { accountId: string; displayName: string; accountType: string; active: boolean; emailAddress?: string };
const U = (accountId: string, displayName: string, accountType = "atlassian", active = true): User => ({ accountId, displayName, accountType, active });
export const FAKE_JIRA_USERS: User[] = [
  { ...U("acc-bart", "Bart Kowalski"), emailAddress: FAKE_JIRA_EMAIL },
  U("acc-dana", "Dana Kim"),
  U("acc-eve", "Eve Novak"),
  U("acc-bot", "Automation for Jira", "app"),
  U("acc-old", "Former Colleague", "atlassian", false),
];
const [BART, DANA, EVE] = FAKE_JIRA_USERS as [User, User, User];
const ME = BART;
const person = (u: User | undefined) => (u ? { accountId: u.accountId, displayName: u.displayName, accountType: u.accountType, active: u.active } : null);

type Cat = "new" | "indeterminate" | "done";
const CAT_NAME: Record<Cat, string> = { new: "To Do", indeterminate: "In Progress", done: "Done" };
/** Jira's status category ids: 2 To Do, 4 In Progress, 3 Done (1 is "No Category"). */
const CAT_ID: Record<Cat, number> = { new: 2, indeterminate: 4, done: 3 };
type FakeStatus = { id: string; name: string; statusCategory: { id: number; key: Cat; name: string }; scope?: { type: "PROJECT"; project: { id: string } } };
const S = (id: string, name: string, cat: Cat, project?: string): FakeStatus => ({ id, name, statusCategory: { id: CAT_ID[cat], key: cat, name: CAT_NAME[cat] }, ...(project ? { scope: { type: "PROJECT" as const, project: { id: project } } } : {}) });
/**
 * GET /rest/api/3/status: the site's statuses, the custom ones too (In Review, Code Review, QA, Blocked),
 * and a team-managed project's own "In Progress" (another id, the same name and category: J-status merge).
 */
export const FAKE_JIRA_STATUSES: FakeStatus[] = [
  S("10000", "To Do", "new"),
  S("10003", "Selected for Development", "new"),
  S("3", "In Progress", "indeterminate"),
  S("10002", "In Review", "indeterminate"),
  S("10004", "Code Review", "indeterminate"),
  S("10005", "QA", "indeterminate"),
  S("10006", "Blocked", "indeterminate"),
  S("10010", "In Progress", "indeterminate", "10100"),
  S("10011", "To Do", "new", "10100"),
  S("10012", "Done", "done", "10100"),
  S("10001", "Done", "done"),
];
/**
 * The site's projects: Acme Web (company-managed: the site's shared statuses), Mobile (team-managed: its own;
 * Bart once had MOB-7) and a long-named project Bart never worked in (the Project filter must leave it out).
 */
export const FAKE_JIRA_PROJECTS = [
  { id: "10000", key: "ACME", name: "Acme Web", style: "classic" },
  { id: "10100", key: "MOB", name: "Mobile", style: "next-gen" },
  { id: "10200", key: "OPS", name: "Operations and internal tooling for the platform team", style: "classic" },
];
const ACME = { id: "10000", key: "ACME", name: "Acme Web" };
const MOB = { id: "10100", key: "MOB", name: "Mobile" };
/** GET /rest/api/3/project/{id}/statuses: per issue type, the statuses of the project's workflow. */
const projectStatuses = (id: string) => {
  const own = FAKE_JIRA_STATUSES.filter((x) => (id === "10000" ? !x.scope : x.scope?.project.id === id));
  const types = id === "10000" ? ["Bug", "Story", "Task", "Sub-task", "Epic"] : ["Task"];
  return types.map((name, n) => ({ id: String(10000 + n), name, self: `https://acme.atlassian.net/rest/api/3/issuetype/${10000 + n}`, subtask: name === "Sub-task", statuses: own.map((x) => ({ self: `https://acme.atlassian.net/rest/api/3/status/${x.id}`, description: "", iconUrl: "https://acme.atlassian.net/", untranslatedName: x.name, ...x })) }));
};
const status = (name: string, cat: Cat) => {
  const s = FAKE_JIRA_STATUSES.find((x) => x.name === name && x.statusCategory.key === cat && !x.scope)!;
  return { id: s.id, name, statusCategory: { id: CAT_ID[cat], key: cat, name: CAT_NAME[cat] } };
};

const ts = (iso: string) => String(Date.parse(iso));
/** ACME-101's description: every node of spec §3.4, one unknown node and a link to evil.test. */
export const FAKE_JIRA_ADF = {
  type: "doc",
  version: 1,
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
    {
      type: "orderedList",
      attrs: { order: 1 },
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Sign in and wait for the session to time out." }] }] },
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Click any link." }] },
            { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "You land on the home page." }] }] }] },
          ],
        },
      ],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Expected: " },
        { type: "text", text: "back", marks: [{ type: "strong" }] },
        { type: "text", text: " to the page, " },
        { type: "text", text: "quickly", marks: [{ type: "em" }] },
        { type: "text", text: ", keeping " },
        { type: "text", text: "?next=", marks: [{ type: "code" }] },
        { type: "text", text: " " },
        { type: "text", text: "not this", marks: [{ type: "strike" }] },
        { type: "text", text: " " },
        { type: "text", text: "underlined", marks: [{ type: "underline" }, { type: "textColor", attrs: { color: "#ff0000" } }] },
        { type: "hardBreak" },
        { type: "text", text: "Ask " },
        { type: "mention", attrs: { id: "acc-dana", text: "@Dana Kim" } },
        { type: "text", text: " " },
        { type: "emoji", attrs: { shortName: ":smile:", text: "😄" } },
        { type: "text", text: " by " },
        { type: "date", attrs: { timestamp: ts("2026-12-19T00:00:00.000Z") } },
        { type: "text", text: " " },
        { type: "status", attrs: { text: "In review", color: "blue" } },
      ],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "See " },
        { type: "text", text: "the auth doc", marks: [{ type: "link", attrs: { href: "https://acme.atlassian.net/wiki/auth" } }] },
        { type: "text", text: " and " },
        { type: "text", text: "the CDN", marks: [{ type: "link", attrs: { href: "https://evil.test/cdn" } }] },
        { type: "text", text: ". " },
        { type: "inlineCard", attrs: { url: "https://acme.atlassian.net/browse/ACME-90" } },
      ],
    },
    { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "Quoted from support." }] }] },
    { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "redirect(next ?? \"/\");\n```" }] },
    { type: "rule" },
    { type: "panel", attrs: { panelType: "warning" }, content: [{ type: "paragraph", content: [{ type: "text", text: "Affects every tenant." }] }] },
    {
      type: "taskList",
      attrs: { localId: "t" },
      content: [
        { type: "taskItem", attrs: { localId: "a", state: "DONE" }, content: [{ type: "text", text: "Reproduce" }] },
        { type: "taskItem", attrs: { localId: "b", state: "TODO" }, content: [{ type: "text", text: "Fix" }] },
      ],
    },
    {
      type: "table",
      content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Browser" }] }] }, { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Result" }] }] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Chrome" }] }] }, { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "fails | always" }] }] }] },
      ],
    },
    { type: "mediaSingle", attrs: { layout: "center" }, content: [{ type: "media", attrs: { id: "m-1", type: "file", collection: "c", alt: "screenshot.png" } }] },
    { type: "expand", attrs: { title: "Logs" }, content: [{ type: "paragraph", content: [{ type: "text", text: "302 → /" }] }] },
    { type: "blockCard", attrs: { url: "https://acme.atlassian.net/browse/ACME-90" } },
    { type: "decisionList", attrs: { localId: "d" }, content: [{ type: "decisionItem", attrs: { localId: "e", state: "DECIDED" }, content: [{ type: "text", text: "Keep next on refresh" }] }] },
  ],
};

interface FakeIssue {
  key: string;
  summary: string;
  status: ReturnType<typeof status>;
  assignee?: User;
  reporter: User;
  priority?: string;
  issuetype: string;
  updated: string;
  description: unknown;
  parent?: string;
  subtasks?: string[];
  labels?: string[];
  components?: string[];
  duedate?: string;
  /** In the default search (assigned + reported issues); sub-tasks are issues too but sit with Eve. */
  comments?: { author: User; created: string; text: string; body?: unknown }[];
  commentTotal?: number;
  /** Never in a search (an epic on another board): opened only from its children's Parent link. */
  unlisted?: boolean;
  /** Its project; Acme Web when not given. */
  project?: typeof ACME;
  /** Bart was its assignee once (JQL `assignee was currentUser()`); only that search sees it. */
  wasMine?: boolean;
  /** Files on it (ids in FAKE_JIRA_FILES). */
  attachments?: string[];
}
/** The site's attachments: two pictures (screenshot.png is also in ACME-101's text), a video, a recording and a log. */
export const FAKE_JIRA_FILES: Record<string, { filename: string; mimeType: string; size: number }> = {
  "10001": { filename: "screenshot.png", mimeType: "image/png", size: 48211 },
  "10002": { filename: "flow.png", mimeType: "image/png", size: 36120 },
  "10003": { filename: "repro.mp4", mimeType: "video/mp4", size: 262144 },
  "10004": { filename: "call.m4a", mimeType: "audio/mp4", size: 65536 },
  "10005": { filename: "server.log", mimeType: "text/plain", size: 120 },
};
const para = (text: string) => ({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ author: i % 2 ? BART : DANA, created: new Date(Date.parse("2026-11-01T09:00:00.000Z") + i * 3600_000).toISOString().replace("Z", "+0000"), text: `Comment ${i + 1}` }));
export const FAKE_JIRA_ISSUES: FakeIssue[] = [
  {
    key: "ACME-101",
    summary: "Fix login redirect",
    status: status("In Review", "indeterminate"),
    assignee: BART,
    reporter: DANA,
    priority: "High",
    issuetype: "Bug",
    updated: "2026-12-14T10:00:00.000+0100",
    description: FAKE_JIRA_ADF,
    parent: "ACME-90",
    subtasks: ["ACME-102", "ACME-103"],
    attachments: ["10001", "10002", "10003", "10004", "10005"],
    labels: ["auth", "regression"],
    components: ["Web", "Login"],
    duedate: "2026-12-19",
    comments: [
      {
        author: DANA,
        created: "2026-12-13T08:00:00.000+0100",
        text: "I can reproduce it on staging.",
        // a mention of you (Bart): highlighted in the app
        body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "I can reproduce it on staging." }] }, { type: "paragraph", content: [{ type: "mention", attrs: { id: "acc-bart", text: "@Bart Kowalski" } }, { type: "text", text: " can you look before the release?" }] }] },
      },
      { author: BART, created: "2026-12-13T09:00:00.000+0100", text: "Probably the middleware drops next." },
      { author: EVE, created: "2026-12-13T10:00:00.000+0100", text: "Linked a pull request." },
    ],
  },
  { key: "ACME-107", summary: "Cache the session list", status: status("Code Review", "indeterminate"), assignee: BART, reporter: BART, priority: "Medium", issuetype: "Story", updated: "2026-12-14T09:00:00.000+0100", description: para("Keep the list for 30 s."), comments: many(40), commentTotal: 40 },
  { key: "ACME-112", summary: "Empty state for search", status: status("To Do", "new"), assignee: BART, reporter: DANA, issuetype: "Task", updated: "2026-12-13T09:00:00.000+0100", description: null },
  { key: "ACME-115", summary: "Keyboard help sheet", status: status("Selected for Development", "new"), assignee: BART, reporter: BART, priority: "Low", issuetype: "Task", updated: "2026-12-12T09:00:00.000+0100", description: para("List every key.") },
  { key: "ACME-120", summary: "Old login page", status: status("Done", "done"), assignee: BART, reporter: DANA, priority: "Medium", issuetype: "Task", updated: "2026-11-01T09:00:00.000+0100", description: para("Done long ago.") },
  { key: "ACME-130", summary: "Nobody owns this", status: status("To Do", "new"), reporter: DANA, priority: "Low", issuetype: "Task", updated: "2026-12-10T09:00:00.000+0100", description: para("Unassigned.") },
  { key: "ACME-90", summary: "Sign-in rework", status: status("In Progress", "indeterminate"), assignee: DANA, reporter: DANA, priority: "High", issuetype: "Epic", updated: "2026-12-01T09:00:00.000+0100", description: para("Everything about signing in."), subtasks: [], unlisted: true },
  { key: "MOB-7", summary: "Offline sync", status: status("Done", "done"), assignee: DANA, reporter: DANA, issuetype: "Task", updated: "2026-12-05T09:00:00.000+0100", description: null, project: MOB, wasMine: true, unlisted: true },
  { key: "ACME-102", summary: "Keep ?next= on refresh", status: status("To Do", "new"), assignee: EVE, reporter: BART, priority: "Medium", issuetype: "Sub-task", updated: "2026-12-09T09:00:00.000+0100", description: null, parent: "ACME-101" },
  { key: "ACME-103", summary: "Test for an expired cookie", status: status("Done", "done"), assignee: EVE, reporter: BART, priority: "Medium", issuetype: "Sub-task", updated: "2026-12-08T09:00:00.000+0100", description: null, parent: "ACME-101" },
];
const issueByKey = (k: string) => FAKE_JIRA_ISSUES.find((i) => i.key === k);

// ── The JQL the plugin may send (spec §3.3), read strictly ───────────────────────────────────────

type Clause = (i: FakeIssue) => boolean;
const ACCOUNT = /^"([A-Za-z0-9:_-]{1,128})"$/;
function clause(c: string): Clause | undefined {
  const who = (field: "assignee" | "reporter", rest: string): Clause | undefined => {
    if (rest === "= currentUser()") return (i) => i[field]?.accountId === ME.accountId;
    if (field === "assignee" && rest === "is EMPTY") return (i) => !i.assignee;
    const m = /^= (.+)$/.exec(rest);
    const id = m && ACCOUNT.exec(m[1]!)?.[1];
    return id ? (i) => i[field]?.accountId === id : undefined;
  };
  if (c === "assignee was currentUser()") return (i) => i.assignee?.accountId === ME.accountId || !!i.wasMine;
  if (c.startsWith("assignee ")) return who("assignee", c.slice(9));
  if (c.startsWith("reporter ")) return who("reporter", c.slice(9));
  if (c === "statusCategory != Done") return (i) => i.status.statusCategory.key !== "done";
  if (c === 'statusCategory = "To Do"') return (i) => i.status.statusCategory.key === "new";
  if (c === 'statusCategory = "In Progress"') return (i) => i.status.statusCategory.key === "indeterminate";
  if (c === "statusCategory = Done") return (i) => i.status.statusCategory.key === "done";
  // category ids (2 To Do, 4 In Progress, 3 Done) and status ids, as the plugin sends them now
  const cat = /^statusCategory (=|!=) ([234])$/.exec(c);
  if (cat) return (i) => (i.status.statusCategory.id === Number(cat[2])) === (cat[1] === "=");
  const one = /^status = ([0-9]{1,18})$/.exec(c);
  if (one) return (i) => i.status.id === one[1];
  const some = /^status in \(([0-9]{1,18}(?:, [0-9]{1,18})*)\)$/.exec(c);
  if (some) return (i) => some[1]!.split(", ").includes(i.status.id);
  // a custom panel's ask (the plugin's source): status ids and names mixed, several projects, several categories
  const mixed = /^status in \((.+)\)$/.exec(c);
  if (mixed) {
    const want = mixed[1]!.split(", ");
    return (i) => want.some((w) => (w.startsWith('"') ? w.slice(1, -1).toLowerCase() === i.status.name.toLowerCase() : w === i.status.id));
  }
  const projs = /^project in \((.+)\)$/.exec(c);
  if (projs) {
    const want = projs[1]!.split(", ").map((w) => (w.startsWith('"') ? w.slice(1, -1) : w));
    return (i) => want.includes((i.project ?? ACME).id) || want.includes((i.project ?? ACME).key);
  }
  const cats = /^statusCategory in \(([234](?:, [234])*)\)$/.exec(c);
  if (cats) return (i) => cats[1]!.split(", ").includes(String(i.status.statusCategory.id));
  // Jira's text search, about: every word is in the summary or the description, the last one may go on
  const text = /^text ~ "([\p{L}\p{N} ]+)\*"$/u.exec(c);
  if (text) return (i) => text[1]!.split(" ").every((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}`, "iu").test(`${i.summary} ${JSON.stringify(i.description)}`));
  if (c === "updated >= -365d") return () => true;
  // every listed issue is in Acme Web (10000); Mobile (10100) has only MOB-7, which no list shows
  const proj = /^project = ([0-9]{1,18})$/.exec(c);
  if (proj) return (i) => (i.project ?? ACME).id === proj[1];
  return undefined;
}
/** The issues a JQL selects, or Jira's 400 message (an unknown clause, or nothing before ORDER BY: unbounded). */
export function fakeJql(jql: string): { issues: FakeIssue[] } | { error: string } {
  const m = /^(.*) ORDER BY updated DESC$/.exec(jql);
  if (!m) return { error: "Expected ORDER BY updated DESC at the end of the query." };
  if (!m[1]!.trim()) return { error: "Unbounded JQL queries are not allowed here. Please add a search restriction to your query." };
  // a status asked by a name the site doesn't have: Jira refuses the whole search
  const named = /status in \(([^)]*)\)/.exec(m[1]!)?.[1]?.split(", ").filter((w) => w.startsWith('"')).map((w) => w.slice(1, -1)) ?? [];
  const unknown = named.find((n) => !FAKE_JIRA_STATUSES.some((x) => x.name.toLowerCase() === n.toLowerCase()));
  if (unknown) return { error: `The value '${unknown}' does not exist for the field 'status'.` };
  const clauses = m[1]!.split(" AND ").map((c) => [c, clause(c)] as const);
  const bad = clauses.find(([, f]) => !f);
  if (bad) return { error: `Error in the JQL Query: '${bad[0].slice(0, 60)}' isn't understood.` };
  // the projects search (`assignee was …`) also sees the issues kept out of the lists
  const was = clauses.some(([c]) => c === "assignee was currentUser()");
  // a text search sees every issue, sub-tasks and epics too
  const all = clauses.some(([c]) => c.startsWith("text ~ "));
  const sel = FAKE_JIRA_ISSUES.filter((i) => (all ? true : was ? !i.unlisted || i.wasMine : !i.unlisted && (!i.parent || i.parent === "ACME-90"))).filter((i) => clauses.every(([, f]) => f!(i)));
  return { issues: sel.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated)) };
}

const priority = (p: string | undefined) => (p ? { name: p } : null);
const fieldsOf = (i: FakeIssue, want: Set<string>) => {
  const all: Record<string, unknown> = {
    summary: i.summary,
    status: i.status,
    issuetype: { name: i.issuetype },
    priority: priority(i.priority),
    project: i.project ?? ACME,
    assignee: person(i.assignee),
    reporter: person(i.reporter),
    description: i.description,
    labels: i.labels ?? [],
    components: (i.components ?? []).map((name) => ({ name })),
    duedate: i.duedate ?? null,
    // Jira sends the parent's summary, status, priority and issue type with it
    parent: i.parent ? { id: `id-${i.parent}`, key: i.parent, fields: { summary: issueByKey(i.parent)?.summary, status: issueByKey(i.parent)?.status, issuetype: { name: issueByKey(i.parent)?.issuetype } } } : undefined,
    attachment: (i.attachments ?? []).map((id) => ({ id, filename: FAKE_JIRA_FILES[id]!.filename, mimeType: FAKE_JIRA_FILES[id]!.mimeType, size: FAKE_JIRA_FILES[id]!.size, content: `https://acme.atlassian.net/rest/api/3/attachment/content/${id}` })),
    subtasks: (i.subtasks ?? []).map((k) => ({ key: k, fields: { summary: issueByKey(k)!.summary, status: issueByKey(k)!.status } })),
    created: "2026-12-01T09:00:00.000+0100",
    updated: i.updated,
  };
  return Object.fromEntries(Object.entries(all).filter(([k, v]) => want.has(k) && v !== undefined));
};

export interface JiraAnswer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  /** text/html instead of JSON. */
  html?: boolean;
}

/** What acme.atlassian.net answers to a GET from a caller who is `key` (FAKE_JIRA_TOKENS' value or "other"/"none"). */
export function fakeJira(path: string, query: URLSearchParams, key: string, emailOk: boolean): JiraAnswer {
  const unauth = { status: 401, body: { errorMessages: ["Client must be authenticated to access this resource."], errors: {} } };
  if (path === "/rest/api/3/search") return { status: 410, body: { errorMessages: ["The requested API has been removed. Please migrate to the /rest/api/3/search/jql API."] } };
  if (key === "captcha") return { status: 403, body: { errorMessages: ["CAPTCHA_CHALLENGE"] }, headers: { "x-seraph-loginreason": "AUTHENTICATION_DENIED" } };
  if (key === "limited") return { status: 429, body: { errorMessages: ["Rate limit exceeded."] }, headers: { "retry-after": "30", "x-ratelimit-remaining": "0" } };
  const anon = key === "anon" || (key === "test" && !emailOk);
  const authed = (key === "test" || key === "nobrowse") && emailOk;
  if (path === "/rest/api/3/myself") return authed ? { status: 200, body: { accountId: ME.accountId, displayName: ME.displayName, emailAddress: ME.emailAddress, active: true, accountType: "atlassian" } } : unauth;
  if (anon && path === "/rest/api/3/search/jql") return { status: 200, body: { issues: [] } };
  if (!authed) return unauth;
  if (path === "/rest/api/3/users/search") {
    if (key === "nobrowse") return { status: 403, body: { errorMessages: ["You do not have the permission to see the specified users."] } };
    const max = Number(query.get("maxResults") ?? 50);
    return { status: 200, body: FAKE_JIRA_USERS.slice(0, max).map((u) => ({ ...person(u), self: `https://acme.atlassian.net/rest/api/3/user?accountId=${u.accountId}` })) };
  }
  if (path === "/rest/api/3/project/search") return { status: 200, body: { startAt: 0, maxResults: 50, total: FAKE_JIRA_PROJECTS.length, isLast: true, values: FAKE_JIRA_PROJECTS.map((p) => ({ ...p, self: `https://acme.atlassian.net/rest/api/3/project/${p.id}` })) } };
  const ps = /^\/rest\/api\/3\/project\/([^/]+)\/statuses$/.exec(path);
  if (ps) return FAKE_JIRA_PROJECTS.some((p) => p.id === ps[1] || p.key === ps[1]) ? { status: 200, body: projectStatuses(FAKE_JIRA_PROJECTS.find((p) => p.id === ps[1] || p.key === ps[1])!.id) } : { status: 404, body: { errorMessages: ["No project could be found with id '" + ps[1] + "'."] } };
  if (path === "/rest/api/3/status") return { status: 200, body: FAKE_JIRA_STATUSES.map((x) => ({ self: `https://acme.atlassian.net/rest/api/3/status/${x.id}`, description: "", iconUrl: "https://acme.atlassian.net/", untranslatedName: x.name, ...x })) };
  if (path === "/rest/api/3/search/jql") {
    const r = fakeJql(query.get("jql") ?? "");
    if ("error" in r) return { status: 400, body: { errorMessages: [r.error], warningMessages: [] } };
    // the new search returns ids only unless fields are asked for
    const want = new Set((query.get("fields") ?? "").split(",").filter(Boolean));
    const max = Math.min(Number(query.get("maxResults") ?? 50), 5000);
    const page = r.issues.slice(0, max);
    return { status: 200, body: { issues: page.map((i) => ({ id: `id-${i.key}`, key: i.key, ...(want.size ? { fields: fieldsOf(i, want) } : {}) })), ...(r.issues.length > max ? { nextPageToken: "next" } : {}) } };
  }
  const c = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(path);
  if (c) {
    const i = issueByKey(decodeURIComponent(c[1]!));
    if (!i) return { status: 404, body: { errorMessages: ["Issue does not exist or you do not have permission to see it."] } };
    const all = (i.comments ?? []).map((x, n) => ({ id: String(10000 + n), author: person(x.author), created: x.created, updated: x.created, body: x.body ?? para(x.text) }));
    const order = query.get("orderBy");
    const sorted = order === "-created" ? all.slice().reverse() : all;
    const max = Math.min(Number(query.get("maxResults") ?? 50), 100);
    return { status: 200, body: { startAt: 0, maxResults: max, total: i.commentTotal ?? all.length, comments: sorted.slice(0, max) } };
  }
  const m = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(path);
  if (m) {
    const i = issueByKey(decodeURIComponent(m[1]!));
    if (!i) return { status: 404, body: { errorMessages: ["Issue does not exist or you do not have permission to see it."], errors: {} } };
    // comments come from their own request (A9): `comment` in fields is ignored
    const want = new Set((query.get("fields") ?? "").split(",").filter((f) => f && f !== "comment"));
    return { status: 200, body: { id: `id-${i.key}`, key: i.key, self: `https://acme.atlassian.net/rest/api/3/issue/id-${i.key}`, fields: fieldsOf(i, want) } };
  }
  return { status: 404, body: { errorMessages: ["Not found"] } };
}

/** The Basic header, decoded: which token it carries (FAKE_JIRA_TOKENS) and whether the email is Bart's. */
export function readBasic(header: string | undefined): { key: string; emailOk: boolean } {
  if (!header) return { key: "none", emailOk: false };
  const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header);
  if (!m) return { key: "other", emailOk: false };
  const pair = Buffer.from(m[1]!, "base64").toString("utf8");
  const at = pair.indexOf(":");
  if (at < 0) return { key: "other", emailOk: false };
  return { key: FAKE_JIRA_TOKENS[pair.slice(at + 1)] ?? "other", emailOk: pair.slice(0, at) === FAKE_JIRA_EMAIL };
}
