import type { MenuEntry } from "@pervidere/design-system";
import { IconClear, IconClose, IconDebug, IconPlay, IconRestart, IconStop } from "@pervidere/design-system/icons";
import { keyHint } from "../../lib/keymap.ts";
import type { RunView } from "../../lib/scripts.ts";
import { copyText, groups, later } from "../menus/menuParts.ts";

/** What a script row's menu acts with (the Scripts console passes the store's actions). */
export interface ScriptRowActions {
  show: (name: string) => void;
  run: (name: string, opts?: { debug?: boolean }) => void;
  restart: (name: string, opts?: { debug?: boolean }) => void;
  stop: (name: string) => void;
  dismiss: (name: string) => void;
  clearLog: (name: string) => void;
  openPackageJson?: () => void;
  freePort?: (port: number) => void;
}

/**
 * A script row's right-click menu (CLAUDE.md order): Show output · run / restart / stop · Copy command,
 * Copy URL, Open package.json · Clear output, Dismiss this run.
 */
export function scriptRowMenu(name: string, o: { command?: string; run?: RunView; install: boolean; /** The port it serves on: its bar's menu frees it. */ port?: number }, a: ScriptRowActions): MenuEntry[] {
  const r = o.run;
  const going = r?.summary.status === "running";
  const I = 14;
  return groups(
    [{ type: "item", value: "show", label: "Show output", onSelect: () => a.show(name) }],
    going
      ? [
          { type: "item", value: "restart", label: "Restart", icon: <IconRestart size={I} />, onSelect: () => a.restart(name) },
          ...(o.install ? [] : [{ type: "item" as const, value: "restart-debug", label: r?.summary.debug ? "Restart without the debugger" : "Restart with the debugger", icon: <IconDebug size={I} />, onSelect: () => a.restart(name, { debug: !r?.summary.debug }) }]),
          { type: "item", value: "stop", label: "Stop", icon: <IconStop size={I} />, onSelect: () => a.stop(name) },
        ]
      : [
          { type: "item", value: "run", label: o.install ? "Install the dependencies" : "Run", icon: <IconPlay size={I} />, onSelect: () => a.run(name) },
          ...(o.install ? [] : [{ type: "item" as const, value: "run-debug", label: "Run with the debugger", icon: <IconDebug size={I} />, onSelect: () => a.run(name, { debug: true }) }]),
        ],
    [
      { type: "item", value: "copy-cmd", label: "Copy command", onSelect: () => copyText(o.command ?? name, "the command") },
      ...(r?.summary.url ? [{ type: "item" as const, value: "copy-url", label: "Copy URL", onSelect: () => copyText(r.summary.url!, "the URL") }] : []),
      ...(a.openPackageJson ? [{ type: "item" as const, value: "pkg", label: "Open package.json", onSelect: a.openPackageJson }] : []),
    ],
    o.port !== undefined && a.freePort ? [{ type: "item", value: "free-port", label: `Free port ${o.port}…`, onSelect: later(() => a.freePort!(o.port!)) }] : [],
    // destructive last
    r
      ? [
          { type: "item", value: "clear", label: "Clear output", icon: <IconClear size={I} />, hint: keyHint("clearOutput"), disabled: !r.log, onSelect: () => a.clearLog(name) },
          ...(going ? [] : [{ type: "item" as const, value: "dismiss", label: "Dismiss this run", icon: <IconClose size={I} />, onSelect: () => a.dismiss(name) }]),
        ]
      : [],
  );
}
