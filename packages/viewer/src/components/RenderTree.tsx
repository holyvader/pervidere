import type { JsxNode } from "@pervidere/schema";
import { Box, CodeToken, Flex, TagChip, Text, dur } from "@pervidere/design-system";
import { IconChevronDown, IconChevronRight } from "@pervidere/design-system/icons";
import { useState } from "react";
import { CONDITION_LABEL, formatCondition } from "../lib/conditions.ts";
import { useExplorer, diagramOpen } from "../store.ts";
import { openLinked } from "../lib/follow.ts";
import { countElements } from "../lib/renderTree.ts";
import { SourceCode } from "./Code.tsx";
import { openMenu } from "../lib/menuHost.ts";
import { elementMenu } from "./menus/elementMenu.tsx";
import type { MenuEntry } from "@pervidere/design-system";
import type { CoverageFileData } from "@pervidere/schema/coverage";
import { useFilesCoverage, useLensOn } from "../lib/coverage.ts";
import { jsxNodeCoverage, STATE_WORD } from "../lib/coverageLens.ts";
import { CovChip, CovGlyph } from "./coverage/CovGlyph.tsx";
import { jsxRowCoverageEntries } from "./coverage/coverageMenus.tsx";
import { copyText } from "./menus/menuParts.ts";

/** The lens's facts for the tree (A31): the element's file data while the lens is on. */
type TreeCov = { data: CoverageFileData; staleLines?: readonly number[] } | undefined;

/** Children shown per element before "… N more". */
const MAX_CHILDREN = 40;

/** Condition chip colours: render conditions orange, loops purple, props grey. */
const CONDITION_COLOR: Record<string, string> = { map: "kind.hook.solid", prop: "kind.module.solid", "render-prop": "kind.module.solid" };

/** Levels in a tree: 1 for elements with nothing inside. */
function depthOf(nodes: readonly JsxNode[]): number {
  return nodes.reduce((d, n) => Math.max(d, 1 + depthOf(n.children)), 0);
}

/** Levels open at first: the root elements and what they hold; deeper branches folded, with their size. */
const OPEN_DEPTH = 1;

/**
 * Collapsible JSX render tree including native elements, props and render conditions (code
 * colours). Folded at first below two levels; "Expand all" opens every branch.
 */
export function RenderTree({ nodes, file }: { nodes: JsxNode[]; file?: string }) {
  const [all, setAll] = useState(false);
  // the lens (A31): each element, natives included, is its own site in this file
  const on = useLensOn();
  const fc = useFilesCoverage(file ? [file] : [], on && !!file).get(file ?? "");
  const cov: TreeCov = on && fc ? { data: fc.data, ...(fc.staleLines ? { staleLines: fc.staleLines } : {}) } : undefined;
  // only worth a button when something starts folded
  const deep = depthOf(nodes) > OPEN_DEPTH + 1;
  return (
    <Box>
      {/* remounted on toggle: every branch takes the new default */}
      <Box key={all ? "all" : "some"} className="pv-codefont" fontFamily="mono" fontSize="xs" mx="-2">
        {nodes.map((n, i) => (
          <RenderTreeNode key={i} node={n} depth={0} openDepth={all ? Infinity : OPEN_DEPTH} cov={cov} />
        ))}
      </Box>
      {deep && (
        <Text as="button" mt="1.5" fontSize="xs" color="fg.muted" _hover={{ color: "fg" }} onClick={() => setAll((a) => !a)}>
          {all ? "Collapse" : "Expand all"}
        </Text>
      )}
    </Box>
  );
}

