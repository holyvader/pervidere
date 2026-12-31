---
name: desktop
description: Build, run or change the desktop app (Electron, packages/desktop) and its sidecar — the Bun-compiled local server (packages/server) that embeds the viewer, runs the scanner in-process and ships TypeScript 7's native binary. Use for packaging for macOS, sidecar/server API changes, or when the packaged app behaves differently from `bun run dev`.
---

# Desktop app (Electron + Bun sidecar)

## Shape
- `packages/server` (`@pervidere/server`) — `src/server.ts` is the packaged app's backend: `Bun.serve` on
  127.0.0.1 (port from `--port`, 0 = random), serves the built viewer and the **same API as the Vite
  plugin** (`/api/snapshots`, `/api/fs`, `POST /api/scan`, `/api/git/*`…), with the same loopback-Host /
  same-Origin guard. Reading a project runs on a thread of its own (`@pervidere/scanner/apart`: `scanApart`, `refreshApart`, `snapshotApart`; SRV-R2), never on the server's: linking and writing a big one takes seconds. Prints
  `PERVIDERE_SERVER_URL=http://127.0.0.1:<port>` once listening.
  **Any API change must land in both** `packages/viewer/vite-plugin-snapshots.ts` and `server.ts`.
- `packages/server/build.ts` — builds the viewer, generates `src/embedded.generated.ts`
  (git-ignored; one `with { type: "file" }` import per dist file), compiles server + scanner worker
  into one executable and copies TypeScript 7's native `tsc` next to it:
  `packages/desktop/binaries/pervidere-server-<target triple>` and `binaries/tsgo/` (`tsc` + all `lib.*.d.ts`),
  and copies the repo's `plugins/` (Linear, Jira) to `binaries/builtin-plugins/`.
- **Built-in plugins**: `builtinPluginsDirFor` (scanner/src/plugins.ts) = the sidecar's `--builtin-plugins <dir>`,
  else `PERVIDERE_BUILTIN_PLUGINS_DIR` (set but empty: none), else from source the repo's `plugins/` (a compiled
  sidecar — `import.meta.dir` in `$bunfs` — has no fallback). Plain folders on disk, not embedded: the
  plugin reader lstat's, realpath's and hashes them like a user plugin (same integrity, so the same consent).
  Listed with `builtin: true`; never written or removed (`/remove` → 400); a user-folder plugin with the same
  id wins (`overridesBuiltin`), and removing it keeps the keychain entries (bound by id). The server logs
  `plugins: <dir>; built in: <dir|none>` at start.
- **The app's old name** (up to 0.1.66): `legacy.cjs` copies the old data folder and
  sign-ins on the first launch (never moves or changes them; open worktrees are linked, not copied), and
  `packages/schema/src/legacy.ts` lists every old name still read (settings, keychain, `git config` keys,
  thread branches and markers, the plugin global). New code writes the new names only; legacyNames.test.ts
  fails when an old one appears outside those files.
- `packages/desktop` (`@pervidere/desktop`) — Electron. `main.cjs`: opens the window on `loading/index.html`,
  spawns the sidecar with `--port 0 --snapshots <appData>/dev.pervidere.app/snapshots --log
  ~/Library/Logs/dev.pervidere.app/server.log --builtin-plugins <resources>/builtin-plugins` and `PERVIDERE_TSGO_PATH=<resources>/tsgo/tsc`, navigates to
  the URL it prints, shows why it died on the loading page (`window.pvServerFailed`). On quit it writes
  `quit` to the sidecar's stdin and kills it 400 ms later (a closed stdin also makes it stop its
  scripts). The page gets **nothing from Electron**: no preload, `contextIsolation` + `sandbox`, the
  window stays on the sidecar (127.0.0.1) and the loading page, only http(s) links open in the browser.
  `will-navigate` and `will-redirect` pin the main frame only (`will-redirect` also fires for frames, and
  its preventDefault cancels the frame's load: the live preview's redirects must go through), so plugin code must never run in a document, only in the
  worker inside the plugin's sandboxed iframe (viewer lib/pluginHost.ts).
