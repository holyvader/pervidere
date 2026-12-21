import type { GraphNode } from "@rae/schema";
import { ActionIconButton, BoundaryChip, ContextMenu, Box, Button, Code, CodeChip, CodeToken, Flex, HStack, KindChip, KindTile, Panel, PanelBar, PanelHeader, Stack, TagChip, Text, textPx, Wrap } from "@rae/design-system";
import { IconArrowDown, IconArrowUp, IconClose, IconCopy, IconDetailsClose, IconFocus, IconInvokes, IconPlus, IconRenderedBy, IconRenders, IconRouteChain } from "@rae/design-system/icons";
import { type ReactNode, useMemo, useState } from "react";
import { childEdges, downKinds, INVOKES, parentEdges } from "../graph/relations.ts";
import { CHANGE_WORD } from "../lib/diff.ts";
import { KIND_META, fileNote, routeCaption } from "../lib/kinds.tsx";
import { SIDEBAR_WIDTH, useExplorer, useRelationFilter, diagramOpen } from "../store.ts";
import { isFolder } from "../graph/drawn.ts";
import { SidebarTabs } from "./SidebarTabs.tsx";
import "./details/details.css";
import { DetailsStrip } from "./DetailsStrip.tsx";
import { FolderDetails } from "./FolderDetails.tsx";
import { EmptyDetails } from "./details/EmptyDetails.tsx";
import { routeOf } from "../graph/drawn.ts";
import { RenderTree } from "./RenderTree.tsx";
import { countElements } from "../lib/renderTree.ts";
import { TypeText } from "./TypeText.tsx";
import { Section } from "./Section.tsx";
import { CodeRow, Params } from "./details/CodeRows.tsx";
import { ComponentProps, Generics, PropRows, Signature } from "./details/Signature.tsx";
import { ownProps } from "../lib/props.ts";
import { CacheView, MiddlewareView, RouteInfoView } from "./details/Route.tsx";
import { NodeChip, RelationList } from "./details/Relations.tsx";
import { DiffLines, DiffView } from "./details/Diff.tsx";
import { NodeActionBar } from "./details/NodeActionBar.tsx";
import { DetailsViewActions } from "./details/DetailsViewActions.tsx";
import { boundaryOf } from "../lib/boundary.ts";
import { DECLARES_SECTION } from "../lib/features.ts";
import { displayName, indexFolderOf } from "../lib/displayName.ts";
import { contextsProvided, contextsRead, contextUses } from "../lib/contexts.ts";
import { openElementMenu } from "./menus/elementMenuHost.ts";
import { copySubmenu } from "./menus/elementMenu.tsx";
import { LiveValuesSection } from "./debug/LiveValues.tsx";
import { pathCopySubmenu, revealEntries } from "./menus/fileMenu.tsx";
import { openMenu } from "./menus/menuHost.ts";
import { isEditable, selectedTextAt, selectionGroup } from "./menus/textMenu.tsx";
import { elementMenu, groups } from "./menus/elementMenu.tsx";
import { BaseDetailsSection, BaseHeaderChip } from "./compare/BaseCompare.tsx";
import { DetailsCoverage } from "./coverage/DetailsCoverage.tsx";
import { keyHint } from "../lib/keymap.ts";

/**
 * Details of the selected element. Shares its visual language with the canvas and the node
 * tooltip: the kind's icon tile, code-coloured props/signatures, tinted chips, relation colours.
 */
