import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCollapseAll, IconCopy, IconExpandAll, IconFile, IconList, IconRoute, IconSearch } from "@pervidere/design-system/icons";
import type { Snapshot } from "@pervidere/schema";
import { type Endpoint, type EndpointWay, type PathStep, type RouteEndpoints, curlTemplate, pathText, sideWord, stepLabel, stepPlace, summaryMarkdown, summaryText, whenWord } from "../../graph/routeEndpoints.ts";
import { copyText, I } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import type { ConnectOffer } from "../../lib/connectorsDraft.ts";

/*
 * The Endpoints section's right-click menus (EndpointsSection.tsx), in the standing order: navigate ·
 * the place's own · copy · Ask Claude. A path step is an element: its menu is the shared element
 * menu with these as its own entries (viewMenuEntries). Pure builders: tested in test/routeEndpoints.test.ts.
 */

export interface EndpointActions {
  /** Unfold the row: its call sites and the ways there. */
  showSites: () => void;
  /** Open the first call site in the code. */
  openSite: () => void;
  /** List the routes calling it. */
  findUsages: () => void;
}

const routeTitle = (s: Snapshot, r: RouteEndpoints) => s.nodes[r.route]?.route?.url ?? s.nodes[r.route]?.name ?? r.route;

/** Every way to an endpoint, one per line. */
export function endpointPaths(s: Snapshot, ep: Endpoint): string {
  return ep.sites.flatMap((x) => x.paths.map((p) => `${pathText(s, p, ep)}  (${x.side}, ${whenWord(x.when)})`)).join("\n");
}

/** An endpoint row: Show call sites · Open the call · Find usages across routes · Copy ▸ · Ask Claude. */
export function endpointEntries(s: Snapshot, r: RouteEndpoints, ep: Endpoint, act: EndpointActions): MenuEntry[] {
  const owner = ep.sites[0] ? s.nodes[ep.sites[0].owner] : undefined;
  return [
    { type: "item", value: "sites", label: `Show call sites (${ep.sites.length})`, icon: <IconList size={I} />, onSelect: act.showSites },
    { type: "item", value: "open", label: "Open the call", icon: <IconFile size={I} />, hint: owner ? `${owner.filePath.split("/").pop()}:${ep.sites[0]!.line}` : undefined, disabled: !owner, onSelect: act.openSite },
    { type: "separator" },
    { type: "item", value: "usages", label: "Find usages of this endpoint across routes", icon: <IconSearch size={I} />, onSelect: act.findUsages },
    { type: "separator" },
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy-url", label: "URL", onSelect: () => copyText(ep.url, "the URL") },
        { type: "item", value: "copy-method-url", label: "Method and URL", onSelect: () => copyText(`${ep.method} ${ep.url}`, "the endpoint") },
        { type: "item", value: "copy-curl", label: "As curl template", onSelect: () => copyText(curlTemplate(ep), "the curl command") },
        { type: "item", value: "copy-paths", label: "Call paths", onSelect: () => copyText(endpointPaths(s, ep), "the call paths") },
      ],
    },
    { type: "separator" },
    {
      type: "item",
      value: "ask",
      label: "Ask Claude about this endpoint",
      icon: <IconAgent size={I} />,
      onSelect: () => askClaudeAbout(`${routeTitle(s, r)} calls ${ep.method} ${ep.url} (${sideWord(ep.side)}, ${whenWord(ep.when)}, ${ep.sites.length} call site${ep.sites.length === 1 ? "" : "s"}):\n${endpointPaths(s, ep)}`),
    },
  ];
}

/** A call's line under an endpoint: Show / Hide its steps · Open the request · Copy call path · Ask Claude. */
export function wayEntries(s: Snapshot, way: EndpointWay, ep: Endpoint, act: { open: boolean; toggle: () => void; openRequest: () => void }): MenuEntry[] {
  const text = () => pathText(s, way.path, ep);
  return [
    { type: "item", value: "steps", label: act.open ? "Hide the steps" : "Show the steps", icon: <IconList size={I} />, onSelect: act.toggle },
    { type: "item", value: "open", label: "Open the call", icon: <IconFile size={I} />, hint: stepPlace(s, way.steps.at(-1)!) || undefined, onSelect: act.openRequest },
    { type: "separator" },
    { type: "item", value: "copy-call-path", label: "Copy call path", icon: <IconCopy size={I} />, onSelect: () => copyText(text(), "the call path") },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about this call", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(`${text()}  (${way.site.side}, ${whenWord(way.site.when)})`) },
  ];
}

