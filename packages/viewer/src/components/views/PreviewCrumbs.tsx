import { ContextMenu } from "@pervidere/design-system";
import { IconChevronRight, IconCopy, IconExternal, IconRoute } from "@pervidere/design-system/icons";
import { openLocalPage } from "../../lib/openPage.ts";
import { showInSubmenu } from "../menus/elementMenu.tsx";
import { openElementMenu } from "../menus/elementMenuHost.ts";
import type { Snapshot } from "@pervidere/schema";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CHANGE_LETTER, changeOf } from "../../lib/diff.ts";
import { type Crumb, type RouteContext, type RouteParam, resolveRoute } from "../../lib/preview.ts";
import { copyText, groups } from "../menus/menuParts.ts";
import { HiddenParams } from "./HiddenParams.tsx";
import { NodeIcon } from "../NodeIcon.tsx";

/*
 * The live preview's row under its tools: the route serving the page on screen (its pattern and the
 * parameters' values), then the breadcrumb from the route's segments down through the project's
 * components on screen to the element shown in the details. A long chain scrolls, its end in sight, so
 * it never squeezes the route. A crumb opens its details (as a pick in the page does).
 * A parameter a proxy fills in (not in the URL) shows dashed; a click on it, or "Hidden segments",
 * declares such parameters and their values for the project (HiddenParams).
 */

/** Element crumbs kept on each side when the middle folds into "…". */
const KEEP_START = 2;
const KEEP_END = 3;

