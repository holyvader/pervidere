import { hasControlChar, PLUGIN_ICONS, type PluginIcon, type PluginManifest, type PluginSourceDecl } from "./plugins.ts";

/*
 * Custom panels (Bart, 2026-12-30): a side view the user asks an assistant for. The assistant writes a
 * recipe, never a program: which of the app's data to show (a source of the catalogue below), how to
 * narrow, order and lay it out, in a fixed set of blocks. The app checks the recipe (`parsePanel`: anything
 * outside the format is refused, unknown keys too) and draws it with its own components, so a panel holds
 * no code, no address and no text drawn as a page. A row's link is the source's own, never the recipe's.
 * Pure: the servers, the viewer and the words told to an assistant (`PANEL_FORMAT`) all read this file.
 *
 * Stage 2: a plugin's data sources (plugin.json `contributes.sources`, API v5) join the catalogue as
 * `plugin:<plugin>/<source>` (`pluginPanelSources`). The functions below take the catalogue to read; left
 * out, it is the app's own. A plugin's rows are its declared fields and nothing else.
 */

export const PANEL_VERSION = 1;
export const PANEL_LIMITS = {
  /** A panel's file, in bytes. */
  file: 32 * 1024,
  blocks: 12,
  title: 60,
  description: 200,
  heading: 120,
  note: 300,
  blockTitle: 80,
  empty: 120,
  /** Rows one block shows. */
  rows: 200,
  rowsDefault: 50,
  columns: 6,
  counts: 6,
  /** Switches one block shows. */
  switches: 12,
  /** Buttons one block shows. */
  buttons: 8,
  countLabel: 40,
  /** Fields one `where` tests. */
  where: 6,
  /** Values one test lists. */
  values: 20,
  value: 200,
  /** Values of one field told to an assistant as what it holds now (a tracker's statuses). */
  hints: 40,
  hint: 60,
  /** Panels listed (the project's, then the user's). */
  list: 100,
  /** What the user asks for, in characters. */
  ask: 4000,
} as const;

/** A panel's name is its file's: `<name>.json`. */
export const PANEL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type PanelValue = string | number | boolean;
export type PanelFieldType = "text" | "number" | "boolean" | "time" | "choice";
export interface PanelField {
  id: string;
  label: string;
  type: PanelFieldType;
  /** A `choice` field's values. */
  choices?: readonly string[];
  /** What it is, when the label doesn't say. */
  says?: string;
}
/** What a row is: it decides how the row is drawn, what a click opens and which right-click menu it has. */
export type PanelRowKind = "request" | "branch" | "file" | "test" | "script" | "plugin";
export interface PanelSource {
  id: string;
  title: string;
  /** What it lists, told to the assistant and shown when a block has no rows. */
  says: string;
  row: PanelRowKind;
  fields: readonly PanelField[];
  /** The order its rows come in when a block names none. */
  sort: PanelSort;
  /** A plugin's source: whose it is, which of its fields draw a row, and the view whose tab a click opens. */
  plugin?: { id: string; name: string; source: string; row: PluginSourceDecl["row"]; view?: string };
}

const text = (id: string, label: string, says?: string): PanelField => ({ id, label, type: "text", ...(says ? { says } : {}) });
const num = (id: string, label: string, says?: string): PanelField => ({ id, label, type: "number", ...(says ? { says } : {}) });
const bool = (id: string, label: string, says?: string): PanelField => ({ id, label, type: "boolean", ...(says ? { says } : {}) });
const time = (id: string, label: string): PanelField => ({ id, label, type: "time" });
const choice = (id: string, label: string, choices: readonly string[]): PanelField => ({ id, label, type: "choice", choices });

/** The catalogue: every source a panel can read. A new one is one more entry here and its reader in the viewer (lib/panelSources.ts). */
export const PANEL_SOURCES: readonly PanelSource[] = [
  {
    id: "git.requests",
    title: "Merge requests",
    says: "the open pull requests (GitHub) or merge requests (GitLab) of the project's repository",
    row: "request",
    sort: { by: "updated", desc: true },
    fields: [
      num("number", "Number"),
      text("title", "Title"),
      text("author", "Author"),
      text("branch", "Branch", "the branch it comes from"),
      text("target", "Into", "the branch it merges into"),
      bool("draft", "Draft"),
      choice("ci", "CI", ["passed", "failed", "running", "pending", "canceled", "skipped"]),
      num("comments", "Comments"),
      time("updated", "Updated"),
      time("created", "Opened"),
      bool("mine", "Mine", "the user opened it"),
      bool("review", "Review asked", "the user is asked to review it"),
    ],
  },
  {
    id: "git.branches",
    title: "Branches",
    says: "the repository's branches, local and remote",
    row: "branch",
    sort: { by: "date", desc: true },
    fields: [
      text("name", "Branch"),
      bool("current", "Checked out"),
      bool("remote", "Remote", "a remote's branch, not a local one"),
      text("author", "Author", "who wrote its newest commit"),
      text("subject", "Last commit"),
      time("date", "Last commit at"),
      text("upstream", "Upstream"),
      num("ahead", "Ahead", "commits ahead of its upstream"),
      num("behind", "Behind", "commits behind its upstream"),
      bool("gone", "Upstream gone", "its upstream was deleted"),
      bool("mine", "Mine", "the user wrote its newest commit"),
    ],
  },
  {
    id: "git.changes",
    title: "Changed files",
    says: "the files changed in the working tree, as the Changes view lists them",
    row: "file",
    sort: { by: "path" },
    fields: [text("path", "File"), text("folder", "Folder"), choice("status", "Change", ["added", "modified", "deleted", "renamed", "untracked"]), num("additions", "Added lines"), num("deletions", "Removed lines")],
  },
  {
    id: "tests.results",
    title: "Tests",
    says: "the results of the tests run in the app, one row per test",
    row: "test",
    sort: { by: "file" },
    fields: [text("name", "Test"), text("file", "File"), choice("status", "Result", ["passed", "failed", "skipped", "todo"]), num("duration", "Milliseconds"), bool("flaky", "Flaky", "it failed, then passed when tried again")],
  },
  {
    id: "scripts",
    title: "Scripts",
    says: "the scripts of the project's package.json, and how each one's last run in the app went",
    row: "script",
    sort: { by: "name" },
    fields: [text("name", "Script"), text("command", "Command"), choice("state", "State", ["idle", "running", "exited", "failed", "stopped"]), text("address", "Address", "the local address it printed, a dev server's")],
  },
];
export const panelSource = (id: string, sources: readonly PanelSource[] = PANEL_SOURCES): PanelSource | undefined => sources.find((s) => s.id === id);

