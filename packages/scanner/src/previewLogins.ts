import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { atomicText } from "./projectAccess.ts";
import { join } from "node:path";
import type { PreviewLogin } from "@pervidere/schema";
import type { SecretStore } from "./keychainStore.ts";
import { loginTicket, previews } from "./preview/proxy.ts";

/*
 * Saved logins for the live preview's pages (Bart, 2026-12-23), as neither Bitwarden's extension nor
 * its desktop app can fill anything in there. The password is a keychain item beside the plugins'
 * (`@preview/<id>`: no plugin id starts with @); `<data>/preview-logins.json` (mode 0600) says whose it
 * is and which dev address it was saved for, so listing never reads the keychain.
 * A password never goes to the viewer: filling gives the viewer a one-time ticket, which the page's
 * script redeems at its own proxy, and only a proxy of the address the login was saved for gets one.
 */

const PREFIX = "@preview/";
const MAX = 4096;
interface Entry {
  origin: string;
  /** The project it was saved in: localhost:3000 is many projects' address. */
  root: string;
  username: string;
}
type Answer = { status: number; body: unknown };
const fail = (status: number, error: string): Answer => ({ status, body: { error } });

function originOf(v: unknown): string | undefined {
  try {
    const u = new URL(String(v));
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

export class PreviewLogins {
  private readonly file: string;
  /** Without a keychain the passwords last for this run only, and so do their entries. */
  private session: Record<string, Entry> = {};
  /** Writes run one after another. */
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    readonly store: SecretStore,
    dataDir: string,
  ) {
    this.file = join(dataDir, "preview-logins.json");
  }

  private saved(): Record<string, Entry> {
    try {
      const v = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      return v && typeof v === "object" ? (v as Record<string, Entry>) : {};
    } catch {
      return {};
    }
  }
  private all(): Record<string, Entry> {
    return { ...this.saved(), ...this.session };
  }
  private write(ix: Record<string, Entry>) {
    atomicText(this.file, JSON.stringify(ix, null, 1));
  }
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => {});
    return next;
  }

  /** A login is local to both the project and the upstream origin. */
  list(origin: string, root: string): PreviewLogin[] {
    return Object.entries(this.all())
      .filter(([, e]) => e.origin === origin && e.root === root)
      .map(([id, e]) => ({ id, username: e.username }))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  /** Adds a login, or changes one (`id`; an empty password keeps the saved one, the address never changes). */
  save(e: Entry, password: string, id?: string): Promise<void> {
    return this.serial(async () => {
      const old = id ? this.all()[id] : undefined;
      if (id && (!old || old.origin !== e.origin || old.root !== e.root)) throw new Error("That login isn't saved any more");
      const key = id ?? randomUUID();
      if (password) await this.store.set(PREFIX + key, password);
      const entry = old ? { ...old, username: e.username } : e;
      if (this.store.backend === "os") this.write({ ...this.saved(), [key]: entry });
      else this.session[key] = entry;
    });
  }

  /** The keychain first: a delete that fails leaves the login listed. */
  remove(id: string, root: string, origin: string): Promise<void> {
    return this.serial(async () => {
      const item = this.all()[id];
      if (!item || item.root !== root || item.origin !== origin) return;
      await this.store.delete(PREFIX + id);
      delete this.session[id];
      const ix = this.saved();
      if (id in ix) {
        delete ix[id];
        this.write(ix);
      }
    });
  }

  /** The login, only for the address it was saved for. */
  async valueFor(id: string, origin: string, root: string): Promise<{ username: string; password: string } | null> {
    const e = this.all()[id];
    if (!e || e.origin !== origin || e.root !== root) return null;
    const password = await this.store.get(PREFIX + id);
    return password === null ? null : { username: e.username, password };
  }

  /** The passwords that can be read without macOS asking, by keychain name (an update's hand-over, keychainHandover.ts). */
  async readable(own: (name: string) => boolean): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const id of Object.keys(this.all())) {
      const name = PREFIX + id;
      const v = own(name) ? await this.store.get(name).catch(() => null) : null;
      if (v !== null) out[name] = v;
    }
    return out;
  }
}

/** POST /api/preview-logins `{op}`, the same on both servers. Never answers with a password. */
export async function previewLoginsApi(logins: PreviewLogins, body: unknown): Promise<Answer> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const id = typeof b.id === "string" ? b.id : undefined;
  try {
    if (b.op === "list" || b.op === "save") {
      const origin = originOf(b.origin);
      if (!origin || typeof b.root !== "string") return fail(400, "origin and root are required");
      if (b.op === "save") {
        const username = typeof b.username === "string" ? b.username.trim() : "";
        const password = typeof b.password === "string" ? b.password : "";
        if (!username) return fail(400, "Enter the user name or email first.");
        if (!password && !id) return fail(400, "Enter the password first.");
        if (username.length > MAX || password.length > MAX) return fail(400, "That's longer than 4,096 characters.");
        await logins.save({ origin, root: b.root, username }, password, id);
      }
      return { status: 200, body: { logins: logins.list(origin, b.root), backend: logins.store.backend } };
    }
    if (b.op === "delete" && id) {
      if (typeof b.root !== "string" || !originOf(b.origin)) return fail(400, "origin and root are required");
      await logins.remove(id, b.root, originOf(b.origin)!);
      return { status: 200, body: {} };
    }
    if (b.op === "ticket" && id && typeof b.proxy === "string") {
      const at = previews.get(b.proxy);
      if (!at) return fail(404, "The live preview isn't connected");
      const value = await logins.valueFor(id, new URL(at.upstream).origin, at.root);
      if (!value) return fail(404, "This login can't be read for this address. Edit it and enter the password again.");
      return { status: 200, body: { ticket: loginTicket(b.proxy, value) } };
    }
    return fail(400, "Unknown op");
  } catch (e) {
    return fail(500, `The keychain refused: ${(e as Error).message}`);
  }
}
