import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconCopy, IconEdit, IconKey, IconPlus, IconRescan, IconTrash } from "@pervidere/design-system/icons";
import type { AgentEngine, McpEntry, McpServer } from "@pervidere/schema";
import { useAgent } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { openPlainFile } from "../../lib/codeEditor.ts";
import { whatIs } from "../../lib/mcp.ts";
import { canRevealFiles, REVEAL_LABEL, revealFile } from "../../lib/revealFile.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";

/* The right-click menus of Settings › MCP servers, in the house order: own actions · copy and reveal · Ask Claude · remove last. */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

export interface McpActions {
  edit: () => void;
  remove: () => void;
  add: (e: AgentEngine) => void;
  use: (use: boolean) => void;
  check: () => void;
  checking: boolean;
  /** The assistants that need a sign-in to it. */
  signIn: AgentEngine[];
  sign: (e: AgentEngine) => void;
  canAdd: AgentEngine[];
}

/** Opens an assistant's file: the project's in the editor, yours in the system's file manager. */
export function openMcpFile(file: string, shown: string) {
  const inProject = !shown.startsWith("~") && !shown.startsWith("/");
  if (inProject) {
    useExplorer.getState().setSettingsOpen(false);
    openPlainFile(shown);
  } else if (canRevealFiles()) void revealFile(file).catch((e: Error) => useExplorer.getState().notify(e.message, "failed"));
  else copyText(file, "the path");
}
export const fileActionLabel = (shown: string) => (!shown.startsWith("~") && !shown.startsWith("/") ? "Open the file" : canRevealFiles() ? REVEAL_LABEL : "Copy the file's path");

/** Each file it's in: one entry, or a list. */
function fileEntries(entries: readonly Pick<McpEntry, "file" | "shown">[]): MenuEntry[] {
  const files = [...new Map(entries.map((e) => [e.file, e])).values()];
  if (files.length === 1) return [item("file", fileActionLabel(files[0]!.shown), () => openMcpFile(files[0]!.file, files[0]!.shown))];
  return [{ type: "submenu", value: "files", label: "Show the file", entries: files.map((f) => item(`file:${f.shown}`, f.shown, () => openMcpFile(f.file, f.shown))) }];
}

export function askAbout(text: string) {
  useExplorer.getState().setSettingsOpen(false);
  const a = useAgent.getState();
  if (!a.open) a.setOpen(true);
  a.insertText(text);
}

export function mcpServerMenu(s: McpServer, a: McpActions): MenuEntry[] {
  const own = s.entries.filter((e) => e.def && !e.above);
  const asks = s.entries.find((e) => e.use);
  const def = s.entries.find((e) => e.def)?.def;
  return groups(
    [
      ...(own.length ? [item("edit", "Edit", a.edit, { icon: <IconEdit size={I} /> })] : []),
      ...(asks && asks.use !== "yes" ? [item("use", "Use it", () => a.use(true), { icon: <IconCheck size={I} /> })] : []),
      ...(asks && asks.use !== "no" ? [item("dont-use", "Don't use it", () => a.use(false))] : []),
      item("check", "Check connections", a.check, { icon: <IconRescan size={I} />, disabled: a.checking }),
      ...a.signIn.map((e) => item(`sign:${e}`, `Sign in to it in ${nameOf(e)}…`, () => a.sign(e), { icon: <IconKey size={I} /> })),
      ...a.canAdd.map((e) => item(`add:${e}`, `Add to ${nameOf(e)}`, () => a.add(e), { icon: <IconPlus size={I} /> })),
    ],
    [
      { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy-name", "Name", () => copyText(s.name, "the name")), ...(def ? [item("copy-what", def.type === "command" ? "Command" : "Address", () => copyText(whatIs(def), def.type === "command" ? "the command" : "the address"))] : []), item("copy-paths", s.entries.length > 1 ? "File paths" : "File path", () => copyText([...new Set(s.entries.map((e) => e.file))].join("\n"), s.entries.length > 1 ? "the paths" : "the path"))] },
      ...fileEntries(s.entries),
    ],
    [item("ask", "Ask Claude about it", () => askAbout(`About the MCP server "${s.name}" (${s.entries.map((e) => e.shown).join(", ")}): `), { icon: <IconAgent size={I} /> })],
    s.entries.some((e) => !e.above) ? [item("remove", "Remove…", a.remove, { icon: <IconTrash size={I} /> })] : [],
  );
}

/** A server from a claude.ai account or a plugin. */
export const elsewhereMenu = (name: string, address: string, check: () => void): MenuEntry[] => groups([item("check", "Check connections", check, { icon: <IconRescan size={I} /> })], [item("copy-name", "Copy name", () => copyText(name, "the name")), item("copy-address", "Copy address", () => copyText(address, "the address"))]);

/** A file that can't be read. */
export const brokenMenu = (b: { file: string; shown: string; message: string; line?: number }, who: AgentEngine, reload: () => void): MenuEntry[] =>
  groups([item("reload", "Read again", reload, { icon: <IconRescan size={I} /> })], [item("copy-path", "Copy path", () => copyText(b.file, "the path"), { icon: <IconCopy size={I} /> }), ...fileEntries([b])], [item("ask", "Ask Claude about it", () => askAbout(`${nameOf(who)}'s settings file ${b.shown} can't be read${b.line ? ` (line ${b.line})` : ""}: ${b.message}. What's wrong with it?\n`), { icon: <IconAgent size={I} /> })]);

/** The page's empty area. */
export const mcpPageMenu = (o: { add: () => void; check: () => void; reload: () => void; checking: boolean }): MenuEntry[] => groups([item("add", "Add server", o.add, { icon: <IconPlus size={I} /> }), item("check", "Check connections", o.check, { icon: <IconCheck size={I} />, disabled: o.checking }), item("reload", "Read again", o.reload, { icon: <IconRescan size={I} /> })]);
