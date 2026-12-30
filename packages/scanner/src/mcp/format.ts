import { type AgentEngine, ENGINE_NAME, MCP_KEPT, type McpDef } from "@pervidere/schema";

/*
 * One server, three formats: Claude Code's `mcpServers` entry (.mcp.json, ~/.claude.json), Gemini CLI's
 * (settings.json) and Codex's [mcp_servers.<name>] table. Read into McpDef and written from it; the keys
 * the app doesn't know stay as they are (`changesFor` gives only what changed).
 */

export type Raw = Record<string, unknown>;
export const isRecord = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): Record<string, string> | undefined => {
  if (!isRecord(v)) return undefined;
  const e = Object.entries(v).filter((x): x is [string, string] => typeof x[1] === "string" || typeof x[1] === "number" || typeof x[1] === "boolean").map(([k, x]) => [k, String(x)] as const);
  return e.length ? Object.fromEntries(e) : undefined;
};
const list = (v: unknown): string[] | undefined => (Array.isArray(v) && v.length ? v.map(String) : undefined);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** A server the app can't show as one of its two kinds. */
export class Unsupported extends Error {}

const VAR = /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g;
/** `${NAME}` as `$NAME`, how the app writes a variable. */
const plain = (v: string) => v.replace(VAR, (_, a: string, b: string) => `$${a ?? b}`);
/** Only the braces' form: Claude Code reads no other. */
const plainClaude = (v: string) => v.replace(/\$\{([A-Za-z_]\w*)\}/g, "$$$1");
const braced = (v: string) => v.replace(VAR, (_, a: string, b: string) => `\${${a ?? b}}`);
const has = (v: string) => new RegExp(VAR.source).test(v);
const mapped = (o: Record<string, string> | undefined, f: (v: string) => string) => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));
const clean = (d: McpDef): McpDef => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) as unknown as McpDef;

const MANAGED: Record<AgentEngine, readonly string[]> = {
  claude: ["type", "url", "headers", "command", "args", "env"],
  gemini: ["type", "url", "httpUrl", "headers", "command", "args", "env"],
  codex: ["url", "http_headers", "env_http_headers", "bearer_token_env_var", "command", "args", "env", "env_vars"],
};
export const extraKeys = (e: AgentEngine, raw: Raw) => Object.keys(raw).filter((k) => !MANAGED[e].includes(k) && k !== "enabled");

/** What an assistant's entry says. Throws Unsupported. */
export function readDef(e: AgentEngine, raw: Raw): McpDef {
  if (e === "codex") {
    if (str(raw.url) !== undefined) {
      const token = str(raw.bearer_token_env_var);
      const headers = { ...strings(raw.http_headers), ...mapped(strings(raw.env_http_headers), (v) => `$${v}`), ...(token ? { Authorization: `Bearer $${token}` } : {}) };
      return clean({ type: "http", url: str(raw.url), headers: Object.keys(headers).length ? headers : undefined });
    }
    if (str(raw.command) === undefined) throw new Unsupported("It has no address and no command");
    const passed = Array.isArray(raw.env_vars) ? raw.env_vars.map((v) => (typeof v === "string" ? v : isRecord(v) ? str(v.name) : undefined)).filter((v): v is string => !!v) : [];
    const env = { ...Object.fromEntries(passed.map((n) => [n, `$${n}`])), ...strings(raw.env) };
    return clean({ type: "command", command: str(raw.command), args: list(raw.args), env: Object.keys(env).length ? env : undefined });
  }
  const show = e === "claude" ? plainClaude : plain;
  const url = (e === "gemini" ? str(raw.httpUrl) : undefined) ?? str(raw.url);
  if (url !== undefined && str(raw.command) === undefined) {
    if (raw.type !== undefined && !["http", "streamable-http", "sse"].includes(raw.type as string)) throw new Unsupported(`Its type is ${String(raw.type)}`);
    return clean({ type: raw.type === "sse" ? "sse" : "http", url: show(url), headers: mapped(strings(raw.headers), show) });
  }
  if (str(raw.command) === undefined) throw new Unsupported("It has no address and no command");
  return clean({ type: "command", command: show(str(raw.command)!), args: list(raw.args)?.map(show), env: mapped(strings(raw.env), show) });
}

const whole = (v: string) => /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(v.trim());
const varOf = (v: string) => {
  const m = whole(v);
  return m && (m[1] ?? m[2])!;
};

