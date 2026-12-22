import type { GraphNode, ParamDef, PropDef } from "@pervidere/schema";
import { Box, Button, CodeToken, Eyebrow, Stack, Text } from "@pervidere/design-system";
import { useState } from "react";
import { otherProps, ownProps } from "../../lib/props.ts";
import { SourceCode } from "../Code.tsx";
import { TypeText } from "../TypeText.tsx";
import { shownReturn, shownType } from "../../lib/typeText.ts";
import { CODE_BOX } from "./codeBox.ts";
import { CodeRow, Params } from "./CodeRows.tsx";
import { useExplorer } from "../../store.ts";
import { namedPropsType, propsTypeDeclaration } from "../../graph/privateProps.ts";

/* The details panel's signature sections: generics, a component's props, the signature line. */

/**
 * Generic type parameters (`T extends Item = Item`, one per row) and, for interfaces, what they
 * extend — named types are links, like everywhere in the details.
 */
export function Generics({ node }: { node: GraphNode }) {
  return (
    <Stack gap="3">
      {node.typeParams?.length ? (
        <Box>
          <Eyebrow>Type parameters</Eyebrow>
          <Stack gap="1.5" mt="1.5">
            {node.typeParams.map((t) => (
              <Box key={t.name} {...CODE_BOX} wordBreak="break-word">
                <CodeToken kind="name">{t.name}</CodeToken>
                {t.constraint && (
                  <>
                    <CodeToken kind="keyword"> extends </CodeToken>
                    <TypeText text={t.constraint} owner={node} />
                  </>
                )}
                {t.default && (
                  <>
                    <CodeToken kind="punct"> = </CodeToken>
                    <TypeText text={t.default} owner={node} />
                  </>
                )}
              </Box>
            ))}
          </Stack>
        </Box>
      ) : null}
      {node.extends?.length ? (
        <Box>
          <Eyebrow>Extends</Eyebrow>
          <Stack gap="1.5" mt="1.5">
            {node.extends.map((x, i) => (
              <Box key={i} {...CODE_BOX} wordBreak="break-word">
                <TypeText text={x} owner={node} />
              </Box>
            ))}
          </Stack>
        </Box>
      ) : null}
    </Stack>
  );
}

/**
 * How the named props type is declared (`interface`, `type`, `enum`), when it's one declaration of
 * the project (`ButtonProps`, `Props<T>`); none for anything else (`A & B`, a library's type).
 */
function useDeclarationKeyword(owner: GraphNode): string | undefined {
  return useExplorer((s) => {
    const target = s.snapshot ? propsTypeDeclaration(s.snapshot, owner) : undefined;
    return target ? (target.typeKind ?? "type") : undefined;
  });
}

/**
 * A component's props: the named type they're declared with (a link to it), then each prop when
 * they're known one by one, else its parameter's type; type parameters first if it's generic.
 */
export function ComponentProps({ node }: { node: GraphNode }) {
  const params = node.signature?.params ?? [];
  const named = node.props?.length ? namedPropsType(params) : undefined;
  const keyword = useDeclarationKeyword(node);
  return (
    <Stack gap="3">
      {node.typeParams?.length ? <Generics node={node} /> : null}
      {named && (
        <Box {...CODE_BOX} wordBreak="break-word">
          {keyword && <CodeToken kind="keyword">{keyword} </CodeToken>}
          <TypeText text={named} owner={node} />
        </Box>
      )}
      {node.props?.length ? (
        <PropRows key={node.id} node={node} />
      ) : params.length ? (
        <ParamRows node={node} params={params} />
      ) : (
        <Text fontSize="sm" color="fg.muted">
          None
        </Text>
      )}
    </Stack>
  );
}

/**
 * A prop list: the project's own props, then "Show N more" for those taken from libraries and
 * TypeScript's lib (a button's DOM attributes…), each source under its name, sorted by name.
 */
