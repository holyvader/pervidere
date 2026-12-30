// Linear for Pervidere (host API v5). Lists issues in a side view with filters and a search, opens one in
// a ticket tab, and creates a branch or starts an assistant thread from it. The API key never reaches this
// code: requests name the secret ("api-key") and the app's server adds the header.
// Calm: one request per user action (start, Refresh, a filter pick, a search, opening a ticket); no polling, no retry.

const API = "https://api.linear.app/graphql";
const VIEW = "issues";
const ORDER = ["started", "unstarted", "backlog", "triage", "completed", "canceled"];
const LOOK = {
  started: { icon: "issues", tone: "warning" },
  unstarted: { icon: "circle", tone: "default" },
  backlog: { icon: "dot", tone: "muted" },
  triage: { icon: "warning", tone: "default" },
  completed: { icon: "check", tone: "success" },
  canceled: { icon: "error", tone: "muted" },
};
const DEFAULTS = { assignee: "me", author: "anyone", status: "open" };
const STATUS = [
  ["open", "Open"],
  ["started", "In Progress"],
  ["unstarted", "Todo"],
  ["backlog", "Backlog"],
  ["completed", "Done"],
  ["canceled", "Canceled"],
  ["any", "Any status"],
];

/** What a list row needs of an issue. */
const NODE = "id identifier title url branchName priority description state { name type } team { key }";
const ISSUES = `query Issues($filter: IssueFilter!, $people: Boolean!) {
  viewer { id name }
  issues(first: 50, orderBy: updatedAt, filter: $filter) {
    nodes { ${NODE} }
    pageInfo { hasNextPage }
  }
  users(first: 50, filter: { active: { eq: true } }) @include(if: $people) { nodes { id name displayName } }
  organization @include(if: $people) { urlKey }
  teams(first: 100) @include(if: $people) { nodes { key } }
}`;
/** An issue by its number: exact, whatever its state, team or assignee, archived ones too. */
const FIND = `query Find($filter: IssueFilter!) {
  issues(first: 50, orderBy: updatedAt, includeArchived: true, filter: $filter) { nodes { ${NODE} } pageInfo { hasNextPage } }
}`;
/** Linear's own search: title, description and comments. */
const SEARCH = `query Search($term: String!) {
  searchIssues(first: 50, term: $term, includeArchived: true, includeComments: true) { nodes { ${NODE} } pageInfo { hasNextPage } }
}`;
const ISSUE = `query Issue($id: String!) {
  viewer { id name displayName url }
  issue(id: $id) {
    identifier title url description priority priorityLabel estimate dueDate createdAt updatedAt branchName
    state { name type } team { key name } assignee { name } creator { name }
    labels(first: 10) { nodes { name } }
    project { name } cycle { number name } parent { identifier title }
    children(first: 50) { nodes { identifier title state { name type } } }
    comments(first: 30, orderBy: createdAt) { nodes { body createdAt user { name } botActor { name } } pageInfo { hasNextPage } }
  }
}`;

let values = { ...DEFAULTS };
let people = [];
/** Whether `people` came from Linear yet: before that a saved person can't be checked, so it is kept. */
let peopleKnown = false;
let viewerId = null;
/** identifier → what we know of the issue (list rows and opened tickets): title, url, branchName, description. */
const known = new Map();
let running = false;
let queued = null;
let last = { rows: [] };
/** What the search box holds; "" shows the list. */
let query = "";
/** The list as last shown: clearing the search brings it back without a request. */
let listState = null;
/** The key changed while a search was shown: the next list asks for the people and teams again. */
let stale = false;
/** The workspace's address and its teams' keys: how ticket numbers in the chat become links. */
let tickets = null;

const look = (type) => LOOK[type === "duplicate" ? "canceled" : type] || LOOK.backlog;
const typeOf = (type) => (type === "duplicate" ? "canceled" : type);
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Linear's IssueFilter for the chosen options (design §14). */
function filterOf(v) {
  const f = {};
  if (v.assignee === "me") f.assignee = { isMe: { eq: true } };
  else if (v.assignee === "unassigned") f.assignee = { null: true };
  else if (v.assignee.startsWith("u:")) f.assignee = { id: { eq: v.assignee.slice(2) } };
  if (v.author === "me") f.creator = { isMe: { eq: true } };
  else if (v.author.startsWith("u:")) f.creator = { id: { eq: v.author.slice(2) } };
  if (v.status === "open") f.state = { type: { in: ["backlog", "unstarted", "started"] } };
  else if (v.status === "canceled") f.state = { type: { in: ["canceled", "duplicate"] } };
  else if (v.status !== "any") f.state = { type: { eq: v.status } };
  return f;
}

