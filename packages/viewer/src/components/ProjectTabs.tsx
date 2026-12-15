import { Box, Button, Flex, Modal, StateDot, Text, Tooltip } from "@rae/design-system";
import { IconBranch, IconClose, IconFolder } from "@rae/design-system/icons";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { saveCode } from "../lib/api.ts";
import { useCodeEditor } from "../lib/codeEditor.ts";
import { closeProject, switchTo, unsavedTexts, useClaudeTabStates, useOpenProjects, workspaceLabels } from "../lib/openProjects.ts";
import { projectName } from "../lib/paths.ts";
import { textHash } from "../lib/textHash.ts";
import { useExplorer } from "../store.ts";
import "./tabs.css";
import { useWheelScrollX } from "../lib/wheelScroll.ts";
import { groups } from "./menus/elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "./menus/fileMenu.tsx";
import { openMenu } from "./menus/menuHost.ts";


/** Projects with a script running (A7: one GET per open project every 5 s, only while two or more are open). */
function useScriptRoots(order: string[]): Set<string> {
  const [running, setRunning] = useState<Set<string>>(new Set());
  const key = order.join("\n");
  useEffect(() => {
    if (order.length < 2) return;
    let stop = false;
    const poll = async () => {
      const on = new Set<string>();
      await Promise.all(
        order.map(async (root) => {
          const r = await fetch(`/api/scripts?path=${encodeURIComponent(root)}`).then((x) => x.json() as Promise<{ runs?: { status: string }[] }>).catch(() => ({}) as { runs?: { status: string }[] });
          if (r.runs?.some((x) => x.status === "running")) on.add(root);
        }),
      );
      if (!stop) setRunning(on);
    };
    void poll();
    const t = setInterval(() => void poll(), 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return running;
}

const STATE_WORDS = { "needs-input": "Claude needs you", working: "Claude working", script: "script running" } as const;

/**
 * The open projects as tabs in the title bar (F1.2), in place of the folder switcher's button when
 * two or more are open. One click switches (a memory swap: lib/openProjects.ts); ✕, a middle click
 * or Delete closes (a confirm when files are unsaved). Manual activation: ←/→ move, Enter switches.
 */
export function ProjectTabs({ switcher }: { switcher: React.ReactNode }) {
  const order = useOpenProjects((s) => s.order);
  const active = useExplorer((s) => s.snapshot?.rootDir);
  const unsavedBg = useOpenProjects((s) => s.unsaved);
  const dirty = useCodeEditor((s) => s.dirty);
  const claude = useClaudeTabStates((s) => s);
  const scripts = useScriptRoots(order);
  const [closing, setClosing] = useState<string>();
  const strip = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState<string>();
  useWheelScrollX(strip);

  const unsavedOf = (root: string) => (root === active ? Object.keys(dirty) : (unsavedBg[root] ?? []));
  const stateOf = (root: string) => claude[root] ?? (scripts.has(root) ? ("script" as const) : undefined);

  // the active tab scrolled into view on every switch and resize; the clipped edges fade (D8). The strip
  // never gets narrower than the active tab, so that one is always shown whole.
  const [size, setSize] = useState<{ min: number; natural: number }>();
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const measure = () => {
      const tab = el.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab) {
        const natural = Math.ceil([...el.children].reduce((n, c) => n + c.getBoundingClientRect().width, 0));
        setSize((p) => (p?.min === tab.offsetWidth && p.natural === natural ? p : { min: tab.offsetWidth, natural }));
        const left = tab.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
        if (left < el.scrollLeft) el.scrollLeft = left;
        else if (left + tab.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = left + tab.offsetWidth - el.clientWidth;
      }
      onScroll();
    };
    const onScroll = () => {
      const l = el.scrollLeft > 1;
      const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setFade(l && r ? "both" : l ? "left" : r ? "right" : undefined);
    };
    measure();
    el.addEventListener("scroll", onScroll);
    const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    ro?.observe(el);
    for (const t of el.children) ro?.observe(t);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [active, order.length]);

  const askClose = (root: string) => (unsavedOf(root).length ? setClosing(root) : void closeProject(root));

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const tabs = [...(strip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const i = tabs.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : undefined;
    if (to !== undefined) {
      e.preventDefault();
      tabs[(to + tabs.length) % tabs.length]?.focus();
    } else if (e.key === "Delete") {
      e.preventDefault();
      askClose(order[i]!);
    }
  };

  if (order.length < 2) return <>{switcher}</>;
  return (
    <Flex align="center" flex="0 100 auto" minW="0">
      <div ref={strip} className="rae-tabstrip rae-projtabs" role="tablist" aria-label="Open projects" data-fade={fade} style={size && { minWidth: size.min, width: size.natural }} onKeyDown={onKey}>
        {order.map((root) => {
          const selected = root === active;
          const unsaved = unsavedOf(root);
          const state = stateOf(root);
          const ws = workspaceLabels.of(root);
          const name = ws ? ws.title : projectName(root);
          const label = `${ws ? `${ws.title}, thread of ${ws.project}` : name}${state ? `, ${STATE_WORDS[state]}` : ""}${unsaved.length ? ", unsaved changes" : ""}`;
          const tip = `${root}${unsaved.length ? `\nUnsaved: ${unsaved.map((f) => f.split("/").pop()).join(", ")}` : state ? `\n${STATE_WORDS[state]}` : ""}`;
          return (
            <Tooltip key={root} content={<span style={{ whiteSpace: "pre-line" }}>{tip}</span>}>
              <div
                role="tab"
                className="rae-ttab"
                aria-selected={selected}
                aria-label={label}
                tabIndex={selected ? 0 : -1}
                data-claude={state}
                data-unsaved={unsaved.length ? "true" : undefined}
                onClick={() => void switchTo(root)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), void switchTo(root))}
                onAuxClick={(e) => e.button === 1 && askClose(root)}
                onContextMenu={(e) => {
                  const i = order.indexOf(root);
                  openMenu(
                    e,
                    groups(
                      selected ? [] : [{ type: "item", value: "open", label: "Switch to it", onSelect: () => void switchTo(root) }],
                      [
                        { type: "item", value: "close", label: "Close", onSelect: () => askClose(root) },
                        { type: "item", value: "close-others", label: "Close others", disabled: order.length < 2, onSelect: () => order.filter((r) => r !== root).forEach(askClose) },
                        { type: "item", value: "close-right", label: "Close to the right", disabled: i === order.length - 1, onSelect: () => order.slice(i + 1).forEach(askClose) },
                        { type: "item", value: "close-all", label: "Close all", onSelect: () => [...order].forEach(askClose) },
                      ],
                      [pathCopySubmenu(root, { root }), ...revealEntries(root)],
                    ),
                    name,
                  );
                }}
              >
                <Box as="span" color="fg.subtle" display="inline-flex">
                  {ws ? <IconBranch size={14} /> : <IconFolder size={14} />}
                </Box>
                {ws && <span className="rae-ttab__muted">{ws.project}</span>}
                <span className="rae-ttab__name">{name}</span>
                {state && <StateDot state={state} size={6} />}
                <button
                  type="button"
                  className="rae-ttab__end"
                  tabIndex={-1}
                  aria-label={`Close ${name}`}
                  data-unsaved={unsaved.length ? "" : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    askClose(root);
                  }}
                >
                  <span className="rae-ttab__dot" />
                  <IconClose size={12} className="rae-ttab__x" />
                </button>
              </div>
            </Tooltip>
          );
        })}
      </div>
      {switcher}
      <CloseConfirm root={closing} files={closing ? unsavedOf(closing) : []} onDone={() => setClosing(undefined)} />
    </Flex>
  );
}

