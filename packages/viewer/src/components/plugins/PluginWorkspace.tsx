import { ActionIconButton, Alert, Button, ContextMenu, EmptyState, Eyebrow, type MenuEntry, Modal, ProgressBar, TagChip } from "@pervidere/design-system";
import { IconAt, IconAttachment, IconAudio, IconBranch, IconChevronLeft, IconChevronRight, IconOpen, IconRescan, IconUser, IconVideo } from "@pervidere/design-system/icons";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePluginUi } from "../../lib/pluginUi.ts";
import { openPluginsPage } from "../../lib/plugins.ts";
import { branchIssue, closeTickets, fetchDoc, linkHostsFor, mediaSrcFor, openTicket, runViewAction, showTicket, sideViewItem, type SideViewItem, splitKey } from "../../lib/pluginBridge.ts";
import { mentionsOfYou, renderPluginMarkdown } from "../../lib/pluginMarkdown.ts";
import { type Detail, type DetailAttachment, type DetailField, docKey, type DocState, type TabHead, usePluginViews } from "../../lib/pluginViews.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups } from "../menus/menuParts.ts";
import { CommandIcon, PluginIcon } from "./pluginIcon.tsx";
import { mentionCopies, mentionTitle, youSteps } from "./mentionMenu.ts";
import { FieldsSkeleton, TicketSkeleton } from "./PluginSkeleton.tsx";
import { STATUS_CHIP_COLOR } from "./toneColor.ts";
import { hostOf, openInBrowser, relTime } from "../../lib/pluginLinks.ts";
import "../views/views.css";
import "../views/markdownPreview.css";
import "./pluginView.css";
import { openMenu } from "../../lib/menuHost.ts";
import { isEditable, linkGroup, selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";

/*
 * The plugin workspace (design §16, §18): drawn over the kept main column while a `tabs` plugin view
 * is entered from the activity bar. Its own ticket tab strip (no view switch), and the shown ticket:
 * toolbar, header with the Open in browser link, fields, the sticky compact bar, branch line,
 * description, sections. Every byte the plugin sent is rendered as text, or as plugin-mode markdown.
 */

/** The branches linked to a ticket: the checked-out one (if linked) and the others. */
function useBranchLinks(key: string, row: string | undefined) {
  const git = usePluginUi((s) => s.git);
  const dir = useExplorer((s) => s.snapshot?.rootDir);
  return useMemo(() => {
    if (!row || !git || git.dir !== dir) return { current: undefined as string | undefined, others: [] as string[] };
    const { plugin, view } = splitKey(key);
    const linked = Object.entries(git.overview.issues ?? {}).filter(([, i]: [string, BranchIssue]) => i.plugin === plugin && i.view === view && i.row === row).map(([b]) => b);
    const cur = git.overview.repo?.branch;
    return { current: cur && linked.includes(cur) ? cur : undefined, others: linked.filter((b) => b !== cur) };
  }, [git, dir, key, row]);
}

export function PluginWorkspace() {
  const space = useExplorer((s) => s.pluginSpace);
  // the plugins' list, consents and runtimes decide whether the view runs
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.list);
  // kept (hidden by App) after leaving, on the last entered view, so the ticket's scroll stays (D58)
  const [last, setLast] = useState<string>();
  const entered = space?.view.startsWith("plugin:") ? space.view.slice("plugin:".length) : undefined;
  if (entered && entered !== last) setLast(entered);
  const key = entered ?? last;
  const item = key ? sideViewItem(key) : undefined;
  if (!key || !item) return null;
  return <Workspace viewKey={key} item={item} />;
}

