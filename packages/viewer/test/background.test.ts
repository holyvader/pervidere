import { afterEach, expect, test } from "bun:test";
import type { LoopGraph } from "@pervidere/schema";
import * as desktop from "../../desktop/menu.cjs";
import { runMenuCommand } from "../src/lib/appMenu.ts";
import { useAssistants } from "../src/lib/assistants.ts";
import { backgroundState, setCloseChoice, useBackground } from "../src/lib/background.ts";
import { useFlowRuns } from "../src/lib/flowRuns.ts";
import { startFlowTriggers, turnFlowOn, useFlowTriggers } from "../src/lib/flowTriggers.ts";
import { useLoopFiles } from "../src/lib/loopFiles.ts";
import { newLoop } from "../src/lib/loopGraph.ts";
import { useExplorer } from "../src/store.ts";

/* What the desktop app is told about flows, for closing its window. */

const ROOT = "/bg/shop";
const g: LoopGraph = { ...newLoop("nightly"), start: "s", nodes: [{ id: "s", kind: "event", on: "schedule", every: { every: "day", at: "06:30" }, label: "Schedule", x: 0, y: 0 }, { id: "a", kind: "agent", label: "a", agent: "", instructions: "x", x: 0, y: 0 }], edges: [{ id: "1", from: "s", to: "a", when: "always" }] };
const real = { snapshot: useExplorer.getState().snapshot, on: useAssistants.getState().on, load: useLoopFiles.getState().load };
afterEach(() => {
  useExplorer.setState({ snapshot: real.snapshot });
  useAssistants.setState({ on: real.on });
  useLoopFiles.setState({ load: real.load, loops: undefined, root: undefined });
  useFlowTriggers.setState({ on: {}, times: {}, waiting: [] });
  useFlowRuns.setState({ runs: {}, place: {} });
  setCloseChoice("ask");
});

test("DESK-1 the desktop app learns which flows are on, what runs and what comes next, and your choice", async () => {
  useAssistants.setState({ on: ["claude"] });
  useLoopFiles.setState({ root: ROOT, loops: [{ name: "nightly", scope: "project", steps: 1, graph: g }], load: async () => {} });
  useExplorer.setState({ snapshot: { rootDir: ROOT, nodes: {}, edges: [] } } as never);
  const stop = startFlowTriggers();
  expect(backgroundState()).toMatchObject({ on: 0, close: "ask", project: "shop" });
  await turnFlowOn(ROOT, "project", g, "copy");
  expect(backgroundState(new Date(2026, 11, 25, 9))).toMatchObject({ on: 1, next: "nightly, tomorrow 06:30" });
  useFlowRuns.setState({ runs: { [ROOT]: [{ id: "r", flow: "nightly", scope: "project", why: "", at: 1, state: "running", where: "copy" }] } });
  expect(backgroundState().running).toBe("nightly");
  // "Don't ask again" comes back as a command, and all of it goes through main's sanitiser
  expect(runMenuCommand("background:keep")).toBe(true);
  expect(useBackground.getState().close).toBe("keep");
  expect(desktop.sanitizeState(JSON.stringify({ version: 1, commands: {}, lists: {}, background: backgroundState() }))!.background).toMatchObject({ on: 1, close: "keep", running: "nightly" });
  expect(runMenuCommand("background:never")).toBe(false);
  // with Claude off none of them starts
  useAssistants.setState({ on: [] });
  expect(backgroundState().on).toBe(0);
  stop();
});
