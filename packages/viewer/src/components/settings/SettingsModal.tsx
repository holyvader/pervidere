import {
  Box,
  BUILT_IN_THEMES,
  Button,
  DENSITIES,
  type Density,
  DIAGRAM_PALETTES,
  type DiagramPaletteId,
  Flex,
  Input,
  type MenuEntry,
  Modal,
  FilterField,
  FilterRow,
  SegmentedControl,
  Select,
  setDensity,
  setDiagramPalette,
  setModeTheme,
  setThemeSync,
  setTextSize,
  SwitchField,
  Text,
  TEXT_SIZES,
  type TextSize,
  useAppThemes,
  useDiagramPalette,
  useDensity,
  useTextSize,
} from "@pervidere/design-system";
import { EFFORT_NAME, effortsOf } from "../../lib/effort.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { setGuardOn, setRunTests, useGuardSettings } from "../../lib/contractsGuard.ts";
import { IconFolderOpen, IconImport, IconLibrary, IconOpen } from "@pervidere/design-system/icons";
import { BEFORE_START, type BeforeStart, checkPackages, setIgnored, setPackagesSetting, usePackages } from "../../lib/packages.ts";
import { labelOf } from "../../lib/projectLabels.ts";
import { serverLogFile } from "../../lib/api.ts";
import { openServerLog, REVEAL_LABEL, revealFile } from "../../lib/revealFile.ts";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import type { LayoutMode } from "../../graph/squareLayout.ts";
import { setInsideFiles, useInsideFiles } from "../../lib/insideFiles.ts";
import { FORMAT_ON_SAVE_KEY } from "../../lib/formatter.ts";
import { type AutoSave, FONT_SIZE, setEditorPrefs, TAB_SIZES, useEditorPrefs } from "../../lib/editorPrefs.ts";
import { ASK_FOR_ALL, codeFontOptions, readCodeFonts, useCodeFonts } from "../../lib/codeFonts.ts";
import { readSetting, usePersistentState } from "../../lib/settings.ts";
import { type Keymap, KEYMAPS, useKeymap } from "../../lib/keymap.ts";
import { hiddenHere } from "../../graph/packages.ts";
import { useExplorer } from "../../store.ts";
import { setNotifyWaiting, useAttention } from "../../lib/attention.ts";
import { type CloseChoice, setCloseChoice, useBackground } from "../../lib/background.ts";
import { type Effort, EFFORTS, MODE_LABEL, MODEL_CHOICES, MODES, useAgent } from "../../lib/agent.ts";
import { type AiScope, applyAiToComposer, readProjectAi, readUserAi, useAiVersion, writeAi } from "../../lib/aiSettings.ts";
import { screenKey } from "../../lib/threads.ts";
import { EDITOR_LANGUAGES, resetEditorThemes, setEditorDefaultTheme, setEditorLanguageTheme, useEditorThemes } from "../../lib/editorThemes.ts";
import { copyText } from "../menus/menuParts.ts";
import { leaveTheme } from "../../lib/themeDraft.ts";
import { EditorPreview, TokenCustomizer } from "./EditorColours.tsx";
import { languageValue, useDefaultOptions, useLanguageOptions } from "../../lib/editorThemeOptions.ts";
import { AiThemeDialog } from "./AiTheme.tsx";
import { ThemeEditor, ThemeImportForm, ThemePicker } from "./ThemeSettings.tsx";
import { isMac, keyHint } from "../../lib/keymap.ts";
import { pluginLanguages, useLanguagesVersion } from "../../lib/pluginLanguages.ts";
import { McpSettings } from "../mcp/McpSettings.tsx";
import { PluginsSettings } from "./PluginsSettings.tsx";
import { setUpdatesSetting, useUpdatesSettings } from "../../lib/updatesSettings.ts";
import { openAppUpdate, useAppUpdate } from "../../lib/appUpdate.ts";
import { DEFAULT_LIMIT, setWhatsNewSource, useWhatsNew, WHATS_NEW_SOURCES, type WhatsNewSource } from "../../lib/whatsNew.ts";
import { openSyncNews, useSyncNews } from "../../lib/syncNews.ts";
import { canWelcome, canWhatsNew, openWhatsNew, setWelcomeOpens, showWelcome, useWelcomeOpens, WELCOME_OPTIONS } from "../../lib/welcome.ts";
import { updatesSettingEntries } from "../updates/updatesMenus.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { CLONE_PARENT_KEY, openCloneDialog } from "../../lib/cloneRepo.ts";
import { parseTicketLinks, saveTicketLinks, TICKET_LINKS_KEY } from "../../lib/ticketLinks.ts";

const LAYOUT_MODES = [
  { value: "tree", label: "Tree" },
  { value: "square", label: "Squares" },
];
const SECTIONS = ["Appearance", "Welcome", "Project", "Diagram", "Code health", "Editor", "Editor colours", "Assistants", "MCP servers", "Plugins", "Updates", "Debug"] as const;
type Section = (typeof SECTIONS)[number];

/**
 * One setting: where it's listed, what it's called, a quieter line under it, more words search
 * finds it by, and its control. A new option is one more entry here: grouped, searchable, done.
 */
interface Setting {
  id: string;
  section: Section;
  /** A heading over the rows that share it. */
  group?: string;
  label: string;
  /** One short sentence under the name. */
  hint?: string;
  /** The whole story, in the row's tooltip (searched too). */
  more?: string;
  keywords?: string;
  /** Switches render their own row (the label toggles them); everything else sits on the right. */
  switch?: { checked: boolean; onChange: (on: boolean) => void };
  control?: ReactNode;
  /** Full width under the row (theme tiles, a code preview). */
  block?: ReactNode;
  /** The row's right-click menu (Settings › Updates). */
  menu?: () => MenuEntry[];
}

/** A whole number of at least `min`, taken when it's valid (typing "1" on the way to "150" waits for blur). */
function NumberSetting({ label, value, min, max, step = 1, onChange }: { label: string; value: number; min: number; max?: number; step?: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(String(value));
  }
  const commit = () => {
    const n = Math.round(Number(draft) / step) * step;
    if (Number.isFinite(n) && n >= min && (max === undefined || n <= max)) onChange(n);
    else setDraft(String(value));
  };
  return (
    <Input
      type="number"
      min={min}
      max={max}
      step={step}
      size="xs"
      width="80px"
      textAlign="right"
      fontFamily="mono"
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
    />
  );
}

