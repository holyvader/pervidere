import { Button } from "@pervidere/design-system";
import type { ReactNode } from "react";
import { canInitRepository, initRepository, useGitInit, workingTreeRoot } from "../../lib/gitInit.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { noRepoMenu } from "./gitInitMenus.tsx";

/**
 * A "not a git repository" place (the Changes view, the Git panel; owner feedback OF2): its own
 * right-click menu (also ⇧F10 / the Menu key: `data-menu`) around what it says.
 */
export function NoRepoState({ children, refresh, className, place, state }: { children: ReactNode; refresh: () => void; className?: string; place: string; state?: string }) {
  const dir = workingTreeRoot();
  return (
    <div
      className={className}
      data-norepo={place}
      data-state={state}
      tabIndex={0}
      data-menu=""
      aria-label="Not a git repository"
      onContextMenu={(e) => {
        // the place's own menu, not the panel's around it
        e.stopPropagation();
        if (dir) openMenu(e, noRepoMenu(dir, refresh), "Not a git repository");
        else e.preventDefault();
      }}
    >
      {children}
    </div>
  );
}

/** Initialize Git Repository (git init in the project folder), while it's offered. */
export function InitRepoButton({ mt }: { mt?: string }) {
  const busy = useGitInit((s) => s.busy);
  if (!workingTreeRoot()) return null;
  return (
    <Button size="xs" variant="outline" mt={mt} onClick={() => void initRepository()} disabled={busy || !canInitRepository()} data-git-init="">
      Initialize Git Repository
    </Button>
  );
}
