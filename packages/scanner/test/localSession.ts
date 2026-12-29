import type { ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const logins = new Map<string,string>();

export function indexFixture(dir: string, ...roots: string[]) {
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, "index.json"), JSON.stringify(roots.map((rootDir, i) => ({kind: "full", rootDir, file: `${i}.json`, project: "fixture"}))));
}

export function waitFor(p: ChildProcess, re: RegExp, ms: number, root?: string): Promise<string> {
  return new Promise((ok, fail) => {
    let output = "";
    const timeout = setTimeout(() => fail(new Error("Local server did not start or provide a login")), ms);
    const on = (chunk: Buffer) => {
      output += chunk;
      const clean = output.replace(new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g"), "");
      const url = re.exec(clean)?.[1];
      const password = /user pervidere, password (\S+)/.exec(clean)?.[1];
      if (!url || !password) return;
      clearTimeout(timeout);
      p.stdout!.off("data", on).resume();
      p.stderr!.off("data", on).resume();
      keepLogin(url, password);
      ready(url, root).then(ok, fail);
    };
    p.stdout!.on("data", on);
    p.stderr!.on("data", on);
  });
}

/** The login of a server that already runs, from the password it printed. */
export function keepLogin(base: string, password: string) {
  logins.set(new URL(base).origin, "Basic " + Buffer.from("pervidere:" + password).toString("base64"));
}

export async function ready(base: string, path?: string) {
  const url = new URL("/api/workspace/trust", base);
  if ((await fetch(url)).status !== 401) throw Error("Server did not require a login");
  if (path) {
    const review = await sessionFetch(url.href + "?" + new URLSearchParams({path}));
    if (!review.ok) throw Error("Fixture is not indexed " + review.status);
    const {digest} = await review.json() as {digest: string};
    const grant = await sessionFetch(url.href, { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({path, digest, trust:true}) });
    if (!grant.ok) throw Error("Fixture approval failed");
  }
  return base;
}

export function fixtureLogin(base: string) {
  const origin = new URL(base).origin;
  const auth = logins.get(origin);
  if (!auth) throw Error("Missing test login");
  return { origin, username: "pervidere", password: Buffer.from(auth.slice(6), "base64").toString().slice("pervidere:".length) };
}

export function sessionFetch(url: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  const auth = logins.get(new URL(url).origin);
  if (!auth) throw Error("Missing test login");
  headers.set("Authorization", auth);
  return fetch(url, {...init, headers});
}
