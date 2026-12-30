import { appSent, inFile } from "@pervidere/schema/say";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { AGENT_ENGINES, type Connector, type ConnectorList, type ConnectorPlace, type ConnectorProof } from "@pervidere/schema";

/*
 * The project's backend connectors: `.pervidere/connectors.json`, kept in git with the project beside
 * `.pervidere/backends.json` (/api/backends/connectors on both servers). A connector says what a request is
 * where the code alone can't tell. The file may come with a cloned repository: it's only ever read as data,
 * names no folder of this computer, and nothing in it is fetched or run.
 */

export const CONNECTORS_FILE = ".pervidere/connectors.json";
export const CONNECTORS_MAX = 2000;
const FILE_MAX = 4 * 1024 * 1024;
const METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|QUERY|MUTATION)$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = 500): v is string => typeof v === "string" && !!v.trim() && v.length <= max && !/[\0\r\n]/.test(v);
/** A file of the project, as the snapshot names it: never an absolute path, a drive, a link out of it. */
const within = (v: unknown): v is string => text(v) && !isAbsolute(v) && !/^[a-z][a-z\d+.-]*:/i.test(v) && !v.split(/[\\/]/).includes("..");
const place = (v: unknown): v is ConnectorPlace => isObj(v) && within(v.file) && text(v.name, 200);

/** One connector under another's key is the same connector: the function it hangs on and the one that sends. */
export const connectorKey = (c: Pick<Connector, "from" | "sends">) => `${c.from.file}#${c.from.name} > ${c.sends.file}#${c.sends.name}`;

/** What's wrong with an entry, in words; undefined: nothing. */
export function connectorProblem(c: unknown): string | undefined {
  if (!isObj(c)) return "it isn't an object";
  if (!place(c.from)) return inFile(".pervidere/connectors.json", `"from"`, `a function of the project: its file and its name`);
  const at = `${c.from.name}`;
  if (!place(c.sends)) return inFile(".pervidere/connectors.json", `${at}: "sends"`, `a function of the project: its file and its name`);
  if (!isObj(c.request) || typeof c.request.method !== "string" || !METHOD.test(c.request.method)) return `${at}: "request" must have a method (GET, POST…)`;
  if (!text(c.request.path, 1000) || /\s/.test(c.request.path)) return `${at}: "request" must have a path`;
  // (a sign-in in an address goes into git with the file)
  if (/^[a-z][a-z\d+.-]*:\/\/[^/]*@/i.test(c.request.path)) return `${at}: the address has a sign-in in it. This file goes into git: leave it out`;
  if (c.backend !== undefined && !text(c.backend, 100)) return inFile(".pervidere/connectors.json", `${at}: "backend"`, `a backend's name`);
  if (c.endpoint !== undefined && !(text(c.endpoint, 1000) && /^[A-Z]+ \S+$/.test(c.endpoint))) return inFile(".pervidere/connectors.json", `${at}: "endpoint"`, `a method and a path (GET /v1/x)`);
  if (c.endpoint !== undefined && c.backend === undefined) return `${at}: an endpoint needs its backend`;
  if (c.because !== undefined && !(Array.isArray(c.because) && c.because.length <= 20 && c.because.every((b) => isObj(b) && within(b.file) && Number.isInteger(b.line) && (b.line as number) > 0 && typeof b.text === "string" && b.text.length <= 500 && !/[\0\r\n]/.test(b.text)))) return inFile(".pervidere/connectors.json", `${at}: "because"`, `lines of the project: file, line and text`);
  if (c.why !== undefined && !(typeof c.why === "string" && c.why.length <= 1000)) return inFile(".pervidere/connectors.json", `${at}: "why"`, `a sentence`);
  if (c.by !== "hand" && !(AGENT_ENGINES as readonly string[]).includes(c.by as string)) return inFile(".pervidere/connectors.json", `${at}: "by"`, `hand or an assistant`);
  if (c.state !== "suggested" && c.state !== "confirmed") return inFile(".pervidere/connectors.json", `${at}: "state"`, `suggested or confirmed`);
  if (c.seen !== undefined && !text(c.seen, 100)) return inFile(".pervidere/connectors.json", `${at}: "seen"`, `a hash`);
  return undefined;
}

