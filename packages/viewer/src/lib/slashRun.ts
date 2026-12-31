import { useExplorer } from "../store.ts";
import { aiName, MODEL_CHOICES, useAgent } from "./agent.ts";
import { showPlace } from "./libraryPlace.ts";
import type { SlashCommand } from "./slashCommands.ts";

/**
 * Does an `app` command. `keep`: it can't be done now (said in a notice), so what's written stays.
 * `help` is the message box's own (it opens the list).
 */
export function runAppCommand({ command, args }: { command: SlashCommand; args: string }, busy: boolean): { keep: boolean } {
  const a = useAgent.getState();
  const x = useExplorer.getState();
  switch (command.name) {
    case "clear":
      if (busy) {
        x.notify(`${aiName()} is still working: stop it first, then /clear`, "warning");
        return { keep: true };
      }
      a.reset();
      break;
    case "model": {
      const name = args.toLowerCase();
      if (name !== "default" && !MODEL_CHOICES.includes(name)) {
        x.notify(`${args ? `No model "${args}". ` : `Model: ${a.modelChoice || "default"}. `}Write /model and one of: default, ${MODEL_CHOICES.join(", ")}`, args ? "warning" : "info");
        return { keep: !!args };
      }
      a.setModelChoice(name === "default" ? "" : name);
      x.notify(`Model from the next message: ${name}`, "done");
      break;
    }
    case "resume":
      a.showHistory(true);
      break;
    case "skills":
    case "agents":
      showPlace(command.name === "skills" ? "skill" : "agent");
      break;
    case "mcp":
      x.setSettingsOpen(true, "MCP servers");
      break;
    case "config":
      x.setSettingsOpen(true);
      break;
  }
  return { keep: false };
}
