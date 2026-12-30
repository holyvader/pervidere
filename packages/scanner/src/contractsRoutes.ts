import { NOT_JSON, appSent } from "@pervidere/schema/say";
import { CONTRACTS_DIR, type ContractsInfo, type ContractTexts, cleanTags, type ImportCheck, parseContract, setTags, splitReasons, whyFileOf } from "@pervidere/schema/contracts";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Answer } from "./agentLibrary.ts";
import { contractPath, contractsCheck, isWhy, type ContractsContext, contractsInfo, read } from "./contracts.ts";
import { byHand } from "./handWrites.ts";
import { relPathOk } from "./tests.ts";

/* /api/contracts: the routes (contracts.ts says what each does), with those of contracts an assistant drafts. */

/** 404 · 405 · 415, before a body is read (both servers call it first, as for /api/tests). */
export function contractsGate(sub: string, method: string | undefined, contentType: string): Answer | undefined {
  if (sub === "" || sub === "/") return method !== "GET" ? fail(405, "GET only") : undefined;
  if (sub === "/draft" && method === "GET") return undefined;
  if (!["/known", "/reasons", "/tags", "/create", "/rule", "/check", "/restore", "/draft", "/draft/stop", "/draft/save", "/draft/forget"].includes(sub)) return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  return undefined;
}

export async function contractsRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: ContractsContext): Promise<Answer> {
  const gate = contractsGate(sub, method, contentType);
  if (gate) return gate;
  const b = method === "POST" ? (body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined) : { path: params.get("path") };
  if (!b) return fail(400, "Invalid JSON body");
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  const root = resolve(b.path);
  if (!ctx.knownRoot(root)) return fail(403, "Not a project open in the app");
  if (sub.startsWith("/draft")) return (await import("./contractsDraft.ts")).draftRequest(sub, method, root, b, { env: ctx.env });
  if (sub === "/known") return recordKnown(root, b.file, b.id, ctx.env);
  if (sub === "/reasons") return moveReasons(root, b.file, ctx.env);
  if (sub === "/tags") return writeTags(root, b, ctx.env);
  if (sub === "/create") return create(root, b.dir);
  if (sub === "/rule") return addRule(root, b, ctx.env);
  if (sub === "/restore") return restore(root, b.file, b.text, b.now);
  if (sub === "/check") {
    if (b.texts !== undefined && !areTexts(root, b.texts)) return fail(400, appSent("texts", "contract files of this project with their text"));
    return { status: 200, body: await contractsCheck(root, ctx.env, b.texts) };
  }
  return { status: 200, body: await contractsInfo(root, ctx.env) };
}

/** The most a request's body may be: a check and a restore carry contract texts. */
export const contractsBodyMax = (sub: string) => (sub === "/check" || sub === "/restore" ? 2 * 1024 * 1024 : 16 * 1024);

export const fail = (status: number, error: string): Answer => ({ status, body: { error } });

