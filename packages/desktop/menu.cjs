// The desktop app's menu bar, as plain data (no `require("electron")`: unit-tested with bun).
//
// main.cjs owns the bar's *skeleton* (which menus exist, item order, default labels, the macOS
// roles); the page owns what a command does and when it applies. The page publishes a state
// (`window.__pvMenu.next`, viewer lib/appMenu.ts) that main sanitises here, turns into an Electron
// template with `buildTemplate`, and applies as a patch (`diffTemplates`) or a rebuild. A click on
// an app command is sent back as `window.__pvMenu.run(<command id>)` on the sidecar's own page only
// (`shouldTalkTo`). Shortcuts are the page's own keys, shown in the menu (`isAppKey`: main tells
// Electron to leave those keys to the page), except the menu-fired ⌘W of Close Tab.
"use strict";

const { sanitizeBackground } = require("./background.cjs");

/** The page's state is untrusted: at most this many characters of JSON. */
const MAX_STATE = 64 * 1024;
const LABEL_MAX = 80;
const ID_MAX = 1024;
/** The lists the menu shows, and how many entries each keeps. */
const LISTS = { recent: 10, projects: 12, scripts: 30, running: 30, views: 40, spaces: 20 };
/** The one page-independent address: the repository's issues (Help → Report an Issue…). */
const ISSUES_URL = "https://github.com/holyvader/pervidere/issues";

// ── the skeleton ────────────────────────────────────────────────────────────────────────────────
// c(id, label, type?): an app command; r(role): a macOS / Electron role; SEP; list(name, type?): one
// item per list entry; sub(label, list, type?): a submenu filled from a list (disabled when empty).
const c = (cmd, label, type, extra) => ({ cmd, label, ...(type ? { type } : {}), ...extra });
const r = (role, extra) => ({ role, ...extra });
const SEP = { sep: true };
const list = (name, type) => ({ list: name, ...(type ? { type } : {}) });
const sub = (label, name, type, id) => ({ sublist: name, label, id, ...(type ? { type } : {}) });
const darwinOnly = (item) => ({ ...item, only: "darwin" });
const othersOnly = (item) => ({ ...item, only: "other" });

const SETTINGS = c("app.settings", "Settings…");
const UPDATES = c("app.checkUpdates", "Check for Updates…");
const PLUGINS = c("app.plugins", "Manage Plugins…");

