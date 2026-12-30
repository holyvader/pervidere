import { remoteParts, type ChatRemote } from "./chatLinks.ts";
import { type CheckedLine, type ContractFile, type ContractFolder, type ContractNote, contractFolderOf, type ContractsInfo, checkText, inheritedLines, type InheritedLine, type Proof, proofOf, reasonInline, type ProofResults, type ProofState, resultsByFile, STATE_WORD, tagKey, toldText, whyFileOf } from "@pervidere/schema/contracts";

/*
 * The Contracts view's pure parts (no store, no DOM): a folder's lines with their state, the counts,
 * the words. lib/contracts.ts holds the state; components/contracts/ draw.
 */

export interface LineView {
  /** `<file>#<id>` (a repeated ID gets its line too). */
  key: string;
  file: string;
  line: CheckedLine;
  proof: Proof;
  state: ProofState;
  /** The folder it comes from, when that's one above. */
  from?: string;
  /** Why this folder doesn't follow it. */
  exempt?: string;
}
export interface FolderView {
  folder: ContractFolder;
  files: { file: ContractFile; lines: LineView[] }[];
  inherited: LineView[];
  counts: Partial<Record<ProofState, number>>;
}

export { checkText };

/** Worst first: what a folder's row says, and the order counts are read in. */
export const STATE_ORDER: readonly ProofState[] = ["broken", "running", "noproof", "notrun", "outdated", "known", "assumed", "exempt", "tested", "checked"];
const HELD: ReadonlySet<ProofState> = new Set(["tested", "checked"]);

/** Which colour a state takes (`contract.<tone>`; quiet: the text's own greys). */
export const TONE: Record<ProofState, "held" | "broken" | "open" | "trusted" | "quiet"> = {
  broken: "broken",
  running: "quiet",
  known: "open",
  noproof: "open",
  notrun: "quiet",
  outdated: "quiet",
  assumed: "trusted",
  exempt: "quiet",
  tested: "held",
  checked: "held",
};

/** What there is to look at in a folder's contracts and their reasons. */
export const folderProblems = (info: Pick<ContractsInfo, "problems"> | undefined, dir: string) => info?.problems.filter((p) => p.file.startsWith(`${dir ? `${dir}/` : ""}.contracts/`)) ?? [];
/** The folder's contracts that have reasons or tickets between their lines, which could have a file of their own. */
export const withReasonsInline = (v: FolderView) => v.files.filter((f) => f.lines.some((l) => reasonInline(l.line))).map((f) => f.file.file);

export const folderName = (dir: string) => dir || "Whole project";

export function folderViews(info: ContractsInfo, results: ProofResults): FolderView[] {
  const byFile = resultsByFile(results);
  const used = new Set<string>();
  const view = (file: string, line: CheckedLine): LineView => {
    const proof = proofOf(line, info, results, byFile);
    return { key: `${file}#${line.id}`, file, line, proof, state: proof.state };
  };
  return info.folders.map((folder) => {
    const files = folder.files.map((file) => ({
      file,
      lines: file.lines.map((l) => {
        const v = view(file.file, l);
        if (used.has(v.key)) v.key = `${v.key}:${l.line}`;
        used.add(v.key);
        return v;
      }),
    }));
    const inherited = inheritedLines(info.folders, folder.dir).map((i: InheritedLine): LineView => {
      const v = view(i.file, i.line);
      return { ...v, key: `${folder.dir}<${v.key}`, from: i.folder, ...(i.exempt ? { exempt: i.exempt, state: "exempt" as const } : {}) };
    });
    const counts: FolderView["counts"] = {};
    for (const l of files.flatMap((f) => f.lines)) counts[l.state] = (counts[l.state] ?? 0) + 1;
    return { folder, files, inherited, counts };
  });
}

/** Every line of the project once (what comes down from above isn't counted twice). */
export function totals(views: readonly FolderView[]): Partial<Record<ProofState, number>> {
  const out: Partial<Record<ProofState, number>> = {};
  for (const v of views) for (const [k, n] of Object.entries(v.counts)) out[k as ProofState] = (out[k as ProofState] ?? 0) + n;
  return out;
}
const sum = (c: Partial<Record<ProofState, number>>) => Object.values(c).reduce((a, b) => a + b, 0);

