// Jira Cloud for Pervidere (host API v5). Lists issues in a side view with filters and a search, opens one
// in a ticket tab, and creates a branch or starts an assistant thread from it. The site, the email and the
// API token are typed in the app's own dialog; this code never sees the email or the token: requests
// name the secret ("api-token") and the app's server adds the Basic header, only for the saved site.
// Read only: every request is a GET. Calm: one round per user action (start, Refresh, a filter pick,
// a search, opening a ticket); no polling, no retry.

const VIEW = "issues";
const SECRET = "api-token";
const LIST_FIELDS = "summary,status,issuetype,priority,project,assignee,reporter";
const ISSUE_FIELDS = "summary,description,status,assignee,reporter,priority,labels,components,duedate,issuetype,project,parent,subtasks,created,updated,attachment";
/** Jira's three status categories, in the list's order (A13, J7, J11), with their ids (JQL takes the id: any site language). */
const CATS = {
  indeterminate: { name: "In Progress", icon: "issues", tone: "warning", id: 4 },
  new: { name: "To Do", icon: "circle", tone: "default", id: 2 },
  done: { name: "Done", icon: "check", tone: "success", id: 3 },
};
const ORDER = ["indeterminate", "new", "done"];
const DEFAULTS = { project: "any", assignee: "me", author: "anyone", status: "open" };
/** The fixed status choices; the statuses follow: the chosen project's under their category, else each project's under its name. */
const STATUS = [
  ["open", "Open"],
  ["new", "All To Do"],
  ["indeterminate", "All In Progress"],
  ["done", "All Done"],
  ["any", "Any status"],
];
/** The host's cap on a filter's options (VIEW_LIMITS.filterOptions). */
const MAX_OPTIONS = 60;
/** A status id, before it goes into JQL (no injection from saved values or a site's answer). */
const STATUS_ID_RE = /^[0-9]{1,18}$/;
/** A project id, the same rule (JQL, a REST path). */
const PROJECT_ID_RE = /^[0-9]{1,18}$/;
/** With no project chosen, the Status filter lists the statuses of this many projects (theirs on the loaded issues first). */
const STATUS_PROJECTS = 6;
/** The host's cap on an option group's name (VIEW_LIMITS.optionGroup). */
const MAX_GROUP = 24;
/** An issue key, before it goes into a row id, a REST path, a /browse/ URL or a branch name (A11). */
const KEY_RE = /^[A-Z][A-Z0-9_]+-[1-9][0-9]*$/;
/** An accountId, before it goes into JQL (no injection from saved filter values). */
const ACCOUNT_RE = /^[A-Za-z0-9:_-]{1,128}$/;

let values = { ...DEFAULTS };
let people = [];
let peopleKnown = false;
/** Projects to filter by: `{ id, key, name }` of the issues assigned to you (MINE_JQL), plus the chosen one. */
let projects = [];
/** The projects of the issues last loaded, in list order: their statuses come first. */
let issueProjects = [];
/** Statuses seen on loaded issues, per project id (`{ id, name, cat }`): the choices when Jira refuses a project's list. */
const seenStatuses = new Map();
let statusesKnown = false;
let me = null;
let site = null;
/** key → what we know of the issue: summary, url, description (Markdown, once opened). */
const known = new Map();
let running = false;
let queued = null;
/**
 * `site|project id` → the project's statuses (GET /rest/api/3/project/{id}/statuses) and when: a key change
 * or a return to the same site reuses them (the app allows 60 requests a minute); the Refresh command, or
 * ten minutes, asks again. `list: null`: Jira refused, the statuses seen on its issues stand in.
 */
const statusCache = new Map();
const STATUS_TTL = 10 * 60_000;
/** site → your projects (MINE_JQL) and its people (users/search) and when, reused the same way. */
const projectCache = new Map();
const peopleCache = new Map();
/** site → the keys of every project you can see (project/search) and when: whose numbers the chat links. */
const keysCache = new Map();
let last = { rows: [] };
/** What the search box holds; "" shows the list. */
let query = "";
/** The list as last shown: clearing the search brings it back without a request. */
let listState = null;

/** The saved site, as the app says now. Another site (Replace…, Forget) drops what the old one taught us: its people, me, issues. */
async function readSite() {
  const next = await pervidere.secrets.host(SECRET);
  if (next !== site) {
    people = [];
    peopleKnown = false;
    projects = [];
    issueProjects = [];
    seenStatuses.clear();
    statusesKnown = false;
    me = null;
    known.clear();
    last = { rows: [] };
    listState = null;
  }
  site = next;
  return site;
}

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const catOf = (status) => {
  const k = status && status.statusCategory && status.statusCategory.key;
  return CATS[k] ? k : "new";
};
const look = (status) => CATS[catOf(status)];
const browse = (key, at = site) => `https://${at}/browse/${key}`;

// ── JQL (spec §3.3) ──────────────────────────────────────────────────────────────────────────────

/** The JQL for the chosen options, and whether it had no clause (then it is bounded to the last year). */
function jqlOf(v) {
  const c = [];
  const pid = projectOf(v.project);
  if (pid) c.push(`project = ${pid}`);
  const person = (x) => (typeof x === "string" && x.startsWith("u:") && ACCOUNT_RE.test(x.slice(2)) ? `"${x.slice(2)}"` : null);
  if (v.assignee === "me") c.push("assignee = currentUser()");
  else if (v.assignee === "unassigned") c.push("assignee is EMPTY");
  else if (person(v.assignee)) c.push(`assignee = ${person(v.assignee)}`);
  if (v.author === "me") c.push("reporter = currentUser()");
  else if (person(v.author)) c.push(`reporter = ${person(v.author)}`);
  if (v.status === "open") c.push(`statusCategory != ${CATS.done.id}`);
  else if (CATS[v.status]) c.push(`statusCategory = ${CATS[v.status].id}`);
  else if (typeof v.status === "string" && v.status.startsWith("s:")) {
    // a picked status: every id merged under its name in the project, or the saved id alone
    const s = pid ? mergedOf(statusesOf(pid)).find((x) => "s:" + x.id === v.status) : undefined;
    const ids = s ? s.ids : STATUS_ID_RE.test(v.status.slice(2)) ? [v.status.slice(2)] : [];
    if (ids.length === 1) c.push(`status = ${ids[0]}`);
    else if (ids.length) c.push(`status in (${ids.join(", ")})`);
  }
  const bounded = !c.length;
  // an unbounded JQL (nothing before ORDER BY) is refused by Jira with a 400
  if (bounded) c.push("updated >= -365d");
  return { jql: `${c.join(" AND ")} ORDER BY updated DESC`, bounded };
}
/**
 * Your projects: those of the issues assigned to you now or before, updated in the last year (Jira has no
 * "my projects" call; project/search lists every project you may browse). 100 issues, the project field only.
 */
const MINE_JQL = "assignee was currentUser() AND updated >= -365d ORDER BY updated DESC";
const minePath = () => `/rest/api/3/search/jql?jql=${encodeURIComponent(MINE_JQL)}&maxResults=100&fields=project`;
const searchPath = (jql) => `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=50&fields=${LIST_FIELDS}`;

/** Highest/High/Blocker/Critical → danger, Medium → warning, Low/Lowest/Trivial → muted, others → default. */
const priorityTone = (name) => (/highest|blocker|critical|urgent|high/i.test(name) ? "danger" : /medium|major|normal/i.test(name) ? "warning" : /low|minor|trivial/i.test(name) ? "muted" : "default");

/** `p:<id>` → the project id, if safe. */
const projectOf = (x) => (typeof x === "string" && x.startsWith("p:") && PROJECT_ID_RE.test(x.slice(2)) ? x.slice(2) : null);

