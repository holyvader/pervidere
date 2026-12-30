import { Box, Button, chakra, Flex, Kbd, type MenuEntry, Popover, Text, textPx } from "@pervidere/design-system";
import { menuHooks } from "../lib/menuHooks.ts";
import { IconChevronDown, IconBranch, IconFolder, IconFolderOpen, IconRescan, IconSearch, IconSettings } from "@pervidere/design-system/icons";
import { diffRequestOf, read } from "../lib/projects.ts";
import { switchTo, workspaceLabels } from "../lib/openProjects.ts";
import { frameworkName, type Framework } from "@pervidere/schema";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { SnapshotList } from "../lib/api.ts";
import { expandHome, looksLikePath, scannedFolders } from "../lib/folders.ts";
import { projectName, shortPath } from "../lib/paths.ts";
import { ensureProjectLabels, useLabels } from "../lib/projectLabels.ts";
import { useExplorer } from "../store.ts";
import { isComparison } from "../lib/diff.ts";
import { pathCopySubmenu, revealEntries } from "./menus/fileMenu.tsx";
import { openMenu } from "../lib/menuHost.ts";
import { groups as menuGroups } from "./menus/menuParts.ts";
import { projectMenuEntries } from "./menus/projectMenu.tsx";

/** "today 14:02", else "3 Nov 14:02": a snapshot's moment, short. */

const MOD = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform) ? "⌘" : "Ctrl+";

export interface FolderSwitcherProps {
  list?: SnapshotList;
  /** Opens a folder or file right away, with the remembered settings (a pasted path). */
  onScanPath: (path: string) => void;
  /** The open dialog: browse for a folder. */
  onBrowse: () => void;
  /** Manage projects: remove the ones no longer needed. */
  onManage: () => void;
}

type Item = { key: string; run: () => void };

/**
 * The folder being explored, in the middle of the bar, like an editor's project switcher. Opens
 * (click or ⌘O) a search over the recently scanned folders: pick one to open its newest snapshot,
 * paste a path and press Enter to scan it, rescan the current one, browse, or manage projects.
 */