/** A plugin source's name in a recipe. */
export const pluginSourceId = (plugin: string, source: string) => `plugin:${plugin}/${source}`;
/** The sources the given plugins declare, as catalogue entries (the manifest was checked when the plugin was read). */
export function pluginPanelSources(plugins: readonly { id: string; manifest?: PluginManifest }[]): PanelSource[] {
  return plugins.flatMap((p) =>
    (p.manifest?.contributes?.sources ?? []).map((d): PanelSource => {
      const view = d.view && p.manifest!.contributes?.views?.some((v) => v.id === d.view && v.tabs) ? d.view : undefined;
      return {
        id: pluginSourceId(p.id, d.id),
        title: `${p.manifest!.name}: ${d.title}`,
        says: `${d.says} (from the ${p.manifest!.name} plugin)`,
        row: "plugin",
        fields: d.fields.map((f) => ({ id: f.id, label: f.label, type: f.type, ...(f.type === "choice" ? { choices: f.choices ?? [] } : {}), ...(f.says ? { says: f.says } : {}) })),
        sort: d.sort ?? { by: d.row.label },
        plugin: { id: p.id, name: p.manifest!.name, source: d.id, row: d.row, ...(view ? { view } : {}) },
      };
    }),
  );
}
const fieldOf = (s: PanelSource, id: string) => s.fields.find((f) => f.id === id);

/** One field's test: a value (or any of several), or one of the words below. */
export type PanelTest = PanelValue | PanelValue[] | { not: PanelValue | PanelValue[] } | { contains: string } | { over: number } | { under: number } | { newer: string } | { older: string };
export type PanelWhere = Record<string, PanelTest>;
export interface PanelSort {
  by: string;
  desc?: boolean;
}
interface Query {
  source: string;
  where?: PanelWhere;
}
export interface PanelHeading {
  type: "heading";
  text: string;
  note?: string;
}
export interface PanelList extends Query {
  type: "list";
  title?: string;
  sort?: PanelSort;
  limit?: number;
  /** A field: rows with the same value sit under one heading. */
  group?: string;
  /** What it says with no rows. */
  empty?: string;
}
export interface PanelTable extends Query {
  type: "table";
  title?: string;
  columns: string[];
  sort?: PanelSort;
  limit?: number;
  empty?: string;
}
export interface PanelCount {
  type: "count";
  items: (Query & { label: string })[];
}
/** Some of the app's own switches (stage 3): the recipe only names which; the app has their names and what they do. */
export interface PanelSwitches {
  type: "switches";
  title?: string;
  items: string[];
}
/** Buttons for some of the app's own commands: the recipe only names which; the app has their names and what they run. */
export interface PanelButtons {
  type: "buttons";
  title?: string;
  items: string[];
}
export type PanelBlock = PanelHeading | PanelList | PanelTable | PanelCount | PanelSwitches | PanelButtons;
export const PANEL_BLOCKS: readonly PanelBlock["type"][] = ["heading", "list", "table", "count", "switches", "buttons"];

/**
 * The settings a panel may show as a switch (Bart, 2026-12-30: "switches from the settings … without
 * sacrificing security"). Each is a switch of Settings, under the same name and in the same section, that
 * only changes how the app looks or what it tells you. The viewer binds each to its store
 * (lib/panelSwitches.ts); a test keeps the names equal to the Settings dialog's.
 */
export interface PanelSwitch {
  id: string;
  /** The Settings section it is in. */
  section: string;
  /** Its name in Settings: what the panel shows. */
  label: string;
  /** For the assistant: what it does, in one line. */
  says: string;
}
export const PANEL_SWITCHES: readonly PanelSwitch[] = [
  { id: "theme-sync", section: "Appearance", label: "Match the system's light / dark", says: "the app's theme follows the system's light or dark mode" },
  { id: "watch", section: "Project", label: "Follow file changes", says: "saved changes re-read the project in the background" },
  { id: "packages", section: "Project", label: "Tell me when packages are outdated", says: "a notice when package.json or the lockfile differ from what is installed" },
  { id: "packages-subfolders", section: "Project", label: "Look in subfolders", says: "outdated packages are also looked for in subfolders with a lockfile" },
  { id: "what-changed", section: "Updates", label: "Show What changed after syncing", says: "after a pull or merge brings new commits, the app shows what changed" },
  { id: "what-changed-outside", section: "Updates", label: "Also after syncing outside the app", says: "What changed also shows after a pull in a terminal or another tool" },
  { id: "what-changed-chip", section: "Updates", label: "Status bar chip", says: "the status bar keeps a chip that opens What changed" },
  { id: "animate", section: "Diagram", label: "Animate relations", says: "relations in the diagram are animated" },
  { id: "with-file", section: "Diagram", label: "Add with their file", says: "an element added to the diagram comes with its file" },
  { id: "assets", section: "Diagram", label: "Asset files", says: "the diagram shows CSS, images and JSON files" },
  { id: "code-wrap", section: "Editor", label: "Wrap long lines", says: "long lines of code wrap" },
  { id: "code-sticky", section: "Editor", label: "Sticky scroll", says: "the line of the function you are in stays on top while you scroll" },
  { id: "preview-tabs", section: "Editor", label: "Preview tabs", says: "a single click opens a file in a tab the next click reuses" },
  { id: "follow-file", section: "Editor", label: "Follow the open file", says: "the tree and the details show the file in the editor" },
];
/**
 * Settings switches a panel never shows, with why: each lets an assistant or the project do more by itself,
 * or makes the app say less about what it should (and one that is kept per project). A recipe that names one
 * is refused, in these words.
 */
