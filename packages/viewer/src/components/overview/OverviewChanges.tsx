import { Button, Spinner } from "@pervidere/design-system";
import type { GitStatus, GitStatusFile } from "@pervidere/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSource } from "../../lib/api.ts";
import { FILE_TONE, sinceWords } from "../../lib/changesList.ts";
import { LETTER } from "../../lib/gitCommitFiles.ts";
import { diffLines, foldUnchanged, firstRows } from "../../lib/lineDiff.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { type NodeDiff, useColoured } from "../../lib/nodeDiff.ts";
import { type OverviewCard, pickUnit, useOverview } from "../../lib/overview.ts";
import { countsOf, type FolderChanges, forgetChanges, useOverviewChanges } from "../../lib/overviewChanges.ts";
import { InlineRow } from "../DiffCode.tsx";
import { openRow } from "../projects/projectActions.ts";
import { FileIcon } from "../views/HitCode.tsx";
import "../nodeDiff.css";
import { openChanges } from "./overviewActions.ts";
import { CountsText } from "./OverviewCards.tsx";
import { fileMenu, projectMenu } from "./overviewMenus.tsx";

/* The side panel's Changes: each project's changed files, and under them the lines of the one picked. */

const FILES_SHOWN = 200;
const LINES_SHOWN = 1500;

/** The server reads git only in folders the app has opened: a worktree made elsewhere wasn't. */
export const isUnopened = (e: Pick<FolderChanges, "error"> | undefined) => !!e?.error?.startsWith("Open this folder");

/** A folder the app has never opened: nothing of it is read before you do. */
export function Unopened({ card, what }: { card: OverviewCard; what: string }) {
  return (
    <div className="pv-ov__note" data-unopened="">
      <span>{card.name} hasn't been opened here yet. {what}</span>
      <Button size="xs" variant="outline" onClick={() => void openRow(card.row)}>
        Open project
      </Button>
    </div>
  );
}

interface Picked {
  card: OverviewCard;
  file: GitStatusFile;
  status: GitStatus;
  at: number;
}
/** The file whose lines show: the one clicked while it is still changed, else the first. */
function usePicked(cards: readonly OverviewCard[]): Picked | undefined {
  const file = useOverview((s) => s.file);
  const byDir = useOverviewChanges((s) => s.byDir);
  const of = (c: OverviewCard | undefined, path?: string): Picked | undefined => {
    const e = c && byDir[c.key];
    const f = path === undefined ? e?.status?.files[0] : e?.status?.files.find((x) => x.path === path);
    return f && { card: c!, file: f, status: e!.status!, at: e!.at };
  };
  return (file && of(cards.find((c) => c.key === file.dir), file.path)) ?? cards.map((c) => of(c)).find(Boolean);
}

export function Changes({ cards }: { cards: readonly OverviewCard[] }) {
  const picked = usePicked(cards);
  return (
    <div className="pv-ov__pane" data-overview-changes="">
      <div className="pv-ov__list" data-alone={!picked || undefined}>
        {cards.map((c) => (
          <Folder key={c.key} card={c} named={cards.length > 1} picked={picked?.card.key === c.key ? picked.file.path : undefined} />
        ))}
      </div>
      {picked && <Lines key={`${picked.card.key}\n${picked.file.path}`} {...picked} />}
    </div>
  );
}

function Folder({ card, named, picked }: { card: OverviewCard; named: boolean; picked?: string }) {
  const e = useOverviewChanges((s) => s.byDir[card.key]);
  const [all, setAll] = useState(false);
  const files = e?.status?.files ?? [];
  const pick = (f: GitStatusFile) => useOverview.setState({ file: { dir: card.key, path: f.path } });
  return (
    <section aria-label={`Changes in ${card.name}`} data-changes={card.key}>
      <div className="pv-ov__folder">
        {named && (
          <button type="button" className="pv-ov__folder-name" data-menu="" title={`Only ${card.name}`} onClick={() => pickUnit(card.key, "changes")} onContextMenu={(ev) => openMenu(ev, () => projectMenu(card, undefined, true), card.name)}>
            {card.name}
          </button>
        )}
        {files.length > 0 && <CountsText counts={countsOf(e!.status)} />}
        {files.length > 0 && <span className="pv-ov__dim">{sinceWords(e!.status!.against)}</span>}
        {files.length > 0 && (
          <Button size="xs" variant="outline" onClick={() => void openChanges(card.row)}>
            All changes
          </Button>
        )}
      </div>
      {card.row.kind === "folder" ? (
        <div className="pv-ov__note">This folder isn't in a git repository, so there is nothing to compare it with.</div>
      ) : !e ? (
        <div className="pv-ov__note">
          <span>
            <Spinner size="xs" /> Reading…
          </span>
        </div>
      ) : isUnopened(e) ? (
        <Unopened card={card} what="Open it to see what changed." />
      ) : e.error ? (
        <div className="pv-ov__note">
          <span>{e.error}</span>
          <Button size="xs" variant="outline" onClick={() => forgetChanges([card.key])}>
            Try again
          </Button>
        </div>
      ) : (
        !files.length && <div className="pv-ov__note">Nothing changed {sinceWords(e.status!.against)}.</div>
      )}
      {(all ? files : files.slice(0, FILES_SHOWN)).map((f) => {
        const cut = f.path.lastIndexOf("/");
        return (
          <button key={f.path} type="button" className="pv-ov__file" data-file={f.path} data-menu="" aria-current={picked === f.path} title={f.from ? `${f.from} → ${f.path}` : f.path} onClick={() => pick(f)} onContextMenu={(ev) => openMenu(ev, () => fileMenu(card.row, f, e!.status!.against, () => pick(f)), f.path.slice(cut + 1))}>
            <FileIcon file={f.path} />
            <span className="pv-tree__name" data-change={FILE_TONE[f.status]}>
              {f.path.slice(cut + 1)}
            </span>
            <span className="pv-ov__dir">{f.path.slice(0, Math.max(0, cut))}</span>
            <CountsOf file={f} />
            <span className="pv-ov__letter">{LETTER[f.status]}</span>
          </button>
        );
      })}
      {!all && files.length > FILES_SHOWN && (
        <div className="pv-ov__note">
          <Button size="xs" variant="outline" onClick={() => setAll(true)}>
            Show all {files.length} files
          </Button>
        </div>
      )}
    </section>
  );
}

