import { setMenuEntriesFilter } from "@pervidere/design-system";
import { currentEngine, useAgent } from "./agent.ts";
import { useLoop } from "./agentLoop.ts";
import { menuFor } from "./assistantMenus.ts";
import { useAssistants } from "./assistants.ts";
import { touchViews } from "./viewContainers.ts";

/*
 * What follows when an assistant is turned on or off, or another one is picked (imported once, by
 * App.tsx): the menus' words, the view's tab and title, which tools are looked for, and with every
 * assistant off, the panel put away.
 */

setMenuEntriesFilter((entries) => menuFor(entries, currentEngine()));

let shown = currentEngine();
function follow() {
  const now = currentEngine();
  if (now === shown) return;
  shown = now;
  touchViews();
  // agents, skills and flows are Claude Code's: what was armed or open for it goes
  if (now !== "claude") {
    useLoop.setState({ armed: undefined, armedGraph: undefined });
    if (useAgent.getState().libraryOpen) useAgent.getState().showLibrary(false);
  }
}
useAgent.subscribe(follow);
useAssistants.subscribe((s, prev) => {
  follow();
  if (s.on === prev.on) return;
  if (!s.on.length && useAgent.getState().open) useAgent.getState().setOpen(false);
  // a tool turned on just now: is it installed?
  if (s.on.length && useAgent.getState().status) void useAgent.getState().checkStatus();
});