export function DetailsPanel() {
  const sidebarWidth = useExplorer((s) => s.sidebarWidth);
  const detailsOpen = useExplorer((s) => s.detailsOpen);
  const setSidebarWidth = useExplorer((s) => s.setSidebarWidth);
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  // what the file tree points at, else the diagram's selection
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const onDiagram = useExplorer((s) => !!selectedId && s.graph.elements.some((e) => e.id === selectedId));
  const diagram = useExplorer((s) => diagramOpen(s));
  const multiSelected = useExplorer((s) => !s.inspectedId && s.selection.length > 1);
  const selection = useExplorer((s) => s.selection);
  const filter = useRelationFilter();
  const diffOverlay = useExplorer((s) => s.diffOverlay);
  const [copyAt, setCopyAt] = useState<{ x: number; y: number }>();
  const { select, expand, addNodes, inspect } = useExplorer.getState();
  // closing a file-tree inspection goes back to the diagram's selection (if any)
  const closeDetails = () => (useExplorer.getState().inspectedId ? inspect(undefined) : select(undefined));
  const node = selectedId ? snapshot?.nodes[selectedId] : undefined;

  const relations = useMemo(() => {
    if (!snapshot || !index || !node) return { parents: [], children: [] };
    return {
      parents: parentEdges(snapshot, index, node.id, filter),
      children: childEdges(snapshot, index, node.id, filter),
    };
  }, [snapshot, index, node, filter]);

  if (!snapshot || !index) return null;
  // Several selected on the diagram: their list, no one element's details (a file-tree inspection still shows).
  if (multiSelected) return <EmptyDetails ids={selection} />;
  // Folders aren't scanned nodes: they get their own details (what they contain).
  if (selectedId && isFolder(selectedId)) return <FolderDetails id={selectedId} onDiagram={onDiagram} />;
  // Nothing to show: the panel stays (an IDE's sidebar never closes by itself), saying so.
  if (!node) return <EmptyDetails ids={[]} />;

  const meta = KIND_META[node.kind];
  const Icon = meta.icon;
  // the project's own hooks it calls (React's and libraries' left out), each once with a count
  const customHooks = [
    ...(node.hooksUsed ?? [])
      .filter((h) => h.targetId && snapshot?.nodes[h.targetId]?.kind === "hook" && h.targetId !== node.id)
      .reduce((m, h) => m.set(h.targetId!, (m.get(h.targetId!) ?? 0) + 1), new Map<string, number>()),
  ].map(([id, count]) => ({ id, count }));
  // React's and libraries' hooks: their names once, as a quiet line under the project's own
  const otherHooks = [
    ...new Set(
      (node.hooksUsed ?? [])
        .filter((h) => !(h.targetId && snapshot?.nodes[h.targetId]?.kind === "hook"))
        .map((h) => h.hook.replace(/^React\./, "")),
    ),
  ];
  // React contexts: read (directly or through its hooks), and provided (a component's <X.Provider>)
  const reads = contextsRead(snapshot, node);
  const provides = node.kind === "component" ? contextsProvided(node) : [];
  const contexts = reads.length + provides.length ? contextUses(snapshot) : undefined;
  const change = diffOverlay ? snapshot?.diff?.nodes[node.id] : undefined;
  const kindWord = node.route ? routeCaption(node.route) : (node.kind === "type" && node.typeKind && node.typeKind !== "type" ? node.typeKind : meta.label).toLowerCase();
  const tags = [fileNote(node), node.isAsync ? "async" : undefined].filter((t): t is string => !!t);
  const renders = [...new Set((index.out.get(node.id) ?? []).filter((e) => e.kind === "renders").map((e) => e.to))];
  // Uses / Used by leave out what another section already lists: declarations (Declares, and the
  // "in <file>" chip), renders (Render tree), the project's hooks (Custom hooks), a route's files and its
  // middleware (Route)
  const customHookIds = new Set(customHooks.map((h) => h.id));
  const uses = relations.children.filter(
    (e) => e.kind !== "declares" && e.kind !== "renders" && e.kind !== "routeFile" && !(e.kind === "usesHook" && customHookIds.has(e.to)),
  );
  const usedBy = relations.parents.filter((e) => e.kind !== "declares" && !(e.kind === "runsBefore" && node.route?.next?.middleware?.id === e.from));
  // An exported declaration nothing imports, renders or calls: probably dead code. Unfiltered (the
  // relation filter hides edges, not uses); framework entry points (pages, layouts, routes) aside.
  const unusedExport =
    !!node.exported && !node.role && !node.route && node.kind !== "module" && node.kind !== "external" && !(index.in.get(node.id) ?? []).some((e) => e.kind !== "declares");
  const fnLike = node.kind === "hook" || node.kind === "function" || node.kind === "serverAction";
  const hasProps = !!(node.props?.length || node.signature?.params.length || node.typeParams?.length);
  // what it doesn't have, said once at the end rather than as sections saying "None"
  const nothing = [
    node.kind === "component" && !hasProps && "no props",
    fnLike && node.signature && !node.signature.params.length && "no inputs",
    (node.kind === "component" || fnLike) && !reads.length && !provides.length && "no context",
    (node.kind === "component" || node.kind === "hook") && !customHooks.length && !otherHooks.length && "no hooks",
    // Uses leaves out what the render tree and Hooks list: with those, it's only "nothing else"
    !uses.length && (renders.length || customHooks.length ? "uses nothing else" : "uses nothing"),
    !usedBy.length && !unusedExport && "used by nothing shown",
    snapshot.diff && !change && "not changed in this diff",
  ].filter((t): t is string => !!t);
  const declared = node.kind === "module" ? (index.out.get(node.id) ?? []).filter((e) => e.kind === "declares").map((e) => snapshot.nodes[e.to]).filter((d): d is GraphNode => !!d) : [];

  return (
    <Panel
      // anywhere else in the details (props, hooks, signature…): the element's own menu
      onContextMenu={(e) => !isEditable(e.target) && openMenu(e, () => groups(selectionGroup(selectedTextAt(e.target)), elementMenu(node.id)), displayName(node))}
      resize={{ width: sidebarWidth, onWidthChange: setSidebarWidth, defaultWidth: SIDEBAR_WIDTH }}
      collapse={{
        collapsed: !detailsOpen,
        strip: (
          <DetailsStrip
            name={displayName(node)}
            tile={
              <KindTile kind={node.kind} size={20}>
                <Icon size={17} />
              </KindTile>
            }
          />
        ),
      }}
    >
      <PanelBar label={<SidebarTabs />} sticky>
        <ActionIconButton label={`Minimize the details (${keyHint("detailsToggle")})`} icon={<IconDetailsClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setDetailsOpen(false)} />
        <ActionIconButton label="Close" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={closeDetails} />
      </PanelBar>
      <PanelHeader>
        {/* the name and what it is (kind, boundary, Next.js role, tags) on one row, wrapping when narrow */}
        <Wrap gap="5px" align="center" rowGap="1.5">
          <Flex gap="2" align="center" minW="0" maxW="full" mr="1" onContextMenu={(e) => openElementMenu(e, node.id)}>
            <KindTile kind={node.kind} size={20}>
              <Icon size={20} />
            </KindTile>
            <Text textStyle="panelTitle" truncate title={node.filePath}>
              {displayName(node)}
            </Text>
          </Flex>
          <KindChip kind={node.kind}>{kindWord}</KindChip>
          {indexFolderOf(node) && <TagChip color="fg.muted" mono>index</TagChip>}
          {boundaryOf(node) && <BoundaryChip boundary={boundaryOf(node)!} />}
          {node.role && <KindChip kind="route">{node.role}</KindChip>}
          {tags.map((t) => (
            <CodeChip key={t} fontFamily="body">
              {t}
            </CodeChip>
          ))}
          {node.directives?.map((d) => (
            <TagChip key={d} color="kind.serverAction.solid" mono>
              &apos;{d}&apos;
            </TagChip>
          ))}
          <BaseHeaderChip id={node.id} />
        </Wrap>

        <Flex mt="2.5" align="center" gap="2" minW="0">
          <PathCrumbs path={node.filePath} line={node.loc && node.kind !== "module" ? node.loc.line : undefined} />
          {node.absPath && (
            <ActionIconButton
              label="Copy"
              icon={<IconCopy />}
              size="2xs"
              color="fg.subtle"
              aria-haspopup="menu"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setCopyAt({ x: r.left, y: r.bottom + 2 });
              }}
            />
          )}
          <ContextMenu at={copyAt ?? null} onClose={() => setCopyAt(undefined)} title="Copy" entries={copyAt ? (((m) => (m?.type === "submenu" ? m.entries : []))(copySubmenu([node.id]))) : []} />
        </Flex>

        <DetailsViewActions id={node.id} />

        {change && snapshot.diff && <DiffBanner node={node} change={change} />}

        {node.missing && (
          <Text fontSize="xs" color="fg.muted" bg="bg.subtle" rounded="l2" px="2.5" py="2">
            Not found on disk. Imported as <Code fontSize="2xs">{node.specifier ?? node.filePath}</Code>, but no such file exists: a generated file
            that isn't built yet, or a broken path or alias.
          </Text>
        )}
        {node.moduleId && (
          <Wrap gap="1.5" mt="2.5" align="center">
            <Text fontSize={textPx(11.5)} color="fg.subtle">
              in
            </Text>
            <NodeChip id={node.moduleId} anchor={node.id} />
          </Wrap>
        )}

        {/* the add / center / expand actions are the diagram's: the render stack and tree have none of them */}
        {diagram && (
        <Flex mt="3" gap="1.5" align="center" wrap="wrap">
          {/* picked in the file tree and not drawn yet: adding it comes first */}
          {!onDiagram && (
            <Button size="xs" colorPalette="accent" rounded="l2" onClick={() => addNodes([node.id], { select: node.id, focus: node.id })}>
              <IconPlus size={14} /> Add to diagram
            </Button>
          )}
          {onDiagram && <ActionIconButton label="Center on canvas" icon={<IconFocus />} size="xs" variant="outline" onClick={() => addNodes([node.id], { focus: node.id })} />}
          {!onDiagram && snapshot && routeOf(snapshot, node.id) && (
            <ActionIconButton
              label={`Show the route chain of ${snapshot.nodes[routeOf(snapshot, node.id)!]!.route!.url} (layouts down to the page)`}
              icon={<IconRouteChain />}
              size="xs"
              variant="outline"
              onClick={() => useExplorer.getState().showRouteChain(node.id)}
            />
          )}
          <Box flex="1" />
          {/* drawn: what its node offers (moved here from the node's hover); else the basic expansions */}
          {onDiagram ? (
            <NodeActionBar id={node.id} />
          ) : (
          <HStack gap="0" bg="bg.emphasized" rounded="l2" p="2px">
            <ActionIconButton label={node.kind === "component" ? "Rendered by" : "Show parents"} icon={node.kind === "component" ? <IconRenderedBy /> : <IconArrowUp />} size="2xs" onClick={() => expand(node.id, "parents", false)} />
            {node.kind === "component" ? (
              <>
                <ActionIconButton label="Renders" icon={<IconRenders />} size="2xs" onClick={() => expand(node.id, "children", false, downKinds(node.kind))} />
                {relations.children.some((e) => INVOKES.includes(e.kind)) && (
                  <ActionIconButton label="Invokes" icon={<IconInvokes />} size="2xs" onClick={() => expand(node.id, "children", false, INVOKES)} />
                )}
              </>
            ) : (
              <>
                <ActionIconButton label="Show children" icon={<IconArrowDown />} size="2xs" onClick={() => expand(node.id, "children", false)} />
              </>
            )}
          </HStack>
          )}
        </Flex>
        )}
      </PanelHeader>

      <BaseDetailsSection id={node.id} />
      <DetailsCoverage node={node} />

      {node.next?.cache && (
        <Section title="Cache">
          <CacheView node={node} />
        </Section>
      )}

      {node.next?.middleware && (
        <Section title="Middleware">
          <MiddlewareView node={node} />
        </Section>
      )}

      {node.route && (
        <Section title="Route">
          <RouteInfoView node={node} />
        </Section>
      )}

      {node.kind === "type" && (node.typeParams?.length || node.extends?.length) ? (
        <Section id="Generics" title={node.extends?.length ? (node.typeParams?.length ? "Generics & extends" : "Extends") : "Generics"}>
          <Generics node={node} />
        </Section>
      ) : null}

      {node.kind === "type" && node.typeText && (
        <Section title="Definition">
          <Box bg="syntax.bg" rounded="l2" px="3" py="2.5" fontFamily="mono" fontSize="xs" lineHeight="1.7" borderWidth="1px" borderColor="border.muted" overflowX="auto">
            <TypeText text={node.typeText} owner={node} block />
          </Box>
        </Section>
      )}

      {/* Debug in the live preview: the values of its instance on the page */}
      {node.kind === "component" && <LiveValuesSection key={node.id} node={node} />}

      {/* components: their props (no output: a component always returns an element) */}
      {node.kind === "component" && hasProps ? (
        <Section title="Props" count={ownProps(node.props).length || undefined}>
          <ComponentProps node={node} />
        </Section>
      ) : null}
      {node.kind !== "component" && node.props && node.props.length > 0 && (
        <Section title="Props" count={ownProps(node.props).length || undefined}>
          <PropRows key={node.id} node={node} />
        </Section>
      )}

      {node.signature && node.kind !== "module" && node.kind !== "external" && node.kind !== "component" && (
        <Section title="Signature">
          <Signature node={node} />
        </Section>
      )}

      {customHooks.length + otherHooks.length > 0 && (
        <Section title="Hooks" count={customHooks.length + otherHooks.length}>
          {/* just names: the details (arguments, types) are on the hook itself — click to go there */}
          <Stack gap="1.5">
            {customHooks.length > 0 && (
              <Wrap gap="1.5">
                {customHooks.map(({ id, count }) => (
                  <NodeChip key={id} id={id} anchor={node.id} suffix={count > 1 ? `×${count}` : undefined} />
                ))}
              </Wrap>
            )}
            {otherHooks.length > 0 && (
              <Text fontFamily="mono" fontSize={textPx(11.5)} color="fg.muted">
                {otherHooks.join(" · ")}
              </Text>
            )}
          </Stack>
        </Section>
      )}

      {contexts && (
        <Section title="Context" count={reads.length + provides.length}>
          <Stack gap="1.5">
            {provides.map((name) => (
              <ContextRow key={`p:${name}`} label="Provides" name={name}>
                <ReadBy ids={contexts.get(name)?.readers ?? []} />
              </ContextRow>
            ))}
            {reads.map(({ name, via }) => (
              <ContextRow
                key={`r:${name}`}
                label="Reads"
                name={name}
                below={(contexts.get(name)?.providers ?? [])
                  .filter((p) => p !== node.id)
                  .map((p, i) => (
                    <HStack key={p} gap="1.5">
                      {i === 0 && (
                        <Text as="span" fontSize="xs" color="fg.subtle">
                          from
                        </Text>
                      )}
                      <NodeChip id={p} anchor={node.id} />
                    </HStack>
                  ))}
              >
                {via && (
                  <>
                    <Text as="span" fontSize="xs" color="fg.subtle">
                      via
                    </Text>
                    <NodeChip id={via} anchor={node.id} />
                  </>
                )}
              </ContextRow>
            ))}
          </Stack>
        </Section>
      )}

      {DECLARES_SECTION && declared.length > 0 && (
        <Section title="Declares" count={declared.length}>
          <Wrap gap="1.5">
            {declared.map((d) => (
              <NodeChip key={d.id} id={d.id} anchor={node.id} suffix={d.exported ? undefined : "local"} />
            ))}
          </Wrap>
        </Section>
      )}

      {node.functions && node.functions.length > 0 && (
        <Section title="Functions" count={node.functions.length}>
          <Stack gap="1">
            {node.functions.map((f, i) => (
              <CodeRow key={i} aside={`:${f.loc.line}`}>
                {f.isAsync && <CodeToken kind="keyword">async </CodeToken>}
                <CodeToken kind="name">{f.name}</CodeToken>
                <CodeToken kind="punct">(</CodeToken>
                <Params params={f.params} owner={node} />
                <CodeToken kind="punct">)</CodeToken>
                {f.returnType && (
                  <>
                    <CodeToken kind="punct">: </CodeToken>
                    <TypeText text={f.returnType} owner={node} />
                  </>
                )}
              </CodeRow>
            ))}
          </Stack>
        </Section>
      )}

      {node.renderTree && node.renderTree.length > 0 && (
        <Section title="Render tree" count={countElements(node.renderTree)}>
          <RenderTree nodes={node.renderTree} file={node.filePath} />
        </Section>
      )}

      {uses.length > 0 && (
        <Section title="Uses" count={uses.length} defaultOpen={uses.length <= 30}>
          <RelationList edges={uses} side="to" />
        </Section>
      )}
      {usedBy.length > 0 && (
        <Section title="Used by" count={usedBy.length}>
          <RelationList key={node.id} edges={usedBy} side="from" limit={USED_BY_LIMIT} />
        </Section>
      )}

      {(unusedExport || nothing.length > 0) && (
        <Stack gap="2" px="4" py="3" borderTopWidth="1px" borderColor="border.muted">
          {unusedExport && (
            <Text fontSize="xs" color="diff.changed.fg" bg="diff.changed.subtle" rounded="l2" px="2.5" py="2">
              Not used anywhere: exported, but nothing imports, renders or calls it.
            </Text>
          )}
          {nothing.length > 0 && (
            <Text fontSize="xs" color="fg.muted">
              {nothing.join(" · ").replace(/^./, (c) => c.toUpperCase())}
            </Text>
          )}
        </Stack>
      )}

    </Panel>
  );
}