- Plugin network (`/api/plugins/fetch`, scanner/src/pluginNet.ts) resolves once, blocks private /
  loopback / link-local / mapped addresses, pins the checked address for the socket (the name stays
  for SNI and Host) and never follows redirects; checked under Bun and Node (test/pluginTransport).
  A Bun-hosted `https.createServer` never calls `SNICallback` (sni stays null), so SNI can't be asserted
  with a Bun test server: test/tlsProbe.ts gives the server a cert for `example.test` only (test CA
  through the injectable `ca`) and asserts success on the pinned address and `ERR_TLS_CERT_ALTNAME_INVALID`
  for another name — that proves the name went out as SNI.
  Plugin secrets live in the OS keychain through `Bun.secrets` (service `dev.pervidere.app.plugins`,
  `<plugin>/<secret>`; a basic secret's value is `username:token`), with a 0600 index of names/bindings
  (and a slot secret's one saved host) in `<data>/plugin-secrets.json`; `PluginSecrets.savedHost` is the
  one validity rule for `/fetch`'s hosts, `GET /secrets`, `isPluginLink` (`/api/open`) and the value; on a
  keychain platform error they are kept for the session only. `PERVIDERE_FAKE_NET=1` / `PERVIDERE_FAKE_KEYCHAIN=1`
  (exactly "1") switch both to fakes, also in the packaged app (the Plugins page says so).
- **Flows with the window closed** (`background.cjs`, pure like `menu.cjs`; the page's side is viewer `lib/background.ts`, sent
  with the menu's state): closing the window while a flow is on hides it instead, if the user chose so (asked the first time;
  `pervidere.closeWithFlows`). Hidden: no throttling, an App Nap blocker, a menu bar icon (`tray/`, `trayTemplate.png` from
  `tray.svg`) with what runs, Open and Quit. ⌘Q, the icon's Quit and an update always end the app (`leaving`, `pendingUpdate`).
  e2e: `ONLY=background bun --cwd packages/desktop e2e`.
- **The live preview's own window** (`previewWindow.cjs`, pure; the page's side is viewer `lib/previewWindow.ts` + `components/views/PreviewWindow.tsx`):
  the one window besides the main one (`mainWindow`; never `getAllWindows()[0]`). The page opens `/preview-window.html` by name and draws the preview in it
  through a portal inside `DesignSystemWindow` (own emotion cache and Ark environment; `mirrorLook` copies the CSS and the theme). Only the app's own frame may
  open it (`isPreviewWindow` checks the referrer), one at a time. Code drawn in it uses `useOwnWindow()` instead of `window` / `document`, never
  `instanceof HTMLElement` (another realm), and posts to the frame with that window's `pvPost`. `debugPreviewIn` moves the debugger with it; the
  place is kept in `<userData>/preview-window.json`. e2e: `bun packages/desktop/e2e/previewWindow.ts` (starts the sidecar from source through `PERVIDERE_SIDECAR_BIN`).
  A window destroyed while its page stands on a breakpoint hangs the app: `closesLater` lets the debugger go, waits for the page, then closes (`ONLY=quit REPEAT=4`).
- **The Mac's title bar** (`titleBar.cjs`, pure; the page's side is viewer `components/titleBar.css`; DESK-7): the app's window and the live preview's are made with
  `titleBarStyle: "hidden"`, so the window buttons stand in the app's own bar. The shell marks `<body data-window-buttons="app|preview">` while they are over the page (not in
  full screen); under that mark the bar makes room and moves the window. Whatever can be pressed in the top 38 px needs `-webkit-app-region: no-drag` (buttons in `[data-topbar]`,
  dialogs and menus have it), or a click there moves the window. A claude.ai design keeps the system's bar. e2e on Linux: `bun packages/desktop/e2e/titleBar.ts [outDir]` (`PERVIDERE_TITLE_BAR=darwin`, from source only).
- **claude.ai designs' windows** (`designWindow.cjs`, pure; the page's side is viewer `lib/designs.ts`; DESK-6): claude.ai can't be framed, so a design's
  link opens the real page in a window per design, with a session of its own (`persist:claude-ai`). The page asks with an `<a target="pervidere-design"
  referrerpolicy="origin">`: the shell knows the app by the referrer, which the server's `Referrer-Policy: no-referrer` hides from a plain `window.open`.
  Claude reads designs through Claude Code's artifact tools (`scanner/src/designs.ts`: `CLAUDE_CODE_ARTIFACT=1`, undocumented, only in a conversation
  with such a link; a hook refuses everything but reading). e2e: `bun packages/desktop/e2e/designWindow.ts` (a stand-in answers for claude.ai).
