import { Button, Popover, Spinner } from "@pervidere/design-system";
import { IconClose, IconDone, IconWarning } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useState } from "react";
import { cancelScan, dismissScan } from "../lib/scanJob.ts";
import { retryRead } from "../lib/projects.ts";
import { progressOf, scanOutcome, scanSteps, scanTitle } from "../lib/scanProgress.ts";
import { type ScanState, useExplorer } from "../store.ts";
import { openMenu } from "./menus/menuHost.ts";
import { scanMenuEntries } from "./menus/scanMenu.tsx";

/*
 * Reading a project, in the status bar's right end, where its files and elements are counted
 * otherwise (Bart, 2026-12-23: opening a project must not be distracting, nothing over the canvas). It
 * says the step with a thin bar; a click opens the steps and Cancel. A read that ends well just
 * gives the place back to the numbers; one that fails stays until it is dismissed.
 */
export function ScanStatus({ children }: { /** What the place shows otherwise. */ children?: ReactNode }) {
  const scan = useExplorer((s) => s.scan);
  const shown = scanOutcome(scan);
  return (
    <>
      {/* the start and the end only: the counts would be read out several times a second */}
      <span className="pv-scan__live" role="status">
        {scan && !scan.quiet ? scanTitle(scan) : ""}
      </span>
      {scan && shown ? <ScanItem scan={scan} /> : children}
    </>
  );
}

function ScanItem({ scan }: { scan: ScanState }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const outcome = scanOutcome(scan);
  const running = outcome === "running";
  // the clock of the step without a count (TypeScript loading the project)
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [running]);
  const { value, text } = progressOf(scan, now);
  const title = scanTitle(scan);
  const retry = () => {
    setOpen(false);
    void retryRead(scan.path);
  };
  return (
    <>
      <span className="pv-status__divider" />
      <Popover
        open={open}
        onOpenChange={setOpen}
        label={title}
        placement="top-end"
        width="300px"
        trigger={
          <button
            type="button"
            className="pv-scan"
            data-scan={outcome}
            data-menu=""
            aria-label={running ? `${title}: show the steps` : `${title}: show why`}
            title={title}
            onContextMenu={(e) => openMenu(e, () => scanMenuEntries(scan, { show: () => setOpen(true), retry, cancel: cancelScan, dismiss: dismissScan }), title)}
          >
            {running ? <Spinner size="xs" /> : outcome === "cancelled" ? null : <IconWarning size={13} aria-hidden />}
            <span className="pv-scan__text">{running ? text : title}</span>
            {running && (
              <span className="pv-scan__bar" aria-hidden>
                <span style={{ width: `${value}%` }} />
              </span>
            )}
          </button>
        }
      >
        <div className="pv-scan__pop" onContextMenu={(e) => openMenu(e, () => scanMenuEntries(scan, { retry, cancel: cancelScan, dismiss: dismissScan }), title)}>
          <div className="pv-scan__head">
            <span className="pv-scan__title" title={scan.path}>
              {title}
            </span>
            {running ? (
              <Button size="2xs" variant="outline" onClick={cancelScan}>
                Cancel
              </Button>
            ) : (
              <Button size="2xs" variant="outline" onClick={retry}>
                Try again
              </Button>
            )}
          </div>
          {running && (
            <ul className="pv-scan__steps">
              {scanSteps(scan, now).map((s) => (
                <li key={s.name} data-state={s.state}>
                  <span className="pv-scan__mark">{s.state === "done" ? <IconDone size={13} aria-label="Done" /> : s.state === "now" ? <Spinner size="xs" /> : null}</span>
                  {s.name}
                  {s.value && <span className="pv-scan__value">{s.value}</span>}
                </li>
              ))}
            </ul>
          )}
          {running && scan.reason === "outdated" && <p className="pv-scan__note">Read again because the app was updated.</p>}
          {!running && scan.message && <pre className="pv-scan__why">{scan.message}</pre>}
        </div>
      </Popover>
      {!running && (
        <button type="button" className="pv-scan__x" aria-label="Dismiss" title="Dismiss" onClick={dismissScan}>
          <IconClose size={11} aria-hidden />
        </button>
      )}
    </>
  );
}