/** The filter strip; `v`: the choices the options follow (the Status options follow the project). */
function filters(v = values) {
  const ppl = people.map((p) => ({ id: "u:" + p.accountId, label: p.displayName, group: "People" }));
  return [
    // no project known yet (the first round failed): no Project filter (the host wants two options)
    ...(projects.length ? [{ id: "project", label: "Project", value: v.project, default: DEFAULTS.project, options: [{ id: "any", label: "Any project" }, ...projects.slice(0, MAX_OPTIONS - 1).map((p) => ({ id: "p:" + p.id, label: cut(p.name, 80), group: "Projects" }))] }] : []),
    { id: "assignee", label: "Assignee", value: v.assignee, default: DEFAULTS.assignee, options: [{ id: "me", label: "Me" }, { id: "unassigned", label: "Unassigned" }, { id: "anyone", label: "Anyone" }, ...ppl] },
    { id: "author", label: "Author", value: v.author, default: DEFAULTS.author, options: [{ id: "me", label: "Me" }, { id: "anyone", label: "Anyone" }, ...ppl] },
    { id: "status", label: "Status", value: v.status, default: DEFAULTS.status, options: statusOptions(v.project) },
  ];
}

const CAT_RANK = { new: 0, indeterminate: 1, done: 2 };
/** A status from Jira (a project's list, an issue): `{ id, name, cat }`, or null when it isn't usable. */
function normStatus(st) {
  if (!isObj(st) || typeof st.name !== "string" || !st.name.trim() || st.name.length > 80) return null;
  const id = typeof st.id === "number" ? String(st.id) : st.id;
  if (typeof id !== "string" || !STATUS_ID_RE.test(id)) return null;
  // "No Category" (undefined) reads as To Do, as in the list (A13)
  return { id, name: st.name.trim(), cat: catOf(st) };
}
/** A project's statuses: Jira's list (when it answered) and those seen on its issues. */
const statusesOf = (pid) => [...((statusCache.get(`${site}|${pid}`) || {}).list || []), ...(seenStatuses.get(pid) || [])];
/**
 * Statuses with the same name in the same category are one choice (one per workflow): its id is the
 * lowest id (sorted as numbers, so a saved pick survives), its JQL every id. To Do, In Progress, Done order.
 */
function mergedOf(list) {
  const by = new Map();
  for (const st of list) {
    const k = `${st.cat}|${st.name.toLowerCase()}`;
    const s = by.get(k) || { name: st.name, cat: st.cat, ids: [] };
    if (!s.ids.includes(st.id)) s.ids.push(st.id);
    by.set(k, s);
  }
  return [...by.values()]
    .map((s) => {
      s.ids.sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
      return { ...s, id: s.ids[0], ids: s.ids.slice(0, 20) };
    })
    .sort((a, b) => CAT_RANK[a.cat] - CAT_RANK[b.cat] || a.name.localeCompare(b.name));
}
/** The projects whose statuses the Status filter lists with no project chosen: those on the loaded issues first, then by name. */
function statusProjects() {
  const first = issueProjects.map((id) => projects.find((p) => p.id === id)).filter(Boolean);
  return [...first, ...projects.filter((p) => !issueProjects.includes(p.id))].slice(0, STATUS_PROJECTS);
}

/**
 * The Status filter's options: Open, the three categories and Any status, then, with a project chosen,
 * its statuses under their category (To Do, In Progress, Done); with none, each project's statuses under
 * the project's name (`ps:<project>:<status>`: picking one picks the project too). Capped at the host's 60.
 */
function statusOptions(project) {
  const fixed = STATUS.map(([id, label]) => ({ id, label }));
  const room = MAX_OPTIONS - fixed.length;
  const pid = projectOf(project);
  if (pid) {
    const own = mergedOf(statusesOf(pid)).slice(0, room);
    return [...fixed, ...own.map((s) => ({ id: "s:" + s.id, label: s.name, group: CATS[s.cat].name }))];
  }
  const out = [];
  for (const p of statusProjects()) for (const s of mergedOf(statusesOf(p.id))) if (out.length < room) out.push({ id: `ps:${p.id}:${s.id}`, label: s.name, group: cut(p.name, MAX_GROUP) });
  return [...fixed, ...out];
}

/**
 * Projects to filter by: yours (`listed`, from MINE_JQL), and the chosen project so the chip keeps its name.
 * Projects on the loaded issues stand in only when your projects are unknown (the search was refused).
 * A full refresh rebuilds.
 */
function mergeProjects(listed, issues, fresh) {
  const chosen = projectOf(values.project);
  const by = new Map(fresh ? [] : projects.filter((p) => !listed || p.id === chosen).map((p) => [p.id, p]));
  const add = (p) => {
    if (!isObj(p) || typeof p.name !== "string" || !p.name.trim()) return;
    const id = typeof p.id === "number" ? String(p.id) : p.id;
    if (typeof id === "string" && PROJECT_ID_RE.test(id)) by.set(id, { id, key: typeof p.key === "string" ? p.key : "", name: p.name.trim() });
  };
  for (const p of listed || []) add(p);
  for (const i of issues || []) {
    const p = i.fields && i.fields.project;
    if (!listed || (p && String(p.id) === chosen)) add(p);
  }
  projects = [...by.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100);
  issueProjects = [...new Set((issues || []).map((i) => i.fields && i.fields.project && String(i.fields.project.id)).filter((id) => id && PROJECT_ID_RE.test(id)))];
  if (fresh) seenStatuses.clear();
  for (const i of issues || []) {
    const pid = i.fields && i.fields.project && String(i.fields.project.id);
    const st = normStatus(i.fields && i.fields.status);
    if (!pid || !PROJECT_ID_RE.test(pid) || !st) continue;
    const list = seenStatuses.get(pid) || [];
    if (!list.some((x) => x.id === st.id)) list.push(st);
    seenStatuses.set(pid, list);
  }
}
const atDefaults = () => Object.keys(DEFAULTS).every((k) => values[k] === DEFAULTS[k]);
/**
 * Saved or picked choices that aren't offered fall back to the defaults: a person is kept until people are
 * known, a status until the statuses are, if the id is safe (a status gone from the site falls back then).
 */
function clean(v) {
  const out = { ...DEFAULTS };
  const chosen = projectOf(isObj(v) ? v.project : null);
  const pending = (x) =>
    (!peopleKnown && x.startsWith("u:") && ACCOUNT_RE.test(x.slice(2))) ||
    (!statusesKnown && x.startsWith("p:") && PROJECT_ID_RE.test(x.slice(2))) ||
    (x.startsWith("s:") && STATUS_ID_RE.test(x.slice(2)) && (!statusesKnown || (!!chosen && !statusCache.has(`${site}|${chosen}`))));
  const strip = filters({ ...values, ...(isObj(v) ? v : {}) });
  for (const f of strip) {
    const x = v && v[f.id];
    if (typeof x !== "string") continue;
    if (f.options.some((o) => o.id === x) || pending(x)) out[f.id] = x;
  }
  // no Project filter yet (no project known): a saved project waits for the projects
  if (!strip.some((f) => f.id === "project") && isObj(v) && typeof v.project === "string" && pending(v.project)) out.project = v.project;
  return out;
}

/** People to filter by: active Atlassian accounts (not apps, not inactive), plus anyone seen on loaded issues, minus me; ≤ 50 (J10). */
function mergePeople(listed, issues, fresh) {
  // a full refresh rebuilds the list (people who left the site go); a filter pick only adds who it saw
  const by = new Map(fresh ? [] : people.map((p) => [p.accountId, p]));
  const add = (u) => {
    if (u && typeof u.accountId === "string" && ACCOUNT_RE.test(u.accountId) && typeof u.displayName === "string" && u.displayName && (!me || u.accountId !== me.accountId)) by.set(u.accountId, { accountId: u.accountId, displayName: u.displayName });
  };
  for (const u of listed || []) if (u && u.active !== false && (u.accountType === undefined || u.accountType === "atlassian")) add(u);
  for (const i of issues || []) {
    add(i.fields && i.fields.assignee);
    add(i.fields && i.fields.reporter);
  }
  people = [...by.values()].sort((a, b) => a.displayName.localeCompare(b.displayName)).slice(0, 50);
}