/** "2 broken · 1 no proof · 9 tested": counts by state, never a score. */
export function countLine(counts: Partial<Record<ProofState, number>>): string {
  const parts = STATE_ORDER.filter((s) => counts[s]).map((s) => `${counts[s]} ${STATE_WORD[s].toLowerCase()}`);
  return parts.join(" · ") || "Nothing written yet";
}

/** Tested or checked: nothing to look at. */
export const holds = (s: ProofState) => HELD.has(s);

/** The page's summary: how many hold (tested and checked together), then what there is to look at, each in its colour. */
export function countParts(counts: Partial<Record<ProofState, number>>): { tone: (typeof TONE)[ProofState]; text: string }[] {
  const held = (counts.tested ?? 0) + (counts.checked ?? 0);
  return [
    ...(held ? [{ tone: "held" as const, text: `${held} ${held === 1 ? "holds" : "hold"}` }] : []),
    ...STATE_ORDER.filter((s) => counts[s] && !HELD.has(s)).map((s) => ({ tone: TONE[s], text: `${counts[s]} ${STATE_WORD[s].toLowerCase()}` })),
  ];
}

/** The one thing a folder's row says: its worst state with a count, or how many lines hold. */
export function headline(counts: Partial<Record<ProofState, number>>): { state: ProofState; text: string } | undefined {
  const total = sum(counts);
  if (!total) return undefined;
  const worst = STATE_ORDER.find((s) => counts[s] && !HELD.has(s) && s !== "assumed" && s !== "exempt" && s !== "known");
  if (worst) return { state: worst, text: `${counts[worst]} ${STATE_WORD[worst].toLowerCase()}` };
  const held = (counts.tested ?? 0) + (counts.checked ?? 0);
  if (!held) return { state: STATE_ORDER.find((s) => counts[s])!, text: countLine(counts) };
  return { state: "tested", text: `${held} OK` };
}

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The short proof beside a line. */
export function evidence(v: LineView): string {
  const { proof, line } = v;
  if (v.exempt) return `Not followed here: ${v.exempt}`;
  const fresh = proof.violations.filter((x) => !x.known).length;
  const failing = proof.tests.filter((t) => t.state === "failed");
  const failed = failing.length;
  const stuck = proof.tests.filter((t) => t.didntRun).length;
  if (proof.state === "broken") return [fresh ? `${some(fresh, "import")} ${fresh === 1 ? "breaks" : "break"} it` : "", stuck && stuck === failed ? `${some(stuck, "test")} couldn't run` : failed ? `${some(failed, "test")} failed${failing.every((t) => t.old) ? " before the last change" : ""}` : ""].filter(Boolean).join(" · ");
  if (line.unchecked) return "Can't be checked";
  if (proof.state === "known") return `${some(proof.violations.length, "old violation")}, no new ones`;
  if (proof.state === "assumed") return line.because ? `Because ${line.because}` : "No reason given";
  if (proof.state === "noproof") return "No test yet";
  const tests = proof.tests.length ? some(proof.tests.length, "test") : "";
  if (proof.state === "outdated") return `${tests}, passed before the last change`;
  if (proof.state === "notrun" && stuck) return `${some(stuck, "test")} couldn't run`;
  if (proof.state === "notrun") return `${tests}, ${proof.tests.every((t) => t.state === "skipped") ? "skipped" : "not all run"}`;
  return [line.imports ? `${some(line.imports.seen, "import")} checked` : "", tests].filter(Boolean).join(" · ");
}

