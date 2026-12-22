import { Button, SegmentedControl, Spinner } from "@pervidere/design-system";
import { IconPlay } from "@pervidere/design-system/icons";
import type { Snapshot } from "@pervidere/schema";
import { type RefObject, useCallback, useMemo, useState } from "react";
import type { GraphIndex } from "../../graph/relations.ts";
import { DEV_SCRIPTS, runBranch, runnableSha, useBranchRun } from "../../lib/branchRun.ts";
import type { Comparison } from "../../lib/compareDialog.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { beforeChanges, ownDevServer } from "../../lib/comparePreview.ts";
import { useScripts } from "../../lib/scripts.ts";
import { useExplorer } from "../../store.ts";
import { EmbeddedPreview } from "../views/PreviewView.tsx";

/*
 * All changes → Live preview, for a comparison: the compared commit running (Run this branch: a copy
 * of its own, its dev server; lib/branchRun.ts) in the window's own Live preview. "Side by side" puts
 * your app (your own dev server, the files on disk) beside it as Before, on the same page: a move in
 * one is followed in the other. Picks on either page go to the window, never to the main one.
 */

export function ComparePreview({
  comparison,
  snapshot,
  index,
  shown,
  goPath,
  onPick,
  container,
  active,
}: {
  comparison: Comparison;
  snapshot: Snapshot;
  index: GraphIndex;
  shown?: string;
  /** A page to show (a pick in the list), each new `n` once. */
  goPath?: { path: string; n: number };
  onPick: (id: string) => void;
  container: RefObject<HTMLElement | null>;
  active: boolean;
}) {
  const [sides, setSides] = usePersistentState<"after" | "both">("pervidere.comparePreviewSides", "after");
  const run = useBranchRun();
  const sha = runnableSha(snapshot);
  const mine = !!sha && run.sha === sha && run.rootDir === snapshot.rootDir;
  const afterUrl = mine && run.phase === "running" ? run.url : undefined;

  // your app: the project as open in the main window, its own dev server
  const own = useExplorer((s) => s.snapshot);
  const ownIndex = useExplorer((s) => s.index);
  const runs = useScripts((s) => s.runs);
  const info = useScripts((s) => s.info);
  const beforeUrl = own ? ownDevServer(own.rootDir, runs, afterUrl) : undefined;
  const marks = useMemo(() => (own ? beforeChanges(snapshot, own) : undefined), [snapshot, own]);
  const devScript = info ? DEV_SCRIPTS.find((s) => info.scripts[s]) : undefined;

  // the two pages follow each other (and a pick in the list moves both)
  const [nav, setNav] = useState<{ path: string; n: number; from?: "before" | "after" }>();
  const [lastGo, setLastGo] = useState(goPath?.n);
  if (goPath && goPath.n !== lastGo) {
    setLastGo(goPath.n);
    setNav((v) => ({ path: goPath.path, n: (v?.n ?? 0) + 1 }));
  }
  const moved = useCallback(
    (from: "before" | "after") => (path: string) =>
      setNav((v) => (v?.path === path ? v : { path, n: (v?.n ?? 0) + 1, from })),
    [],
  );
  const onAfter = useMemo(() => moved("after"), [moved]);
  const onBefore = useMemo(() => moved("before"), [moved]);
  const goFor = (side: "before" | "after") => (nav && nav.from !== side ? { path: nav.path, n: nav.n } : undefined);

  const label = comparison.label;
  const afterEmpty = (
    <div className="pv-cpreview__card">
      {!sha ? (
        <p>This comparison is of the working tree: the main window's Live preview shows it.</p>
      ) : mine && run.phase === "failed" ? (
        <>
          <p>Couldn't run {label}: {run.error ?? run.line}</p>
          <Button size="xs" variant="outline" onClick={() => void runBranch(snapshot)}>
            <IconPlay size={12} /> Try again
          </Button>
        </>
      ) : mine && run.phase ? (
        <>
          <p>
            <Spinner size="xs" /> {run.phase === "cloning" ? "Copying the commit" : run.phase === "installing" ? "Installing its dependencies" : "Starting its dev server"}…
          </p>
          {run.line && <p className="pv-cpreview__line">{run.line}</p>}
        </>
      ) : (
        <>
          <p>
            Run {label} to see it: a copy of the commit gets its dependencies and its own dev server. Your checkout and your dev server
            aren't touched.
          </p>
          <Button size="xs" variant="solid" onClick={() => void runBranch(snapshot)}>
            <IconPlay size={12} /> Run this branch
          </Button>
        </>
      )}
    </div>
  );
  const beforeEmpty = (
    <div className="pv-cpreview__card">
      <p>Your app isn't running: start its dev server to see it beside the branch.</p>
      {devScript && (
        <Button size="xs" variant="outline" onClick={() => void useScripts.getState().run(devScript)}>
          <IconPlay size={12} /> {devScript}
        </Button>
      )}
    </div>
  );

  return (
    <div className="pv-cpreview" data-sides={sides} style={active ? undefined : { display: "none" }}>
      <div className="pv-cpreview__head">
        <SegmentedControl
          label="Pages shown"
          value={sides}
          onValueChange={(v) => setSides(v as "after" | "both")}
          options={[
            { value: "after", label: "This branch", title: "The compared commit's app" },
            { value: "both", label: "Side by side", title: "Your app (Before) beside the compared commit's (After), on the same page" },
          ]}
        />
      </div>
      <div className="pv-cpreview__panes">
        {sides === "both" && own && (
          <div className="pv-cpreview__pane">
            <EmbeddedPreview
              snapshot={own}
              active={active}
              embed={{
                target: beforeUrl,
                empty: beforeEmpty,
                label: "Before · your app",
                index: ownIndex ?? undefined,
                onPick,
                shown,
                changes: marks,
                goTo: goFor("before"),
                onPath: onBefore,
                storeKey: `${own.rootDir}|before`,
                container,
              }}
            />
          </div>
        )}
        <div className="pv-cpreview__pane">
          <EmbeddedPreview
            snapshot={snapshot}
            active={active}
            embed={{
              target: afterUrl,
              empty: afterEmpty,
              label: sides === "both" ? `After · ${label}` : label,
              index,
              onPick,
              shown,
              goTo: goFor("after"),
              onPath: onAfter,
              storeKey: `${snapshot.rootDir}|after`,
              container,
            }}
          />
        </div>
      </div>
    </div>
  );
}
