import { describe, expect, test } from "bun:test";
import { StringStream } from "@codemirror/language";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assignLanguages, type Grammar, grammarParser, type LanguageInput, pluginLanguages, regexRisk, setPluginLanguages, validateGrammar } from "../src/lib/pluginLanguages.ts";

const fixture = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/plugins/graphql-lang/graphql.grammar.json"), "utf8"));
const g = (states: unknown, extra: object = {}) => validateGrammar({ states, ...extra });
const errs = (states: unknown, extra: object = {}) => g(states, extra).errors.join(" | ");

/** A text tokenised line by line: [text, token] runs (runs of null merged). */
function tokenize(grammar: Grammar, text: string, onSlow?: (why: string) => void, onFirst?: () => void): [string, string | null][] {
  const p = grammarParser("t", grammar, onSlow, onFirst);
  const state = p.startState!(2);
  const out: [string, string | null][] = [];
  for (const line of text.split("\n")) {
    const s = new StringStream(line, 2, 2);
    while (!s.eol()) {
      s.start = s.pos;
      const tok = p.token(s, state) as string | null;
      const piece = line.slice(s.start, s.pos);
      const last = out.at(-1);
      if (last && last[1] === tok && tok === null) last[0] += piece;
      else if (piece) out.push([piece, tok]);
    }
  }
  return out;
}

describe("validateGrammar (F5.6, A10)", () => {
  test("accepts the fixture", () => {
    expect(validateGrammar(fixture).errors).toEqual([]);
  });
  test("refuses an invalid regex, an empty one, one that matches empty, an unknown token, a missing state", () => {
    expect(errs({ start: [{ regex: "(", token: "keyword" }] })).toContain("doesn't compile");
    expect(errs({ start: [{ regex: "", token: "keyword" }] })).toContain("regex is required");
    expect(errs({ start: [{ regex: "a*", token: "keyword" }] })).toContain("matches the empty string");
    expect(errs({ start: [{ regex: "$", token: "keyword" }] })).toContain("matches the empty string");
    expect(errs({ start: [{ regex: "a", token: "bold" }] })).toContain("unknown token");
    expect(errs({ start: [{ regex: "a", token: "keyword", next: "nowhere" }] })).toContain("next names no state");
    expect(errs({ other: [{ regex: "a", token: "keyword" }] })).toContain('A "start" state is required');
  });
  test("caps: 31 states, 301 rules, a 301-character regex", () => {
    const states = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [i ? `s${i}` : "start", [{ regex: "a", token: null }]]));
    expect(errs(states)).toContain("At most 30 states");
    expect(errs({ start: Array.from({ length: 301 }, () => ({ regex: "a", token: null })) })).toContain("At most 300 rules");
    expect(errs({ start: [{ regex: "a".repeat(301), token: null }] })).toContain("longer than 300");
  });
  test("state names: identifiers only, never languageData or __proto__", () => {
    expect(errs({ start: [{ regex: "a" }], languageData: [{ regex: "b" }] })).toContain('"languageData"');
    expect(errs(JSON.parse('{"start":[{"regex":"a"}],"__proto__":[{"regex":"b"}]}'))).toContain('"__proto__"');
  });
  test("a regex must compile alone and wrapped, with i / u only (ignoreCase → i)", () => {
    expect(errs({ start: [{ regex: "a)(b", token: null }] })).toContain("doesn't compile");
    const ci = g({ start: [{ regex: "query", token: "keyword" }] }, { ignoreCase: true }).grammar!;
    expect(ci.states.start![0]!.re.flags).toBe("i");
  });
  test("comments and closeBrackets become language data", () => {
    const r = g({ start: [{ regex: "a" }] }, { comments: { line: "#", block: ["/*", "*/"] }, closeBrackets: ["(", "{"] }).grammar!;
    const p = grammarParser("x", r);
    expect(p.languageData).toEqual({ commentTokens: { line: "#", block: { open: "/*", close: "*/" } }, closeBrackets: { brackets: ["(", "{"] } });
  });
});

