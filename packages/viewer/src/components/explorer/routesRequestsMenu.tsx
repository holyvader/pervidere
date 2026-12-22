import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconRoute } from "@pervidere/design-system/icons";
import type { RequestSort, RouteRequestRow } from "../../graph/routeEndpoints.ts";
import { I, copyText } from "../menus/elementMenu.tsx";

/* "Requests per route" (RoutesRequests.tsx): its columns and its empty area's / header's menu. */

export const REQUEST_COLUMNS: { by: RequestSort; label: string; title: string }[] = [
  { by: "url", label: "Route", title: "Sort by URL" },
  { by: "requests", label: "Req", title: "Backend requests (distinct endpoints): sort, most first" },
  { by: "load", label: "Load", title: "Fired on load: sort, most first" },
  { by: "event", label: "Act", title: "Fired only on an action (click, submit): sort, most first" },
  { by: "server", label: "Srv", title: "Run on the server: sort, most first" },
  { by: "client", label: "Cli", title: "Run in the browser: sort, most first" },
];

/** The rows as a Markdown table. */
export function requestsMarkdown(rows: RouteRequestRow[]): string {
  return ["| Route | Requests | On load | On action | Server | Client |", "| --- | --- | --- | --- | --- | --- |", ...rows.map((r) => `| ${r.url} | ${r.requests} | ${r.load} | ${r.event} | ${r.server} | ${r.client} |`)].join("\n");
}

/** The list's empty area / header: Sort by ▸ · Copy as Markdown table. */
export function requestsAreaEntries(rows: RouteRequestRow[], sort: (by: RequestSort) => void, current: RequestSort): MenuEntry[] {
  return [
    { type: "submenu", value: "sort", label: "Sort by", icon: <IconRoute size={I} />, entries: REQUEST_COLUMNS.map((c) => ({ type: "item" as const, value: `sort-${c.by}`, label: c.by === current ? `${c.title.split(":")[0]} ✓` : c.title.split(":")[0]!, onSelect: () => sort(c.by) })) },
    { type: "separator" },
    { type: "item", value: "copy-md", label: "Copy as Markdown table", icon: <IconCopy size={I} />, disabled: !rows.length, onSelect: () => copyText(requestsMarkdown(rows), "the table") },
  ];
}