function Workspace({ viewKey, item }: { viewKey: string; item: SideViewItem }) {
  const tabs = usePluginViews((s) => s.tabs[viewKey]);
  const treeOpen = useExplorer((s) => s.treeOpen);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; tab: TabHead }>();
  const name = item.plugin.manifest!.name;
  const shown = tabs?.tabs.find((t) => t.row === tabs.shown);
  const git = usePluginUi((s) => s.git);
  const { plugin, view } = splitKey(viewKey);
  const current = git?.overview.repo?.branch;
  const currentIssue = branchIssue(git?.overview, current);
  const menuEntries = (t: TabHead): MenuEntry[] => {
    const out: MenuEntry[] = [
      { type: "item", value: "close", label: "Close", onSelect: () => closeTickets(viewKey, [t.row]) },
      { type: "item", value: "others", label: "Close others", disabled: (tabs?.tabs.length ?? 0) < 2, onSelect: () => closeTickets(viewKey, tabs!.tabs.filter((x) => x.row !== t.row).map((x) => x.row)) },
      { type: "item", value: "all", label: "Close all", onSelect: () => closeTickets(viewKey, tabs!.tabs.map((x) => x.row)) },
    ];
    if (t.url) {
      out.push({ type: "separator" });
      out.push({ type: "item", value: "open", label: "Open in browser", icon: <IconOpen size={13} />, onSelect: () => openInBrowser(t.url!) });
      out.push({ type: "item", value: "copy", label: "Copy link", onSelect: () => void navigator.clipboard?.writeText(t.url!) });
    }
    return out;
  };
  return (
    <section className="pv-pspace" aria-label={item.decl.title}>
      {tabs && tabs.tabs.length > 0 && (
        <div className="pv-pspace__strip pv-rtree__tablist" role="tablist" aria-label={`${item.decl.title} tickets`}>
          {tabs.tabs.map((t) => {
            const onBranch = currentIssue && currentIssue.plugin === plugin && currentIssue.view === view && currentIssue.row === t.row;
            const tip = `${t.kicker ? `${t.kicker} ` : ""}${t.title} · ${name}${onBranch ? ` · on branch ${current}` : ""} — middle click closes`;
            return (
              <span
                key={t.row}
                role="tab"
                aria-selected={t.row === tabs.shown}
                className="pv-rtree__tab pv-pspace__tab"
                data-row={t.row}
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                onAuxClick={(e) => e.button === 1 && closeTickets(viewKey, [t.row])}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ at: { x: e.clientX, y: e.clientY }, tab: t });
                }}
              >
                <button type="button" className="pv-rtree__tab-open" title={tip} onClick={() => showTicket(viewKey, t.row)}>
                  <PluginIcon name={t.icon} tone={t.tone} />
                  <span className="pv-rtree__tab-name">
                    {t.kicker && <span className="pv-pspace__kicker">{t.kicker}</span>}
                    {onBranch && (
                      <span aria-label="on this branch" style={{ display: "inline-flex", margin: "0 4px", verticalAlign: "-2px" }}>
                        <IconBranch size={12} />
                      </span>
                    )}{" "}
                    <span className="pv-pspace__tabtitle">{t.kicker && t.title.startsWith(t.kicker) ? t.title.slice(t.kicker.length).trim() : t.title}</span>
                  </span>
                </button>
                <button type="button" className="pv-rtree__tab-close" aria-label={`Close ${t.kicker ?? t.title}`} title="Close" onClick={() => closeTickets(viewKey, [t.row])}>
                  ✕
                </button>
              </span>
            );
          })}
        </div>
      )}
      {!shown ? (
        <div className="pv-pspace__empty">
          <EmptyState icon={<PluginIcon name={item.decl.icon} size={22} />} title={`No ${item.decl.title} issues open`} description={`Click an issue in the ${item.decl.title} side view to open it here.`}>
            {!treeOpen && (
              <Button size="xs" variant="outline" onClick={() => useExplorer.getState().setTreeOpen(true)}>
                Show issues
              </Button>
            )}
          </EmptyState>
        </div>
      ) : (
        <PluginDetail key={shown.row} viewKey={viewKey} item={item} tab={shown} />
      )}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.tab) : []} title={menu?.tab.kicker ?? menu?.tab.title} />
    </section>
  );
}

