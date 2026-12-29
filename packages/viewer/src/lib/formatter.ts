/**
 * The project's formatter in the Code view: the indentation the editor uses (the formatter's
 * config, else .editorconfig's), ⌥⌘L / ⌥⇧F to reformat the file, and formatting on save
 * (Settings → Editor). Known per folder (a monorepo's packages may differ), asked once.
 *
 * It always follows the project: its own formatter and its linter's safe fixes (Biome's `check`, else
 * ESLint), only in projects trusted for this session.
 */
import { type FormatterInfo, fetchFormatter, formatCode } from "./api.ts";
import { readSetting } from "./settings.ts";

export const FORMAT_ON_SAVE_KEY = "pervidere.formatOnSave";
export const formatOnSave = () => readSetting(FORMAT_ON_SAVE_KEY, true);

export const DEFAULT_FORMATTER: FormatterInfo = { indent: { tabs: false, width: 2 } };

const trusted = new Set<string>();
export function setWorkspaceTrust(root: string, value: boolean) {
  if (!value) return void trusted.delete(root);
  trusted.add(root);
  for (const f of trustListeners) f(root);
}
/** Called with a folder each time the server says it's trusted (WorkspaceTrust asks). */
export const trustListeners = new Set<(root: string) => void>();
/** Opens the open project's trust review (WorkspaceTrust). */
export const REVIEW_TRUST = "pv-review-trust";
export const reviewTrust = () => void window.dispatchEvent(new Event(REVIEW_TRUST));
export const isWorkspaceTrusted = (root?: string) => !!root && trusted.has(root);
export const canFormatOnSave = (root: string) => trusted.has(root) && formatOnSave();

const known = new Map<string, FormatterInfo>();
const asked = new Map<string, Promise<FormatterInfo>>();
const folderOf = (root: string, file: string) => `${root}\u0000${file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ""}`;

/** What's known already (instant), or undefined: `loadFormatter` asks. */
export const formatterKnown = (root: string, file: string) => known.get(folderOf(root, file));

export function loadFormatter(root: string, file: string): Promise<FormatterInfo> {
  const key = folderOf(root, file);
  let p = asked.get(key);
  if (!p) {
    p = fetchFormatter(root, file)
      .catch(() => DEFAULT_FORMATTER)
      .then((info) => {
        known.set(key, info);
        return info;
      });
    asked.set(key, p);
  }
  return p;
}

/** The text with the project's linter's fixes, formatted, or why not (no formatter, not installed, a syntax error…). */
export async function formatWithProject(root: string, file: string, text: string): Promise<{ text?: string; error?: string; lintError?: string; name?: string }> {
  const info = await loadFormatter(root, file);
  if (!info.name && !info.eslint) return { error: "No formatter is configured for this file (oxfmt, Biome, Prettier or dprint)" };
  if (info.name && !info.bin) return { error: `${formatterLabel(info)} is configured (${info.config}) but not installed in this repository`, name: formatterLabel(info) };
  const r = await formatCode(root, file, text).catch((e: Error) => ({ error: e.message, text: undefined, lintError: undefined }));
  return { text: r.text, error: r.error, lintError: r.lintError, name: formatterLabel(info) ?? "ESLint" };
}

const NAMES: Record<string, string> = { oxfmt: "oxfmt", biome: "Biome", prettier: "Prettier", dprint: "dprint" };
export const formatterLabel = (info: FormatterInfo | undefined) => (info?.name ? NAMES[info.name] : undefined);
