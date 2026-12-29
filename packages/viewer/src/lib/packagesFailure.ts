import type { PackageChange, PackageFolder } from "@pervidere/schema";

/*
 * Whether a script failed because of the packages: its output names a package or a command it couldn't
 * find, or an export a package doesn't have, and that very package is one the folder still has to
 * install (test/packages.test.ts). Anything less certain says nothing: an install wouldn't help.
 */

/** A package the output blames. `missing`: it wasn't found; else what it has isn't what the code expects. */
export interface Culprit {
  name: string;
  missing: boolean;
  have?: string;
  want?: string;
}

/** The end of the output: a dev server that ran for days failed for what it said last. */
const LINES = 300;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const Q = "[\"'`“]+";
const NAME = "([^\"'`”\\s]+)";

const NOT_FOUND = [
  `Cannot find (?:module|package) ${Q}${NAME}`,
  `Can't resolve ${Q}${NAME}`,
  `Could not resolve ${Q}${NAME}`,
  `failed to resolve import ${Q}${NAME}`,
  `couldn't find the (?:plugin|config) ${Q}${NAME}`,
].map((r) => new RegExp(r, "gi"));
const NO_TYPES = [`Cannot find type definition file for ${Q}${NAME}`, `Could not find a declaration file for module ${Q}${NAME}`].map((r) => new RegExp(r, "gi"));
const NOT_IN_IT = [
  `requested module ${Q}${NAME}${Q} does not provide an export`,
  `is not exported (?:from|by) ${Q}${NAME}`,
  `No matching export in ${Q}${NAME}`,
  `Module ${Q}${NAME}${Q} has no exported member`,
  `${Q}${NAME}${Q} has no exported member named`,
  `is not defined by "exports" in ${NAME}`,
  `specifier in ${Q}${NAME}${Q} package`,
].map((r) => new RegExp(r, "gi"));
const NO_COMMAND = [
  /^.*?\bsh: (?:line )?(?:\d+: )?([\w.@/-]+): (?:command )?not found/gm,
  /command not found: ([\w.@/-]+)/g,
  /'([\w.@/-]+)' is not recognized as an internal or external command/g,
  /\bspawn ([\w.@/-]+) ENOENT/g,
  /Command "([\w.@/-]+)" not found/g,
];

/** `react/jsx-runtime`, `/p/node_modules/.pnpm/react@19/node_modules/react/index.js` → `react`; a file of the project's own: undefined. */
export function packageOf(spec: string): string | undefined {
  const at = spec.replaceAll("\\", "/").split("node_modules/");
  if (at.length === 1 && /^(\.|\/|[a-z]:|file:|node:|#|~)/i.test(spec)) return undefined;
  return /^(?:@[\w.~-]+\/)?[\w~-][\w.~-]*/.exec(at.at(-1)!)?.[0];
}

/** Packages whose command has another name. */
const COMMANDS: Record<string, string> = { tsc: "typescript", tsserver: "typescript", ng: "@angular/cli", nx: "nx", remix: "@remix-run/dev", "react-router": "@react-router/dev", playwright: "@playwright/test", rsbuild: "@rsbuild/core", rspack: "@rspack/cli", rslib: "@rslib/core", tauri: "@tauri-apps/cli", nest: "@nestjs/cli", babel: "@babel/cli", "svelte-kit": "@sveltejs/kit", sb: "storybook" };
const gives = (pkg: string, command: string) => pkg === command || COMMANDS[command] === pkg || pkg === `${command}-cli` || (pkg.startsWith("@") && pkg.split("/")[1] === command);

const all = (res: RegExp[], text: string) => res.flatMap((r) => [...text.matchAll(r)].map((m) => m[1]!));

/** The packages a failed script's output blames that `folder` still has to install; none: it failed for something else. */
export function culpritsOf(log: string, folder: PackageFolder): Culprit[] {
  const text = log.replace(ANSI, "").replaceAll("\r", "").trimEnd().split("\n").slice(-LINES).join("\n");
  const found = new Map<string, Culprit>();
  const add = (c: PackageChange, missing: boolean) => found.has(c.name) || found.set(c.name, { name: c.name, missing: missing && !c.have, ...(c.have ? { have: c.have } : {}), want: c.want });
  const named = (name: string | undefined, missing: boolean) => {
    if (!name) return;
    const change = folder.changes.find((c) => c.name === name);
    if (change) add(change, missing);
    else if (folder.otherNames?.includes(name) && !found.has(name)) found.set(name, { name, missing });
  };
  for (const spec of all(NOT_FOUND, text)) named(packageOf(spec), true);
  for (const spec of all(NO_TYPES, text)) {
    const name = packageOf(spec);
    named(name && `@types/${name.replace(/^@/, "").replace("/", "__")}`, true);
  }
  for (const spec of all(NOT_IN_IT, text)) named(packageOf(spec), false);
  // a command is there or it isn't: an older version of its package has it too
  for (const command of all(NO_COMMAND, text)) {
    const change = folder.changes.find((c) => !c.have && gives(c.name, command.split("/").at(-1)!));
    if (change) add(change, true);
  }
  return [...found.values()];
}
