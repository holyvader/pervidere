import { allThemes, Box, Button, ColorField, Flex, Text, textPx, useAppThemes } from "@pervidere/design-system";
import { useEffect, useRef, useState } from "react";
import { EDITOR_TOKENS, type EditorLanguage, type EditorThemeChoice, type EditorToken, editorThemeFor, resetEditorTokens, setEditorToken, tokenColor, tokenFace, type TokenStyle } from "../../lib/editorThemes.ts";

type Lines = { text: string; cls: string }[][];

/**
 * A few lines of a language in the colours its code will have: the editor's own parser and
 * highlight classes, on an element carrying the language (so its editor theme's variables apply).
 */
export function EditorPreview({ lang, appColours }: { lang: EditorLanguage; /** In the app theme's code colours, whatever the language's editor colours. */ appColours?: boolean }) {
  const [lines, setLines] = useState<Lines>();
  useEffect(() => {
    let live = true;
    void import("../../lib/codePreview.ts").then((m) => live && setLines(m.highlightLines(lang)));
    return () => {
      live = false;
    };
  }, [lang]);
  return (
    <pre className="pv-editor-preview" data-pv-lang={appColours ? undefined : lang} aria-label={`Preview of ${lang} code`}>
      {lines?.map((line, i) => (
        <div key={i} className="pv-editor-preview__line">
          <span className="pv-editor-preview__no">{i + 1}</span>
          <span>
            {line.length ? line.map((r, j) => (r.cls ? <span key={j} className={r.cls}>{r.text}</span> : r.text)) : " "}
          </span>
        </div>
      ))}
    </pre>
  );
}

/**
 * A language's code colours one by one (VS Code's token colour customisations, JetBrains' colour
 * scheme per language): each token's colour, bold and italic over whichever theme the language shows.
 * Folded under the preview until opened; the count says how many it changes.
 */
export function TokenCustomizer({ lang, label, choice }: { lang: EditorLanguage; label: string; choice: EditorThemeChoice }) {
  const [open, setOpen] = useState(false);
  const { custom, active } = useAppThemes();
  const theme = editorThemeFor(lang, choice, allThemes(custom), active) ?? active;
  const own = choice.tokens?.[lang] ?? {};
  const changed = Object.keys(own).length;
  // a colour being dragged: applied once a frame
  const frame = useRef(0);
  const pending = useRef<{ token: EditorToken; patch: TokenStyle }>(undefined);
  const set = (token: EditorToken, patch: TokenStyle) => {
    pending.current = { token, patch };
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const p = pending.current;
      pending.current = undefined;
      if (p) setEditorToken(lang, p.token, p.patch);
    });
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return (
    <Box mx="5" mb="3">
      <Flex align="center" gap="2">
        <Button size="2xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)} px="1.5" color="fg.muted">
          {open ? "▾" : "▸"} Customize colours{changed ? ` (${changed} changed)` : ""}
        </Button>
        {changed > 0 && (
          <Button size="2xs" variant="ghost" color="fg.subtle" onClick={() => resetEditorTokens(lang)}>
            Reset {label}'s colours
          </Button>
        )}
      </Flex>
      {open && (
        <Box mt="1" role="group" aria-label={`${label} token colours`}>
          {EDITOR_TOKENS.map((tk) => {
            const st = own[tk.id] ?? {};
            const face = tokenFace(tk.id);
            const bold = st.bold ?? face.bold;
            const italic = st.italic ?? face.italic;
            const color = st.color ?? tokenColor(theme, tk.id);
            const name = `${label}: ${tk.label}`;
            return (
              <Flex key={tk.id} align="center" gap="3" minH="32px">
                <Text flex="1" minW="0" fontSize={textPx(12)} color={own[tk.id] ? "fg" : "fg.muted"}>
                  {tk.label}
                  {own[tk.id] && (
                    <Text as="span" color="fg.subtle">
                      {" "}
                      · changed
                    </Text>
                  )}
                </Text>
                <Button size="2xs" w="24px" minW="24px" px="0" fontWeight="700" variant={bold ? "solid" : "outline"} aria-pressed={bold} aria-label={`${name}: bold`} title="Bold" onClick={() => setEditorToken(lang, tk.id, { bold: !bold })}>
                  B
                </Button>
                <Button size="2xs" w="24px" minW="24px" px="0" fontStyle="italic" variant={italic ? "solid" : "outline"} aria-pressed={italic} aria-label={`${name}: italic`} title="Italic" onClick={() => setEditorToken(lang, tk.id, { italic: !italic })}>
                  I
                </Button>
                <ColorField label={name} value={color} onValueChange={(hex) => set(tk.id, { color: hex })} />
                <Button size="2xs" w="24px" minW="24px" px="0" variant="ghost" disabled={!own[tk.id]} aria-label={`${name}: back to the theme's`} title="Back to the theme's" onClick={() => setEditorToken(lang, tk.id, undefined)}>
                  ↺
                </Button>
              </Flex>
            );
          })}
        </Box>
      )}
    </Box>
  );
}