/** Why some tests couldn't run, once per reason. */
export interface CantRun {
  message: string;
  /** Its first line, without the file it was found in: what the reasons are told apart by. */
  title: string;
  tests: number;
  /** A package that isn't there: installing may be all it takes. */
  install: boolean;
}
const NOT_THERE = /Cannot find (?:package|module) ['"](?![./])|isn't installed here/;
/** The reasons why these lines' tests couldn't run, the one that holds back the most tests first. */
export function cantRun(lines: readonly LineView[]): CantRun[] {
  const out = new Map<string, CantRun>();
  const seen = new Set<string>();
  for (const t of lines.flatMap((l) => l.proof.tests)) {
    if (!t.didntRun || !t.message || seen.has(t.test.id)) continue;
    seen.add(t.test.id);
    const title = t.message.split("\n")[0]!.replace(/ (?:imported )?from ['"][^'"]+['"]$/, "");
    const r = out.get(title);
    if (r) r.tests++;
    else out.set(title, { message: t.message, title, tests: 1, install: NOT_THERE.test(t.message) });
  }
  return [...out.values()].sort((a, b) => b.tests - a.tests);
}

/** What a line's state means, in a sentence. */
export function explain(v: LineView): string {
  const { proof, line } = v;
  if (v.exempt) return "This folder is exempt from a rule set above it.";
  if (line.unchecked && proof.state === "noproof") return `The import check couldn't run. ${line.unchecked}.`;
  switch (proof.state) {
    case "broken":
      if (!proof.violations.some((x) => !x.known) && proof.tests.every((t) => t.state !== "failed" || t.old)) return "A test for it failed. The code changed after that, so run it again.";
      if (!proof.violations.some((x) => !x.known) && proof.tests.every((t) => t.state !== "failed" || t.didntRun)) return "Its test file stopped with an error before the test could run. The error is below.";
      return proof.tests.some((t) => t.state === "failed") ? "The code doesn't do this now: a test for it fails." : "An import in the code breaks this rule.";
    case "running":
      return "Its tests are running.";
    case "known":
      return "Old violations are written down in the contract. A new one breaks the rule.";
    case "noproof":
      return line.checks ? "Nothing checks this yet." : `Nothing checks this yet. A test proves it when its name starts with ${line.id}.`;
    case "notrun":
      if (proof.tests.some((t) => t.didntRun)) return "Its test couldn't run, so nothing is proved. The reason is below.";
      return proof.tests.some((t) => t.state === "skipped") ? "A test for it is skipped, so it proves nothing." : "It has a test, but there is no result yet.";
    case "outdated":
      return "Its tests passed, but the code they cover changed after that. Run them again.";
    case "assumed":
      return "Taken on trust. Nothing in the project checks it.";
    case "tested":
      return "Its tests pass. That holds for the cases they try.";
    default:
      return "Every import in the code follows this rule.";
  }
}

/** The page of a ticket written as an issue's number or an address; undefined when only a tracker would know it. */
export function ticketPage(t: string, remote: ChatRemote | undefined): string | undefined {
  if (/^https?:\/\//.test(t)) return t;
  const m = /^(?:([\w.-]+\/[\w./-]+))?([#!])(\d+)$/.exec(t);
  const own = remoteParts(remote?.url);
  if (!m || !own || !remote?.provider) return undefined;
  const at = `https://${own.host}/${m[1] ?? own.path}`;
  // GitHub sends /issues/N on to the pull request when it is one
  if (remote.provider === "github") return `${at}/issues/${m[3]}`;
  return `${at}/-/${m[2] === "!" ? "merge_requests" : "issues"}/${m[3]}`;
}

// ── a file ──────────────────────────────────────────────────────────────────────────────────────

/** What the contracts have to say of one file. */
export interface FileContracts {
  /** The nearest folder above it with a contract. */
  dir: string;
  /** Lines about this very file, worst first: its tests prove them, an import of it breaks them, their check names it, or it is their contract. */
  about: LineView[];
  /** The other rules of its folder and the folders above. */
  rules: LineView[];
  counts: FolderView["counts"];
}
/** The folder a contract file is about. */
export const folderOfContract = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf(".contracts/") - 1));

/** `tests`: the test files linked to the file (TestsInfo.links). Undefined: no contract has anything to say of it. */
export function fileContracts(views: readonly FolderView[], file: string, tests: readonly string[]): FileContracts | undefined {
  const near = contractFolderOf(views.map((v) => v.folder), file);
  const here = views.find((v) => v.folder === near);
  const proving = new Set([file, ...tests]);
  const names = (l: LineView) => {
    const dir = folderOfContract(l.file);
    return !!l.line.checks?.some((c) => c.kind !== "never" && c.files.some((f) => f === file || (dir ? `${dir}/${f}` : f) === file));
  };
  const inherited = new Map(here?.inherited.map((l) => [`${l.file}#${l.line.line}`, l]));
  const about = views
    .flatMap((v) => v.files.flatMap((f) => f.lines))
    .filter((l) => l.file === file || l.line.tests.some((t) => proving.has(t.file)) || l.proof.violations.some((x) => x.from === file || x.to === file) || names(l))
    // as it holds here: a folder may be exempt from it
    .map((l) => inherited.get(`${l.file}#${l.line.line}`) ?? l)
    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
  const taken = new Set(about.map((l) => l.key));
  const rules = [...(here?.files.flatMap((f) => f.lines.filter((l) => l.line.section === "rules")) ?? []), ...(here?.inherited ?? [])].filter((l) => !taken.has(l.key));
  if (!about.length && !rules.length) return undefined;
  const counts: FolderView["counts"] = {};
  for (const l of [...about, ...rules]) counts[l.state] = (counts[l.state] ?? 0) + 1;
  return { dir: here?.folder.dir ?? "", about, rules, counts };
}

/** The imports of a file that break a rule now, by line; the ones written down as known don't. */
export function breaksIn(views: readonly FolderView[], file: string): { line: number; rule: LineView }[] {
  return views.flatMap((v) => v.files.flatMap((f) => f.lines)).flatMap((rule) => rule.proof.violations.filter((x) => x.from === file && !x.known).map((x) => ({ line: x.line, rule })));
}

// ── tags ────────────────────────────────────────────────────────────────────────────────────────

/** The lines of one contract that have a tag. */
export interface TaggedContract {
  dir: string;
  file: ContractFile;
  lines: LineView[];
}
export interface TagGroup {
  /** What tells tags apart (`tagKey`); "" for what has none. */
  key: string;
  name: string;
  contracts: TaggedContract[];
  counts: Partial<Record<ProofState, number>>;
}
export const NO_TAG = "No tag";

/** The project's lines by tag, in the alphabet's order, and what has none last. A line has its contract's tags and its own; with several it is in each of them. */
export function tagGroups(views: readonly FolderView[]): TagGroup[] {
  const groups = new Map<string, TagGroup>();
  const put = (name: string, at: Omit<TaggedContract, "lines">, l?: LineView) => {
    const key = name ? tagKey(name) : "";
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, name: name || NO_TAG, contracts: [], counts: {} }));
    let c = g.contracts.find((x) => x.file === at.file);
    if (!c) g.contracts.push((c = { ...at, lines: [] }));
    if (!l || c.lines.includes(l)) return;
    c.lines.push(l);
    g.counts[l.state] = (g.counts[l.state] ?? 0) + 1;
  };
  for (const v of views)
    for (const { file, lines } of v.files) {
      const at = { dir: v.folder.dir, file };
      // a contract with nothing in it yet has its place too
      if (!lines.length) for (const t of file.tags ?? [""]) put(t, at);
      for (const l of lines) {
        const tags = [...(file.tags ?? []), ...(l.line.tags ?? [])];
        for (const t of tags.length ? tags : [""]) put(t, at, l);
      }
    }
  return [...groups.values()].sort((a, b) => (a.key ? 0 : 1) - (b.key ? 0 : 1) || a.name.localeCompare(b.name));
}
export const allTags = (views: readonly FolderView[]) => tagGroups(views).flatMap((g) => (g.key ? [g.name] : []));