describe("ReDoS policy (A11a)", () => {
  test("refuses nested quantifiers, backreferences and lookbehind", () => {
    for (const re of ["(a+)+b", "(\\w*)*", "(a|b+)*", "(.)\\1", "(?<=a)b", "(?<n>a)\\k<n>", "((a)+)*", "(?:a{2,})+"]) expect([re, regexRisk(re)]).not.toEqual([re, undefined]);
  });
  test("accepts ordinary rules (and an optional group)", () => {
    for (const re of ["#.*", "[A-Z]\\w*", "-?\\d+(?:\\.\\d+)?", "(?:query|mutation)\\b", "[^\"\\\\]+", "\\\\.", "[a-z_]\\w*(?=\\s*:)", "(ab)+", "[(+*)]+"]) expect([re, regexRisk(re)]).toEqual([re, undefined]);
  });
  test("refuses a repeated choice whose options overlap, and 3+ repeats over one character (review S1)", () => {
    for (const re of ["(a|a)+b", "\\w*\\w*\\w*\\w*!", "(?:\\\\.|[^\"])*", "(ab|ac)*", "(?:a|)+", "(x(a|ab)(c|bc))*y", "a?a?a?aaa", "\\d+\\.?\\d*\\.?\\d*", "\\w{0,99}\\w{0,99}\\w{0,99}"]) expect([re, regexRisk(re)]).not.toEqual([re, undefined]);
  });
  test("accepts disjoint repeated choices and ordinary token rules (review S1)", () => {
    for (const re of ['"(?:\\\\.|[^"\\\\])*"', "(a|b)+", "-?\\d+\\.?\\d*(?:e[+-]?\\d+)?", "\\w+\\s*=\\s*\\w+", "\\d{4}-\\d{2}", "0x[0-9a-fA-F]+", "/\\*.*?\\*/"]) expect([re, regexRisk(re)]).toEqual([re, undefined]);
  });
  test("what the old check let through really is slow; refused now", () => {
    const t = performance.now();
    new RegExp("^(?:(a|a)+b)").test("a".repeat(24));
    expect(performance.now() - t).toBeGreaterThan(20);
    expect(errs({ start: [{ regex: "(a|a)+b", token: "keyword" }] })).toContain("could be slow");
  });
  test("a grammar with one is refused", () => {
    expect(errs({ start: [{ regex: "(a+)+b", token: "keyword" }] })).toContain("could be slow");
  });
});

describe("the runtime (F5.8, A10, A11)", () => {
  const grammar = validateGrammar(fixture).grammar!;
  test("tokenises the fixture sample", () => {
    expect(tokenize(grammar, '# note\nquery Viewer($id: ID!) {\n  "text"')).toEqual([
      ["# note", "comment"],
      ["query", "keyword"],
      [" ", null],
      ["Viewer", "type"],
      ["(", "punct"],
      ["$id", "variable"],
      [":", "punct"],
      [" ", null],
      ["ID", "type"],
      ["!", "punct"],
      [")", "punct"],
      [" ", null],
      ["{", "punct"],
      ["  ", null],
      ['"', "string"],
      ["text", "string"],
      ['"', "string"],
    ]);
  });
  test("a zero-width rule (a lookahead that switches state) can't loop", () => {
    const g2 = validateGrammar({ states: { start: [{ regex: "(?=a)", token: null, next: "b" }, { regex: "x", token: "keyword" }], b: [{ regex: "(?=a)", token: null, next: "start" }] } });
    // "(?=a)" doesn't match "" so it passes the static check; at runtime it never advances
    expect(g2.errors).toEqual([]);
    expect(() => tokenize(g2.grammar!, "aaax")).not.toThrow();
    expect(tokenize(g2.grammar!, "aaax").map((r) => r[0]).join("")).toBe("aaax");
  });
  test("only the first 2,000 characters of a line are read", () => {
    const runs = tokenize(grammar, `${"query ".repeat(400)}`);
    const read = runs.filter((r) => r[1] === "keyword").length;
    expect(read).toBeLessThanOrEqual(334);
    expect(runs.map((r) => r[0]).join("").length).toBe(2400);
  });
  test("a call that throws skips the line instead of breaking the parse", () => {
    const bad: Grammar = { states: { start: [{ re: { exec: () => { throw new Error("boom"); } } as unknown as RegExp, token: "keyword" }] } };
    expect(tokenize(bad, "abc")).toEqual([["abc", null]]);
  });
  test("the first parse is announced once, before it runs (the boot guard's mark, review S1)", () => {
    const log: string[] = [];
    const g1: Grammar = { states: { start: [{ re: { exec: () => (log.push("exec"), null) } as unknown as RegExp, token: "keyword" }] } };
    tokenize(g1, "ab\ncd", undefined, () => log.push("first"));
    expect(log[0]).toBe("first");
    expect(log.filter((x) => x === "first").length).toBe(1);
  });
  test("a slow call trips the breaker once (A11c)", () => {
    const slowRe = { exec: () => { const t = performance.now(); while (performance.now() - t < 120); return null; } } as unknown as RegExp;
    const slow: Grammar = { states: { start: [{ re: slowRe, token: "keyword" }] } };
    const why: string[] = [];
    tokenize(slow, "ab\ncd", (w) => why.push(w));
    expect(why).toEqual(["too slow"]);
  });
});