export const PANEL_SWITCHES_HELD: Readonly<Record<string, string>> = {
  "allow-bypass": "it lets an assistant run commands and edit without asking",
  "contracts-after-turn": "it changes what is sent to an assistant",
  "contracts-run-tests": "it lets tests run without asking",
  "suggest-next": "it makes extra requests to an assistant",
  "notify-waiting": "it needs the system's permission",
  "update-check": "it stops the app looking for updates",
  "format-on-save": "it runs the project's formatter",
  // not a risk: it is kept for each project, and a panel's switch has no project of its own yet
  "inside-files": "it is set for each project",
};
/**
 * The commands a panel may show as a button (Bart, 2026-12-30, the canvas "Custom panels: buttons, sharing,
 * ready-made panels", pick B). Each is a command of the command palette, run exactly as the palette runs it,
 * under the app's own name. `look` shows a view, opens a dialog that still asks, or moves you: it changes
 * nothing in the project. `run` starts something the project defines (its tests, its formatter) or reaches
 * its remote: only in a project you trust. The viewer finds each in the palette's list
 * (lib/panelCommands.ts); a test keeps every command of the palette in this list or in the held-back one.
 */
export interface PanelCommand {
  id: string;
  group: "look" | "run";
  /** Its name in the command palette: shown while the palette doesn't offer it (then it is dimmed). */
  label: string;
  /** When the palette doesn't offer it: what it waits for. */
  needs?: string;
}
const look = (id: string, label: string, needs?: string): PanelCommand => ({ id, group: "look", label, ...(needs ? { needs } : {}) });
const runs = (id: string, label: string, needs?: string): PanelCommand => ({ id, group: "run", label, ...(needs ? { needs } : {}) });
const A_FILE = "a file open in Code";
const A_REPO = "a Git repository";
const TESTS = "a project with tests";
const COVERAGE = "a coverage run";
export const PANEL_COMMANDS: readonly PanelCommand[] = [
  look("side.explorer", "View: Explorer"),
  look("side.search", "Search: Find in Files"),
  look("side.changes", "View: Changes"),
  look("overview.show", "Overview: Show"),
  look("side.toggle", "View: Toggle Side Panel"),
  look("details.toggle", "View: Toggle the Right Sidebar"),
  look("panel.toggle", "View: Toggle Panel"),
  look("panel.problems", "View: Problems"),
  look("panel.usages", "View: Usages"),
  look("notifications.show", "View: Notifications", "a flow that told you something"),
  look("panel.git", "View: Git Log", A_REPO),
  look("panel.scripts", "View: Scripts"),
  look("panel.terminal", "View: Terminal"),
  look("view.appRoot", "View: Open App Root in the Render Tree"),
  look("beside.code", "View: Open Code to the Side", "an element picked in a view"),
  look("tests.show", "Tests: Show", TESTS),
  look("contracts.show", "Contracts: Show"),
  look("flows.show", "Flows: Show"),
  look("agents.show", "Agents: Show"),
  look("skills.show", "Skills: Show"),
  look("git.allChanges", "Git: Show All Changes", "changed files"),
  look("git.whatChanged", "Git: What Changed in the Last Sync", "a sync that brought commits"),
  look("git.requests", "Git: Show Pull Requests", "a repository on GitHub or GitLab"),
  look("git.goTo", "Git: Go to Commit…", A_REPO),
  look("git.blame", "Git: Annotate with Blame", A_FILE),
  look("compare.open", "Compare: Branch or Pull Request…", A_REPO),
  look("compare.flip", "Compare: Switch to the Comparison", "a comparison"),
  look("go.file", "Go: File…"),
  look("go.recent", "Go: Recent Files…"),
  look("go.symbol", "Go: Symbol in the Project…"),
  look("go.symbolInFile", "Go: Symbol in This File…", A_FILE),
  look("go.line", "Go: Line…", A_FILE),
  look("go.back", "Go: Back", "somewhere to go back to"),
  look("go.forward", "Go: Forward", "somewhere to go forward to"),
  look("code.find", "Code: Find in This File", A_FILE),
  look("code.usages", "Code: Find Usages", A_FILE),
  look("code.declaration", "Go: Declaration", A_FILE),
  look("code.typeDefinition", "Go: Type Definition", A_FILE),
  look("code.implementation", "Go: Implementation", A_FILE),
  look("code.foldAll", "Code: Fold All", A_FILE),
  look("code.unfoldAll", "Code: Unfold All", A_FILE),
  look("code.split", "Code: Split Editor", A_FILE),
  look("code.reopen", "Tab: Reopen Closed", "a closed tab"),
  look("tab.next", "Tab: Next", "two open tabs"),
  look("tab.previous", "Tab: Previous", "two open tabs"),
  look("tab.keep", "Tab: Keep Open", "a preview tab"),
  look("tab.pin", "Tab: Pin", A_FILE),
  look("coverage.toggle", "Coverage: Toggle the lens", COVERAGE),
  look("coverage.all", "Coverage: Show all code", COVERAGE),
  look("coverage.changed", "Coverage: Show changed lines only", COVERAGE),
  look("coverage.next", "Coverage: Next uncovered", COVERAGE),
  look("coverage.splitTree", "Coverage: Side by side with the Render tree", COVERAGE),
  look("coverage.splitCalls", "Coverage: Side by side with the Call tree", COVERAGE),
  look("coverage.comparePrevious", "Coverage: Compare with the previous run", "two coverage runs"),
  look("coverage.compareChoose", "Coverage: Compare runs…", "two coverage runs"),
  look("diagram.add", "Diagram: Add Elements…"),
  look("preview.window", "Live preview: Move to a New Window", "the Live preview"),
  look("help.welcome", "Help: Welcome"),
  look("help.whatsNew", "Help: What's New"),
  look("help.tour", "Help: Tour of Pervidere"),
  look("help.viewKeys", "Help: Keys for This View", "a view with keys of its own"),
  look("settings", "Preferences: Open Settings"),
  runs("tests.runAll", "Tests: Run all", TESTS),
  runs("tests.runAllCoverage", "Tests: Run all with coverage", TESTS),
  runs("tests.runFailed", "Tests: Run failed", "a failed test"),
  runs("tests.runChanged", "Tests: Run tests for my changes", "changed files with tests"),
  runs("tests.runFile", "Tests: Run tests for this file", "a file with tests open in Code"),
  runs("tests.stop", "Tests: Stop", "a test run"),
  runs("tests.refresh", "Tests: Refresh tests", TESTS),
  runs("tests.toggleWatch", "Tests: Toggle watch", TESTS),
  runs("tests.toggleWatchCoverage", "Tests: Toggle watch with coverage", TESTS),
  runs("contracts.checkAll", "Contracts: Check all", "a project with contracts"),
  runs("git.fetch", "Git: Fetch", "a repository with a remote"),
  runs("file.save", "File: Save", "unsaved changes"),
  runs("file.saveAll", "File: Save All", "unsaved changes"),
  runs("code.format", "Code: Format Document", A_FILE),
  runs("code.imports", "Code: Organize Imports", A_FILE),
];
/** Why a command is never a button, by what it does; a recipe that names one is refused in these words. */
export const PANEL_COMMANDS_WHY = {
  history: "it changes the repository's history or sends your work out: use the Changes panel or the Git menu",
  closes: "it closes what you have open",
  starts: "it starts a program of its own",
  assistant: "it starts or changes an assistant",
  reach: "it changes what the app may reach or install",
  code: "it rewrites code",
  setting: "it is a setting: a panel shows it as a switch",
} as const;
export const PANEL_COMMANDS_HELD: Readonly<Record<string, keyof typeof PANEL_COMMANDS_WHY>> = {
  "git.commit": "history",
  "git.commitPush": "history",
  "git.pull": "history",
  "git.switch": "history",
  "git.newBranch": "history",
  "git.init": "history",
  "git.clone": "history",
  "git.attachTicket": "history",
  "project.close": "closes",
  "tab.close": "closes",
  "tab.closeAll": "closes",
  "tab.closeOthers": "closes",
  "tab.closeSaved": "closes",
  "terminal.new": "starts",
  "tests.debugFile": "starts",
  "coverage.keep": "starts",
  claude: "assistant",
  "claude.thread": "assistant",
  "claude.follow": "assistant",
  "claude.lite": "assistant",
  "theme.new": "assistant",
  "contracts.write": "assistant",
  "project.connect": "assistant",
  "mcp.manage": "reach",
  "plugins.manage": "reach",
  "project.trust": "reach",
  "project.backends": "reach",
  "app.checkUpdates": "reach",
  "code.rename": "code",
  "code.replace": "code",
  "code.wrap": "setting",
};
export const panelCommand = (id: string): PanelCommand | undefined => PANEL_COMMANDS.find((c) => c.id === id);
/** Why `id` can't be a button, or nothing when it can. Scripts, plugins' commands and anything unknown: never. */
export function panelCommandRefusal(id: string): string | undefined {
  if (panelCommand(id)) return undefined;
  const held = Object.hasOwn(PANEL_COMMANDS_HELD, id) ? PANEL_COMMANDS_HELD[id] : undefined;
  if (held) return `"${id}" is never a button because ${PANEL_COMMANDS_WHY[held]}`;
  if (/^script\./.test(id)) return `"${id.slice(0, 40)}" is never a button because it runs a script: use the Scripts panel`;
  return `"${id.slice(0, 40)}" isn't a command a button can run`;
}