/** One contract's lines by their own tags; the ones without come last. */
export function linesByTag(lines: readonly LineView[]): { name: string; rows: LineView[] }[] {
  const groups = new Map<string, { name: string; rows: LineView[] }>();
  const rest: LineView[] = [];
  for (const l of lines) {
    if (!l.line.tags?.length) rest.push(l);
    for (const t of l.line.tags ?? []) {
      const g = groups.get(tagKey(t));
      if (g) g.rows.push(l);
      else groups.set(tagKey(t), { name: t, rows: [l] });
    }
  }
  return [...[...groups.values()].sort((a, b) => a.name.localeCompare(b.name)), ...(rest.length ? [{ name: groups.size ? "Other lines" : "Lines", rows: rest }] : [])];
}

/** Asks an AI, any of them, to put the contracts in groups. */
export const askTagsText = (views: readonly FolderView[]): string => {
  const tags = allTags(views);
  return [
    "Please group this project's contracts with tags, so people find them by topic whatever folder they are in.",
    "Read every contract in the .contracts folders. Write `tags: payments, refunds` in the line under a contract's title. Where a contract's lines are about different things, give lines their own instead: an indented `tags: …` under the line.",
    `Use five to twelve tags in the whole project, short, in the contracts' language, words a person would look for; one or two on a contract.${tags.length ? ` These are in use, keep them where they fit: ${tags.join(", ")}.` : ""} Change nothing else in the contracts.`,
  ].join("\n");
};

