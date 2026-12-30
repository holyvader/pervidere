// Pervidere's desktop shell (Electron): starts the sidecar (local server + scanner + the
// built viewer, one Bun executable), waits for it to print its URL and points the window there. The
// page talks to the sidecar over HTTP like it does to Vite in development — no Node or Electron API
// is exposed to it (no preload, context isolation and the sandbox on).
const { app, BrowserWindow, clipboard, dialog, Menu, powerSaveBlocker, screen, shell, Tray } = require("electron");
const { spawn } = require("node:child_process");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const menuBar = require("./menu.cjs");
const legacy = require("./legacy.cjs");
const update = require("./update.cjs");
const background = require("./background.cjs");
const preview = require("./previewWindow.cjs");
const design = require("./designWindow.cjs");
const titleBar = require("./titleBar.cjs");

// (from source only, tests: the Mac's bar on another system)
const barPlatform = (!app.isPackaged && process.env.PERVIDERE_TITLE_BAR) || process.platform;

const URL_PREFIX = "PERVIDERE_SERVER_URL=";
// packaged: the sidecar and tsgo are resources; from source: what `bun run sidecar` built into binaries/
const res = app.isPackaged ? process.resourcesPath : path.join(__dirname, "binaries");
// (from source only, tests: another program in its place, with the same arguments and pipes)
const serverBin = (!app.isPackaged && process.env.PERVIDERE_SIDECAR_BIN) || path.join(res, app.isPackaged ? "pervidere-server" : `pervidere-server-${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`);
const tsgo = path.join(res, "tsgo", process.platform === "win32" ? "tsc.exe" : "tsc");
// tree-sitter's grammars for Java, Kotlin and C# backends (WebAssembly files the sidecar reads from a folder)
const grammars = path.join(res, "grammars");
// the app's built-in plugins (the assistants, Linear, Jira): the repo's plugins/, copied by the sidecar build
const builtinPlugins = path.join(res, "builtin-plugins");
const loadingPage = app.isPackaged ? path.join(res, "loading", "index.html") : path.join(__dirname, "loading/index.html");
const trayIcon = path.join(app.isPackaged ? res : __dirname, "tray", "trayTemplate.png");
// projects, snapshots and settings (copied once from the folder of the app's old name: legacy.cjs); the
// log is what users send when something breaks
const dataDir = legacy.dataFolder(app.getPath("appData"));
legacy.carryProfile(app.getPath("appData"), app.getPath("userData"));
const logDir = path.join(app.getPath("home"), "Library", "Logs", legacy.APP_ID);

const isWebLink = (url) => {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};
/** The app's window. @type {import("electron").BrowserWindow | null} */
let mainWindow = null;
/** The live preview's own window, while it has one (previewWindow.cjs). @type {import("electron").BrowserWindow | null} */
let previewWin = null;
const previewPlace = path.join(app.getPath("userData"), "preview-window.json");
/** The windows of claude.ai designs, by the design's id (designWindow.cjs). @type {Map<string, import("electron").BrowserWindow>} */
const designWins = new Map();
/** The sidecar's origin (http://127.0.0.1:<port>), once it has printed it. */
let sidecarOrigin = null;
/** The sidecar's pages or the bundled loading page: not another server on the loopback address (a previewed app's proxy, a dev server). */
const isOwnPage = (url) => {
  try {
    const u = new URL(url);
    if (u.protocol === "file:") return path.resolve(decodeURIComponent(u.pathname)) === path.resolve(loadingPage);
    return u.protocol === "http:" && u.origin === sidecarOrigin;
  } catch {
    return false;
  }
};
/** On this machine (the sidecar, a live preview's proxy): the only pages asked anything is granted to. */
const isLoopback = (url) => {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
};
/**
 * What a page may be granted (Electron grants every permission asked otherwise: camera, microphone,
 * location, USB…). The viewer copies text and may go full screen; its own top frame only (never a previewed app) also
 * reads the clipboard (the terminal's Paste), shows notifications (Claude is waiting) and lists the installed
 * fonts (Settings › Editor › Code font); nothing else is used.
 */
const TOP_FRAME_ONLY = new Set(["clipboard-read", "notifications", "local-fonts"]);
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);

/** @type {import("node:child_process").ChildProcess | null} */
let sidecar = null;

// Updates (Settings › Updates, scanner/src/appUpdate.ts): the packaged macOS app only. The sidecar checks,
// downloads and verifies; its stdout asks for the swap, which runs once the app has quit (update.cjs).
const updateDir = path.join(dataDir, "update");
const bundle = app.isPackaged && process.platform === "darwin" ? update.bundleOf(process.resourcesPath) : null;
/** The update to swap in on quit; forgotten when the user stays in the "unsaved files" prompt. */
let pendingUpdate = null;