/** The code's font, picked from the ones on this computer (lib/codeFonts.ts). */
function FontSetting({ value }: { value: string }) {
  const fonts = useCodeFonts((s) => s.fonts);
  useEffect(() => void readCodeFonts(), []);
  return <Select size="xs" width="210px" label="Code font" menu value={value} options={codeFontOptions(value, fonts)} onValueChange={(v) => (v === ASK_FOR_ALL ? void readCodeFonts(true) : setEditorPrefs({ fontFamily: v }))} />;
}

/** A branch name, taken on blur or Enter (empty: the default branch). */
/** Settings › Project › Clone into (G2): the folder the Clone dialog starts in; empty = ~/Projects (or home). */
function CloneParentSetting({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(value);
  }
  const commit = () => onChange(draft.trim());
  return <Input size="xs" width="220px" fontFamily="mono" placeholder="~/Projects" aria-label="Clone into" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />;
}

/** Settings › Project › Ticket links: taken on blur or Enter; what isn't a ticket's link is named under the field. */
function TicketLinksSetting({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(value);
  }
  const { bad } = parseTicketLinks(value);
  const commit = () => onChange(draft.trim());
  return (
    <Box>
      <Input size="xs" width="280px" fontFamily="mono" placeholder="https://acme.atlassian.net/browse/ACME-1" aria-label="Ticket links" aria-invalid={bad.length > 0 || undefined} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      {bad.length > 0 && (
        <Text role="alert" mt="1" maxW="280px" fontSize="xs" color="fg.error" css={{ overflowWrap: "anywhere" }}>
          Not a ticket's link: {bad[0]}
        </Text>
      )}
    </Box>
  );
}

function TargetSetting({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(value);
  }
  const commit = () => onChange(draft.trim());
  return (
    <Input
      size="xs"
      width="180px"
      fontFamily="mono"
      placeholder="master"
      aria-label="Target branch"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
    />
  );
}

/** `text` with what matches `query` marked. */
function Marked({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <Box as="mark" bg="diff.changed.subtle" color="diff.changed.fg" rounded="2px" px="1px">
        {text.slice(i, i + query.length)}
      </Box>
      {text.slice(i + query.length)}
    </>
  );
}

/**
 * Settings in a dialog (the toolbar's settings button, ⌘,): the sections as a menu on the left, the
 * chosen one's settings on the right. The search over names, hints and keywords (above the menu)
 * lists what matches from every section, each under its name. Esc or ⌘, again closes it.
 */