/** Each menu: label, items. Develop is added by `buildTemplate` from source only. */
const SKELETON = [
  {
    key: "app",
    only: "darwin",
    items: [r("about"), UPDATES, SEP, SETTINGS, PLUGINS, SEP, r("services"), SEP, r("hide"), r("hideOthers"), r("unhide"), SEP, r("quit")],
  },
  {
    key: "file",
    label: "File",
    items: [
      c("file.openFolder", "Open Folder…"),
      c("git.clone", "Clone Repository…"),
      c("file.switchProject", "Switch Project…"),
      sub("Open Recent", "recent", undefined, "sub:recent"),
      SEP,
      c("claude.thread", "New Claude Thread"),
      SEP,
      c("file.save", "Save"),
      SEP,
      c("code.reopen", "Reopen Closed Tab"),
      c("file.closeTab", "Close Tab"),
      c("file.closeOthers", "Close Other Tabs"),
      c("file.closeAll", "Close All Tabs"),
      SEP,
      c("project.close", "Close Project"),
      othersOnly(SEP),
      othersOnly(SETTINGS),
      othersOnly(PLUGINS),
      othersOnly(SEP),
      othersOnly(r("quit")),
    ],
  },
  {
    key: "edit",
    label: "Edit",
    items: [
      r("undo"),
      r("redo"),
      SEP,
      r("cut"),
      r("copy"),
      r("paste"),
      r("pasteAndMatchStyle"),
      r("delete"),
      r("selectAll"),
      SEP,
      c("edit.find", "Find"),
      c("side.search", "Find in Files"),
      SEP,
      c("edit.format", "Format Document"),
      c("edit.rename", "Rename Symbol…"),
    ],
  },
  {
    key: "view",
    label: "View",
    items: [
      c("palette", "Command Palette…"),
      SEP,
      c("view.code", "Code", "radio"),
      c("view.tree", "Render Tree", "radio"),
      c("view.calls", "Call Tree", "radio"),
      SEP,
      c("view.diagram", "Diagram", "checkbox"),
      c("view.preview", "Live Preview", "checkbox"),
      c("preview.window", "Live Preview in Its Own Window", "checkbox"),
      c("view.appRoot", "Open App Root in the Render Tree"),
      SEP,
      c("claude.follow", "Follow Claude Edits", "checkbox"),
      c("coverage.toggle", "Coverage Lens", "checkbox"),
      SEP,
      c("code.split", "Split Editor"),
      c("beside.code", "Open Code to the Side"),
      SEP,
      c("view.zoomIn", "Zoom In"),
      c("view.zoomOut", "Zoom Out"),
      c("view.fit", "Fit Everything"),
      SEP,
      r("togglefullscreen"),
    ],
  },
  {
    // every panel, checked while it is on screen: a click shows it where it lives, or hides it
    key: "panels",
    label: "Panels",
    items: [
      c("side.toggle", "Side Panel", "checkbox"),
      c("details.toggle", "Right Sidebar (Details · Claude)", "checkbox"),
      c("panel.toggle", "Bottom Panel", "checkbox"),
      SEP,
      list("views", "checkbox"),
      SEP,
      list("spaces", "checkbox"),
      SEP,
      c("panel.problems", "Problems", "checkbox"),
      c("panel.usages", "Usages", "checkbox"),
      c("panel.scripts", "Scripts", "checkbox"),
      c("panel.terminal", "Terminal", "checkbox"),
      SEP,
      c("terminal.new", "New Terminal"),
    ],
  },
  {
    key: "go",
    label: "Go",
    items: [
      c("go.back", "Back"),
      c("go.forward", "Forward"),
      SEP,
      c("go.file", "Go to File…"),
      c("go.symbolInFile", "Go to Symbol in File…"),
      c("go.symbol", "Go to Symbol in Project…"),
      c("go.line", "Go to Line…"),
      SEP,
      c("go.declaration", "Go to Declaration"),
      c("go.typeDefinition", "Go to Type Definition"),
      c("go.implementation", "Go to Implementation"),
      c("go.usages", "Find Usages"),
      c("go.callHierarchy", "Call Hierarchy"),
      SEP,
      c("coverage.next", "Next Uncovered"),
      c("coverage.prev", "Previous Uncovered"),
      SEP,
      c("project.next", "Next Project"),
      c("project.prev", "Previous Project"),
    ],
  },
  {
    key: "run",
    label: "Run",
    items: [
      sub("Run Script", "scripts", "checkbox", "sub:scripts"),
      sub("Stop Script", "running", undefined, "sub:running"),
      c("run.showScripts", "Show Scripts"),
      SEP,
      c("tests.runAll", "Run All Tests"),
      c("tests.runAllCoverage", "Run All Tests with Coverage"),
      c("tests.runFailed", "Run Failed Tests"),
      c("tests.stop", "Stop Tests"),
      SEP,
      c("tests.runFile", "Run Tests for This File"),
      c("tests.debugFile", "Debug Tests for This File"),
      c("tests.runChanged", "Run Tests for My Changes"),
      SEP,
      c("tests.toggleWatch", "Watch Tests", "checkbox"),
      c("tests.refresh", "Refresh Tests"),
    ],
  },
  {
    // owner feedback OF2: what the project's repository allows; outside one, Initialize
    key: "git",
    label: "Git",
    items: [
      c("git.branch", "No Repository"),
      SEP,
      c("git.init", "Initialize Git Repository"),
      SEP,
      c("git.commit", "Commit…"),
      c("git.commitPush", "Commit and Push…"),
      SEP,
      c("git.fetch", "Fetch"),
      c("git.pull", "Update Project"),
      SEP,
      c("git.switch", "Switch Branch…"),
      c("git.newBranch", "New Branch…"),
      SEP,
      c("git.log", "Show Git Log"),
      c("git.requests", "Show Merge Requests"),
      c("git.changes", "Show Changes"),
      c("git.allChanges", "Show All Changes"),
      c("git.compare", "Compare with Branch or Pull Request…"),
      c("git.goTo", "Go to Commit…"),
      SEP,
      c("git.blame", "Annotate with Git Blame"),
    ],
  },
  {
    key: "window",
    label: "Window",
    role: "windowMenu",
    items: [r("minimize"), darwinOnly(r("zoom")), { close: true }, SEP, list("projects", "radio"), darwinOnly(SEP), darwinOnly(r("front"))],
  },
  {
    key: "help",
    label: "Help",
    role: "help",
    items: [c("help.welcome", "Welcome"), c("help.whatsNew", "What's New"), c("help.tour", "Tour of Pervidere"), SEP, c("help.viewKeys", "Keys for This View"), c("help.keys", "Keyboard Shortcuts"), c("help.log", "Open Server Log"), SEP, { action: "report", label: "Report an Issue…" }, othersOnly(SEP), othersOnly(r("about"))],
  },
];

