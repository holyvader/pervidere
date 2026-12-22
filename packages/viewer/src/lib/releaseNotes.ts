import changelogText from "../../../../CHANGELOG.md?raw";
import { parseChangelog, type Release, type ReleaseCommit } from "./whatsNew.ts";

/*
 * What ships with the app for What's new: the repo's CHANGELOG.md (bundled as text), the app's
 * version and the commits that set each version (vite.config.ts `define`). Kept apart from
 * lib/whatsNew.ts so its pure parts load under `bun test`.
 */

export const APP_VERSION: string | undefined = typeof __PERVIDERE_APP_VERSION__ === "string" ? __PERVIDERE_APP_VERSION__ : undefined;
export const RELEASE_COMMITS: ReleaseCommit[] = typeof __PERVIDERE_RELEASE_COMMITS__ === "object" && Array.isArray(__PERVIDERE_RELEASE_COMMITS__) ? __PERVIDERE_RELEASE_COMMITS__ : [];
export const RELEASES: Release[] = parseChangelog(changelogText);