/** Writes a rule's new violations under it, as `known: from -> to`. */
export async function recordKnown(root: string, file: unknown, id: unknown, env: ContractsContext["env"]): Promise<Answer> {
  if (typeof file !== "string" || typeof id !== "string") return fail(400, "file and id are required");
  const info = await contractsInfo(root, env);
  const line = info.folders.flatMap((f) => f.files).find((f) => f.file === file)?.lines.find((l) => l.id === id);
  if (!line) return fail(400, `No ${id} in ${file}`);
  const add = [...new Set((line.imports?.violations ?? []).filter((v) => !v.known).map((v) => `${v.from} -> ${v.to}`))];
  if (!add.length) return { status: 200, body: info };
  const abs = join(root, file);
  const text = readFileSync(abs, "utf8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  // written while the check ran: the place may have moved
  if (!lines[line.line - 1]?.includes(id)) return fail(409, "The contract changed meanwhile. Try again");
  lines.splice(line.endLine, 0, ...add.map((k) => `  known: ${k}`));
  byHand(abs);
  writeFileSync(abs, lines.join(eol));
  return { status: 200, body: await contractsInfo(root, env) };
}

const toldBy = (info: ContractsInfo) => JSON.stringify(info.folders.flatMap((f) => f.files.flatMap((c) => c.lines.map((l) => [l.id, l.text, l.how, l.because, l.tickets, l.tags, l.steps]))));

/** Moves the reasons and tickets under a contract's lines to its file of reasons. Nothing is written when any would read differently there. */
export async function moveReasons(root: string, file: unknown, env: ContractsContext["env"]): Promise<Answer> {
  if (!contractPath(root, file) || isWhy(file) || !existsSync(join(root, file))) return fail(400, "Not a contract of this project");
  const to = whyFileOf(file);
  if (!contractPath(root, to)) return fail(400, "Not a contract of this project");
  const { info, texts } = await contractsCheck(root, env);
  const next = splitReasons(texts[file]!, texts[to]);
  if (!next) return { status: 200, body: info };
  const after = (await contractsCheck(root, env, { ...texts, [file]: next.contract, [to]: next.why })).info;
  if (toldBy(after) !== toldBy(info)) return fail(409, "A reason would read differently in a file of its own, so they were left where they are");
  // written while the check ran
  if (read(root, file) !== texts[file] || read(root, to) !== texts[to]) return fail(409, "The contract changed meanwhile. Try again");
  for (const [f, text] of [[to, next.why], [file, next.contract]] as const) {
    byHand(join(root, f));
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return { status: 200, body: after };
}

/** Writes a contract's tags, or one of its lines' (`id`, with the file's line it is on). */
export async function writeTags(root: string, b: Record<string, unknown>, env: ContractsContext["env"]): Promise<Answer> {
  const { file, id, line } = b;
  if (!contractPath(root, file) || isWhy(file) || !existsSync(join(root, file))) return fail(400, "Not a contract of this project");
  const tags = Array.isArray(b.tags) && b.tags.length <= 20 && b.tags.every((t) => typeof t === "string") ? cleanTags(b.tags as string[]) : undefined;
  if (!tags) return fail(400, "A tag is a word or a few, up to 40 letters, without commas");
  const text = readFileSync(join(root, file), "utf8");
  // the line the person picked, wherever it is now
  const same = id === undefined ? [] : parseContract(text).lines.filter((l) => l.id === id);
  const at = same.length > 1 ? same.find((l) => l.line === line) : same[0];
  if (id !== undefined && !at) return fail(409, "The contract changed meanwhile. Try again");
  const next = setTags(text, at?.line, tags)!;
  if (next !== text) {
    byHand(join(root, file));
    writeFileSync(join(root, file), next);
  }
  return { status: 200, body: await contractsInfo(root, env) };
}

/** A folder's first contract: the sections, empty, and an example in a comment. */
export function starterContract(dir: string, project: string): string {
  const name = (dir.split("/").pop() || project).replace(/[-_.]+/g, " ").trim() || "project";
  const id = name.replace(/[^a-zA-Z]/g, "").slice(0, 3).toUpperCase() || "APP";
  return `# ${name[0]!.toUpperCase()}${name.slice(1)}

What this part of the app does, in a sentence or two.

<!--
Each line starts with an ID. A test proves it when the test's name starts with the same ID.

  ${id}-1 the order is confirmed

  ## Scenario ${id}-2 The customer clicks Pay twice
  Given an order with 250 PLN left to pay
  When the customer pays twice
  Then the customer is charged once

A rule can check imports by itself:

  ${id}-R1 other folders use only the service
    outside uses only: service.ts
  ${id}-R2 no UI code here
    never imports: src/ui, react
  ${id}-R3 one file talks to the provider
    only client.ts imports: some-package
-->

## Requires

## Ensures

## Always

## Assumes

## Rules
`;
}

export function create(root: string, dir: unknown): Answer {
  if (typeof dir !== "string") return fail(400, "dir is required");
  if (dir && !relPathOk(root, dir)) return fail(400, "Not a folder of this project");
  const abs = join(root, dir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return fail(400, "Not a folder of this project");
  if (dir.split("/").includes(CONTRACTS_DIR)) return fail(400, "A contract's own folder can't have one");
  const folder = dir ? `${dir}/${CONTRACTS_DIR}` : CONTRACTS_DIR;
  // a link out of the project under that name
  if (existsSync(join(root, folder)) && !relPathOk(root, folder)) return fail(400, "Not a folder of this project");
  mkdirSync(join(root, folder), { recursive: true });
  const file = `${folder}/contract.md`;
  byHand(join(root, file));
  try {
    writeFileSync(join(root, file), starterContract(dir, root.split("/").pop() ?? ""), { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return { status: 200, body: { file } };
}

export interface NewRule {
  dir: string;
  kind: ImportCheck["kind"];
  text: string;
  /** What is imported ("never", "only"). */
  targets?: string;
  /** Who may import it ("only"), or what others may use ("outside"). */
  files?: string;
}

/** Writes an import rule you made into the folder's contract (a new one when it has none). Nothing is written when the rule can't be checked. */
export async function addRule(root: string, r: Record<string, unknown>, env: ContractsContext["env"]): Promise<Answer> {
  const { dir, kind } = r;
  // oxlint-disable-next-line no-control-regex -- deliberately matching control characters
  const line = (v: unknown, max: number) => (typeof v === "string" && v.length <= max && !/[\0-\x1f\x7f]|<!--/.test(v) ? v.trim() : "");
  if (typeof dir !== "string" || (dir && !relPathOk(root, dir)) || !existsSync(join(root, dir)) || !statSync(join(root, dir)).isDirectory() || dir.split("/").includes(CONTRACTS_DIR)) return fail(400, "Not a folder of this project");
  const [text, targets, files] = [line(r.text, 200), line(r.targets, 400), line(r.files, 400)];
  if (!text) return fail(400, "Say in a few words what the rule protects");
  if (kind !== "outside" && !targets) return fail(400, "Say what must not be imported: folders, files or packages");
  if (kind !== "never" && !files) return fail(400, "Say which files");
  const setting = kind === "never" ? `never imports: ${targets}` : kind === "only" ? `only ${files} imports: ${targets}` : kind === "outside" ? `outside uses only: ${files}` : undefined;
  if (!setting) return fail(400, appSent("kind", "never, only or outside"));
  const { info, texts } = await contractsCheck(root, env, undefined, { tests: false });
  const ids = info.folders.flatMap((f) => f.files.flatMap((c) => c.lines.map((l) => l.id)));
  const own = info.folders.find((f) => f.dir === dir)?.files ?? [];
  const prefix = own.flatMap((c) => c.lines).map((l) => /^(.+)-[A-Z]?\d+$/.exec(l.id)?.[1]).find(Boolean) ?? ((dir.split("/").pop() || root.split("/").pop() || "").replace(/[^a-zA-Z]/g, "").slice(0, 3).toUpperCase() || "APP");
  const id = `${prefix}-R${Math.max(0, ...ids.flatMap((x) => (x.startsWith(`${prefix}-R`) ? [Number(x.slice(prefix.length + 2)) || 0] : []))) + 1}`;
  const folder = dir ? `${dir}/${CONTRACTS_DIR}` : CONTRACTS_DIR;
  if (existsSync(join(root, folder)) && !relPathOk(root, folder)) return fail(400, "Not a folder of this project");
  const at = own.find((c) => /^## Rules\s*$/m.test(texts[c.file]!)) ?? own[0];
  const file = at?.file ?? `${folder}/contract.md`;
  const name = (dir.split("/").pop() || root.split("/").pop() || "Project").replace(/[-_.]+/g, " ").trim();
  const was = at ? texts[file]! : `# ${name[0]?.toUpperCase() ?? ""}${name.slice(1)}\n`;
  const eol = was.includes("\r\n") ? "\r\n" : "\n";
  const lines = was.replace(/\s+$/, "").split(/\r?\n/);
  let i = lines.findLastIndex((l) => /^## Rules\s*$/.test(l));
  if (i < 0) i = lines.push("", "## Rules") - 1;
  let end = lines.findIndex((l, j) => j > i && /^#{1,6}\s/.test(l));
  if (end < 0) end = lines.length;
  while (end > i + 1 && !lines[end - 1]!.trim()) end--;
  lines.splice(end, 0, `${id} ${text}`, `  ${setting}`);
  const next = `${lines.join(eol)}${eol}`;
  const after = (await contractsCheck(root, env, { ...texts, [file]: next }, { tests: false })).info;
  const made = after.folders.flatMap((f) => f.files).find((c) => c.file === file)?.lines.find((l) => l.id === id);
  if (!made?.checks?.length || made.unchecked) return fail(400, made?.unchecked ?? "The contract doesn't read this as a rule");
  const abs = join(root, file);
  // written while the check ran
  if ((read(root, file) ?? undefined) !== (at ? was : undefined)) return fail(409, "The contract changed meanwhile. Try again");
  byHand(abs);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, next);
  return { status: 200, body: { file, id } };
}

export const areTexts = (root: string, v: unknown): v is ContractTexts => !!v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).every(([f, t]) => typeof t === "string" && contractPath(root, f));

/** Puts a contract file back as it was before an AI's turn, when nobody changed it since. */
export function restore(root: string, file: unknown, text: unknown, now: unknown): Answer {
  if (!contractPath(root, file)) return fail(400, "Not a contract of this project");
  if ((typeof text !== "string" && text !== null) || (typeof now !== "string" && now !== null)) return fail(400, "text and now are required");
  if ((read(root, file) ?? null) !== now) return fail(409, `${file} changed since then, so it was left as it is`);
  const abs = join(root, file);
  byHand(abs);
  if (text === null) {
    if (existsSync(abs)) unlinkSync(abs);
  } else {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  return { status: 200, body: {} };
}
