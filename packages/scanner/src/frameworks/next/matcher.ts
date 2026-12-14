
/**
 * A middleware matcher (path-to-regexp, as Next reads it) as a RegExp: `:p` one segment, `:p?`
 * optional, `:p*` zero or more segments, `:p+` one or more; `(…)` groups are raw regex
 * (`/((?!api|_next).*)`). A trailing slash is allowed. Undefined if it can't be read.
 */
export function matcherRegex(source: string): RegExp | undefined {
  let re = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === "(") {
      let depth = 0;
      let j = i;
      for (; j < source.length; j++) {
        if (source[j] === "\\") j++;
        else if (source[j] === "(") depth++;
        else if (source[j] === ")" && --depth === 0) break;
      }
      re += source.slice(i, j + 1);
      i = j;
      const next = source[i + 1];
      if (next && "?*+".includes(next)) re += source[++i];
    } else if (c === ":") {
      const name = /^[A-Za-z_]\w*/.exec(source.slice(i + 1))?.[0] ?? "";
      i += name.length;
      const mod = source[i + 1];
      // "/:p*" and "/:p?" make the slash before them optional too
      const slash = re.endsWith("\\/");
      if (mod === "*" || mod === "?") {
        if (slash) re = re.slice(0, -2);
        re += mod === "*" ? "(?:\\/[^/]+)*" : "(?:\\/[^/]+)?";
        i++;
      } else if (mod === "+") {
        if (slash) re = re.slice(0, -2);
        re += "(?:\\/[^/]+)+";
        i++;
      } else re += "[^/]+";
    } else re += /[.*+?^${}|[\]\\/]/.test(c) ? `\\${c}` : c;
  }
  try {
    return new RegExp(`^${re}\\/?$`);
  } catch {
    return undefined;
  }
}

/** URLs that land on a route, for testing matchers: dynamic segments filled, optional catch-alls both empty and filled. */
export function samplePaths(segs: string[]): string[] {
  const fill = (optional: "empty" | "filled") =>
    "/" +
    segs
      .flatMap((s) => (s.startsWith("[[...") ? (optional === "empty" ? [] : ["sample"]) : [s.startsWith("[") ? "sample" : s]))
      .join("/");
  return [...new Set([fill("empty"), fill("filled")])];
}