function showFailure(win, reason, details) {
  const call = `window.pvServerFailed && window.pvServerFailed(${JSON.stringify(reason)}, ${JSON.stringify(details)})`;
  const run = () => win.webContents.executeJavaScript(call).catch(() => {});
  if (!win.webContents.getURL().startsWith("file:")) void win.loadFile(loadingPage).then(run);
  else run();
}

/**
 * The sidecar's debugger for the live preview (breakpoints, stepping): it speaks the Chrome
 * DevTools Protocol as JSON lines on a pipe, and this relays them to the debugger of the window the
 * preview is in (`debugPreviewIn`: the app's, or its own).
 * Attached on the first command; the preview runs on another site, so it's a frame of its own
 * and pausing it leaves the app running.
 */
function bridgeDebugger(win, fromSidecar, toSidecar) {
  let dbg;
  const write = (m) => {
    if (!toSidecar.destroyed) toSidecar.write(JSON.stringify(m) + "\n");
  };
  const heard = new WeakSet();
  debugPreviewIn = (at) => {
    const next = at.webContents.debugger;
    if (next === dbg) return;
    const old = dbg;
    dbg = next;
    // the page moves to another window: the sidecar hears the old one is gone, and attaches again when asked
    if (old) letGo(old);
    if (heard.has(next)) return;
    heard.add(next);
    next.on("message", (_e, method, params, sessionId) => next === dbg && write(sessionId ? { method, params, sessionId } : { method, params }));
    next.on("detach", (_e, why) => write({ method: "pervidere.detached", params: { why } }));
  };
  debugPreviewIn(win);
  let buf = "";
  fromSidecar.setEncoding("utf8");
  fromSidecar.on("data", (chunk) => {
    buf += chunk;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof m.id !== "number" || typeof m.method !== "string") continue;
      if (goneDebuggers.has(dbg)) {
        write({ id: m.id, error: { message: "The preview's window is closing" } });
        continue;
      }
      try {
        if (!dbg.isAttached()) dbg.attach("1.3");
      } catch (e) {
        write({ id: m.id, error: { message: `The window's debugger is busy: ${String(e && e.message)}` } });
        continue;
      }
      dbg.sendCommand(m.method, m.params ?? {}, m.sessionId).then(
        (result) => write({ id: m.id, result: result ?? {} }),
        (e) => write({ id: m.id, error: { message: String(e && e.message) } }),
      );
    }
  });
}

/** Debuggers of windows that are closing: not attached again, as the page asks for right after it's let go. */
const goneDebuggers = new WeakSet();
/** Detaches a window's debugger: a page it stopped goes on. `closing`: for good. */
function letGo(dbg, closing = false) {
  if (closing) goneDebuggers.add(dbg);
  try {
    if (dbg.isAttached()) dbg.detach();
  } catch {
    /* its window is gone */
  }
}

const debugged = (win) => {
  try {
    return !!win && !win.isDestroyed() && win.webContents.debugger.isAttached();
  } catch {
    return false;
  }
};
/** A window's page let go of the debugger, and running again (each frame answers), or half a second later. */
async function released(win) {
  letGo(win.webContents.debugger, true);
  await Promise.race([Promise.allSettled(win.webContents.mainFrame.framesInSubtree.map((f) => f.executeJavaScript("0"))), sleep(500)]);
}
/**
 * A window destroyed while its page stands on a breakpoint hangs the whole app. So a close first lets
 * the page go (the app's window: the preview's own window's page too), then comes again. True: it will.
 */
function closesLater(win, e) {
  const held = (win === mainWindow ? [win, previewWin] : [win]).filter(debugged);
  if (!held.length) return false;
  e.preventDefault();
  void Promise.all(held.map(released)).then(() => !win.isDestroyed() && win.close());
  return true;
}

/** Points the debugger at the window the live preview is in (bridgeDebugger). */
let debugPreviewIn = (_win) => {};