// ── Requests and their errors (spec §3.3, A10, design §5) ────────────────────────────────────────

const connect = () => ({ title: "Connect Jira", description: "Enter your Jira site, email and an API token.", action: "connect" });
const unreachable = { title: "Couldn't reach Jira", description: "Check your connection, then refresh.", action: "refresh" };

/** The app refuses a 5th request in flight with "busy": the plugin keeps 3 at most, the rest wait in order. */
const MAX_IN_FLIGHT = 3;
let inFlight = 0;
const waiting = [];
async function slot() {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise((r) => waiting.push(r));
  else inFlight++;
}
function release() {
  const next = waiting.shift();
  // the freed slot passes straight to the next waiter, so the count stays right
  if (next) next();
  else inFlight--;
}

/** One GET on the saved site: `{ res, body }` or `{ fail }` (the app's error code). */
async function get(path) {
  // the site as it was asked for: a site change while waiting for a slot never sends this request elsewhere
  const at = site;
  if (!at) return { fail: { code: "no_secret" } };
  await slot();
  try {
    const res = await pervidere.net.fetch(`https://${at}${path}`, { secret: SECRET });
    let body;
    try {
      body = JSON.parse(res.body);
    } catch {
      body = undefined;
    }
    return { res, body };
  } catch (e) {
    return { fail: e || { code: "network" } };
  } finally {
    release();
  }
}

const isKey = (where) => where !== "myself" && where !== "search";
/** A reply as a view message, or null when it is fine. `where`: myself, search or issue (its key). */
function messageOf(r, where) {
  if (r.fail) {
    const code = r.fail.code;
    if (code === "no_secret") return connect();
    if (code === "redirect") return { title: `${site} sent a redirect`, description: "The site may have been renamed. Check the site address.", action: "connect" };
    if (code === "network" || code === "timeout") return unreachable;
    if (code === "denied" || code === "blocked") return { title: "Couldn't reach Jira", description: cut(String(r.fail.message || code), 120), action: "refresh" };
    if (code === "busy") return isKey(where) ? { title: `Couldn't load ${where}`, description: "Jira is busy. Try again in a moment.", action: "refresh" } : { title: "Jira is busy", description: "Try again in a moment.", action: "refresh" };
    return { title: isKey(where) ? `Couldn't load ${where}` : "Couldn't load your issues", description: cut(String(r.fail.message || code), 120), action: "refresh" };
  }
  const { res, body } = r;
  if (res.status === 401) return { title: "Jira didn't accept the email or token", description: 'The token may be wrong, expired (they last up to a year) or made "with scopes". Create one without scopes and set it again.', action: "connect" };
  if (res.status === 403 && /AUTHENTICATION_DENIED/i.test(res.headers["x-seraph-loginreason"] || "")) return { title: "Jira asks for a CAPTCHA", description: "Sign in to Jira in the browser once, then refresh.", action: "refresh" };
  if (res.status === 429) {
    const s = Number(res.headers["retry-after"]);
    return { title: "Jira's rate limit was reached", description: s > 0 ? `Try again in ${s} s.` : "Try again in a few minutes." };
  }
  if (where === "myself" && (res.status === 404 || !body || typeof body !== "object")) return { title: `No Jira site at ${site}`, description: "Check the site address.", action: "connect" };
  if (where === "search" && res.status === 403) return { title: "You can't see these issues", description: "Your Jira account doesn't have access. Ask a Jira admin, then refresh.", action: "refresh" };
  if (where === "search" && res.status === 400) {
    const first = body && Array.isArray(body.errorMessages) && typeof body.errorMessages[0] === "string" ? body.errorMessages[0] : "Jira answered 400.";
    return { title: "Jira refused the search", description: cut(first, 120), action: "@resetFilters" };
  }
  if (where !== "myself" && where !== "search" && res.status === 404) return { title: `${where} wasn't found`, description: "It may have been deleted, or you can't see it." };
  if (res.status < 200 || res.status >= 300 || !body || typeof body !== "object") return { title: isKey(where) ? `Couldn't load ${where}` : "Couldn't load your issues", description: cut((body && Array.isArray(body.errorMessages) && body.errorMessages[0]) || `Jira answered ${res.status}`, 120), action: "refresh" };
  return null;
}

/** The site's ticket numbers, so the app can open one named elsewhere (the chat). */
function tickets() {
  const keys = new Set([...((keysCache.get(site) || {}).list || []), ...projects.map((p) => p.key).filter(Boolean)]);
  return site && keys.size ? { tickets: { url: browse(""), keys: [...keys].slice(0, 500) } } : {};
}
async function show(next) {
  const state = { ...next, search: next.busy ? last.search : query, ...tickets() };
  last = state;
  await pervidere.views.set(VIEW, state);
}
/** The list, kept for when a search is cleared; not drawn over a search typed while it loaded. */
async function showList(state) {
  listState = state;
  if (!query) await show(state);
}

/** One issue on two lines: key and status, then the summary. */
function issueRow(i) {
  const l = look(i.fields.status);
  return { id: i.key, kicker: i.key, label: i.fields.summary || i.key, description: (i.fields.status && i.fields.status.name) || l.name, icon: l.icon, tone: l.tone, url: browse(i.key), actions: ["branch", "thread"] };
}
const usable = (i) => isObj(i) && typeof i.key === "string" && KEY_RE.test(i.key) && isObj(i.fields);
const remember = (issues) => {
  for (const i of issues) known.set(i.key, { ...(known.get(i.key) || {}), key: i.key, summary: i.fields.summary || "", url: browse(i.key) });
};

/**
 * The list (design B, Bart 2026-12-15): section headers, each issue on two lines (key and status, then
 * the summary). No project chosen: a section per project (by name), its issues In Progress, To Do, Done;
 * a project chosen: a section per status category.
 */
function rowsOf(issues, more, bounded) {
  const byCat = (list) => ORDER.flatMap((c) => list.filter((i) => catOf(i.fields.status) === c));
  const rows = [];
  if (projectOf(values.project)) {
    for (const c of ORDER) {
      const list = issues.filter((i) => catOf(i.fields.status) === c);
      if (list.length) rows.push({ id: "g:" + c, label: CATS[c].name, badge: String(list.length), section: true, expanded: true, children: list.map(issueRow) });
    }
  } else {
    const groups = new Map();
    for (const i of issues) {
      const p = isObj(i.fields.project) ? i.fields.project : {};
      const id = p.id !== undefined && PROJECT_ID_RE.test(String(p.id)) ? String(p.id) : "none";
      if (!groups.has(id)) groups.set(id, { name: typeof p.name === "string" && p.name.trim() ? p.name.trim() : "Other", key: typeof p.key === "string" ? p.key : "", list: [] });
      groups.get(id).list.push(i);
    }
    const sorted = [...groups.entries()].sort((a, b) => (a[0] === "none") - (b[0] === "none") || a[1].name.localeCompare(b[1].name));
    for (const [id, g] of sorted) rows.push({ id: "p:" + id, label: cut(g.key ? `${g.key} · ${g.name}` : g.name, 120), badge: String(g.list.length), section: true, expanded: true, children: byCat(g.list).map(issueRow) });
  }
  if (more) rows.push({ id: "more", label: "Showing the 50 most recently updated", icon: "list", tone: "muted" });
  if (bounded) rows.push({ id: "year", label: "Issues updated in the last year", icon: "list", tone: "muted" });
  return rows;
}