/** An assistant's keys for a server, or a throw saying what it can't hold. */
export function writeDef(e: AgentEngine, d: McpDef): Raw {
  const out: Raw = {};
  if (e === "codex") {
    if (d.type === "sse") throw new Error("Codex can't use a server at an SSE address");
    if (d.type === "http") {
      if (has(d.url ?? "")) throw new Error("Codex can't read a variable in the address: write it out");
      out.url = d.url;
      const fixed: Record<string, string> = {};
      const named: Record<string, string> = {};
      for (const [k, v] of Object.entries(d.headers ?? {})) {
        const bearer = /^Bearer\s+(\S+)$/i.exec(v);
        const token = k.toLowerCase() === "authorization" && bearer ? varOf(bearer[1]!) : undefined;
        const name = varOf(v);
        if (token) out.bearer_token_env_var = token;
        else if (name) named[k] = name;
        else if (has(v)) throw new Error(`Codex can't mix a variable with text in the header ${k}`);
        else fixed[k] = v;
      }
      if (Object.keys(fixed).length) out.http_headers = fixed;
      if (Object.keys(named).length) out.env_http_headers = named;
      return out;
    }
    if ([d.command ?? "", ...(d.args ?? [])].some(has)) throw new Error("Codex can't read a variable in the command: write it out");
    out.command = d.command;
    if (d.args?.length) out.args = d.args;
    const env: Record<string, string> = {};
    const passed: string[] = [];
    for (const [k, v] of Object.entries(d.env ?? {})) {
      const name = varOf(v);
      if (name === k) passed.push(k);
      else if (has(v)) throw new Error(`Codex can pass a variable only under its own name: ${k} = $${k}`);
      else env[k] = v;
    }
    if (Object.keys(env).length) out.env = env;
    if (passed.length) out.env_vars = passed;
    return out;
  }
  const put = e === "claude" ? braced : (v: string) => v;
  if (d.type === "command") {
    if (e === "claude") out.type = "stdio";
    out.command = put(d.command ?? "");
    if (d.args?.length) out.args = d.args.map(put);
    if (d.env && Object.keys(d.env).length) out.env = mapped(d.env, put);
  } else {
    out.type = d.type;
    out.url = put(d.url ?? "");
    if (d.headers && Object.keys(d.headers).length) out.headers = mapped(d.headers, put);
  }
  return out;
}

export const equal = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const ks = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...ks].every((k) => Object.hasOwn(a, k) === Object.hasOwn(b, k) && equal(a[k], b[k]));
  }
  return a === b || (a instanceof Date && b instanceof Date && +a === +b);
};

/** The keys to set (or, `undefined`, take out) so that `raw` says `next`: what it says already is left as written. */
export function changesFor(e: AgentEngine, raw: Raw, next: McpDef): Raw {
  let now: McpDef | undefined;
  try {
    now = readDef(e, raw);
  } catch {
    /* rewritten whole */
  }
  const want = writeDef(e, next);
  const kept = (field: keyof McpDef) => now?.type === next.type && equal(now[field] ?? {}, next[field] ?? {});
  // which part of the server each key says
  const field: Record<string, keyof McpDef> = { url: "url", httpUrl: "url", headers: "headers", http_headers: "headers", env_http_headers: "headers", bearer_token_env_var: "headers", command: "command", args: "args", env: "env", env_vars: "env", type: "type" };
  const out: Raw = {};
  for (const k of MANAGED[e]) {
    if (kept(field[k]!)) continue;
    if (!equal(raw[k], want[k])) out[k] = want[k];
  }
  // Gemini's older key for the same address stays the one used
  if (e === "gemini" && "url" in out && typeof raw.httpUrl === "string" && next.type === "http") {
    out.httpUrl = out.url;
    delete out.url;
    delete out.type;
  }
  return Object.fromEntries(Object.entries(out).filter(([k, v]) => v !== undefined || k in raw));
}

const SAFE = /^(?:(?:Bearer|Basic|Token)\s+)?\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})$/i;
/** A definition as the screen gets it: values that aren't a variable's name are held back (SEC-1). */
export function masked(d: McpDef): McpDef {
  const hide = (o?: Record<string, string>) => mapped(o, (v) => (v === "" || SAFE.test(v) ? v : MCP_KEPT));
  return clean({ ...d, headers: hide(d.headers), env: hide(d.env) });
}
/** What the screen sent back, with the held values put in again: from the file itself, else from another assistant's same server. */
export function unmasked(d: McpDef, from: readonly (McpDef | undefined)[]): McpDef {
  const fill = (o: Record<string, string> | undefined, field: "headers" | "env") =>
    o &&
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => {
        if (v !== MCP_KEPT) return [k, v];
        const old = from.map((f) => f?.[field]?.[k]).find((x) => x !== undefined);
        if (old === undefined) throw new Error(`Write the value of ${k} again: it isn't in the file any more`);
        return [k, old];
      }),
    );
  return clean({ ...d, headers: fill(d.headers, "headers"), env: fill(d.env, "env") });
}