export const panelSwitch = (id: string): PanelSwitch | undefined => PANEL_SWITCHES.find((s) => s.id === id);
/** The icons a panel can have in the side bar: the plugins' set. */
export const PANEL_ICONS: readonly PluginIcon[] = PLUGIN_ICONS;

export interface Panel {
  version: typeof PANEL_VERSION;
  name: string;
  title: string;
  icon?: PluginIcon;
  description?: string;
  blocks: PanelBlock[];
}

/** A saved panel as the servers list it (GET /api/panels): the recipe, or why its file can't be used. */
export type PanelEntry = {
  name: string;
  scope: "project" | "user";
  /** A short mark of the file's text: another one means the file changed (a pull, a teammate, your own change). */
  digest?: string;
  /** A project's panel in a Git repository: who committed its file last, and when (ISO). Not there while it is uncommitted. */
  by?: string;
  when?: string;
} & ({ panel: Panel } | { invalid: string });
export interface PanelFiles {
  panels: PanelEntry[];
  truncated?: true;
}

/** One row of a source: its fields' values, and the address the source itself gave for it. */
export interface PanelRow {
  id: string;
  values: Record<string, PanelValue | undefined>;
  url?: string;
}

// ── checking a recipe ───────────────────────────────────────────────────────────────────────────

