import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { ActionIconButton, Button, EmptyState } from "@pervidere/design-system";
import { IconAgent, IconCopy, IconDebug, IconOpen, IconPlay } from "@pervidere/design-system/icons";
import type { TestError, TestFile, TestFrame, TestNode, TestPackage, TestResult } from "@pervidere/schema/tests";
import { useEffect, useMemo, useState } from "react";
import { fetchSource } from "../../lib/api.ts";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { canDebugPackage, pickRow, pkgRowKey, runAll, runFiles, runNodes, setTestsTab, type TestsTab, useRunCtx, useTests } from "../../lib/tests.ts";
import { crumbs, dur, emptyCopy, fileView, filesOf, findNode, nodeStatus, packageOfFile, type RunCtx, sideBySide, snippet, STATUS_WORD } from "../../lib/testsView.ts";
import { useExplorer } from "../../store.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { copyText } from "../menus/menuParts.ts";
import { askClaudeAbout, selectedTextAt } from "../menus/textMenu.tsx";
import { RunLog } from "../scripts/RunLog.tsx";
import { StatusIcon } from "./StatusIcon.tsx";
import { detailMenu, detailTabsMenu, expectedMenu, failureText, frameMenu, openInCode, packageMenu, tableRowMenu, tabMenu } from "./testsMenu.tsx";
import { CoverageTab } from "../coverage/CoverageTab.tsx";
import "./tests.css";

/** The picked row resolved: a package, a file, or a test / suite of a file. */
function usePicked(): { pkg?: TestPackage; file?: TestFile; node?: TestNode } {
  const picked = useTests((s) => s.picked);
  const info = useTests((s) => s.info);
  const c = useRunCtx();
  return useMemo(() => {
    if (!picked || !info) return {};
    if (picked.startsWith("pkg:")) {
      const pkg = info.packages.find((p) => pkgRowKey(p) === picked);
      return pkg ? { pkg } : {};
    }
    if (picked.startsWith("file:")) {
      const file = info.files.find((f) => f.file === picked.slice(5));
      return file ? { file } : {};
    }
    const file = info.files.find((f) => picked.startsWith(`${f.file}::`));
    if (!file) return {};
    const node = findNode(fileView(file, c).nodes, picked);
    return node ? { file, node } : { file };
  }, [picked, info, c]);
}

/** The Tests workspace's main area (F4): Result · Output · Coverage, and what can be done with the picked test on the right of the same bar. */
export function TestsWorkspace() {
  const tab = useTests((s) => s.tab);
  const run = useTests((s) => s.run);
  const output = useTests((s) => s.output);
  const tabs: { id: TestsTab; label: string }[] = [
    { id: "result", label: "Result" },
    { id: "output", label: "Output" },
    { id: "coverage", label: "Coverage" },
  ];
  return (
    <div className="pv-testsws" data-testid="tests-workspace">
      {/* the strip's gaps and the Copy button (R3): the views │ Copy command line; data-menu: ⇧F10 on a button */}
      <div className="pv-testsws__tabs" role="tablist" aria-label="Test detail" data-menu="" onContextMenu={menuOn(() => detailTabsMenu(tab, run?.command))}>
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="pv-line" onClick={() => setTestsTab(t.id)} onContextMenu={(e) => openMenu(e, () => tabMenu(t.id))}>
            {t.label}
          </button>
        ))}
        <span className="pv-tests__spacer" />
        <Actions />
      </div>
      {tab === "result" ? (
        <ResultPane />
      ) : tab === "coverage" ? (
        <CoverageTab />
      ) : (
        <div className="pv-testsws__output">
          {run && (
            // what was run, as the output's first line
            <div className="pv-testsws__cmd" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => [{ type: "item", value: "copy-command", label: "Copy command line", onSelect: () => copyText(run.command, "the command line") }])}>
              <span title={run.command}>{run.command}</span>
              <ActionIconButton label="Copy the command line" icon={<IconCopy />} size="2xs" color="fg.subtle" onClick={() => copyText(run.command, "the command line")} />
            </div>
          )}
          <RunLog
            log={output}
            label="Test output"
            resetKey={run?.id}
            empty={run ? "…" : "No run yet. Run tests to see their output here."}
            onLink={(file, line) => {
              const root = useExplorer.getState().snapshot?.rootDir ?? "";
              const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;
              const known = useTests.getState().info?.files.some((f) => f.file === rel) || !rel.startsWith("/");
              if (known) openInCode(rel, line);
            }}
            onClear={() => useTests.setState({ output: "" })}
          />
        </div>
      )}
    </div>
  );
}