function filters() {
  const ppl = people.filter((p) => p.id !== viewerId).map((p) => ({ id: "u:" + p.id, label: p.name, group: "People" }));
  return [
    { id: "assignee", label: "Assignee", value: values.assignee, default: DEFAULTS.assignee, options: [{ id: "me", label: "Me" }, { id: "unassigned", label: "Unassigned" }, { id: "anyone", label: "Anyone" }, ...ppl] },
    { id: "author", label: "Author", value: values.author, default: DEFAULTS.author, options: [{ id: "me", label: "Me" }, { id: "anyone", label: "Anyone" }, ...ppl] },
    { id: "status", label: "Status", value: values.status, default: DEFAULTS.status, options: STATUS.map(([id, label]) => ({ id, label })) },
  ];
}
const atDefaults = () => Object.keys(DEFAULTS).every((k) => values[k] === DEFAULTS[k]);
/**
 * Saved or picked choices that aren't offered fall back to the defaults: a person who left, was
 * deactivated or isn't among the 50 listed any more. Before the people are known, a person is kept.
 */
function clean(v) {
  const out = { ...DEFAULTS };
  for (const f of filters()) if (v && typeof v[f.id] === "string" && (f.options.some((o) => o.id === v[f.id]) || (!peopleKnown && v[f.id].startsWith("u:")))) out[f.id] = v[f.id];
  return out;
}

async function show(next) {
  const state = { ...next, search: next.busy ? last.search : query, ...(tickets ? { tickets } : {}) };
  last = state;
  await pervidere.views.set(VIEW, state);
}

/** The list, kept for when a search is cleared; not drawn over a search typed while it loaded. */
async function showList(state) {
  listState = state;
  if (!query) await show(state);
}

/** One request; errors become view messages (design §1, A14). */
async function ask(query, variables) {
  let res;
  try {
    res = await pervidere.net.fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query, variables }), secret: "api-key" });
  } catch (e) {
    const code = e && e.code;
    if (code === "no_secret") return { message: connect() };
    if (code === "network" || code === "timeout") return { message: { title: "Couldn't reach Linear", description: "Check your connection, then refresh.", action: "refresh" } };
    if (code === "denied" || code === "blocked" || code === "redirect") return { message: { title: "Couldn't reach Linear", description: cut(String((e && e.message) || code), 120), action: "refresh" } };
    return { message: { title: "Couldn't load your issues", description: cut(String((e && e.message) || code), 120), action: "refresh" } };
  }
  let body = null;
  try {
    body = JSON.parse(res.body);
  } catch {
    /* below */
  }
  const codes = ((body && body.errors) || []).map((x) => x && x.extensions && x.extensions.code);
  if (codes.includes("AUTHENTICATION_ERROR") || res.status === 401) return { message: { title: "Linear didn't accept the key", description: "It may have been revoked. Set a new one.", action: "connect" } };
  if (codes.includes("RATELIMITED") || res.status === 429) {
    const s = Number(res.headers["retry-after"]);
    return { message: { title: "Linear's rate limit was reached", description: s > 0 ? `Try again in ${s} s.` : "Try again in a few minutes." } };
  }
  if (!body || !body.data) return { message: { title: "Couldn't load your issues", description: cut((body && body.errors && body.errors[0] && body.errors[0].message) || `Linear answered ${res.status}`, 120), action: "refresh" }, errors: body && body.errors };
  return { data: body.data, errors: body.errors };
}
const connect = () => ({ title: "Connect Linear", description: "Paste a personal API key from Linear's settings.", action: "connect" });

function rowsOf(nodes, more) {
  const groups = new Map();
  for (const n of nodes) {
    const t = typeOf(n.state.type);
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(n);
  }
  const rows = [];
  for (const t of ORDER) {
    const list = groups.get(t);
    if (!list) continue;
    const l = look(t);
    rows.push({
      id: "g:" + t,
      label: `${list[0].state.name} · ${list.length}`,
      icon: l.icon,
      tone: l.tone,
      expanded: true,
      children: list.map(issueRow),
    });
  }
  if (more) rows.push({ id: "more", label: "Showing the 50 most recently updated", icon: "list", tone: "muted" });
  return rows;
}