// ── finding ─────────────────────────────────────────────────────────────────────────────────────

export interface Found {
  dir: string;
  lines: LineView[];
  concepts: ContractNote[];
}
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").toLowerCase();

/** The lines and concepts that hold every word asked for: in what a line says, how, why, its tickets, its file's title or its folder. A ticket or an ID asked for alone is that one, not one it is the start of. */
export function searchContracts(views: readonly FolderView[], query: string): Found[] {
  const q = query.trim();
  if (!q) return [];
  {
    const is = (x: string) => x.toLowerCase() === q.toLowerCase();
    const exact = views.map((v) => ({ dir: v.folder.dir, lines: v.files.flatMap((f) => f.lines).filter((l) => is(l.line.id) || l.line.tickets?.some(is)), concepts: [] })).filter((f) => f.lines.length);
    if (exact.length) return exact;
  }
  const words = plain(q).split(/\s+/);
  const holds = (...texts: (string | undefined)[]) => {
    const all = plain(texts.filter(Boolean).join("\n"));
    // a number is whole: #4 isn't found in #45
    return words.every((w) => (/\d$/.test(w) ? new RegExp(`${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`).test(all) : all.includes(w)));
  };
  return views
    .map((v) => ({
      dir: v.folder.dir,
      lines: v.files.flatMap(({ file, lines }) => lines.filter(({ line: l }) => holds(l.id, l.name, l.text, l.how, l.because, ...(l.steps ?? []), ...(l.tickets ?? []), ...(l.tags ?? []), ...(file.tags ?? []), ...(l.checks ?? []).map(checkText), file.title, file.intro, v.folder.dir))),
      concepts: v.folder.concepts.filter((c) => holds(c.name, c.text, v.folder.dir)),
    }))
    .filter((f) => f.lines.length || f.concepts.length);
}

/** Asks an AI, any of them, to find out why a line is so and write it under it. */
export const askWhyText = ({ line, file }: LineView): string =>
  [
    `Please find out why this is so and write it down in ${whyFileOf(file)} (make it when it isn't there).`,
    `${line.id} ${line.text}`,
    ...(line.steps ?? []),
    `(The contract: ${file}, line ${line.line})`,
    `Look in the git history of the code that does it (commit messages, the tickets and pull requests they name), in comments and in the docs. Write only what you can point to, like this: a heading "## ${line.id} ${line.text}", the reason under it, then a line "tickets: …" with the numbers. Leave the contract as it is. If you find no reason, say so and write nothing.`,
  ].join("\n");

/** What the AI gets when asked to prove or fix a line: business words first. */
export function askText(v: LineView): string {
  const { line, proof } = v;
  const said = [`${line.id} ${line.text}`, ...(line.steps ?? [])];
  const where = `Contract: ${v.file}, line ${line.line}`;
  if (proof.state === "broken") {
    const bad = proof.tests.filter((t) => t.state === "failed").map((t) => `Test ${t.test.file}${t.failedLine ? `:${t.failedLine}` : ""} fails${t.message ? `: ${t.message}` : ""}`);
    const imports = proof.violations.filter((x) => !x.known).map((x) => `${x.from}:${x.line} imports ${x.to}`);
    return ["This is broken. Please fix the code, not the contract or its test.", ...said, ...(line.checks ?? []).map(checkText), ...toldText(line), ...bad, ...imports, where].join("\n");
  }
  return [`Please write a test for this. Start the test's name with ${line.id}.`, ...said, where].join("\n");
}
