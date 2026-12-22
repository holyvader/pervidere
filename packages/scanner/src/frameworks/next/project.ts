import { join, relative } from "node:path";
import type { FileRole } from "@pervidere/schema";
import type { ProjectContext, ProjectProbe } from "../types.ts";

/** What the Next.js adapter finds in a project. */
export type NextFeatures = {
  /** app/ or src/app/ (App Router), absolute. */
  appDir?: string;
  /** pages/ or src/pages/ (Pages Router), absolute. */
  pagesDir?: string;
  /** `cacheComponents: true` (or the older experimental `dynamicIO` / `useCache`) in next.config. */
  cacheComponents?: boolean;
};

const CONFIGS = ["next.config.ts", "next.config.mjs", "next.config.js", "next.config.mts", "next.config.cjs"];

export function detectNext(p: ProjectProbe): NextFeatures | undefined {
  const isNext = !!p.deps.next || p.exists("next.config.js") || p.exists("next.config.ts") || p.exists("next.config.mjs");
  if (!isNext) return undefined;
  const dir = (names: string[]) => names.find((d) => p.exists(d));
  const app = dir(["app", "src/app"]);
  const pages = dir(["pages", "src/pages"]);
  return {
    appDir: app ? join(p.rootDir, app) : undefined,
    pagesDir: pages ? join(p.rootDir, pages) : undefined,
    cacheComponents: readCacheComponents(p),
  };
}

/** Whether next.config turns on Cache Components (read as text: the config is code, not data). */
function readCacheComponents(p: ProjectProbe): boolean {
  for (const name of CONFIGS) {
    const raw = p.readText(name);
    if (raw === undefined) continue;
    const text = raw.replace(/\/\/.*$/gm, "");
    return /\b(cacheComponents|dynamicIO|useCache)\s*:\s*true\b/.test(text);
  }
  return false;
}

const APP_ROLES: Record<string, FileRole> = {
  page: "page",
  layout: "layout",
  template: "template",
  loading: "loading",
  error: "error",
  "global-error": "error",
  "not-found": "not-found",
  route: "route",
  default: "default",
};

/** The role a file plays in a Next.js project: an App / Pages Router special file, or the middleware. */
export function nextRoleOf(absPath: string, f: NextFeatures, project: Pick<ProjectContext, "rootDir">): FileRole | undefined {
  const base = absPath.slice(absPath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  if (f.appDir && absPath.startsWith(f.appDir + "/")) return APP_ROLES[base];
  if (f.pagesDir && absPath.startsWith(f.pagesDir + "/")) {
    const rel = absPath.slice(f.pagesDir.length + 1);
    if (rel.startsWith("api/")) return "api";
    if (base === "_app" || base === "_document") return "layout";
    if (base === "_error" || base === "404" || base === "500") return "error";
    return "page";
  }
  if (f.appDir || f.pagesDir) {
    const rel = relative(project.rootDir, absPath);
    if (/^(src\/)?(middleware|proxy)\.[jt]s$/.test(rel)) return "middleware";
  }
  return undefined;
}
