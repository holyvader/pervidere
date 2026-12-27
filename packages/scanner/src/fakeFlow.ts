import type { LoopGraph } from "@pervidere/schema";

/* How a drawn flow is marked in an answer, and the one the fake assistant draws. */

export const FLOW_FENCE = "pervidere-flow";

/** The fake assistant's flow (PERVIDERE_FAKE_AGENT=1): a new one, or the open one on Mondays with a checkpoint instead of the request. */
export function fakeFlow(name: string, from?: LoopGraph): Record<string, unknown> {
  if (from?.nodes.length) {
    const gone = new Set(from.nodes.filter((n) => n.kind === "action" && n.do === "request").map((n) => n.id));
    const kept = from.nodes.filter((n) => !gone.has(n.id)).map((n) => (n.kind === "event" && n.on === "schedule" ? { ...n, every: { every: "week", day: 1, at: "07:00" } } : n));
    return {
      name,
      description: from.description,
      max: from.max,
      start: from.start,
      nodes: [...kept, { id: "look", kind: "human", label: "Look at it", instructions: "Is this right?" }],
      edges: from.edges.map((e) => (gone.has(e.to) ? { ...e, to: "look" } : e)).filter((e) => !gone.has(e.from)),
      notes: [{ about: "Mondays", text: "The time stays 7:00.", step: from.start }],
    };
  }
  return {
    name,
    description: "Updates the packages on weekdays",
    max: 5,
    start: "when",
    nodes: [
      { id: "when", kind: "event", on: "schedule", label: "Schedule", every: { every: "weekdays", at: "07:00" } },
      { id: "update", kind: "agent", label: "Update packages", agent: "", instructions: "Update the packages. Leave major versions alone and list them." },
      { id: "tests", kind: "script", label: "Tests", script: "test" },
      { id: "fix", kind: "agent", label: "Fix", agent: "", instructions: "Make the tests pass again." },
      { id: "commit", kind: "action", label: "Commit changes", do: "commit" },
      { id: "push", kind: "action", label: "Push branch", do: "push" },
      { id: "request", kind: "action", label: "Open PR / MR", do: "request" },
    ],
    edges: [
      { from: "when", to: "update", when: "always" },
      { from: "update", to: "tests", when: "always" },
      { from: "tests", to: "commit", when: "pass" },
      { from: "tests", to: "fix", when: "fail", max: 2 },
      { from: "fix", to: "tests", when: "always" },
      { from: "commit", to: "push", when: "always" },
      { from: "push", to: "request", when: "pass" },
    ],
    notes: [
      { about: "When it runs", text: "7:00 is this computer's time.", step: "when" },
      { about: "If two fixes don't help", text: "The flow ends there: no commit, no PR.", step: "tests" },
    ],
  };
}

/** The same in a conversation's answer (the fake agent's `[[flow <name>]]`). */
export const flowBlock = (flow: unknown) => `\`\`\`${FLOW_FENCE}\n${JSON.stringify(flow, null, 2)}\n\`\`\``;
