import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCollapseAll, IconCopy, IconExpandAll, IconFile, IconRoute, IconSearch } from "@pervidere/design-system/icons";
import type { DbCall, Snapshot } from "@pervidere/schema";
import { callWords, dbMarkdown, type DbUse, type FieldUse, ownersUsing, routesUsing, type TableUse } from "../../graph/dbUse.ts";
import type { LibraryFilter } from "../../graph/packages.ts";
import type { GraphIndex } from "../../graph/relations.ts";
import { showDetails } from "../../lib/showDetails.ts";
import { useExplorer } from "../../store.ts";
import { copyText, I } from "../menus/elementMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { showCodeLine } from "../../lib/codeEditor.ts";

/*
 * The Database section's right-click menus (DatabaseSection.tsx), and a database call's in the call
 * tree: navigate · who else uses it · copy · Ask Claude. Tested in test/dbUse.test.ts.
 */

const MOST = 20;

/** Where the schema declares a table, or a field of it. */
export function openSchema(s: Snapshot, table: string, field?: string) {
  const t = s.tables?.find((x) => x.id === table);
  if (t?.file) showCodeLine({ file: t.file, line: (field && t.fields.find((f) => f.name === field)?.line) || t.line });
}

/** "Used by" ▸ the routes, then the functions that make the calls. */
function usedBy(s: Snapshot, index: GraphIndex, filter: LibraryFilter, table: string, field?: string): MenuEntry[] {
  const routes = routesUsing(s, index, filter, table, field);
  const owners = ownersUsing(s, table, field);
  const how = (x: { read: boolean; write: boolean }) => (x.write ? (x.read ? "reads, writes" : "writes") : x.read ? "reads" : "looks up");
  const entries = (list: MenuEntry[]): MenuEntry[] => (list.length > MOST ? [...list.slice(0, MOST), { type: "label", label: `${list.length - MOST} more` }] : list);
  return [
    {
      type: "submenu",
      value: "routes",
      label: `Routes that use it (${routes.length})`,
      icon: <IconRoute size={I} />,
      disabled: !routes.length,
      entries: entries(routes.map((r) => ({ type: "item", value: `route-${r.route}`, label: `${s.nodes[r.route]?.route?.methods?.join(", ") ?? ""} ${s.nodes[r.route]?.route?.url ?? r.route}`.trim(), hint: how(r), onSelect: () => showDetails(r.route) }))),
    },
    {
      type: "submenu",
      value: "calls",
      label: `Calls that use it (${owners.length})`,
      icon: <IconSearch size={I} />,
      disabled: !owners.length,
      entries: entries(owners.map((o, i) => ({ type: "item", value: `call-${i}`, label: `${s.nodes[o.id]?.name ?? o.id}`, hint: `${s.nodes[o.id]?.filePath.split("/").pop()}:${o.call.line}`, onSelect: () => useExplorer.getState().showCode(o.id, o.call.line) }))),
    },
  ];
}

const inSchema = (s: Snapshot, table: string, field?: string): MenuEntry[] => {
  const t = s.tables?.find((x) => x.id === table);
  const line = (field && t?.fields.find((f) => f.name === field)?.line) || t?.line;
  return t?.file ? [{ type: "item", value: "schema", label: "Open in the schema", icon: <IconFile size={I} />, hint: `${t.file.split("/").pop()}:${line}`, onSelect: () => openSchema(s, table, field) }] : [];
};

/** A table's row. */
export function tableEntries(s: Snapshot, index: GraphIndex, filter: LibraryFilter, t: TableUse, act: { open: boolean; toggle: () => void }): MenuEntry[] {
  return [
    { type: "item", value: "fields", label: act.open ? "Hide the fields" : "Show the fields", icon: act.open ? <IconCollapseAll size={I} /> : <IconExpandAll size={I} />, onSelect: act.toggle },
    ...inSchema(s, t.id),
    { type: "separator" },
    ...usedBy(s, index, filter, t.id),
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy its name", icon: <IconCopy size={I} />, onSelect: () => copyText(t.name, "the table's name") },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about this table", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(`The table ${t.name}:\n${dbMarkdown({ tables: [t], unknown: [], calls: t.calls.length })}`) },
  ];
}

/** A field's row. */
export function fieldEntries(s: Snapshot, index: GraphIndex, filter: LibraryFilter, t: TableUse, f: FieldUse): MenuEntry[] {
  const first = f.calls[0];
  return [
    ...(first ? [{ type: "item" as const, value: "call", label: "Open the call", icon: <IconFile size={I} />, hint: `${s.nodes[first.owner]?.filePath.split("/").pop()}:${first.call.line}`, onSelect: () => useExplorer.getState().showCode(first.owner, first.call.line) }] : []),
    ...inSchema(s, t.id, f.name),
    { type: "separator" },
    ...usedBy(s, index, filter, t.id, f.name),
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy its name", icon: <IconCopy size={I} />, onSelect: () => copyText(`${t.name}.${f.name}`, "the field's name") },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about this field", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(`The field ${t.name}.${f.name} (${f.type ?? "not in the schema"})`) },
  ];
}

/** The section's headline. */
export function databaseEntries(u: DbUse, act: { expandAll: () => void; collapseAll: () => void }): MenuEntry[] {
  return [
    { type: "item", value: "expand", label: "Show every table's fields", icon: <IconExpandAll size={I} />, onSelect: act.expandAll },
    { type: "item", value: "collapse", label: "Collapse all", icon: <IconCollapseAll size={I} />, onSelect: act.collapseAll },
    { type: "separator" },
    { type: "item", value: "copy-md", label: "Copy as Markdown table", icon: <IconCopy size={I} />, onSelect: () => copyText(dbMarkdown(u), "the table") },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about this", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(dbMarkdown(u)) },
  ];
}

/** The details' "Database" line of a route. */
export function routeDatabaseEntries(u: DbUse, show: () => void): MenuEntry[] {
  return [{ type: "item", value: "show", label: `Show the tables (${u.tables.length})`, icon: <IconSearch size={I} />, onSelect: show }, ...databaseEntries(u, { expandAll: show, collapseAll: show }).slice(2)];
}

/** A database call's row in the call tree. */
export function dbCallEntries(s: Snapshot, index: GraphIndex, filter: LibraryFilter, owner: string, c: DbCall): MenuEntry[] {
  return [
    { type: "item", value: "call", label: "Open the call", icon: <IconFile size={I} />, hint: `${s.nodes[owner]?.filePath.split("/").pop()}:${c.line}`, onSelect: () => useExplorer.getState().showCode(owner, c.line) },
    ...(c.table ? inSchema(s, c.table) : []),
    ...(c.table ? [{ type: "separator" as const }, ...usedBy(s, index, filter, c.table)] : []),
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy what it does", icon: <IconCopy size={I} />, onSelect: () => copyText(`${c.name}.${c.op}: ${callWords(c)}`, "the call") },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about this call", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(`${s.nodes[owner]?.name ?? owner} (${s.nodes[owner]?.filePath}:${c.line}) calls ${c.name}.${c.op}: ${callWords(c)}`) },
  ];
}