/** "Used by" shows this many entries until expanded. */
const USED_BY_LIMIT = 5;

/** The diff, said where the element is named: what happened to it and how many lines, the details under it. */
function DiffBanner({ node, change }: { node: GraphNode; change: "added" | "removed" | "changed" }) {
  return (
    <Stack gap="2" mt="2.5" px="2.5" py="2" rounded="l2" bg={`diff.${change}.subtle`}>
      <Flex align="center" gap="2">
        <Text fontSize="xs" fontWeight="semibold" color={`diff.${change}.fg`}>
          {CHANGE_WORD[change]}
        </Text>
        <Box flex="1" />
        <DiffLines key={node.id} node={node} />
      </Flex>
      <DiffView key={node.id} node={node} change={change} />
    </Stack>
  );
}

/** One context it provides or reads: "Provides" / "Reads", its name, then where it comes from or goes. */
function ContextRow({ label, name, children, below }: { label: string; name: string; children?: ReactNode; below?: ReactNode[] }) {
  return (
    <Flex gap="1.5" align="flex-start">
      <Text as="span" fontSize="xs" color="fg.muted" w="56px" flexShrink={0} lineHeight="20px">
        {label}
      </Text>
      <Stack gap="1" minW="0">
        <Flex gap="1.5" align="center" wrap="wrap">
          <CodeChip>{name}</CodeChip>
          {children}
        </Flex>
        {below?.length ? (
          <Flex gap="1.5" align="center" wrap="wrap">
            {below}
          </Flex>
        ) : null}
      </Stack>
    </Flex>
  );
}