/** A step of a call path (its own entries in the element menu): Open here · Copy ▸ path. */
export function stepOwnEntries(s: Snapshot, step: PathStep, path: PathStep[], ep: Endpoint, open: () => void): MenuEntry[] {
  const n = s.nodes[step.id];
  const file = n?.kind === "route" ? undefined : n?.filePath;
  return [
    { type: "item", value: "open-step", label: step.line ? "Open at this call" : "Open", icon: <IconFile size={I} />, hint: file && step.line ? `${file.split("/").pop()}:${step.line}` : undefined, onSelect: open },
    {
      type: "submenu",
      value: "copy-step",
      label: "Copy path",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy-call-path", label: "Call path", onSelect: () => copyText(pathText(s, path, ep), "the call path") },
        ...(file ? [{ type: "item" as const, value: "copy-file", label: step.line ? `${file}:${step.line}` : file, onSelect: () => copyText(step.line ? `${file}:${step.line}` : file, "the path") }] : []),
        { type: "item", value: "copy-step-name", label: stepLabel(s, step), onSelect: () => copyText(stepLabel(s, step), "the name") },
      ],
    },
  ];
}

/** The headline: Expand all · Collapse all · Copy summary (text / Markdown table) · Ask Claude. */
export function headlineEntries(s: Snapshot, r: RouteEndpoints, act: { expandAll: () => void; collapseAll: () => void; showRoute?: () => void; connect?: { offer: ConnectOffer; run: () => void } }): MenuEntry[] {
  const none = !r.endpoints.length;
  return [
    ...(act.showRoute ? [{ type: "item" as const, value: "route", label: "Show the route's details", icon: <IconRoute size={I} />, onSelect: act.showRoute }, { type: "separator" as const }] : []),
    { type: "item", value: "expand", label: "Show all call sites", icon: <IconExpandAll size={I} />, disabled: none, onSelect: act.expandAll },
    { type: "item", value: "collapse", label: "Collapse all", icon: <IconCollapseAll size={I} />, disabled: none, onSelect: act.collapseAll },
    { type: "separator" },
    { type: "item", value: "copy-text", label: "Copy summary as text", icon: <IconCopy size={I} />, disabled: none, onSelect: () => copyText(summaryText(s, r), "the summary") },
    { type: "item", value: "copy-md", label: "Copy summary as Markdown table", icon: <IconCopy size={I} />, disabled: none, onSelect: () => copyText(summaryMarkdown(s, r), "the table") },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about these requests", icon: <IconAgent size={I} />, disabled: none, onSelect: () => askClaudeAbout(summaryMarkdown(s, r)) },
    // every request of the project the code doesn't tell, at once (or what an assistant already proposed for them)
    ...(act.connect?.offer.kind === "connect" ? [{ type: "item" as const, value: "ask-connect", label: (act.connect.offer.n === 1 ? "Connect the project's 1 untold request" : `Connect the project's ${act.connect.offer.n} untold requests`) + " with Claude", icon: <IconAgent size={I} />, onSelect: act.connect.run }] : []),
    ...(act.connect && act.connect.offer.kind !== "connect" ? [{ type: "item" as const, value: "connect-review", label: act.connect.offer.kind === "review" ? `Review ${act.connect.offer.n === 1 ? "the proposal" : `the ${act.connect.offer.n} proposals`} for untold requests…` : "Show the requests being connected…", icon: <IconAgent size={I} />, onSelect: act.connect.run }] : []),
  ];
}

/** The details' "Backend requests" line: Show endpoints · Copy summary (text / Markdown) · Ask Claude. */
export function routeRequestsEntries(s: Snapshot, r: RouteEndpoints, show: () => void): MenuEntry[] {
  const rest = headlineEntries(s, r, { expandAll: show, collapseAll: () => {} }).slice(3);
  return [{ type: "item", value: "show", label: `Show endpoints (${r.endpoints.length})`, icon: <IconList size={I} />, onSelect: show }, { type: "separator" }, ...rest];
}