const issueRow = (n) => {
  const l = look(n.state.type);
  return { id: n.identifier, label: `${n.identifier} ${n.title}`, description: n.team.key, icon: l.icon, tone: l.tone, url: n.url, actions: ["branch", "thread"] };
};
const remember = (nodes) => {
  for (const n of nodes) known.set(n.identifier, { ...(known.get(n.identifier) || {}), identifier: n.identifier, title: n.title, url: n.url, branchName: n.branchName, description: n.description || "" });
};

// ── Search (Bart 2026-12-23) ─────────────────────────────────────────────────────────────────────

/** The IssueFilter of a typed number: `ENG-101`, `eng 101`, a ticket's link, or `101` / `#101` in any team; null for words. */
function numberFilter(q) {
  const link = /^https?:\/\/linear\.app\/[^/\s]+\/issue\/([A-Za-z][A-Za-z0-9_]*)-([0-9]{1,9})(?=$|[/?#])/.exec(q);
  const m = link || /^([A-Za-z][A-Za-z0-9_]*)[\s-]+([0-9]{1,9})$/.exec(q);
  if (m) return { team: { key: { eq: m[1].toUpperCase() } }, number: { eq: Number(m[2]) } };
  const n = /^#?([0-9]{1,9})$/.exec(q);
  return n ? { number: { eq: Number(n[1]) } } : null;
}

/** The search's answer: the issue with that number, else what Linear's search finds. */
async function search(q) {
  await show({ ...last, busy: true });
  const byNumber = numberFilter(q);
  let page = null;
  if (byNumber) {
    const r = await ask(FIND, { filter: byNumber });
    if (query !== q) return;
    if (r.message) return void (await show({ message: r.message }));
    page = r.data.issues;
  }
  if (!page || !page.nodes.length) {
    const r = await ask(SEARCH, { term: q });
    if (query !== q) return;
    if (r.message) return void (await show({ message: r.message }));
    page = r.data.searchIssues;
  }
  remember(page.nodes);
  if (!page.nodes.length) return void (await show({ message: { title: `No tickets match "${cut(q, 60)}"`, description: "Search looks at numbers, titles, descriptions and comments." } }));
  const more = page.pageInfo && page.pageInfo.hasNextPage;
  await show({ rows: [...page.nodes.map(issueRow), ...(more ? [{ id: "more", label: "Showing the first 50", icon: "list", tone: "muted" }] : [])] });
}

/** The list: on start, Refresh and filter picks; one in flight, at most one queued (the latest). */
async function refresh(withPeople) {
  if (running) {
    queued = { people: withPeople || (queued && queued.people) };
    return;
  }
  running = true;
  try {
    if (!(await pervidere.secrets.has("api-key"))) return void (await show({ message: connect() }));
    if (query) return void (await search(query));
    const asked = JSON.stringify(values);
    await show({ ...last, busy: true });
    const r = await ask(ISSUES, { filter: filterOf(values), people: !!withPeople || stale || !people.length });
    if (asked !== JSON.stringify(values) && queued) return;
    if (r.message) return void (await show({ ...(people.length ? { filters: filters() } : {}), message: r.message }));
    stale = false;
    viewerId = r.data.viewer && r.data.viewer.id;
    if (r.data.users) {
      people = r.data.users.nodes.slice().sort((a, b) => a.name.localeCompare(b.name));
      peopleKnown = true;
    }
    const org = r.data.organization;
    const keys = ((r.data.teams && r.data.teams.nodes) || []).map((t) => t.key);
    if (org && typeof org.urlKey === "string" && keys.length) tickets = { url: `https://linear.app/${org.urlKey}/issue/`, keys };
    const before = JSON.stringify(values);
    values = clean(values);
    const nodes = r.data.issues.nodes;
    remember(nodes);
    // a choice fell back: these rows were fetched with the old one, so fetch again before showing any
    if (before !== JSON.stringify(values)) return void (queued = { people: false });
    // typed meanwhile: the search is next, the list is kept for when it is cleared
    if (!nodes.length) await showList({ filters: filters(), message: atDefaults() ? { title: "No open issues", description: "Nothing assigned to you is in progress, to do or in the backlog." } : { title: "No issues match these filters", description: "Try another person or status.", action: "@resetFilters" } });
    else await showList({ filters: filters(), rows: rowsOf(nodes, r.data.issues.pageInfo && r.data.issues.pageInfo.hasNextPage) });
  } catch (e) {
    // the app refused a state (or anything else broke): never leave the view busy with Refresh off
    const message = { title: "Couldn't show your issues", description: cut(String((e && e.message) || e), 120), action: "refresh" };
    await show({ ...(peopleKnown ? { filters: filters() } : {}), message }).catch(() => show({ message }).catch(() => {}));
  } finally {
    running = false;
    if (queued) {
      const q = queued;
      queued = null;
      void refresh(q.people);
    }
  }
}

// ── A ticket (design §15–§16) ────────────────────────────────────────────────────────────────────

async function open(id) {
  const r = await ask(ISSUE, { id });
  if (r.message) return { title: id, kicker: id, message: r.message };
  const i = r.data.issue;
  if (!i) return { title: id, kicker: id, message: { title: `${id} wasn't found`, description: "It may have been deleted, or moved to a team you can't see." } };
  const you = r.data.viewer || null;
  const desc = withMentions(i.description || "", you);
  known.set(i.identifier, { identifier: i.identifier, title: i.title, url: i.url, branchName: i.branchName, description: desc });
  const l = look(i.state.type);
  const fields = [{ label: "Status", value: i.state.name, icon: l.icon, tone: l.tone, pin: true }];
  fields.push(i.assignee ? { label: "Assignee", kind: "person", value: i.assignee.name, pin: true } : { label: "Assignee", value: "Unassigned", pin: true });
  // the priority as a small pill in its tone (Bart, design D): 1 Urgent, 2 High, 3 Medium, 4 Low
  if (i.priority && i.priorityLabel) fields.push({ label: "Priority", value: i.priorityLabel, badge: true, tone: i.priority <= 2 ? "danger" : i.priority === 3 ? "warning" : "muted", pin: true });
  else fields.push({ label: "Priority", value: "No priority", pin: true });
  if (i.creator) fields.push({ label: "Author", kind: "person", value: i.creator.name, pin: true });
  if (i.labels && i.labels.nodes.length) fields.push({ label: "Labels", kind: "chips", chips: i.labels.nodes.map((x) => ({ label: x.name })) });
  // the parent issue: a link that opens it in a new ticket tab
  if (i.parent && typeof i.parent.identifier === "string") fields.push({ label: "Parent", value: `${i.parent.identifier} ${i.parent.title || ""}`.trim(), open: i.parent.identifier });
  if (i.project) fields.push({ label: "Project", value: i.project.name });
  if (i.cycle) fields.push({ label: "Cycle", value: i.cycle.name || `Cycle ${i.cycle.number}` });
  if (i.estimate) fields.push({ label: "Estimate", value: `${i.estimate} points` });
  if (i.dueDate) fields.push({ label: "Due", kind: "time", value: i.dueDate });
  fields.push({ label: "Created", kind: "time", value: i.createdAt });
  fields.push({ label: "Updated", kind: "time", value: i.updatedAt });
  const sections = [];
  const kids = (i.children && i.children.nodes) || [];
  if (kids.length) sections.push({ title: "Sub-issues", rows: kids.map((c) => ({ id: c.identifier, label: `${c.identifier} ${c.title}`, description: c.state.name, icon: look(c.state.type).icon, tone: look(c.state.type).tone })) });
  const comments = ((i.comments && i.comments.nodes) || []).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (comments.length) sections.push({ title: "Comments", comments: comments.map((c) => ({ author: (c.user && c.user.name) || (c.botActor && c.botActor.name) || "Linear", time: c.createdAt, body: withMentions(c.body || "", you) })), ...(i.comments.pageInfo && i.comments.pageInfo.hasNextPage ? { more: { label: "More comments in Linear", url: i.url } } : {}) });
  return { title: i.title, kicker: i.identifier, url: i.url, icon: l.icon, tone: l.tone, state: { label: i.state.name, icon: l.icon, tone: l.tone }, crumbs: [i.team.key, i.identifier], fields, body: desc, sections, actions: ["branch", "thread"] };
}

// ── Commands ─────────────────────────────────────────────────────────────────────────────────────

const issueOf = (arg) => (arg && typeof arg.row === "string" ? known.get(arg.row) : undefined);
const pick = () => pervidere.ui.notify("Pick an issue in the Linear view first.");

pervidere.commands.register("refresh", () => refresh(true));
// the app sends secrets.onDidChange after every save or forget, from this dialog or Settings › Plugins: one refresh path
pervidere.commands.register("connect", () => pervidere.secrets.request("api-key"));
pervidere.secrets.onDidChange(() => {
  listState = null;
  tickets = null;
  stale = true;
  return refresh(true);
});
pervidere.commands.register("branch", async (arg) => {
  const i = issueOf(arg);
  if (!i) return pick();
  const name = i.branchName || cut(`${i.identifier}-${slug(i.title)}`.toLowerCase(), 60);
  let r;
  try {
    r = await pervidere.git.createBranch(name, { issue: { view: VIEW, row: i.identifier } });
  } catch (e) {
    // the app shows its own refusals ("already exists", "isn't in git", a dialog already open);
    // a name it refused is ours to explain
    if (e && e.code === "invalid") pervidere.ui.notify(cut(`Couldn't create the branch: ${e.message || e.code}`, 200));
    return;
  }
  if (r && r.created) await refresh(false);
});
pervidere.commands.register("thread", async (arg) => {
  const i = issueOf(arg);
  if (!i) return pick();
  const prompt = `Work on ${i.identifier}: ${i.title}\n${i.url}\n\n${plainMentions(i.description || "").slice(0, 3000)}`;
  try {
    await pervidere.threads.start({ title: cut(`${i.identifier} ${i.title}`, 120), prompt });
  } catch (e) {
    // "<the assistant> isn't available" and a dialog already open are shown by the app
    if (e && e.code === "invalid") pervidere.ui.notify(cut(`Couldn't start the thread: ${e.message || e.code}`, 200));
  }
});

pervidere.views.onFilter(VIEW, (v) => {
  values = clean(v);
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

(async () => {
  values = clean(await pervidere.views.filters(VIEW));
  await refresh(true);
})();

// ── Mentions (Bart 2026-12-16: highlighted in the app) ───────────────────────────────────────────

/** `https://linear.app/<workspace>/profiles/<username>`: Linear's link to a person (how its markdown mentions one). */
const PROFILE_RE = /^https:\/\/linear\.app\/[A-Za-z0-9_-]+\/profiles\/([A-Za-z0-9._-]{1,64})\/?$/;
const mentionId = (name, you) => (you && (name === you.displayName || name === you.name) ? "you" : "u-" + name.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60));
/**
 * Linear's markdown with its mentions as the app's mention links: a link to someone's profile, and a bare
 * `@username` of a person Linear listed (or you). `mention:you` when it is you. Code stays as it is.
 */
function withMentions(md, you) {
  const youUser = you && typeof you.url === "string" ? (you.url.match(PROFILE_RE) || [])[1] : undefined;
  const names = new Set(people.map((p) => p.displayName).filter((n) => typeof n === "string" && n));
  if (you && typeof you.displayName === "string" && you.displayName) names.add(you.displayName);
  const me = you ? { displayName: youUser || you.displayName, name: you.displayName } : null;
  let fence = false;
  return String(md)
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) return (fence = !fence), line;
      if (fence) return line;
      // outside code spans only
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, k) =>
          k % 2
            ? part
            : part
                .replace(/\[([^\]\n]{1,80})\]\((https:\/\/linear\.app\/[^)\s]+)\)/g, (all, text, href) => {
                  const u = href.match(PROFILE_RE);
                  return u ? `[@${text.replace(/^@+/, "")}](mention:${mentionId(u[1], me)})` : all;
                })
                .replace(/(^|[\s(])@([A-Za-z0-9._-]{1,64})(?![\w@-])/g, (all, pre, name) => {
                  const clean = name.replace(/\.+$/, "");
                  if (!names.has(clean)) return all;
                  return `${pre}[@${clean}](mention:${mentionId(clean, me)})${name.slice(clean.length)}`;
                }),
        )
        .join("");
    })
    .join("\n");
}

