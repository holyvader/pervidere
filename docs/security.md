# Opening projects and releasing Pervidere

## Reviewing a project

New projects and clones start in **Restricted mode**. Read and save source files directly. The editor skips format on save. A dialog asks the first time a project, or the code of a backend in another repository, opens in a window, and again when something you do is refused. **Restricted mode** in the status bar opens it any time. It shows the folder, root formatter configuration and assistant files. Review their contents, local executables, package scripts, parent configuration and Git settings before selecting **Trust project**. Opening a subdirectory can pick up settings from a larger repository.

Trust allows formatting and lint fixes on save, scripts, live preview, tests, terminals, debugger commands, Git changes, assistant turns and MCP checks. A trusted tool has your account's permissions. Existing assistant permissions and prompts for publication still apply. Use **Trusted** to revoke approval. Stop running processes separately. Approval stays after a restart and when assistant files change, until you revoke it: review what a pull brings into them. It is kept in the app's data folder (`trusted-projects.json`), for that folder only; another folder put at the same path needs its own. Background automation that requires a tool will wait for trust or report a blocked action.

The server checks the canonical indexed directory or its registered worktree. A worktree the app makes from a project (New worktree, a ticket's or a chat's) is trusted while the project is, also when their assistant files differ, as when it starts from another branch. One made by git outside the app needs its own review, as every other new folder does. The copy of a project the app makes for a thread or a flow follows the project's trust, also when their assistant files differ. Another branch or pull request run beside the project needs the same assistant files as the project. Links are followed and named in the review, with where they lead. Past 2048 entries or 16 MiB, assistant files are not read in full, and the review says so. If the files change while the review is open, it is shown again before you can approve. If two definitions share a name, rename the conflicting role or skill before calling it. Approval covers the folder and listed configuration. It does not pin every executable, user-level definition or transitive dependency. Revoke trust before changing to unfamiliar code.

Restricted mode still reads project metadata and can use Git for discovery and source inspection. For stronger isolation, use a separate account or virtual machine. A process running as the same OS user can change files concurrently. The file checks do not provide OS sandboxing.

## Local access

The packaged desktop app creates a fresh session with its child process. The main process supplies the header to its own local API requests. Preview content and plugin subframes should never receive it. A development server started separately, including Vite, prints a temporary login for that run. Use the username `pervidere` and the printed password. Keep terminal output private. Restarting the server invalidates the password. Keep the server on loopback.

Use clean clone URLs, SSH or the system credential helper. Use environment references for MCP credentials. Rotate any credentials that were already stored in shared configuration. The app does not rewrite existing files or old logs automatically.

Preview logins are scoped to a project and upstream origin. Re-enter a login in each project that needs it. Attached files can reach the chosen assistant when you send a message. The app stores local copies in `agent-attachments` beside `snapshots`. It checks for expired copies after 30 days at startup and when saving attachments. Removing the last history reference also removes the local copy when the remaining histories can be checked. This does not erase the original or copies held by a provider.

## macOS distribution

With no Apple credentials configured, local builds and releases use ad hoc signing. The installed build determines the update policy. Ad hoc installations check archive integrity and code signatures and trust GitHub Releases for the origin of the update, including during sign-in migration. They cannot independently authenticate the publisher. Developer ID installations require the same Apple Team ID and Gatekeeper approval for updates. A missing or malformed signing mode in a 0.8.99 or later installation blocks the update.

For a signed local build, set `PERVIDERE_SIGN_IDENTITY` to the Developer ID Application certificate fingerprint, `PERVIDERE_TEAM_ID` to the Apple Team ID and `PERVIDERE_NOTARY_PROFILE` to an existing notarytool keychain profile. Run `bun run desktop:build` on macOS. Packaging submits the app archive and disk image to Apple, staples the tickets and checks the publisher.

The release workflow on main uses repository variables `PERVIDERE_SIGN_IDENTITY` (40 hexadecimal characters) and `PERVIDERE_TEAM_ID`, plus secrets `MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`, `APPLE_ID` and `APPLE_APP_PASSWORD`. Protect changes to the main branch and release workflow. The signing step is skipped on pull requests. Leaving all six settings empty publishes an ad hoc build. Partial configuration or failed signing, notarization or verification blocks publication. See the [README](../README.md#macos-releases-and-updates) for the setup checklist.

## Checks before publishing

- Run `bun run typecheck`, `bun run contracts` and `bun test --timeout 20000 packages/scanner packages/viewer/test packages/desktop/test`.
- After building the sidecar, run `node packages/desktop/e2e/security.cjs` on Linux or macOS. It uses a temporary folder, a fake formatter and two independent sessions.
- On macOS, run `bun packages/desktop/e2e/update.ts` after building. In ad hoc mode, the test rejects a modified bundle even when the archive checksum matches. In Developer ID mode it rejects an ad hoc replacement. Both modes check the actual release ZIP.
- Before a public rollout, exercise a real upgrade between two signed versions with disposable Keychain entries. Check cancellation, relaunch, unchanged sign-ins and disk permissions. Check the main window, detached preview, plugin frames, worker search and login isolation with two projects on the same development port.
