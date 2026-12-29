# Opening projects and releasing Pervidere

## Reviewing a project

New projects and clones start in **Restricted mode**. Read and save source files directly. The editor skips format on save. Click **Restricted mode** in the status bar to see the folder, root formatter configuration and assistant files. Review their contents, local executables, package scripts, parent configuration and Git settings before selecting **Trust for this session**. Opening a subdirectory can pick up settings from a larger repository.

Trust allows formatting and lint fixes on save, scripts, live preview, tests, terminals, debugger commands, Git changes, assistant turns and MCP checks. A trusted tool has your account's permissions. Existing assistant permissions and prompts for publication still apply. Use **Trusted** to revoke approval. Stop running processes separately. Restarting the server clears approvals. Background automation that requires a tool will wait for renewed trust or report a blocked action.

The server checks the canonical indexed directory or its registered worktree and fingerprints project assistant files. Changing a reviewed definition, including a parent Claude MCP configuration, requires another decision. If two definitions share a name, rename the conflicting role or skill before calling it. Approval covers the folder and listed configuration. It does not pin every executable, user-level definition or transitive dependency. Revoke trust before changing to unfamiliar code.

Restricted mode still reads project metadata and can use Git for discovery and source inspection. For stronger isolation, use a separate account or virtual machine. A process running as the same OS user can change files concurrently. The file checks do not provide OS sandboxing.

## Local access

The packaged desktop app creates a fresh session with its child process. The main process supplies the header to its own local API requests. Preview content and plugin subframes should never receive it. A development server started separately, including Vite, prints a temporary login for that run. Use the username `pervidere` and the printed password. Keep terminal output private. Restarting the server invalidates the password. Keep the server on loopback.

Use clean clone URLs, SSH or the system credential helper. Use environment references for MCP credentials. Rotate any credentials that were already stored in shared configuration. The app does not rewrite existing files or old logs automatically.

Preview logins are scoped to a project and upstream origin. Re-enter a login in each project that needs it. Attached files can reach the chosen assistant when you send a message. The app stores local copies in `agent-attachments` beside `snapshots`. It checks for expired copies after 30 days at startup and when saving attachments. Removing the last history reference also removes the local copy when the remaining histories can be checked. This does not erase the original or copies held by a provider.

## macOS distribution

Local builds without signing credentials use ad hoc signing. Automatic updates require an installed build with a verified Developer ID and an embedded Team ID. For the transition from an ad hoc build, manually install a verified signed release before using automatic updates. Keep access to your credentials in case macOS asks you to sign in again.

For a signed local build, set `PERVIDERE_SIGN_IDENTITY` to the Developer ID Application certificate fingerprint, `PERVIDERE_TEAM_ID` to the Apple Team ID and `PERVIDERE_NOTARY_PROFILE` to an existing notarytool keychain profile. Run `bun run desktop:build` on macOS. Packaging submits the app archive and disk image to Apple, staples the tickets and checks the publisher.

The release workflow on main uses repository variables `PERVIDERE_SIGN_IDENTITY` (40 hexadecimal characters) and `PERVIDERE_TEAM_ID`, plus secrets `MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`, `APPLE_ID` and `APPLE_APP_PASSWORD`. Protect changes to the main branch and release workflow. The signing step is skipped on pull requests. Missing credentials produce a local build and skip publication. A failed verification blocks publication.

## Checks before publishing

- Run `bun run typecheck`, `bun run contracts` and `bun test --timeout 20000 packages/scanner packages/viewer/test packages/desktop/test`.
- After building the sidecar, run `node packages/desktop/e2e/security.cjs` on Linux or macOS. It uses a temporary folder, a fake formatter and two independent sessions.
- On macOS, run `bun packages/desktop/e2e/update.ts` after building. The test checks that a higher, ad hoc signed version with a matching archive checksum cannot reach installation. For a signed build it also checks the publisher of an intact copy.
- Before a public rollout, exercise a real upgrade between two signed versions with disposable Keychain entries. Check cancellation, relaunch, unchanged sign-ins and disk permissions. Check the main window, detached preview, plugin frames, worker search and login isolation with two projects on the same development port.