// ── Search (Bart 2026-12-23) ─────────────────────────────────────────────────────────────────────

/** A bare number is looked up in this many of your projects (one request each; the app allows 60 a minute). */
const NUMBER_PROJECTS = 6;
/** The issue key typed: `ACME-101`, `acme-101`, `acme 101`, or a ticket's link on this site; else null. */
function keyOf(q) {
  const link = q.toLowerCase().startsWith(browse("").toLowerCase()) ? q.slice(browse("").length).split(/[/?#]/)[0] : q;
  const m = /^([A-Za-z][A-Za-z0-9_]+)[\s-]+([1-9][0-9]{0,8})$/.exec(link);
  return m ? `${m[1].toUpperCase()}-${m[2]}` : null;
}
/** Words as JQL: letters and digits only (nothing of Jira's text syntax gets through), the last word may go on. */
function textJql(q) {
  const words = q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 100).trim();
  return words.length < 2 ? null : `text ~ "${words}*" ORDER BY updated DESC`;
}
const issuePath = (key) => `/rest/api/3/issue/${key}?fields=${LIST_FIELDS}`;

/**
 * The search's answer. A key is fetched by itself: JQL refuses the whole query (400) for a key that doesn't
 * exist. A bare number: that issue in each of your projects. Nothing by number, or words: Jira's text search.
 */
async function search(q) {
  await show({ ...last, busy: true });
  const from = site;
  const late = () => query !== q || site !== from;
  const key = keyOf(q);
  const number = /^#?([1-9][0-9]{0,8})$/.exec(q);
  const keys = key ? [key] : number ? projects.filter((p) => p.key).slice(0, NUMBER_PROJECTS).map((p) => `${p.key}-${number[1]}`).filter((k) => KEY_RE.test(k)) : [];
  const answers = await Promise.all(keys.map(async (k) => ({ k, r: await get(issuePath(k)) })));
  if (late()) return;
  let issues = answers.filter(({ r }) => ok2xx(r) && usable(r.body)).map(({ r }) => r.body);
  let more = false;
  if (!issues.length) {
    // anything but "not found" (the token, the connection, a limit) is the answer
    const failed = answers.find(({ r }) => r.fail || r.res.status !== 404);
    const m = failed && messageOf(failed.r, failed.k);
    if (m) return void (await show({ message: m }));
    // a number of a project on this site that doesn't exist: said so, not searched as words
    if (key && ((keysCache.get(site) || {}).list || []).includes(key.slice(0, key.lastIndexOf("-")))) return void (await show({ message: { title: `${key} wasn't found`, description: "It may have been deleted, or you can't see it." } }));
    const jql = textJql(q);
    if (!jql) return void (await show({ message: { title: "Type at least 2 characters", description: "Or a ticket number, like ACME-101." } }));
    const r = await get(searchPath(jql));
    if (late()) return;
    const f = messageOf(r, "search");
    // no filters are shown with a search, so nothing to reset
    if (f) return void (await show({ message: f.action === "@resetFilters" ? { title: f.title, description: f.description } : f }));
    issues = (Array.isArray(r.body.issues) ? r.body.issues : []).filter(usable);
    more = typeof r.body.nextPageToken === "string" && !!r.body.nextPageToken;
  }
  remember(issues);
  if (!issues.length) return void (await show({ message: { title: `No tickets match "${cut(q, 60)}"`, description: "Search looks at numbers, titles, descriptions and comments." } }));
  await show({ rows: [...issues.map(issueRow), ...(more ? [{ id: "more", label: "Showing the 50 most recently updated", icon: "list", tone: "muted" }] : [])] });
}

/** The keys of the projects you can see, at most 300 (the latest updated first); refused: your own projects stand in. */
async function projectKeys() {
  const keys = [];
  for (let page = 0; page < 3; page++) {
    const r = await get(`/rest/api/3/project/search?maxResults=100&startAt=${keys.length}&orderBy=-lastIssueUpdatedTime`);
    if (!ok2xx(r) || !Array.isArray(r.body.values)) return page ? keys : null;
    const got = r.body.values.map((p) => (isObj(p) && typeof p.key === "string" ? p.key : ""));
    keys.push(...got);
    if (r.body.isLast !== false || !got.length) break;
  }
  return keys.filter(Boolean);
}

/**
 * The list: on start, Refresh (myself + people + search, A10: myself decides first; then the statuses) and
 * filter picks (the search only). `again`: the Refresh command, which asks for the statuses even if cached.
 */
async function refresh(full, again = false) {
  if (running) {
    queued = { full: full || !!(queued && queued.full), again: again || !!(queued && queued.again) };
    return;
  }
  running = true;
  try {
    await readSite();
    if (!site || !(await pervidere.secrets.has(SECRET))) return void (await show({ message: connect() }));
    if (query) return void (await search(query));
    const asked = JSON.stringify(values);
    const all = full || !me;
    await show({ ...last, busy: true });
    const { jql, bounded } = jqlOf(values);
    const from = site;
    // people and projects are reused for ten minutes per site (a key change, a return to the site): the app allows 60 requests a minute
    const uc = peopleCache.get(site);
    const askPeople = all && (again || !uc || Date.now() - uc.at > STATUS_TTL);
    const [mine, listed, found] = await Promise.all([all ? get("/rest/api/3/myself") : null, askPeople ? get("/rest/api/3/users/search?maxResults=100") : null, get(searchPath(jql))]);
    // the site changed meanwhile (a ticket opened after Replace…): these answers are the old site's, so they
    // are dropped and the list is fetched again from the new one (impl review N4)
    if (site !== from) return void (queued = { full: true, again });
    if (asked !== JSON.stringify(values) && queued) return;
    // "Reset filters" needs the filter strip, so a refused search always shows it
    const withFilters = (m) => ({ ...(peopleKnown || m.action === "@resetFilters" ? { filters: filters() } : {}), message: m });
    if (mine) {
      const m = messageOf(mine, "myself");
      if (m) return void (await show(withFilters(m)));
      me = { accountId: mine.body.accountId, displayName: mine.body.displayName };
    }
    const m = messageOf(found, "search");
    if (m) return void (await show(withFilters(m)));
    // the projects, once the site has answered (a failing round costs no extra request against the app's
    // 60 a minute), one request at a time after the search: on start, a new site and the Refresh command
    const pc = projectCache.get(from);
    const fresh = all && (again || !pc || Date.now() - pc.at > STATUS_TTL);
    const pr = fresh ? await get(minePath()) : null;
    if (site !== from) return void (queued = { full: true, again });
    if (asked !== JSON.stringify(values) && queued) return void (queued = { full: true, again });
    const issues = (Array.isArray(found.body.issues) ? found.body.issues : []).filter(usable);
    // users/search may be refused (no "Browse users and groups"): people then come from the issues, silently
    const ok = listed && !listed.fail && listed.res.status === 200 && Array.isArray(listed.body);
    if (ok) peopleCache.set(from, { at: Date.now(), list: listed.body.slice(0, 200) });
    mergePeople(ok ? listed.body : !askPeople && uc ? uc.list : [], issues, all);
    if (all) peopleKnown = true;
    // your projects: those of your issues; if Jira refuses the search, the projects on the list stand in
    const prOk = pr && !pr.fail && pr.res.status === 200 && isObj(pr.body) && Array.isArray(pr.body.issues);
    const yours = prOk ? pr.body.issues.slice(0, 100).map((i) => isObj(i) && isObj(i.fields) && i.fields.project).filter(isObj) : null;
    if (yours) projectCache.set(from, { at: Date.now(), list: yours });
    mergeProjects(yours || (pc && !fresh ? pc.list : null), issues, all);
    // the statuses: the chosen project's, else the first projects' (STATUS_PROJECTS), each cached ten minutes
    const chosen = projectOf(values.project);
    for (const pid of chosen ? [chosen] : statusProjects().map((p) => p.id)) {
      const c = statusCache.get(`${from}|${pid}`);
      if (c && !(all && again) && Date.now() - c.at <= STATUS_TTL) continue;
      const r = await get(`/rest/api/3/project/${pid}/statuses`);
      if (site !== from) return void (queued = { full: true, again });
      // a list per issue type, each with its statuses; if Jira refuses, the statuses seen on the issues stand in
      const ok = r && !r.fail && r.res.status === 200 && Array.isArray(r.body);
      const list = ok ? r.body.slice(0, 50).flatMap((t) => (isObj(t) && Array.isArray(t.statuses) ? t.statuses.slice(0, 100) : [])).map(normStatus).filter(Boolean) : null;
      statusCache.set(`${from}|${pid}`, { at: Date.now(), list: list && [...new Map(list.map((x) => [x.id, x])).values()] });
    }
    if (asked !== JSON.stringify(values) && queued) return void (queued = { full: true, again });
    if (all) statusesKnown = true;
    const before = JSON.stringify(values);
    values = clean(values);
    remember(issues);
    // a choice fell back: these rows were fetched with the old one, so fetch again before showing any
    if (before !== JSON.stringify(values)) return void (queued = { full: false });
    if (!issues.length) await showList({ filters: filters(), message: atDefaults() ? { title: "No open issues", description: "Nothing assigned to you is to do or in progress." } : { title: "No issues match these filters", description: "Try another project, person or status.", action: "@resetFilters" } });
    else await showList({ filters: filters(), rows: rowsOf(issues, typeof found.body.nextPageToken === "string" && !!found.body.nextPageToken, bounded) });
    // last, after the list is on screen: every project's key, for the ticket numbers named in the chat
    const kc = keysCache.get(from);
    if (all && (again || !kc || Date.now() - kc.at > STATUS_TTL)) {
      const list = await projectKeys();
      if (site !== from) return void (queued = { full: true, again });
      keysCache.set(from, { at: Date.now(), list: list || (kc && kc.list) || [] });
      if (listState) await showList(listState);
    }
  } catch (e) {
    // never leave the view busy with Refresh off
    const message = { title: "Couldn't show your issues", description: cut(String((e && e.message) || e), 120), action: "refresh" };
    await show({ ...(peopleKnown ? { filters: filters() } : {}), message }).catch(() => show({ message }).catch(() => {}));
  } finally {
    running = false;
    if (queued) {
      const q = queued;
      queued = null;
      void refresh(q.full, q.again);
    }
  }
}

// ── ADF → Markdown (spec §3.4, A12, design §7) ───────────────────────────────────────────────────

const MAX_DEPTH = 20;
const INLINE = new Set(["text", "mention", "emoji", "hardBreak", "inlineCard", "date", "status", "mediaInline", "placeholder"]);
const PANEL = { info: "Info", note: "Note", warning: "Warning", success: "Success", error: "Error", tip: "Tip" };
const list = (x) => (Array.isArray(x) ? x : []);
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
/** Markdown's specials, escaped wherever text goes (raw HTML stays text in the app anyway). */
const esc = (s) => String(s).replace(/[\\`*_[\]<>!~|#&]/g, "\\$&");
/** A line that would read as a list, a rule, a heading underline or a numbered item: its first marker escaped. */
const guardLines = (s) =>
  s
    .split("\n")
    .map((l) =>
      l
        .replace(/^\s+/, "")
        // a line of only - = _ (and spaces) is a rule or a setext underline: `---`, `===`, `- - -`
        .replace(/^([-=_])(?=[-=_\s]*$)/, "\\$1")
        .replace(/^([-+=])(?=\s|$)/, "\\$1")
        .replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2"),
    )
    .join("\n");

/** The text of a node and everything in it (unknown nodes, the depth cap, a broken document). */
function textOf(n, d) {
  if (!isObj(n) || d > 200) return "";
  if (n.type === "text") return typeof n.text === "string" ? n.text : "";
  if (n.type === "hardBreak") return "\n";
  const a = isObj(n.attrs) ? n.attrs : {};
  if (n.type === "mention") return mention(a);
  if (n.type === "emoji") return String(a.text || a.shortName || "");
  if (n.type === "date") return dateOf(a.timestamp);
  if (n.type === "status") return String(a.text || "").toUpperCase();
  if (typeof a.url === "string" && /Card$/.test(n.type)) return a.url;
  const kids = list(n.content);
  return kids.map((k) => textOf(k, d + 1)).join(kids.every((k) => isObj(k) && INLINE.has(k.type)) ? "" : " ");
}
const mention = (a) => "@" + String(a.text || "someone").replace(/^@+/, "");
/**
 * A mention as the app's mention link (Bart 2026-12-16: mentions are highlighted): `mention:you` when it
 * names your account, `mention:<accountId>` for someone else; a mention without a usable id stays text.
 */
function mentionLink(a) {
  const id = typeof a.id === "string" ? a.id : "";
  if (me && id === me.accountId) return `[${esc(mention(a))}](mention:you)`;
  return /^[A-Za-z0-9:_.-]{1,128}$/.test(id) && id !== "you" ? `[${esc(mention(a))}](mention:${id})` : esc(mention(a));
}
function dateOf(ts) {
  const t = new Date(Number(ts));
  return Number.isNaN(t.getTime()) ? "" : t.toISOString().slice(0, 10);
}
/** An https href, percent-encoded so it can't break out of `(…)` (a trailing `\` would escape the `)`); anything else → null (text only). */
function safeHref(href) {
  if (typeof href !== "string" || href.length > 2048) return null;
  try {
    const u = new URL(href);
    if (u.protocol !== "https:") return null;
    return u.href.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\\/g, "%5C").replace(/\|/g, "%7C");
  } catch {
    return null;
  }
}
const link = (text, href) => {
  const h = safeHref(href);
  return h ? `[${text || esc(h)}](${h})` : text || esc(String(href || ""));
};
/** The longest run of backticks in `s`, so a fence or code span is longer than anything inside. */
const ticks = (s) => Math.max(0, ...(String(s).match(/`+/g) || []).map((m) => m.length));
/** Set while a simple table's cells are written: a | there would end the cell, even inside a code span (impl review N3). */
let inCell = false;
function codeSpan(s) {
  const t = "`".repeat(ticks(s) + 1);
  const pad = /^`|`$/.test(s) || /^ .* $/.test(s) ? " " : "";
  return `${t}${pad}${inCell ? s.replace(/\|/g, "\\|") : s}${pad}${t}`;
}

