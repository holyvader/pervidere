import type { GraphNode } from "@pervidere/schema";
import { Box, CodeToken, Eyebrow, Flex, Stack, TagChip, Text, Wrap } from "@pervidere/design-system";
import { useMemo } from "react";
import { duration, renderingLabel } from "../../lib/kinds.tsx";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { plural } from "../../lib/text.ts";
import { copyText, I } from "../menus/menuParts.ts";
import { CODE_BOX } from "./codeBox.ts";
import { NodeChip } from "./Relations.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { elementMenu } from "../menus/elementMenu.tsx";
import { IconCopy } from "@pervidere/design-system/icons";
import { routeEndpoints, summaryLine } from "../../graph/routeEndpoints.ts";
import { isServed } from "../../graph/served.ts";
import { dbSummary, dbUse } from "../../graph/dbUse.ts";
import { routeDatabaseEntries } from "../views/databaseMenu.tsx";
import { showEndpoints } from "../../lib/showEndpoints.ts";
import { routeRequestsEntries } from "../views/endpointsMenu.tsx";

/* The details panel's Next.js sections: a route (URL, params, methods, files), a "use cache" scope, a middleware. */

/** A route: its URL, parameters, HTTP methods and special files (layout first, then page…), each addable. */
const FILE_ORDER = ["layout", "template", "page", "route", "loading", "error", "global-error", "not-found", "default"];
export function RouteInfoView({ node }: { node: GraphNode }) {
  const r = node.route!;
  const files = Object.entries(r.files)
    .filter(([, id]) => !!id)
    .sort(([a], [b]) => FILE_ORDER.indexOf(a) - FILE_ORDER.indexOf(b));
  return (
    <Stack gap="3">
      <Box
        {...CODE_BOX}
        onContextMenu={(e) =>
          openMenu(
            e,
            () =>
              elementMenu(node.id, {
                own: [
                  { type: "item", value: "copy-url", label: "Copy URL", icon: <IconCopy size={I} />, onSelect: () => copyText(r.url, "the URL") },
                  { type: "item", value: "chain", label: "Show route chain on diagram", onSelect: () => useExplorer.getState().showRouteChain(node.id) },
                ],
              }),
            r.url,
          )
        }
      >
        <CodeToken kind="value">{r.url}</CodeToken>
      </Box>
      {(r.params.length > 0 || (r.methods?.length ?? 0) > 0) && (
        <Wrap gap="1.5">
          {r.methods?.map((m) => (
            <TagChip key={m} color="relation.fetches" mono>
              {m}
            </TagChip>
          ))}
          {r.params.map((p) => (
            <TagChip key={p} color="kind.route.solid" mono>
              {p}
            </TagChip>
          ))}
        </Wrap>
      )}
      {r.next?.rendering && (
        <Box>
          <Eyebrow>Rendering</Eyebrow>
          <Flex align="flex-start" gap="2" mt="1.5">
            <TagChip
              color={r.next?.rendering.blocking ? "red.solid" : r.next?.rendering.mode === "dynamic" ? "orange.solid" : r.next?.rendering.mode === "ppr" ? "purple.solid" : r.next?.rendering.mode === "ssg" ? "teal.solid" : "green.solid"}
              mono
            >
              {renderingLabel(r.next?.rendering)}
            </TagChip>
            <Stack gap="0.5" minW="0">
              {r.next?.rendering.reasons.map((why, i) => (
                <Text key={i} fontSize="xs" color="fg.muted" wordBreak="break-word">
                  {why}
                </Text>
              ))}
            </Stack>
          </Flex>
        </Box>
      )}
      {r.next?.middleware && (
        <Box>
          <Eyebrow>Middleware</Eyebrow>
          <Wrap gap="1.5" mt="1.5" align="center">
            <NodeChip id={r.next?.middleware.id} anchor={node.id} />
            <Text fontSize="xs" color="fg.muted" fontFamily="mono">
              {r.next?.middleware.matcher ? `matcher ${r.next?.middleware.matcher}` : "no matcher: runs on every route"}
            </Text>
            {r.next?.middleware.conditions?.map((c) => (
              <TagChip key={c} color="relation.runsBefore" mono>
                {c}
              </TagChip>
            ))}
          </Wrap>
        </Box>
      )}
      <RouteRequests node={node} />
      <RouteDatabase node={node} />
      <Box>
        <Eyebrow>Files</Eyebrow>
        <Wrap gap="1.5" mt="1.5">
          {files.map(([role, id]) => (
            <NodeChip key={role} id={id!} anchor={node.id} suffix={role === "route" && r.member ? `.${r.member}` : role === "route" && isServed(node) ? "handler" : role} />
          ))}
        </Wrap>
      </Box>
    </Stack>
  );
}