describe("extension ownership (F5.7, A13)", () => {
  const lang = (plugin: string, id: string, extensions: string[]): LanguageInput => ({ id, label: id, extensions, grammar: { states: { start: [] } }, plugin: { id: plugin, name: plugin } });
  test("a built-in extension or one an earlier plugin owns is refused with a warning; the first keeps it", () => {
    const r = assignLanguages([lang("a", "graphql", [".graphql", ".gql"]), lang("b", "gql2", [".graphql", ".ts", ".gq"])]);
    expect(r.accepted.map((l) => [l.id, l.extensions])).toEqual([["graphql", [".graphql", ".gql"]], ["gql2", [".gq"]]]);
    expect(r.warnings.map((w) => w.message)).toEqual([".graphql already belongs to graphql", ".ts already belongs to a built-in language"]);
  });
  test("a language id already registered is refused", () => {
    const r = assignLanguages([lang("a", "graphql", [".graphql"]), lang("b", "graphql", [".gq"])]);
    expect(r.accepted.length).toBe(1);
    expect(r.warnings[0]!.plugin).toBe("b");
  });
});

describe("snippets (F6.2)", () => {
  test("the converter: $1, ${2:name}, $0, an escaped \\$, braces, choices, variables, a body as lines", async () => {
    const { convertSnippet } = await import("../src/lib/pluginSnippets.ts");
    expect(convertSnippet("a $1 b")).toBe("a ${1} b");
    expect(convertSnippet("${2:name}")).toBe("${2:name}");
    expect(convertSnippet("end$0")).toBe("end${0}");
    expect(convertSnippet("cost \\$5")).toBe("cost $5");
    expect(convertSnippet("{ x }")).toBe("\\{ x \\}");
    expect(convertSnippet("${1|one,two|}")).toBe("${1:one}");
    expect(convertSnippet("file: $TM_FILENAME ${CLIPBOARD}")).toBe("file:  ");
    expect(convertSnippet(["query ${1:Name} {", "\t${2:field}", "}$0"])).toBe("query ${1:Name} \\{\n\t${2:field}\n\\}${0}");
  });
  test("a file: prefixes, the description or 'snippet · <plugin>', caps", async () => {
    const { parseSnippets } = await import("../src/lib/pluginSnippets.ts");
    const fixture = readFileSync(join(import.meta.dir, "../../fixtures/plugins/graphql-lang/snippets.json"), "utf8");
    expect(parseSnippets(fixture, "GraphQL Language").snippets.map((s) => [s.prefix, s.detail])).toEqual([["query", "A named query"]]);
    const r = parseSnippets(JSON.stringify({ a: { prefix: ["x", "y"], body: "b" }, b: { body: "no prefix" }, c: { prefix: "big", body: "x".repeat(5000) } }), "P");
    expect(r.snippets.map((s) => [s.prefix, s.detail])).toEqual([["x", "snippet · P"], ["y", "snippet · P"]]);
    expect(r.warnings.length).toBe(2);
    expect(parseSnippets("{", "P").warnings).toEqual(["The snippet file isn't JSON"]);
  });
});

describe("the registry (review N2)", () => {
  test("the same grammar text, parsed again, keeps the language (open editors aren't re-parsed)", () => {
    const text = JSON.stringify(fixture);
    const input = (): LanguageInput => ({ id: "graphql", label: "GraphQL", extensions: [".gql"], grammar: validateGrammar(JSON.parse(text)).grammar!, plugin: { id: "graphql-lang", name: "GraphQL" }, source: text });
    setPluginLanguages([input()]);
    const first = pluginLanguages()[0];
    setPluginLanguages([input()]);
    expect(pluginLanguages()[0]).toBe(first!);
    setPluginLanguages([{ ...input(), source: `${text} ` }]);
    expect(pluginLanguages()[0]).not.toBe(first!);
    setPluginLanguages([]);
  });
});
