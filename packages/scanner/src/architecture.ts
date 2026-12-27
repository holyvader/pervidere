import { type ContractLine, type ContractTexts, inDir, parseContract } from "@pervidere/schema/contracts";
import { contractDir, contractsCheck, type Import } from "./contracts.ts";

/*
 * What a change did to the project's import rules (the contracts' `never imports:` and the like), for a
 * flow's events (flowFiles.ts): imports it brought that a rule forbids, by the rules as they were before
 * it, and rules it loosened. Only what is new: a rule already broken, or already loose, isn't told.
 */

/** A project at one moment: its files, its contracts, and the imports of the files that matter. */
export interface Moment {
  files: readonly string[];
  texts: ContractTexts;
  imports: ReadonlyMap<string, readonly Import[]>;
}
export interface ForbiddenImport {
  file: string;
  line: number;
  to: string;
  rule: string;
  text: string;
  /** The contract the rule is in. */
  source: string;
}

async function violations(root: string, m: Moment, texts: ContractTexts): Promise<ForbiddenImport[]> {
  const { info } = await contractsCheck(root, undefined, texts, { files: m.files, imports: m.imports, tests: false });
  return info.folders.flatMap((f) => f.files.flatMap((c) => c.lines.flatMap((l) => (l.imports?.violations ?? []).filter((v) => !v.known).map((v) => ({ file: v.from, line: v.line, to: v.to, rule: l.id, text: l.text, source: c.file })))));
}
/** Imports in `mine` that a rule from before forbids, and that weren't there; one that only moved with its file isn't new. */
export async function forbiddenImports(root: string, before: Moment, now: Moment, mine: ReadonlySet<string>): Promise<ForbiddenImport[]> {
  if (!Object.keys(before.texts).length) return [];
  const old = await violations(root, before, before.texts);
  const here = new Set(now.files);
  const had = new Set(old.map((v) => `${v.rule}\n${v.file}\n${v.to}`));
  const left = new Set(old.filter((v) => !here.has(v.file)).map((v) => `${v.rule}\n${v.to}`));
  const seen = new Set<string>();
  return (await violations(root, now, before.texts)).filter((v) => {
    const key = `${v.rule}\n${v.file}\n${v.to}`;
    if (!mine.has(v.file) || had.has(key) || seen.has(key) || (!before.imports.has(v.file) && left.has(`${v.rule}\n${v.to}`))) return false;
    return seen.add(key);
  });
}

export interface LoosenedRule {
  /** The contract it is, or was, in; for an exemption the one that has it. */
  file: string;
  rule: string;
  text: string;
  /** What it lets through now. */
  note: string;
}
interface Rule {
  file: string;
  dir: string;
  line: ContractLine;
}
function rulesIn(texts: ContractTexts): { rules: Map<string, Rule>; exempt: { id: string; file: string; dir: string }[] } {
  const rules = new Map<string, Rule>();
  const exempt: { id: string; file: string; dir: string }[] = [];
  for (const file of Object.keys(texts).sort()) {
    const dir = contractDir(file);
    if (dir === undefined) continue;
    const c = parseContract(texts[file]!);
    for (const line of c.lines) if (line.checks?.length && !rules.has(line.id)) rules.set(line.id, { file, dir, line });
    for (const e of c.exempt) exempt.push({ id: e.id, file, dir });
  }
  return { rules, exempt };
}
const clean = (p: string) => p.replace(/^\.\//, "").replace(/\/+$/, "");
/** Whether one of these covers `p`: itself, or a folder it is in. */
const covers = (of: readonly string[], p: string) => of.some((x) => clean(x) === clean(p) || clean(p).startsWith(`${clean(x)}/`));

function weaker(a: Rule, b: Rule | undefined): string[] {
  if (!b) return ["the rule is gone"];
  const out: string[] = [];
  const [was, is] = [a.line.checks!, b.line.checks!];
  const never = is.flatMap((c) => (c.kind === "never" ? c.targets : []));
  const lost = was.flatMap((c) => (c.kind === "never" ? c.targets.filter((t) => !covers(never, t)) : []));
  if (lost.length) out.push(`no longer forbids ${lost.join(", ")}`);
  for (const c of was)
    if (c.kind === "only")
      for (const t of c.targets) {
        const same = is.filter((x) => x.kind === "only" && covers(x.targets, t)) as Extract<(typeof is)[number], { kind: "only" }>[];
        const more = same.flatMap((x) => x.files.filter((f) => !covers(c.files, f)));
        if (!same.length) out.push(`any file may import ${t} now`);
        else if (more.length) out.push(`${more.join(", ")} may import ${t} now`);
      }
  const outside = (cs: typeof was) => cs.flatMap((c) => (c.kind === "outside" ? c.files : []));
  if (outside(was).length) {
    const more = outside(is).filter((f) => !covers(outside(was), f));
    if (!outside(is).length) out.push("other folders may use any file now");
    else if (more.length) out.push(`other folders may use ${more.join(", ")} now`);
  }
  if (!inDir(b.dir, a.dir)) out.push(`it is about ${b.dir} now, not ${a.dir || "the whole project"}`);
  const known = (b.line.known ?? []).filter((k) => !a.line.known?.some((x) => x.from === k.from && x.to === k.to));
  if (known.length) out.push(`accepts ${known.map((k) => `${k.from} -> ${k.to}`).join(", ")} as known`);
  if (a.line.locked && !b.line.locked) out.push("folders below may exempt themselves now");
  return out;
}
/** The import rules that let more through than before. */
export function loosenedRules(before: ContractTexts, now: ContractTexts): LoosenedRule[] {
  const a = rulesIn(before);
  const b = rulesIn(now);
  const out = [...a.rules].flatMap(([id, r]): LoosenedRule[] => {
    const next = b.rules.get(id);
    const why = weaker(r, next);
    return why.length ? [{ file: next?.file ?? r.file, rule: id, text: r.line.text, note: why.join("; ") }] : [];
  });
  for (const e of b.exempt) {
    const r = a.rules.get(e.id);
    if (r && !a.exempt.some((x) => x.id === e.id && x.dir === e.dir)) out.push({ file: e.file, rule: e.id, text: r.line.text, note: `${e.dir || "the whole project"} is exempt from it now` });
  }
  return out;
}