function RenderTreeNode({ node, depth, openDepth, cov }: { node: JsxNode; depth: number; openDepth: number; cov: TreeCov }) {
  const [open, setOpen] = useState(depth < openDepth);
  const [all, setAll] = useState(false);
  const [showProps, setShowProps] = useState(false);
  const snapshot = useExplorer((s) => s.snapshot);
  const onDiagramView = useExplorer((s) => diagramOpen(s));
  const target = node.targetId ? snapshot?.nodes[node.targetId] : undefined;
  const hasChildren = node.children.length > 0;
  const prop = node.conditions.find((c) => c.kind === "prop")?.expr;
  const indent = depth * 14;
  const jc = cov ? jsxNodeCoverage(node, cov.data, cov.staleLines) : undefined;

  return (
    <Box>
      <Flex
        align="center"
        gap="1"
        wrap="wrap"
        pl={`${indent + 8}px`}
        pr="2"
        py="0.5"
        rounded="l1"
        transition={`background ${dur("hover")} ease`}
        _hover={{ bg: "bg.subtle" }}
        className="pv-jsxrow"
        data-cov={jc?.state}
        data-cov-row={jc && jc.state !== "none" ? jc.state : undefined}
        title={jc ? `<${node.tag}>: ${STATE_WORD[jc.state]}${jc.ran !== undefined ? `, ran ${jc.ran}×` : ""}` : undefined}
        onContextMenu={(e) => {
          const own: MenuEntry[] = [
            ...(hasChildren ? [{ type: "item" as const, value: "fold", label: open ? "Collapse" : "Expand", onSelect: () => setOpen((o) => !o) }] : []),
            ...(node.props.length ? [{ type: "item" as const, value: "props", label: showProps ? "Hide props" : "Show props", onSelect: () => setShowProps((s) => !s) }] : []),
            { type: "item", value: "copy-tag", label: "Copy tag", onSelect: () => copyText(`<${node.tag}>`, "the tag") },
            // the lens on (R3): the marked row's coverage entries, as the other lens rows have
            ...(jc && cov ? jsxRowCoverageEntries(cov.data.file, node.loc?.line, node.tag, `${STATE_WORD[jc.state]}${jc.ran !== undefined ? `, ran ${jc.ran}×` : ""}`) : []),
          ];
          if (target && target.kind !== "external") openMenu(e, () => elementMenu(target.id, { own }), node.tag);
          else openMenu(e, own, node.tag);
        }}
      >
        <Box
          as="button"
          w="4"
          color="fg.subtle"
          visibility={hasChildren ? "visible" : "hidden"}
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? "Collapse" : "Expand"}
        >
          {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
        </Box>
        {jc && <CovGlyph state={jc.state} />}
        {/* handed to the element above as a prop: the prop's name first, as in the render tree view */}
        {prop && (
          <Text as="span" fontFamily="mono" fontSize="2xs" color="fg.muted" bg="bg.emphasized" px="1.5" py="0.5" rounded="l1" title={`passed as the prop "${prop}"`}>
            {`{${prop}}`}
          </Text>
        )}
        <Text
          as="button"
          fontWeight={node.native ? "normal" : "semibold"}
          color={target ? `kind.${target.kind}.fg` : node.native ? "syntax.keyword" : "syntax.name"}
          textDecoration={target && target.kind !== "external" ? "underline dotted" : undefined}
          textUnderlineOffset="3px"
          onClick={() => {
            if (target) openLinked(target.id, { anchor: useExplorer.getState().selectedId });
            else setShowProps((s) => !s);
          }}
          title={target ? (onDiagramView ? `Add ${target.name} to the diagram` : `Show ${target.name}`) : "Toggle props"}
        >
          <CodeToken kind="punct">&lt;</CodeToken>
          {node.tag}
          <CodeToken kind="punct">&gt;</CodeToken>
        </Text>
        {node.props.length > 0 && (
          <Text as="button" color="fg.subtle" onClick={() => setShowProps((s) => !s)} ml="1">
            {showProps ? "▾" : "▸"} {node.props.length} prop{node.props.length > 1 ? "s" : ""}
          </Text>
        )}
        {/* when it renders, right after what: the condition reads as part of the row */}
        {node.conditions.filter((c) => c.kind !== "prop").map((c, i) => (
          <TagChip key={i} color={CONDITION_COLOR[c.kind] ?? "kind.serverAction.solid"} mono title={`${c.kind}: ${c.expr}`}>
            <Text as="span" fontWeight="bold">
              {CONDITION_LABEL[c.kind]}
            </Text>
            {formatCondition(c)}
          </TagChip>
        ))}
        {jc?.conds.map((c, i) => <CovChip key={`cov${i}`} state={c.state} text={c.hint === c.chip ? c.chip : `${c.hint.replace(/ in the tests$/, "")} · ${c.chip}`} title={`${c.hint} (${c.chip})`} derived={!!c.derived} />)}
        {hasChildren && !open && (
          <Text as="span" color="fg.subtle" title={`${countElements(node.children)} elements inside`}>
            · {countElements(node.children)}
          </Text>
        )}
        <Text color="fg.subtle" ml="auto">
          :{node.loc.line}
        </Text>
      </Flex>
      {showProps && (
        <Box pl={`${indent + 30}px`} pb="1">
          {node.props.map((p, i) => (
            <Text key={i} wordBreak="break-all" lineHeight="1.6">
              <CodeToken kind="name">{p.name}</CodeToken>
              {!p.isSpread && (
                <>
                  <CodeToken kind="punct">=</CodeToken>
                  <SourceCode text={p.value ?? ""} />
                </>
              )}
            </Text>
          ))}
        </Box>
      )}
      {open && (all ? node.children : node.children.slice(0, MAX_CHILDREN)).map((c, i) => <RenderTreeNode key={i} node={c} depth={depth + 1} openDepth={openDepth} cov={cov} />)}
      {open && !all && node.children.length > MAX_CHILDREN && (
        <Text as="button" pl={`${indent + 32}px`} color="fg.muted" onClick={() => setAll(true)}>
          … {node.children.length - MAX_CHILDREN} more
        </Text>
      )}
    </Box>
  );
}