- **The menu bar** (native, macOS-style: App, File, Edit, View, Panels, Go, Run, Git, Window, Help; Develop → Web
  Inspector + Reload from source only; never Electron's default menu: its Toggle Developer Tools and zoom
  shortcuts would take ⌘+ / ⌘- from the diagram). `menu.cjs` (pure, no `require("electron")`, bun-tested in
  `test/menu.test.ts`, typed by `menu.d.cts`) owns the skeleton, `sanitizeState`, `buildTemplate`,
  `acceleratorOf` (keyHint glyphs → accelerators), `isAppKey`, `diffTemplates`, `restoreChecked`,
  `shouldTalkTo`. The page owns behaviour: viewer `lib/appMenu.ts` maps each command id to an existing
  function and rule (mostly the palette's own command: enabled exactly when `listCommands()` lists it),
  publishes `window.__pvMenu = {next, run, calls}`. main long-polls `next(version)` and sends clicks as
  `run(id)` — one fixed `executeJavaScript` expression with JSON data, only on the sidecar's own http page
  (`shouldTalkTo`); the page gets nothing from Electron (no preload, no IPC). The loop (`followMenu`) never gives up while it's the same generation on the sidecar's page (no answer: 250 ms, then 2 s); `menuLoopAction` drops the state only on a committed navigation (`did-navigate`) and restarts a dead loop on `did-stop-loading` / a main-frame `did-fail-load` (a navigation that never commits: beforeunload "Stay", a refused link, a 204). State is untrusted: ≤ 64 KB,
  known ids, booleans, labels ≤ 80 chars, capped lists, convertible keys. Marks / enabled / labels are patched
  in place; items, order or accelerators changing rebuild. **Keys stay the page's**: shortcuts are shown,
  and `before-input-event` calls `setIgnoreMenuShortcuts(isAppKey(...))` so an app command's key reaches the
  page alone (as in Chrome); roles' keys (⌘C, ⌘Q…) work as before. **⌘W** is menu-fired Close Tab while a
  Code tab is open (Close Window → ⇧⌘W), else Close Window. A parity test (viewer test/appMenu.test.ts)
  fails when an id exists on one side only. Things a component owns (folder switcher, diagram zoom, branch
  chip, selection history) register in viewer `lib/menuHooks.ts`.
- **Menu e2e on Linux** (`bun --cwd packages/desktop e2e`, e2e/menu.ts): needs Electron's binary (`node
  install.js` in node_modules/electron once) and xvfb-run (the script re-runs itself under `xvfb-run -a`).
  It builds the viewer (or `VDIST=<dir>`), scans two fixture copies (one outside git), starts
  `server.ts --static` from source, and launches Electron with `PERVIDERE_SIDECAR_URL=http://127.0.0.1:<port>`
  (from source only, loopback http only: skips spawning the sidecar), `--no-sandbox` and a temp
  `--user-data-dir`; reads `Menu.getApplicationMenu()` with `app.evaluate`, clicks items with
  `item.click(undefined, win)`, presses keys with `webContents.sendInputEvent`. macOS key order can't be
  checked there: see the manual Mac list in the PR.
- `packages/desktop/package.ts` — `@electron/packager`: `Pervidere.app` (bundle id
  `dev.pervidere.app`, the version from `package.json`, `LSMinimumSystemVersion` 13.0 — Bun's minimum),
  the sidecar, `tsgo/`, `builtin-plugins/` and `loading/` as resources, ad-hoc signed (nested executables first), and a
  `.dmg` in `out/` made by **appdmg**: its window (660 × 400) is `dmg/background.png` + `@2x` (combined
  into a Retina TIFF), drawn like the app draws a diagram in its Paper palette: the app in a file frame,
  Applications in a dashed folder frame, an "installs" relation, on the dot grid; Finder's icons sit in
  the frames (165,192 / 495,192). Icons 128 px; the app icon is the volume's.
  **Light in both appearances, on purpose**: Finder draws a background picture on white even in Dark Mode
  (a transparent one doesn't let its dark window through; only a window with no picture follows the
  appearance) and keeps the icons' names black over a picture, so a light picture reads either way.
  Change the look in `dmg/background.html`, then `bun packages/desktop/dmg/render.ts` (headless
  Chromium, the design system's bundled fonts) and commit the PNGs. Unmount an open copy before
  opening a rebuilt one (`hdiutil detach "/Volumes/Pervidere"`): otherwise it mounts as
  "Pervidere 1" and Finder shows the old one.
  appdmg runs as **its CLI under Node**: its `macos-alias` addon doesn't link CoreFoundation and only
  loads inside Node (Bun: "symbol not found … _kCFURLVolumeNameKey"). `macos-alias` and `fs-xattr` are
  in the root `trustedDependencies` (native builds).
- The data folders are the ones the app has always had (from its Tauri days, until 0.1.33): projects,
  snapshots and `viewer-storage.json` carry over.

## Gotchas (each cost a debugging round)
- **Six connections**: Chromium allows a page six to one server, and every NDJSON stream (watch, terminals, debugger, script log, tests,
  each assistant's turn) keeps one; with six taken every other request hangs and "Can't reach the app's server" shows while the server is
  fine. `main.cjs` lifts it with `ignore-connections-limit` (DESK-5; e2e: `bun packages/desktop/e2e/connections.ts`). A browser on
  `bun run dev` still has the limit: don't add a stream where an existing one can carry the events.
- The window has **no browser UI and a new origin each launch**: the viewer must behave the same as in Chrome on `bun run dev`. See the `frontend` skill, "Same behaviour in the web app and the desktop app", for the rules and the sidecar test recipe.
- oxc's napi loaders pick their `.node` file at runtime, so `bun build --compile` doesn't embed them.
  `build.ts`'s plugin rewrites `require('@oxc-*/binding-<platform>')` **and** the
  `require('…/package.json').version` checks (otherwise the binding is rejected with
  "Cannot find native binding").
- TypeScript 7's Go binary can't run from inside a Bun executable → it ships as a resource folder,
  and the scanner takes its path from `PERVIDERE_TSGO_PATH` (`types/tsgo.ts`). The npm build of tsgo does
  **not** embed its lib files: without `lib.*.d.ts` next to it, it panics on the first request.
- Tree-sitter's grammars (Java, Kotlin, C#: `packages/scanner/grammars/*.wasm`) and its own `web-tree-sitter.wasm` ship the same way:
  `build.ts` copies them to `binaries/grammars/`, `package.ts` makes it a resource, `main.cjs` names it in `PERVIDERE_GRAMMARS_DIR`
  (`scanner/src/languages/grammars.ts`). Without the folder the server still runs: those languages are left out, with a line in the log.
- The tsgo async client never rejects pending requests when its process dies, which used to hang
  the scan (the UI showed "scanning" forever). `applyTypes` watches the child and races its exit, so a
  crash becomes a "type pass skipped" warning and the scan finishes without types.
- Test packaged scans with an **empty `PERVIDERE_CACHE_DIR`**: cached files skip parsing and the
  type pass, which hid the missing lib files (the original bug).
- **oxc-parser's loader is ESM with `createRequire(import.meta.url)`**: the bundler can't follow
  that `require`, so the `.node` path stayed a runtime string pointing into the *build machine's*
  node_modules. It worked on the build Mac and failed everywhere else ("The local server stopped").
  `build.ts` strips the `createRequire` line and the WebContainer fallback, then **guards** the
  result: both addons must appear as `/$bunfs/root/*.node`, and no build-machine path may remain.
  Test "another machine" by hiding the local `.node` files while running the sidecar.
- macOS signing: ad hoc (`codesign --sign -`), the sidecar and `tsgo/tsc` first, then the bundle (Apple Silicon won't run unsigned code). No hardened runtime: it would need entitlements for the sidecar (allow-jit, unsigned-executable-memory for JavaScriptCore, disable-library-validation for the embedded oxc addons) — add them with it, for notarization.
- If the sidecar dies, `main.cjs` shows the reason (exit code/signal and the last stderr lines) on the
  bundled loading page (`window.pvServerFailed`), with the quarantine fix command.
- Downloaded builds are still quarantined and not notarized: users need right-click → Open, or
  `xattr -dr com.apple.quarantine "/Applications/Pervidere.app"`. A real fix needs a
  Developer ID certificate plus notarization.
- **Claude Code (`/api/agent`, `scanner/src/agent.ts`)** runs the user's installed `claude` through the
  Agent SDK (`pathToClaudeCodeExecutable`), never the SDK's bundled binary (the optional
  `@anthropic-ai/claude-agent-sdk-<platform>` packages, ~380 MB, stay out of the app). An app launched
  from Finder gets launchd's short PATH, so `findClaude` also looks in `~/.local/bin`, `/opt/homebrew/bin`…
  (`PERVIDERE_CLAUDE_PATH` overrides). Test the sidecar with `env -i HOME USER LOGNAME TMPDIR PATH=/usr/bin:/bin`:
  without `USER`/`TMPDIR` the CLI can't read its Keychain login and answers "Not logged in".
  With `snapshot` in the request the open snapshot follows the edits (`scanner/src/refresh.ts`: same
  file, debounced, typed once per turn); the sidecar refreshes through `refreshApart`, the Vite plugin through
  `cli.ts --refresh`. The viewer's own refresh deletes older snapshots, so a refresh whose file is gone
  takes the project's newest working-tree snapshot (`--root`) and the session follows that one.
  Claude's changes are a comparison (`scanner/src/sessionDiff.ts`): a conversation's first turn takes a
  baseline (the open snapshot + the working tree as a commit written through a temporary index, `.explorer/`
  left out: no ref, the checkout untouched), sent back as `baseline` by later turns (kept in the server's
  memory, 8 at most); every refresh event carries `diff` (with `session`), computed in the agent's process.
  Discard (`discardChanges`) diffs the baseline commit against a fresh worktree commit and writes the
  baseline's blobs back (bytes, binary-safe), removes what Claude added (and the folders left empty), only
  inside the project folder; refused while Claude works or a project is opening.
- The Claude panel's conversations are kept per project (`scanner/src/agentHistory.ts`, GET / PUT
  /api/agent/history): one JSON file per project (sha1 of its real path) in `agent-history/` next to the
  snapshots folder (dev: `.explorer/agent-history/`), at most 50 past ones and 16 MB, written atomically.
- Images and files sent with a message (`scanner/src/agentAttachments.ts`): base64 in the POST /api/agent body
  (`attachments`: ≤ 10, 20 MB each, 30 MB together), saved to `agent-attachments/<uuid>/<name>` next to the
  snapshots folder (swept after 30 days), each folder added to the turn's `additionalDirectories`; PNG / JPEG /
  GIF / WebP ≤ 3.75 MB and PDFs also go inline as image / document blocks (the prompt becomes one SDK user
  message). GET /api/agent/attachment?id= serves one back with a sandbox CSP (both servers).
- The agents and skills Claude Code reads (`scanner/src/agentLibrary.ts`, `libraryRequest`): GET
  /api/agent/library?path= lists `.claude/agents/*.md` and `.claude/skills/*/SKILL.md` of the project (editable)
  and of `~/.claude` (read-only), plus four built-ins passed as `agents`; POST /library/save | /library/delete
  write only inside the project's `.claude/` (names `^[a-z0-9][a-z0-9-]{0,63}$`, no symlinks on the path, create
  via O_EXCL + link → 409 when it exists, 409 while Claude works). Both servers call the same handler.
- Loop graphs (`scanner/src/agentLoops.ts`, `loopsRequest`): GET /api/agent/loops?path= lists the project's
  `.claude/loops/*.json`; POST /api/agent/loops/save | /loops/delete write them (the isTrusted gate, 128 KB body →
  413, known project roots only, no links, canonical JSON). Both servers call the same handler.
- **Claude threads** (`scanner/src/threads.ts`, `threadsRequest`; both servers call it): GET /api/threads?path=
  (Main + the project's records, `self` when the path is a thread's worktree), POST /api/threads {path, title,
  isolated} (≤ 12; isolated → branch `pervidere/<slug>-<id6>` + a locked linked worktree under the app data's
  `threads/<repoHash>/<id>/tree`, hooks off), POST /api/threads/finish {path, id, action: apply|keep|discard}
  (apply = `git apply` of the branch's diff; keep/discard compare-and-swap on the branch, never a non-`pervidere/`
  branch, only `git worktree remove`; one finish per thread at a time, no turn meanwhile → 409); bodies capped
  at 64 KB → 413. Dev worktrees: `<tmp>/pervidere-threads/<hash of the data folder>`; the start-up sweep removes only
  trees whose marker names its own data folder and whose record is finished.
  Records: `thread-records/<rootHash>.json`. Turns take `thread` (one session per `{root, thread}`, ≤ 3 running →
  429), `effort`, `instructions`; history per thread (`<hash>-<thread>.json`). `/api/snapshots` returns `threadsRoot`.
- **Parallel writers** (`scanner/src/forks.ts`, routed inside `threadsRequest`, so both servers have them): POST
  /api/threads/fork {path, thread?, group, loop?, handoff?, lanes:[{lane,label?,carry?,writes?}]} makes one snapshot
  commit of the host (the thread's folder, from its record) and a locked worktree per writer on `pervidere/par-<id6>-<lane>`
  under threadsRoot (marker with `fork`/`lane`: never a thread, and no turn may be rooted in it: A11); POST
  /fork/finish {path,id,action: merge|keep|discard} merges in branch order with plain `git merge-tree` (host taken as a
  commit on the base, so git 2.38 works; never `--merge-base`), moves conflicted lanes' branches before one `git apply`;
  GET /forks?path=. Turns take `fork` (+ `lane`): cwd from the record, `treeDenial` hook + canUseTool line, worktree
  tools off, `blockWritesOutsideWorkingDirectories`. Open fork → the thread's ordinary turns 409 (L7); merging blocks
  thread and host (A6). Start-up `sweepForks` removes closed forks' leftovers only. Records `fork-records/<rootHash>.json`.
- Turns take `mode` (ask → default + no edit/Bash tools, plan → plan, edit → acceptEdits), `agent`,
  `skillsOff` (→ `settings.skillOverrides`). In plan mode `ExitPlanMode` becomes a `plan` event and the turn is
  interrupted (it ends as "Plan ready"); TodoWrite becomes `todos` events.
- **What the user is asked** (`scanner/src/questions.ts`): `AskUserQuestion` (allowed in every mode; Claude is told to use it,
  `ASK_RULE`), MCP elicitation (`onElicitation`; Codex's `mcpServer/elicitation/request` through `askForm`) and tool approvals all become
  `permission` events, answered by POST /api/agent/permission {id, allow, message?, always?}: `message` is the answers as JSON or a
  refusal's words, `always` adds the rules Claude Code offered (`alwaysOf`: never a mode change; not in worktree threads or lanes).
  Reading (Read, Glob, Grep) elsewhere in the turn's own app-made worktree is allowed without a question (`readsWorktree`, SEC-12).
  Fake agent: `[[ask]]`, `[[always cmd]]`, `[[form]]`, `[[form url]]`.
- **A turn outlives a window reload** (`scanner/src/heldTurns.ts`, both servers): POST /api/agent with a new `turn` id keeps the
  turn's events; the page gone, it goes on for `TURN_GRACE_MS` (60 s), then stops. GET /api/agent lists them (`turns`), POST
  /api/agent/attach {turn, after} streams the events after the first `after`, then the live ones (404: gone, or another window has it).
  Without `turn` (flows' steps and lanes: the flow runs in the page) closing the request stops it at once.
- **Notifications**: main.cjs grants `notifications` to the app's own top frame only (`TOP_FRAME_ONLY`); the Dock icon bounces when the
  menu state's `calls` grows with the window behind. macOS takes notifications from signed apps only, and reports differ on
  ad hoc signatures (ours): the bounce needs no permission. A refused one says why with `ELECTRON_DEBUG_NOTIFICATIONS=1`.
- **Fake agent** (`scanner/src/fakeAgent.ts`): `PERVIDERE_FAKE_AGENT=1` (exactly "1") replaces the SDK's `query` —
  no login, no network. Every turn echoes its options (`fake-options {…}`) and acts on directives in the prompt:
  `[[write path]]`, `[[bash cmd]]`, `[[plan]]`, `[[todos]]`, `[[verdict done|changes]]`, `[[sleep ms]]`, each with
  an optional `turn=N` (a loop's iteration / review round). GET /api/agent says `fake: true`.
- **Code view navigation** (`/api/code/<op>`, `scanner/src/codeNav.ts`; `buffer` and `save` are POSTs with a JSON body, which both servers parse and pass to `codeRequest`): a long-lived tsgo `API` per project folder (through `tsgoPath()`, so the packaged binary + its lib files), closed after 10 min idle and on SIGTERM (`closeCodeNav`). Same route in the Vite plugin.
- Revert all changes (branch chip → "Revert all changes…", `scanner/src/revert.ts`): GET /api/git/changes lists
  every uncommitted change in the project folder (untracked too, `.explorer/` out); POST /api/git/revert saves a
  backup commit (`worktreeCommit`, no ref) then `git reset` / `checkout` / `clean -fd` scoped to the folder
  (ignored files and the rest of a monorepo stay), and returns the backup sha (`git checkout <sha> -- .` restores).
  A dialog opened from a popover waits for the popover to close (180 ms): its focus going back would close it.
- Scripts list a built-in `(install)` first (`INSTALL_SCRIPT` in @pervidere/schema): `<package manager> install`.
- **Diagnosing a user's machine:** the app's server logs to `~/Library/Logs/dev.pervidere.app/server.log`
  (the previous run is kept as `.1`). It records startup facts (macOS version, CPU, temp folder, the
  TypeScript binary and its lib files) and every scan step. Ask for this file first.
- The type pass also has a **stall watchdog** (`PERVIDERE_TYPES_STALL_MS`, default 60s with no file
  answered): a checker that stops responding without exiting would otherwise hang the scan.
- **Scans stream** (`POST /api/scan` → NDJSON `ScanEvent`s, the type is in @pervidere/schema): progress, a
  `result` once the structure snapshot is written, then `types` when the typed snapshot has
  replaced the same file. Shared producer: `runScanJob` in `@pervidere/scanner/job`. The server runs it
  through `scanApart` (`workers/job.worker.ts`; the snapshot index is changed on the server's thread only, files are written whole with `writeWhole`); the Vite plugin pipes `pervidere-scan --events`. Change one, check both.
  Cancelling: the page aborts the request. The server's `req.signal` / stream `cancel()` aborts the
  job; the plugin SIGTERMs the CLI, which aborts its job. Either way the type checker is killed.
- **The parser worker's path inside the executable** isn't next to the server: entry points are laid
  out relative to their common folder, so it's `/$bunfs/root/scanner/src/workers/extract.worker.js`.
  `build.ts` passes it as `process.env.PERVIDERE_EXTRACT_WORKER` (define), and the guard checks the path is in
  the binary. `PERVIDERE_JOB_WORKER` is the same for the worker that reads a project. When it was missing, every project over 48 files (the inline threshold) hung in the
  file step, while small test projects passed. **Always test the packaged server on a big project.**
- A worker `error` now fails the scan with its message (it used to wait forever).
- `Bun.serve({ idleTimeout: 0 })`: the default 10s idle limit cut scan streams during quiet
  stretches (TypeScript loading a big project), which looked like a failure with no reason.
- The scanner's worker must be a second entry point of the compile (`new Worker(new URL(...))`
  resolves inside the executable).
- Production viewer builds don't expose `window.__pv`, so `e2e/smoke.ts` can't run against the
  packaged server; drive it with clicks instead.

## Run / build
- App icon and branding: see the `design-system` skill ("Brand & shell"). `loading/index.html` shows the mark (inline SVG) while the sidecar starts.
- `bun run desktop:build` → `packages/desktop/out/Pervidere-darwin-<arch>/Pervidere.app` and
  `out/Pervidere_<version>_<arch>.dmg`. `bun run desktop:dev` builds the sidecar and opens a dev window
  (`electron .`, reading `binaries/`); `bun --filter @pervidere/desktop start` skips the sidecar build.
- Releases: `.github/workflows/release.yml` builds the macOS app (Apple silicon) for every new `version` on main and
  publishes `desktop-v<version>` with the `.dmg` (first installs) and the `.zip` (updates). Never by hand: the app
  needs the zip's exact name (`archiveName`).
- **Keychain prompts** (`scanner/src/keychainHandover.ts`): with an ad-hoc signature every build is another program to the
  Keychain, so the packaged app re-saves each item it reads as its own (`<data>/keychain-owner.json`), and when quitting for an
  update main.cjs writes `hand-over` to the sidecar, which pipes the values to the staged build's `--import-secrets`.
  Checked on a real keychain by e2e/update.ts in CI.
  Anything new kept in the keychain must be a `HandOverSource` passed to `handOver` in server.ts, or macOS asks again after each update.
- **Live preview logins** (`scanner/src/previewLogins.ts`, `POST /api/preview-logins {op: list | save | delete | ticket}`, both servers):
  the password is the keychain item `@preview/<id>` (same service as the plugin secrets), the user name, dev address and project are in
  `<data>/preview-logins.json` (0600). A ticket is given only for a proxy of the address the login was saved for, works once, for 10 s.
- **Updates** (Settings › Updates; Bart 2026-12-23: no paid Apple account, so not Electron's autoUpdater, which needs a
  Developer ID): the sidecar gets `--app <bundle> --app-version <v>` from a packaged macOS app only and runs
  `scanner/src/appUpdate.ts` (`/api/app-update`, + `/check|download|cancel|install`; the Vite plugin answers `supported: false`):
  the newest release's `latest.json` (written by package.ts; not GitHub's API, contract UPD-4), size + SHA-256 from it, then bundle id, version, `codesign --verify`. Install
  prints `PERVIDERE_INSTALL_UPDATE=` on stdout; main.cjs closes the window (the unsaved files prompt; Stay forgets it) and on
  `will-quit` starts `update.cjs`'s script, which waits for the app to end, swaps by renames in the app's folder, puts the old
  one back on failure (`<data>/update/last.json`, shown next launch) and opens the app. Test the whole path on a Mac with
  `bun packages/desktop/e2e/update.ts` after a build (`PERVIDERE_UPDATE_FEED`: loopback http only); CI runs it before publishing.
- Check a packaged build: run `…/Pervidere.app/Contents/MacOS/Pervidere` from a shell
  (it logs `[pervidere] opening <url>`), curl that URL's `/api/snapshots`, then `kill -TERM` it — the sidecar
  must be gone afterwards.
- Test the sidecar alone: `PERVIDERE_TSGO_PATH=…/binaries/tsgo/tsc …/pervidere-server-<triple> --port 5288 --snapshots <dir> --builtin-plugins …/binaries/builtin-plugins`
  (`curl 127.0.0.1:5288/api/plugins` lists jira and linear with `"builtin": true`; without the flag a compiled sidecar lists none)
  (never 5173 — that's the user's dev server).
- **Other platforms:** `package.ts` makes the macOS app only (Linux / Windows: `@electron/packager`
  with that platform, build on that OS); the sidecar needs that platform's `@oxc-parser/binding-*`, `@oxc-resolver/binding-*` and
  `@typescript/typescript-*` installed. `build.ts --target bun-linux-x64|bun-windows-x64|…` picks them.
- Unsigned builds: macOS Gatekeeper / Windows SmartScreen warn. Signing + notarization are not set up.
- `/api/storage` (GET / PUT `{entries}`): the viewer's `pervidere.*` localStorage, kept in `<appData>/viewer-storage.json` next to the snapshots folder. The sidecar listens on `--port 0`, a new origin each launch, so the web view's localStorage would otherwise start empty.
- **Ports** (`GET /api/ports?port=` → `{listeners: [{pid, command}]}`, `POST /api/ports/free {port, pids}` → `{killed}`): `@pervidere/scanner/ports` (lsof / ps; Windows netstat + tasklist / taskkill), routes in both servers; only pids still listening on that port, never the server's own.
- **Live preview** (`POST /api/preview {target, path}` → `{url}`): `startPreview` from `@pervidere/scanner/preview` (scanner/src/preview/proxy.ts, Node's http only so both servers share it), routes in both `server.ts` and the Vite plugin. Only local dev servers; one proxy per target, kept while the server runs, listening on 127.0.0.1:0. The page script is `pvPreviewHook.toString()`: it survives the sidecar's minified compile (checked), as long as it stays self-contained.
- **Terminal** (`GET /api/terminal/events` NDJSON, `POST /api/terminal/{open,input,resize,clear,close}`; `scanner/src/terminal.ts`, both servers): the user's login shell in a pty (`pty.ts`, Bun's `terminal` spawn option; under Vite, which is Node, the shells live in a Bun child, `terminalHost.ts`). A shell runs whatever is typed, so nothing here may loosen the isTrusted gate or the JSON-only POSTs. Ended on quit (`stopAllTerminals`). With `assistant` in `open` it runs a chat's CLI instead (`assistantTerminal.ts`, ops `point` and `answer`). Its menu's Paste needs `clipboard-read`, granted in main.cjs to the app's own top frame only.
- **package.json scripts** (`/api/scripts?path=`, `POST /api/scripts/run {path, script}`, `POST /api/scripts/stop {id}`, `GET /api/scripts/log?id=&from=` NDJSON): shared logic in `@pervidere/scanner/scripts` (scanner/src/scripts.ts), routes in both `server.ts` and the Vite plugin. Only scripts the package.json names, run by name with the folder's package manager (lockfile → bun / pnpm / yarn / npm), never a command from the page; **in a pseudo-terminal** (macOS / Linux: the system's `script`, `inTerminal` in scripts.ts — `isTTY` true as in the user's shell: some servers start their UI only then, e.g. one that is also an MCP server on stdio; stdin is a pipe from a `sleep` that never ends, which the program's shell ends when it exits because macOS' `script` waits for end of input; `\r\n` and redrawn lines cleaned; stdout and stderr arrive merged; `PERVIDERE_SCRIPTS_NO_TTY=1` or no `script` → plain pipes with an open stdin); Stop sweeps the whole process tree (the terminal puts the program in a session of its own); the runs (and the preview proxies) are kept on `globalThis`, so the Vite dev API loading scripts.ts again on a restart (its config or a file it imports changed) still knows the runs it started — a restart used to forget them while their processes kept running (proxies of the previous copy are closed; the reloaded page asks for new ones); the child gets the **login shell's PATH** (`$SHELL -ilc`, once; an app from the Finder has a bare PATH) and its own process group, so Stop ends what it started. Runs live in the server process (a page reload follows them again). On quit, `main.cjs` writes `quit` to the sidecar's stdin and waits 400 ms before killing it: a kill alone would leave the scripts' process groups running.
- **The Git panel** (both servers, shared routers in scanner): `GET /api/git/refs`, `/log`, `/commit`, `/resolve`, `/locate`, `/branch-flow`, `/commit-requests` (`gitLogRequest`, read only, `Cache-Control: no-store`) and `GET /api/git/switch-check`, `POST /api/git/branch-at`, `POST /api/git/switch` (`gitWriteRequest`; POST + JSON + body ≤ 4 KB → else 405 / 415 / 413; the server passes `scanning` into the context; each POST logs one line). Parity: scanner/test/gitLogParity.test.ts.
- **A remote's Provider setting** (self-hosted GitLab / GitHub Enterprise): `POST /api/git/provider {path, remote, provider: github|gitlab|none|auto}` goes through `gitBranchRequest` like `/branch` and `/branch-issue` (both servers match `GIT_BRANCH_ROUTES`; POST + JSON + body ≤ 4 KB, 413 / errors with `no-store`; a project the app has read, not a thread's copy; `git config --local remote.<name>.pervidereprovider`, auto unsets). `GET /api/git/tools` answers the provider (`provider`, `providerFrom` setting | url | login, `setting`, `detected`, `remote`). Parity in gitLogParity.test.ts.
- **Contracts** (`GET /api/contracts?path=` → ContractsInfo, `POST /api/contracts/known {path, file, id}`, `POST /api/contracts/tags {path, file, tags, id?, line?}`, `POST /api/contracts/create {path, dir}`, `POST /api/contracts/check {path, texts?}`, `POST /api/contracts/restore {path, file, text, now}`: 409 when the file isn't `now` any more): `@pervidere/scanner/contracts`, routes in both `server.ts` and the Vite plugin, known projects and their thread folders only, 16 KB body cap (2 MB for check and restore). It writes only `.contracts/*.md`.
- **Tests** (`GET /api/tests?path=[&refresh=1]` info, `GET /api/tests/state`, `POST /api/tests/run {path, scope, mode: run|debug}` (409 with `running` while one runs), `/stop`, `/dismiss`, `/clear`, `GET /api/tests/events?id=&from=` NDJSON): `@pervidere/scanner/tests`, routes in both `server.ts` and the Vite plugin, known roots only, 64 KB body cap, argv only. The runner gets its own process group; quit (stdin `quit` or end) runs `stopAllTestRuns` next to the scripts' stop. Coverage (stage 2): `mode: coverage` (409 `coverage-provider` with the install command when vitest's provider is missing), `GET /api/tests/coverage?file=`, `/coverage/snapshots`, `POST /coverage/files`, `/coverage/pin`, `/coverage/delete`; snapshots live in the data folder (`dirname(snapshotsDir)`/coverage), never in the project.
- **git init** (`POST /api/git/init {path}`, `gitInit` in scanner/src/gitWrite.ts, routed with the other
  `GIT_WRITE_ROUTES` by both servers): an absolute path to a folder (no symlink) that is a project the app
  has read, not a thread's / lane's copy, no `.git` entry, not inside a repository; busy guards as the other
  writes; under `withRepoLock`; git's own `init.defaultBranch`. Offered by the Git menu, the palette and the
  Changes view's / Git panel's no-repository states (viewer lib/gitInit.ts). Tests: scanner test/gitInit.test.ts.
  **No commit yet** (an unborn HEAD) is a normal state: `gitStatus` compares with git's empty tree (`EMPTY_TREE`,
  SHA-1 or SHA-256; `compared.unborn: true`), so every file is listed as new and the Commit dialog makes the first
  commit (`commit --only` works without a parent); against the base branch it says there's no commit yet. Commit-only
  items (New Branch…, Go to Commit…) wait for `repo.head`. Tests: scanner test/gitUnborn.test.ts, gitLogParity.
- **git fetch / update** (`POST /api/git/fetch`, `POST /api/git/pull` with `{path}`; `gitFetch` / `gitPull` in scanner/src/gitApi.ts) and `POST /api/scan` with `latest: "<branch>"` (a branch's newest commit, `latestTree({ branch })`; the CLI's `--branch`): in both servers.
- Scripts: a run ended by Stop (or quitting) is `stopped`, not `failed`; two run requests at once share one start (`starting`); on Windows a `.cmd` package manager starts through `cmd.exe /d /s /c` (script names with cmd.exe syntax refused); on quit the sidecar gives the scripts 150 ms, then kills their process groups. Branch names are checked with `isBranchName` (git's rules) and refused with a 400, never read as the working tree; `fetchBranch` fetches into a private ref, not FETCH_HEAD.

- **Clone** (G2, `@pervidere/scanner/clone`, both servers): `GET /api/clone/repos[?q=&refresh=1]` (hosts from `gh auth status` /
  `glab auth status` with no host, repos via `gh api user/repos?affiliation=…` / `glab api projects?membership=true…`, 100 a page,
  10 pages, cached 60 s; GitLab past the limit searched with `search=`), `GET /api/clone/check` (what Clone would refuse),
  `POST /api/clone {url, parentDir, folderName}` → NDJSON `CloneEvent`s. The parent must exist, be writable and lie in home,
  the temp folder, /Volumes or `PERVIDERE_CLONE_ROOTS`; the folder is created first (mkdir, not recursive) so a failed or cancelled clone
  removes only it; URLs https/http/ssh/git/file or scp-like, never `-…` or `transport::`; `-c protocol.ext.allow=never`,
  `GIT_TERMINAL_PROMPT=0`; ≤ 3 clones at once. Cancel = the request aborted → git's process group killed.
- **`GET /api/watch?path=`** (server.ts, same route in the Vite plugin): NDJSON — `watching`, then `changed {files}` per batch (scanner/src/watch.ts), `ping` every 25 s (`idleTimeout: 0` keeps it open). The viewer re-reads the project quietly on each batch.