export function FolderSwitcher({ list, onScanPath, onBrowse, onManage }: FolderSwitcherProps) {
  const snapshot = useExplorer((s) => s.snapshot);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // ⌘O / Ctrl+O from anywhere (instead of the browser's "open file")
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    // the menu bar's File → Switch Project… (lib/appMenu.ts)
    menuHooks.folderSwitcher = () => setOpen(true);
    return () => {
      window.removeEventListener("keydown", onKey);
      menuHooks.folderSwitcher = undefined;
    };
  }, []);

  const setOpenAndReset = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setQuery("");
      setActive(0);
    }
  };
  const close = () => setOpenAndReset(false);

  const folders = scannedFolders(list);
  const labelFor = useLabels();
  const currentDir = snapshot?.rootDir;
  const current = currentDir ? folders.find((f) => f.dir === currentDir) : undefined;
  const q = query.trim().toLowerCase();
  const asPath = looksLikePath(query) ? expandHome(query, folders.map((f) => f.dir)) : undefined;
  const recent = folders.filter((f) => f.dir !== currentDir && (!q || asPath || f.dir.toLowerCase().includes(q) || labelFor(f.dir).toLowerCase().includes(q)));
  // the recent folders' names from their package.json, read once each the first time the list opens
  const folderKey = folders.map((f) => f.dir).join("\n");
  useEffect(() => {
    if (open) ensureProjectLabels(folderKey.split("\n").filter(Boolean));
  }, [open, folderKey]);

  // everything ↑ / ↓ / Enter reach, in order
  const items: Item[] = [
    ...(asPath ? [{ key: "path", run: () => onScanPath(asPath) }] : []),
    // a recent project: what was last read of it at once, refreshed behind it
    ...recent.map((f) => ({ key: f.dir, run: () => void switchTo(f.dir) })),
    { key: "browse", run: onBrowse },
    { key: "manage", run: onManage },
  ];
  const activeKey = items[Math.min(active, items.length - 1)]?.key;
  const run = (key: string) => {
    const item = items.find((i) => i.key === key);
    close();
    item?.run();
  };
  const hover = (key: string) => setActive(Math.max(0, items.findIndex((i) => i.key === key)));

  // a thread's copy shows its project and title (the Projects panel lists every open one)
  const ws = currentDir ? workspaceLabels.of(currentDir) : undefined;
  const name = currentDir ? (ws ? ws.title : labelFor(currentDir)) : undefined;
  const refresh = () => {
    if (!currentDir) return;
    close();
    // the view on screen, read again in the background: a comparison compared again
    if (isComparison(snapshot) && snapshot?.diff) void read(currentDir, { diff: diffRequestOf(snapshot.diff) }, true);
    else void read(currentDir, { latest: snapshot?.commit?.ref }, true);
  };
  const trigger = (
    <Flex
      as="button"
      align="center"
      gap="1.5"
      h="26px"
      maxW="240px"
      minW="0"
      flexShrink={0}
      px="2"
      rounded="l2"
      cursor="pointer"
      fontSize={textPx(12.5)}
      _hover={{ bg: "bg.muted" }}
      aria-haspopup="dialog"
      onContextMenu={(e) =>
        openMenu(
          e,
          currentDir
            ? projectMenuEntries(currentDir, { navigate: [{ type: "item", value: "switch", label: "Switch folder…", hint: `${MOD}O`, onSelect: () => setOpen(true) }] })
            : menuGroups([{ type: "item", value: "switch", label: "Switch folder…", hint: `${MOD}O`, onSelect: () => setOpen(true) }]),
          name,
        )
      }
      aria-label={currentDir ? `Folder: ${currentDir}. Switch folder (${MOD}O)` : `Open a folder (${MOD}O)`}
      title={currentDir ? `${currentDir}\nSwitch folder (${MOD}O)` : `Open a folder (${MOD}O)`}
    >
      <Box color="fg.subtle" display="inline-flex" flexShrink={0}>
        {ws ? <IconBranch size={15} /> : <IconFolder size={15} />}
      </Box>
      {name ? (
        <>
          {ws && (
            <Text as="span" color="fg.subtle" truncate minW="0" flexShrink={1000}>
              {ws.project} ›
            </Text>
          )}
          <Text as="span" fontWeight="semibold" truncate minW="0">
            {name}
          </Text>
        </>
      ) : (
        <Text as="span" flex="1" minW="0" truncate textAlign="start" color="fg.subtle">
          Open a folder to explore…
        </Text>
      )}
      <Box color="fg.subtle" display="inline-flex" flexShrink={0}>
        <IconChevronDown size={13} />
      </Box>
    </Flex>
  );

  return (
    <Popover open={open} onOpenChange={setOpenAndReset} trigger={trigger} label="Switch folder" placement="bottom-start" gutter={6} width="520px" initialFocusEl={inputRef}>
      <Flex align="center" gap="2" px="3" h="44px" flexShrink={0} borderBottomWidth="1px" borderColor="border" color="fg.subtle">
        <IconSearch size={15} />
        <chakra.input
          ref={inputRef}
          flex="1"
          minW="0"
          bg="transparent"
          outline="none"
          color="fg"
          fontSize={textPx(13)}
          placeholder={folders.length ? "Search recent folders or paste a path…" : "Paste a folder path…"}
          aria-label="Search recent folders or paste a path"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (Math.min(a, items.length - 1) + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
            } else if (e.key === "Enter" && activeKey) {
              e.preventDefault();
              run(activeKey);
            }
          }}
        />
      </Flex>
      <Box overflowY="auto" maxH="min(60vh, 520px)" fontSize={textPx(12.5)}>
        {asPath && (
          <Section>
            <Row k="path" active={activeKey} onRun={run} onHover={hover} icon={<IconRescan size={14} />} name={`Open ${projectName(asPath)}`} path={asPath} meta={<Kbd size="sm">Enter</Kbd>} />
          </Section>
        )}
        {currentDir && !asPath && !q && (
          <Section label="Current">
            <Flex align="center" gap="2.5" px="2" py="1.5" rounded="l2" bg="selection.rowBg" title={currentDir} onContextMenu={(e) => openMenu(e, projectMenuEntries(currentDir, { own: [{ type: "item", value: "refresh", label: "Refresh", onSelect: refresh }] }), name)}>
              <FolderTile current />
              <FolderText name={labelFor(currentDir)} path={shortPath(currentDir)} framework={current?.framework ?? snapshot?.framework} />
              <Button
                size="xs"
                variant="outline"
                rounded="l2"
                bg="bg.panel"
                flexShrink={0}
                onClick={refresh}
              >
                <IconRescan size={13} /> Refresh
              </Button>
            </Flex>
          </Section>
        )}
        {recent.length > 0 && (
          <Section label="Recent" count={q && !asPath ? undefined : recent.length}>
            {recent.map((f) => (
              <Row
                key={f.dir}
                k={f.dir}
                active={activeKey}
                onRun={run}
                onHover={hover}
                icon={<IconFolder size={14} />}
                name={labelFor(f.dir)}
                path={shortPath(f.dir)}
                title={f.dir}
                framework={f.framework}
                menu={() => projectMenuEntries(f.dir, { navigate: [{ type: "item", value: "open", label: "Open", onSelect: () => run(f.dir) }] })}
              />
            ))}
          </Section>
        )}
        {q && !asPath && recent.length === 0 && (
          <Text px="4" py="3" color="fg.subtle">
            No recent folder matches “{query.trim()}”. Paste a full path to open another.
          </Text>
        )}
        <Section>
          <Row k="browse" active={activeKey} onRun={run} onHover={hover} icon={<IconFolderOpen size={14} />} name="Browse for a folder…" />
          <Row k="manage" active={activeKey} onRun={run} onHover={hover} icon={<IconSettings size={14} />} name="Manage projects…" hint="remove the ones you no longer need" />
        </Section>
      </Box>
    </Popover>
  );
}