function PluginDetail({ viewKey, item, tab }: { viewKey: string; item: SideViewItem; tab: TabHead }) {
  const m = item.plugin.manifest!;
  const d: DocState | undefined = usePluginViews((s) => s.docs[docKey(viewKey, tab.row)]);
  const scroll = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  // its saved site joins the links as soon as it is saved (A4)
  const secrets = usePluginUi((s) => s.secrets);
  const links = useMemo(() => linkHostsFor(item.plugin, secrets), [item.plugin, secrets]);
  const doc: Detail | undefined = d?.doc;
  // a ticket's pictures, videos and recordings load through the app (the plugin's secret is added there)
  const media = useMemo(() => (u: string) => mediaSrcFor(item.plugin, u), [item.plugin]);
  const previewable = useMemo(() => (doc?.sections ?? []).flatMap((s) => s.attachments ?? []).filter((a) => a.kind !== "file"), [doc]);
  const [preview, setPreview] = useState<DetailAttachment | null>(null);
  const showMedia = (a: DetailAttachment) => (a.kind === "file" || !media(a.url) ? openInBrowser(a.url) : setPreview(a));
  const loading = d?.status === "loading";
  const loaded = !!doc && !doc.message;
  const branches = useBranchLinks(viewKey, tab.row);
  const commands = m.contributes?.commands ?? [];
  const title = (id: string) => commands.find((c) => c.id === id)?.title ?? id;
  const kicker = doc?.kicker ?? tab.kicker ?? tab.row;
  const heading = doc?.title ?? tab.title;
  const url = doc?.url ?? tab.url;
  // mentions of you (Bart 2026-12-16): counted for the header chip, which steps through them
  const youCount = useMemo(() => (doc && !doc.message ? mentionsOfYou(doc.body ?? "") + doc.sections.reduce((n, s) => n + (s.comments ?? []).reduce((k, c) => k + mentionsOfYou(c.body), 0), 0) : 0), [doc]);
  const youAt = useRef(-1);
  const jumpToYou = (step: 1 | -1) => {
    const all = [...(scroll.current?.querySelectorAll<HTMLElement>(".pv-pmd__mention[data-you]") ?? [])];
    if (!all.length) return;
    youAt.current = (youAt.current + step + all.length) % all.length;
    const el = all[youAt.current]!;
    el.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
    el.removeAttribute("data-flash");
    void el.offsetWidth;
    el.setAttribute("data-flash", "");
  };
  const youGroup = () => youSteps(youCount, jumpToYou);
  useEffect(() => {
    youAt.current = -1;
  }, [doc]);
  useEffect(() => {
    const el = sentinel.current;
    const root = scroll.current;
    if (!el || !root || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setStuck(!!e && !e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0) + 36), { root, rootMargin: "-36px 0px 0px 0px", threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [loaded]);
  const renderSection = (s: Detail["sections"][number]) => (
    <div key={s.title} className="pv-pdoc__section">
      <h2>
        <Eyebrow>
          {s.title}
          {/* a section that is only its link ("Comments in Jira": the comments couldn't be loaded) has no count */}
          {(s.rows ?? s.comments ?? s.attachments ?? []).length || !s.more ? ` · ${(s.rows ?? s.comments ?? s.attachments ?? []).length}` : ""}
        </Eyebrow>
      </h2>
      {s.rows && (
        <div className="pv-pview__tree pv-pdoc__rows" role="list">
          {s.rows.map((r) => (
            <div key={r.id} role="listitem" className="pv-pview__row" data-row-id={r.id} data-row-label={r.label} tabIndex={0} onClick={() => openTicket(viewKey, { row: r.id, title: r.label, ...(r.icon ? { icon: r.icon } : {}), ...(r.tone ? { tone: r.tone } : {}) })} onKeyDown={(e) => e.key === "Enter" && openTicket(viewKey, { row: r.id, title: r.label })}>
              <PluginIcon name={r.icon} tone={r.tone} />
              <span className="pv-pview__label">{r.label}</span>
              {r.description && <span className="pv-pview__desc">{r.description}</span>}
            </div>
          ))}
        </div>
      )}
      {s.attachments && (
        <ul className="pv-pdoc__files">
          {s.attachments.map((a) => (
            <li key={a.url}>
              <button type="button" className="pv-pdoc__file" data-att={a.url} data-kind={a.kind} title={a.kind === "file" ? `Open ${a.name} in your browser` : `Preview ${a.name}`} onClick={() => showMedia(a)}>
                <span className="pv-pdoc__thumb" aria-hidden="true">
                  {a.kind === "image" && media(a.url) ? <img src={media(a.url)} alt="" loading="lazy" decoding="async" /> : a.kind === "video" ? <IconVideo size={22} /> : a.kind === "audio" ? <IconAudio size={22} /> : <IconAttachment size={20} />}
                </span>
                <span className="pv-pdoc__fname">{a.name}</span>
                <span className="pv-pdoc__fmeta">
                  {a.kind === "file" ? "Opens in browser" : a.kind === "image" ? "Picture" : a.kind === "video" ? "Video" : "Recording"}
                  {a.size !== undefined ? ` · ${fileSize(a.size)}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {s.comments?.map((c, i) => (
        <div key={i} className="pv-pdoc__comment" data-you={mentionsOfYou(c.body) > 0 || undefined}>
          <h3 className="pv-pdoc__author">
            <IconUser size={13} /> <strong>{c.author}</strong>
            {c.time && (
              <span className="pv-pdoc__muted" title={new Date(c.time).toLocaleString()}>
                · {relTime(c.time)}
              </span>
            )}
            {mentionsOfYou(c.body) > 0 && <span className="pv-pdoc__youtag">Mentions you</span>}
          </h3>
          <Markdown text={c.body} links={links} media={media} onPreview={(u, name) => showMedia(previewable.find((a) => a.url === u) ?? { name, url: u, kind: "image" })} />
        </div>
      ))}
      {s.more && (
        <a className="pv-pdoc__link" href={s.more.url} title={s.more.url} onClick={(e) => (e.preventDefault(), openInBrowser(s.more!.url))}>
          {s.more.label} <IconOpen size={12} />
        </a>
      )}
    </div>
  );
  // the ticket itself is on screen (not a message, not loading): its fields sit in the header band
  const ready = item.running && !!d && d.status !== "idle" && !!doc && !doc.message;
  const crumbs = [m.name, ...(doc?.crumbs ?? [])].join(" › ");
  const pinned = (doc?.fields ?? []).filter((f) => f.pin);
  const action = (a: string) => runViewAction(viewKey, a, tab.row);
  // the ticket's right-click menu: a sub-task / linked row, an attachment, a link, else the ticket itself
  const onMenu = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (isEditable(t)) return;
    const sel = selectionGroup(selectedTextAt(t));
    const row = t.closest<HTMLElement>("[data-row-id]");
    const att = t.closest<HTMLElement>("[data-att]");
    const href = t.closest<HTMLAnchorElement>("a[href]")?.href;
    const mention = t.closest<HTMLElement>("[data-mention]");
    const chip = t.closest<HTMLElement>("[data-you-chip]");
    const ticket: MenuEntry[] = groups(
      [
        ...(url ? [{ type: "item" as const, value: "browser", label: `Open in browser`, hint: hostOf(url), onSelect: () => openInBrowser(url) }] : []),
        { type: "item", value: "refresh", label: "Refresh", disabled: loading || !item.running, onSelect: () => fetchDoc(viewKey, tab.row) },
      ],
      item.running && loaded ? doc!.actions.map((a) => ({ type: "item" as const, value: `act:${a}`, label: title(a), onSelect: () => action(a) })) : [],
      [
        { type: "item", value: "copy-key", label: "Copy key", onSelect: () => copyText(kicker, "the key") },
        { type: "item", value: "copy-title", label: "Copy title", onSelect: () => copyText(heading, "the title") },
        ...(url ? [{ type: "item" as const, value: "copy-link", label: "Copy link", onSelect: () => copyText(url, "the link") }] : []),
      ],
    );
    if (row) {
      const id = row.dataset.rowId!;
      const label = row.dataset.rowLabel ?? id;
      return openMenu(e, groups(sel, [
        { type: "item", value: "open", label: "Open", onSelect: () => openTicket(viewKey, { row: id, title: label }) },
        { type: "item", value: "copy-key", label: "Copy key", onSelect: () => copyText(id, "the key") },
        { type: "item", value: "copy-title", label: "Copy title", onSelect: () => copyText(label, "the title") },
      ]), label);
    }
    if (att) {
      const a = previewable.find((x) => x.url === att.dataset.att) ?? doc?.sections.flatMap((x) => x.attachments ?? []).find((x) => x.url === att.dataset.att);
      if (a)
        return openMenu(e, [
          ...(a.kind !== "file" && media(a.url) ? [{ type: "item" as const, value: "preview", label: "Preview", onSelect: () => setPreview(a) }] : []),
          { type: "item", value: "browser", label: "Open in browser", onSelect: () => openInBrowser(a.url) },
          { type: "item", value: "copy-link", label: "Copy link", onSelect: () => copyText(a.url, "the link") },
          { type: "item", value: "copy-name", label: "Copy file name", onSelect: () => copyText(a.name, "the name") },
        ], a.name);
    }
    if (mention) {
      const text = mention.textContent ?? "";
      return openMenu(e, groups(sel, youGroup(), mentionCopies(text, copyText), ticket), mentionTitle(text, mention.hasAttribute("data-you")));
    }
    if (chip) return openMenu(e, groups(youGroup(), ticket), "Mentions you");
    if (href && /^https?:/.test(href)) return openMenu(e, groups(sel, linkGroup(href)));
    openMenu(e, groups(sel, youGroup(), ticket), kicker);
  };
  return (
    <div className="pv-pdoc" onContextMenu={onMenu}>
      <div className="pv-pdoc__toolbar">
        <span className="pv-pdoc__crumbs">{crumbs}</span>
        {item.running &&
          loaded &&
          doc!.actions.map((a) => (
            <Button key={a} size="xs" variant="outline" onClick={() => action(a)}>
              <CommandIcon name={commands.find((c) => c.id === a)?.icon} /> {title(a)}
            </Button>
          ))}
        {url && <ActionIconButton label="Open in browser" icon={<IconOpen />} size="xs" color="fg.subtle" onClick={() => openInBrowser(url)} />}
        <ActionIconButton label="Refresh" icon={<IconRescan />} size="xs" color="fg.subtle" disabled={loading || !item.running} onClick={() => fetchDoc(viewKey, tab.row)} />
      </div>
      {loading && doc && <ProgressBar value={null} size="xs" label={`Loading ${kicker}`} />}
      <div ref={scroll} className="pv-pdoc__scroll" data-stuck={(loaded && stuck) || undefined}>
        {loaded && (
          <div className="pv-pdoc__stuckwrap" aria-hidden="true">
            <div className="pv-pdoc__stuck">
              <PluginIcon name={doc!.icon ?? doc!.state?.icon} tone={doc!.tone ?? doc!.state?.tone} />
              <span className="pv-pspace__kicker">{kicker}</span>
              <span className="pv-pdoc__stuck-divider" />
              {pinned.length ? pinned.map((f) => (
                <span key={f.label} style={{ display: "inline-flex", gap: 4, alignItems: "center" }} title={`${f.label}: ${f.value ?? ""}`}>
                  <span className="pv-pdoc__stuck-label">{f.label}</span>
                  <FieldValue field={f} max={18} />
                </span>
              )) : <span>{heading.slice(0, 60)}</span>}
              <span style={{ flex: 1 }} />
              {branches.current && (
                <span title={`On branch ${branches.current}, created from this ticket`} style={{ display: "inline-flex" }}>
                  <IconBranch size={13} />
                </span>
              )}
              {url && <ActionIconButton label={`Open ${kicker} in browser (${hostOf(url)})`} icon={<IconOpen />} size="xs" color="fg.subtle" tabIndex={-1} onClick={() => openInBrowser(url)} />}
            </div>
          </div>
        )}
        <article className="pv-pdoc__col" aria-labelledby={`pv-pdoc-title-${tab.row}`} aria-busy={loading || undefined}>
          {/* Bart (design D): title and fields in a tinted band across the page, apart from the description */}
          <header className="pv-pdoc__band">
          <div className="pv-pdoc__kicker">
            <span>{kicker}</span>
            {doc?.state && (
              <TagChip color={STATUS_CHIP_COLOR}>
                <PluginIcon name={doc.state.icon} tone={doc.state.tone} size={12} /> {doc.state.label}
              </TagChip>
            )}
          </div>
          <h1 id={`pv-pdoc-title-${tab.row}`} className="pv-pdoc__title" tabIndex={-1}>
            {heading}
          </h1>
          {url && (
            <a className="pv-pdoc__link" href={url} title={url} target="_blank" rel="noopener noreferrer" onClick={(e) => (e.preventDefault(), openInBrowser(url))}>
              <IconOpen size={12} /> Open in browser <span className="pv-pdoc__host">{hostOf(url)}</span>
            </a>
          )}
          {item.running && loading && !doc && <FieldsSkeleton />}
          {ready && doc!.fields.length > 0 && (
            <dl className="pv-pdoc__fields">
              {doc!.fields.map((f) => (
                <FieldRow key={f.label} field={f} onOpen={item.running ? (row) => openTicket(viewKey, { row, title: f.value ?? row }) : undefined} />
              ))}
            </dl>
          )}
          {ready && youCount > 0 && (
            <button type="button" className="pv-pdoc__youchip" data-you-chip="" data-menu="" title={youCount > 1 ? "Go to the next mention of you" : "Go to the mention of you"} onClick={() => jumpToYou(1)}>
              <IconAt size={12} /> Mentions you · {youCount}
            </button>
          )}
          </header>
          {ready && <div ref={sentinel} style={{ height: 1 }} />}
          {!item.running ? (
            <Message icon={item.decl.icon} title={`${m.name} isn't running`} description={item.reason}>
              <Button size="xs" variant="outline" onClick={openPluginsPage}>
                Open plugins
              </Button>
            </Message>
          ) : !d || d.status === "idle" ? (
            <Message icon={item.decl.icon} title="Not loaded since the app started.">
              <Button size="xs" variant="outline" onClick={() => fetchDoc(viewKey, tab.row)}>
                Load
              </Button>
            </Message>
          ) : !doc ? (
            <TicketSkeleton label={kicker} />
          ) : doc.message ? (
            <Message icon={item.decl.icon} title={doc.message.title} description={doc.message.description}>
              {doc.message.action && (
                <Button size="xs" variant="outline" onClick={() => (doc.message!.action && commands.some((c) => c.id === doc.message!.action) ? action(doc.message!.action) : fetchDoc(viewKey, tab.row))}>
                  {title(doc.message.action)}
                </Button>
              )}
              {!doc.message.action && d.status === "failed" && (
                <Button size="xs" variant="outline" onClick={() => fetchDoc(viewKey, tab.row)}>
                  Refresh
                </Button>
              )}
            </Message>
          ) : (
            <>
              {d.stale && (
                <div style={{ marginTop: 12 }}>
                  <Alert status="warning">
                    Couldn't refresh: {d.stale.title.replace(/\.$/, "")}. Showing what was loaded at {new Date(d.at ?? 0).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
                  </Alert>
                </div>
              )}
              {branches.current ? (
                <div className="pv-pdoc__branch" data-current="">
                  <IconBranch size={13} /> <span>You're on branch <code>{branches.current}</code>, created from this ticket.</span>
                </div>
              ) : branches.others.length > 0 ? (
                <div className="pv-pdoc__branch">
                  <IconBranch size={13} />
                  <span>
                    Branch <code>{branches.others.slice(0, 2).join(", ")}</code>
                    {branches.others.length > 2 ? ` and ${branches.others.length - 2} more` : ""} {branches.others.length === 1 ? "was" : "were"} created from this ticket.
                  </span>
                </div>
              ) : null}
              {/* the description, then the ticket lists (Sub-tasks, linked issues) and comments under it, each after a divider (Bart) */}
              <div className="pv-pdoc__grid">
                <div className="pv-pdoc__section">
                  <h2>
                    <Eyebrow>Description</Eyebrow>
                  </h2>
                  {doc.body ? <Markdown text={doc.body} links={links} media={media} onPreview={(u, name) => showMedia(previewable.find((a) => a.url === u) ?? { name, url: u, kind: "image" })} /> : <p className="pv-pdoc__muted">No description.</p>}
                </div>
                {doc.sections.map(renderSection)}
              </div>
            </>
          )}
        </article>
        {preview && <MediaPreview item={preview} list={previewable.some((a) => a.url === preview.url) ? previewable : [preview]} media={media} onPick={setPreview} onClose={() => setPreview(null)} />}
      </div>
    </div>
  );
}

function Message({ icon, title, description, children }: { icon: SideViewItem["decl"]["icon"]; title: string; description?: string; children?: React.ReactNode }) {
  return (
    <div role="status" style={{ marginTop: 24 }}>
      <EmptyState icon={<PluginIcon name={icon} size={22} />} title={title} description={description}>
        {children}
      </EmptyState>
    </div>
  );
}

function FieldValue({ field: f, max }: { field: DetailField; max?: number }) {
  const v = f.value ?? "";
  const text = max && v.length > max ? `${v.slice(0, max - 1)}…` : v;
  if (f.kind === "person")
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
        <IconUser size={13} /> {text}
      </span>
    );
  if (f.kind === "time") return <span title={new Date(v).toLocaleString()}>{relTime(v)}</span>;
  if (f.badge)
    return (
      <span className="pv-pdoc__badge" data-tone={f.tone ?? "default"}>
        {f.icon && <PluginIcon name={f.icon} tone={null} size={11} />}
        {text}
      </span>
    );
  if (f.kind === "chips")
    return (
      <>
        {(f.chips ?? []).map((c) => (
          <TagChip key={c.label} color="kind.module.solid">
            {c.label}
          </TagChip>
        ))}
      </>
    );
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      {f.icon && <PluginIcon name={f.icon} tone={f.tone} size={13} />}
      {text}
    </span>
  );
}

/** A field; one that names another ticket (`open`: a parent, an epic) is a link opening it in a new tab of this workspace. */
function FieldRow({ field, onOpen }: { field: DetailField; onOpen?: (row: string) => void }) {
  return (
    <div className="pv-pdoc__field">
      <dt>{field.label}</dt>
      <dd>
        {field.open && onOpen ? (
          <a
            className="pv-pdoc__fieldlink"
            href="#"
            title={`Open ${field.open} in a new tab`}
            onClick={(e) => {
              e.preventDefault();
              onOpen(field.open!);
            }}
          >
            <FieldValue field={field} />
          </a>
        ) : (
          <FieldValue field={field} />
        )}
      </dd>
    </div>
  );
}

function Markdown({ text, links, media, onPreview }: { text: string; links: readonly string[]; media?: (url: string) => string | undefined; onPreview?: (url: string, name: string) => void }) {
  const html = useMemo(() => renderPluginMarkdown(text, links, media), [text, links, media]);
  return (
    <div
      className="pv-mdprev__body pv-pdoc__md"
      // plugin-mode markdown: no raw HTML, no images, links only to the plugin's own sites (lib/pluginMarkdown.ts)
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const pic = (e.target as HTMLElement).closest<HTMLElement>("[data-plugin-media]");
        if (pic) return onPreview?.(pic.dataset.pluginMedia!, pic.dataset.name ?? "Image");
        const a = (e.target as HTMLElement).closest("a");
        if (!a) return;
        e.preventDefault();
        if (a.hasAttribute("data-plugin-link")) openInBrowser(a.getAttribute("href")!);
      }}
    />
  );
}

const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`);

/**
 * A ticket's picture, video or recording, large, in the app (Bart 2026-12-15: no trip to Jira). ← / → move
 * between the ticket's files, Escape closes; "Open in browser" for anything the app can't play.
 */
function MediaPreview({ item, list, media, onPick, onClose }: { item: DetailAttachment; list: DetailAttachment[]; media: (url: string) => string | undefined; onPick: (a: DetailAttachment) => void; onClose: () => void }) {
  const at = Math.max(0, list.findIndex((a) => a.url === item.url));
  // which file failed to load (a new file starts fresh)
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = failedUrl === item.url;
  const setFailed = () => setFailedUrl(item.url);
  const go = (d: number) => list.length > 1 && onPick(list[(at + d + list.length) % list.length]!);
  // ← / → anywhere in the dialog (focus starts on its close button), but a focused player keeps its own seek keys
  useEffect(() => {
    if (list.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("video, audio, input, textarea, [contenteditable]")) return;
      e.preventDefault();
      onPick(list[(at + (e.key === "ArrowLeft" ? -1 : 1) + list.length) % list.length]!);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, list, onPick]);
  const src = media(item.url);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="cover" resizeId="plugin-media"
      title={item.name}
      description={`${item.kind === "image" ? "Picture" : item.kind === "video" ? "Video" : "Recording"}${list.length > 1 ? ` · ${at + 1} of ${list.length}` : ""}`}
      flush
      height="min(860px, 88vh)"
      footer={
        <>
          {list.length > 1 && (
            <>
              <Button size="xs" variant="outline" onClick={() => go(-1)}>
                <IconChevronLeft size={13} /> Previous
              </Button>
              <Button size="xs" variant="outline" onClick={() => go(1)}>
                Next <IconChevronRight size={13} />
              </Button>
            </>
          )}
          <span style={{ flex: 1 }} />
          <Button size="xs" variant="outline" onClick={() => openInBrowser(item.url)}>
            <IconOpen size={12} /> Open in browser
          </Button>
        </>
      }
    >
      <div className="pv-pmedia">
        {!src || failed ? (
          <EmptyState icon={<IconAttachment size={22} />} title="This file can't be shown here" description="The site didn't send it, or the app can't play this format. Open it in your browser instead." />
        ) : item.kind === "image" ? (
          <img key={src} src={src} alt={item.name} onError={setFailed} />
        ) : item.kind === "video" ? (
          <video key={src} src={src} controls autoPlay preload="metadata" onError={setFailed} />
        ) : (
          <audio key={src} src={src} controls autoPlay preload="metadata" onError={setFailed} />
        )}
      </div>
    </Modal>
  );
}
