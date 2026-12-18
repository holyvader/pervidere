import { Fragment, type ReactNode, useState } from "react";
import { type CodeFrame, fieldText, firstAppFrame, type LogEvent, maskSecrets, rowFields, shortPath, type StackFrame } from "../../lib/logParse.ts";
import { linkPieces } from "../../lib/testsView.ts";
import "./output.css";

/*
 * An output event drawn as a row (design A, "Script output formatting"): a one-line head that opens
 * to its fields, stack, code frame or fetches. Links carry `data-log-file` / `data-log-line` /
 * `data-log-col`: the list around them (StructuredLog, the Debug console) opens them on click.
 */

/** Text with `path:line` links, secrets in URLs masked. */
export function LinkText({ text }: { text: string }) {
  const pieces = linkPieces(maskSecrets(text));
  return (
    <>
      {pieces.map((p, i) =>
        "file" in p ? (
          <span key={i} className="rae-runlog__link" data-log-file={p.file} data-log-line={p.line} data-log-col={p.col}>
            {p.text}
          </span>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}

function FrameLink({ f, root }: { f: StackFrame; root?: string }) {
  if (!f.file || f.internal) return <span className="rae-log__dim">{f.file ? `${f.file}:${f.line}` : ""}</span>;
  return (
    <span className="rae-runlog__link" data-log-file={f.file} data-log-line={f.line} data-log-col={f.col} title={`${f.file}:${f.line}${f.col ? `:${f.col}` : ""}`}>
      {shortPath(f.file, root)}:{f.line}
      {f.col ? `:${f.col}` : ""}
    </span>
  );
}

/** A stack's frames: function and link per row; runs of Node / dependency frames folded into one row. */
export function FrameList({ frames, root }: { frames: StackFrame[]; root?: string }) {
  const [unfold, setUnfold] = useState(false);
  const rows: ReactNode[] = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    if (f.internal && !unfold) {
      let j = i;
      while (j < frames.length && frames[j]!.internal) j++;
      const run = frames.slice(i, j);
      rows.push(
        <Fragment key={i}>
          <button type="button" className="rae-log__fold" onClick={() => setUnfold(true)} title="Show Node and dependency frames">
            {run.length} internal frame{run.length === 1 ? "" : "s"}
          </button>
          <span className="rae-log__dim rae-log__ell">{run.map((x) => x.fn || x.file).join(" · ")}</span>
        </Fragment>,
      );
      i = j - 1;
      continue;
    }
    rows.push(
      <Fragment key={i}>
        <span className={f.app ? "rae-log__fn rae-log__fn--app" : f.internal ? "rae-log__fn rae-log__dim" : "rae-log__fn"}>{f.fn || "<anonymous>"}</span>
        <FrameLink f={f} root={root} />
      </Fragment>,
    );
  }
  return <div className="rae-log__frames">{rows}</div>;
}

/** A code frame (Babel / Next / Vite) as a small read-only block, the failing line marked. */
export function CodeFrameView({ frame, file }: { frame: CodeFrame; file?: StackFrame }) {
  return (
    <div className="rae-log__code">
      {file?.file && (
        <div className="rae-log__codefile">
          <span className="rae-runlog__link" data-log-file={file.file} data-log-line={file.line} data-log-col={file.col}>
            {file.file}
          </span>
        </div>
      )}
      {frame.lines.map((l) => (
        <Fragment key={l.n}>
          <div className={l.mark ? "rae-log__codeline rae-log__codeline--mark" : "rae-log__codeline"}>
            <span className="rae-log__ln">{l.n}</span>
            <span className="rae-log__ct">{l.text}</span>
          </div>
          {l.mark && frame.caret !== undefined && (
            <div className="rae-log__codeline rae-log__caret" aria-hidden="true">
              <span className="rae-log__ln" />
              <span className="rae-log__ct">{`${" ".repeat(frame.caret)}^`}</span>
            </div>
          )}
        </Fragment>
      ))}
    </div>
  );
}

const statusClass = (s: number) => (s >= 500 ? "rae-log__st--5" : s >= 400 ? "rae-log__st--4" : s >= 300 ? "rae-log__st--3" : "rae-log__st--2");
const BAR_TONES = ["rae-log__bar--a", "rae-log__bar--b", "rae-log__bar--c", "rae-log__bar--d"];
const ms = (n: number) => (n >= 10_000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const LEVEL_WORD = { error: "ERROR", warn: "WARN", info: "INFO", debug: "DEBUG" } as const;

/** A URL shown short: host's first label, then the path and query (secrets masked). */
function shortUrl(url: string): { host: string; rest: string } {
  try {
    const u = new URL(url);
    const label = u.hostname.split(".")[0]!;
    return { host: `${label}…`, rest: maskSecrets(`${u.pathname}${u.search}`) };
  } catch {
    return { host: "", rest: maskSecrets(url) };
  }
}

function Head({ e, root }: { e: LogEvent; root?: string }): ReactNode {
  switch (e.kind) {
    case "text":
      return (
        <span className={`rae-log__text rae-log__text--${e.level}`}>
          <LinkText text={e.raw} />
        </span>
      );
    case "json": {
      const chips = rowFields(e);
      return (
        <>
          {e.time && <span className="rae-log__time">{e.time}</span>}
          <span className={`rae-log__lvl rae-log__lvl--${e.level}`}>{LEVEL_WORD[e.level]}</span>
          <span className="rae-log__msg">
            <LinkText text={e.message} />
          </span>
          {e.errorType && <span className="rae-log__etype">{e.errorType}</span>}
          {e.errorMessage && <span className="rae-log__emsg">{maskSecrets(e.errorMessage)}</span>}
          {chips.map(([k, v]) => (
            <span key={k} className="rae-log__rowfield" data-log-field={k} data-log-value={fieldText(v)}>
              {k.replace(/\.(id|name)$/, "")} {fieldText(v)}
            </span>
          ))}
        </>
      );
    }
    case "error": {
      const site = e.reportedAt;
      return (
        <>
          {e.browser && <span className="rae-log__lvl rae-log__lvl--browser">BROWSER</span>}
          {!e.browser && <span className={`rae-log__lvl rae-log__lvl--${e.level}`}>{LEVEL_WORD[e.level]}</span>}
          {e.errorType && <span className="rae-log__etype">{e.errorType}</span>}
          <span className="rae-log__msg">
            <LinkText text={e.message} />
          </span>
          {site && (
            <span className="rae-log__site">
              reported by{" "}
              <span className="rae-runlog__link" data-log-file={site.file} data-log-line={site.line} data-log-col={site.col}>
                {site.file.split("/").pop()}:{site.line}
                {site.col ? `:${site.col}` : ""}
              </span>
            </span>
          )}
          {!site && !e.codeFrame && firstAppFrame(e.frames) && (
            <span className="rae-log__site">
              at <FrameLink f={firstAppFrame(e.frames)!} root={root} />
            </span>
          )}
        </>
      );
    }
    case "request": {
      const total = e.timing.reduce((s, t) => s + t.ms, 0) || e.ms;
      const bad = e.children.filter((c) => c.status >= 400);
      const worst = bad.reduce((m, c) => Math.max(m, c.status), 0);
      return (
        <>
          <span className="rae-log__lvl rae-log__lvl--req">{e.method}</span>
          <span className="rae-log__msg rae-log__path">{maskSecrets(e.path)}</span>
          <span className={`rae-log__st ${statusClass(e.status)}`}>{e.status}</span>
          <span className="rae-log__ms">{ms(e.ms)}</span>
          {e.timing.length > 0 && (
            <>
              <span className="rae-log__bar" role="img" aria-label={e.timing.map((t) => `${t.label} ${ms(t.ms)}`).join(", ")}>
                {e.timing.map((t, i) => (
                  <span key={t.label} className={BAR_TONES[i % BAR_TONES.length]} style={{ flexGrow: Math.max(t.ms, total / 100) }} />
                ))}
              </span>
              <span className="rae-log__timing">
                {e.timing.map((t, i) => (
                  <span key={t.label} className={`rae-log__tl ${BAR_TONES[i % BAR_TONES.length]}`}>
                    {t.label.replace("application-code", "app")} {Math.round(t.ms)}
                  </span>
                ))}
              </span>
            </>
          )}
          {bad.length > 0 && (
            <span className={`rae-log__upstream ${statusClass(worst)}`}>
              {bad.length} upstream {worst >= 500 ? "5xx" : "4xx"}
            </span>
          )}
          {bad.length === 0 && e.children.length > 0 && <span className="rae-log__dim">{e.children.length} fetches</span>}
        </>
      );
    }
  }
}

function Body({ e, root }: { e: LogEvent; root?: string }): ReactNode {
  const [asJson, setAsJson] = useState(false);
  switch (e.kind) {
    case "text":
      return null;
    case "json":
      return (
        <div className="rae-log__body">
          <div className="rae-log__fields">
            {e.fields.map(([k, v]) => (
              <span key={k} className={v === null ? "rae-log__field rae-log__field--null" : "rae-log__field"} data-log-field={k} data-log-value={fieldText(v)}>
                {k} <b>{maskSecrets(fieldText(v))}</b>
              </span>
            ))}
            <button type="button" className="rae-log__fold" onClick={() => setAsJson(!asJson)}>
              {asJson ? "Hide JSON" : "{ } Show as JSON"}
            </button>
          </div>
          {asJson && <pre className="rae-log__json">{maskSecrets(JSON.stringify(e.json, null, 2))}</pre>}
          {e.frames.length > 0 && <FrameList frames={e.frames} root={root} />}
        </div>
      );
    case "error":
      return (
        <div className="rae-log__body rae-log__body--split">
          {e.frames.length > 0 && <FrameList frames={e.frames} root={root} />}
          {e.codeFrame && <CodeFrameView frame={e.codeFrame} file={firstAppFrame(e.frames)} />}
        </div>
      );
    case "request":
      return (
        <div className="rae-log__body">
          <div className="rae-log__fetches">
            {e.children.map((c, i) => {
              const u = shortUrl(c.url);
              return (
                <Fragment key={i}>
                  <span className="rae-log__dim">{c.method}</span>
                  <span className={c.status >= 400 ? `rae-log__url ${statusClass(c.status)}` : "rae-log__url"} title={maskSecrets(c.url)}>
                    <span className="rae-log__dim">{u.host}</span>
                    {u.rest}
                  </span>
                  <span className={`rae-log__st ${statusClass(c.status)}`}>{c.status}</span>
                  <span className="rae-log__ms">{ms(c.ms)}</span>
                  <span className="rae-log__dim">{[c.cache, c.reason].filter(Boolean).join(" · ")}</span>
                </Fragment>
              );
            })}
          </div>
        </div>
      );
  }
}

/**
 * One event: its head (a button that opens it; `data-menu` so ⇧F10 opens its menu) and, open, its
 * body. `ekey` names it for the list's menu (`data-log-event`).
 */
export function LogEventRow({ e, ekey, open, onToggle, root, group = true }: { e: LogEvent; ekey: string; open: boolean; onToggle: () => void; root?: string; group?: boolean }) {
  const expandable = e.kind !== "text" && (e.kind !== "request" || e.children.length > 0) && (e.kind !== "json" || e.fields.length > 0 || e.frames.length > 0) && (e.kind !== "error" || e.frames.length > 0 || !!e.codeFrame);
  return (
    <div className={`rae-log__ev rae-log__ev--${e.kind} rae-log__ev--${e.level}${open ? " rae-log__ev--open" : ""}`} data-log-event={ekey}>
      <div
        className="rae-log__head"
        role={expandable ? "button" : undefined}
        tabIndex={expandable ? 0 : -1}
        data-menu=""
        aria-expanded={expandable ? open : undefined}
        onClick={(ev) => {
          // a link or a text selection inside the head isn't a toggle
          if (!expandable || (ev.target as HTMLElement).closest("[data-log-file]") || window.getSelection()?.toString()) return;
          onToggle();
        }}
        onKeyDown={(ev) => {
          if (expandable && (ev.key === "Enter" || ev.key === " ") && ev.target === ev.currentTarget) {
            ev.preventDefault();
            onToggle();
          }
        }}
      >
        <span className="rae-log__chev" aria-hidden="true">
          {expandable ? (open ? "▾" : "▸") : ""}
        </span>
        <Head e={e} root={root} />
        {group && e.count > 1 && <span className="rae-log__count">×{e.count}</span>}
      </div>
      {open && expandable && <Body e={e} root={root} />}
    </div>
  );
}