/** A page or API route's backend requests (CT1): the headline, a click shows them (its Call tree's Endpoints section). */
function RouteRequests({ node }: { node: GraphNode }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const r = node.route!;
  const data = useMemo(() => (snapshot && index && (r.kind === "page" || r.kind === "api") && (r.files.page ?? r.files.route) ? routeEndpoints(snapshot, index, node.id) : undefined), [snapshot, index, node.id, r]);
  // (a server's endpoint: nothing to say when it asks no other service)
  if (!data || !snapshot || (isServed(node) && !data.endpoints.length)) return null;
  return (
    <Box>
      <Eyebrow>Backend requests</Eyebrow>
      <button
        type="button"
        className="pv-route-reqs"
        data-menu=""
        title="Show its endpoints: method, URL, where and when each runs, the call paths"
        onClick={() => showEndpoints(node.id)}
        onContextMenu={(e) => openMenu(e, () => routeRequestsEntries(snapshot, data, () => showEndpoints(node.id)), "Backend requests")}
      >
        {summaryLine(data)}
      </button>
    </Box>
  );
}

/** What a page or API route does with the database: how many tables; a click shows them (its Call tree's Database section). */
function RouteDatabase({ node }: { node: GraphNode }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const r = node.route!;
  const use = useMemo(() => (snapshot && index && (r.kind === "page" || r.kind === "api") ? dbUse(snapshot, index, node.id, filter) : undefined), [snapshot, index, node.id, r, filter]);
  if (!use?.calls) return null;
  const show = () => showEndpoints(node.id);
  return (
    <Box>
      <Eyebrow>Database</Eyebrow>
      <button type="button" className="pv-route-reqs" data-menu="" title="Show the tables and fields it reads and writes" onClick={show} onContextMenu={(e) => openMenu(e, () => routeDatabaseEntries(use, show), "Database")}>
        {dbSummary(use)}
      </button>
    </Box>
  );
}

/** A "use cache" scope: variant, where the directive is, cacheLife (with revalidate / expire), tags, and what invalidates it. */
export function CacheView({ node }: { node: GraphNode }) {
  const c = node.next!.cache!;
  // (select the index itself: a selector returning a fresh filtered array would re-render forever)
  const index = useExplorer((s) => s.index);
  const invalidatedBy = useMemo(() => (index?.in.get(node.id) ?? []).filter((e) => e.kind === "invalidates"), [index, node.id]);
  return (
    <Stack gap="2.5">
      <Box {...CODE_BOX}>
        <CodeToken kind="keyword">"{c.variant === "default" ? "use cache" : `use cache: ${c.variant}`}"</CodeToken>
        <CodeToken kind="punct">{c.scope === "file" ? "  — for the whole file" : "  — in this function"}</CodeToken>
        {c.life && (
          <Box>
            <CodeToken kind="name">cacheLife</CodeToken>
            <CodeToken kind="punct">(</CodeToken>
            <CodeToken kind="value">{c.life.startsWith("{") ? c.life : `"${c.life}"`}</CodeToken>
            <CodeToken kind="punct">)</CodeToken>
          </Box>
        )}
      </Box>
      {(c.revalidate !== undefined || c.expire !== undefined) && (
        <Text fontSize="xs" color="fg.muted">
          {c.revalidate !== undefined && `Revalidates every ${duration(c.revalidate)}`}
          {c.revalidate !== undefined && c.expire !== undefined && " · "}
          {c.expire !== undefined && `expires after ${duration(c.expire)}`}
          {!c.life && " (the default profile)"}
        </Text>
      )}
      {c.tags?.length ? (
        <Wrap gap="1.5">
          {c.tags.map((t) => (
            <TagChip key={t} color="relation.invalidates" mono>
              {t}
            </TagChip>
          ))}
        </Wrap>
      ) : null}
      {invalidatedBy.length > 0 && (
        <Box>
          <Eyebrow>Invalidated by</Eyebrow>
          <Wrap gap="1.5" mt="1.5">
            {invalidatedBy.map((e, i) => (
              <NodeChip key={i} id={e.from} anchor={node.id} suffix={e.specifiers?.[0]} />
            ))}
          </Wrap>
        </Box>
      )}
    </Stack>
  );
}

/** A middleware file: its matchers (with has / missing conditions) and how many routes they select. */
export function MiddlewareView({ node }: { node: GraphNode }) {
  const routes = useExplorer((s) => (s.index?.out.get(node.id) ?? []).filter((e) => e.kind === "runsBefore").length);
  const { matchers } = node.next!.middleware!;
  return (
    <Stack gap="2">
      {matchers.length ? (
        matchers.map((m, i) => (
          <Box key={i} {...CODE_BOX}>
            <CodeToken kind="value">{m.source}</CodeToken>
            {(m.has?.length || m.missing?.length) && (
              <Wrap gap="1.5" mt="1.5">
                {m.has?.map((c) => (
                  <TagChip key={`h${c}`} color="relation.runsBefore" mono>
                    has {c}
                  </TagChip>
                ))}
                {m.missing?.map((c) => (
                  <TagChip key={`m${c}`} color="relation.revalidates" mono>
                    missing {c}
                  </TagChip>
                ))}
              </Wrap>
            )}
          </Box>
        ))
      ) : (
        <Text fontSize="sm" color="fg.muted">
          No matcher: it runs before every route.
        </Text>
      )}
      <Text fontSize="xs" color="fg.muted">
        Runs before {plural(routes, "route")} (see Uses). Checks inside the function itself aren't evaluated.
      </Text>
    </Stack>
  );
}