// eslint-disable-next-line no-control-regex -- a text with control characters is refused
const CONTROL = /[\0-\x1f\x7f]/;
const AGE = /^(\d{1,4})([hdw])$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isValue = (v: unknown): v is PanelValue => (typeof v === "string" && v.length <= PANEL_LIMITS.value && !CONTROL.test(v)) || (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean";
const list = (names: readonly string[]) => names.join(", ");

/** A panel's file name from its title: "My day!" → "my-day". */
export function panelNameOf(title: string): string {
  const name = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return name || "panel";
}

/**
 * A recipe made safe, or everything wrong with it, each in words that say where and what it should be.
 * Strict on purpose: a key the format doesn't have is a problem, never ignored, so nothing rides along.
 */
export function parsePanel(v: unknown, sources: readonly PanelSource[] = PANEL_SOURCES): Panel | string[] {
  const problems: string[] = [];
  const bad = (what: string, wants: string) => void problems.push(`${what} should be ${wants}`);
  if (!isObj(v)) return ["The panel should be one JSON object"];
  const keys = (o: Record<string, unknown>, known: readonly string[], where: string) => {
    for (const k of Object.keys(o)) if (!known.includes(k)) problems.push(`${where} has "${k.slice(0, 40)}", which a panel doesn't have: only ${list(known)}`);
  };
  const line = (o: Record<string, unknown>, key: string, max: number, where: string, need = false): string | undefined => {
    const s = o[key];
    if (s === undefined && !need) return undefined;
    if (typeof s !== "string" || !s.trim() || s.length > max || CONTROL.test(s)) return void bad(`${where} "${key}"`, `one line of text, up to ${max} characters`);
    return s.trim();
  };
  keys(v, ["version", "name", "title", "icon", "description", "blocks"], "The panel");
  if (v.version !== undefined && v.version !== PANEL_VERSION) bad('"version"', String(PANEL_VERSION));
  if (typeof v.name !== "string" || !PANEL_NAME.test(v.name)) bad('"name"', "lowercase letters, digits and dashes, starting with a letter or digit");
  const title = line(v, "title", PANEL_LIMITS.title, "The panel's", true);
  const description = line(v, "description", PANEL_LIMITS.description, "The panel's");
  if (v.icon !== undefined && !PANEL_ICONS.includes(v.icon as PluginIcon)) bad('"icon"', `one of ${list(PANEL_ICONS)}`);
  const blocks: PanelBlock[] = [];
  if (!Array.isArray(v.blocks) || !v.blocks.length || v.blocks.length > PANEL_LIMITS.blocks) bad('"blocks"', `a list of 1 to ${PANEL_LIMITS.blocks} blocks`);
  else
    v.blocks.forEach((b, i) => {
      const at = `Block ${i + 1}`;
      if (!isObj(b) || !PANEL_BLOCKS.includes(b.type as PanelBlock["type"])) return bad(`${at}'s "type"`, `one of ${list(PANEL_BLOCKS)}`);
      const where = `${at} (${String(b.type)})`;
      const query = (o: Record<string, unknown>, w: string): Query | undefined => {
        const source = typeof o.source === "string" ? panelSource(o.source, sources) : undefined;
        if (!source) return void bad(`${w}'s "source"`, `one of ${list(sources.map((s) => s.id))}`);
        const tests = whereOf(o.where, source, w, problems);
        return { source: source.id, ...(tests ? { where: tests } : {}) };
      };
      const shape = (o: Record<string, unknown>, source: PanelSource) => {
        const sort = sortOf(o.sort, source, where, problems);
        const limit = o.limit;
        if (limit !== undefined && !(typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= PANEL_LIMITS.rows)) bad(`${where}'s "limit"`, `a whole number from 1 to ${PANEL_LIMITS.rows}`);
        const empty = line(o, "empty", PANEL_LIMITS.empty, `${where}'s`);
        const heading = line(o, "title", PANEL_LIMITS.blockTitle, `${where}'s`);
        return { ...(heading ? { title: heading } : {}), ...(sort ? { sort } : {}), ...(typeof limit === "number" ? { limit } : {}), ...(empty ? { empty } : {}) };
      };
      if (b.type === "heading") {
        keys(b, ["type", "text", "note"], where);
        const words = line(b, "text", PANEL_LIMITS.heading, `${where}'s`, true);
        const note = line(b, "note", PANEL_LIMITS.note, `${where}'s`);
        if (words) blocks.push({ type: "heading", text: words, ...(note ? { note } : {}) });
      } else if (b.type === "list") {
        keys(b, ["type", "source", "title", "where", "sort", "limit", "group", "empty"], where);
        const q = query(b, where);
        if (!q) return;
        const source = panelSource(q.source, sources)!;
        if (b.group !== undefined && !(typeof b.group === "string" && fieldOf(source, b.group))) bad(`${where}'s "group"`, `a field of ${source.id}: ${list(source.fields.map((f) => f.id))}`);
        blocks.push({ type: "list", ...q, ...shape(b, source), ...(typeof b.group === "string" && fieldOf(source, b.group) ? { group: b.group } : {}) });
      } else if (b.type === "table") {
        keys(b, ["type", "source", "title", "where", "sort", "limit", "columns", "empty"], where);
        const q = query(b, where);
        if (!q) return;
        const source = panelSource(q.source, sources)!;
        const columns = Array.isArray(b.columns) ? b.columns.filter((c): c is string => typeof c === "string" && !!fieldOf(source, c)) : [];
        if (!Array.isArray(b.columns) || !b.columns.length || b.columns.length > PANEL_LIMITS.columns || columns.length !== b.columns.length || new Set(columns).size !== columns.length)
          bad(`${where}'s "columns"`, `1 to ${PANEL_LIMITS.columns} different fields of ${source.id}: ${list(source.fields.map((f) => f.id))}`);
        blocks.push({ type: "table", ...q, columns, ...shape(b, source) });
      } else if (b.type === "switches") {
        keys(b, ["type", "title", "items"], where);
        const heading = line(b, "title", PANEL_LIMITS.blockTitle, `${where}'s`);
        if (!Array.isArray(b.items) || !b.items.length || b.items.length > PANEL_LIMITS.switches) return bad(`${where}'s "items"`, `a list of 1 to ${PANEL_LIMITS.switches} of the app's switches: ${list(PANEL_SWITCHES.map((x) => x.id))}`);
        const items: string[] = [];
        b.items.forEach((it, k) => {
          const w = `${where}, switch ${k + 1}`;
          // the recipe names a switch and nothing else: no label, no value, no key of its own
          if (typeof it !== "string") return bad(w, `the name of one of the app's switches, as text: ${list(PANEL_SWITCHES.map((x) => x.id))}`);
          const held = Object.hasOwn(PANEL_SWITCHES_HELD, it) ? PANEL_SWITCHES_HELD[it] : undefined;
          if (held) return void problems.push(`${w} is "${it}", which a panel never shows because ${held}: it stays in Settings`);
          if (!panelSwitch(it)) return bad(w, `one of ${list(PANEL_SWITCHES.map((x) => x.id))}, not "${it.slice(0, 40)}"`);
          if (items.includes(it)) return void problems.push(`${w} is "${it}" again: a switch is shown once in a block`);
          items.push(it);
        });
        blocks.push({ type: "switches", ...(heading ? { title: heading } : {}), items });
      } else if (b.type === "buttons") {
        keys(b, ["type", "title", "items"], where);
        const heading = line(b, "title", PANEL_LIMITS.blockTitle, `${where}'s`);
        if (!Array.isArray(b.items) || !b.items.length || b.items.length > PANEL_LIMITS.buttons) return bad(`${where}'s "items"`, `a list of 1 to ${PANEL_LIMITS.buttons} of the app's commands, by name`);
        const items: string[] = [];
        b.items.forEach((it, k) => {
          const w = `${where}, button ${k + 1}`;
          // the recipe names a command and nothing else: no label, no arguments, no chain
          if (typeof it !== "string") return bad(w, "the name of one of the app's commands, as text");
          const refused = panelCommandRefusal(it);
          if (refused) return void problems.push(`${w}: ${refused}`);
          if (items.includes(it)) return void problems.push(`${w} is "${it}" again: a command is one button in a block`);
          items.push(it);
        });
        blocks.push({ type: "buttons", ...(heading ? { title: heading } : {}), items });
      } else {
        keys(b, ["type", "items"], where);
        if (!Array.isArray(b.items) || !b.items.length || b.items.length > PANEL_LIMITS.counts) return bad(`${where}'s "items"`, `a list of 1 to ${PANEL_LIMITS.counts} counts`);
        const items: PanelCount["items"] = [];
        b.items.forEach((it, k) => {
          const w = `${where}, count ${k + 1}`;
          if (!isObj(it)) return bad(w, 'an object with "label" and "source"');
          keys(it, ["label", "source", "where"], w);
          const label = line(it, "label", PANEL_LIMITS.countLabel, `${w}'s`, true);
          const q = query(it, w);
          if (label && q) items.push({ label, ...q });
        });
        blocks.push({ type: "count", items });
      }
    });
  if (problems.length) return problems.slice(0, 20);
  return { version: PANEL_VERSION, name: v.name as string, title: title!, ...(v.icon ? { icon: v.icon as PluginIcon } : {}), ...(description ? { description } : {}), blocks };
}

function sortOf(v: unknown, source: PanelSource, where: string, problems: string[]): PanelSort | undefined {
  if (v === undefined) return undefined;
  const fields = list(source.fields.map((f) => f.id));
  if (!isObj(v) || typeof v.by !== "string" || !fieldOf(source, v.by) || (v.desc !== undefined && typeof v.desc !== "boolean") || Object.keys(v).some((k) => k !== "by" && k !== "desc")) {
    problems.push(`${where}'s "sort" should be {"by": a field of ${source.id}, "desc": true or false}; the fields are ${fields}`);
    return undefined;
  }
  return { by: v.by, ...(v.desc ? { desc: true } : {}) };
}

function whereOf(v: unknown, source: PanelSource, where: string, problems: string[]): PanelWhere | undefined {
  if (v === undefined) return undefined;
  const bad = (what: string, wants: string) => void problems.push(`${what} should be ${wants}`);
  if (!isObj(v) || Object.keys(v).length > PANEL_LIMITS.where) return void bad(`${where}'s "where"`, `an object of up to ${PANEL_LIMITS.where} fields and what each must be`);
  const out: PanelWhere = {};
  for (const [id, t] of Object.entries(v)) {
    const f = fieldOf(source, id);
    const at = `${where}'s "where"."${id.slice(0, 40)}"`;
    if (!f) {
      bad(`${where}'s "where"`, `about fields of ${source.id} only (${list(source.fields.map((x) => x.id))}); it has "${id.slice(0, 40)}"`);
      continue;
    }
    const fits = (x: unknown): x is PanelValue =>
      isValue(x) && (f.type === "number" ? typeof x === "number" : f.type === "boolean" ? typeof x === "boolean" : f.type === "choice" ? typeof x === "string" && f.choices!.includes(x) : typeof x === "string");
    const kind = f.type === "number" ? "a number" : f.type === "boolean" ? "true or false" : f.type === "choice" ? `one of ${list(f.choices!)}` : "text";
    const many = (x: unknown): x is PanelValue[] => Array.isArray(x) && x.length > 0 && x.length <= PANEL_LIMITS.values && x.every(fits);
    if (fits(t) || many(t)) {
      if (f.type === "time") bad(at, '{"newer": "7d"} or {"older": "2w"} (a number, then h, d or w)');
      else out[id] = t;
      continue;
    }
    const word = isObj(t) && Object.keys(t).length === 1 ? Object.keys(t)[0]! : "";
    const val = isObj(t) ? t[word] : undefined;
    if (word === "not" && f.type !== "time" && (fits(val) || many(val))) out[id] = { not: val };
    else if (word === "contains" && f.type === "text" && typeof val === "string" && !!val && isValue(val)) out[id] = { contains: val };
    else if ((word === "over" || word === "under") && f.type === "number" && typeof val === "number" && Number.isFinite(val)) out[id] = word === "over" ? { over: val } : { under: val };
    else if ((word === "newer" || word === "older") && f.type === "time" && typeof val === "string" && AGE.test(val)) out[id] = word === "newer" ? { newer: val } : { older: val };
    else
      bad(
        at,
        f.type === "time"
          ? '{"newer": "7d"} or {"older": "2w"} (a number, then h, d or w)'
          : f.type === "number"
            ? 'a number, a list of numbers, {"not": …}, {"over": n} or {"under": n}'
            : f.type === "text"
              ? 'text, a list of texts, {"not": …} or {"contains": "…"}'
              : `${kind}, a list of them, or {"not": …}`,
      );
  }
  return Object.keys(out).length ? out : undefined;
}

/** A panel's file, as the app writes it. */
export const panelText = (p: Panel) => `${JSON.stringify(p, null, 2)}\n`;

/** The JSON in an assistant's answer: the whole answer, or what a code fence or the outermost braces hold. Undefined: none. */
export function panelAnswer(answer: string): unknown {
  const tries = [answer.trim(), /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(answer)?.[1] ?? "", answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)];
  for (const t of tries) {
    if (!t.startsWith("{")) continue;
    try {
      return JSON.parse(t);
    } catch {
      // the next way
    }
  }
  return undefined;
}

