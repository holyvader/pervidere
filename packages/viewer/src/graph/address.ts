import type { ApiCall } from "@pervidere/schema";

/* A request's address as it is shown and matched. On its own: the call tree, the endpoints of a route and the backends all read it. */

/** A URL as a template: a computed part `[…]` → `{…}`, a route-style `:id` → `{id}`; no query. */
export function templateOf(path: string): string {
  return path
    .replace(/\[…\]/g, "{…}")
    .replace(/(^|\/):([A-Za-z_$][\w$]*)/g, "$1{$2}")
    .replace(/[?#].*$/, "");
}

/** A request's whole address: the client's base before the path, unless the path brings its own. */
export function addressOf(call: Pick<ApiCall, "base" | "path" | "via">, written = call.path): string {
  if (call.via === "trpc") return written;
  const path = templateOf(written);
  if (!call.base || /^[a-z][a-z\d+.-]*:\/\//i.test(path) || /^\{(?:[\w$]+\.)*[A-Z_$][A-Z0-9_$]*\}/.test(path)) return path;
  return `${call.base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

/**
 * An address the code doesn't tell: nothing of it is written out, only names that stand for it (`{input}`,
 * `{def.path}`, `{BASE}{path}`, `[…]`). Not a constant alone (`{API_URL}`): that is the server's own address.
 */
export const addressOpen = (address: string) => !/[A-Za-z0-9]/.test(address.replace(/\{[^}]*\}|\[…\]/g, "")) && !/^\{(?:[\w$]+\.)*[A-Z_$][A-Z0-9_$]*\}\/?$/.test(address);
