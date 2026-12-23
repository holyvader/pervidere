import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type KeychainOwner, saveOwn } from "./keychainHandover.ts";
import { APP_ID, LEGACY_KEYCHAIN_SERVICE } from "@pervidere/schema/legacy";
import { fitsSlot, hasControlChar, type PluginManifest, type PluginSecretDecl, type SecretBackend, slotOf } from "@pervidere/schema/plugins";

/*
 * Plugin secrets (spec F3, §3.3, review A2, A10, A15). The value goes from the app's own dialog to
 * the keychain and from there into one outgoing header; it is never written to disk in plain text
 * and never handed back to the page. Backends:
 *   os      — Bun.secrets (the macOS Keychain in the desktop sidecar), service dev.pervidere.app.plugins,
 *             name "<plugin>/<secret>", allowUnrestrictedAccess false
 *   session — memory for this run of the server: no keychain (Linux without a secret service, or
 *             the dev server under Node). Only ERR_SECRETS_PLATFORM_ERROR switches os → session (A10)
 *   fake    — PERVIDERE_FAKE_KEYCHAIN=1 (exactly "1"): memory, reported as fake
 * Next to it `<data>/plugin-secrets.json` (mode 0600) keeps, per entry, the declaration it was saved
 * for ({hosts, header, format}; a slot secret also {slot}, and its one host is the one the user typed;
 * a basic secret {scheme: "basic"} with format "basic"); a declaration that differs makes the secret
 * "not set" (A2). An entry written before slots existed has neither field and stays valid (Jira A7).
 * A basic secret's keychain value is `username:token`, split at the first colon.
 */

export const KEYCHAIN_SERVICE = `${APP_ID}.plugins`;
export const fakeKeychainOn = (env: Record<string, string | undefined> = process.env) => env.PERVIDERE_FAKE_KEYCHAIN === "1";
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

/**
 * The OS keychain; on "no keychain at all" it becomes session memory for good (A10). Other errors throw.
 * With `owner` (the packaged macOS app) every item read or saved becomes this build's own (keychainHandover.ts).
 */
export function osStore(api: BunSecretsApi, owner?: KeychainOwner): SecretStore {
  const save = async (name: string, value: string) => {
    if (!owner) return api.set({ service: KEYCHAIN_SERVICE, name, value, allowUnrestrictedAccess: false });
    await saveOwn(api, name, value);
    owner.add(name);
  };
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
    get: (name) =>
      run(
        async () => {
          const value = await api.get({ service: KEYCHAIN_SERVICE, name });
          if (value !== null) {
            // another build's item, the user just allowed it: this build's from here on
            if (owner && !owner.has(name)) await save(name, value).catch(() => {});
            return value;
          }
          // saved by the app under its old name: kept under the new one from here on
          const old = await api.get({ service: LEGACY_KEYCHAIN_SERVICE, name }).catch(() => null);
          if (old !== null) await save(name, old).catch(() => {});
          return old;
        },
        (s) => s.get(name),
      ),
    set: (name, value) => run(() => save(name, value), (s) => s.set(name, value)),
    delete: (name) =>
      run(
        async () => {
          await api.delete({ service: KEYCHAIN_SERVICE, name });
          // or the next read would bring it back
          await api.delete({ service: LEGACY_KEYCHAIN_SERVICE, name }).catch(() => {});
        },
        (s) => s.delete(name),
      ),
  };
}

/** The backend for this server: fake (the flag), the OS keychain under Bun, else session (Node: `bun run dev`, A15). */
export function selectStore(env: Record<string, string | undefined> = process.env, bun: { secrets?: BunSecretsApi } | undefined = (globalThis as { Bun?: { secrets?: BunSecretsApi } }).Bun, owner?: KeychainOwner): SecretStore {
  if (fakeKeychainOn(env)) return memoryStore("fake");
  if (bun?.secrets) return osStore(bun.secrets, owner);
  return memoryStore("session");
}

