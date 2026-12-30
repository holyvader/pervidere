import { setMenuEntriesFilter } from "@pervidere/design-system";
import { libraryHooks, useLibrary } from "./agentLibrary.ts";
import { agentHooks, askAs, currentEngine, useAgent } from "./agent.ts";
import { menuFor } from "./assistantMenus.ts";
import { useAssistants } from "./assistants.ts";
import { leaveTerminalsOff } from "./chatTerminal.ts";
import { touchViews } from "./viewContainers.ts";

/*
 * What follows when an assistant is turned on or off, or another one is picked (imported once, by
 * App.tsx): the menus' words, the view's tab and title, which tools are looked for, and with every
 * assistant off, the panel put away.
 */

setMenuEntriesFilter((entries) => menuFor(entries, currentEngine(), { on: useAssistants.getState().on, busy: useAgent.getState().running, askAs }));

libraryHooks.engine = () => currentEngine() ?? "claude";

let shown = currentEngine();
function follow() {
  const now = currentEngine();
  if (now === shown) return;
  shown = now;
  touchViews();
  // each has its own agents and skills
  const { root } = useLibrary.getState();
  if (root) void useLibrary.getState().load(root);
}
useAgent.subscribe(follow);
useAssistants.subscribe((s, prev) => {
  follow();
  if (s.on === prev.on) return;
  leaveTerminalsOff(s.on);
  if (!s.on.length && useAgent.getState().open) useAgent.getState().setOpen(false);
  // the first one turned on: there on the right (in dock mode its box is)
  if (s.on.length && !prev.on.length && !agentHooks.instead()) useAgent.getState().setOpen(true);
  // a tool turned on just now: is it installed?
  if (s.on.length && useAgent.getState().status) void useAgent.getState().checkStatus();
});
