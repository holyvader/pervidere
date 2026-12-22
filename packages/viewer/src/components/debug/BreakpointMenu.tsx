import { ContextMenu, type MenuEntry } from "@pervidere/design-system";
import { IconDebug, IconLogpoint, IconTrash } from "@pervidere/design-system/icons";
import { useEffect, useRef, useState } from "react";
import { breakpointAt, removeBreakpoint, setBreakpoint, toggleBreakpoint, useDebugger } from "../../lib/debugger.ts";
import "./debug.css";

/*
 * The breakpoint gutter's right-click menu (lib/breakpointGutter.ts) and its field for a condition or
 * a log message (VS Code's inline breakpoint editor): Enter saves, Escape cancels. Mounted once.
 */
export function BreakpointMenu() {
  const menu = useDebugger((s) => s.menu);
  const edit = useDebugger((s) => s.edit);
  const close = () => useDebugger.setState({ menu: undefined });
  const entries: MenuEntry[] = [];
  if (menu) {
    const bp = breakpointAt(menu.file, menu.line);
    const ask = (kind: "condition" | "log") => useDebugger.setState({ menu: undefined, edit: { file: menu.file, line: menu.line, kind, x: menu.x, y: menu.y } });
    if (!bp) {
      entries.push(
        { type: "item", value: "add", label: "Add breakpoint", icon: <IconDebug size={14} />, onSelect: () => toggleBreakpoint(menu.file, menu.line) },
        { type: "item", value: "cond", label: "Add conditional breakpoint…", onSelect: () => ask("condition") },
        { type: "item", value: "log", label: "Add logpoint…", icon: <IconLogpoint size={14} />, onSelect: () => ask("log") },
      );
    } else {
      entries.push(
        bp.log
          ? { type: "item", value: "log", label: "Edit log message…", icon: <IconLogpoint size={14} />, onSelect: () => ask("log") }
          : { type: "item", value: "cond", label: bp.condition ? "Edit condition…" : "Add condition…", onSelect: () => ask("condition") },
        bp.log
          ? { type: "item", value: "tobp", label: "Make it a breakpoint", onSelect: () => setBreakpoint(menu.file, menu.line, { log: "" }) }
          : { type: "item", value: "tolog", label: "Make it a logpoint…", icon: <IconLogpoint size={14} />, onSelect: () => ask("log") },
        { type: "item", value: "toggle", label: bp.enabled ? "Disable" : "Enable", onSelect: () => setBreakpoint(menu.file, menu.line, { enabled: !bp.enabled }) },
        { type: "separator" },
        { type: "item", value: "remove", label: "Remove", icon: <IconTrash size={14} />, onSelect: () => removeBreakpoint(bp.id) },
      );
    }
  }
  return (
    <>
      {menu && <ContextMenu at={{ x: menu.x, y: menu.y }} onClose={close} title={`Line ${menu.line}`} entries={entries} />}
      {edit && <BreakpointField key={`${edit.file}:${edit.line}:${edit.kind}`} />}
    </>
  );
}

function BreakpointField() {
  const edit = useDebugger((s) => s.edit)!;
  const bp = breakpointAt(edit.file, edit.line);
  const [text, setText] = useState(edit.kind === "log" ? (bp?.log ?? "") : (bp?.condition ?? ""));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const done = () => useDebugger.setState({ edit: undefined });
  const save = () => {
    const t = text.trim();
    if (edit.kind === "log") {
      // an empty message on a new line adds nothing; on a logpoint it makes it a breakpoint again
      if (t || bp) setBreakpoint(edit.file, edit.line, { log: t, condition: "" });
    } else if (t || bp) setBreakpoint(edit.file, edit.line, { condition: t });
    done();
  };
  const left = Math.min(edit.x, window.innerWidth - 420);
  const top = Math.min(edit.y, window.innerHeight - 90);
  return (
    <div className="pv-bpfield" style={{ left, top }} role="dialog" aria-label={edit.kind === "log" ? "Log message" : "Breakpoint condition"}>
      <label className="pv-bpfield__label" htmlFor="pv-bpfield-input">
        {edit.kind === "log" ? `Logpoint on line ${edit.line}: values to log, comma-separated (as DevTools)` : `Pause on line ${edit.line} only when this is true`}
      </label>
      <input
        id="pv-bpfield-input"
        ref={input}
        className="pv-bpfield__input"
        spellCheck={false}
        value={text}
        placeholder={edit.kind === "log" ? 'e.g. "rendered", user.name, rank' : "e.g. user.id === 2"}
        onChange={(e) => setText(e.target.value)}
        onBlur={done}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            done();
          }
        }}
      />
      <span className="pv-bpfield__hint">Enter to save · Esc to cancel</span>
    </div>
  );
}
