import { Button } from "@pervidere/design-system";
import { IconContracts } from "@pervidere/design-system/icons";
import { useEffect } from "react";
import { closeCommitDialog } from "../../lib/commitDialog.ts";
import { type CommitContracts, commitContracts } from "../../lib/commitContracts.ts";
import { loadContracts, runLines, showContracts, useContracts, useContractViews } from "../../lib/contracts.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useTests } from "../../lib/tests.ts";
import { commitContractsMenu } from "./commitMenus.tsx";

/** Leaves the window for the first of the lines in the Contracts view. */
function show(c: CommitContracts) {
  closeCommitDialog();
  const l = c.lines[0];
  // `<folder>/.contracts/<file>`
  setTimeout(() => showContracts(l && { folder: l.file.startsWith(".contracts/") ? "" : l.file.slice(0, l.file.indexOf("/.contracts/")), line: l.key }), 0);
}

/** Over the Commit buttons: contracts that are broken, or that nobody checked. The commit still goes. */
export function CommitContractsLine() {
  const views = useContractViews();
  const error = useContracts((s) => s.error);
  const running = useTests((s) => s.run?.status === "running");
  // the files may have changed outside the app since they were last read
  useEffect(() => void loadContracts(), []);
  const c = commitContracts(views, error);
  if (!c) return null;
  const act = { show: () => show(c), run: () => void runLines(c.lines), again: () => void loadContracts(), running };
  return (
    <div className="pv-commit__contracts" data-commit-contracts={c.kind} data-menu="" tabIndex={0} role="group" aria-label={`Contracts: ${c.text}`} onContextMenu={(e) => openMenu(e, commitContractsMenu(c, act), "Contracts")}>
      <IconContracts size={14} />
      <span className="pv-commit__contracts-text">{c.text}</span>
      {c.kind === "stale" ? (
        <Button size="2xs" variant="ghost" disabled={running} onClick={act.run}>
          {running ? "Testing…" : "Run their tests"}
        </Button>
      ) : c.kind === "unread" ? (
        <Button size="2xs" variant="ghost" onClick={act.again}>
          Try again
        </Button>
      ) : (
        <Button size="2xs" variant="ghost" onClick={act.show}>
          Show
        </Button>
      )}
    </div>
  );
}
