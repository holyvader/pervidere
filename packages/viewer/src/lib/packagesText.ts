import type { PackageChange, PackageFolder } from "@pervidere/schema";
import type { Culprit } from "./packagesFailure.ts";

/* What the outdated packages notice says, in words (test/packages.test.ts). */

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** A folder's packages: the ones its package.json files name, else what those use. */
export const countOf = (f: Pick<PackageFolder, "changes" | "others">) => f.changes.length || f.others;
export const totalOf = (folders: readonly PackageFolder[]) => folders.reduce((n, f) => n + countOf(f), 0);

/** The status bar's chip. */
export const chipText = (folders: readonly PackageFolder[]) => `${plural(totalOf(folders), "package")} to install`;
/** "3 packages in 2 folders differ from what is installed". */
export function differText(folders: readonly PackageFolder[]): string {
  const n = totalOf(folders);
  return `${plural(n, "package")}${folders.length > 1 ? ` in ${folders.length} folders` : ""} ${n === 1 ? "differs" : "differ"} from what is installed`;
}
/** Which file moved. */
export function causeText(folders: readonly PackageFolder[]): string {
  const all = folders.flatMap((f) => f.changes);
  const edited = all.some((c) => c.unlocked);
  const locked = all.some((c) => !c.unlocked) || !all.length;
  if (edited && locked) return "package.json and the lockfile changed since the last install";
  if (edited) return "package.json changed since the last install, the lockfile did not";
  return `The ${folders.length > 1 ? "lockfiles" : "lockfile"} changed since the last install`;
}
/** The packages no package.json names. */
export const othersText = (f: Pick<PackageFolder, "changes" | "others">) => (!f.others ? undefined : f.changes.length ? `and ${plural(f.others, "package")} they use` : `${plural(f.others, "package")} your packages use`);
export const inText = (c: PackageChange) => {
  const at = c.in.filter(Boolean);
  return !at.length ? undefined : c.in.length === 1 ? `in ${at[0]}` : `in ${c.in.length} folders`;
};
export const changeText = (c: PackageChange) => `${c.name}${inText(c) ? ` (${inText(c)})` : ""}: ${c.have ?? "not installed"} → ${c.want}`;
export const folderText = (f: PackageFolder, name: string) => [`${name}: ${f.command}`, ...f.changes.map((c) => `- ${changeText(c)}`), ...(f.others ? [`- ${othersText(f)}`] : [])].join("\n");
/** Why a script failed: "dev failed because zod isn't installed". */
export function failedText(script: string, culprits: readonly Culprit[]): string {
  const [first] = culprits;
  const why = (c: Culprit) => (c.missing ? "isn't installed" : c.have && c.want ? `is ${c.have} and should be ${c.want}` : "is outdated");
  if (culprits.length === 1) return `${script} failed because ${first!.name} ${why(first!)}`;
  const names = culprits.length === 2 ? `${first!.name} and ${culprits[1]!.name}` : `${first!.name} and ${culprits.length - 1} more packages`;
  return `${script} failed because ${names} ${culprits.every((c) => c.missing) ? "aren't installed" : culprits.some((c) => c.missing) ? "are missing or outdated" : "are outdated"}`;
}
/** What the install does about it. */
export const remedyText = (f: PackageFolder, never?: boolean) => (never ? "Nothing is installed in this folder yet." : `${causeText([f])}: ${plural(countOf(f), "package")} to install.`);

/** What a dismissal remembers: the same list again stays away, any other comes back. */
export const signature = (folders: readonly PackageFolder[]) => folders.map((f) => `${f.path}:${f.changes.map((c) => `${c.name}@${c.have ?? ""}>${c.want}`).join(",")}+${f.others}`).join("|");

/** A file whose change can put the installed packages behind. */
export const isPackageFile = (file: string) => /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|\.pnp\.cjs)$/.test(file) && !/(^|\/)node_modules\//.test(file);
