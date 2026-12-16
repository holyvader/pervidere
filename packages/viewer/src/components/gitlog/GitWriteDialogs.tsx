import { useGitWrite } from "../../lib/gitWrite.ts";
import { NewBranchDialog } from "./NewBranchDialog.tsx";
import { SwitchBranchDialog } from "./SwitchBranchDialog.tsx";

/** The open F11 dialog, if any (lib/gitWrite.ts); a fresh one each time it opens. */
export function GitWriteDialogs() {
  const ask = useGitWrite((s) => s.ask);
  if (!ask) return null;
  return ask.kind === "new" ? <NewBranchDialog key={`new:${ask.sha}`} sha={ask.sha} label={ask.label} /> : <SwitchBranchDialog key={`switch:${ask.branch}`} branch={ask.branch} />;
}
