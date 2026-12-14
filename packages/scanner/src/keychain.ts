import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasControlChar, type PluginSecretDecl, type SecretBackend } from "@rae/schema/plugins";

/*
 * Plugin secrets (spec F3, §3.3, review A2, A10, A15). The value goes from the app's own dialog to
 * the keychain and from there into one outgoing header; it is never written to disk in plain text
 * and never handed back to the page. Backends:
 *   os      — Bun.secrets (the macOS Keychain in the desktop sidecar), service dev.rae.explorer.plugins,
 *             name "<plugin>/<secret>", allowUnrestrictedAccess false
 *   session — memory for this run of the server: no keychain (Linux without a secret service, or
 *             the dev server under Node). Only ERR_SECRETS_PLATFORM_ERROR switches os → session (A10)
 *   fake    — RAE_FAKE_KEYCHAIN=1 (exactly "1"): memory, reported as fake
 * Next to it `<data>/plugin-secrets.json` (mode 0600) keeps, per entry, the declaration it was saved
 * for ({hosts, header, format}); a declaration that differs makes the secret "not set" (A2).
 */

export const KEYCHAIN_SERVICE = "dev.rae.explorer.plugins";
export const fakeKeychainOn = (env: Record<string, string | undefined> = process.env) => env.RAE_FAKE_KEYCHAIN === "1";
export const SECRET_MAX = 4096;

export interface SecretStore {
  readonly backend: SecretBackend;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/** Bun.secrets' shape (bun-types). */
export interface BunSecretsApi {
  get(o: { service: string; name: string }): Promise<string | null>;
  set(o: { service: string; name: string; value: string; allowUnrestrictedAccess?: boolean }): Promise<void>;
  delete(o: { service: string; name: string }): Promise<boolean>;
}

export function memoryStore(backend: "session" | "fake"): SecretStore {
  const m = new Map<string, string>();
  return { backend, get: async (n) => m.get(n) ?? null, set: async (n, v) => void m.set(n, v), delete: async (n) => void m.delete(n) };
}

const platformError = (e: unknown) => (e as { code?: string })?.code === "ERR_SECRETS_PLATFORM_ERROR" || /ERR_SECRETS_PLATFORM_ERROR/.test(String((e as Error)?.message ?? e));

/** The OS keychain; on "no keychain at all" it becomes session memory for good (A10). Other errors throw. */
export function osStore(api: BunSecretsApi): SecretStore {
  let fallback: SecretStore | undefined;
  const run = async <T,>(f: () => Promise<T>, then: (s: SecretStore) => Promise<T>): Promise<T> => {
    if (fallback) return then(fallback);
    try {
      return await f();
    } catch (e) {
      if (!platformError(e)) throw e;
      fallback = memoryStore("session");
      return then(fallback);
    }
  };
  return {
    get backend() {
      return fallback ? "session" : "os";
    },
    get: (name) => run(() => api.get({ service: KEYCHAIN_SERVICE, name }), (s) => s.get(name)),
    set: (name, value) => run(() => api.set({ service: KEYCHAIN_SERVICE, name, value, allowUnrestrictedAccess: false }), (s) => s.set(name, value)),
    delete: (name) => run(async () => void (await api.delete({ service: KEYCHAIN_SERVICE, name })), (s) => s.delete(name)),
  };
}

/** The backend for this server: fake (the flag), the OS keychain under Bun, else session (Node: `bun run dev`, A15). */
export function selectStore(env: Record<string, string | undefined> = process.env, bun: { secrets?: BunSecretsApi } | undefined = (globalThis as { Bun?: { secrets?: BunSecretsApi } }).Bun): SecretStore {
  if (fakeKeychainOn(env)) return memoryStore("fake");
  if (bun?.secrets) return osStore(bun.secrets);
  return memoryStore("session");
}

/** Why a value can't be saved, or undefined (1–4,096 characters, no control characters: no header injection). */
export function secretValueError(v: unknown): string | undefined {
  if (typeof v !== "string" || !v.length) return "Paste the key first.";
  if (v.length > SECRET_MAX) return "That's longer than 4,096 characters.";
  if (hasControlChar(v)) return "The key can't contain line breaks or control characters.";
  return undefined;
}

type Binding = { hosts: string[]; header: string; format: string };
const bindingOf = (d: PluginSecretDecl): Binding => ({ hosts: [...d.hosts].sort(), header: d.header, format: d.format ?? "{secret}" });
const sameBinding = (a: Binding | undefined, b: Binding) => !!a && a.header === b.header && a.format === b.format && a.hosts.length === b.hosts.length && a.hosts.every((h, i) => h === [...b.hosts].sort()[i]);

/** The secrets of every plugin: the store, the index of what each was saved for, a value cache. */
export class PluginSecrets {
  private cache = new Map<string, string | null>();
  readonly indexFile: string;
  constructor(
    readonly store: SecretStore,
    dataDir: string,
  ) {
    this.indexFile = join(dataDir, "plugin-secrets.json");
  }
  get backend() {
    return this.store.backend;
  }
  private readIndex(): Record<string, Binding> {
    try {
      const v = existsSync(this.indexFile) ? JSON.parse(readFileSync(this.indexFile, "utf8")) : {};
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  }
  private writeIndex(ix: Record<string, Binding>) {
    const tmp = `${this.indexFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(ix, null, 1), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.indexFile);
  }
  private async read(name: string): Promise<string | null> {
    if (!this.cache.has(name)) this.cache.set(name, await this.store.get(name));
    return this.cache.get(name)!;
  }
  /** The value for a plugin's declared secret, only if it was saved for this very declaration (A2). */
  async valueFor(plugin: string, decl: PluginSecretDecl): Promise<string | null> {
    const name = `${plugin}/${decl.id}`;
    if (!sameBinding(this.readIndex()[name], bindingOf(decl))) return null;
    return this.read(name);
  }
  async status(plugin: string, decls: readonly PluginSecretDecl[]): Promise<{ name: string; set: boolean }[]> {
    const out: { name: string; set: boolean }[] = [];
    for (const d of decls) out.push({ name: d.id, set: (await this.valueFor(plugin, d)) !== null });
    return out;
  }
  async set(plugin: string, decl: PluginSecretDecl, value: string): Promise<void> {
    const name = `${plugin}/${decl.id}`;
    this.cache.delete(name);
    await this.store.set(name, value);
    this.writeIndex({ ...this.readIndex(), [name]: bindingOf(decl) });
    this.cache.set(name, value);
  }
  async forget(plugin: string, secret: string): Promise<void> {
    const name = `${plugin}/${secret}`;
    this.cache.delete(name);
    // the keychain first: a delete that fails is an error the user sees (the key stays saved), never
    // an entry left behind under a "Not set" line (impl review N3)
    await this.store.delete(name);
    const ix = this.readIndex();
    if (name in ix) {
      delete ix[name];
      this.writeIndex(ix);
    }
  }
  /** Removing a plugin forgets every secret it saved. */
  async forgetAll(plugin: string): Promise<void> {
    for (const name of Object.keys(this.readIndex())) if (name.startsWith(`${plugin}/`)) await this.forget(plugin, name.slice(plugin.length + 1));
  }
}