// ── reading rows the way a block asks ──────────────────────────────────────────────────────────

const same = (a: PanelValue | undefined, b: PanelValue) => (typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b);
const ageMs = (age: string) => {
  const m = AGE.exec(age);
  return m ? Number(m[1]) * { h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as "h" | "d" | "w"] : 0;
};

/** Whether a row passes every test (a field the row doesn't have fails all but `not`). */
export function passes(row: PanelRow, where: PanelWhere | undefined, now = Date.now()): boolean {
  if (!where) return true;
  return Object.entries(where).every(([id, t]) => {
    const v = row.values[id];
    const any = (x: PanelValue | PanelValue[]) => (Array.isArray(x) ? x : [x]).some((one) => same(v, one));
    if (!isObj(t)) return any(t as PanelValue | PanelValue[]);
    if ("not" in t) return !any(t.not);
    if ("contains" in t) return typeof v === "string" && v.toLowerCase().includes(t.contains.toLowerCase());
    if ("over" in t) return typeof v === "number" && v > t.over;
    if ("under" in t) return typeof v === "number" && v < t.under;
    const at = typeof v === "string" ? Date.parse(v) : Number.NaN;
    if (Number.isNaN(at)) return false;
    return "newer" in t ? now - at <= ageMs(t.newer) : now - at > ageMs(t.older);
  });
}