export function PropRows({ node }: { node: GraphNode }) {
  const [expanded, setExpanded] = useState(false);
  const props = node.props ?? [];
  const own = ownProps(props);
  const bySource = new Map<string, PropDef[]>();
  // an older snapshot doesn't say where they come from: "a library"
  for (const p of otherProps(props)) bySource.set(p.from ?? "a library", [...(bySource.get(p.from ?? "a library") ?? []), p]);
  const others = [...bySource.values()].reduce((n, l) => n + l.length, 0);
  return (
    <Stack gap="1.5">
      {own.length ? (
        <Stack gap="0.5">
          {own.map((p) => (
            <PropRow key={p.name} p={p} owner={node} />
          ))}
        </Stack>
      ) : (
        <Text fontSize="sm" color="fg.muted">
          None of its own
        </Text>
      )}
      {others > 0 && (
        <Button size="xs" variant="ghost" alignSelf="flex-start" mx="-2" color="fg.muted" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : `Show ${others} more from ${[...bySource.keys()].join(", ")}`}
        </Button>
      )}
      {expanded &&
        [...bySource].map(([source, list]) => (
          <Box key={source} mt="1.5">
            <Eyebrow>
              From {source} · {list.length}
            </Eyebrow>
            <Stack gap="0.5" mt="1">
              {list
                .toSorted((a, b) => a.name.localeCompare(b.name))
                .map((p) => (
                  <PropRow key={p.name} p={p} owner={node} />
                ))}
            </Stack>
          </Box>
        ))}
    </Stack>
  );
}

function PropRow({ p, owner }: { p: PropDef; owner: GraphNode }) {
  return (
    <CodeRow>
      <CodeToken kind="name">{p.name}</CodeToken>
      <CodeToken kind="punct">{p.optional ? "?: " : ": "}</CodeToken>
      <TypeText text={shownType(p) ?? "unknown"} owner={owner} optional={p.optional} />
      {p.default && (
        <>
          <CodeToken kind="punct"> = </CodeToken>
          <SourceCode text={p.default} />
        </>
      )}
    </CodeRow>
  );
}

/** One parameter per row; object types over several lines. */
function ParamRows({ node, params, mt }: { node: GraphNode; params: ParamDef[]; mt?: string }) {
  return (
    <Stack gap="1.5" mt={mt}>
      {params.map((p, i) => (
        <Box key={i} {...CODE_BOX} wordBreak="break-word">
          <CodeToken kind="name">{p.name}</CodeToken>
          {shownType(p) && (
            <>
              <CodeToken kind="punct">{p.optional && !p.default ? "?: " : ": "}</CodeToken>
              <TypeText text={shownType(p)!} owner={node} optional={p.optional} />
            </>
          )}
          {p.default && (
            <>
              <CodeToken kind="punct"> = </CodeToken>
              <SourceCode text={p.default} />
            </>
          )}
        </Box>
      ))}
    </Stack>
  );
}

/** Parameters that read well on one line: short, and no object type written out. */
const INLINE_PARAMS = 48;
function fitsOneLine(params: ParamDef[]): boolean {
  const text = params.map((p) => `${p.name}: ${shownType(p) ?? ""}${p.default ? ` = ${p.default}` : ""}`).join(", ");
  return text.length <= INLINE_PARAMS && !/[{\n]/.test(text);
}

/**
 * The signature on one line, `name(a: A, b?: B) → R` (type parameters first if it's generic);
 * longer parameter lists take a line each, indented, like formatted code.
 */
export function Signature({ node }: { node: GraphNode }) {
  const sig = node.signature!;
  const inline = fitsOneLine(sig.params);
  return (
    <Stack gap="3">
      {node.typeParams?.length ? <Generics node={node} /> : null}
      <Box {...CODE_BOX} wordBreak="break-word">
        {node.isAsync && <CodeToken kind="keyword">async </CodeToken>}
        <CodeToken kind="name">{node.name}</CodeToken>
        <CodeToken kind="punct">(</CodeToken>
        {inline ? (
          <Params params={sig.params} owner={node} />
        ) : (
          sig.params.map((p, i) => (
            <Box key={i} pl="4">
              <Params params={[p]} owner={node} />
              <CodeToken kind="punct">,</CodeToken>
            </Box>
          ))
        )}
        <CodeToken kind="punct">)</CodeToken>
        <CodeToken kind="punct"> → </CodeToken>
        <TypeText text={shownReturn(sig) ?? "unknown"} owner={node} />
      </Box>
    </Stack>
  );
}
