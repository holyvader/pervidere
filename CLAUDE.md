# Pervidere

Bun monorepo: `packages/scanner` (static analysis → graph snapshots), `packages/viewer` (the IDE UI: Vite + React 19 + React Flow + zustand), `packages/design-system` (Chakra v3 wrapper, the only place Chakra is imported), `packages/schema`, `packages/server` (sidecar) and `packages/desktop` (Electron). Conventions per package live in `.claude/skills/` (frontend, react-flow, design-system, scanner, desktop): read the one for the area before changing it.

Commands: `bun install` · `bun run test` · `bun run typecheck` · `bun run lint` · `bun --cwd packages/viewer e2e`.

## Standing rules

- **The app is the IDE.** No "Open in editor" anywhere; everything opens inside the app.
- **What the app must do and how it looks is in `.contracts/`** (the root, `packages/desktop`, `packages/scanner`, `packages/schema`, `packages/viewer/src` and its `lib`, `packages/design-system/src`). Read the ones above the code you change and keep every line true. A test whose name starts with a line's ID proves it: keep the ID.
- **Run the contracts and keep them up to date.** `bun run contracts` after every change, before a PR. A change that brings a behaviour people rely on, or a direction between folders, adds its line and the test that proves it in the same PR; a line is never loosened to let code through. When that isn't plain, say why it is so and where it was decided in the contract's file of reasons (`.contracts/why/<name>.md`: `## <ID> <what the line says>`, the reason, `tickets: #123`); look there before you change how something works. In the app the flow `contracts` (`.claude/loops/contracts.json`) does the same after an assistant's work.
- **Whatever is for Claude is for Codex and Gemini too** (contract AI-1). A change to the chat, agents, skills, flows, MCP servers or settings covers all three in the same PR. Something the other tool really can't do is listed, with its reason, in `packages/viewer/test/assistantParity.test.ts`.
- **Every UI surface has a right-click menu.** When you add or change anything the user can point at (a row, tab, card, chip, link, list item, tree, canvas, panel, dialog content or empty area), give it a context menu in the same change. Never leave right-click doing nothing or falling through to the browser's menu.
  - An element or file uses the shared element menu (`openElementMenu(e, id)` / `elementMenu`, see the frontend skill's "Context menus"). Anything else uses the design-system `ContextMenu` with the same group order: navigate · the place's own actions · copy and reveal · Ask Claude · destructive last. Shortcut labels come from `keyHint()`.
  - The menu holds the actions the place already offers (buttons, clicks, keys) plus Copy ▸ and Show in ▸ where they make sense.
  - "Ask Claude …" and "… with Claude" are offered for every assistant that is on (contract AI-2): write the label with Claude's name and `lib/assistantMenus.ts` renames it and adds "Ask another assistant ▸". An entry that starts its own thread or job goes in its `APART` list. Outside menus use `useAiName()`, and `AssistantSelect` where new work starts; never write "Claude" for whichever assistant answers.
  - It opens from the keyboard too: mark the focusable target with `data-menu` (⇧F10 / Menu key, lib/menuKey.ts).
  - Inside a dialog, the menu renders in the dialog (`container`) and the event stops at the dialog, so the panel behind it never opens its own menu.
  - Only skip a plain one-action button (toolbar, status bar, activity bar); say so in the PR.
  - Add a unit test for the menu's entries and an e2e right-click step for the new place.

## Releases

- **Every PR bumps the app version** (`packages/desktop/package.json`, and `bun.lock` mirrors it) **and adds its entry to `CHANGELOG.md`** under a `## <version>` heading: one line in the user's words (`- New: …`, `- Better: …` or `- Fixed: …`, optionally ending with `(#123)`), then up to three indented lines of detail. The app shows these entries in What's new after it updates; `packages/viewer/test/updates.test.ts` fails when the version has no heading.