function inline(nodes, d) {
  let out = "";
  for (const n of list(nodes)) {
    if (!isObj(n)) continue;
    const a = isObj(n.attrs) ? n.attrs : {};
    if (d > MAX_DEPTH) out += esc(textOf(n, 0));
    else if (n.type === "text") out += marked(typeof n.text === "string" ? n.text : "", list(n.marks));
    else if (n.type === "hardBreak") out += "\\\n";
    else if (n.type === "mention") out += mentionLink(a);
    else if (n.type === "emoji") out += esc(a.text || a.shortName || "");
    else if (n.type === "inlineCard") out += link("", a.url);
    else if (n.type === "date") out += dateOf(a.timestamp);
    else if (n.type === "status") out += codeSpan(String(a.text || "").toUpperCase());
    else if (n.type === "mediaInline") out += `_Attachment: ${esc(a.alt || a.name || "file")}_`;
    else out += esc(textOf(n, 0));
  }
  return out;
}
/** A text node with its marks: code first (nothing escaped inside), then strong, em, strike, link; other marks dropped. */
function marked(text, marks) {
  if (!text) return "";
  const has = (t) => marks.find((m) => isObj(m) && m.type === t);
  if (has("code")) return wrapLink(codeSpan(text), has("link"));
  // emphasis needs its markers next to the text: spaces go outside
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!core) return text;
  let s = esc(core);
  if (has("strike")) s = `~~${s}~~`;
  if (has("em")) s = `_${s}_`;
  if (has("strong")) s = `**${s}**`;
  return lead + wrapLink(s, has("link")) + trail;
}
const wrapLink = (s, m) => (m && isObj(m.attrs) ? link(s, m.attrs.href) : s);