/** Why a value can't be saved, or undefined (1–4,096 characters, no control characters: no header injection). `noun`: "token" for a basic secret. */
export function secretValueError(v: unknown, noun = "key"): string | undefined {
  if (typeof v !== "string" || !v.length) return `Paste the ${noun} first.`;
  if (v.length > SECRET_MAX) return "That's longer than 4,096 characters.";
  if (hasControlChar(v)) return `The ${noun} can't contain line breaks or control characters.`;
  return undefined;
}

type Binding = { hosts: string[]; header: string; format: string; slot?: string; scheme?: string };
/** What an index entry records for a declaration (and, for a slot secret, the host the user typed). */
const bindingOf = (d: PluginSecretDecl, host?: string): Binding => ({
  hosts: d.userHost ? (host ? [host] : []) : [...(d.hosts ?? [])].sort(),
  header: d.header,
  format: d.scheme ?? d.format ?? "{secret}",
  ...(d.userHost ? { slot: d.userHost } : {}),
  ...(d.scheme ? { scheme: d.scheme } : {}),
});
type SlotManifest = Pick<PluginManifest, "network"> | undefined;
/**
 * The one validity rule (Jira A5): the entry equals the declaration as it is now (header, format or
 * scheme, slot; absent fields equal absent ones, A7) and, for a slot secret, holds exactly one host
 * that still fits the slot as declared now. Returns the saved host ("" for a hosts secret), else undefined.
 */
function validBinding(a: Binding | undefined, d: PluginSecretDecl, m: SlotManifest): string | undefined {
  if (!a || typeof a !== "object" || !Array.isArray(a.hosts)) return undefined;
  const want = bindingOf(d);
  if (a.header !== want.header || a.format !== want.format || a.slot !== want.slot || a.scheme !== want.scheme) return undefined;
  if (d.userHost) return a.hosts.length === 1 && fitsSlot(a.hosts[0], slotOf(m, d)) ? a.hosts[0] : undefined;
  return a.hosts.length === want.hosts.length && a.hosts.every((h, i) => h === want.hosts[i]) ? "" : undefined;
}

