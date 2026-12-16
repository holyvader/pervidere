import { IconChevronRight, IconCopy, IconRescan, IconRestart, IconTrash, IconWarning } from "@rae/design-system/icons";
import { useState } from "react";
import { clearUserData } from "../../lib/storage.ts";
import { clearAllCoverage } from "../../lib/coverage.ts";
import "./errorScreen.css";

/*
 * What an error boundary shows (ErrorBoundary.tsx). Plain elements and the theme's CSS variables
 * (with fallbacks), no design-system components: the app-wide one renders even when the design
 * system's provider is what broke.
 */

/** Ways out that depend on where the error is (App.tsx gives them; the app-wide one has none). */
export interface Recovery {
  /** Reads the open project again (a fresh snapshot), then tries again. */
  rescan?: () => Promise<unknown>;
  /** The saved state that belongs to this view or panel: "Reset" forgets it and reloads. */
  reset?: { label: string; keys: (key: string) => boolean; what: string };
}

interface Props {
  area: string;
  kind: "app" | "view" | "panel";
  error: Error;
  componentStack?: string;
  tries: number;
  onRetry: () => void;
  recovery?: Recovery;
}

/** The window opens on the diagram after a reset, so a view that keeps breaking isn't opened again. */
const toDiagram = () => {
  try {
    localStorage.setItem("rae.viewMode", JSON.stringify("diagram"));
  } catch {
    // storage unavailable: the reload opens wherever it was
  }
};

function detailsText(area: string, error: Error, componentStack?: string): string {
  return [
    `${area}: ${error.name}: ${error.message}`,
    "",
    error.stack ?? "(no stack)",
    ...(componentStack ? ["", "Component stack:", componentStack.replace(/^\n+/, "")] : []),
    "",
    `URL: ${location.href}`,
    `Agent: ${navigator.userAgent}`,
    `Time: ${new Date().toISOString()}`,
  ].join("\n");
}

export function ErrorScreen({ area, kind, error, componentStack, tries, onRetry, recovery }: Props) {
  const [confirm, setConfirm] = useState<"reset" | "clear">();
  const [busy, setBusy] = useState<string>();
  const [copied, setCopied] = useState<"Copied" | "Couldn't copy: select the details below">();
  const [open, setOpen] = useState(kind === "app");
  const details = detailsText(area, error, componentStack);
  const title = kind === "app" ? "React App Explorer hit an error" : `The ${area} hit an error`;
  const lead =
    kind === "app"
      ? "The window couldn't be drawn. Your files and snapshots are safe: this is the viewer's own error."
      : kind === "view"
        ? "This view stopped drawing. The rest of the window still works: switch views, or try one of these."
        : "This panel stopped drawing. The rest of the window still works.";

  const copy = () => {
    const said = (what: NonNullable<typeof copied>) => {
      setCopied(what);
      setTimeout(() => setCopied(undefined), 2000);
    };
    // no clipboard permission (a web view, an insecure origin): the details open to be selected
    const failed = () => (setOpen(true), said("Couldn't copy: select the details below"));
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(details).then(() => said("Copied"), failed);
  };
  const rescan = async () => {
    if (!recovery?.rescan) return;
    setBusy("Rescanning…");
    try {
      await recovery.rescan();
    } finally {
      setBusy(undefined);
    }
    onRetry();
  };
  const forget = async (keys: (key: string) => boolean, all = false) => {
    setBusy("Clearing…");
    await clearUserData(keys);
    // Clear user data also deletes the coverage runs kept on disk, every project's (spec §F11, A37; code review S6)
    if (all) await clearAllCoverage().catch(() => {});
    toDiagram();
    location.reload();
  };

  return (
    <div className="rae-error" data-kind={kind} role="alert" aria-live="assertive">
      <div className="rae-error__card">
        <div className="rae-error__head">
          <span className="rae-error__icon" aria-hidden>
            <IconWarning size={kind === "panel" ? 16 : 20} />
          </span>
          <div className="rae-error__titles">
            <h2 className="rae-error__title">{title}</h2>
            {kind !== "panel" && <p className="rae-error__lead">{lead}</p>}
          </div>
        </div>

        <pre className="rae-error__message">
          <span className="rae-error__name">{error.name}:</span> {error.message || "(no message)"}
        </pre>
        {tries >= 2 && <p className="rae-error__hint">It broke again after {tries} tries. A rescan or a reset of its saved state usually gets past bad saved data.</p>}

        {confirm ? (
          <div className="rae-error__confirm" role="group" aria-label="Confirm">
            <p>
              {confirm === "clear"
                ? "Forget everything the app keeps on this device: settings, open tabs, each project's diagram, the recent projects list. Snapshots and your project's files stay. The window reloads."
                : `Forget ${recovery?.reset?.what}. The window reloads on the diagram.`}
            </p>
            <div className="rae-error__actions">
              <button type="button" className="rae-error__btn" data-variant="danger" disabled={!!busy} onClick={() => void (confirm === "clear" ? forget(() => true, true) : forget(recovery!.reset!.keys))}>
                <IconTrash size={14} /> {busy ?? (confirm === "clear" ? "Clear and reload" : "Reset and reload")}
              </button>
              <button type="button" className="rae-error__btn" disabled={!!busy} onClick={() => setConfirm(undefined)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="rae-error__actions">
              <button type="button" className="rae-error__btn" data-variant="primary" disabled={!!busy} onClick={onRetry} autoFocus={kind !== "panel"}>
                <IconRestart size={14} /> Try again
              </button>
              {kind !== "panel" && (
                <button type="button" className="rae-error__btn" disabled={!!busy} onClick={() => location.reload()}>
                  Reload window
                </button>
              )}
              {recovery?.rescan && (
                <button type="button" className="rae-error__btn" disabled={!!busy} onClick={() => void rescan()} title="Read the project again: a fresh snapshot">
                  <IconRescan size={14} /> {busy ?? "Rescan project"}
                </button>
              )}
            </div>
            <div className="rae-error__actions rae-error__actions--quiet">
              {recovery?.reset && (
                <button type="button" className="rae-error__link" onClick={() => setConfirm("reset")} title={`Forget ${recovery.reset.what}`}>
                  {recovery.reset.label}…
                </button>
              )}
              <button type="button" className="rae-error__link" data-variant="danger" onClick={() => setConfirm("clear")} title="Settings, tabs, diagrams, recent projects">
                Clear user data…
              </button>
              <button type="button" className="rae-error__link" onClick={copy} title="Copy the error and its stack, for a bug report">
                <IconCopy size={12} /> {copied ?? "Copy details"}
              </button>
            </div>
          </>
        )}

        <div className="rae-error__details" data-open={open || undefined}>
          <button type="button" className="rae-error__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            <IconChevronRight size={12} className="rae-error__chevron" /> Details
          </button>
          {open && <pre className="rae-error__stack">{details}</pre>}
        </div>
      </div>
    </div>
  );
}
