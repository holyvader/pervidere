import { copyText, groups as menuGroups } from "../menus/menuParts.ts";
import "../views/endpoints.css";
import { answerLeaving, dropThemeDraft, editTheme, saveThemeDraft, useThemeDraft } from "../../lib/themeDraft.ts";
import {
  type AppTheme,
  Box,
  BUILT_IN_THEMES,
  Button,
  ColorField,
  deleteCustomTheme,
  duplicateTheme,
  Flex,
  Input,
  getAppTheme,
  isDark,
  isOptionalColorKey,
  Modal,
  optionalDefaults,
  type ThemeColors,
  TagChip,
  parseThemeFile,
  saveCustomTheme,
  SegmentedControl,
  setAppTheme,
  Text,
  Textarea,
  THEME_COLOR_FIELDS,
  THEME_COLOR_GROUPS,
  type ThemeColorGroup,
  themeFile,
  themeWarnings,
  useAppThemes,
  NoticeCard,
} from "@pervidere/design-system";
import { CovChip } from "../coverage/CovGlyph.tsx";
import { IconAgent, IconCopy, IconDownload, IconEdit, IconLogpoint, IconPlus, IconTrash, IconUpload } from "@pervidere/design-system/icons";
import { type MouseEvent as ReactMouseEvent, useEffect, useRef, useState } from "react";
import { EditorPreview } from "./EditorColours.tsx";
import { PluginIcon } from "../plugins/pluginIcon.tsx";
import { STATUS_CHIP_COLOR } from "../plugins/toneColor.ts";
import "../plugins/pluginView.css";
import { StateBadge } from "../contracts/StateBadge.tsx";
import "../contracts/contracts.css";
import { StatusIcon } from "../tests/StatusIcon.tsx";
import { useExplorer } from "../../store.ts";
import "../compare/baseCompare.css";
import "../debug/debug.css";
import "./settings.css";
import "../views/preview.css";
import { openMenu } from "../../lib/menuHost.ts";
import { useAiName, useEngine } from "../../lib/agent.ts";
import { openAiTheme } from "../../lib/aiTheme.ts";
import { useOnLeave } from "../../lib/onLeave.ts";
import { ChangeThemeBox } from "./AiTheme.tsx";
import { ShapePicker } from "./ShapePicker.tsx";
import { aiThemeEntry, colorGroupMenu, colorRowMenu, leaveThemeMenu, newThemeMenu, themeEditorMenu } from "./themeMenus.tsx";

/** A theme drawn small: its toolbar, a panel with text, a line of code in its colours. */
function ThemeSwatch({ theme }: { theme: AppTheme }) {
  const c = theme.colors;
  return (
    <div className="pv-theme-tile__art" aria-hidden style={{ background: c.background, borderColor: c.border }}>
      <div className="pv-theme-tile__bar" style={{ background: c.sidebar, borderColor: c.border }} />
      <div className="pv-theme-tile__body">
        <div className="pv-theme-tile__side" style={{ borderColor: c.border }}>
          <i style={{ background: c.text, opacity: 0.8 }} />
          <i style={{ background: c.text, opacity: 0.45 }} />
          <i style={{ background: c.text, opacity: 0.45 }} />
        </div>
        <div className="pv-theme-tile__code" style={{ background: c.code }}>
          <span>
            <i style={{ background: c.keyword, width: 12 }} />
            <i style={{ background: c.name, width: 16 }} />
            <i style={{ background: c.punctuation, width: 4 }} />
          </span>
          <span>
            <i style={{ background: c.type, width: 14 }} />
            <i style={{ background: c.string, width: 20 }} />
          </span>
          <span>
            <i style={{ background: c.comment, width: 26, opacity: 0.8 }} />
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * A ticket drawn small with the real plugin-view classes, so it shows the issue colours the theme
 * in use (or the one being edited) sets: header band, status badge, priority pills, status icons,
 * a link badge.
 */
/** The Changes group's seed as the compare view shows it: the "vs master" chip (diff.master tokens, live). */
/** The Interface group's shapes: a selected tab beside another, a switch, the active view's hexagon, your message. */
function InterfaceSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  return (
    <div className="pv-theme-interface" data-theme-sample="Interface" aria-label="Interface sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu}>
      <div className="pv-theme-interface__tabs">
        <span className="pv-ttab" aria-selected="true">Selected</span>
        <span className="pv-ttab">Other tab</span>
      </div>
      <div className="pv-theme-interface__switch" inert>
        <SegmentedControl label="Sample switch" value="a" options={[{ value: "a", label: "Open files" }, { value: "b", label: "This file" }]} onValueChange={() => {}} />
      </div>
      <div className="pv-theme-interface__row">
        <span className="pv-hexview" />
        <span className="pv-theme-interface__you pv-cut pv-cut--mirror">Your message</span>
        <span>
          <mark className="pv-theme-interface__found">found</mark> <mark className="pv-theme-interface__found" data-current="">found</mark>
        </span>
      </div>
    </div>
  );
}

function ChangesSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  return (
    <div className="pv-theme-changes" aria-label="Changes sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu}>
      <span className="pv-base-chip">
        vs master <code>1a2b3c4</code>
      </span>
    </div>
  );
}

function IssueSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  return (
    <div className="pv-theme-issue" aria-label="Issue tracker sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu}>
      <header className="pv-pdoc__band pv-theme-issue__band">
        <div className="pv-pdoc__kicker">
          <span>ABC-42</span>
          <TagChip color={STATUS_CHIP_COLOR}>
            <PluginIcon name="issues" tone="warning" size={12} /> In Progress
          </TagChip>
        </div>
        <div className="pv-theme-issue__title">Checkout total is off by one cent</div>
        <div className="pv-theme-issue__pills">
          <span className="pv-pdoc__badge" data-tone="danger">Urgent</span>
          <span className="pv-pdoc__badge" data-tone="warning">High</span>
          <span className="pv-pdoc__badge" data-tone="success">Low</span>
          <span className="pv-pdoc__badge" data-tone="default">Medium</span>
        </div>
      </header>
      <div className="pv-pdoc__md pv-theme-issue__body">
        <span className="pv-theme-issue__row">
          {(
            [
              ["circle", "default", "To do"],
              ["issues", "warning", "Doing"],
              ["check", "success", "Done"],
              ["error", "danger", "Blocked"],
            ] as const
          ).map(([icon, tone, label]) => (
            <span key={label}>
              <PluginIcon name={icon} tone={tone} size={12} /> {label}
            </span>
          ))}
        </span>
        <span>
          See{" "}
          <a data-plugin-link href="#" onClick={(e) => e.preventDefault()} tabIndex={-1}>
            the design doc
          </a>
        </span>
      </div>
    </div>
  );
}

/**
 * A few test rows drawn small with the real Tests classes (the side panel's rows and the detail's
 * status badges), so they show the Tests & coverage colours of the theme in use: passed, failed,
 * skipped, running.
 */
function TestsSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  const rows = [
    ["passed", "adds two numbers", "4 ms"],
    ["failed", "rounds the total", "12 ms"],
    ["skipped", "talks to the server", ""],
    ["running", "loads the cart", ""],
  ] as const;
  return (
    <div className="pv-theme-tests" aria-label="Tests sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu}>
      {rows.map(([st, name, ms]) => (
        <div key={st} className="pv-tests__row" data-st={st}>
          <StatusIcon status={st} />
          <span className="pv-tests__name" data-mode={st === "skipped" ? "skip" : undefined}>
            {name}
          </span>
          {ms && <span className="pv-tests__dur">{ms}</span>}
        </div>
      ))}
      <div className="pv-theme-tests__badges">
        <span className="pv-testsws__status" data-st="passed">
          <StatusIcon status="passed" /> Passed
        </span>
        <span className="pv-testsws__status" data-st="failed">
          <StatusIcon status="failed" /> Failed
        </span>
      </div>
    </div>
  );
}

/**
 * The coverage lens drawn small (D16): four code lines with the lens's strips and tints in the theme's
 * coverage colours, and the chips, so a change shows at once.
 */
function CoverageSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  const lines = [
    ["covered", "const total = sum(items);"],
    ["partial", "if (coupon) apply(coupon);"],
    ["missed", "audit(total);"],
    ["none", "export type Cart = Item[];"],
  ] as const;
  return (
    <div className="pv-theme-cov" aria-label="Coverage sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu}>
      {lines.map(([st, code]) => (
        <div key={st} className="pv-theme-cov__line" data-cov-row={st === "none" ? undefined : st} data-cov={st}>
          <span className="pv-cov-strip" data-cov={st} aria-hidden />
          <span>{code}</span>
        </div>
      ))}
      <div className="pv-theme-cov__chips">
        <CovChip state="covered" text="100%" />
        <CovChip state="partial" text="1 of 2" />
        <CovChip state="missed" text="0×" />
        <CovChip state="none" text="not measured" />
      </div>
      {/* comparing two runs (F18): gained and lost */}
      <div className="pv-theme-cov__delta">
        <span data-delta="gained">
          <span className="pv-cdelta" data-delta="gained">▲</span> gained 63.6% → 90.9%
        </span>
        <span data-delta="lost">
          <span className="pv-cdelta" data-delta="lost">▼</span> lost 1× → 0×
        </span>
      </div>
    </div>
  );
}

/**
 * Live preview's address bar drawn small with its real classes (preview.css): the four address
 * tags and the connection dot's three states, in the theme's Live preview colours.
 */
function PreviewSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  return (
    <div className="pv-theme-preview" aria-label="Live preview sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu}>
      {(["connected", "starting", "failed"] as const).map((st, i) => (
        <div key={st} className="pv-addr" style={{ maxWidth: "none", pointerEvents: "none" }}>
          <span className="pv-addr__chip" data-tag={i + 1}>
            {["PL", "CZ", "dev"][i]}
          </span>
          <span className="pv-addr__show">
            <span className="pv-addr__host">{["itkpl.ca.local:3000", "itkcz.ca.local:3000", "localhost:3000"][i]}</span>
            <span className="pv-addr__path">/offers</span>
          </span>
          <span className="pv-addr__dot" data-state={st} />
        </div>
      ))}
      <div style={{ display: "flex", gap: 6 }}>
        {[1, 2, 3, 4].map((t) => (
          <span key={t} className="pv-addr__chip" data-tag={t}>
            Tag {t}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The Endpoints section's method chips and badges drawn small with their real classes (endpoints.css). */
function ApiCallsSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  const rows: [string, "read" | "write" | "delete", string, "server" | "client" | "both", "load" | "event"][] = [
    ["GET", "read", "/trips/{id}", "both", "load"],
    ["POST", "write", "/trips/{id}/bookings", "client", "event"],
    ["DELETE", "delete", "/trips/{id}", "server", "event"],
  ];
  return (
    <div className="pv-theme-preview pv-endpoints" aria-label="API calls sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu} style={{ margin: "8px 0 0" }}>
      {rows.map(([m, tone, url, side, when]) => (
        <div key={m} className="pv-endpoints__row" style={{ pointerEvents: "none" }}>
          <span className="pv-endpoints__method" data-tone={tone}>
            {m}
          </span>
          <span className="pv-endpoints__url">{url}</span>
          <span className="pv-endpoints__badge" data-side={side}>
            {side === "both" ? "server + client" : side}
          </span>
          <span className="pv-endpoints__when" data-when={when}>
            {when === "load" ? "on load" : "on action"}
          </span>
        </div>
      ))}
    </div>
  );
}

/** The Contracts view's badges with their real classes (contracts.css). */
function ContractsSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  return (
    <div className="pv-theme-preview" aria-label="Contracts sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu} style={{ margin: "8px 0 0" }}>
      {(["tested", "broken", "noproof", "assumed"] as const).map((s) => (
        <StateBadge key={s} state={s} />
      ))}
    </div>
  );
}

/** The debugger's marks: a breakpoint, a logpoint and its badge, the paused bar's look (debug.css). */
function DebuggerSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  return (
    <div className="pv-theme-preview" aria-label="Debugger sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu} style={{ margin: "8px 0 0", flexDirection: "row", alignItems: "center", gap: 10 }}>
      <span className="pv-dbg-sample__bp" />
      <IconLogpoint size={12} className="pv-dbg__lpicon" />
      <span className="pv-dbg__lpbadge">logpoint</span>
      <span className="pv-dbg-sample__paused">Paused</span>
    </div>
  );
}

/** The four kinds of notification, with the real card. */
function NoticesSample({ onContextMenu }: { onContextMenu?: (e: ReactMouseEvent) => void }) {
  return (
    <div className="pv-theme-preview" aria-label="Notifications sample" role="img" data-menu="" tabIndex={-1} onContextMenu={onContextMenu} style={{ margin: "8px 0 0", gap: 6 }}>
      <NoticeCard kind="done">Attached a ticket</NoticeCard>
      <NoticeCard kind="info">Already checked out</NoticeCard>
      <NoticeCard kind="warning">Another flow is running</NoticeCard>
      <NoticeCard kind="failed">Couldn't save the file</NoticeCard>
    </div>
  );
}

/** What each optional group is for, under its title in the editor. */
const GROUP_HINT: Partial<Record<ThemeColorGroup, string>> = {
  Changes: "Comparing a change with the base branch in place. Added, changed and removed keep the diagram palette's colours.",
  "Git log": "The Git panel's commit-graph lanes, and git blame's annotations in the Code view by age (newest, middle, oldest). Unset colours keep the default look; any colour is kept readable on the background.",
  "Issue trackers": "Jira, Linear and other plugin ticket views. Unset colours keep the default look.",
  "API calls": "The method chips of a route's endpoints (Call tree and Render tree of a route): reads (GET), writes (POST, PUT, PATCH) and DELETE. Unset colours keep the default look.",
  Contracts: "The Contracts view, its side panel item and the status bar: a line that is checked or tested, broken, without proof, or assumed. Unset colours keep the default look.",
  Debugger: "Breakpoints and logpoints in the Code view and the Debug panel, and where the code is paused (the line, its arrow, the bar over the Live preview). Unset colours keep the default look.",
  Notifications: "The messages at the bottom of the window: the icon's colour for done, information (unset: the accent), a warning and a failure, whose whole card is tinted. Unset colours keep the default look.",
  Projects: "The Projects panel's badges: where a worktree came from (a Jira or Linear ticket, an assistant's thread, a parallel step), and what runs there now. Unset colours keep the default look.",
  "Live preview": "The Live preview address bar: the connection dot (connected, starting, can't connect) and the named addresses' tags. Unset colours keep the default look.",
  "Tests & coverage": "The Tests workspace, the test bar, run markers in the gutter, the status item, the coverage lens (covered, not covered, partly covered, not measured) and comparing two runs (gained, lost). Unset colours keep the default look.",
};

/**
 * The themes as tiles, dark, light, then custom: a click applies one. A custom tile edits on its
 * pencil; "New theme" starts one from the theme in use, "New theme with …" asks an assistant for one.
 */
export function ThemePicker({ onEdit, note, onNote }: { onEdit: (id: string) => void; note?: string; onNote: (message?: string) => void }) {
  const { custom, contributed, active, sync, light, dark } = useAppThemes();
  const engine = useEngine();
  const ai = useAiName();
  const groups: [string, AppTheme[]][] = [
    ["Dark", BUILT_IN_THEMES.filter((t) => t.mode === "dark")],
    ["Light", BUILT_IN_THEMES.filter((t) => t.mode === "light")],
    // the plugins that are on (D7): read-only, named by their plugin
    ...(contributed.length ? [["Plugins", contributed] as [string, AppTheme[]]] : []),
    ["Custom", custom],
  ];
  // a note about the other mode is out of date once that mode shows
  const shownMode = active.mode;
  const lastMode = useRef(shownMode);
  useEffect(() => {
    if (lastMode.current !== shownMode && note?.includes("shows when the system")) onNote(undefined);
    lastMode.current = shownMode;
  }, [shownMode, note, onNote]);
  /** A click: applied; following the system, its mode's pick (said, when that mode isn't showing). */
  const pick = (t: AppTheme) => {
    setAppTheme(t.id);
    onNote(sync && t.mode !== active.mode ? `${t.label} is now the ${t.mode} theme: it shows when the system is ${t.mode}.` : undefined);
  };
  const create = () => {
    const t = duplicateTheme(active, `${active.label} (custom)`);
    saveCustomTheme(t);
    setAppTheme(t.id);
    onEdit(t.id);
  };
  return (
    <Box px="5" pb="2">
      {note && (
        <Flex role="status" align="flex-start" gap="2" mt="1" mb="1" p="2.5" rounded="l2" bg="selection.rowBg" fontSize="note" color="fg">
          <Text flex="1">{note}</Text>
          <button type="button" className="pv-theme-note__close" aria-label="Dismiss" onClick={() => onNote(undefined)}>
            ×
          </button>
        </Flex>
      )}
      {groups.map(([group, themes]) => (
        <Box key={group} mt="2">
          <Text fontSize="note" color="fg.subtle" mb="1.5">
            {group}
          </Text>
          <div className="pv-theme-grid" role="radiogroup" aria-label={`${group} themes`}>
            {themes.map((t) => {
              const chosen = t.id === active.id;
              const slot = sync && (t.id === light || t.id === dark);
              return (
                <div
                  key={t.id}
                  className="pv-theme-tile"
                  data-chosen={chosen || undefined}
                  onContextMenu={(e) =>
                    openMenu(
                      e,
                      menuGroups(
                        [
                          { type: "item", value: "apply", label: "Apply", disabled: chosen, onSelect: () => pick(t) },
                          ...(group === "Custom" ? [{ type: "item" as const, value: "edit", label: "Edit", icon: <IconEdit size={14} />, onSelect: () => (setAppTheme(t.id), onEdit(t.id)) }] : []),
                          {
                            type: "item",
                            value: "dup",
                            label: "Duplicate",
                            icon: <IconCopy size={14} />,
                            onSelect: () => {
                              const d = duplicateTheme(t, `${t.label} (custom)`);
                              saveCustomTheme(d);
                              setAppTheme(d.id);
                              onEdit(d.id);
                            },
                          },
                        ],
                        [
                          { type: "item", value: "export", label: "Export file", icon: <IconDownload size={14} />, onSelect: () => downloadTheme(t) },
                          { type: "item", value: "copy", label: "Copy JSON", onSelect: () => copyText(themeFile(t), "the theme") },
                        ],
                        [aiThemeEntry(t)],
                      ),
                      t.label,
                    )
                  }
                >
                  <button type="button" role="radio" aria-checked={chosen} className="pv-theme-tile__pick" title={t.plugin ? `${t.label} · from ${t.plugin.name}` : (t.hint ?? t.label)} onClick={() => pick(t)}>
                    <ThemeSwatch theme={t} />
                    <span className="pv-theme-tile__name">
                      {t.label}
                      {slot && <span className="pv-theme-tile__slot"> · {t.mode === "dark" ? "Dark" : "Light"} pick</span>}
                      {t.plugin && <span className="pv-theme-tile__slot pv-theme-tile__plugin">{t.plugin.name}</span>}
                    </span>
                  </button>
                  {group === "Custom" && (
                    <button type="button" className="pv-theme-tile__edit" aria-label={`Edit ${t.label}`} title="Edit" onClick={() => (setAppTheme(t.id), onEdit(t.id))}>
                      <IconEdit size={12} />
                    </button>
                  )}
                </div>
              );
            })}
            {group === "Custom" && (
              <button type="button" className="pv-theme-tile pv-theme-tile--new" onClick={create} onContextMenu={(e) => openMenu(e, () => newThemeMenu(create), "New theme")}>
                <IconPlus size={14} />
                <span>New theme</span>
                <span className="pv-theme-tile__hint">from {active.label}</span>
              </button>
            )}
            {group === "Custom" && engine && (
              <button type="button" className="pv-theme-tile pv-theme-tile--new" onClick={() => openAiTheme()} onContextMenu={(e) => openMenu(e, () => newThemeMenu(create), "New theme")}>
                <IconAgent size={14} />
                <span>New theme with {ai}</span>
                <span className="pv-theme-tile__hint">from your words</span>
              </button>
            )}
          </div>
        </Box>
      ))}
    </Box>
  );
}

/** Saves a theme file (`<name>.pv-theme.json`) through the browser's download. */
function downloadTheme(theme: AppTheme) {
  const url = URL.createObjectURL(new Blob([themeFile(theme)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${theme.label.replace(/[^\w.-]+/g, "-").replace(/^-|-$/g, "") || "theme"}.pv-theme.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Adds a theme from a file (ours, or a VS Code colour theme's .json) or pasted text. Colours a file
 * of ours leaves out come from its mode's default theme, and the notice says which.
 */
export function ThemeImportForm({ onAdded, onClose }: { onAdded: (message: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const fileRef = useRef<HTMLInputElement>(null);
  const add = (source: string) => {
    if (new TextEncoder().encode(source).length > 1024 * 1024) return setError("Choose a theme smaller than 1 MiB.");
    const r = parseThemeFile(source);
    if ("error" in r) return setError(r.error);
    saveCustomTheme(r.theme);
    setAppTheme(r.theme.id);
    onAdded(`Added “${r.theme.label}” and switched to it.${r.filled.length ? ` Not in the file, so taken from ${r.theme.mode === "dark" ? "Graphite" : "Paper"}: ${r.filled.map((k) => THEME_COLOR_FIELDS.find((f) => f.key === k)?.label ?? k).join(", ")}.` : ""}`);
    onClose();
  };
  return (
    <Box mx="5" mb="3" p="3" rounded="l2" borderWidth="1px" borderColor="border" bg="bg.subtle" role="group" aria-label="Import a theme">
      <Flex align="center" gap="2" mb="2">
        <Text flex="1" fontSize="note" color="fg.muted">
          A theme file from here, or a VS Code colour theme (.json)
        </Text>
        <input
          ref={fileRef}
          type="file"
          accept=".json,.jsonc,application/json"
          hidden
          aria-label="Theme file"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f && f.size > 1024 * 1024) return setError("Choose a theme smaller than 1 MiB.");
            if (f) void f.text().then(add, () => setError("Could not read this theme."));
          }}
        />
        <Button size="2xs" variant="outline" rounded="l2" onClick={() => fileRef.current?.click()}>
          <IconUpload size={12} /> Choose file…
        </Button>
      </Flex>
      <Textarea
        autoFocus
        size="xs"
        fontFamily="mono"
        rows={5}
        bg="bg"
        placeholder="…or paste it here"
        maxLength={1024 * 1024}
        aria-label="Theme JSON"
        value={text}
        onChange={(e) => (setText(e.currentTarget.value), setError(undefined))}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      />
      {error && (
        <Text fontSize="note" color="red.fg" mt="1" role="alert">
          {error}
        </Text>
      )}
      <Flex gap="2" mt="2" justify="flex-end">
        <Button size="2xs" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="2xs" colorPalette="accent" disabled={!text.trim()} onClick={() => add(text)}>
          Add theme
        </Button>
      </Flex>
    </Box>
  );
}

/**
 * A custom theme's colours: name, the interface's seeds, the code's, a code sample. The app shows a
 * change at once (once a frame); Save keeps it (lib/themeDraft.ts). The buttons stay under what
 * scrolls. Contrast problems are listed by the sample.
 */
export function ThemeEditor({ id, onDone, onEdit }: { id: string; onDone: (message?: string) => void; onEdit?: (id: string) => void }) {
  const { custom } = useAppThemes();
  const draft = useThemeDraft((s) => (s.draft?.id === id ? s.draft : undefined));
  // a new theme an assistant made: nothing is stored yet (IDE-210)
  const fresh = useThemeDraft((s) => !!s.fresh && s.draft?.id === id);
  const saved = custom.find((t) => t.id === id) ?? (fresh ? draft : undefined);
  const asking = useThemeDraft((s) => !!s.leaving);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // gone some other way than through the question: what isn't saved doesn't stay on screen
  useOnLeave(dropThemeDraft);
  if (!saved)
    return (
      <Box px="5" py="4">
        <Text color="fg.muted">This theme was deleted.</Text>
        <Button mt="3" size="xs" variant="outline" onClick={() => onDone()}>
          Back to themes
        </Button>
      </Box>
    );
  const theme = draft ?? saved;
  const changed = !!draft;
  const warnings = themeWarnings(theme.colors);
  const defaults = optionalDefaults(theme);
  const sampleMenu = (group: ThemeColorGroup, title = `${group} sample`) => (e: ReactMouseEvent) =>
    openMenu(
      e,
      () =>
        colorGroupMenu(group, theme.colors, defaults, () => {
          const colors: Partial<ThemeColors> = { ...theme.colors };
          for (const f of THEME_COLOR_FIELDS) if (f.group === group) delete colors[f.key];
          update({ colors: colors as ThemeColors });
        }),
      title,
    );
  const update = (patch: Partial<AppTheme>) => {
    // (the newest draft: a colour field can report twice before the next render)
    editTheme({ ...(useThemeDraft.getState().draft ?? saved), ...patch });
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(themeFile(theme));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      useExplorer.getState().notify("Couldn't copy the theme", "failed");
    }
  };
  const remove = () => {
    dropThemeDraft();
    deleteCustomTheme(theme.id);
    onDone(`Deleted “${saved.label}”: back to ${getAppTheme().label}.`);
  };
  const actions = {
    save: () => {
      saveThemeDraft();
      const shown = getAppTheme().mode;
      onDone(fresh ? `Saved “${theme.label}”${getAppTheme().id === id ? " and switched to it" : `: it shows when the system is ${shown === "dark" ? "light" : "dark"}`}.` : undefined);
    },
    cancel: () => (dropThemeDraft(), onDone()),
    // the copy has the changes; the theme itself stays as it's saved
    duplicate: () => {
      const t = duplicateTheme(theme);
      dropThemeDraft();
      saveCustomTheme(t);
      setAppTheme(t.id);
      onEdit?.(t.id);
    },
    exportFile: () => downloadTheme(theme),
    copy: () => void copy(),
    remove,
  };
  return (
    <Flex direction="column" flex="1" minW="0" minH="0" fontSize="body" aria-label={`Edit theme ${theme.label}`} role="group">
      <Box flex="1" minH="0" overflowY="auto" px="5" pt="4" pb="4" data-theme-scroll="">
      <Text textStyle="panelLabel" color="fg.subtle" pb="1">
        Appearance › Edit theme
      </Text>
      <Flex align="center" gap="3" minH="48px">
        <Input size="xs" flex="1" aria-label="Theme name" value={theme.label} maxLength={40} onChange={(e) => update({ label: e.currentTarget.value })} />
        <Text fontSize="note" color="fg.subtle" whiteSpace="nowrap">
          {isDark(theme.colors.background) ? "Dark" : "Light"} theme
        </Text>
      </Flex>
      <ChangeThemeBox id={id} />
      <Flex gap="6" align="flex-start" wrap="wrap">
        <Box flex="1 1 250px" minW="0">
          {THEME_COLOR_GROUPS.map((group) => (
            // the group's title, hint and gaps: the group's menu (tester L1); its rows have their own
            <Box key={group} mt="2" data-theme-group={group} onContextMenu={sampleMenu(group, group)}>
              <Text fontSize="note" color="fg.subtle" mb="1">
                {group}
              </Text>
              {GROUP_HINT[group] && (
                <Text fontSize="note" color="fg.subtle" mb="1">
                  {GROUP_HINT[group]}
                </Text>
              )}
              {group === "Interface" && <ShapePicker value={theme.shape} onValueChange={(shape) => update({ shape })} />}
              {/* only the Cut shape has a cut edge to colour */}
              {THEME_COLOR_FIELDS.filter((f) => f.group === group && (f.key !== "edgeCut" || (theme.shape ?? "cut") === "cut")).map((f) => {
                const optional = isOptionalColorKey(f.key);
                const set = theme.colors[f.key] !== undefined;
                const value = theme.colors[f.key] ?? (isOptionalColorKey(f.key) ? defaults[f.key] : "");
                const resetRow = () => {
                  const colors: Partial<ThemeColors> = { ...theme.colors };
                  delete colors[f.key];
                  update({ colors: colors as ThemeColors });
                };
                return (
                  <Flex key={f.key} align="center" gap="4" minH="34px" data-menu="" tabIndex={-1} aria-label={`${f.label} colour`} onContextMenu={(e) => openMenu(e, () => colorRowMenu(f, value, optional && set ? resetRow : undefined), f.label)}>
                    <Text flex="1" minW="0">
                      {f.label}
                      {optional && !set && (
                        <Text as="span" ml="1.5" fontSize="note" color="fg.subtle">
                          default
                        </Text>
                      )}
                    </Text>
                    {optional && set && (
                      <Button
                        size="2xs"
                        variant="ghost"
                        color="fg.subtle"
                        aria-label={`Reset ${f.label} to the default`}
                        onClick={resetRow}
                      >
                        Reset
                      </Button>
                    )}
                    <ColorField label={f.label} value={value} onValueChange={(hex) => update({ colors: { ...theme.colors, [f.key]: hex } })} />
                  </Flex>
                );
              })}
            </Box>
          ))}
        </Box>
        <Box flex="1 1 250px" minW="0" mt="2" position="sticky" top="2">
          {/* "Sample" and the code sample: the Code group's menu (tester L1) */}
          <Box data-theme-sample="Code" onContextMenu={sampleMenu("Code")}>
            <Text fontSize="note" color="fg.subtle" mb="1">
              Sample
            </Text>
            <Box mx="-5">
              <EditorPreview lang="script" appColours />
            </Box>
          </Box>
          <InterfaceSample onContextMenu={sampleMenu("Interface")} />
          <ChangesSample onContextMenu={sampleMenu("Changes")} />
          <IssueSample onContextMenu={sampleMenu("Issue trackers")} />
          <TestsSample onContextMenu={sampleMenu("Tests & coverage")} />
          <CoverageSample onContextMenu={sampleMenu("Tests & coverage")} />
          <PreviewSample onContextMenu={sampleMenu("Live preview")} />
          <ApiCallsSample onContextMenu={sampleMenu("API calls")} />
          <ContractsSample onContextMenu={sampleMenu("Contracts")} />
          <DebuggerSample onContextMenu={sampleMenu("Debugger")} />
          <NoticesSample onContextMenu={sampleMenu("Notifications")} />
          {warnings.length > 0 ? (
            <Box mt="2" p="2.5" rounded="l2" bg="diff.changed.subtle" color="diff.changed.fg" fontSize="note" role="status">
              <Text fontWeight="600" mb="0.5">
                Hard to read
              </Text>
              {warnings.map((w) => (
                <Text key={w}>{w}</Text>
              ))}
            </Box>
          ) : (
            <Text mt="2" fontSize="note" color="fg.subtle" role="status">
              Text and code read well on their backgrounds.
            </Text>
          )}
        </Box>
      </Flex>
      </Box>
      <Flex data-dialog-actions="" flexShrink={0} px="5" py="2.5" gap="2" align="center" wrap="wrap" borderTopWidth="1px" borderColor="border" onContextMenu={(e) => openMenu(e, () => themeEditorMenu(actions, fresh), theme.label)}>
        {!fresh && (
          <Button size="xs" variant="outline" onClick={actions.duplicate}>
            <IconCopy size={12} /> Duplicate
          </Button>
        )}
        <Button size="xs" variant="outline" onClick={actions.exportFile}>
          <IconDownload size={12} /> Export file
        </Button>
        <Button size="xs" variant="outline" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy JSON"}
        </Button>
        {!fresh && <Button
          size="xs"
          variant={confirmDelete ? "solid" : "outline"}
          colorPalette={confirmDelete ? "red" : undefined}
          color={confirmDelete ? undefined : "red.fg"}
          onBlur={() => setConfirmDelete(false)}
          onClick={() => (confirmDelete ? remove() : setConfirmDelete(true))}
        >
          <IconTrash size={12} /> {confirmDelete ? "Delete for good?" : "Delete"}
        </Button>}
        <Flex ms="auto" gap="2" align="center">
          <Text fontSize="note" color="fg.muted" whiteSpace="nowrap" role="status">
            {changed ? "● Not saved" : ""}
          </Text>
          <Button size="xs" variant="outline" onClick={actions.cancel}>
            Cancel
          </Button>
          <Button size="xs" colorPalette="accent" onClick={actions.save}>
            Save
          </Button>
        </Flex>
      </Flex>
      {asking && <LeaveQuestion label={theme.label} fresh={fresh} />}
    </Flex>
  );
}

/** Leaving the editor with changes that aren't saved: another section, a search, closing Settings (IDE-208). */
function LeaveQuestion({ label, fresh }: { label: string; fresh: boolean }) {
  const stay = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      open
      size="sm"
      stays
      title={fresh ? "Save this theme?" : "Save changes to this theme?"}
      initialFocusEl={stay}
      onOpenChange={(open) => !open && answerLeaving("stay")}
      footer={
        <>
          <Button ref={stay} size="sm" variant="ghost" onClick={() => answerLeaving("stay")}>
            Keep editing
          </Button>
          <Button size="sm" variant="outline" onClick={() => answerLeaving("drop")}>
            Don’t save
          </Button>
          <Button size="sm" colorPalette="accent" onClick={() => answerLeaving("save")}>
            Save
          </Button>
        </>
      }
    >
      <Text data-menu="" tabIndex={-1} overflowWrap="anywhere" onContextMenu={(e) => openMenu(e, leaveThemeMenu(answerLeaving), "Save changes?")}>
        {fresh ? `${label || "This theme"} is new and isn’t saved yet. Without saving, it is gone.` : `${label || "This theme"} has changes you haven’t saved. Without saving, it goes back to how it was.`}
      </Text>
    </Modal>
  );
}