function blocks(nodes, d, sep = "\n\n") {
  return list(nodes)
    .map((n) => block(n, d))
    .filter((b) => b !== "")
    .join(sep);
}
const indent = (s, marker) => {
  const pad = " ".repeat(marker.length);
  return s
    .split("\n")
    .map((l, i) => (i ? (l ? pad + l : l) : marker + l))
    .join("\n");
};
const quote = (s) =>
  s
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");

function block(n, d) {
  if (!isObj(n)) return "";
  if (d > MAX_DEPTH) return esc(textOf(n, 0));
  const a = isObj(n.attrs) ? n.attrs : {};
  switch (n.type) {
    case "paragraph":
      return guardLines(inline(n.content, d + 1));
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(a.level) || 1));
      return `${"#".repeat(level)} ${inline(n.content, d + 1).replace(/\\\n/g, " ")}`;
    }
    case "blockquote":
      return quote(blocks(n.content, d + 1));
    case "rule":
      return "---";
    case "bulletList":
      return list(n.content)
        .map((li) => indent(blocks(isObj(li) ? li.content : [], d + 2, "\n"), "- "))
        .join("\n");
    case "orderedList": {
      const start = Math.max(0, Math.floor(Number(a.order) || 1));
      return list(n.content)
        .map((li, i) => indent(blocks(isObj(li) ? li.content : [], d + 2, "\n"), `${start + i}. `))
        .join("\n");
    }
    case "taskList":
      return list(n.content)
        .map((it) => {
          if (!isObj(it)) return "";
          if (it.type === "taskList")
            return block(it, d + 1)
              .split("\n")
              .map((l) => "  " + l)
              .join("\n");
          const done = isObj(it.attrs) && it.attrs.state === "DONE";
          return indent(guardLines(inline(it.content, d + 2)), done ? "- [x] " : "- [ ] ");
        })
        .filter(Boolean)
        .join("\n");
    case "codeBlock": {
      const text = list(n.content)
        .map((t) => (isObj(t) && typeof t.text === "string" ? t.text : ""))
        .join("");
      const fence = "`".repeat(Math.max(3, ticks(text) + 1));
      const lang = typeof a.language === "string" && /^[A-Za-z0-9_+-]{1,20}$/.test(a.language) ? a.language : "";
      return `${fence}${lang}\n${text}\n${fence}`;
    }
    case "panel": {
      const title = PANEL[a.panelType] || "Note";
      const body = blocks(n.content, d + 1);
      return quote(body ? `**${title}**\n\n${body}` : `**${title}**`);
    }
    case "expand":
    case "nestedExpand": {
      const body = blocks(n.content, d + 1);
      const title = typeof a.title === "string" && a.title.trim() ? `**${esc(a.title.trim())}**` : "";
      return [title, body].filter(Boolean).join("\n\n");
    }
    case "table":
      return table(n, d);
    case "mediaSingle":
    case "mediaGroup":
      return list(n.content)
        .map((m) => block(m, d + 1))
        .filter(Boolean)
        .join("\n");
    case "media": {
      const name = (isObj(n.attrs) && (n.attrs.alt || n.attrs.name)) || "file";
      // a picture attached to the ticket shows in place (Bart 2026-12-15); the app loads it with your token
      const file = typeof name === "string" ? inlineFiles.get(name) : undefined;
      if (file && file.kind === "image") return `![${esc(name)}](${file.url})`;
      return `_Attachment: ${esc(name)}_`;
    }
    case "blockCard":
    case "embedCard":
      return link("", a.url);
    default:
      if (INLINE.has(n.type)) return guardLines(inline([n], d));
      return esc(textOf(n, 0));
  }
}

/** A Markdown table when every cell is one paragraph; else one line per row, cells joined by " · ". */
function table(n, d) {
  const rows = list(n.content).filter((r) => isObj(r) && r.type === "tableRow");
  if (!rows.length) return "";
  const cells = rows.map((r) => list(r.content).filter(isObj));
  const simple = cells.every((r) => r.every((c) => list(c.content).length <= 1 && list(c.content).every((p) => isObj(p) && p.type === "paragraph")));
  if (simple) {
    const width = Math.max(...cells.map((r) => r.length));
    const line = (r) => `| ${Array.from({ length: width }, (_, i) => (r[i] ? inline(list(r[i].content)[0] ? list(r[i].content)[0].content : [], d + 3).replace(/\\?\n/g, " ") : "")).join(" | ")} |`;
    const was = inCell;
    inCell = true;
    try {
      return [line(cells[0]), `|${" --- |".repeat(width)}`, ...cells.slice(1).map(line)].join("\n");
    } finally {
      inCell = was;
    }
  }
  return cells.map((r) => esc(r.map((c) => textOf(c, 0).replace(/\s+/g, " ").trim()).join(" · "))).join("\n\n");
}

/** A whole ADF document as Markdown for the app's plugin Markdown. A non-document (or another version) → its text. */
function adf(doc) {
  if (doc === null || doc === undefined) return "";
  if (!isObj(doc)) return typeof doc === "string" ? esc(doc) : "";
  if (doc.type !== "doc" || doc.version !== 1) return esc(textOf(doc, 0));
  return blocks(doc.content, 1).trim();
}
/** adf(), never throwing (A12): a broken document becomes a sentence and the ticket's link. */
function markdownOf(doc, key) {
  try {
    return adf(doc);
  } catch {
    return `The description couldn't be shown.\n\n[Open ${key} in Jira](${browse(key)})`;
  }
}

// ── A ticket (design §6) ─────────────────────────────────────────────────────────────────────────

