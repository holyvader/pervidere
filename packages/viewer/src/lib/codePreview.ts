import { LanguageSupport } from "@codemirror/language";
import { highlightCode } from "@lezer/highlight";
import { highlightClasses, highlightClassesCss, language } from "./codeHighlight.ts";
import { structureMarks } from "./codeStructure.ts";
import type { EditorLanguage } from "./editorThemes.ts";
import { pluginLanguages } from "./pluginLanguages.ts";

/*
 * A few lines of each language, highlighted the editor's way (its parser, its colours), for the
 * settings' previews: lines of [text, class] runs. Loaded on demand with the editor's languages.
 */

export const SAMPLES: Record<"script" | "json" | "css" | "scss" | "less", { file: string; code: string }> = {
  script: {
    file: "Greeting.tsx",
    code: `// Says hello to whoever is signed in
export function Greeting({ user }: Props) {
  const [count, setCount] = useState(0);
  const isAdmin = user.role === "admin" && count > 2;
  return <Button size="sm" onClick={() => setCount(count + 1)}>Hi {user.name}</Button>;
}`,
  },
  json: { file: "package.json", code: `{\n  "name": "my-app",\n  "private": true,\n  "version": 1.2,\n  "scripts": { "dev": "next dev" }\n}` },
  css: { file: "app.css", code: `/* the page's card */\n.card:hover > h2 {\n  color: #3b82f6;\n  margin: 0 auto !important;\n}` },
  scss: { file: "app.scss", code: `// the page's card\n$gap: 8px;\n.card {\n  &:hover { padding: $gap * 2; }\n  @include rounded(4px);\n}` },
  less: { file: "app.less", code: `// the page's card\n@gap: 8px;\n.card {\n  padding: @gap;\n  .rounded(4px);\n}` },
};

/** A sample as lines of runs, each with its `rae-hl-*` class (styled once, by the editor's own rules). */
export function highlightLines(lang: EditorLanguage): { text: string; cls: string }[][] {
  if (!document.getElementById("rae-hl-classes")) {
    const style = document.createElement("style");
    style.id = "rae-hl-classes";
    style.textContent = highlightClassesCss;
    document.head.appendChild(style);
  }
  // a plugin language: its manifest's sample (F5)
  const plugin = pluginLanguages().find((l) => l.id === lang);
  const { file, code } = plugin ? { file: `sample${plugin.extensions[0]}`, code: plugin.sample ?? "" } : (SAMPLES[lang as keyof typeof SAMPLES] ?? { file: "", code: "" });
  const support = language(file);
  const lines: { text: string; cls: string }[][] = [[]];
  if (!(support instanceof LanguageSupport)) return [[{ text: code, cls: "" }]];
  const tree = support.language.parser.parse(code);
  // scripts: definitions, parameters and type parameters marked as the editor marks them
  const marks = /\.[cm]?[jt]sx?$/.test(file) ? structureMarks(tree) : [];
  let pos = 0;
  const push = (text: string, cls: string) => {
    const end = pos + text.length;
    // split the run where a mark starts or ends inside it
    let at = pos;
    for (const m of marks) {
      if (m.to <= at || m.from >= end) continue;
      if (m.from > at) lines[lines.length - 1]!.push({ text: code.slice(at, m.from), cls });
      const stop = Math.min(m.to, end);
      lines[lines.length - 1]!.push({ text: code.slice(Math.max(m.from, at), stop), cls: `${cls} rae-sx-${m.kind}`.trim() });
      at = stop;
    }
    if (at < end) lines[lines.length - 1]!.push({ text: code.slice(at, end), cls });
    pos = end;
  };
  highlightCode(
    code,
    tree,
    highlightClasses,
    push,
    () => {
      pos += 1;
      lines.push([]);
    },
  );
  return lines;
}
