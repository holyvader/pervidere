import type { PreviewLogin } from "@pervidere/schema";
import { useEffect, useState } from "react";

/*
 * Saved logins of the live preview (scanner/src/previewLogins.ts): listed per dev address, filled into
 * the page on a click. The password goes one way: typed in the dialog, to the keychain, then from the
 * server to the page itself for a one-time ticket. The viewer never gets it back.
 */

/** What a fill did (the page's answer); undefined: the page didn't answer. */
export type Filled = { username: boolean; password: boolean; error?: string } | undefined;
export type LoginsBackend = "os" | "session" | "fake";
export interface Logins {
  logins: PreviewLogin[];
  backend: LoginsBackend;
}

async function ask<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/preview-logins", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const r = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(r.error ?? `The server answered ${res.status}`);
  return r;
}

export const saveLogin = (origin: string, root: string, l: { id?: string; username: string; password: string }) => ask<Logins>({ op: "save", origin, root, ...l });
export const deleteLogin = (id: string, root: string, origin: string) => ask<object>({ op: "delete", id, root, origin });
/** `proxy`: the origin the page is shown from. The keychain is read here, so macOS may ask first. */
export const loginTicket = (id: string, proxy: string) => ask<{ ticket: string }>({ op: "ticket", id, proxy }).then((r) => r.ticket);

/** The logins of a dev address (this project's first), and a way to read them again. */
export function useLogins(origin: string, root: string): Logins & { refresh: () => void } {
  const [got, setGot] = useState<Logins & { key: string }>();
  const [n, setN] = useState(0);
  const key = `${origin}|${root}`;
  useEffect(() => {
    if (!origin) return;
    let live = true;
    ask<Logins>({ op: "list", origin, root }).then(
      (r) => live && setGot({ ...r, key }),
      () => {}, // no logins to offer; saving one says what's wrong
    );
    return () => {
      live = false;
    };
  }, [origin, root, key, n]);
  return { logins: got?.key === key ? got.logins : [], backend: got?.backend ?? "os", refresh: () => setN((x) => x + 1) };
}

/** The one login a click on the key fills: the address's only one, saved in this project. */
export const onlyLogin = (logins: PreviewLogin[]): PreviewLogin | undefined => (logins.length === 1 && !logins[0]!.project ? logins[0] : undefined);

/** What to say after a fill, or undefined when both fields are filled in (the page shows it). */
export function filledNotice(r: Filled): string | undefined {
  if (!r) return "The page didn't answer. A sign-in page on another address than the dev server's can't be filled in.";
  if (r.error) return `Couldn't fill in the login: ${r.error}`;
  if (r.password && r.username) return undefined;
  if (r.password) return "Filled in the password. The page shows no user name field.";
  if (r.username) return "Filled in the user name. Click the key again when the page asks for the password.";
  return "There's no sign-in form on this page.";
}