/** The ticket's files by name while its text is turned into Markdown (ADF names a picture by its file name). */
let inlineFiles = new Map();
const ATTACHMENT_ID_RE = /^[0-9]{1,18}$/;
/** What the app does with a file: shows pictures, plays videos and recordings, opens the rest in the browser. */
const kindOf = (mime) => (/^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(mime) ? "image" : /^video\//i.test(mime) ? "video" : /^audio\//i.test(mime) ? "audio" : "file");
/** `fn` with the ticket's files known to the ADF → Markdown step (pictures show in place). */
function withFiles(files, fn) {
  inlineFiles = new Map(files.map((x) => [x.name, x]));
  try {
    return fn();
  } finally {
    inlineFiles = new Map();
  }
}
/** A ticket's attachments (≤ 50): the app streams pictures, videos and recordings straight from the site (no redirect). */
function filesOf(list, at) {
  return (Array.isArray(list) ? list : [])
    .filter((a) => isObj(a) && typeof a.id === "string" && ATTACHMENT_ID_RE.test(a.id) && typeof a.filename === "string" && a.filename)
    .slice(0, 50)
    .map((a) => {
      const kind = kindOf(typeof a.mimeType === "string" ? a.mimeType : "");
      // ?redirect=false: Jira sends the bytes itself instead of a redirect to its media service (the app follows none)
      const url = `https://${at}/rest/api/3/attachment/content/${a.id}${kind === "file" ? "" : "?redirect=false"}`;
      return { name: a.filename.slice(0, 120), url, kind, ...(typeof a.size === "number" && a.size > 0 ? { size: a.size } : {}) };
    });
}

const ok2xx = (r) => r && !r.fail && r.res.status >= 200 && r.res.status < 300 && isObj(r.body);

async function open(key) {
  if (!KEY_RE.test(key)) return { title: key, kicker: key.slice(0, 40), message: { title: `${key.slice(0, 40)} wasn't found`, description: "It may have been deleted, or you can't see it." } };
  await readSite();
  if (!site) return { title: key, kicker: key, message: connect() };
  const at = site;
  // who you are, so mentions of you stand out (a ticket can open before the list has loaded)
  const [r, c, mine] = await Promise.all([get(`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}`), get(`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=30`), me ? null : get("/rest/api/3/myself")]);
  if (!me && site === at && ok2xx(mine) && typeof mine.body.accountId === "string") me = { accountId: mine.body.accountId, displayName: mine.body.displayName };
  const m = messageOf(r, key);
  if (m) return { title: key, kicker: key, message: m };
  const f = r.body.fields || {};
  // the URLs of the site that answered; only the current site's issues are remembered
  const url = browse(key, at);
  const files = filesOf(f.attachment, at);
  const body = withFiles(files, () => markdownOf(f.description, key));
  if (site === at) known.set(key, { key, summary: f.summary || "", url, description: body });
  const l = look(f.status);
  const statusName = (f.status && f.status.name) || l.name;
  const fields = [{ label: "Status", value: statusName, icon: l.icon, tone: l.tone, pin: true }];
  fields.push(f.assignee && f.assignee.displayName ? { label: "Assignee", kind: "person", value: f.assignee.displayName, pin: true } : { label: "Assignee", value: "Unassigned", pin: true });
  // the priority as a small pill in its tone (Bart, design D); names are a site's own, so read them loosely
  const prio = f.priority && typeof f.priority.name === "string" ? f.priority.name : "";
  fields.push(prio ? { label: "Priority", value: prio, badge: true, tone: priorityTone(prio), pin: true } : { label: "Priority", value: "No priority", pin: true });
  if (f.reporter && f.reporter.displayName) fields.push({ label: "Author", kind: "person", value: f.reporter.displayName, pin: true });
  if (f.issuetype && f.issuetype.name) fields.push({ label: "Type", value: f.issuetype.name });
  const labels = list(f.labels).filter((x) => typeof x === "string" && x);
  if (labels.length) fields.push({ label: "Labels", kind: "chips", chips: labels.slice(0, 10).map((x) => ({ label: x })) });
  const comps = list(f.components).filter((x) => isObj(x) && typeof x.name === "string");
  if (comps.length) fields.push({ label: "Components", kind: "chips", chips: comps.slice(0, 10).map((x) => ({ label: x.name })) });
  if (f.parent && typeof f.parent.key === "string") {
    const pf = isObj(f.parent.fields) ? f.parent.fields : {};
    // an epic is the parent in Jira Cloud now (Epic Link is gone): its label says which; a valid key opens in a ticket tab
    const epic = isObj(pf.issuetype) && (pf.issuetype.hierarchyLevel === 1 || pf.issuetype.name === "Epic");
    fields.push({ label: epic ? "Epic" : "Parent", value: `${f.parent.key} ${pf.summary || ""}`.trim(), ...(KEY_RE.test(f.parent.key) ? { open: f.parent.key } : {}) });
  }
  if (typeof f.duedate === "string" && f.duedate) fields.push({ label: "Due", kind: "time", value: f.duedate });
  if (typeof f.created === "string") fields.push({ label: "Created", kind: "time", value: f.created });
  if (typeof f.updated === "string") fields.push({ label: "Updated", kind: "time", value: f.updated });
  const sections = [];
  if (files.length) sections.push({ title: "Attachments", attachments: files });
  const subs = list(f.subtasks).filter((s) => isObj(s) && typeof s.key === "string" && KEY_RE.test(s.key));
  if (subs.length)
    sections.push({
      title: "Sub-tasks",
      rows: subs.slice(0, 50).map((s) => {
        const sl = look(s.fields && s.fields.status);
        return { id: s.key, label: `${s.key} ${(s.fields && s.fields.summary) || ""}`.trim(), description: (s.fields && s.fields.status && s.fields.status.name) || sl.name, icon: sl.icon, tone: sl.tone };
      }),
    });
  if (ok2xx(c) && Array.isArray(c.body.comments)) {
    // newest first from Jira (the last 30), shown oldest first (A9)
    const list30 = c.body.comments.slice(0, 30).filter(isObj).reverse();
    const total = Number(c.body.total) || list30.length;
    if (list30.length) sections.push({ title: "Comments", comments: list30.map((x) => ({ author: (x.author && x.author.displayName) || "Someone", time: typeof x.created === "string" ? x.created : "", body: withFiles(files, () => markdownOf(x.body, key)) })), ...(total > list30.length ? { more: { label: "More comments in Jira", url } } : {}) });
  } else sections.push({ title: "Comments", rows: [], more: { label: "Comments in Jira", url } });
  const project = f.project && typeof f.project.key === "string" ? f.project.key : key.split("-")[0];
  return { title: f.summary || key, kicker: key, url, icon: l.icon, tone: l.tone, state: { label: statusName, icon: l.icon, tone: l.tone }, crumbs: [project, key], fields: fields.slice(0, 12), body, sections, actions: ["branch", "thread"] };
}

// ── Branch and thread (spec §3.5, F5, A11) ───────────────────────────────────────────────────────

/** `ACME-101-fix-login-redirect`: the key upper case (Jira's dev panel matches it), a slug, ≤ 60, no ellipsis. */
function branchName(key, summary) {
  const slug = String(summary || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${key}-${slug}`.slice(0, 60).replace(/[-.]+$/, "") || key;
}

const issueOf = (arg) => (arg && typeof arg.row === "string" && KEY_RE.test(arg.row) ? known.get(arg.row) : undefined);
const pick = () => pervidere.ui.notify("Pick an issue in the Jira view first.");

pervidere.commands.register("refresh", () => refresh(true, true));
// the app sends secrets.onDidChange after every save or forget, from this dialog or Settings › Plugins: one refresh path
pervidere.commands.register("connect", () => pervidere.secrets.request(SECRET));
pervidere.secrets.onDidChange(() => {
  listState = null;
  // maybe another account
  me = null;
  return refresh(true);
});
pervidere.commands.register("branch", async (arg) => {
  const i = issueOf(arg);
  if (!i) return pick();
  let r;
  try {
    r = await pervidere.git.createBranch(branchName(i.key, i.summary), { issue: { view: VIEW, row: i.key } });
  } catch (e) {
    // the app shows its own refusals; a name it refused is ours to explain
    if (e && e.code === "invalid") pervidere.ui.notify(cut(`Couldn't create the branch: ${e.message || e.code}`, 200));
    return;
  }
  if (r && r.created) await refresh(false);
});
pervidere.commands.register("thread", async (arg) => {
  const i = issueOf(arg);
  if (!i) return pick();
  // picked from the list without being opened: fetch the issue once for its description
  if (i.description === undefined) {
    await readSite();
    const r = await get(`/rest/api/3/issue/${i.key}?fields=summary,description`);
    i.description = ok2xx(r) && isObj(r.body.fields) ? markdownOf(r.body.fields.description, i.key) : "";
    if (ok2xx(r) && isObj(r.body.fields) && typeof r.body.fields.summary === "string") i.summary = r.body.fields.summary;
  }
  const prompt = `Work on ${i.key}: ${i.summary}\n${i.url}\n\n${plainMentions(i.description || "").slice(0, 3000)}`;
  try {
    await pervidere.threads.start({ title: cut(`${i.key} ${i.summary}`, 120), prompt });
  } catch (e) {
    if (e && e.code === "invalid") pervidere.ui.notify(cut(`Couldn't start the thread: ${e.message || e.code}`, 200));
  }
});

