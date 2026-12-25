// Flows that go on with the window closed, as plain decisions (no `require("electron")`: unit-tested
// with bun). The page says how many flows are on and what you chose (viewer lib/appMenu.ts, the menu's
// state); main.cjs hides the window instead of closing it, shows the icon in the menu bar and undoes
// both when the window is opened again. Nothing runs after Quit.
"use strict";

const CLOSE_CHOICES = ["ask", "keep", "quit"];

/** The page's part of the state, reduced to what is used here; undefined when there is none. */
function sanitizeBackground(raw, cut) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const count = (n) => (Number.isSafeInteger(n) && n > 0 ? Math.min(n, 999) : 0);
  const text = (s) => cut(s, 80)?.trim() || undefined;
  const out = { on: count(raw.on), close: CLOSE_CHOICES.includes(raw.close) ? raw.close : "ask", raise: count(raw.raise), project: text(raw.project), running: text(raw.running), next: text(raw.next) };
  if (raw.asks === true) out.asks = true;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/** What closing the window does: "close" it (the app quits), "hide" it, or "ask" first. */
function onClose({ leaving, updating, bg }) {
  if (leaving || updating || !bg || (!bg.on && !bg.running)) return "close";
  return bg.close === "keep" ? "hide" : bg.close === "quit" ? "close" : "ask";
}

const flows = (n) => `${n} ${n === 1 ? "flow is" : "flows are"} on`;
/** The question's words. */
function question(bg) {
  const what = bg.on ? `${flows(bg.on)}${bg.project ? ` in ${bg.project}` : ""}` : `The flow ${bg.running} is running`;
  return {
    message: "Keep flows running with the window closed?",
    detail: `${what}. Pervidere can stay in the menu bar and go on. If you quit, flows wait until you open it again.`,
    buttons: ["Keep Running", "Quit", "Cancel"],
    checkboxLabel: "Don't ask again (Settings › Assistants)",
  };
}

/** The menu bar icon's menu: what goes on, then Open and Quit. `action`: what main does on a click. */
function trayTemplate(bg) {
  const items = [];
  if (bg?.running) items.push(bg.asks ? { label: `${bg.running} needs you…`, action: "open" } : { label: `Running: ${bg.running}`, enabled: false });
  items.push({ label: bg?.on ? `${flows(bg.on)}${bg.project ? ` in ${bg.project}` : ""}` : "No flow is on", enabled: false });
  if (bg?.on && bg.next) items.push({ label: `Next: ${bg.next}`, enabled: false });
  items.push({ type: "separator" }, { label: "Open Pervidere", action: "open" }, { label: "Quit Pervidere", action: "quit" });
  return items;
}

module.exports = { sanitizeBackground, onClose, question, trayTemplate };