function ResultPane() {
  const { pkg, file, node } = usePicked();
  const c = useRunCtx();
  const info = useTests((s) => s.info);
  if (node && file) return <NodeDetail file={file} node={node} c={c} />;
  if (file) return <FileDetail file={file} c={c} />;
  if (pkg) {
    const files = filesOf(info, pkg);
    return (
      <div className="pv-testsws__detail" data-menu="" tabIndex={-1} onContextMenu={menuOn(() => packageMenu(pkg))}>
        <div className="pv-testsws__title">{pkg.name ?? (pkg.dir || "project")}</div>
        <TestTable rows={files.map((f) => ({ key: `file:${f.file}`, name: f.file, status: fileView(f, c).status, ms: c.fileResults[f.file]?.durationMs }))} />
      </div>
    );
  }
  const empty = emptyCopy(info, c.run);
  return (
    <div className="pv-testsws__detail" data-menu="" tabIndex={-1} onContextMenu={menuOn(() => detailMenu(undefined))}>
      <EmptyState title={empty.title} description={empty.description}>
        {empty.run && (
          <Button size="xs" variant="outline" data-act="empty-run" onClick={() => void runAll()}>
            <IconPlay size={13} /> Run
          </Button>
        )}
      </EmptyState>
    </div>
  );
}

