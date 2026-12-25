import { useMemo } from "react";
import { useAiName } from "../../lib/agent.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { anyScriptUp, INTRO_KEYS } from "../../lib/intro.ts";
import { type IntroStep, stepsFor } from "../../lib/introSteps.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { canMovePreview } from "../../lib/previewWindow.ts";
import { useScripts } from "../../lib/scripts.ts";
import { isAway } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";

/** The steps as they stand, followed. */
export function useIntroSteps(): IntroStep[] {
  const snapshot = useExplorer((s) => s.snapshot);
  const assistantsOn = useAssistants((s) => s.on.length > 0);
  const aiName = useAiName();
  const scriptUp = useScripts(anyScriptUp);
  const loaded = usePreviewDebug((s) => s.loaded);
  const running = scriptUp || loaded;
  return useMemo(() => stepsFor({ snapshot, assistantsOn, aiName, running, desktop: canMovePreview(), canWelcome: !!snapshot && !isAway(snapshot), keys: INTRO_KEYS }), [snapshot, assistantsOn, aiName, running]);
}
