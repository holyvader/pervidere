import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Language, type Node, Parser } from "web-tree-sitter";

/*
 * Tree-sitter's grammars for the languages the scanner doesn't read itself (Java, Kotlin, C#): each a
 * WebAssembly file in `packages/scanner/grammars` (MIT, their licences beside them). The desktop app
 * ships the folder as a resource and names it in PERVIDERE_GRAMMARS_DIR, since a compiled server has
 * no folder of its own to read from.
 */

export type Lang = "java" | "kotlin" | "c_sharp";
export type { Node };

export const LANG_OF: Record<string, Lang> = { java: "java", kt: "kotlin", kts: "kotlin", cs: "c_sharp" };

const here = dirname(fileURLToPath(import.meta.url));
/** The folder the grammars are in. */
export const grammarsDir = (): string => process.env.PERVIDERE_GRAMMARS_DIR || join(here, "../../grammars");

/** Tree-sitter's own WebAssembly file: beside the grammars in the app, in its package from source. */
function runtime(): string {
  const shipped = join(grammarsDir(), "web-tree-sitter.wasm");
  if (existsSync(shipped)) return shipped;
  return join(dirname(createRequire(import.meta.url).resolve("web-tree-sitter")), "web-tree-sitter.wasm");
}

let ready: Promise<void> | undefined;
const parsers = new Map<Lang, Promise<Parser | undefined>>();

/** A parser for the language; none when its grammar can't be loaded (said once in the log, never thrown). */
export function parserFor(lang: Lang): Promise<Parser | undefined> {
  let p = parsers.get(lang);
  if (!p) {
    p = (async () => {
      try {
        await (ready ??= Parser.init({ locateFile: () => runtime() }));
        const parser = new Parser();
        parser.setLanguage(await Language.load(join(grammarsDir(), `tree-sitter-${lang}.wasm`)));
        return parser;
      } catch (e) {
        console.warn(`[pervidere] the ${lang} grammar didn't load: ${(e as Error).message}`);
        return undefined;
      }
    })();
    parsers.set(lang, p);
  }
  return p;
}
