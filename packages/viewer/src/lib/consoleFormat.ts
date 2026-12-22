import type { LiveValue } from "@pervidere/schema";
import type { CSSProperties } from "react";

/*
 * console.log's format string, as DevTools reads it (Console Standard §2.2.1): `%s` `%d` `%i` `%f`
 * take the next argument as text or a number, `%o` `%O` as a value, `%c` styles the text after it
 * with the next argument's CSS, `%%` is a `%`. The arguments left over follow, a space apart.
 */

export type ConsoleSeg = { text: string; style?: CSSProperties } | { value: LiveValue };

/** A value as text, for `%s` and a string-only join. */
export function liveText(v: LiveValue): string {
  switch (v.t) {
    case "string":
      return v.v;
    case "number":
    case "bigint":
    case "symbol":
    case "date":
      return String(v.v);
    case "boolean":
      return String(v.v);
    case "null":
      return "null";
    case "undefined":
      return "undefined";
    case "function":
      return `ƒ ${v.name}`;
    case "element":
      return `<${v.name} />`;
    case "dom":
      return `<${v.name}>`;
    case "array":
      return `Array(${v.len})`;
    case "object":
      return v.name ?? "Object";
    case "map":
      return `Map(${v.size})`;
    case "set":
      return `Set(${v.size})`;
    default:
      return v.t;
  }
}

/** CSS properties a `%c` may set (DevTools allows a few more; these can't load anything or cover the app). */
const ALLOWED = new Set([
  "color",
  "background",
  "background-color",
  "font-weight",
  "font-style",
  "font-size",
  "font-family",
  "text-decoration",
  "text-transform",
  "letter-spacing",
  "padding",
  "border",
  "border-radius",
  "text-shadow",
]);
/** A `%c` style's biggest font size (DevTools lets a "STOP!" take over the console; here it stays a heading). */
const MAX_FONT_PX = 32;

/** A `%c` argument's CSS as a React style: allowed properties only, nothing that loads (url(), image-set…), sizes capped. */
export function safeConsoleCss(css: string): CSSProperties | undefined {
  const out: Record<string, string> = {};
  for (const decl of css.split(";")) {
    const at = decl.indexOf(":");
    if (at < 0) continue;
    const prop = decl.slice(0, at).trim().toLowerCase();
    let value = decl.slice(at + 1).trim();
    if (!ALLOWED.has(prop) || !value || /url\(|image-set|expression|@import|var\(|\\/i.test(value)) continue;
    if (prop === "font-size") {
      const m = /^(\d+(?:\.\d+)?)(px|em|rem|pt|%)?$/.exec(value);
      if (!m) continue;
      const px = m[2] === "em" || m[2] === "rem" ? Number(m[1]) * 12 : m[2] === "pt" ? Number(m[1]) * 1.33 : m[2] === "%" ? (Number(m[1]) / 100) * 12 : Number(m[1]);
      value = `${Math.min(MAX_FONT_PX, Math.max(8, px))}px`;
    }
    if (prop === "padding") {
      // no layout games: a few px at most
      if (!/^(\d+(?:\.\d+)?(px|em)?\s*){1,4}$/.test(value)) continue;
      value = value.replace(/\d+(?:\.\d+)?(px|em)?/g, (n) => `${Math.min(parseFloat(n) * (n.endsWith("em") ? 12 : 1), 12)}px`);
    }
    out[prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
  }
  return Object.keys(out).length ? (out as CSSProperties) : undefined;
}

/** console.log's arguments as text runs (styled by `%c`) and values, in order. */
export function consoleFormat(args: LiveValue[]): ConsoleSeg[] {
  const out: ConsoleSeg[] = [];
  let rest = args;
  const first = args[0];
  if (first?.t === "string" && first.v.includes("%")) {
    rest = args.slice(1);
    let style: CSSProperties | undefined;
    let buf = "";
    const flush = () => {
      if (buf) out.push(style ? { text: buf, style } : { text: buf });
      buf = "";
    };
    const s = first.v;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      const spec = s[i + 1];
      if (ch !== "%" || spec === undefined) {
        buf += ch;
        continue;
      }
      if (spec === "%") {
        buf += "%";
        i++;
        continue;
      }
      if (!"sdifoOc".includes(spec)) {
        buf += ch;
        continue;
      }
      i++;
      const arg = rest[0];
      if (spec === "c") {
        flush();
        if (arg) rest = rest.slice(1);
        style = arg?.t === "string" ? safeConsoleCss(arg.v) : undefined;
        continue;
      }
      if (!arg) {
        // nothing left to take: printed as written
        buf += `%${spec}`;
        continue;
      }
      rest = rest.slice(1);
      if (spec === "s") buf += liveText(arg);
      else if (spec === "d" || spec === "i") buf += arg.t === "number" && typeof arg.v === "number" ? String(Math.trunc(arg.v)) : arg.t === "string" ? String(parseInt(arg.v, 10)) : "NaN";
      else if (spec === "f") buf += arg.t === "number" ? String(arg.v) : arg.t === "string" ? String(parseFloat(arg.v)) : "NaN";
      else {
        flush();
        out.push({ value: arg });
      }
    }
    flush();
  }
  rest.forEach((a, i) => {
    if (out.length || i > 0) out.push({ text: " " });
    out.push(a.t === "string" ? { text: a.v } : { value: a });
  });
  return out;
}

/** The whole message as text when it has no styled run and no value (then it can be parsed as output). */
export function plainConsoleText(segs: ConsoleSeg[]): string | undefined {
  let s = "";
  for (const x of segs) {
    if (!("text" in x) || x.style) return undefined;
    s += x.text;
  }
  return s;
}