const split = (text: string) => {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
};
async function readLines(dir: string, f: GitStatusFile, base: string | undefined): Promise<NodeDiff> {
  const isNew = f.status === "added" || f.status === "untracked";
  const [b, a] = await Promise.all([isNew || !base ? undefined : fetchSource(dir, base, f.from ?? f.path), f.status === "deleted" ? undefined : fetchSource(dir, "worktree", f.path)]);
  if (b?.binary || a?.binary) throw new Error("Not a text file: its changes can't be shown as lines.");
  const before = b?.missing ? undefined : b?.text;
  const after = a?.missing ? undefined : a?.text;
  const lines = diffLines(split(before ?? ""), split(after ?? ""), 1, 1, true);
  return { lines, before, after, truncated: b?.truncated || a?.truncated, added: f.additions, removed: f.deletions };
}

/** The changed lines of one file, unchanged ones folded away. */
function Lines({ card, file, status, at }: Picked) {
  const [got, setGot] = useState<{ diff?: NodeDiff; error?: string }>();
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [max, setMax] = useState(LINES_SHOWN);
  const box = useRef<HTMLDivElement>(null);
  const dir = card.key;
  const base = status.compared?.sha;
  const what = `${file.status}\n${file.from ?? ""}\n${file.additions}\n${file.deletions}`;
  useEffect(() => {
    let live = true;
    readLines(dir, file, base)
      .then((diff) => live && setGot({ diff }))
      .catch((e: Error) => live && setGot({ error: e.message }));
    return () => {
      live = false;
    };
    // read again when the folder was (`at`): the lines may be others with the same counts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir, file.path, what, base, at]);
  const coloured = useColoured(got?.diff);
  const { parts, hidden } = useMemo(() => firstRows(foldUnchanged(got?.diff?.lines ?? [], (l) => l.type !== "same"), max), [got, max]);
  let line = 0;
  const cut = file.path.lastIndexOf("/");
  return (
    <section className="pv-ov__diff" aria-label={`Changes of ${file.path}`} data-lines={file.path} onContextMenu={(e) => openMenu(e, () => fileMenu(card.row, file, status.against, () => box.current?.focus()), file.path.slice(cut + 1))}>
      <div className="pv-ov__diff-head">
        <FileIcon file={file.path} />
        <span className="pv-tree__name" data-change={FILE_TONE[file.status]}>
          {file.path.slice(cut + 1)}
        </span>
        <span className="pv-ov__dir">{file.path.slice(0, Math.max(0, cut))}</span>
        <CountsOf file={file} />
      </div>
      {!got ? (
        <div className="pv-ov__note">
          <span>
            <Spinner size="xs" /> Reading…
          </span>
        </div>
      ) : got.error ? (
        <div className="pv-ov__note">{got.error}</div>
      ) : (
        <div ref={box} className="pv-cdiff" data-mode="inline" tabIndex={0} data-menu="">
          <table>
            <tbody>
              {parts.map((p, i) => {
                const from = line;
                line += p.type === "fold" ? p.count : p.rows.length;
                if (p.type === "fold" && !open.has(from))
                  return (
                    <tr key={`f${from}`} className="pv-cdiff__fold">
                      <td colSpan={4}>
                        <button type="button" onClick={() => setOpen((s) => new Set(s).add(from))}>
                          {p.count} unchanged lines
                        </button>
                      </td>
                    </tr>
                  );
                const rows = p.type === "fold" ? got.diff!.lines.slice(from, from + p.count) : p.rows;
                return rows.map((l, k) => <InlineRow key={`${i}.${k}`} line={l} coloured={coloured} />);
              })}
              {hidden > 0 && (
                <tr className="pv-cdiff__fold">
                  <td colSpan={4}>
                    <button type="button" onClick={() => setMax((n) => n + 5 * LINES_SHOWN)}>
                      Show more ({hidden} lines)
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {got.diff?.truncated && <div className="pv-ov__note">The file is long: only its start is compared.</div>}
        </div>
      )}
    </section>
  );
}
const CountsOf = ({ file: f }: { file: GitStatusFile }) => (
  <span className="pv-ov__counts">
    {f.additions > 0 && <span className="pv-ov__add">+{f.additions}</span>}
    {f.deletions > 0 && <span className="pv-ov__del">−{f.deletions}</span>}
  </span>
);