function order(a: PanelValue | undefined, b: PanelValue | undefined): number {
  // what has no value goes last, whichever way the rest goes
  if (a === undefined || b === undefined) return 0;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(b) - Number(a);
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** The rows a block shows: those that pass, in its order (else the source's), up to its limit. `more`: how many the limit left out. */
export function panelRows(rows: readonly PanelRow[], q: { source: string; where?: PanelWhere; sort?: PanelSort; limit?: number }, now = Date.now(), sources: readonly PanelSource[] = PANEL_SOURCES): { rows: PanelRow[]; more: number } {
  const sort = q.sort ?? panelSource(q.source, sources)?.sort;
  const kept = rows.filter((r) => passes(r, q.where, now));
  if (sort) {
    const have = kept.filter((r) => r.values[sort.by] !== undefined).sort((a, b) => order(a.values[sort.by], b.values[sort.by]) * (sort.desc ? -1 : 1));
    kept.splice(0, kept.length, ...have, ...kept.filter((r) => r.values[sort.by] === undefined));
  }
  const limit = Math.min(q.limit ?? PANEL_LIMITS.rowsDefault, PANEL_LIMITS.rows);
  return { rows: kept.slice(0, limit), more: Math.max(0, kept.length - limit) };
}

/** A list's rows under their group's heading, in the order the groups first appear. */
export function panelGroups(rows: readonly PanelRow[], group: string | undefined): { label?: string; rows: PanelRow[] }[] {
  if (!group) return rows.length ? [{ rows: [...rows] }] : [];
  const out = new Map<string, PanelRow[]>();
  for (const r of rows) {
    const v = r.values[group];
    const label = v === undefined || v === "" ? "None" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
    out.set(label, [...(out.get(label) ?? []), r]);
  }
  return [...out].map(([label, rs]) => ({ label, rows: rs }));
}

/** The sources a panel reads, each once. */
export const panelSourcesOf = (p: Panel): string[] => [...new Set(p.blocks.flatMap((b) => (b.type === "heading" || b.type === "switches" || b.type === "buttons" ? [] : b.type === "count" ? b.items.map((i) => i.source) : [b.source])))];

// ── what an assistant is told ──────────────────────────────────────────────────────────────────

/** What some text fields hold now, by source then field (a tracker's statuses and projects): told to an assistant so it can name them. */
export type PanelHints = Record<string, Record<string, string[]>>;
/** Hints made safe: only text fields of the given sources, one-line values, capped. Anything else is dropped. */
export function panelHints(v: unknown, sources: readonly PanelSource[]): PanelHints {
  const out: PanelHints = {};
  if (!isObj(v)) return out;
  for (const s of sources) {
    const of = v[s.id];
    if (!isObj(of)) continue;
    for (const f of s.fields) {
      const vals = of[f.id];
      if (f.type !== "text" || !Array.isArray(vals)) continue;
      const kept = [...new Set(vals.filter((x): x is string => typeof x === "string" && !!x.trim() && x.length <= PANEL_LIMITS.hint && !hasControlChar(x) && !x.includes('"')).map((x) => x.trim()))].slice(0, PANEL_LIMITS.hints);
      if (kept.length) (out[s.id] ??= {})[f.id] = kept;
    }
  }
  return out;
}

/**
 * The part of a `where` a source can narrow by itself: the fields that must equal a value (or one of
 * several). The app still tests every row, so a source that ignores it only reads more than it needs.
 */
export function pushedWhere(where: PanelWhere | undefined): Record<string, PanelValue[]> {
  const out: Record<string, PanelValue[]> = {};
  for (const [id, t] of Object.entries(where ?? {})) if (!isObj(t)) out[id] = Array.isArray(t) ? [...t] : [t as PanelValue];
  return out;
}

const fieldLine = (f: PanelField, now?: readonly string[]) =>
  `${f.id} (${f.type === "choice" ? f.choices!.join(" | ") : f.type}${f.says ? `: ${f.says}` : ""}${now?.length ? `; now it holds ${now.map((x) => `"${x}"`).join(", ")}` : ""})`;

/** The recipe's format and the catalogue, in words: written from the lists above, so it never says something the check refuses. */
export const panelFormat = (sources: readonly PanelSource[] = PANEL_SOURCES, hints: PanelHints = {}): string =>
  [
  "A panel is one JSON object:",
  `{"title": "…", "icon": "…", "description": "…", "blocks": [ … ]}`,
  `"title": up to ${PANEL_LIMITS.title} characters, what the panel is called. "icon" (optional): one of ${list(PANEL_ICONS)}. "description" (optional): one line on what it shows.`,
  `"blocks": 1 to ${PANEL_LIMITS.blocks} of these, drawn top to bottom:`,
  `- {"type": "heading", "text": "…", "note": "…"}: a title for the blocks under it; "note" is an optional line of plain text.`,
  `- {"type": "list", "source": "…", "title": "…", "where": {…}, "sort": {"by": "<field>", "desc": true}, "limit": 20, "group": "<field>", "empty": "…"}: one row per item; the app decides how a row of that source looks and what a click opens. Only "source" is needed.`,
  `- {"type": "table", "source": "…", "columns": ["<field>", …], "title": "…", "where": {…}, "sort": {…}, "limit": 20, "empty": "…"}: the same rows in 1 to ${PANEL_LIMITS.columns} columns.`,
  `- {"type": "count", "items": [{"label": "…", "source": "…", "where": {…}}]}: 1 to ${PANEL_LIMITS.counts} numbers side by side, each how many rows of a source pass its "where".`,
  `- {"type": "switches", "title": "…", "items": ["<switch>", …]}: 1 to ${PANEL_LIMITS.switches} of the app's own settings as switches, by name only; the app shows each under its own name and you can't set one, add one or name it.`,
  `- {"type": "buttons", "title": "…", "items": ["<command>", …]}: 1 to ${PANEL_LIMITS.buttons} buttons, each one of the app's own commands by name; the app shows its own name for it and you can't name it, give it arguments or chain commands.`,
  `"where" keeps the rows whose fields pass: {"<field>": value} (text ignores capitals), {"<field>": [any of these]}, {"<field>": {"not": value}}, text also {"contains": "…"}, a number also {"over": n} or {"under": n}, a time only {"newer": "7d"} or {"older": "2w"} (a number, then h, d or w). Every field named must pass.`,
  `"limit": at most ${PANEL_LIMITS.rows} rows (${PANEL_LIMITS.rowsDefault} when left out). "empty": what the block says with no rows.`,
  "There is nothing else: no code, no HTML, no addresses, no other keys. Links come from the rows themselves. What the user asks for that these can't show, leave out, and say so in \"description\".",
  "The sources and their fields:",
  ...sources.map((s) => `- ${s.id}: ${s.says}. Fields: ${s.fields.map((f) => fieldLine(f, hints[s.id]?.[f.id])).join(", ")}.`),
  "The switches (no other setting can be in a panel):",
  ...PANEL_SWITCHES.map((x) => `- ${x.id}: "${x.label}" in Settings › ${x.section}; ${x.says}.`),
  "The commands a button can run (no other command, no script; those marked (runs) work only in a project the user trusts):",
  ...PANEL_COMMANDS.map((c) => `- ${c.id}: "${c.label}"${c.group === "run" ? " (runs)" : ""}`),
].join("\n");
export const PANEL_FORMAT = panelFormat();

// ── ready-made panels ────────────────────────────────────────────────────────

/**
 * The panels that come with the app (Bart, 2026-12-30, the canvas's board 4): New panel offers them, and
 * one click adds one as an ordinary panel of yours, with no assistant. Each is written in the panel format
 * and goes through `parsePanel` like an assistant's answer; a test reads every one.
 */
export interface ReadyPanel {
  id: string;
  title: string;
  icon: PluginIcon;
  /** On its card: what it shows. */
  says: string;
  /** It lists tickets: it needs a plugin with a ticket source turned on (Jira, Linear). */
  tickets?: true;
  /** Its blocks, as a recipe has them (checked when the panel is made); `tickets` are the ticket sources that are on. */
  blocks: (tickets: readonly PanelSource[]) => unknown[];
}
export const READY_PANELS: readonly ReadyPanel[] = [
  {
    id: "my-day",
    title: "My day",
    icon: "list",
    says: "My merge requests, what waits for my review, changed files, failing tests",
    blocks: () => [
      { type: "count", items: [{ label: "Changed files", source: "git.changes" }, { label: "Failing tests", source: "tests.results", where: { status: "failed" } }] },
      { type: "list", source: "git.requests", title: "My merge requests", where: { mine: true }, empty: "None of yours are open" },
      { type: "list", source: "git.requests", title: "Waiting for my review", where: { review: true }, empty: "Nothing waits for you" },
      { type: "table", source: "git.changes", title: "What I changed", columns: ["path", "status", "additions"], sort: { by: "additions", desc: true }, limit: 20, empty: "No changed files" },
    ],
  },
  {
    id: "review-queue",
    title: "Review queue",
    icon: "list",
    says: "Requests waiting for me, newest first, with their branches",
    blocks: () => [
      { type: "count", items: [{ label: "Waiting for me", source: "git.requests", where: { review: true } }, { label: "With failed CI", source: "git.requests", where: { review: true, ci: "failed" } }] },
      { type: "table", source: "git.requests", title: "Waiting for my review", columns: ["number", "title", "author", "branch", "updated"], where: { review: true }, sort: { by: "updated", desc: true }, empty: "Nothing waits for you" },
    ],
  },
  {
    id: "before-i-push",
    title: "Before I push",
    icon: "list",
    says: "Changed files, failing tests, and buttons to run the tests and the contracts",
    blocks: () => [
      { type: "count", items: [{ label: "Changed files", source: "git.changes" }, { label: "Failing tests", source: "tests.results", where: { status: "failed" } }] },
      { type: "buttons", title: "Check", items: ["tests.runChanged", "tests.runFailed", "contracts.checkAll", "git.allChanges"] },
      { type: "list", source: "tests.results", title: "Failing tests", where: { status: "failed" }, empty: "No test fails" },
      { type: "table", source: "git.changes", title: "Changed files", columns: ["path", "status", "additions", "deletions"], empty: "No changed files" },
    ],
  },
  {
    id: "my-tickets",
    title: "My tickets",
    icon: "ticket",
    says: "Mine and open, grouped by status",
    tickets: true,
    blocks: (tickets) =>
      tickets
        .filter((s) => ["mine", "open", "status"].every((f) => s.fields.some((x) => x.id === f)))
        .slice(0, 4)
        .map((s) => ({ type: "list", source: s.id, title: s.plugin ? `${s.plugin.name}: mine, open` : s.title, where: { mine: true, open: true }, group: "status", empty: "No open ticket is yours" })),
  },
  {
    id: "branches-to-tidy",
    title: "Branches to tidy",
    icon: "list",
    says: "My local branches with no commit for two weeks, and those whose upstream is gone",
    blocks: () => [
      { type: "table", source: "git.branches", title: "Mine, quiet for two weeks", columns: ["name", "date", "ahead", "behind"], where: { mine: true, remote: false, current: false, date: { older: "2w" } }, sort: { by: "date" }, empty: "None" },
      { type: "list", source: "git.branches", title: "Upstream gone", where: { gone: true }, empty: "None" },
    ],
  },
  {
    id: "quick-switches",
    title: "Quick switches",
    icon: "list",
    says: "Wrap long lines, sticky scroll, follow the open file, animate relations",
    blocks: () => [
      { type: "switches", title: "Editor", items: ["code-wrap", "code-sticky", "follow-file", "preview-tabs"] },
      { type: "switches", title: "Diagram", items: ["animate", "assets"] },
    ],
  },
];
/**
 * A ready-made panel as a recipe named `name`, checked like any other; or what is wrong (one that lists
 * tickets while no ticket source is on). `sources` is the catalogue: the app's and the plugins' that are on.
 */
export function readyPanel(id: string, name: string, sources: readonly PanelSource[] = PANEL_SOURCES): Panel | string[] {
  const ready = READY_PANELS.find((r) => r.id === id);
  if (!ready) return [`The app has no ready-made panel "${id.slice(0, 40)}"`];
  const blocks = ready.blocks(sources.filter((s) => s.plugin));
  if (!blocks.length) return [`${ready.title} lists tickets: turn on Jira or Linear in Settings › Plugins first`];
  return parsePanel({ name, title: ready.title, icon: ready.icon, description: ready.says, blocks }, sources);
}