/** "read by N": how many declarations read a context it provides (hover: which). */
function ReadBy({ ids }: { ids: string[] }) {
  const snapshot = useExplorer((s) => s.snapshot);
  if (!ids.length) return null;
  const names = ids.map((id) => (snapshot?.nodes[id] ? displayName(snapshot.nodes[id]) : id));
  return (
    <Text as="span" fontSize="xs" color="fg.subtle" title={names.join(", ")}>
      · read by {ids.length}
    </Text>
  );
}

/** The path as a breadcrumb (folders › file:line): a folder shows its own details. */
function PathCrumbs({ path, line }: { path: string; line?: number }) {
  const parts = path.split("/");
  return (
    <nav className="rae-dcrumbs" aria-label="Path" title={path}>
      {parts.map((p, i) => {
        const last = i === parts.length - 1;
        return (
          <span key={i} className="rae-dcrumbs__item">
            {i > 0 && <span className="rae-dcrumbs__sep">›</span>}
            {last ? (
              <span className="rae-dcrumbs__file" onContextMenu={(e) => openMenu(e, [pathCopySubmenu(path, { line }), ...revealEntries(path)], p)}>
                {p}
                {line !== undefined && <span className="rae-dcrumbs__line">:{line}</span>}
              </span>
            ) : (
              <button type="button" className="rae-dcrumbs__seg" onContextMenu={(e) => openElementMenu(e, `dir:${parts.slice(0, i + 1).join("/")}`)} title={`${parts.slice(0, i + 1).join("/")}: its details`} onClick={() => (useExplorer.getState().select(undefined), useExplorer.getState().inspect(`dir:${parts.slice(0, i + 1).join("/")}`))}>
                {p}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}