/** Every app command's id (the viewer's MENU_ACTIONS has exactly these: a parity test checks). */
const COMMAND_IDS = (() => {
  const ids = new Set();
  for (const m of SKELETON) for (const it of m.items) if (it.cmd) ids.add(it.cmd);
  return [...ids];
})();

// ── accelerators ────────────────────────────────────────────────────────────────────────────────

const GLYPHS = { "⌘": "Command", "⌃": "Ctrl", "⌥": "Alt", "⇧": "Shift" };
const WORDS = { cmd: "Command", command: "Command", meta: "Command", ctrl: "Ctrl", control: "Ctrl", alt: "Alt", option: "Alt", shift: "Shift" };
const MOD_ORDER = ["Command", "Ctrl", "Alt", "Shift"];
const NAMED = { "↵": "Enter", enter: "Enter", return: "Enter", "⌫": "Backspace", backspace: "Backspace", delete: "Delete", del: "Delete", tab: "Tab", esc: "Escape", escape: "Escape", space: "Space", "+": "Plus" };
const PUNCT = new Set([",", ".", "/", "\\", "[", "]", ";", "'", "=", "-", "`"]);

/** One key name in Electron's grammar, or undefined. */
function keyName(k) {
  if (!k) return undefined;
  const lower = k.toLowerCase();
  if (NAMED[k] || NAMED[lower]) return NAMED[k] || NAMED[lower];
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
  if (/^[a-z0-9]$/i.test(k)) return k.toUpperCase();
  if (PUNCT.has(k)) return k;
  return undefined;
}

/**
 * A menu hint as the page shows it ("⇧⌘P", "⌥F12", "Ctrl+Shift+F10", "⌃Tab") as an Electron
 * accelerator ("Command+Shift+P"); undefined when it can't be read (never a wrong one).
 */
function acceleratorOf(hint) {
  if (typeof hint !== "string" || !hint || hint.length > 40) return undefined;
  let rest = hint.trim();
  const mods = new Set();
  for (;;) {
    const g = GLYPHS[rest[0]];
    if (g && rest.length > 1) {
      mods.add(g);
      rest = rest.slice(1);
      continue;
    }
    const m = /^([A-Za-z]+)\+(?=.)/.exec(rest);
    if (m && WORDS[m[1].toLowerCase()]) {
      mods.add(WORDS[m[1].toLowerCase()]);
      rest = rest.slice(m[0].length);
      continue;
    }
    break;
  }
  const key = keyName(rest);
  if (!key) return undefined;
  return [...MOD_ORDER.filter((x) => mods.has(x)), key].join("+");
}

/** An accelerator as {mods, key} (Command / Ctrl / Alt / Shift; CommandOrControl by platform). */
function parseAccelerator(acc, platform) {
  if (typeof acc !== "string" || !acc) return undefined;
  const parts = acc.split("+");
  // "Plus" never needs the literal '+'; a trailing empty part was a '+' key
  const key = parts.pop();
  const mods = new Set();
  for (const p of parts) {
    const l = p.toLowerCase();
    if (l === "commandorcontrol" || l === "cmdorctrl") mods.add(platform === "darwin" ? "Command" : "Ctrl");
    else if (l === "command" || l === "cmd" || l === "super" || l === "meta") mods.add("Command");
    else if (l === "control" || l === "ctrl") mods.add("Ctrl");
    else if (l === "alt" || l === "option") mods.add("Alt");
    else if (l === "shift") mods.add("Shift");
    else return undefined;
  }
  const k = keyName(key);
  return k ? { mods, key: k } : undefined;
}