/** A status under a project's name picks the project too; another project drops a status of the old one. */
function picked(v) {
  if (!isObj(v)) return v;
  const ps = typeof v.status === "string" ? /^ps:([0-9]{1,18}):([0-9]{1,18})$/.exec(v.status) : null;
  if (ps) return { ...v, project: "p:" + ps[1], status: "s:" + ps[2] };
  if (v.project !== values.project && typeof v.status === "string" && v.status.startsWith("s:")) return { ...v, status: DEFAULTS.status };
  return v;
}

pervidere.views.onFilter(VIEW, (v) => {
  values = clean(picked(v));
  void refresh(false);
});
pervidere.views.onSearch(VIEW, (q) => {
  const next = q.trim();
  if (next === query) return;
  query = next;
  // cleared: the list as it was, unless a request is on the way (then it is asked for after it)
  if (!query && listState && !running) return void show(listState);
  void refresh(false);
});
pervidere.views.onOpen(VIEW, (row) => open(row));

// ── Tickets for the user's custom panels (host API v5) ─────────────────────────────────────────────

const SOURCE = "issues";
const SOURCE_FIELDS = LIST_FIELDS + ",updated";
const CAT_WORD = { new: "to do", indeterminate: "in progress", done: "done" };
/** A status name a panel asks for, before it goes into JQL inside quotes: letters, digits and plain marks only. */
const NAME_RE = /^[\p{L}\p{N} _.:/&'()+-]{1,80}$/u;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}$/;
/** Every status the plugin knows on this site, each name once. */
function knownStatuses() {
  const all = [];
  for (const [k, c] of statusCache) if (k.startsWith(site + "|") && c.list) all.push(...c.list);
  for (const list of seenStatuses.values()) all.push(...list);
  return mergedOf(all);
}
/** The JQL for what a panel's block wants equal (`where`: field → values), or `{ note }` when it names something Jira can't search. */
function sourceJql(where) {
  const c = [];
  const texts = (k) => (Array.isArray(where[k]) ? where[k].filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []);
  const wants = (k, v) => Array.isArray(where[k]) && where[k].length === 1 && where[k][0] === v;
  const statuses = texts("status");
  if (statuses.length) {
    const all = knownStatuses();
    const parts = [];
    for (const name of statuses) {
      const hit = all.filter((s) => s.name.toLowerCase() === name.toLowerCase()).flatMap((s) => s.ids);
      if (hit.length) parts.push(...hit);
      else if (NAME_RE.test(name)) parts.push(`"${name}"`);
      else return { note: `Jira can't search for the status "${cut(name, 40)}". Ask for the panel again with a status your projects have.` };
    }
    c.push(`status in (${[...new Set(parts)].join(", ")})`);
  }
  const wanted = texts("project");
  if (wanted.length) {
    const parts = [];
    for (const name of wanted) {
      const p = projects.find((x) => x.key.toLowerCase() === name.toLowerCase() || x.name.toLowerCase() === name.toLowerCase());
      if (p) parts.push(p.id);
      else if (PROJECT_KEY_RE.test(name.toUpperCase())) parts.push(`"${name.toUpperCase()}"`);
      else return { note: `Jira can't search for the project "${cut(name, 40)}". Ask for the panel again with the project's key, like ACME.` };
    }
    c.push(`project in (${[...new Set(parts)].join(", ")})`);
  }
  const cats = texts("category")
    .map((w) => Object.keys(CAT_WORD).find((k) => CAT_WORD[k] === w.toLowerCase()))
    .filter(Boolean);
  if (cats.length) c.push(`statusCategory in (${cats.map((k) => CATS[k].id).join(", ")})`);
  if (wants("mine", true)) c.push("assignee = currentUser()");
  if (wants("reported", true)) c.push("reporter = currentUser()");
  if (wants("open", true)) c.push(`statusCategory != ${CATS.done.id}`);
  // an unbounded JQL is refused by Jira with a 400
  if (!c.length) c.push("updated >= -365d");
  return { jql: `${c.join(" AND ")} ORDER BY updated DESC` };
}
const who = (u) => (isObj(u) && typeof u.displayName === "string" ? u.displayName : undefined);
const isMe = (u) => !!me && isObj(u) && u.accountId === me.accountId;
function sourceRow(i) {
  const f = i.fields;
  const l = look(f.status);
  const cat = catOf(f.status);
  return {
    id: i.key,
    url: browse(i.key),
    icon: l.icon,
    tone: l.tone,
    values: {
      key: i.key,
      title: f.summary || i.key,
      status: (f.status && f.status.name) || l.name,
      category: CAT_WORD[cat],
      open: cat !== "done",
      project: isObj(f.project) && typeof f.project.key === "string" ? f.project.key : undefined,
      projectName: isObj(f.project) && typeof f.project.name === "string" ? f.project.name : undefined,
      type: isObj(f.issuetype) && typeof f.issuetype.name === "string" ? f.issuetype.name : undefined,
      priority: isObj(f.priority) && typeof f.priority.name === "string" ? f.priority.name : undefined,
      assignee: who(f.assignee),
      reporter: who(f.reporter),
      mine: isMe(f.assignee),
      reported: isMe(f.reporter),
      updated: typeof f.updated === "string" ? f.updated : undefined,
    },
  };
}
/** One line for a panel's block from a view message. */
const noteOf = (m) => (m.description ? `${m.title}. ${m.description}` : m.title);
/**
 * A panel asks: the 100 most recently updated tickets that match what its block wants equal (status,
 * project, category, mine, reported, open), in one search; `hints`: only the names a panel can ask for.
 */
pervidere.sources.provide(SOURCE, async (ask) => {
  await readSite();
  if (!site || !(await pervidere.secrets.has(SECRET))) return { rows: [], note: "Jira isn't connected. Open Jira in the activity bar and connect it." };
  const hints = () => ({ status: knownStatuses().map((s) => s.name), project: projects.map((p) => p.key).filter(Boolean) });
  if (isObj(ask) && ask.hints) return { rows: [], hints: hints() };
  const q = sourceJql(isObj(ask) && isObj(ask.where) ? ask.where : {});
  if (q.note) return { rows: [], note: q.note };
  if (!me) {
    const mine = await get("/rest/api/3/myself");
    if (ok2xx(mine) && typeof mine.body.accountId === "string") me = { accountId: mine.body.accountId, displayName: mine.body.displayName };
  }
  const r = await get(`/rest/api/3/search/jql?jql=${encodeURIComponent(q.jql)}&maxResults=100&fields=${SOURCE_FIELDS}`);
  const m = messageOf(r, "search");
  if (m) return { rows: [], note: noteOf(m) };
  const issues = (Array.isArray(r.body.issues) ? r.body.issues : []).filter(usable);
  remember(issues);
  const more = typeof r.body.nextPageToken === "string" && !!r.body.nextPageToken;
  return { rows: issues.map(sourceRow), hints: hints(), ...(more ? { note: "Showing the 100 most recently updated" } : {}) };
});

(async () => {
  const saved = await pervidere.views.filters(VIEW);
  // the saved choices as they were: a saved status belongs to the saved project
  values = clean(isObj(saved) && typeof saved.status === "string" && saved.status.startsWith("ps:") ? picked(saved) : saved);
  await refresh(true);
})();

/** Markdown with the app's mention links back to plain `@Name` (a thread's prompt has no use for them). */
function plainMentions(s) {
  return String(s).replace(/\[(@[^\]\n]*)\]\(mention:[A-Za-z0-9:_.-]+\)/g, "$1");
}
