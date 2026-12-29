<picture>
  <source srcset="docs/brand/logo-dark.svg" media="(prefers-color-scheme: dark)">
  <img src="docs/brand/logo.svg" alt="Pervidere" width="280">
</picture>

# Pervidere

See beyond the code.

Static analysis + interactive diagram for React / Next.js codebases.

- **`packages/scanner`**: a Bun CLI. It uses oxc (Rust) for parsing and resolution and TypeScript 7 (Go, `tsgo`) for types. It scans a folder or an entry file and records:
  - server and client components, server actions, hooks and functions
  - static, lazy and `next/dynamic` imports
  - the JSX render tree, including native elements, with the conditions each element needs to render
  - props, signatures, hooks with their return types, and file locations
  
  Output is a timestamped JSON snapshot.
- **`packages/viewer`**: Vite + React Flow app. The canvas starts empty. Use **Add** (⌘K) to search for any scanned node, then expand parents or children step by step or all the way to the root or leaves.
  - Elements are nested: folder frames contain file modules, and file modules contain their components, hooks and functions.
  - Layout uses ELK. Local placement and drag rules: frames grow, shrink and push neighbours aside.
  - 3rd-party libraries can be filtered out. React is hidden by default.
  - Relations include imports, renders, hooks and **invokes** (calls, `new`, handler references, module-level calls; server actions are highlighted).
  - Add elements with a tree picker (Space or the round "+"), quick add by right-clicking the canvas, and the "+" on a file for what it contains.
  - Each element kind has its own shape (translucent, so nesting reads with depth), and each relation its own animated, labelled, floating line. Hover an element for its props, hooks, renders, inputs/outputs or exports. Blue is reserved for selection. Clicking selects (blue) and highlights related elements; ⌘-click adds to the selection. Right-click opens every action plus relation submenus (imports / imported by, renders / rendered by, …). Dragging inside a frame pans. Keyboard shortcuts are listed in the legend on the canvas.
  - Undo/redo (⌘Z / ⇧⌘Z). Delete removes the selected element. The current diagram is stored per project and comes back on reload. The graph itself is read-only: nodes can't be connected by hand.
  - The sidebar shows details. You can also **Scan…** a project straight from the UI.
- **`packages/design-system`**: Chakra UI v3 wrapper, the only place Chakra is imported.
- **`packages/schema`**: snapshot types shared by the scanner and the viewer.

## macOS releases and updates

Download the DMG from [GitHub Releases](https://github.com/holyvader/pervidere/releases/latest) or use **Settings → Updates** in Pervidere. The release workflow currently builds for Apple silicon. Version 0.8.97 can update directly to 0.8.99, which includes the changes from the unpublished 0.8.98.

**Apple Developer ID signing and notarization are still pending.** For now, GitHub Actions publishes ad hoc signed builds. The updater checks the archive size, SHA-256 digest, app identifier, version and code signatures. These checks detect damage. They cannot independently confirm the publisher if someone takes control of the GitHub release. The updater relies on that release when transferring saved sign-ins to the new build. macOS may warn you on first launch.

To enable verified releases, a maintainer needs an Apple Developer Program membership, a Developer ID Application certificate with its private key, and access to Apple's notarization service. Set the following in the repository under **Settings → Secrets and variables → Actions**.

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `MAC_CERT_P12_BASE64` | Base64-encoded PKCS#12 export of the certificate and private key |
| Secret | `MAC_CERT_PASSWORD` | Password protecting that export |
| Secret | `APPLE_ID` | Apple account used for notarization |
| Secret | `APPLE_APP_PASSWORD` | App-specific password for that account |
| Variable | `PERVIDERE_TEAM_ID` | 10-character Apple Team ID |
| Variable | `PERVIDERE_SIGN_IDENTITY` | 40-character SHA-1 fingerprint of the Developer ID Application certificate |

Leave all six settings unset for ad hoc releases. Partial configuration or a failed signing check stops publication. Once a Developer ID build is installed, updates must use the same verified team. See [release checks](docs/security.md#macos-distribution) for local builds and testing.

## Usage

```bash
bun install
bun run scan /path/to/app            # or an entry file: /path/to/app/src/main.tsx
bun run dev                           # shows what you scanned
```

Scanner options: `--no-types` (oxc-only, fastest), `--no-cache`, `--out <dir>`, `--tsconfig <path>`, `--include/--exclude <glob>`, `--stats`.
Nothing is written into the scanned app. Snapshots live in this repo's `.explorer/snapshots/<timestamp>.json` (`PERVIDERE_SNAPSHOTS` or `--out` for another folder), and `index.json` keeps the history. The incremental cache lives in the system's cache folder (`~/Library/Caches/dev.pervidere.app` on macOS, `~/.cache/dev.pervidere.app` on Linux; `PERVIDERE_CACHE_DIR` overrides).

Performance (shadcn/ui `apps/v4`, 3.6k files, M-series Mac): about 0.6s without types, about 1.7s with types, a few ms for a warm rescan.

## Issue tracker plugins (Linear, Jira)

Linear and Jira come with the app (built-in plugins): they list your issues in a side view (Assignee / Author / Status filters), open a ticket in a tab, and create a branch or start a Claude thread from it. Both are off until you turn them on:

1. Open **Settings › Plugins**. Linear and Jira are always listed there, marked **Built in**.
2. Turn one on and allow what it asks for (network, a saved key, branches, Claude threads).
3. Click **Set…** next to its key (Linear API key / Jira API token), or connect from the plugin's view.

Built-in plugins can be turned off but not removed. Their files are the repo's `plugins/` folder: `bun run dev` and the server run from source read them there, and the desktop app ships a copy in its resources (`builtin-plugins/`, passed to the sidecar as `--builtin-plugins <dir>`; `PERVIDERE_BUILTIN_PLUGINS_DIR` overrides, set but empty turns them off). A folder with the same id in your own plugins folder (`<data>/plugins`; `PERVIDERE_PLUGINS_DIR` overrides) is used instead, for developing a plugin: its row says "Overrides the built-in plugin", and Remove deletes only that folder (the built-in one comes back, with your saved keys). If you copied `linear` or `jira` into the plugins folder by hand before, it keeps working as such an override with its keys and consent; remove it to use the built-in one. A new app version that changes a built-in plugin's files asks you to review it again.

- **Linear**: a personal API key (Linear › Settings › Security & access).
- **Jira Cloud**: your site (`your-team.atlassian.net`), your Atlassian email and an API token from id.atlassian.com › Security › API tokens. Create the token **without scopes** (scoped tokens only work through api.atlassian.com, which isn't supported yet). Tokens expire within a year. Jira Server / Data Center aren't supported.

Keys stay in the system keychain; a plugin's code never sees them, and the Jira token is sent only to the site you typed. Both plugins are read-only.

## Development

```bash
bun run test                   # scanner fixtures + viewer placement engine
bun run typecheck              # tsc = TypeScript 7
bun run lint                   # oxlint (enforces the design-system import rule)
bun --cwd packages/viewer e2e  # headless smoke test (see .claude/skills/frontend)
```

Project skills for Claude Code are in `.claude/skills` (scanner, react-flow, frontend, design-system).

## License

[MIT](LICENSE)