function TestTable({ rows }: { rows: { key: string; name: string; status: ReturnType<typeof nodeStatus>; ms?: number }[] }) {
  return (
    <table className="pv-testsws__table">
      <tbody>
        {rows.map((r) => (
          <tr
            key={r.key}
            data-key={r.key}
            tabIndex={0}
            data-menu=""
            onClick={() => pickRow(r.key)}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), pickRow(r.key))}
            onContextMenu={(e) => openMenu(e, () => tableRowMenu(r.key), r.name)}
          >
            <td>
              <StatusIcon status={r.status} />
            </td>
            <td className="pv-testsws__tname">{r.name}</td>
            <td className="pv-tests__dim">{STATUS_WORD[r.status]}</td>
            <td className="pv-tests__dur">{dur(r.ms)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What the picked test (or file) offers, in the bar: Run · Debug · Open test · Ask to fix when it failed. */
function Actions() {
  const { file, node } = usePicked();
  const c = useRunCtx();
  const engine = useEngine();
  const busy = useTests((s) => s.run?.status === "running" || !!s.starting);
  if (!file) return null;
  const result = node && c.results[node.id];
  const why = busy ? "A run is in progress" : undefined;
  const canDebug = canDebugPackage(file.package);
  return (
    <div className="pv-testsws__acts">
      <Button size="xs" variant="outline" data-act="detail-run" disabled={busy} title={why ?? "Run"} onClick={() => void (node ? runNodes([node.id]) : runFiles([file.file]))}>
        <IconPlay size={13} /> <span>Run</span>
      </Button>
      <Button size="xs" variant="outline" data-act="detail-debug" disabled={busy || !canDebug} title={why ?? (canDebug ? "Debug: stops at your breakpoints" : (packageOfFile(useTests.getState().info, file)?.debugNote?.why ?? "This runner can't be debugged from here yet"))} onClick={() => void (node ? runNodes([node.id], "debug") : runFiles([file.file], "debug"))}>
        <IconDebug size={13} /> <span>Debug</span>
      </Button>
      <Button size="xs" variant="outline" data-act="open-test" title="Open test" onClick={() => openInCode(file.file, node?.line)}>
        <IconOpen size={13} /> <span>Open test</span>
      </Button>
      {result?.status === "failed" && engine && (
        <Button size="xs" variant="outline" data-act="ask-fix" title={`Ask ${nameOf(engine)} to fix`} onClick={() => askClaudeAbout(failureText(result))}>
          <IconAgent size={13} /> <span>Ask {nameOf(engine)} to fix</span>
        </Button>
      )}
    </div>
  );
}

/** What is looked at: its result as an icon, the name, a word only when something is wrong; where it is and how long it took below. */
function DetailHead({ name, status, where, ms }: { name: string; status: ReturnType<typeof nodeStatus>; where: string; ms?: number }) {
  const word = STATUS_WORD[status];
  return (
    <div className="pv-testsws__head">
      <StatusIcon status={status} />
      <span className="pv-testsws__title">{name}</span>
      {status !== "passed" && (
        <span className="pv-testsws__status" data-st={status}>
          {word[0]!.toUpperCase() + word.slice(1)}
        </span>
      )}
      <span className="pv-testsws__where">{[where, dur(ms)].filter(Boolean).join(" · ")}</span>
    </div>
  );
}

function NodeDetail({ file, node, c }: { file: TestFile; node: TestNode; c: RunCtx }) {
  const status = nodeStatus(node, file.file, c);
  const result = c.results[node.id];
  const command = c.run?.command;
  return (
    <div className="pv-testsws__detail" data-menu="" tabIndex={-1} onContextMenu={menuOn(() => detailMenu({ file, node, ...(result ? { result } : {}) }, command))}>
      <DetailHead name={node.title} status={status} where={crumbs(file.file, node.titles).join(" › ")} {...(result?.durationMs !== undefined ? { ms: result.durationMs } : {})} />
      {status === "running" && <div className="pv-tests__dim">Running…</div>}
      {node.kind === "suite" || node.children?.length ? (
        <TestTable rows={(node.children ?? []).map((k) => ({ key: k.id, name: k.title, status: nodeStatus(k, file.file, c), ms: c.results[k.id]?.durationMs }))} />
      ) : status === "notrun" ? (
        <div className="pv-tests__dim">Not run yet</div>
      ) : null}
      {result?.errors?.map((e, i) => <ErrorView key={i} e={e} />)}
    </div>
  );
}

function FileDetail({ file, c }: { file: TestFile; c: RunCtx }) {
  const fv = fileView(file, c);
  const fr = c.fileResults[file.file];
  const run = c.run;
  const crashed = run?.status === "crashed" && run.files.includes(file.file) && !c.done[file.file];
  const leaves: { key: string; name: string; status: ReturnType<typeof nodeStatus>; ms?: number }[] = [];
  const walk = (list: readonly TestNode[], pre: string[]) => {
    for (const n of list) {
      if (n.kind === "suite" || n.children?.length) walk(n.children ?? [], n.kind === "suite" ? [...pre, n.title] : pre);
      else leaves.push({ key: n.id, name: [...pre, n.title].join(" › "), status: nodeStatus(n, file.file, c), ms: c.results[n.id]?.durationMs });
    }
  };
  walk(fv.nodes, []);
  return (
    <div className="pv-testsws__detail" data-menu="" tabIndex={-1} onContextMenu={menuOn(() => detailMenu({ file }, run?.command))}>
      <DetailHead name={file.file.split("/").pop()!} status={fv.status} where={file.file} {...(fr?.durationMs !== undefined ? { ms: fr.durationMs } : {})} />
      {crashed && (
        <div className="pv-testsws__crash">
          {run!.note ?? "The run crashed"} ·{" "}
          <button type="button" className="pv-tests__link" onClick={() => setTestsTab("output")}>
            Show output
          </button>
        </div>
      )}
      {file.parseError && <div className="pv-testsws__msg">Couldn't read the tests in this file: {file.parseError}</div>}
      {fr?.errors?.map((e, i) => <ErrorView key={i} e={e} />)}
      {leaves.length > 0 && <TestTable rows={leaves} />}
    </div>
  );
}

/** A failure: the message, Expected / Received, the own frames (a click shows the snippet, A18), the rest folded. */
function ErrorView({ e }: { e: TestError }) {
  const own = e.frames.filter((f) => f.own);
  const other = e.frames.length - own.length;
  const [showOther, setShowOther] = useState(false);
  return (
    <div className="pv-testsws__error">
      <pre className="pv-testsws__msg">{e.message}</pre>
      {(e.expected !== undefined || e.actual !== undefined) && (
        <table className="pv-testsws__diff" data-menu="" tabIndex={-1} onContextMenu={(ev) => openMenu(ev, () => expectedMenu(e, selectedTextAt(ev.target)))}>
          <thead>
            <tr>
              <th>Expected</th>
              <th>Received</th>
            </tr>
          </thead>
          <tbody>
            {sideBySide(e.expected ?? "", e.actual ?? "").map((r, i) => (
              <tr key={i}>
                <td data-only={r.eOnly || undefined}>{r.e ?? ""}</td>
                <td data-only={r.aOnly || undefined}>{r.a ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {e.frames.length > 0 && (
        <div className="pv-testsws__h">
          <span>Where</span>
          {other > 0 && (
            <button type="button" className="pv-tests__link" aria-expanded={showOther} onClick={() => setShowOther(!showOther)}>
              {showOther ? "Hide" : own.length ? `${other} more` : other} in node_modules
            </button>
          )}
        </div>
      )}
      {(showOther ? e.frames : own).map((f, i) => (
        <FrameRow key={`${f.file}:${f.line}:${i}`} f={f} first={f === own[0]} />
      ))}
    </div>
  );
}

// snippet sources, read once per file until something is written (then read again: N4)
const sources = new Map<string, Promise<string>>();
let sourcesWritten: unknown;
/** A place in the stack: its name opens it at the line, the row shows its code (the first one's is open). */
function FrameRow({ f, first }: { f: TestFrame; first: boolean }) {
  const [open, setOpen] = useState(first);
  const [text, setText] = useState<string>();
  const root = useExplorer((s) => s.snapshot?.rootDir);
  useEffect(() => {
    if (!open || !root || !f.own || text !== undefined) return;
    const written = useCodeEditor.getState().written;
    if (written !== sourcesWritten) {
      sources.clear();
      sourcesWritten = written;
    }
    const key = `${root}\0${f.file}`;
    let p = sources.get(key);
    if (!p) {
      p = fetchSource(root, "worktree", f.file).then((r) => r.text);
      sources.set(key, p);
      p.catch(() => sources.delete(key));
    }
    let live = true;
    p.then((t) => live && setText(t)).catch(() => live && setText(""));
    return () => {
      live = false;
    };
  }, [open, root, f, text]);
  const toggle = () => f.own && setOpen(!open);
  return (
    <div className="pv-testsws__frame" data-own={f.own || undefined}>
      <div className="pv-testsws__frame-row" data-menu="" tabIndex={0} onClick={toggle} onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && toggle()} aria-expanded={f.own ? open : undefined} onContextMenu={(e) => openMenu(e, () => frameMenu(f, open, toggle))}>
        <span className="pv-testsws__frame-at">
          {f.own ? (
            <button type="button" className="pv-link" data-act="open-at" title="Open at line" onClick={(e) => (e.stopPropagation(), openInCode(f.file, f.line))}>
              {f.file}:{f.line}
            </button>
          ) : (
            `${f.file}:${f.line}`
          )}
          {f.fn ? <span className="pv-tests__dim"> in {f.fn}</span> : null}
        </span>
      </div>
      {open && text !== undefined && (
        <pre className="pv-testsws__snippet">
          {snippet(text, f.line).map((l) => (
            <div key={l.n} data-at={l.at || undefined}>
              <span className="pv-testsws__ln">{l.n}</span>
              {l.text}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}
