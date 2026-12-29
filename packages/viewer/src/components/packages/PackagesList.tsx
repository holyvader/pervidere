import { Button, Spinner } from "@pervidere/design-system";
import type { PackageFolder } from "@pervidere/schema";
import { useState } from "react";
import { installAndRunAgain, installPackages, notNow, type PackagesFailure, usePackages } from "../../lib/packages.ts";
import { failedText, inText, othersText, remedyText } from "../../lib/packagesText.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { failureEntries, folderEntries, folderName, openAsking, packageEntries, packagesActions } from "./packagesMenus.tsx";
import "./packages.css";

/** The outdated packages by folder (the status bar's list, the Welcome step), each folder with its own Install. */
export function PackagesList({ root, folders, onOpen }: { root: string; folders: readonly PackageFolder[]; onOpen?: () => void }) {
  return (
    <div className="pv-packages">
      {folders.map((f) => (
        <Folder key={f.dir} root={root} f={f} folders={folders} onOpen={onOpen} />
      ))}
    </div>
  );
}

/** Rows shown before "Show all". */
const SHORT = 8;

function Folder({ root, f, folders, onOpen }: { root: string; f: PackageFolder; folders: readonly PackageFolder[]; onOpen?: () => void }) {
  const install = usePackages((s) => s.installs[f.dir]);
  const busy = usePackages((s) => !!s.busy[root]);
  const actions = () => packagesActions(root, folders);
  return (
    <section
      className="pv-packages__folder"
      data-menu=""
      tabIndex={-1}
      aria-label={folderName(f)}
      onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => folderEntries(f, actions()), folderName(f)))}
    >
      <div className="pv-packages__head">
        <span className="pv-packages__name" title={f.dir}>{folderName(f)}</span>
        <code>{f.command}</code>
        {install?.state === "running" ? (
          <Spinner size="xs" aria-label={`Installing in ${folderName(f)}`} />
        ) : (
          (folders.length > 1 || install) && (
            <Button size="xs" variant="outline" disabled={busy} aria-label={`Install in ${folderName(f)}`} onClick={() => void installPackages(root, [f.dir])}>
              {install ? "Try again" : "Install"}
            </Button>
          )
        )}
      </div>
      {install?.state === "failed" && <pre className="pv-packages__log">{install.log || "The install failed"}</pre>}
      <Changes f={f} root={root} folders={folders} onOpen={onOpen} />
    </section>
  );
}

/** `root` with `folders`: each package has its menu and opens its line in package.json. */
function Changes({ f, root, folders, onOpen }: { f: PackageFolder; root: string; folders: readonly PackageFolder[]; onOpen?: () => void }) {
  const [all, setAll] = useState(false);
  const shown = all || f.changes.length <= SHORT + 1 ? f.changes : f.changes.slice(0, SHORT);
  const others = othersText(f);
  return (
    <ul className="pv-packages__list">
      {shown.map((c) => (
        <li key={`${c.name} ${c.have} ${c.want}`}>
          <button
            type="button"
            className="pv-packages__row"
            data-menu=""
            title={`Go to ${c.name} in package.json`}
            onClick={() => (onOpen?.(), openAsking(f, c))}
            onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => packageEntries(f, c, packagesActions(root, folders)), c.name))}
          >
            <span className="pv-packages__pkg">{c.name}</span>
            {inText(c) && <span className="pv-packages__in" title={c.in.map((d) => d || folderName(f)).join("\n")}>{inText(c)}</span>}
            <span className="pv-packages__have">{c.have ?? "not installed"}</span>
            <span aria-hidden>→</span>
            <span className="pv-packages__want">{c.want}</span>
          </button>
        </li>
      ))}
      {shown.length < f.changes.length && (
        <li>
          <button type="button" className="pv-packages__row pv-packages__more" onClick={() => setAll(true)}>Show all {f.changes.length}</button>
        </li>
      )}
      {others && <li className="pv-packages__others">{others}</li>}
    </ul>
  );
}

/** The Scripts tab, over the output of a script that failed because of its packages. */
export function PackagesFailureCard({ f }: { f: PackagesFailure }) {
  const busy = usePackages((s) => !!s.busy[f.root]);
  const title = failedText(f.script, f.culprits);
  return (
    <div className="pv-packages__failure" role="group" aria-label={title} data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => failureEntries(f, busy), f.script)}>
      <div>
        <b>{title}</b>
        <span title={remedyText(f.folder, f.never)}>{remedyText(f.folder, f.never)}</span>
      </div>
      <Button size="xs" colorPalette="accent" disabled={busy} title={f.folder.command} onClick={() => void installAndRunAgain(f)}>{busy ? "Installing…" : "Install and run again"}</Button>
      <Button size="xs" variant="ghost" onClick={() => notNow(f.run)}>Not now</Button>
    </div>
  );
}