function Section({ label, count, children }: { label?: string; count?: number; children: ReactNode }) {
  return (
    <Box p="1.5" _notFirst={{ borderTopWidth: "1px", borderColor: "border" }}>
      {label && (
        <Flex justify="space-between" px="2" pt="1.5" pb="1">
          <Text textStyle="panelLabel" color="fg.subtle">
            {label}
          </Text>
          {count !== undefined && (
            <Text fontSize={textPx(11)} color="fg.subtle">
              {count}
            </Text>
          )}
        </Flex>
      )}
      {children}
    </Box>
  );
}

function FolderTile({ current, children }: { current?: boolean; children?: ReactNode }) {
  return (
    <Flex
      align="center"
      justify="center"
      w="28px"
      h="28px"
      flexShrink={0}
      rounded="l2"
      borderWidth={current ? 0 : "1px"}
      borderColor="border"
      bg={current ? "selection.solid" : "bg.subtle"}
      color={current ? "accent.contrast" : "fg.subtle"}
    >
      {children ?? <IconFolderOpen size={15} />}
    </Flex>
  );
}

function FolderText({ name, path, framework, hint }: { name: string; path?: string; framework?: Framework; hint?: string }) {
  return (
    <Box flex="1" minW="0" textAlign="start">
      <Flex align="center" gap="1.5" fontWeight="semibold" whiteSpace="nowrap">
        <Text as="span" truncate>
          {name}
        </Text>
        {framework && (
          <Text as="span" fontSize={textPx(10.5)} fontWeight="medium" color="fg.muted" px="1" rounded="sm" borderWidth="1px" borderColor="border.emphasized" flexShrink={0}>
            {frameworkName(framework)}
          </Text>
        )}
        {hint && (
          <Text as="span" fontWeight="normal" color="fg.subtle" truncate>
            {hint}
          </Text>
        )}
      </Flex>
      {path && (
        <Text fontFamily="mono" fontSize={textPx(11)} color="fg.subtle" truncate title={path}>
          {path}
        </Text>
      )}
    </Box>
  );
}

function Row(props: { k: string; active?: string; onRun: (k: string) => void; onHover: (k: string) => void; icon: ReactNode; name: string; path?: string; title?: string; framework?: Framework; hint?: string; meta?: ReactNode; menu?: () => MenuEntry[] }) {
  const { k, active, onRun, onHover, icon, meta } = props;
  return (
    <Flex
      as="button"
      w="full"
      align="center"
      gap="2.5"
      px="2"
      py="1.5"
      rounded="l2"
      cursor="pointer"
      bg={k === active ? "bg.muted" : undefined}
      tabIndex={-1}
      onMouseMove={() => k !== active && onHover(k)}
      onClick={() => onRun(k)}
      title={props.title}
      onContextMenu={(e: React.MouseEvent) =>
        openMenu(
          e,
          props.menu?.() ??
          menuGroups(
            [{ type: "item", value: "open", label: props.path ? "Open" : props.name, onSelect: () => onRun(k) }],
            props.path ? [pathCopySubmenu(props.path, { root: props.path }), ...revealEntries(props.path, props.path)] : [],
          ),
          props.path ? props.name : undefined,
        )
      }
    >
      <FolderTile>{icon}</FolderTile>
      <FolderText name={props.name} path={props.path} framework={props.framework} hint={props.hint} />
      {meta && (
        <Text as="span" fontSize={textPx(11.5)} color="fg.subtle" textAlign="end" whiteSpace="nowrap" flexShrink={0} css={{ fontVariantNumeric: "tabular-nums" }}>
          {meta}
        </Text>
      )}
    </Flex>
  );
}