/** The same accelerator written once way (for comparing two). */
function canonical(acc, platform) {
  const p = parseAccelerator(acc, platform);
  return p ? [...MOD_ORDER.filter((x) => p.mods.has(x)), p.key].join("+") : undefined;
}

/** The roles' own keys: an app command never takes one (it would take Copy, Quit… from the menu). */
function roleKeys(platform) {
  const M = platform === "darwin" ? "Command" : "Ctrl";
  const keys = [`${M}+Z`, `${M}+Shift+Z`, `${M}+X`, `${M}+C`, `${M}+V`, `${M}+A`, `${M}+Q`, `${M}+W`, `${M}+Alt+Shift+V`];
  if (platform === "darwin") keys.push("Command+H", "Command+Alt+H", "Command+M", "Command+Ctrl+F", "Command+Alt+I");
  else keys.push("F11", "Ctrl+Shift+I");
  return new Set(keys.map((k) => canonical(k, platform)));
}

const CODE_KEYS = {
  Comma: ",", Period: ".", Slash: "/", Backslash: "\\", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Equal: "=", Minus: "-", Backquote: "`",
  Enter: "Enter", NumpadEnter: "Enter", Backspace: "Backspace", Delete: "Delete", Tab: "Tab", Escape: "Escape", Space: "Space",
};
/** The key of a before-input-event input, by its physical code (⌥P is "π" on a Mac, its code KeyP). */
function inputKey(input) {
  const code = String(input.code ?? "");
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit([0-9])$/.exec(code))) return m[1];
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (CODE_KEYS[code]) return CODE_KEYS[code];
  return keyName(String(input.key ?? ""));
}

/** Every item of a template, depth first (submenus included). */
function* walk(items) {
  for (const it of items ?? []) {
    yield it;
    if (Array.isArray(it.submenu)) yield* walk(it.submenu);
  }
}

/**
 * Whether a key press belongs to an app command shown in `template`: then main leaves it to the page
 * (`setIgnoreMenuShortcuts(true)`), which handles it exactly as in a browser. Never for a key up, a
 * role's key or a menu-fired item (⌘W on Close Tab must reach the menu: the page can't own it).
 */
function isAppKey(input, template, platform = "darwin") {
  if (!input || input.type !== "keyDown" || !Array.isArray(template)) return false;
  const key = inputKey(input);
  if (!key) return false;
  for (const it of walk(template)) {
    if (!it.command || !it.accelerator || it.menuFired) continue;
    const a = parseAccelerator(it.accelerator, platform);
    if (!a || a.key !== key) continue;
    if (a.mods.has("Command") === !!input.meta && a.mods.has("Ctrl") === !!input.control && a.mods.has("Alt") === !!input.alt && a.mods.has("Shift") === !!input.shift) return true;
  }
  return false;
}

// ── the page's state, sanitised ─────────────────────────────────────────────────────────────────

/** A string without control characters (a menu label is one line), at most `n` long. */
const cut = (s, n) => (typeof s === "string" ? [...s].map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch)).join("").slice(0, n) : undefined);

/**
 * The page's state (a JSON string) reduced to what the menu can show: known commands, booleans,
 * labels ≤ 80 characters, readable shortcuts, capped lists. Anything else is dropped; never throws.
 * Null when there's nothing usable (every app command then stays disabled).
 */