export function SettingsModal({ onLibraries }: { onLibraries: () => void }) {
  const [query, setQuery] = useState("");
  const [section, setSection] = useState<Section>("Appearance");
  // the custom theme being edited, in Appearance's place
  const [editing, setEditing] = useState<string>();
  // a section asked for (D1: "Plugins: Manage Plugins", a plugin notice's action)
  const asked = useExplorer((s) => s.settingsSection);
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) {
    setSeen(asked);
    if (asked && (SECTIONS as readonly string[]).includes(asked.name)) {
      setSection(asked.name as Section);
      setQuery("");
      setEditing(undefined);
    }
  }
  useLanguagesVersion();
  const searchRef = useRef<HTMLInputElement>(null);
  const themes = useAppThemes();
  const [importing, setImporting] = useState(false);
  const [themeNote, setThemeNote] = useState<string>();
  const editorThemes = useEditorThemes();
  const defaultOptions = useDefaultOptions();
  const languageOptions = useLanguageOptions(editorThemes);
  const textSize = useTextSize();
  const density = useDensity();
  const palette = useDiagramPalette();
  const code = useEditorPrefs();
  const [formatSaves, setFormatSaves] = usePersistentState(FORMAT_ON_SAVE_KEY, true);
  const hidden = useExplorer((s) => hiddenHere(s.snapshot?.nodes, s.excluded));
  const hideAllLibraries = useExplorer((s) => s.hideAllLibraries);
  const showAssets = useExplorer((s) => s.showAssets);
  const animateEdges = useExplorer((s) => s.animateEdges);
  const confirmAbove = useExplorer((s) => s.confirmAbove);
  const addWithFile = useExplorer((s) => s.addWithFile);
  const bigFile = useExplorer((s) => s.bigFile);
  const layoutMode = useExplorer((s) => s.layoutMode);
  const watchFiles = useExplorer((s) => s.watchFiles);
  const shownRoot = useExplorer((s) => s.snapshot?.rootDir);
  const showInside = useInsideFiles(shownRoot);
  const welcomeOpens = useWelcomeOpens();
  const newsSource = useWhatsNew((s) => s.source);
  const showWelcomeNow = () => {
    useExplorer.getState().setSettingsOpen(false);
    showWelcome();
  };
  const [cloneParent, setCloneParent] = usePersistentState(CLONE_PARENT_KEY, "");
  const [ticketLinks, setTicketLinks] = useState(() => readSetting(TICKET_LINKS_KEY, ""));
  const changeTicketLinks = (v: string) => (saveTicketLinks(v), setTicketLinks(v));
  const notify = useAttention();
  const { close: closeChoice, desktop } = useBackground();
  const allowBypass = useAgent((s) => s.allowBypass);
  const suggestNext = useAgent((s) => s.suggestNext);
  const aiOn = useAssistants((s) => s.on);
  const guardOn = useGuardSettings((s) => s.on);
  const guardTests = useGuardSettings((s) => s.tests);
  // the assistants' settings, for me or for the project on screen (a thread's workspace: its project's)
  useAiVersion((v) => v.n);
  useExplorer((s) => s.snapshot?.rootDir);
  const aiRoot = screenKey()?.root;
  const [aiScope, setAiScope] = useState<AiScope>("user");
  const scope: AiScope = aiRoot ? aiScope : "user";
  const mine = readUserAi();
  const ai = scope === "user" ? mine : readProjectAi(aiRoot!);
  const setAi = (patch: Partial<typeof ai>) => {
    writeAi(scope, aiRoot, { ...ai, ...patch });
    applyAiToComposer(aiRoot);
  };
  const aiFirst = (mineValue: string | undefined, label: (v: string) => string) => ({ value: "", label: scope === "user" ? "Claude Code's default" : `Use my default (${mineValue ? label(mineValue) : "Claude Code's"})` });
  // the log buttons: a failure shows as a notice, the dialog stays open
  const logAction = (run: () => Promise<void>) => void run().catch((e: unknown) => useExplorer.getState().notify(e instanceof Error ? e.message : String(e), "failed"));
  const { setShowAssets, setAnimateEdges, setConfirmAbove, setAddWithFile, setBigFile, setLayoutMode, setSettingsOpen } = useExplorer.getState();

  const open = useExplorer((s) => s.settingsOpen);
  // opened again it shows the themes, not the one last edited
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setEditing(undefined);
  }
  const [keymap, setKeymap] = useKeymap();

  const updates = useUpdatesSettings();
  const packages = usePackages();
  const appUpdate = useAppUpdate((s) => s.state);
  const showUpdate = { label: "Check for updates now", run: () => (setSettingsOpen(false), openAppUpdate()) };
  const lastSync = useSyncNews((s) => s.record);
  const updatesMenu = (label: string, reset: (() => void) | undefined, open?: { label: string; run: () => void }) => () => updatesSettingEntries(label, { reset, open });
  const welcomeMenu = (label: string, reset: (() => void) | undefined, open?: { label: string; run: () => void }) => () => updatesSettingEntries(label, { reset, open }, "Welcome");
  const showWhatsNew = !canWhatsNew() ? undefined : { label: "Show What's new", run: () => (setSettingsOpen(false), openWhatsNew()) };
  const showLastSync = lastSync ? { label: "Show the last sync", run: () => (setSettingsOpen(false), void openSyncNews()) } : undefined;
  const aiSettings = (): Setting[] => [
    ...(aiRoot
      ? [
          {
            id: "ai-scope",
            section: "Assistants" as const,
            label: "Settings for",
            hint: scope === "user" ? "Every project, unless a project sets its own" : `Only ${labelOf(aiRoot)}: each field set here wins over yours`,
            keywords: "claude ai scope user project me",
            control: <SegmentedControl label="Settings for" value={scope} onValueChange={(v) => setAiScope(v as AiScope)} options={[{ value: "user", label: "Me" }, { value: "project", label: `This project (${labelOf(aiRoot)})` }]} />,
          },
        ]
      : []),
    {
      id: "ai-model",
      section: "Assistants",
      label: "Claude's model",
      hint: "The model a new conversation starts with",
      more: "The model a new conversation starts with (the composer's picker changes it for the conversation). Codex and Gemini keep the one picked in their \"…\" menu",
      keywords: "claude ai model opus sonnet haiku fable",
      control: <Select value={ai.model ?? ""} onValueChange={(v) => setAi({ model: v || undefined })} options={[aiFirst(mine.model, (v) => v), ...MODEL_CHOICES.map((m) => ({ value: m, label: m }))]} width="210px" size="xs" label="Model" />,
    },
    {
      id: "ai-mode",
      section: "Assistants",
      label: "Default mode",
      hint: "The composer's mode for a new conversation",
      keywords: "claude ai mode permissions plan ask edit auto default",
      control: (
        <Select
          value={ai.mode ?? ""}
          onValueChange={(v) => setAi({ mode: v || undefined })}
          options={[aiFirst(mine.mode, (v) => MODE_LABEL[v as keyof typeof MODE_LABEL] ?? v), ...MODES.filter((m) => m !== "bypass" || allowBypass).map((m) => ({ value: m, label: MODE_LABEL[m] }))]}
          width="210px"
          size="xs"
          label="Default mode"
        />
      ),
    },
    ...(aiOn.some((e) => effortsOf(e).length)
      ? [
          {
            id: "ai-effort",
            section: "Assistants" as const,
            label: "Effort",
            hint: "How long an assistant thinks in a new conversation",
            more: "How long an assistant thinks in a new conversation (the picker under the message box changes it for the conversation). Codex goes up to Extra high; Gemini has no such setting",
            keywords: "claude codex ai effort thinking reasoning low medium high max",
            control: <Select value={ai.effort ?? ""} onValueChange={(v) => setAi({ effort: (v || undefined) as Effort | undefined })} options={[{ value: "", label: scope === "user" ? "The assistant's own" : `Use my default (${mine.effort ? EFFORT_NAME[mine.effort] : "the assistant's own"})` }, ...EFFORTS.map((e) => ({ value: e, label: EFFORT_NAME[e] }))]} width="210px" size="xs" label="Effort" />,
          },
        ]
      : []),
    {
      id: "suggest-next",
      section: "Assistants",
      label: "Suggest the next message",
      hint: "The empty message box offers what you may write next; Tab takes it",
      more: "After an answer the empty message box offers what you may write next; Tab writes it there. Codex and Gemini are asked with a small extra request, which counts as usage",
      keywords: "claude codex gemini ai suggestion predict prompt placeholder tab autocomplete next message",
      switch: { checked: suggestNext, onChange: (on: boolean) => useAgent.getState().setSuggestNext(on) },
    },
    {
      id: "contracts-after-turn",
      section: "Assistants",
      label: "Check contracts after each turn",
      hint: "What a turn breaks goes back to the assistant, up to 3 times",
      more: "Folders' contracts go with your message, and what a turn breaks goes back to the assistant, up to 3 times. Needs a .contracts folder",
      keywords: "claude codex gemini agent contracts rules scenarios check send back rounds",
      switch: { checked: guardOn, onChange: setGuardOn },
    },
    ...(aiRoot
      ? [
          {
            id: "contracts-run-tests",
            section: "Assistants" as const,
            label: "Run a contract's tests without asking",
            hint: "In this project, after a turn",
            more: "In this project, after a turn. Tests are code the assistant may just have changed",
            keywords: "claude codex gemini agent contracts tests permission always allow run",
            switch: { checked: !!guardTests[aiRoot], onChange: (on: boolean) => setRunTests(aiRoot, on) },
          },
        ]
      : []),
    ...(notify.permission === "unsupported"
      ? []
      : [
          {
            id: "notify-waiting",
            section: "Assistants" as const,
            label: "Notify me while Pervidere is in the background",
            hint: notify.permission === "denied" ? "Blocked for this page: allow notifications in the browser's site settings" : "When an assistant waits for you, a flow starts by itself or fails, or a flow sends a notification",
            keywords: "claude codex gemini agent assistant waits flow notification system alert background waiting question permission dock",
            switch: { checked: notify.on && notify.permission === "granted", onChange: (on: boolean) => void setNotifyWaiting(on) },
          },
        ]),
    ...(desktop
      ? [
          {
            id: "close-with-flows",
            section: "Assistants" as const,
            label: "When I close the window and a flow is on",
            hint: "Kept running, Pervidere stays in the menu bar and flows go on",
            more: "Kept running, Pervidere stays in the menu bar and flows go on. Quit (⌘Q) always ends them",
            keywords: "flows background close window quit tray menu bar schedule keep running",
            control: <Select value={closeChoice} onValueChange={(v) => setCloseChoice(v as CloseChoice)} options={[{ value: "ask", label: "Ask me" }, { value: "keep", label: "Keep flows running" }, { value: "quit", label: "Quit" }]} width="180px" size="xs" label="When I close the window and a flow is on" />,
          },
        ]
      : []),
    {
      id: "allow-bypass",
      section: "Assistants",
      label: "Offer Bypass permissions mode",
      hint: "Commands and edits then run without asking you",
      more: `Adds it to the panel's modes: ${aiOn.map(nameOf).join(", ")} then ${aiOn.length > 1 ? "run" : "runs"} commands and edits without asking you. Off by default`,
      keywords: "claude agent mode permissions bypass dangerously skip yolo auto approve",
      switch: { checked: allowBypass, onChange: (on: boolean) => useAgent.getState().setAllowBypass(on) },
    },
  ];
  const settings: Setting[] = [
    {
      id: "theme",
      section: "Appearance",
      label: "Theme",
      hint: `${themes.active.label}${themes.active.hint ? ` · ${themes.active.hint}` : ""}`,
      keywords: "dark mode light mode colour color scheme themes custom pervidere midnight cocoa snow sepia high contrast new create edit import",
      control: (
        <Button size="2xs" variant="outline" rounded="l2" aria-expanded={importing} onClick={() => setImporting(!importing)}>
          <IconImport size={12} /> Import…
        </Button>
      ),
      block: (
        <>
          {importing && <ThemeImportForm onAdded={setThemeNote} onClose={() => setImporting(false)} />}
          <ThemePicker onEdit={setEditing} note={themeNote} onNote={setThemeNote} />
        </>
      ),
    },
    {
      id: "theme-sync",
      section: "Appearance",
      label: "Match the system's light / dark",
      hint: themes.sync
        ? `Now ${themes.active.mode}: ${themes.active.label}. A theme you pick above becomes its mode's`
        : "Switches between a light and a dark theme with the system",
      keywords: "os system auto automatic appearance night day dark light sync follow",
      switch: { checked: themes.sync, onChange: setThemeSync },
    },
    ...(themes.sync
      ? (["light", "dark"] as const).map(
          (mode): Setting => ({
            id: `theme-${mode}`,
            section: "Appearance",
            label: mode === "light" ? "Light theme" : "Dark theme",
            hint: mode === "light" ? "While the system is light" : "While the system is dark",
            keywords: "preferred os system auto theme",
            control: (
              <Select
                value={themes[mode]}
                onValueChange={(id) => setModeTheme(mode, id)}
                options={[...BUILT_IN_THEMES, ...themes.custom].filter((t) => t.mode === mode).map((t) => ({ value: t.id, label: t.label, group: t.builtIn === false || t.id.startsWith("custom-") ? "Custom" : "Built in" }))}
                width="170px"
                size="xs"
                label={mode === "light" ? "Light theme" : "Dark theme"}
              />
            ),
          }),
        )
      : []),
    {
      id: "text",
      section: "Appearance",
      label: "Text size",
      hint: "Panels and toolbar",
      keywords: "font zoom bigger smaller",
      control: <Select value={textSize} onValueChange={(v) => setTextSize(v as TextSize)} options={TEXT_SIZES} width="130px" size="xs" label="Text size" />,
    },
    {
      id: "density",
      section: "Appearance",
      label: "Density",
      hint: "The height of bars, rows and code lines; the text keeps its size",
      keywords: "comfortable compact dense spacing air rows height",
      control: <Select value={density} onValueChange={(v) => setDensity(v as Density)} options={DENSITIES.map(({ value, label }) => ({ value, label }))} width="130px" size="xs" label="Density" />,
    },
    {
      id: "palette",
      section: "Appearance",
      label: "Diagram colours",
      hint: DIAGRAM_PALETTES.find((p) => p.value === palette)?.hint,
      keywords: "palette colors kinds canvas follow theme",
      control: <Select value={palette} onValueChange={(v) => setDiagramPalette(v as DiagramPaletteId)} options={DIAGRAM_PALETTES} width="130px" size="xs" label="Diagram colours" />,
    },
    ...WELCOME_OPTIONS.map((w) => ({
      id: `welcome-${w.value}`,
      section: "Welcome" as const,
      group: "Open the Welcome tab by itself",
      label: w.label,
      hint: w.hint,
      keywords: "welcome start tab new checkout worktree clone open startup what's new changelog release notes update version news",
      switch: { checked: welcomeOpens[w.value], onChange: (on: boolean) => setWelcomeOpens(w.value, on) },
      menu: welcomeMenu(w.label, welcomeOpens[w.value] === (w.value !== "every") ? undefined : () => setWelcomeOpens(w.value, w.value !== "every"), w.value === "update" ? showWhatsNew : canWelcome() ? { label: "Open Welcome now", run: showWelcomeNow } : undefined),
    })),
    {
      id: "whats-new-source",
      section: "Welcome",
      group: "What's new",
      label: "Show",
      hint: "Changelog entries are written for you, commits are the raw list",
      keywords: "what's new changelog commits source",
      control: <SegmentedControl label="What's new shows" value={newsSource} onValueChange={(v) => setWhatsNewSource(v as WhatsNewSource)} options={WHATS_NEW_SOURCES} />,
      menu: welcomeMenu("Show", newsSource === "changelog" ? undefined : () => setWhatsNewSource("changelog"), showWhatsNew),
    },
    {
      id: "whats-new-limit",
      section: "Welcome",
      group: "What's new",
      label: "Entries shown",
      hint: "The newest ones; Show all lists the rest",
      keywords: "what's new limit count entries changelog",
      control: <NumberSetting label="Entries shown" value={updates.limit} min={1} onChange={(n) => setUpdatesSetting("limit", n)} />,
      menu: welcomeMenu("Entries shown", updates.limit === DEFAULT_LIMIT ? undefined : () => setUpdatesSetting("limit", DEFAULT_LIMIT), showWhatsNew),
    },
    {
      id: "welcome-now",
      section: "Welcome",
      group: "Now",
      label: "Open Welcome",
      hint: "For the project on screen. Also Help › Welcome and Help › What's New",
      keywords: "welcome start setup what's new show now",
      control: <Button size="xs" variant="outline" disabled={!canWelcome()} onClick={showWelcomeNow}>Show now</Button>,
      menu: () => [
        { type: "item", value: "show", label: "Show now", disabled: !canWelcome(), onSelect: showWelcomeNow },
        ...(showWhatsNew ? [{ type: "item" as const, value: "whats-new", label: showWhatsNew.label, onSelect: showWhatsNew.run }] : []),
      ],
    },
    ...(shownRoot
      ? [
          {
            id: "inside-files",
            section: "Project" as const,
            group: "Files",
            label: "Show what's inside files",
            hint: "Components, hooks and functions under each file, in every file tree of this project",
            more: `The components, hooks and functions under each file, in Files, Changes and the Changes dialog. Off, a file is one row. For ${labelOf(shownRoot)} only`,
            keywords: "files tree declarations components functions expand arrow children calm explorer",
            switch: { checked: showInside, onChange: (on: boolean) => setInsideFiles(shownRoot, on) },
          },
        ]
      : []),
    {
      id: "watch",
      section: "Project",
      group: "Files",
      label: "Follow file changes",
      hint: "Saved files are read again in the background",
      more: "Saved changes re-read the project in the background: only the files that changed (the working tree, or a comparison with uncommitted changes)",
      keywords: "watch watcher rescan refresh reload live auto files changes",
      switch: { checked: watchFiles, onChange: (on: boolean) => useExplorer.getState().setWatchFiles(on) },
    },
    {
      id: "clone-parent",
      section: "Project",
      group: "Git and tickets",
      label: "Clone into",
      hint: "The folder new clones go to",
      more: "Where Clone repository… puts new clones (an absolute path). Empty: ~/Projects, or your home folder",
      keywords: "clone git github gitlab repository folder destination projects",
      control: <CloneParentSetting value={cloneParent} onChange={setCloneParent} />,
      menu: () => [
        { type: "item", value: "clone", label: "Clone repository…", onSelect: () => openCloneDialog() },
        ...(cloneParent ? [{ type: "separator" as const }, { type: "item" as const, value: "copy", label: "Copy path", onSelect: () => copyText(cloneParent, "the path") }, { type: "item" as const, value: "reset", label: "Reset to ~/Projects", onSelect: () => setCloneParent("") }] : []),
      ],
    },
    {
      id: "ticket-links",
      section: "Project",
      group: "Git and tickets",
      label: "Ticket links",
      hint: "Where numbers like ACME-101 open",
      more: "Paste one ticket link per project, with spaces between them. Numbers like ACME-101 in the chat then open in your browser. Not needed for Jira and Linear once their plugin has connected",
      keywords: "jira linear issue ticket number key chat browser tracker youtrack",
      control: <TicketLinksSetting value={ticketLinks} onChange={changeTicketLinks} />,
      menu: () => (ticketLinks ? [{ type: "item" as const, value: "copy", label: "Copy links", onSelect: () => copyText(ticketLinks, "the links") }, { type: "item" as const, value: "reset", label: "Clear", onSelect: () => changeTicketLinks("") }] : [{ type: "item" as const, value: "plugins", label: "Open plugins", onSelect: () => setSection("Plugins") }]),
    },
    {
      id: "packages",
      section: "Project",
      group: "Packages",
      label: "Tell me when packages are outdated",
      hint: "In the status bar and on the Welcome tab",
      more: "When package.json or the lockfile asks for something else than what is installed: in the status bar and on the Welcome tab",
      keywords: "packages dependencies outdated install npm pnpm yarn bun lockfile node_modules status bar",
      switch: { checked: packages.on, onChange: (on: boolean) => setPackagesSetting("on", on) },
      menu: () => [
        { type: "item", value: "check", label: "Check now", disabled: !packages.on, onSelect: () => void checkPackages() },
        ...(packages.on ? [] : [{ type: "separator" as const }, { type: "item" as const, value: "reset", label: "Reset to on", onSelect: () => setPackagesSetting("on", true) }]),
      ],
    },
    ...(packages.on
      ? [
          {
            id: "packages-subfolders",
            section: "Project" as const,
            group: "Packages",
            label: "Look in subfolders",
            hint: "Folders with a lockfile of their own",
            more: "Folders with a lockfile of their own; a workspace's packages are always looked at",
            keywords: "packages dependencies outdated subfolder monorepo workspace",
            switch: { checked: packages.subfolders, onChange: (on: boolean) => setPackagesSetting("subfolders", on) },
            menu: () => [{ type: "item" as const, value: "check", label: "Check now", onSelect: () => void checkPackages() }],
          },
          {
            id: "packages-start",
            section: "Project" as const,
            group: "Packages",
            label: "Install packages for a script",
            hint: "When its folder's packages are missing or outdated",
            keywords: "packages dependencies outdated script dev start failed suggest ask install first",
            control: <Select value={packages.start} onValueChange={(v) => setPackagesSetting("start", v as BeforeStart)} options={BEFORE_START} width="190px" size="xs" label="Install packages for a script" />,
            menu: () => BEFORE_START.map((b) => ({ type: "item" as const, value: b.value, label: b.label, disabled: b.value === packages.start, onSelect: () => setPackagesSetting("start", b.value) })),
          },
          ...(packages.ignored.length
            ? [
                {
                  id: "packages-ignored",
                  section: "Project" as const,
                  group: "Packages",
                  label: "Ignored folders",
                  hint: packages.ignored.join(", "),
                  keywords: "packages dependencies outdated ignore folder",
                  control: <Button size="xs" variant="outline" onClick={() => setIgnored([])}>Stop ignoring</Button>,
                  menu: () => packages.ignored.map((dir) => ({ type: "item" as const, value: dir, label: `Stop ignoring ${dir.split("/").pop()}`, onSelect: () => setIgnored(packages.ignored.filter((d) => d !== dir)) })),
                },
              ]
            : []),
        ]
      : []),
    // the assistants' settings, while one is on (Settings › Plugins)
    ...(aiOn.length ? aiSettings() : []),
    // the packaged desktop app only: the web version has nothing to update
    ...(appUpdate.supported
      ? [
          {
            id: "update-check",
            section: "Updates" as const,
            label: "Check for updates automatically",
            hint: "At start and once a day; nothing is installed until you say so",
            more: "At start and once a day, from the project's GitHub releases; nothing is installed until you say so",
            keywords: "update upgrade version download new release auto",
            switch: { checked: updates.updateCheck, onChange: (on: boolean) => setUpdatesSetting("updateCheck", on) },
            menu: updatesMenu("Check for updates automatically", updates.updateCheck ? undefined : () => setUpdatesSetting("updateCheck", true), showUpdate),
          },
          {
            id: "update-now",
            section: "Updates" as const,
            label: `Pervidere ${appUpdate.version ?? ""}`,
            hint: appUpdate.release ? `${appUpdate.release.version} is available` : appUpdate.checkedAt ? `Up to date, checked ${new Date(appUpdate.checkedAt).toLocaleString()}` : "Not checked yet",
            keywords: "update upgrade version download new release install",
            control: (
              <Button size="2xs" variant="outline" rounded="l2" onClick={showUpdate.run}>
                {appUpdate.release ? "Show update" : "Check now"}
              </Button>
            ),
            menu: updatesMenu("Check for updates", undefined, showUpdate),
          },
        ]
      : []),
    {
      id: "what-changed",
      section: "Updates",
      label: "Show What changed after syncing",
      hint: "After a sync brings in new commits from the target branch",
      more: "After a pull, merge, rebase or fast-forward brings in new commits from the target branch",
      keywords: "sync pull merge rebase master main commits target branch what changed",
      switch: { checked: updates.whatChanged, onChange: (on: boolean) => setUpdatesSetting("whatChanged", on) },
      menu: updatesMenu("Show What changed after syncing", updates.whatChanged ? undefined : () => setUpdatesSetting("whatChanged", true), showLastSync),
    },
    {
      id: "what-changed-target",
      section: "Updates",
      label: "Target branch",
      hint: "Empty: origin's default branch (master or main)",
      keywords: "target branch master main base what changed sync",
      control: <TargetSetting value={updates.target} onChange={(t) => setUpdatesSetting("target", t)} />,
      menu: updatesMenu("Target branch", updates.target ? () => setUpdatesSetting("target", "") : undefined, showLastSync),
    },
    {
      id: "what-changed-outside",
      section: "Updates",
      label: "Also after syncing outside the app",
      hint: "A pull or merge in a terminal or another tool counts too (HEAD is watched)",
      keywords: "terminal external git pull merge watch head what changed",
      switch: { checked: updates.outside, onChange: (on: boolean) => setUpdatesSetting("outside", on) },
      menu: updatesMenu("Also after syncing outside the app", updates.outside ? undefined : () => setUpdatesSetting("outside", true), showLastSync),
    },
    {
      id: "what-changed-chip",
      section: "Updates",
      label: "Status bar chip",
      hint: "Keeps \u201cmaster +2\u201d in the status bar until the next sync, one click from What changed",
      keywords: "status bar chip sync what changed master",
      switch: { checked: updates.chip, onChange: (on: boolean) => setUpdatesSetting("chip", on) },
      menu: updatesMenu("Status bar chip", updates.chip ? undefined : () => setUpdatesSetting("chip", true), showLastSync),
    },
    {
      id: "layout",
      section: "Diagram",
      label: "Layout",
      hint: layoutMode === "tree" ? "Callers above what they call" : "Each folder in a square",
      keywords: "tree squares arrange placement",
      control: <SegmentedControl label="Layout" value={layoutMode} onValueChange={(v) => setLayoutMode(v as LayoutMode)} options={LAYOUT_MODES} />,
    },
    {
      id: "animate",
      section: "Diagram",
      label: "Animate relations",
      hint: "Each relation flows its own way · zoomed in, up to 120 on screen",
      keywords: "animation edges motion flow dashes",
      switch: { checked: animateEdges, onChange: setAnimateEdges },
    },
    {
      id: "with-file",
      section: "Diagram",
      label: "Add with their file",
      hint: "A component, hook or function comes with the file it's in, as its row",
      keywords: "file frame module parent declaration row",
      switch: { checked: addWithFile, onChange: setAddWithFile },
    },
    {
      id: "confirm",
      section: "Diagram",
      label: "Ask before adding more than",
      hint: "Elements at once: up to the root, down to the leaves, everything inside",
      keywords: "confirm warning limit expansion batch add all many",
      control: <NumberSetting label="Ask before adding more than" value={confirmAbove} min={1} onChange={setConfirmAbove} />,
    },
    {
      id: "assets",
      section: "Diagram",
      label: "Asset files",
      hint: "CSS, images, JSON",
      keywords: "assets styles images json files",
      switch: { checked: showAssets, onChange: setShowAssets },
    },
    {
      id: "libraries",
      section: "Diagram",
      label: "Libraries",
      hint: hideAllLibraries ? "All hidden" : hidden ? `${hidden} hidden` : "All shown",
      keywords: "packages node_modules external dependencies hide",
      control: (
        <Button size="2xs" variant="outline" rounded="l2" onClick={onLibraries}>
          <IconLibrary size={12} /> Choose…
        </Button>
      ),
    },
    {
      id: "big-lines",
      section: "Code health",
      label: "Big file: lines",
      hint: "More lines than this: a red badge on the file",
      keywords: "large file size length loc badge warning",
      control: <NumberSetting label="Big file: lines" value={bigFile.lines} min={1} onChange={(lines) => setBigFile({ lines })} />,
    },
    {
      id: "big-functions",
      section: "Code health",
      label: "Big file: functions",
      hint: "More components, hooks and functions than this: a red badge",
      keywords: "large file methods declarations count badge warning",
      control: <NumberSetting label="Big file: functions" value={bigFile.functions} min={1} onChange={(functions) => setBigFile({ functions })} />,
    },
    {
      id: "keymap",
      section: "Editor",
      label: "Shortcuts shown in menus",
      hint: isMac ? "The editing keys and ⌘B follow it" : "The editing keys and Ctrl+B follow it",
      more: isMac ? "The editing keys and ⌘B follow it (JetBrains: go to declaration, VS Code: the side panel); the other keys of both work" : "The editing keys and Ctrl+B follow it (JetBrains: go to declaration, VS Code: the side panel); the other keys of both work",
      keywords: "keymap keyboard shortcuts keys bindings vscode jetbrains intellij webstorm hints menu",
      control: <SegmentedControl label="Shortcuts shown in menus" value={keymap} onValueChange={(v) => setKeymap(v as Keymap)} options={KEYMAPS} />,
    },
    {
      id: "format-on-save",
      section: "Editor",
      label: "Format on save",
      hint: `With the project's own linter and formatter; ${keyHint("format")} any time`,
      more: `As the project does it: its linter's safe fixes (Biome, ESLint), then its formatter (oxfmt, Biome, Prettier or dprint). ${keyHint("format")} any time`,
      keywords: "format formatter prettier biome oxfmt dprint eslint lint linter fix save reformat indent",
      switch: { checked: formatSaves, onChange: setFormatSaves },
    },
    {
      id: "auto-save",
      section: "Editor",
      label: "Auto save",
      hint: "A file that changed on disk meanwhile is never overwritten",
      more: "A file that changed on disk meanwhile is never overwritten. Leaving the editor formats too, when Format on save is on",
      keywords: "auto save autosave write delay focus unsaved",
      control: (
        <Select
          value={code.autoSave}
          onValueChange={(v) => setEditorPrefs({ autoSave: v as AutoSave })}
          options={[{ value: "off", label: "Off" }, { value: "delay", label: "After a pause in typing" }, { value: "focus", label: "When leaving the editor" }]}
          width="210px"
          size="xs"
          label="Auto save"
        />
      ),
    },
    {
      id: "code-font-size",
      section: "Editor",
      label: "Code font size",
      hint: "In px, before Text size (Appearance) scales it",
      keywords: "font size code text zoom editor",
      control: <NumberSetting label="Code font size" value={code.fontSize} min={FONT_SIZE.min} max={FONT_SIZE.max} step={0.5} onChange={(fontSize) => setEditorPrefs({ fontSize })} />,
    },
    {
      id: "code-font",
      section: "Editor",
      label: "Code font",
      hint: "The fonts installed on this computer, the fixed-width ones first",
      keywords: "font family code typeface monospace ligatures jetbrains mono fira cascadia menlo",
      control: <FontSetting value={code.fontFamily} />,
      menu: () => updatesSettingEntries("Code font", { reset: code.fontFamily ? () => setEditorPrefs({ fontFamily: "" }) : undefined }, "Editor"),
    },
    {
      id: "code-tab-size",
      section: "Editor",
      label: "Tab size",
      keywords: "tab size indent indentation spaces width",
      hint: "The project's: what its formatter or .editorconfig says",
      control: <Select value={String(code.tabSize)} onValueChange={(v) => setEditorPrefs({ tabSize: Number(v) })} options={TAB_SIZES.map((n) => ({ value: String(n), label: n ? `${n} spaces` : "The project's" }))} width="210px" size="xs" label="Tab size" />,
    },
    {
      id: "code-wrap",
      section: "Editor",
      label: "Wrap long lines",
      keywords: "word wrap soft wrap long lines",
      switch: { checked: code.wrap, onChange: (wrap) => setEditorPrefs({ wrap }) },
    },
    {
      id: "code-sticky",
      section: "Editor",
      label: "Sticky scroll",
      hint: "Keeps the function or component you are in on top while you scroll",
      more: "Keeps the first line of the function or component you are in, or the keys around you in YAML and JSON, on top while you scroll",
      keywords: "sticky scroll header pinned context yaml json keys",
      switch: { checked: code.stickyScroll, onChange: (stickyScroll) => setEditorPrefs({ stickyScroll }) },
    },
    {
      id: "preview-tabs",
      section: "Editor",
      label: "Preview tabs",
      hint: "A click opens the file in one tab the next click reuses",
      more: "A click in the tree or a search opens the file in one tab the next click reuses. Double-click or edit to keep it",
      keywords: "preview tab single click double click open files italic",
      switch: { checked: code.previewTabs, onChange: (previewTabs) => setEditorPrefs({ previewTabs }) },
    },
    {
      id: "follow-file",
      section: "Editor",
      label: "Follow the open file",
      hint: "The tree and the details show the file in the editor, however you opened it",
      keywords: "follow reveal select opened file autoscroll from source tree explorer details",
      switch: { checked: code.followFile, onChange: (followFile) => setEditorPrefs({ followFile }) },
    },
    {
      id: "editor-default",
      section: "Editor colours",
      label: "Editor default",
      hint: "Every language below that doesn't pick its own",
      keywords: "editor theme colours colors syntax highlighting code scheme default",
      control: <Select value={editorThemes.default} onValueChange={setEditorDefaultTheme} options={defaultOptions} width="210px" size="xs" label="Editor default" />,
    },
    ...EDITOR_LANGUAGES.map(
      (l): Setting => ({
        id: `editor-${l.id}`,
        section: "Editor colours",
        label: l.label,
        hint: l.files,
        keywords: `editor theme colours colors syntax highlighting code language ${l.id}`,
        control: <Select value={languageValue(editorThemes, l.id)} onValueChange={(v) => setEditorLanguageTheme(l.id, v)} options={languageOptions} width="210px" size="xs" label={`${l.label} colours`} />,
        block: (
          <>
            <EditorPreview lang={l.id} />
            <TokenCustomizer lang={l.id} label={l.label} choice={editorThemes} />
          </>
        ),
      }),
    ),
    // the plugin languages that are on (F5, D8): the same row, named by their plugin
    ...pluginLanguages().map(
      (l): Setting => ({
        id: `editor-${l.id}`,
        section: "Editor colours",
        label: l.label,
        hint: `${l.extensions.join(" ")} · from ${l.plugin.name}`,
        keywords: `editor theme colours colors syntax highlighting code language plugin ${l.id}`,
        control: <Select value={languageValue(editorThemes, l.id)} onValueChange={(v) => setEditorLanguageTheme(l.id, v)} options={languageOptions} width="210px" size="xs" label={`${l.label} colours`} />,
        block: (
          <>
            {l.sample && <EditorPreview lang={l.id} />}
            <TokenCustomizer lang={l.id} label={l.label} choice={editorThemes} />
          </>
        ),
      }),
    ),
    {
      id: "editor-reset",
      section: "Editor colours",
      label: "Reset editor colours",
      hint: "Every language and every token colour back to its theme's",
      more: "Every language back to the editor default, that to the app theme, and every token colour to its theme's",
      keywords: "editor theme colours reset default",
      control: (
        <Button size="2xs" variant="outline" rounded="l2" disabled={editorThemes.default === "app" && !Object.keys(editorThemes.languages).length && !editorThemes.tokens} onClick={resetEditorThemes}>
          Reset
        </Button>
      ),
    },
    {
      id: "mcp-servers",
      section: "MCP servers",
      label: "MCP servers",
      hint: "Tools your assistants can use, kept in the assistants' own settings",
      more: "Tools your assistants can use. They're read from Claude Code's, Codex's and Gemini CLI's own settings and saved there, so they work the same without Pervidere",
      keywords: "mcp servers model context protocol tools connectors claude codex gemini add edit remove",
      block: <McpSettings />,
    },
    {
      id: "plugins",
      section: "Plugins",
      label: "Plugins",
      hint: "AI assistants, themes, languages and commands. Each is off until you turn it on, except Claude",
      keywords: "plugins extensions add-ons themes languages grammar commands install",
      block: <PluginsSettings />,
    },
    {
      id: "server-log",
      section: "Debug",
      label: "Server log",
      hint: serverLogFile ?? "Only the desktop app writes a log file. The browser version logs to the terminal running bun run dev",
      keywords: "debug log logs server.log errors troubleshoot diagnostics console",
      control: (
        <Flex gap="1.5">
          <Button size="2xs" variant="outline" rounded="l2" disabled={!serverLogFile} title={REVEAL_LABEL} aria-label={REVEAL_LABEL} onClick={() => logAction(() => revealFile(serverLogFile!))}>
            <IconFolderOpen size={12} />
          </Button>
          <Button size="2xs" variant="outline" rounded="l2" disabled={!serverLogFile} onClick={() => logAction(openServerLog)}>
            <IconOpen size={12} /> Open log
          </Button>
        </Flex>
      ),
    },
  ];

  const q = query.trim().toLowerCase();
  const shown = q ? settings.filter((s) => `${s.label} ${s.hint ?? ""} ${s.more ?? ""} ${s.keywords ?? ""} ${s.section}`.toLowerCase().includes(q)) : settings;

  // searching: every section's matches; else the chosen section alone
  const listed = q ? SECTIONS.filter((x) => shown.some((s) => s.section === x)) : [section];

  /** Out of the theme editor to somewhere else in Settings, asking first when its changes aren't saved. */
  const leaveEditor = (go: () => void) =>
    leaveTheme(() => {
      setEditing(undefined);
      go();
    });

  return (
    <Modal open={open} onOpenChange={setSettingsOpen} title="Settings" description={!q && section === "Project" && shownRoot ? `Project: ${labelOf(shownRoot)}` : undefined} size="xl" height="min(620px, 82vh)" flush resizeId="settings" initialFocusEl={searchRef}>
      {/* the menu: search, then the sections (a section's count of matches while searching) */}
      <Flex direction="column" w="210px" flexShrink={0} borderRightWidth="1px" borderColor="border" bg="bg.subtle" fontSize="body">
        <FilterRow>
          <FilterField inputRef={searchRef} value={query} onValueChange={(v) => (v.trim() ? leaveEditor(() => setQuery(v)) : setQuery(v))} placeholder="Find a setting" label="Find a setting" />
        </FilterRow>
        <Flex as="nav" direction="column" py="1.5" overflowY="auto" aria-label="Settings sections">
          {SECTIONS.filter((x) => x !== "Assistants" || aiOn.length > 0).map((x) => {
            const matches = q ? shown.filter((s) => s.section === x).length : undefined;
            const active = !q && x === section;
            return (
              <Box
                key={x}
                as="button"
                display="flex"
                alignItems="center"
                gap="2"
                textAlign="left"
                h="var(--pv-row-h)"
                flexShrink={0}
                px="4"
                cursor="pointer"
                color={matches === 0 ? "fg.disabled" : "fg"}
                css={active ? { background: "var(--chakra-colors-selection-tree-row)", boxShadow: "inset 2px 0 0 var(--chakra-colors-selection-solid)" } : undefined}
                _hover={active ? undefined : { bg: "bg.muted" }}
                _focusVisible={{ outline: "1.5px solid", outlineColor: "selection.solid", outlineOffset: "-1.5px" }}
                aria-current={active ? "page" : undefined}
                onClick={() =>
                  leaveEditor(() => {
                    setQuery("");
                    setSection(x);
                  })
                }
              >
                <Box as="span" flex="1" minW="0" truncate>
                  {x}
                </Box>
                {!!matches && (
                  <Text as="span" fontFamily="mono" fontSize="note" color="fg.subtle">
                    {matches}
                  </Text>
                )}
              </Box>
            );
          })}
        </Flex>
      </Flex>

      {/* the pane: the theme being edited, else the chosen section's settings, or every match */}
      {editing && !q ? (
        <ThemeEditor
          key={editing}
          id={editing}
          onDone={(message) => {
            setEditing(undefined);
            setThemeNote(message);
          }}
          onEdit={setEditing}
        />
      ) : (
      <Box flex="1" minW="0" overflowY="auto" fontSize="body" pb="3">
        {q && !shown.length && (
          <Text px="5" py="4" color="fg.muted">
            No setting matches “{query}”.
          </Text>
        )}
        {listed.map((x, i) => {
          const rows = shown.filter((s) => s.section === x);
          return (
            <Box key={x} borderTopWidth={i ? "1px" : undefined} borderColor="border.muted" pt="3" pb="1">
              {q && (
                <Text as="h3" fontWeight="semibold" color="fg.muted" px="6" pt="1" pb="1">
                  {x}
                </Text>
              )}
              {rows.map((s, n) => (
                <Fragment key={s.id}>
                  {!q && s.group && s.group !== rows[n - 1]?.group && (
                    <Text as="h3" fontWeight="semibold" color="fg.muted" px="6" pt={n ? "4" : "1"} pb="1">
                      {s.group}
                    </Text>
                  )}
                  {s.switch ? (
                    <Box data-setting={s.id} title={s.more} onContextMenu={s.menu ? (e) => openMenu(e, s.menu!, s.label) : undefined}>
                      <SwitchField
                        size="xs"
                        px="6"
                        minH="56px"
                        ariaLabel={s.label}
                        label={<Marked text={s.label} query={q} />}
                        hint={s.hint && <Marked text={s.hint} query={q} />}
                        checked={s.switch.checked}
                        onCheckedChange={s.switch.onChange}
                      />
                    </Box>
                  ) : (
                    <Flex align="center" gap="4" px="6" py="1.5" minH="56px" data-setting={s.id} title={s.more} onContextMenu={s.menu ? (e) => openMenu(e, s.menu!, s.label) : undefined}>
                      <Box flex="1" minW="0" display="flex" flexDirection="column" gap="0.5">
                        <Text>
                          <Marked text={s.label} query={q} />
                        </Text>
                        {s.hint && (
                          <Text fontSize="note" color="fg.subtle">
                            <Marked text={s.hint} query={q} />
                          </Text>
                        )}
                      </Box>
                      {s.control}
                    </Flex>
                  )}
                  {s.block}
                </Fragment>
              ))}
            </Box>
          );
        })}
      </Box>
      )}
      <AiThemeDialog
        onMade={(id) => {
          setQuery("");
          setSection("Appearance");
          setThemeNote(undefined);
          setEditing(id);
        }}
      />
    </Modal>
  );
}