function parse(raw: string): { connectors: Connector[]; rest: Record<string, unknown> } | string {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    return (e as Error).message;
  }
  if (!isObj(v) || !Array.isArray(v.connectors)) return `it has no list of "connectors"`;
  if (v.connectors.length > CONNECTORS_MAX) return `more than ${CONNECTORS_MAX} connectors`;
  const seen = new Set<string>();
  for (const c of v.connectors) {
    const p = connectorProblem(c);
    if (p) return p;
    const key = connectorKey(c as Connector);
    if (seen.has(key)) return `two connectors hang on ${(c as Connector).from.name} for the same request`;
    seen.add(key);
  }
  const { connectors, ...rest } = v;
  return { connectors: connectors as Connector[], rest };
}

/** The file's text, or why it isn't read: a link could lead out of the project. */
function fileOf(root: string): { raw?: string; error?: string } {
  const dir = join(root, ".pervidere");
  const file = join(root, CONNECTORS_FILE);
  for (const p of [dir, file]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return {};
    if (st.isSymbolicLink() || (p === dir ? !st.isDirectory() : !st.isFile())) return { error: "it's a link or not a regular file" };
    if (p === file && st.size > FILE_MAX) return { error: "it's too large" };
  }
  try {
    return { raw: readFileSync(file, "utf8") };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** The project's connectors, as its file lists them. */
export function readConnectors(root: string): { connectors: Connector[]; rest: Record<string, unknown>; error?: string } {
  const { raw, error } = fileOf(root);
  if (error) return { connectors: [], rest: {}, error };
  if (raw === undefined) return { connectors: [], rest: {} };
  const p = parse(raw);
  return typeof p === "string" ? { connectors: [], rest: {}, error: p } : p;
}

/**
 * Writes the list; what went wrong, with its status, else the list as kept. `was`: the list as it was shown,
 * so a change made meanwhile (a teammate's pull, an editor) isn't written over.
 */
export function saveConnectors(root: string, connectors: unknown, was?: unknown): { status: number; error: string } | { connectors: Connector[] } {
  if (!Array.isArray(connectors)) return { status: 400, error: appSent("connectors", "a list") };
  const old = readConnectors(root);
  if (old.error) return { status: 409, error: `${CONNECTORS_FILE} can't be read, so it isn't written over: ${old.error}` };
  if (was !== undefined && JSON.stringify(was) !== JSON.stringify(old.connectors)) return { status: 409, error: "The connectors changed since you opened them. Look at them again, then save" };
  const out = parse(JSON.stringify({ ...old.rest, connectors }));
  if (typeof out === "string") return { status: 400, error: out };
  const dir = join(root, ".pervidere");
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) return { status: 409, error: ".pervidere is a link, so nothing is written there" };
  mkdirSync(dir, { recursive: true });
  const file = join(root, CONNECTORS_FILE);
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...out.rest, connectors: out.connectors }, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return { connectors: out.connectors };
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const PROOF_FILE_MAX = 2 * 1024 * 1024;
/** The quoted line as it is in the file: at its number, or within a few lines of it (the number corrected). undefined: not there. */
export function foundProof(root: string, p: ConnectorProof, files?: Map<string, string[] | undefined>): ConnectorProof | undefined {
  let all = files?.get(p.file);
  if (!files?.has(p.file)) {
    try {
      const top = realpathSync(root);
      const file = realpathSync(join(top, p.file));
      // (a link in the project could lead out of it)
      if (file.startsWith(top + sep) && statSync(file).size <= PROOF_FILE_MAX) all = readFileSync(file, "utf8").split(/\r?\n/);
    } catch {
      // not there: nothing is quoted from it
    }
    files?.set(p.file, all);
  }
  if (!all) return undefined;
  const want = flat(p.text);
  if (want.length < 4) return undefined;
  for (const d of [0, -1, 1, -2, 2, -3, 3]) {
    const line = all[p.line - 1 + d];
    if (line !== undefined && flat(line).includes(want)) return { file: p.file, line: p.line + d, text: flat(line).slice(0, 500) };
  }
  return undefined;
}


/** The project's connectors; `moved`: the ones whose quoted lines aren't in the code as quoted any more. */
export const listConnectors = (root: string): ConnectorList => {
  const { connectors, error } = readConnectors(root);
  const files = new Map<string, string[] | undefined>();
  const moved = connectors.filter((c) => c.because?.some((p) => !foundProof(root, p, files))).map(connectorKey);
  return { connectors, ...(moved.length ? { moved } : {}), ...(error ? { error } : {}) };
};