function sanitizeState(raw) {
  if (typeof raw !== "string" || raw.length > MAX_STATE) return null;
  let o;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const out = { version: Number.isSafeInteger(o.version) && o.version >= 0 ? o.version : 0, commands: Object.create(null), lists: {} };
  if (o.unsaved === true) out.unsaved = true;
  if (o.assistantRunning === true) out.assistantRunning = true;
  if (Number.isSafeInteger(o.calls) && o.calls > 0) out.calls = o.calls;
  if (Number.isSafeInteger(o.previewRaise) && o.previewRaise > 0) out.previewRaise = o.previewRaise;
  const background = sanitizeBackground(o.background, cut);
  if (background) out.background = background;
  const cmds = o.commands && typeof o.commands === "object" && !Array.isArray(o.commands) ? o.commands : {};
  for (const id of COMMAND_IDS) {
    const v = Object.prototype.hasOwnProperty.call(cmds, id) ? cmds[id] : undefined;
    if (!v || typeof v !== "object") continue;
    const s = { enabled: v.enabled === true };
    if (typeof v.checked === "boolean") s.checked = v.checked;
    const acc = acceleratorOf(v.keys);
    if (acc) s.accelerator = acc;
    const label = cut(v.label, LABEL_MAX);
    if (label && label.trim()) s.label = label;
    out.commands[id] = s;
  }
  const lists = o.lists && typeof o.lists === "object" ? o.lists : {};
  for (const [name, max] of Object.entries(LISTS)) {
    const arr = Array.isArray(lists[name]) ? lists[name] : [];
    const seen = new Set();
    const items = [];
    for (const e of arr) {
      if (items.length >= max) break;
      if (!e || typeof e !== "object" || typeof e.id !== "string" || !e.id || e.id.length > ID_MAX || seen.has(e.id)) continue;
      const label = cut(e.label, LABEL_MAX);
      if (!label || !label.trim()) continue;
      seen.add(e.id);
      const accelerator = acceleratorOf(e.keys);
      items.push({ id: e.id, label, ...(typeof e.checked === "boolean" ? { checked: e.checked } : {}), ...(accelerator ? { accelerator } : {}) });
    }
    out.lists[name] = items;
  }
  return out;
}

// ── the template ────────────────────────────────────────────────────────────────────────────────

const onPlatform = (it, darwin) => !it.only || (it.only === "darwin") === darwin;

/**
 * The Electron menu template for a state (null: before the page published one, or another page):
 * plain objects; app commands carry `id` and `command` (main attaches `click`), `menuFired` marks
 * ⌘W's Close Tab, Report an Issue… carries `action: "report"`, Develop's inspector `action: "devtools"`.
 */
function buildTemplate(state, env = {}) {
  const platform = env.platform ?? "darwin";
  const darwin = platform === "darwin";
  const M = darwin ? "Command" : "Ctrl";
  const cmds = state?.commands ?? {};
  const lists = state?.lists ?? {};
  const closeTabOn = !!cmds["file.closeTab"]?.enabled;
  /** App command items, to share out the accelerators once the whole bar exists. */
  const appItems = [];

  const itemOf = (it) => {
    if (it.sep) return { type: "separator" };
    if (it.role) return { role: it.role };
    if (it.close) return { role: "close", accelerator: closeTabOn ? `${M}+Shift+W` : `${M}+W` };
    if (it.action) return { label: it.label, action: it.action };
    if (it.cmd) {
      const s = cmds[it.cmd];
      const out = { id: it.cmd, command: it.cmd, label: s?.label ?? it.label, enabled: !!s?.enabled };
      if (it.type) {
        out.type = it.type;
        out.checked = !!s?.checked;
      }
      if (it.cmd === "file.closeTab") {
        // F6 / OF1: ⌘W closes the tab while one is open, fired by the menu (the page can't own ⌘W)
        if (closeTabOn) {
          out.accelerator = `${M}+W`;
          out.menuFired = true;
        }
      } else if (s?.accelerator) appItems.push({ out, accelerator: s.accelerator, enabled: out.enabled, order: appItems.length });
      return out;
    }
    return null;
  };
  // (off the Mac a single & marks the letter after it)
  const listItems = (name, type) =>
    (lists[name] ?? []).map((e) => {
      const out = { id: `${name}:${e.id}`, command: `${name}:${e.id}`, label: darwin ? e.label : e.label.replaceAll("&", "&&"), enabled: true, ...(type ? { type, checked: !!e.checked } : {}) };
      if (e.accelerator) appItems.push({ out, accelerator: e.accelerator, enabled: true, order: appItems.length });
      return out;
    });

  const menus = [];
  for (const m of SKELETON) {
    if (!onPlatform(m, darwin)) continue;
    const submenu = [];
    for (const it of m.items) {
      if (!onPlatform(it, darwin)) continue;
      if (it.list) submenu.push(...listItems(it.list, it.type));
      else if (it.sublist) {
        const items = listItems(it.sublist, it.type);
        submenu.push(items.length ? { id: it.id, label: it.label, submenu: items } : { id: it.id, label: it.label, enabled: false });
      } else {
        const x = itemOf(it);
        if (x) submenu.push(x);
      }
    }
    // no separator first, last or twice in a row (a list that's empty leaves two)
    const clean = submenu.filter((x, i, a) => x.type !== "separator" || (i > 0 && i < a.length - 1 && a[i - 1].type !== "separator"));
    while (clean.length && clean[clean.length - 1].type === "separator") clean.pop();
    if (m.key === "app") menus.push({ label: env.appName ?? "Pervidere", submenu: clean });
    else menus.push({ label: m.label, ...(m.role ? { role: m.role } : {}), submenu: clean });
  }
  if (env.isPackaged === false) {
    // from source only: the page's inspector and Reload (the packaged app has neither: they'd take keys)
    const dev = { label: "Develop", submenu: [{ label: "Web Inspector", accelerator: darwin ? "Command+Alt+I" : "Ctrl+Shift+I", action: "devtools" }, { role: "reload" }] };
    menus.splice(menus.findIndex((x) => x.label === "Window"), 0, dev);
  }

  // shortcuts: an enabled item first, then menu order; never a role's key or one shown twice
  const taken = roleKeys(platform);
  for (const it of walk(menus)) if (it.menuFired && it.accelerator) taken.add(canonical(it.accelerator, platform));
  for (const a of [...appItems].sort((x, y) => Number(y.enabled) - Number(x.enabled) || x.order - y.order)) {
    const k = canonical(a.accelerator, platform);
    if (!k || taken.has(k)) continue;
    taken.add(k);
    a.out.accelerator = a.accelerator;
  }
  return menus;
}

