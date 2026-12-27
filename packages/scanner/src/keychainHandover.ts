import { spawn } from "node:child_process";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BunSecretsApi, KEYCHAIN_SERVICE, type SecretStore } from "./keychainStore.ts";

/*
 * Keeping the macOS Keychain quiet across app updates. The app is signed ad hoc, so to macOS every
 * build is another program: an item one build made asks for the user's password when the next build
 * reads it. A build reads its own items without asking, so:
 *   - the desktop sidecar re-saves an item it was allowed to read, making it its own (keychain.ts,
 *     `KeychainOwner`): one prompt per hand-installed build, not one per launch
 *   - on an in-app update the old build gives the values to the new, already verified one over a pipe
 *     (`--import-secrets`), which deletes the old items and saves its own. Nothing touches the disk.
 */

/** Which keychain items the running build made: `<data>/keychain-owner.json`, names only. */
export class KeychainOwner {
  private names: Set<string>;
  private readonly file: string;
  constructor(
    dataDir: string,
    private readonly build = buildId(),
  ) {
    this.file = join(dataDir, "keychain-owner.json");
    this.names = new Set();
    try {
      const v = JSON.parse(readFileSync(this.file, "utf8")) as { build?: unknown; names?: unknown };
      if (v.build === build && Array.isArray(v.names)) this.names = new Set(v.names.filter((n): n is string => typeof n === "string"));
    } catch {
      /* none yet */
    }
  }
  has(name: string) {
    return this.names.has(name);
  }
  add(name: string) {
    if (this.names.has(name)) return;
    this.names.add(name);
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ build: this.build, names: [...this.names] }), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}

/** The running executable, told apart from another build of it (moving the app keeps both numbers). */
function buildId(): string {
  const s = statSync(process.execPath);
  return `${s.size}-${Math.floor(s.mtimeMs / 1000)}`;
}

/** Saves an item as this build's own. Deleting another build's item asks nothing; a save that fails is tried once more, the item being gone. */
export async function saveOwn(api: BunSecretsApi, name: string, value: string): Promise<void> {
  await api.delete({ service: KEYCHAIN_SERVICE, name });
  const save = () => api.set({ service: KEYCHAIN_SERVICE, name, value, allowUnrestrictedAccess: false });
  await save().catch(save);
}

/** The new build's side: `{name: value}` from stdin, saved as its own. Returns the names saved. */
export async function importSecrets(text: string, api: BunSecretsApi, owner: KeychainOwner): Promise<string[]> {
  const entries = Object.entries(JSON.parse(text) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string");
  const saved: string[] = [];
  for (const [name, value] of entries) {
    await saveOwn(api, name, value);
    owner.add(name);
    saved.push(name);
  }
  return saved;
}

/** Saved values an update hands over: the plugins' secrets, the live preview's logins. */
export interface HandOverSource {
  readonly store: SecretStore;
  readable(own: (name: string) => boolean): Promise<Record<string, string>>;
}

/**
 * The old build's side, once the app is quitting for an update: what it can read without asking goes
 * to `exe`. A name the new build doesn't confirm is saved again here, so a sign-in is never lost.
 * Returns how many were handed over.
 */
export async function handOver(sources: HandOverSource[], owner: KeychainOwner, exe: string, dataDir: string, timeoutMs = 6000): Promise<number> {
  const from = new Map<string, SecretStore>();
  const values: Record<string, string> = {};
  for (const s of sources)
    for (const [name, v] of Object.entries(await s.readable((n) => owner.has(n)))) {
      values[name] = v;
      from.set(name, s.store);
    }
  const names = Object.keys(values);
  if (!names.length) return 0;
  const saved = await new Promise<string[]>((ok) => {
    const { HOME, USER, LOGNAME, TMPDIR, PATH } = process.env;
    const child = spawn(exe, ["--import-secrets", dataDir], { stdio: ["pipe", "pipe", "ignore"], env: { HOME, USER, LOGNAME, TMPDIR, PATH } as NodeJS.ProcessEnv });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    const done = () => {
      clearTimeout(timer);
      const line = /^PERVIDERE_IMPORTED=(.*)$/m.exec(out)?.[1];
      try {
        ok(line ? (JSON.parse(line) as string[]) : []);
      } catch {
        ok([]);
      }
    };
    child.stdout.on("data", (d) => (out += d));
    child.stdin.on("error", () => {}); // it ended early: `done` says what it saved
    child.on("error", done);
    child.on("close", done);
    child.stdin.end(JSON.stringify(values));
  });
  for (const n of names) if (!saved.includes(n)) await from.get(n)!.set(n, values[n]!).catch(() => {});
  return names.filter((n) => saved.includes(n)).length;
}
