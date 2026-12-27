import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import type { FlowFileHit, FlowFileRule } from "@pervidere/schema";
import { previewRule, rangeHits, stillThere, takeMark, turnHits } from "../src/flowFiles.ts";
import { apiChanges, apisOf } from "../src/publicApi.ts";

/* What a file offers to others, and when that changed (src/publicApi.ts). */

setDefaultTimeout(30_000);
type Files = Record<string, string>;
const api = (files: Files, of: string[]) =>
  apisOf(of, { read: async (fs) => new Map(fs.flatMap((f) => (files[f] === undefined ? [] : [[f, files[f]] as const]))), resolve: (from, s) => (s.startsWith(".") ? [".ts", ".tsx", "/index.ts", ""].map((e) => posix.join(posix.dirname(from), s) + e).find((f) => f in files) : undefined) }, (f) => /\.tsx?$/.test(f));
const change = async (a: Files, b: Files, of = ["i.ts"]) => apiChanges(await api(a, of), await api(b, of.filter((f) => f in b)), new Set([...Object.keys(a), ...Object.keys(b)])).map((c) => `${c.to} ${c.note}`);
const one = (a: string, b: string) => change({ "i.ts": a }, { "i.ts": b });

test("IDE-42 what isn't a change: a body, a comment, spaces, a parameter's name, a new export, a private member", async () => {
  for (const [a, b] of [
    ["export function f(a: string): number { return 1 }", "/** x */ export function f(b: string /* y */): number {\n  return 2;\n}"],
    ["export type T = { a: string; b: number }", "export type T = {\n  a: string,\n  b: number,\n};"],
    ["export interface I { a: 'x'; b(): void }", 'export interface I { b(): void; a: "x" }'],
    ["export const a = 1;", "export const a = 2;\nexport const b = 3;"],
    ["export class C { private a = 1; go(): void {} }", "export class C { #b = 2; private x = 1; go(): void { this.x } }"],
    ["export function f() {}", "function f() {}\nexport { f };"],
    ["export type U = 'a' | 'b'", "export type U =\n  | 'a'\n  | 'b'"],
  ] as const) expect(await one(a, b)).toEqual([]);
});
test("IDE-42 what is: gone, renamed, other parameters, another type, a member, a file's own type it is written with", async () => {
  expect(await one("export const a = 1;", "const a = 1;")).toEqual(["a is gone"]);
  expect(await one("export function f(a: string): void {}", "export function f(a: string, b: number): void {}")).toEqual(["f was (string) => void, now (string, number) => void"]);
  expect(await one("export const f = (a: string) => 1", "export const f = (a?: string) => 1")).toEqual(["f was (string), now (string?)"]);
  expect(await one("export const x: A = y", "export const x: B = y")).toEqual(["x was A, now B"]);
  expect(await one("export default class C { go(): void {} }", "export default class C { static go(): void {} }")).toEqual(["default was class { go() => void }, now class { static go() => void }"]);
  expect((await one("interface P { a: string }\nexport function B(p: P) {}", "interface P { a: number }\nexport function B(p: P) {}"))[0]).toStartWith("B was (P), where P: interface { a: string }");
  // told once, by its own name, when the type is exported too
  expect(await one("export interface P { a: string }\nexport function B(p: P) {}", "export interface P { a: number }\nexport function B(p: P) {}")).toEqual(["P was interface { a: string }, now interface { a: number }"]);
  expect(await one("export function f(a: string): void;\nexport function f(a: number): void;\nexport function f(a: any) {}", "export function f(a: string): void;\nexport function f(a: any) {}")).toEqual(["f was (string) => void; (number) => void, now (string) => void"]);
  expect(await one("export enum E { A }", "export enum E { A, B }")).toHaveLength(1);
  expect(await one("export const { a, b: c } = x;", "export const { a } = x;")).toEqual(["c is gone"]);
});
test("IDE-42 through re-exports: by name, with a star, imported first, from a package; a circle ends", async () => {
  const base = { "i.ts": `export { a as z } from "./m";\nexport * from "./s";\nimport d from "./m";\nexport { d };\nexport { useState } from "react";\nexport * from "./i";\n`, "m.ts": "export function a(x: string) {}\nexport default function (n: number) {}\n", "s.ts": "export type S = string;\nexport default 1;\n" };
  expect([...(await api(base, ["i.ts"])).get("i.ts")!.names]).toEqual([["z", "(string)"], ["useState", "useState of react"], ["d", "(number)"], ["S", "type = string"]]);
  expect(await change(base, { ...base, "m.ts": "export function a(x: number) {}\nexport default function (n: number) {}\n" })).toEqual(["z was (string), now (number)"]);
  expect(await change(base, { ...base, "m.ts": "export default function (n: number) {}\n", "s.ts": "" })).toEqual(["z is gone", "S is gone"]);
  // moved to another file, the same for those who use it
  expect(await change(base, { ...base, "i.ts": base["i.ts"].replace('export * from "./s"', 'export * from "./t"'), "t.ts": "export type S = string;" })).toEqual([]);
  expect(await change(base, {})).toEqual(["the whole file is gone, with its 4 exports (z, useState, d, S)"]);
});

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
let r: string;
const put = (f: string, text: string) => (mkdirSync(dirname(join(r, f)), { recursive: true }), writeFileSync(join(r, f), text));
beforeAll(() => void (r = realpathSync(mkdtempSync(join(tmpdir(), "pv-api-")))));
afterAll(() => rmSync(r, { recursive: true, force: true }));

test("IDE-42 in a turn and in a commit, when the file it comes from is what changed; put back, it isn't told", async () => {
  put("src/pay/index.ts", `export { pay } from "./pay";\n`);
  put("src/pay/pay.ts", "export function pay(a: number): void {}\n");
  put("src/cart/index.ts", "export const cart = 1;\n");
  git(r, "init", "-q", "-b", "main");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "init");
  const from = git(r, "rev-parse", "HEAD");
  const rules: FlowFileRule[] = [{ on: "apiChanged", where: "src/*/index.ts", after: "turn" }];
  const say = (hits: FlowFileHit[]) => hits.flatMap((h) => h.files.map((f) => `${f.file} ${f.to} ${f.note}`));
  expect((await previewRule(r, rules[0]!)).exports).toEqual([{ file: "src/cart/index.ts", count: 1 }, { file: "src/pay/index.ts", count: 1 }]);
  const mark = await takeMark(r, rules);
  put("src/pay/pay.ts", "export function pay(a: number, b: string): void {}\n");
  const told = ["src/pay/index.ts pay was (number) => void, now (number, string) => void"];
  // nobody's work but yours
  expect(await turnHits(r, mark, rules, { own: new Set(["src/cart/index.ts"]), ran: false })).toEqual([]);
  const hits = await turnHits(r, mark, rules, { own: new Set(["src/pay/pay.ts"]), ran: false });
  expect(say(hits)).toEqual(told);
  expect(say(await stillThere(r, hits))).toEqual(told);
  git(r, "commit", "-qam", "two");
  const to = git(r, "rev-parse", "HEAD");
  put("src/pay/pay.ts", "export function pay(a: number): void {}\n");
  expect(await stillThere(r, hits)).toEqual([]);
  expect(say(await rangeHits(r, from, to, rules))).toEqual(told);
  rmSync(join(r, "src/cart/index.ts"));
  expect(say(await turnHits(r, mark, rules, { own: new Set(), ran: true }))).toEqual(["src/cart/index.ts the whole file is gone, with its export (cart)"]);
});