// ── applying a new template ─────────────────────────────────────────────────────────────────────

const shape = (it) => [it.id ?? "", it.type ?? "", it.role ?? "", it.accelerator ?? "", it.action ?? "", Array.isArray(it.submenu) ? `[${it.submenu.length}` : ""].join("\u0001");

/**
 * What changed from `a` to `b`: `{rebuild: true}` when items, their order, types, roles or
 * accelerators differ (Electron can't change those in place), else the `enabled` / `checked` /
 * `label` patches by item id (MenuItem properties that may change on a live menu).
 */
function diffTemplates(a, b) {
  const fa = [...walk(a ?? [])];
  const fb = [...walk(b ?? [])];
  if (fa.length !== fb.length) return { rebuild: true };
  const patches = [];
  for (let i = 0; i < fa.length; i++) {
    const x = fa[i];
    const y = fb[i];
    if (shape(x) !== shape(y)) return { rebuild: true };
    // a top-level menu's label or a label without an id can't be reached: rebuild then
    if (!y.id) {
      if ((x.label ?? "") !== (y.label ?? "") || (x.enabled ?? true) !== (y.enabled ?? true)) return { rebuild: true };
      continue;
    }
    const p = { id: y.id };
    if ((x.enabled ?? true) !== (y.enabled ?? true)) p.enabled = y.enabled ?? true;
    if ((x.checked ?? false) !== (y.checked ?? false)) p.checked = !!y.checked;
    if ((x.label ?? "") !== (y.label ?? "")) p.label = y.label;
    if (Object.keys(p).length > 1) patches.push(p);
  }
  return { rebuild: false, patches };
}

/**
 * After a click: every checkbox / radio item set back to what the page last said (Electron flips a
 * checkbox and moves a radio group's mark by itself on click; the mark must only ever show the page's
 * state, which comes with the next state if the command changed it). `menu.getMenuItemById`-like.
 */
function restoreChecked(template, getItem) {
  for (const it of walk(template)) {
    if (!it.id || (it.type !== "checkbox" && it.type !== "radio")) continue;
    const item = getItem(it.id);
    // a radio is only ever set on: Electron moves the group's mark itself, and setting one off can move it back
    if (it.type === "radio" && !it.checked) continue;
    if (item && item.checked !== !!it.checked) item.checked = !!it.checked;
  }
}