const WORDS: [keyof McpDef, string][] = [["type", "kind"], ["url", "address"], ["command", "command"], ["args", "arguments"], ["headers", "headers"], ["env", "variables"]];
export const differences = (a: McpDef, b: McpDef): string[] => (a.type !== b.type ? ["kind"] : WORDS.filter(([k]) => !equal(a[k] ?? {}, b[k] ?? {})).map(([, w]) => w));

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HEADER = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const ENV = /^[A-Za-z_]\w{0,100}$/;
const oneLine = (v: unknown, max = 4000): v is string => typeof v === "string" && v.length <= max && !/[\r\n\0]/.test(v);
export const newName = (v: unknown): v is string => typeof v === "string" && NAME.test(v);

const sensitive = /(?:auth(?:orization)?|cookie|secret|token|password|passwd|api[-_]?key|private[-_]?key|^key$)/i;

/** Existing literal values may stay in place, never copy them to a new file or destination. */
export function credentialProblem(d: McpDef, old?: McpDef) {
  const hint = "Use an environment variable such as $TOKEN instead of a credential in the file.";
  if (d.url) {
    try {
      const url = new URL(d.url);
      if (url.username || url.password) return hint;
      for (const [k,v] of url.searchParams) if (sensitive.test(k) && !SAFE.test(v)) return hint;
    } catch { if (!has(d.url)) return "Check the server address"; }
  }
  for (const field of ["env","headers"] as const) {
    for (const [key,v] of Object.entries(d[field] ?? {})) {
      if (!v || SAFE.test(v) || v === MCP_KEPT) continue;
      if (old && old[field]?.[key] === v && old.url === d.url && old.command === d.command && equal(old.args,d.args)) continue;
      if (sensitive.test(key) || /^(Bearer|Basic|Token)\s/i.test(v)) return hint;
    }
  }
  const args = d.args ?? [];
  for (let i=0; i<args.length; i++) {
    const [arg, value] = args[i]!.split("=",2);
    if (arg?.startsWith("-") && sensitive.test(arg) && !SAFE.test(value ?? args[i+1] ?? "")) return hint;
  }
}

/** Checks what the screen sent. A string: what's wrong with it. */
export function parseDef(v: unknown): McpDef | string {
  if (!isRecord(v)) return "The server is missing";
  const pairs = (o: unknown, key: RegExp, what: string): Record<string, string> | undefined | string => {
    if (o === undefined) return undefined;
    if (!isRecord(o) || Object.keys(o).length > 50) return `${what}: names and values`;
    for (const [k, x] of Object.entries(o)) if (!key.test(k) || k === "__proto__" || !oneLine(x)) return `${what}: ${key.test(k) ? `${k} needs a value on one line` : `“${k}” can't be a name`}`;
    return Object.keys(o).length ? (o as Record<string, string>) : undefined;
  };
  if (v.type === "http" || v.type === "sse") {
    if (!oneLine(v.url)) return "The address is missing";
    try {
      const u = new URL(v.url.replace(VAR, "x"));
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    } catch {
      return "The address must start with https:// or http://";
    }
    const headers = pairs(v.headers, HEADER, "Headers");
    return typeof headers === "string" ? headers : clean({ type: v.type, url: v.url, headers });
  }
  if (v.type !== "command") return `${ENGINE_NAME.claude}, Codex and Gemini use an address or a command`;
  if (!oneLine(v.command) || !v.command.trim()) return "The command is missing";
  if (v.args !== undefined && (!Array.isArray(v.args) || v.args.length > 200 || !v.args.every((a) => oneLine(a)))) return "Each argument has to be text on one line. Put every argument on its own line and take out line breaks inside one.";
  const env = pairs(v.env, ENV, "Variables");
  return typeof env === "string" ? env : clean({ type: "command", command: v.command, args: (v.args as string[] | undefined)?.length ? (v.args as string[]) : undefined, env });
}