function start(win) {
  // from source only (tests, a sidecar started by hand): a loopback sidecar that's already running
  if (!app.isPackaged && process.env.PERVIDERE_SIDECAR_URL) {
    const url = menuBar.sidecarUrlFrom(process.env.PERVIDERE_SIDECAR_URL, app.isPackaged);
    if (!url) return showFailure(win, "The setting PERVIDERE_SIDECAR_URL has to be an address on this computer (http://127.0.0.1:<port>). Change it, or remove it, and start the app again.", String(process.env.PERVIDERE_SIDECAR_URL).slice(0, 200));
    sidecarOrigin = new URL(url).origin;
    console.log(`[pervidere] opening ${url}`);
    void win.loadURL(url);
    return;
  }
  mkdirSync(path.join(dataDir, "snapshots"), { recursive: true });
  mkdirSync(logDir, { recursive: true });
  sidecar = spawn(serverBin, ["--port", "0", "--snapshots", path.join(dataDir, "snapshots"), "--log", path.join(logDir, "server.log"), "--builtin-plugins", builtinPlugins, ...(bundle ? ["--app", bundle, "--app-version", app.getVersion()] : [])], {
    // NODE_USE_SYSTEM_CA: Bun then trusts the OS certificate store (macOS keychain) for every HTTPS call, not only its bundled roots.
    env: { ...process.env, NODE_USE_SYSTEM_CA: "1", PERVIDERE_TSGO_PATH: tsgo, PERVIDERE_GRAMMARS_DIR: grammars, PERVIDERE_CDP_PIPE: "3,4" },
    // fds 3 and 4: the live preview's debugger (the sidecar writes 3, reads 4), see bridgeDebugger
    stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
  });
  bridgeDebugger(win, sidecar.stdio[3], sidecar.stdio[4]);
  let token = "";
  win.webContents.session.webRequest.onBeforeSendHeaders((details, done) => {
    const headers = details.requestHeaders;
    for (const key of Object.keys(headers)) if (key.toLowerCase() === "x-pervidere-session") delete headers[key];
    const sender = details.webContentsId;
    const ours = (!win.isDestroyed() && sender === win.webContents.id) || (previewWin && !previewWin.isDestroyed() && sender === previewWin.webContents.id);
    if (ours && token && details.frame && !details.frame.parent && isOwnPage(details.frame.url) &&
        sidecarOrigin && details.url.startsWith(sidecarOrigin + "/api/") && !["mainFrame", "subFrame"].includes(details.resourceType)) {
      headers["X-Pervidere-Session"] = token;
    }
    done({ requestHeaders: headers });
  });
  let navigated = false;
  const stderr = [];
  let out = "";
  sidecar.stdout.on("data", (chunk) => {
    out += chunk;
    const lines = out.split("\n");
    out = lines.pop() ?? "";
    for (const line of lines) {
      if (/^PERVIDERE_SESSION=[0-9a-f]{64}$/.test(line.trim())) {
        if (!navigated) token = line.trim().split("=")[1];
        continue;
      }
      const install = bundle && update.parseInstall(line.trim(), updateDir);
      if (install && !win.isDestroyed()) {
        // closing the window first: it asks about unsaved files while the sidecar still runs
        pendingUpdate = install;
        win.close();
        continue;
      }
      const url = line.trim().startsWith(URL_PREFIX) ? line.trim().slice(URL_PREFIX.length) : null;
      if (url && !navigated) {
        navigated = true;
        try {
          sidecarOrigin = new URL(url).origin;
        } catch {
          /* isOwnPage refuses everything on http then */
        }
        console.log(`[pervidere] opening ${url}`);
        void win.loadURL(url);
      }
    }
  });
  sidecar.stderr.on("data", (chunk) => {
    for (const line of String(chunk).split("\n").filter(Boolean)) {
      console.error(`[pervidere-server] ${line}`);
      stderr.push(line);
      if (stderr.length > 20) stderr.shift();
    }
  });
  sidecar.on("error", (e) => showFailure(win, "It couldn't be started.", String(e)));
  sidecar.on("exit", (code, signal) => {
    if (app.isQuitting) return;
    const reason =
      signal === "SIGKILL"
        ? "It was killed by macOS (signal 9) — usually Gatekeeper blocking an app downloaded from the internet."
        : signal
          ? `It was stopped by signal ${signal}.`
          : `It exited with code ${code}.`;
    showFailure(win, reason, stderr.join("\n"));
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1000,
    minHeight: 640, title: "Pervidere",
    ...titleBar.titleBarOptions("app", barPlatform),
    backgroundColor: "#111214",
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged },
  });
  mainWindow = win;
  titleBar.followTitleBar(win, "app", barPlatform, isOwnPage);
  // the live preview's window is a part of this one: it never stays alone
  win.on("closed", () => {
    mainWindow = null;
    if (previewWin && !previewWin.isDestroyed()) previewWin.destroy();
    for (const w of designWins.values()) w.destroy();
  });
  win.once("ready-to-show", () => win.show());
  watchMenu(win);
  win.on("close", (e) => closing(win, e));
  win.on("show", () => stopBackground(win));
  win.webContents.on("context-menu", (_e, params) => nativeContextMenu(win, params));
  // the page asks before going away with unsaved files or running assistants (beforeunload): Electron
  // doesn't show the browser's prompt, so the app asks
  win.webContents.on("will-prevent-unload", (e) => {
    // quit from the menu bar's icon: the question needs its window
    if (!win.isVisible()) comeBack(win);
    const { unsaved, assistantRunning } = menuBarState.state ?? {};
    const message = unsaved && assistantRunning ? "Unsaved files and a running assistant" : unsaved ? "There are unsaved files" : assistantRunning ? "An assistant is still working" : "Leave Pervidere?";
    const detail = [
      unsaved || !assistantRunning ? "Stay to save your edits to disk." : "",
      assistantRunning || !unsaved ? "Closing the app stops running assistant turns. Conversations are kept." : "",
    ].filter(Boolean).join(" ");
    const choice = dialog.showMessageBoxSync(win, { type: "question", buttons: ["Leave", "Stay"], defaultId: 1, cancelId: 1, message, detail });
    if (choice === 0) return e.preventDefault();
    pendingUpdate = null;
    leaving = false;
    for (const w of [win, previewWin]) if (w && !w.isDestroyed()) goneDebuggers.delete(w.webContents.debugger);
  });
  // links to other sites open in the browser, not in the app — web links only: the page shows
  // scanned projects' content, and any other scheme would hand a URL to another app
  // …but for the live preview's own window, which the app draws in
  win.webContents.setWindowOpenHandler((asked) => {
    if (preview.isPreviewWindow(asked, sidecarOrigin, !!previewWin)) return { action: "allow", overrideBrowserWindowOptions: previewWindowOptions(win) };
    if (design.isDesignWindow(asked, sidecarOrigin)) {
      openDesign(win, asked.url);
      return { action: "deny" };
    }
    // that page is the app's own: never a tab of the browser
    if (isWebLink(asked.url) && !isOwnPage(asked.url)) void shell.openExternal(asked.url);
    return { action: "deny" };
  });
  win.webContents.on("did-create-window", (child) => watchPreviewWindow(win, child));
  // the window itself stays on the sidecar (127.0.0.1) and the loading page
  win.webContents.on("will-navigate", (e, url) => {
    if (!isOwnPage(url)) e.preventDefault();
  });
  // will-redirect also fires for frames (the live preview's redirects, e.g. a login redirect), and
  // preventDefault cancels the frame's whole load: pin the main frame only, as will-navigate does
  win.webContents.on("will-redirect", (e) => {
    if (e.isMainFrame && !isOwnPage(e.url)) e.preventDefault();
  });
  void win.loadFile(loadingPage);
  start(win);
}