/**
 * diffTemplates' patches applied to the live menu's items. A radio is only set on (see restoreChecked):
 * Electron unchecks the rest of its group then, and turning the marked one off would move the mark back.
 */
function applyPatches(patches, getItem) {
  for (const p of patches) {
    const item = getItem(p.id);
    if (!item) continue;
    if (p.enabled !== undefined) item.enabled = p.enabled;
    if (p.checked !== undefined && (p.checked || item.type !== "radio")) item.checked = p.checked;
    if (p.label !== undefined) item.label = p.label;
  }
}

/** The one guard before main talks to a page about the menu: the sidecar's own http page. */
function shouldTalkTo(url, ownOrigin) {
  if (typeof url !== "string" || typeof ownOrigin !== "string" || !ownOrigin) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && u.origin === ownOrigin;
  } catch {
    return false;
  }
}

/**
 * PERVIDERE_SIDECAR_URL (from source only: tests, a sidecar started by hand): a loopback http address to
 * load instead of spawning the sidecar. Null when packaged, unset or anything else.
 */
function sidecarUrlFrom(value, isPackaged) {
  if (isPackaged || typeof value !== "string" || !value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname) || !u.port || u.username || u.password) return null;
    return u.origin + "/";
  } catch {
    return null;
  }
}

/**
 * What main does with the menu loop on a webContents event (main.cjs `watchMenu`):
 * - "drop": forget the page's state (every app command disabled) and end the loop — only once a
 *   main-frame navigation commits (`did-navigate`: cross-document, main frame), or a load finishes on a
 *   page main doesn't talk to;
 * - "pump": (re)start following the page — a load finished on the sidecar's page, or loading stopped or
 *   failed with no loop running (a navigation that started but never committed: "Stay" in the
 *   beforeunload prompt, a refused link, ERR_ABORTED, a 204 or a download leaves the old page alive);
 * - "none".
 * A navigation that merely starts changes nothing: the page it may replace is still the one on screen.
 * @param {string} event
 * @param {{ isMainFrame?: boolean, talks?: boolean, live?: boolean }} [info]
 * @returns {"drop" | "pump" | "none"}
 */
function menuLoopAction(event, { isMainFrame = true, talks = false, live = false } = {}) {
  switch (event) {
    case "did-navigate":
      return "drop";
    case "did-finish-load":
      return talks ? "pump" : "drop";
    case "did-fail-load":
      if (!isMainFrame) return "none";
    // falls through
    case "did-stop-loading":
      return talks && !live ? "pump" : "none";
    default:
      return "none";
  }
}

/** The wait before asking again after the page had no answer: 250 ms for the first 10 s, then 2 s. */
const retryDelay = (misses) => (misses <= 40 ? 250 : 2000);

/**
 * Follows the page's state for as long as `alive()` (same loop generation, still the sidecar's page):
 * `ask(version)` long-polls the page, a sanitised answer goes to `apply`. No answer (the page hasn't
 * defined `__pvMenu` yet: a slow start, a hidden or throttled window) or a rejected ask is asked again,
 * backing off (`retryDelay`) — never given up while alive.
 * @param {{ ask: (version: number) => Promise<unknown>, alive: () => boolean, apply: (state: object) => void, sleep: (ms: number) => Promise<unknown> }} io
 */
async function followMenu({ ask, alive, apply, sleep }) {
  let version = -1;
  for (let misses = 0; alive(); ) {
    let raw;
    try {
      raw = await ask(version);
    } catch {
      raw = null;
    }
    if (!alive()) return;
    if (raw == null) {
      await sleep(retryDelay(++misses));
      continue;
    }
    misses = 0;
    const state = sanitizeState(raw);
    if (state) {
      version = state.version;
      apply(state);
    }
    // a page that changes all the time can't flood the menu
    await sleep(100);
  }
}

module.exports = { MAX_STATE, LABEL_MAX, LISTS, ISSUES_URL, COMMAND_IDS, buildTemplate, sanitizeState, acceleratorOf, parseAccelerator, canonical, roleKeys, isAppKey, diffTemplates, restoreChecked, applyPatches, shouldTalkTo, sidecarUrlFrom, walk, menuLoopAction, retryDelay, followMenu };