export function PreviewCrumbs({
  snapshot,
  pathname,
  crumbs,
  shown,
  onOpen,
  ctx,
  onHidden,
  pageUrl,
}: {
  snapshot: Snapshot;
  pathname: string;
  crumbs: Crumb[];
  shown?: string;
  onOpen: (id: string) => void;
  ctx: RouteContext;
  onHidden: (hidden: Record<string, string>) => void;
  /** The page's address on the app's own server (Copy URL, Open in browser). */
  pageUrl?: string;
}) {
  const [routeMenu, setRouteMenu] = useState<{ x: number; y: number }>();
  const hit = useMemo(() => resolveRoute(snapshot, pathname, ctx), [snapshot, pathname, ctx]);
  const route = hit?.route;
  const params = hit?.params ?? [];
  // the hidden segments' editor, and the parameter it opened on
  const [editing, setEditing] = useState<{ focus?: string }>();
  const editParam = (p: RouteParam) => {
    // an inferred one is declared as it's opened (its value as found, or none)
    if (p.hidden === "inferred") onHidden({ ...ctx.hidden, [p.name]: p.value && p.value !== ctx.lang ? p.value : "" });
    setEditing({ focus: p.name });
  };
  const hasRoutes = useMemo(() => Object.values(snapshot.nodes).some((n) => n.kind === "route" && n.route?.kind === "page"), [snapshot]);
  // the middle of a long component chain folds into "…" (a click unfolds it, until the chain changes)
  const chainKey = crumbs.map((c) => c.id).join(">");
  const [unfolded, setUnfolded] = useState("");
  const routes = crumbs.filter((c) => c.kind === "route");
  const elements = crumbs.filter((c) => c.kind === "element");
  const fold = unfolded !== chainKey && elements.length > KEEP_START + KEEP_END + 1;
  const shownElements: (Crumb | "fold")[] = fold ? [...elements.slice(0, KEEP_START), "fold", ...elements.slice(-KEEP_END)] : elements;
  const list = useRef<HTMLOListElement>(null);
  // the deepest crumb stays in sight
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
    el.toggleAttribute("data-cut", el.scrollLeft > 0);
  }, [chainKey, unfolded]);

  const item = (c: Crumb) => {
    const node = snapshot.nodes[c.id];
    const change = changeOf(snapshot, c.id);
    const where = node?.kind === "route" ? node.route?.url : node?.filePath;
    return (
      <button
        type="button"
        className="pv-crumbs__item"
        data-kind={c.kind}
        data-change={change}
        aria-current={c.id === shown ? "true" : undefined}
        title={`${node?.name ?? c.label}${where && where !== node?.name ? ` · ${where}` : ""} — show its details`}
        onClick={() => onOpen(c.id)}
        onContextMenu={(e) => openElementMenu(e, c.id)}
      >
        <NodeIcon node={node} size={12} />
        <span className="pv-crumbs__label">{c.label}</span>
        {change && change !== "removed" && <span className="pv-crumbs__change">{CHANGE_LETTER[change]}</span>}
      </button>
    );
  };

  const all: (Crumb | "fold")[] = [...routes, ...shownElements];
  return (
    <>
      <div
        className="pv-crumbs"
        data-bar="route"
        role="navigation"
        aria-label="Route"
        onContextMenu={(e) => {
          e.preventDefault();
          setRouteMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {route?.route ? (
          <>
            <button type="button" className="pv-crumbs__route" title={`Route ${route.route.url} — show its details`} onClick={() => onOpen(route.id)}>
              <IconRoute size={13} aria-hidden />
              <span className="pv-crumbs__url">{route.route.url}</span>
            </button>
            {params.map((p) =>
              p.hidden ? (
                <button
                  key={p.name}
                  type="button"
                  className="pv-crumbs__param"
                  data-hidden={p.hidden}
                  title={`${p.name}: not in the URL, filled in by a proxy or middleware (${p.hidden === "set" ? "you declared it" : "inferred: no route takes the path as written"}). Click to ${p.value ? "change" : "set"} its value.`}
                  onClick={() => editParam(p)}
                >
                  {p.name} = {p.value || "?"}
                </button>
              ) : (
                <span key={p.name} className="pv-crumbs__param">
                  {p.name} = {p.value || "∅"}
                </span>
              ),
            )}
          </>
        ) : (
          <span className="pv-crumbs__route" data-none="" title={hasRoutes ? "No route of this project serves this path" : "This project declares no routes"}>
            <IconRoute size={13} aria-hidden />
            <span className="pv-crumbs__url">{pathname}</span>
            {hasRoutes && <span className="pv-crumbs__note">no route</span>}
          </span>
        )}
        {all.length > 0 && (
          <nav className="pv-crumbs__chain" aria-label="Breadcrumb">
            <IconChevronRight size={12} className="pv-crumbs__chevron" aria-hidden />
            <ol className="pv-crumbs__list" ref={list} onScroll={(e) => e.currentTarget.toggleAttribute("data-cut", e.currentTarget.scrollLeft > 0)}>
              {all.map((c, i) => (
                <Fragment key={c === "fold" ? "fold" : `${c.kind}:${c.id}:${i}`}>
                  {i > 0 && (
                    <li className="pv-crumbs__chevron" aria-hidden>
                      <IconChevronRight size={12} />
                    </li>
                  )}
                  <li>
                    {c === "fold" ? (
                      <button type="button" className="pv-crumbs__item" title={elements.slice(KEEP_START, -KEEP_END).map((e) => e.label).join(" › ")} onClick={() => setUnfolded(chainKey)}>
                        …
                      </button>
                    ) : (
                      item(c)
                    )}
                  </li>
                </Fragment>
              ))}
            </ol>
          </nav>
        )}
        {hasRoutes && (
          <HiddenParams
            snapshot={snapshot}
            hidden={ctx.hidden ?? {}}
            lang={ctx.lang}
            onChange={onHidden}
            open={!!editing}
            focus={editing?.focus}
            onOpenChange={(o) => setEditing(o ? {} : undefined)}
          />
        )}
      </div>
      <ContextMenu
        at={routeMenu ?? null}
        onClose={() => setRouteMenu(undefined)}
        title={route?.route?.url ?? pathname}
        entries={
          routeMenu
            ? groups(
                [
                  ...(pageUrl ? [{ type: "item" as const, value: "copy-url", label: "Copy URL", icon: <IconCopy size={14} />, onSelect: () => copyText(pageUrl, "URL") }] : []),
                  { type: "item", value: "copy-path", label: "Copy path", icon: <IconCopy size={14} />, hint: pathname, onSelect: () => copyText(pathname, "path") },
                  ...(route?.route ? [{ type: "item" as const, value: "copy-pattern", label: "Copy route pattern", icon: <IconCopy size={14} />, hint: route.route.url, onSelect: () => copyText(route.route!.url, "route pattern") }] : []),
                ],
                route ? [{ type: "item", value: "details", label: "Show route details", icon: <IconRoute size={14} />, onSelect: () => onOpen(route.id) }, ...((m) => (m ? [m] : []))(showInSubmenu(route.id))] : [],
                hasRoutes ? [{ type: "item", value: "hidden", label: "Edit hidden segments…", onSelect: () => setTimeout(() => setEditing({}), 0) }] : [],
                pageUrl ? [{ type: "item", value: "browser", label: "Open in browser", icon: <IconExternal size={14} />, onSelect: () => void openLocalPage(pageUrl).catch(() => {}) }] : [],
              )
            : []
        }
      />
    </>
  );
}