// ── Tickets for the user's custom panels (host API v5) ─────────────────────────────────────────────

const STAGE = { triage: "triage", backlog: "backlog", unstarted: "to do", started: "in progress", completed: "done", canceled: "canceled" };
const PANEL_ISSUES = `query PanelIssues($filter: IssueFilter!) {
  issues(first: 100, orderBy: updatedAt, filter: $filter) {
    nodes { identifier title url priorityLabel updatedAt state { name type } team { key name } project { name } assignee { name isMe } creator { name isMe } }
    pageInfo { hasNextPage }
  }
}`;
/** The names a panel can ask for: every team's statuses and the teams' keys. */
const PANEL_NAMES = `query PanelNames {
  workflowStates(first: 250) { nodes { name } }
  teams(first: 100) { nodes { key } }
}`;
let namesAt = null;
const NAMES_TTL = 10 * 60_000;
async function panelNames() {
  if (namesAt && Date.now() - namesAt.at < NAMES_TTL) return namesAt.hints;
  const r = await ask(PANEL_NAMES, {});
  if (r.message) return namesAt ? namesAt.hints : {};
  const list = (x) => [...new Set(((x && x.nodes) || []).map((n) => n && (n.name || n.key)).filter((s) => typeof s === "string" && s))];
  namesAt = { at: Date.now(), hints: { status: list(r.data.workflowStates), team: list(r.data.teams) } };
  return namesAt.hints;
}
/** Linear's IssueFilter for what a panel's block wants equal (`where`: field → values). The values travel as variables, never in the query's text. */
function panelFilter(where) {
  const f = {};
  const texts = (k) => (Array.isArray(where[k]) ? where[k].filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 80)) : []);
  const wants = (k, v) => Array.isArray(where[k]) && where[k].length === 1 && where[k][0] === v;
  const state = {};
  if (texts("status").length) state.name = { in: texts("status") };
  const types = texts("stage").flatMap((w) => Object.keys(STAGE).filter((t) => STAGE[t] === w.toLowerCase()));
  if (types.length) state.type = { in: types.includes("canceled") ? [...types, "duplicate"] : types };
  else if (wants("open", true)) state.type = { in: ["triage", "backlog", "unstarted", "started"] };
  if (Object.keys(state).length) f.state = state;
  if (texts("team").length) f.team = { key: { in: texts("team").map((k) => k.toUpperCase()) } };
  if (wants("mine", true)) f.assignee = { isMe: { eq: true } };
  if (wants("authored", true)) f.creator = { isMe: { eq: true } };
  return f;
}
function panelRow(n) {
  const type = typeOf(n.state.type);
  const l = look(type);
  return {
    id: n.identifier,
    url: n.url,
    icon: l.icon,
    tone: l.tone,
    values: {
      key: n.identifier,
      title: n.title,
      status: n.state.name,
      stage: STAGE[type] || "backlog",
      open: type !== "completed" && type !== "canceled",
      team: n.team && n.team.key,
      project: n.project ? n.project.name : undefined,
      priority: n.priorityLabel || undefined,
      assignee: n.assignee ? n.assignee.name : undefined,
      author: n.creator ? n.creator.name : undefined,
      mine: !!(n.assignee && n.assignee.isMe),
      authored: !!(n.creator && n.creator.isMe),
      updated: n.updatedAt,
    },
  };
}
/**
 * A panel asks: the 100 most recently updated tickets that match what its block wants equal (status,
 * stage, team, mine, authored, open), in one request; `hints`: only the names a panel can ask for.
 */
pervidere.sources.provide("issues", async (asked) => {
  if (!(await pervidere.secrets.has("api-key"))) return { rows: [], note: "Linear isn't connected. Open Linear in the activity bar and connect it." };
  if (asked && asked.hints) return { rows: [], hints: await panelNames() };
  const r = await ask(PANEL_ISSUES, { filter: panelFilter((asked && asked.where) || {}) });
  if (r.message) return { rows: [], note: r.message.description ? `${r.message.title}. ${r.message.description}` : r.message.title };
  const page = r.data.issues;
  const nodes = ((page && page.nodes) || []).filter((n) => n && typeof n.identifier === "string" && n.state);
  for (const n of nodes) known.set(n.identifier, { ...(known.get(n.identifier) || {}), identifier: n.identifier, title: n.title, url: n.url });
  return { rows: nodes.map(panelRow), ...(page.pageInfo && page.pageInfo.hasNextPage ? { note: "Showing the 100 most recently updated" } : {}) };
});

/** Markdown with the app's mention links back to plain `@Name` (a thread's prompt has no use for them). */
function plainMentions(s) {
  return String(s).replace(/\[(@[^\]\n]*)\]\(mention:[A-Za-z0-9:_.-]+\)/g, "$1");
}
