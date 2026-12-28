import { Fragment, type KeyboardEvent, useMemo, useState } from "react";
import { dbSummary, dbUse, type FieldUse, fieldsLine, type TableUse } from "../../graph/dbUse.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { showNodeCode } from "../../lib/codeEditor.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { databaseEntries, fieldEntries, openSchema, tableEntries } from "./databaseMenu.tsx";
import "./endpoints.css";
import "./database.css";

const badges = (x: { read: boolean; write: boolean }, filter = false) => (
  <span className="pv-db__how">
    {x.write && <span className="pv-endpoints__method" data-tone="write">writes</span>}
    {x.read && <span className="pv-endpoints__method" data-tone="read">reads</span>}
    {filter && <span className="pv-db__filter">looks up</span>}
  </span>
);

/**
 * What a route, or whatever the Call tree starts from, does with the database: a row per table, which
 * unfolds into its fields, each with whether it's read, written or looked up by. A click on a field
 * opens the call that touches it. Nothing shows when it makes no database call.
 */
export function DatabaseSection({ id }: { id: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const use = useMemo(() => (snapshot && index && snapshot.nodes[id] ? dbUse(snapshot, index, id, filter) : undefined), [snapshot, index, id, filter]);
  const [open, setOpen] = usePersistentState<boolean>("pervidere.databaseOpen", true);
  const [unfolded, setUnfolded] = useState<{ of?: string; keys: ReadonlySet<string> }>({ keys: new Set() });
  if (!snapshot || !index || !use?.calls) return null;
  const keys = unfolded.of === id ? unfolded.keys : new Set<string>();
  const setKeys = (k: Iterable<string>) => setUnfolded({ of: id, keys: new Set(k) });
  const toggle = (t: string) => setKeys(keys.has(t) ? [...keys].filter((k) => k !== t) : [...keys, t]);
  const press = (e: KeyboardEvent, act: () => void, fold?: { open: boolean; toggle: () => void }) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      act();
    } else if (fold && ((e.key === "ArrowRight" && !fold.open) || (e.key === "ArrowLeft" && fold.open))) fold.toggle();
  };
  const field = (t: TableUse, f: FieldUse) => {
    const first = f.calls[0];
    const go = () => first && showNodeCode(first.owner, first.call.line);
    return (
      <div
        key={f.name}
        className="pv-db__field"
        role="treeitem"
        aria-level={2}
        tabIndex={0}
        data-menu=""
        title={first ? `${snapshot.nodes[first.owner]?.filePath}:${first.call.line} — open the call here${f.calls.length > 1 ? ` (${f.calls.length} calls)` : ""}` : undefined}
        onClick={go}
        onKeyDown={(e) => press(e, go)}
        onContextMenu={(e) => openMenu(e, fieldEntries(snapshot, index, filter, t, f), `${t.name}.${f.name}`)}
      >
        <span className="pv-db__name">{f.name}</span>
        <span className="pv-db__type">{f.type ?? "not in the schema"}</span>
        {badges(f, f.filter)}
      </div>
    );
  };
  return (
    <section className="pv-endpoints pv-db" aria-label="Database">
      <div
        className="pv-endpoints__head"
        role="button"
        tabIndex={0}
        data-menu=""
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => press(e, () => setOpen(!open))}
        onContextMenu={(e) => openMenu(e, databaseEntries(use, { expandAll: () => (setOpen(true), setKeys(use.tables.map((t) => t.id))), collapseAll: () => setKeys([]) }), "Database")}
      >
        <span className="pv-endpoints__fold" data-open={open} aria-hidden />
        <span className="pv-endpoints__title">Database</span>
        <span className="pv-endpoints__summary">{dbSummary(use)}</span>
      </div>
      {open && (
        <div className="pv-endpoints__list" role="tree" aria-label="Tables it uses">
          {use.tables.map((t) => {
            const isOpen = keys.has(t.id);
            const fold = { open: isOpen, toggle: () => toggle(t.id) };
            return (
              <Fragment key={t.id}>
                <div
                  className="pv-endpoints__row"
                  role="treeitem"
                  aria-level={1}
                  aria-expanded={isOpen}
                  aria-label={t.name}
                  tabIndex={0}
                  data-menu=""
                  data-table={t.id}
                  title={isOpen ? "Hide its fields" : "Show its fields"}
                  onClick={fold.toggle}
                  onKeyDown={(e) => press(e, fold.toggle, fold)}
                  onContextMenu={(e) => openMenu(e, tableEntries(snapshot, index, filter, t, fold), t.name)}
                >
                  <span className="pv-endpoints__fold" data-open={isOpen} aria-hidden />
                  <span className="pv-db__table">{t.name}</span>
                  <span className="pv-db__fields" title={fieldsLine(t)}>{fieldsLine(t)}</span>
                  {badges(t)}
                </div>
                {isOpen && (
                  <div className="pv-db__list" role="group" aria-label={`Fields of ${t.name}`}>
                    {t.fields.map((f) => field(t, f))}
                    {t.more && <p className="pv-db__note">Some fields are only known when the code runs.</p>}
                    {t.table?.file ? (
                      <button type="button" className="pv-endpoints__step" data-menu="" onClick={() => openSchema(snapshot, t.id)} onContextMenu={(e) => openMenu(e, tableEntries(snapshot, index, filter, t, fold), t.name)}>
                        Open in the schema <span className="pv-endpoints__line">{t.table.file.split("/").pop()}:{t.table.line}</span>
                      </button>
                    ) : (
                      <p className="pv-db__note">Its schema wasn't found: only the fields the code names are listed.</p>
                    )}
                  </div>
                )}
              </Fragment>
            );
          })}
          {use.unknown.length > 0 && <p className="pv-db__note">{use.unknown.length === 1 ? "A raw SQL call" : `${use.unknown.length} raw SQL calls`}: the tables can't be told from the code.</p>}
        </div>
      )}
    </section>
  );
}