/** The secrets of every plugin: the store, the index of what each was saved for, a value cache. */
export class PluginSecrets {
  private cache = new Map<string, string | null>();
  /** Bumped by set / forget (before and after the store call): a read that saw another generation doesn't cache (code review S2). */
  private gen = new Map<string, number>();
  private bump(name: string) {
    this.gen.set(name, (this.gen.get(name) ?? 0) + 1);
  }
  /** set / forget of one name run one after another, so the keychain's value and the index's host always come from the same save (impl review S1). */
  private chain = new Map<string, Promise<unknown>>();
  private serial<T>(name: string, run: () => Promise<T>): Promise<T> {
    const prev = this.chain.get(name) ?? Promise.resolve();
    const next = prev.then(run, run);
    const tail = next.catch(() => {});
    this.chain.set(name, tail);
    void tail.then(() => {
      if (this.chain.get(name) === tail) this.chain.delete(name);
    });
    return next;
  }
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
  /** (protected: a test fails it to prove the save order, A5) */
  protected writeIndex(ix: Record<string, Binding>) {
    const tmp = `${this.indexFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(ix, null, 1), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.indexFile);
  }
  private async read(name: string): Promise<string | null> {
    if (this.cache.has(name)) return this.cache.get(name)!;
    const g = this.gen.get(name) ?? 0;
    const v = await this.store.get(name);
    // a save or forget ran while the keychain answered: this value may be the old one, so it is
    // neither cached nor returned (the old token must never go to the new site); read again
    if ((this.gen.get(name) ?? 0) !== g) return this.read(name);
    this.cache.set(name, v);
    return v;
  }
  /** The value for a plugin's declared secret, only if it was saved for this very declaration (A2, Jira A5). `m`: the manifest as now (its slots). */
  async valueFor(plugin: string, decl: PluginSecretDecl, m?: SlotManifest): Promise<string | null> {
    const name = `${plugin}/${decl.id}`;
    if (validBinding(this.readIndex()[name], decl, m) === undefined) return null;
    return this.read(name);
  }
  /**
   * valueFor for a request already checked against `checkedHost` (the slot's saved host it was routed
   * by, undefined for a fixed-host secret): if a save moved the slot to another host while the keychain
   * answered, null (not set), so the new pair never goes to the old site either (code review S2).
   */
  async valueForRequest(plugin: string, decl: PluginSecretDecl, m: SlotManifest | undefined, checkedHost: string | undefined): Promise<string | null> {
    const v = await this.valueFor(plugin, decl, m);
    if (!decl.userHost) return v;
    return m && this.savedHost(plugin, decl, m) === (checkedHost ?? null) ? v : null;
  }
  /** A slot secret's saved host, if its binding is valid now (the only source for /fetch, /secrets, links: A5), else null. */
  savedHost(plugin: string, decl: PluginSecretDecl, m: SlotManifest): string | null {
    if (!decl.userHost) return null;
    return validBinding(this.readIndex()[`${plugin}/${decl.id}`], decl, m) || null;
  }
  /** Every slot secret's saved host, by secret id. */
  savedHosts(plugin: string, m: Pick<PluginManifest, "network" | "secrets"> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const d of m?.secrets ?? []) {
      const h = this.savedHost(plugin, d, m);
      if (h) out[d.id] = h;
    }
    return out;
  }
  async status(plugin: string, decls: readonly PluginSecretDecl[], m?: SlotManifest): Promise<{ name: string; set: boolean; host?: string; username?: string }[]> {
    const out: { name: string; set: boolean; host?: string; username?: string }[] = [];
    for (const d of decls) {
      const v = await this.valueFor(plugin, d, m);
      const host = v !== null ? this.savedHost(plugin, d, m) : null;
      const at = d.scheme === "basic" && v !== null ? v.indexOf(":") : -1;
      out.push({ name: d.id, set: v !== null && (d.scheme !== "basic" || at > 0), ...(host ? { host } : {}), ...(at > 0 ? { username: v!.slice(0, at) } : {}) });
    }
    return out;
  }
  /**
   * Saves a value (with the host the user typed for a slot secret and the user name for a basic one).
   * Order (Jira A5): the index entry goes first, then the keychain, then the new entry, so a failure at
   * any step leaves "not set", never a new token under an old host.
   */
  set(plugin: string, decl: PluginSecretDecl, value: string, extra: { host?: string; username?: string } = {}): Promise<void> {
    const name = `${plugin}/${decl.id}`;
    return this.serial(name, () => this.setNow(name, decl, value, extra));
  }
  private async setNow(name: string, decl: PluginSecretDecl, value: string, extra: { host?: string; username?: string }): Promise<void> {
    this.bump(name);
    this.cache.delete(name);
    const ix = this.readIndex();
    if (name in ix) {
      delete ix[name];
      this.writeIndex(ix);
    }
    const stored = decl.scheme === "basic" ? `${extra.username ?? ""}:${value}` : value;
    try {
      await this.store.set(name, stored);
      this.writeIndex({ ...this.readIndex(), [name]: bindingOf(decl, extra.host) });
      this.cache.set(name, stored);
    } finally {
      this.bump(name);
    }
  }
  forget(plugin: string, secret: string): Promise<void> {
    const name = `${plugin}/${secret}`;
    return this.serial(name, () => this.forgetNow(name));
  }
  private async forgetNow(name: string): Promise<void> {
    this.bump(name);
    this.cache.delete(name);
    // the keychain first: a delete that fails is an error the user sees (the key stays saved), never
    // an entry left behind under a "Not set" line (impl review N3)
    try {
      await this.store.delete(name);
    } finally {
      this.bump(name);
    }
    const ix = this.readIndex();
    if (name in ix) {
      delete ix[name];
      this.writeIndex(ix);
    }
  }
  /** Every saved value that can be read without macOS asking: read this session, or `own` (the running build's items). For an update's hand-over only. */
  async readable(own: (name: string) => boolean): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const name of Object.keys(this.readIndex())) {
      const v = this.cache.has(name) || own(name) ? await this.read(name).catch(() => null) : null;
      if (v !== null) out[name] = v;
    }
    return out;
  }
  /** Removing a plugin forgets every secret it saved. */
  async forgetAll(plugin: string): Promise<void> {
    for (const name of Object.keys(this.readIndex())) if (name.startsWith(`${plugin}/`)) await this.forget(plugin, name.slice(plugin.length + 1));
  }
}