/** Close with unsaved files (D23): Cancel (default) · Discard · Save all and close. */
function CloseConfirm({ root, files, onDone }: { root?: string; files: string[]; onDone: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const name = root ? projectName(root) : "";
  const shown = useMemo(() => files.slice(0, 6), [files]);
  const saveAll = async () => {
    if (!root) return;
    setBusy(true);
    try {
      for (const f of unsavedTexts(root)) {
        const r = await saveCode(root, f.file, f.text, textHash(f.base));
        if (!r.saved) {
          useExplorer.getState().notify(`Couldn't save ${f.file.split("/").pop()}: ${r.conflict ? "it changed on disk" : (r.error ?? "unknown error")}`);
          return;
        }
      }
      onDone();
      await closeProject(root);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={!!root}
      onOpenChange={(o) => !o && onDone()}
      size="sm"
      title={`Close ${name}?`}
      initialFocusEl={cancel}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button ref={cancel} size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button size="sm" variant="outline" color="diff.removed.fg" onClick={() => (onDone(), root && void closeProject(root))}>
            Discard
          </Button>
          <Button size="sm" colorPalette="accent" loading={busy} onClick={() => void saveAll()}>
            Save all and close
          </Button>
        </Flex>
      }
    >
      <Text fontSize="sm" mb="2">
        These files have unsaved changes:
      </Text>
      <Box as="ul" fontFamily="mono" fontSize="xs" color="fg.muted" pl="4">
        {shown.map((f) => (
          <li key={f}>{f}</li>
        ))}
        {files.length > shown.length && <li>and {files.length - shown.length} more</li>}
      </Box>
    </Modal>
  );
}
