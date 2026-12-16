import { Popover } from "@rae/design-system";
import { IconDebug, IconPlay, IconStop, IconTests } from "@rae/design-system/icons";
import type { TestFile } from "@rae/schema/tests";
import { useRef, useState } from "react";
import { canDebugPackage, canRunPackage, fileKey, installRunner, runFiles, showTests, stopTests, useNow, usePausedSite, useRunCtx, useTests } from "../../lib/tests.ts";
import { barMatch, barStatus, COVERAGE_READY, packageOfFile, testCount } from "../../lib/testsView.ts";
import { openMenu } from "../menus/menuHost.ts";
import { barMenu, openInCode, popoverRowMenu } from "./testsMenu.tsx";
import "./tests.css";

const base = (f: string) => f.split("/").pop() ?? f;

/**
 * The test bar over a file in Code (F6, D2: 28 px, per editor group): the file's tests (a source
 * file's by name or import, a test file itself), their status, ▶ Run · Debug, or ■ Stop while they run.
 */
export function TestBar({ file }: { file: string }) {
  const info = useTests((s) => s.info);
  const starting = useTests((s) => s.starting);
  const c = useRunCtx();
  const now = useNow();
  const paused = usePausedSite();
  const [listOpen, setListOpen] = useState(false);
  const listRef = useRef<HTMLButtonElement>(null);
  const m = barMatch(info, file);
  if (!m) return null;
  const tests: TestFile[] = m.kind === "test" ? [m.file] : m.tests;
  const sources = m.kind === "test" ? m.sources : [file];
  const files = tests.map((t) => t.file);
  const pkg = packageOfFile(info, tests[0]!);
  const running = c.run?.status === "running";
  const mine = running && c.run!.files.some((f) => files.includes(f));
  const status = barStatus(tests, c, now, mine ? paused : undefined);
  const failed = Object.values(c.results).filter((r) => files.includes(r.file) && r.status === "failed");
  const busyOther = (running && !mine) || !!starting;
  const notReady = pkg && pkg.state !== "ready" ? pkg.why : undefined;
  const debugWhy = pkg?.runner === "bun" ? "bun test can't be debugged from here yet" : pkg && !canDebugPackage(pkg.dir) ? `${pkg.runner} can't be debugged from here` : undefined;
  const disabledWhy = busyOther ? "A run is in progress: Stop it in Tests" : notReady;
  const label = `Tests for ${base(file)}`;
  const count = m.kind === "test" ? testCount(m.file, c) : 0;
  return (
    <div className="rae-testbar" role="toolbar" aria-label={label} data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => barMenu(file, tests, sources, failed), label)}>
      <IconTests size={14} className="rae-testbar__icon" aria-hidden />
      {m.kind === "test" ? (
        <>
          <span className="rae-testbar__dim">
            {count} {count === 1 ? "test" : "tests"}
          </span>
          <span className="rae-testbar__status" aria-live="polite" data-st={c.run?.status}>
            {status}
          </span>
          {sources[0] && (
            <span className="rae-testbar__dim">
              Tests{" "}
              <button type="button" className="rae-testbar__link" onClick={() => openInCode(sources[0]!)}>
                {base(sources[0])}
              </button>
            </span>
          )}
        </>
      ) : (
        <>
          <span className="rae-testbar__dim">{m.byImport ? "Tested by" : "Tests"}</span>
          {tests.length === 1 ? (
            <button type="button" className="rae-testbar__link" onClick={() => openInCode(tests[0]!.file)} title={tests[0]!.file}>
              {base(tests[0]!.file)}
            </button>
          ) : (
            <Popover
              open={listOpen}
              onOpenChange={setListOpen}
              label={`Test files of ${base(file)}`}
              width="320px"
              placement="bottom-start"
              trigger={
                <button ref={listRef} type="button" className="rae-testbar__link" onClick={() => setListOpen(!listOpen)}>
                  {tests.length} test files
                </button>
              }
            >
              {/* the list's gaps: the bar's menu (portaled, so not inside the bar's own handler; R7) */}
              <div className="rae-testbar__list" role="list" onContextMenu={(e) => openMenu(e, () => barMenu(file, tests, sources, failed), label)}>
                {tests.map((t) => (
                  <button
                    key={t.file}
                    type="button"
                    role="listitem"
                    className="rae-testbar__list-row"
                    data-menu=""
                    onClick={() => {
                      setListOpen(false);
                      openInCode(t.file);
                    }}
                    onContextMenu={(e) => openMenu(e, () => popoverRowMenu(t))}
                  >
                    {t.file}
                  </button>
                ))}
              </div>
            </Popover>
          )}
          {m.byImport && <span className="rae-testbar__dim">(import)</span>}
          <span className="rae-testbar__status" aria-live="polite" data-st={c.run?.status}>
            {status}
          </span>
        </>
      )}
      {notReady && <span className="rae-testbar__why">{notReady}</span>}
      <span className="rae-testbar__spacer" />
      {pkg?.state === "notInstalled" && !mine ? (
        // F1 / design: Install in place of the run buttons (runs `(install)` in the Scripts console)
        <button type="button" className="rae-testbar__btn" data-act="bar-install" disabled={busyOther} title={busyOther ? "A run is in progress: Stop it in Tests" : "Install: runs the folder's install in the Scripts console"} onClick={() => installRunner()}>
          Install
        </button>
      ) : mine ? (
        <button type="button" className="rae-testbar__btn" data-act="bar-stop" data-stop="" onClick={() => void stopTests()}>
          <IconStop size={12} /> Stop
        </button>
      ) : (
        <>
          <button type="button" className="rae-testbar__btn" data-act="bar-run" disabled={!!disabledWhy || !pkg || !canRunPackage(pkg.dir)} title={disabledWhy ?? `Run ${files.length === 1 ? base(files[0]!) : `${files.length} test files`}`} onClick={() => void runFiles(files)}>
            <IconPlay size={12} /> Run
          </button>
          <button type="button" className="rae-testbar__btn" data-act="bar-debug" disabled={!!disabledWhy || !!debugWhy || !pkg} title={disabledWhy ?? debugWhy ?? "Debug: stops at your breakpoints"} onClick={() => void runFiles(files, "debug")}>
            <IconDebug size={12} /> Debug
          </button>
          {COVERAGE_READY && (
            <button type="button" className="rae-testbar__btn" disabled>
              Coverage
            </button>
          )}
        </>
      )}
      <button type="button" className="rae-testbar__link rae-testbar__show" onClick={() => showTests(fileKey(files[0]!))} title="Show in Tests">
        Show in Tests
      </button>
    </div>
  );
}