// ── the live preview's own window (previewWindow.cjs; the page draws it: viewer lib/previewWindow.ts) ──

function previewWindowOptions(win) {
  let saved;
  try {
    saved = preview.savedPlace(readFileSync(previewPlace, "utf8"));
  } catch {
    /* the first time */
  }
  return {
    ...preview.placeOf(saved, screen.getAllDisplays().map((d) => d.workArea), screen.getDisplayMatching(win.getBounds()).workArea),
    minWidth: preview.MIN.width,
    minHeight: preview.MIN.height,
    title: "Live preview",
    ...titleBar.titleBarOptions("preview", barPlatform),
    backgroundColor: "#111214",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged },
  };
}

function watchPreviewWindow(win, child) {
  previewWin = child;
  titleBar.followTitleBar(child, "preview", barPlatform, isOwnPage);
  debugPreviewIn(child);
  const wc = child.webContents;
  wc.on("context-menu", (_e, params) => nativeContextMenu(child, params));
  wc.setWindowOpenHandler(({ url }) => {
    if (isWebLink(url) && !isOwnPage(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // it stays on its one empty page (the frame in it goes where the app goes)
  // (its first load comes through here too)
  wc.on("will-navigate", (e, url) => {
    if (url !== sidecarOrigin + preview.PAGE || wc.getURL().endsWith(preview.PAGE)) e.preventDefault();
  });
  wc.on("will-redirect", (e) => e.isMainFrame && e.preventDefault());
  // the app's shortcuts reach the main window through the menu; this one closes the window it's pressed in
  wc.on("before-input-event", (e, input) => {
    if (!preview.isCloseKey(input, process.platform)) return;
    e.preventDefault();
    child.close();
  });
  // on every way out (its button, Quit, the app bringing it back)
  child.on("close", (e) => closesLater(child, e));
  // …and the previewed app's "leave this page?" doesn't keep it open
  wc.on("will-prevent-unload", (e) => e.preventDefault());
  let timer;
  const keep = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (child.isDestroyed()) return;
      try {
        // (the place it goes back to from full screen)
        writeFileSync(previewPlace, JSON.stringify(child.getNormalBounds()));
      } catch {
        /* the next one opens in the middle */
      }
    }, 300);
  };
  child.on("move", keep);
  child.on("resize", keep);
  child.on("closed", () => {
    clearTimeout(timer);
    if (previewWin === child) previewWin = null;
    if (!win.isDestroyed()) debugPreviewIn(win);
  });
}

// ── a claude.ai design's own window (designWindow.cjs; the page asks: viewer lib/designs.ts) ──

let designSession = null;
/** Its own cookies, kept: you sign in to claude.ai once, and nothing of the app is there. */
function claudeSession() {
  if (designSession) return designSession;
  designSession = require("electron").session.fromPartition(design.PARTITION);
  designSession.setPermissionRequestHandler((_contents, permission, callback) => callback(design.grants(permission)));
  designSession.setPermissionCheckHandler((_contents, permission) => design.grants(permission));
  return designSession;
}
const designPreferences = () => ({ session: claudeSession(), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged });

/** The design in a window: the one it already has, else a new one a step from the last. */
function openDesign(win, url) {
  const id = design.designId(url);
  const open = designWins.get(id);
  if (open) {
    // another artboard of it, or the same link again
    if (open.webContents.getURL() !== url) void open.loadURL(url).catch(() => {});
    if (open.isMinimized()) open.restore();
    open.show();
    open.focus();
    return;
  }
  const place = preview.placeOf(undefined, [], screen.getDisplayMatching(win.getBounds()).workArea);
  const step = (designWins.size % 6) * 28;
  const child = new BrowserWindow({
    ...place,
    x: place.x + step,
    y: place.y + step,
    minWidth: 480,
    minHeight: 400,
    title: "Design",
    backgroundColor: "#111214",
    autoHideMenuBar: true,
    webPreferences: designPreferences(),
  });
  designWins.set(id, child);
  child.on("closed", () => designWins.delete(id));
  watchDesignPage(child, url);
  void child.loadURL(url).catch(() => {});
}

/** A design's page, or its sign-in's own window: it stays on claude.ai, any other link opens in the browser. */
function watchDesignPage(child, home) {
  const wc = child.webContents;
  wc.on("context-menu", (_e, params) => nativeContextMenu(child, params, home));
  wc.setWindowOpenHandler(({ url }) => {
    // "Continue with Google" and the like
    if (home && design.isSignIn(wc.getURL()) && design.goes(url, wc.getURL()) === "stay")
      return { action: "allow", overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true, webPreferences: designPreferences() } };
    if (isWebLink(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("did-create-window", (popup) => watchDesignPage(popup));
  wc.on("will-navigate", (e, url) => {
    const to = design.goes(url, wc.getURL());
    if (to === "stay") return;
    e.preventDefault();
    if (to === "browser") void shell.openExternal(url);
  });
  wc.on("will-redirect", (e) => {
    if (e.isMainFrame && new URL(e.url).protocol !== "https:") e.preventDefault();
  });
  // ⌘W: the menu's would close a tab of the main window
  wc.on("before-input-event", (e, input) => {
    if (!preview.isCloseKey(input, process.platform)) return;
    e.preventDefault();
    child.close();
  });
  // claude.ai saves as you edit: closing, and quitting the app, never wait for its page
  wc.on("will-prevent-unload", (e) => e.preventDefault());
  // (-3: another page was asked for meanwhile)
  wc.on("did-fail-load", async (_e, code, reason, _url, isMainFrame) => {
    if (!home || !isMainFrame || code === -3 || child.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(child, { type: "warning", message: "Couldn't open the design", detail: `claude.ai didn't load (${reason}). Check your internet connection, then try again.`, buttons: ["Try again", "Open in browser", "Close"], defaultId: 0, cancelId: 2 });
    if (child.isDestroyed()) return;
    if (response === 0) return void child.loadURL(home).catch(() => {});
    if (response === 1) void shell.openExternal(home);
    child.close();
  });
}

/**
 * The native right-click menu for what the page leaves to the system (Electron shows none on its
 * own): text fields (spelling, Undo / Redo, Cut / Copy / Paste, Select all), selected text, web
 * links and images. The app's own menus call preventDefault, and then this event never comes.
 * `design`: the claude.ai design the window shows.
 */
function nativeContextMenu(win, params, design) {
  const items = [];
  const sep = () => items.length && items[items.length - 1].type !== "separator" && items.push({ type: "separator" });
  if (params.isEditable) {
    for (const word of params.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) });
    if (params.misspelledWord) {
      items.push({ label: "Add to dictionary", click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
      sep();
    }
    items.push({ role: "undo", enabled: params.editFlags.canUndo }, { role: "redo", enabled: params.editFlags.canRedo });
    sep();
    items.push(
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "pasteAndMatchStyle", enabled: params.editFlags.canPaste },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    );
  } else {
    if (params.linkURL && isWebLink(params.linkURL)) {
      items.push({ label: "Open link", click: () => void shell.openExternal(params.linkURL) }, { label: "Copy link", click: () => clipboard.writeText(params.linkURL) });
      sep();
    }
    if (params.mediaType === "image" && params.srcURL) {
      items.push({ label: "Copy image", click: () => win.webContents.copyImageAt(params.x, params.y) });
      sep();
    }
    if (params.selectionText.trim()) {
      items.push({ role: "copy" });
      if (process.platform === "darwin") items.push({ label: `Look up "${params.selectionText.trim().slice(0, 24)}"`, click: () => win.webContents.showDefinitionForSelection() });
    }
  }
  if (design) {
    sep();
    items.push({ label: "Reload", click: () => win.webContents.reload() }, { label: "Open in browser", click: () => void shell.openExternal(design) }, { type: "separator" }, { label: "Copy link to the design", click: () => clipboard.writeText(design) });
  }
  if (items.length && items[items.length - 1].type === "separator") items.pop();
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

// ── flows with the window closed (background.cjs) ───────────────────────────────────────────────
// Closing the window hides it while a flow is on and you want them to go on: the page keeps running
// (no throttling, no App Nap), an icon in the menu bar says so. ⌘Q and the icon's Quit really quit.

/** The app is quitting: windows close for good. */
let leaving = false;
/** While the window is hidden: the menu bar icon and the App Nap blocker. */
let inBackground = null;
/** The question is on screen: another press on the red button doesn't ask twice. */
let asking = false;

function closing(win, e) {
  const bg = menuBarState.state?.background;
  const what = background.onClose({ leaving, updating: !!pendingUpdate, bg });
  if (what === "close") return void closesLater(win, e);
  e.preventDefault();
  if (what === "hide") return goBackground(win);
  if (asking) return;
  asking = true;
  const q = background.question(bg);
  void dialog
    .showMessageBox(win, { type: "question", message: q.message, detail: q.detail, buttons: q.buttons, defaultId: 0, cancelId: 2, checkboxLabel: q.checkboxLabel })
    .then(({ response, checkboxChecked }) => {
      if (response === 2) return;
      if (checkboxChecked) runMenuCommand(`background:${response === 0 ? "keep" : "quit"}`);
      if (response === 0) goBackground(win);
      else app.quit();
    })
    .finally(() => (asking = false));
}

function goBackground(win) {
  if (win.isDestroyed()) return;
  // a full screen window leaves a black screen behind when it's hidden
  if (win.isFullScreen()) {
    win.once("leave-full-screen", () => goBackground(win));
    return win.setFullScreen(false);
  }
  win.webContents.setBackgroundThrottling(false);
  if (!inBackground) {
    const tray = new Tray(trayIcon);
    tray.setToolTip("Pervidere");
    if (process.platform !== "darwin") tray.on("click", () => comeBack(win));
    inBackground = { tray, awake: powerSaveBlocker.start("prevent-app-suspension") };
  }
  drawTray();
  if (previewWin && !previewWin.isDestroyed()) previewWin.hide();
  for (const w of designWins.values()) w.hide();
  win.hide();
}
function stopBackground(win) {
  if (!inBackground) return;
  inBackground.tray.destroy();
  powerSaveBlocker.stop(inBackground.awake);
  inBackground = null;
  if (!win.isDestroyed()) win.webContents.setBackgroundThrottling(true);
}
function comeBack(win) {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (previewWin && !previewWin.isDestroyed()) previewWin.showInactive();
  for (const w of designWins.values()) if (!w.isVisible()) w.showInactive();
  win.show();
  win.focus();
}
function drawTray() {
  if (!inBackground) return;
  const items = background.trayTemplate(menuBarState.state?.background).map(({ action, ...it }) => ({
    ...it,
    ...(action === "open" ? { click: () => mainWindow && comeBack(mainWindow) } : action === "quit" ? { click: () => app.quit() } : {}),
  }));
  inBackground.tray.setContextMenu(Menu.buildFromTemplate(items));
}

// ── the menu bar (menu.cjs: the skeleton, the page's state sanitised, the template) ──────────────
// The page publishes what applies (viewer lib/appMenu.ts, `window.__pvMenu`): main long-polls it
// with `next(version)`, applies it as a patch or a rebuild, and sends a click back as `run(id)`.
// Both calls are one fixed expression with JSON data, on the sidecar's own http page only
// (`shouldTalkTo`); the page gets nothing from Electron. The app commands' shortcuts are the page's
// own keys, shown in the menu: `before-input-event` leaves them to the page (`isAppKey`).

const menuEnv = { platform: process.platform, isPackaged: app.isPackaged, appName: "Pervidere" };
/** What the page said last (sanitised), the template on screen, the loop's generation, the generation of the loop running (-1: none). */
const menuBarState = { state: null, template: null, gen: 0, live: -1 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function menuTalks(win) {
  return !!win && !win.isDestroyed() && menuBar.shouldTalkTo(win.webContents.getURL(), sidecarOrigin);
}

/** A click on an app command: the page runs it (an unknown id does nothing there). */
function runMenuCommand(command) {
  const win = mainWindow;
  if (menuTalks(win)) void win.webContents.executeJavaScript(`window.__pvMenu&&window.__pvMenu.run(${JSON.stringify(command)})`, true).catch(() => {});
  // the marks show only what the page reports (Electron flips a checkbox / radio on click)
  const menu = Menu.getApplicationMenu();
  if (menu && menuBarState.template) menuBar.restoreChecked(menuBarState.template, (id) => menu.getMenuItemById(id));
}

/** The template's plain items with their clicks. */
function withClicks(items) {
  return items.map((it) => {
    const { command, action, menuFired: _f, submenu, ...rest } = it;
    const out = { ...rest };
    if (submenu) out.submenu = withClicks(submenu);
    if (command) out.click = () => runMenuCommand(command);
    else if (action === "report") out.click = () => void shell.openExternal(menuBar.ISSUES_URL);
    else if (action === "devtools") out.click = (_item, win) => win?.webContents.toggleDevTools();
    return out;
  });
}

/** The menu for the state now: changed in place when only marks, enabled or labels moved. */
function applyMenu() {
  const next = menuBar.buildTemplate(menuBarState.state, menuEnv);
  const menu = Menu.getApplicationMenu();
  const diff = menu && menuBarState.template ? menuBar.diffTemplates(menuBarState.template, next) : { rebuild: true };
  menuBarState.template = next;
  if (diff.rebuild) return Menu.setApplicationMenu(Menu.buildFromTemplate(withClicks(next)));
  menuBar.applyPatches(diff.patches, (id) => menu.getMenuItemById(id));
}

/** Forgets the page's state (another page committed, or not the sidecar's): every app command disabled, the loop ended. */
function dropMenuState() {
  menuBarState.gen++;
  if (menuBarState.state !== null) {
    menuBarState.state = null;
    applyMenu();
  }
}

/** Follows the page's state (menu.cjs `followMenu`) until a newer generation or it stops being the sidecar's page. */
async function pumpMenu(win) {
  const gen = ++menuBarState.gen;
  menuBarState.live = gen;
  try {
    // the page defines __pvMenu once its settings are synced (main.tsx): asked again meanwhile
    await menuBar.followMenu({
      ask: (version) => win.webContents.executeJavaScript(`window.__pvMenu?window.__pvMenu.next(${version}):null`),
      alive: () => gen === menuBarState.gen && menuTalks(win),
      apply: (state) => {
        // an assistant began to wait with the app behind: the Dock icon bounces once (the notification is the page's own)
        if ((state?.calls ?? 0) > (menuBarState.state?.calls ?? 0) && !win.isFocused()) {
          if (app.dock) app.dock.bounce("informational");
          else win.flashFrame(true);
        }
        // a notification pressed with the window hidden
        if ((state?.background?.raise ?? 0) > (menuBarState.state?.background?.raise ?? 0) && !win.isVisible()) comeBack(win);
        if ((state?.previewRaise ?? 0) > (menuBarState.state?.previewRaise ?? 0) && previewWin && !previewWin.isDestroyed()) {
          if (previewWin.isMinimized()) previewWin.restore();
          previewWin.show();
          previewWin.focus();
        }
        menuBarState.state = state;
        applyMenu();
        drawTray();
      },
      sleep,
    });
  } finally {
    if (menuBarState.live === gen) menuBarState.live = -1;
  }
}

function watchMenu(win) {
  const wc = win.webContents;
  /** One webContents event through menu.cjs `menuLoopAction`. */
  const on = (event, isMainFrame = true) => {
    const action = menuBar.menuLoopAction(event, { isMainFrame, talks: menuTalks(win), live: menuBarState.live === menuBarState.gen });
    if (action === "drop") dropMenuState();
    else if (action === "pump") void pumpMenu(win);
  };
  // dropped only once another document commits: a navigation that starts and never commits
  // ("Stay" in the beforeunload prompt, a refused link, a 204) leaves the page and its menu as they were
  wc.on("did-navigate", () => on("did-navigate"));
  wc.on("did-finish-load", () => on("did-finish-load"));
  wc.on("did-fail-load", (_e, _code, _desc, _url, isMainFrame) => on("did-fail-load", isMainFrame));
  wc.on("did-stop-loading", () => on("did-stop-loading"));
  // an app command's key goes to the page alone (it handles it as in a browser); every other key
  // (the roles': Copy, Quit…, and ⌘W's Close Tab) reaches the menu as before
  wc.on("before-input-event", (_e, input) => {
    if (input.type === "keyDown") wc.setIgnoreMenuShortcuts(menuBar.isAppKey(input, menuBarState.template, process.platform));
  });
}

// Chromium gives a page six connections to one server, and each open stream keeps one (terminals, a
// running script, assistants' turns, the file watcher): with six taken every other request waited for
// good, saving and "is the server there?" too. No limit to the app's own machine (DESK-5).
app.commandLine.appendSwitch("ignore-connections-limit", "127.0.0.1");
app.setName("Pervidere");
// no <webview> tags (they could turn Node back on), whichever page asks
app.on("web-contents-created", (_e, contents) => {
  contents.on("will-attach-webview", (e) => e.preventDefault());
});
app.whenReady().then(() => {
  const { session } = require("electron");
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    // a screenshot of the live preview: the viewer's own top frame only (setDisplayMediaRequestHandler below picks the source)
    if (permission === "display-capture") return callback(!!details.isMainFrame && isOwnPage(details.requestingUrl ?? ""));
    if (TOP_FRAME_ONLY.has(permission)) return callback(!!details.isMainFrame && isOwnPage(details.requestingUrl ?? ""));
    callback(ALLOWED_PERMISSIONS.has(permission) && isLoopback(details.requestingUrl ?? ""));
  });
  // the app's own top frame only (a previewed app in its frame, never)
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    if (TOP_FRAME_ONLY.has(permission)) return !!details.isMainFrame && isOwnPage(details.requestingUrl ?? requestingOrigin);
    return ALLOWED_PERMISSIONS.has(permission) && isLoopback(requestingOrigin);
  });
  // Live preview screenshots (viewer lib/previewShot.ts): the viewer itself — the window's top frame on
  // the sidecar — may capture its own window, without a picker; nothing else (a previewed app in its
  // frame, another page) can capture anything
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const frame = request.frame;
    if (frame && !frame.parent && isOwnPage(frame.url) && !request.audioRequested) callback({ video: frame });
    else callback({});
  });
  app.setAboutPanelOptions({ applicationName: "Pervidere", applicationVersion: app.getVersion() });
  applyMenu();
  createWindow();
});
app.on("window-all-closed", () => app.quit());
// the Dock icon pressed with the window hidden
app.on("activate", () => {
  const win = mainWindow;
  if (win && !win.isVisible()) comeBack(win);
});
app.on("will-quit", () => {
  if (!pendingUpdate) return;
  update.startSwap({ pid: process.pid, app: bundle, updateDir, ...pendingUpdate });
  pendingUpdate = null;
});
app.on("before-quit", (e) => {
  leaving = true;
  if (!sidecar || sidecar.exitCode !== null || app.isQuitting) return;
  // first ask it to stop the package.json scripts it runs (their own process groups), then kill it
  e.preventDefault();
  app.isQuitting = true;
  const stop = () => {
    try {
      sidecar.stdin.write("quit\n");
    } catch {}
    setTimeout(() => {
      sidecar?.kill();
      app.quit();
    }, 400);
  };
  if (!pendingUpdate) return stop();
  // an update: the sidecar first gives the saved sign-ins to the new build (scanner/src/keychainHandover.ts)
  let handed = false;
  const done = (passed = false) => {
    if (handed) return;
    handed = true;
    if (passed !== true) pendingUpdate = null;
    stop();
  };
  let said = "";
  sidecar.stdout.on("data", (d) => {
    said += d;
    if (said.includes("PERVIDERE_UPDATE_REFUSED")) done();
    else if (said.includes("PERVIDERE_HANDED_OVER")) done(true);
  });
  sidecar.once("exit", () => done());
  setTimeout(done, 45_000);
  try {
    sidecar.stdin.write("hand-over\n");
  } catch {
    done();
  }
});
