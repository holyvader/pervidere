import { ActionIconButton, Button, EmptyState, ItemRow, SegmentedControl, Spinner } from "@pervidere/design-system";
import { IconAgent, IconChevronDown, IconChevronRight, IconClose, IconContracts, IconOpen, IconPlay, IconTag } from "@pervidere/design-system/icons";
import { type ContractNote, type ProofState, type SectionKind, STATE_WORD, tagKey } from "@pervidere/schema/contracts";
import { type KeyboardEvent, type ReactNode, type SyntheticEvent, useMemo, useState } from "react";
import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { checkAll, linesBy, listBy, moveReasons, pickFolder, pickLine, pickTag, recordKnown, runLines, searchFor, shownFolder, shownTag, useContracts, useContractViews } from "../../lib/contracts.ts";
import { askText, askWhyText, checkText, countLine, countParts, evidence, explain, type Found, type FolderView, folderName, folderProblems, folderOfContract, type LineView, linesByTag, searchContracts, type TagGroup, tagGroups, holds, withReasonsInline } from "../../lib/contractsView.ts";
import { canChangeFiles } from "../../lib/fileOps.ts";
import { useTests } from "../../lib/tests.ts";
import { TicketText } from "../agent/TicketLink.tsx";
import { Markdown } from "../agent/Markdown.tsx";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { openInCode } from "../tests/testsMenu.tsx";
import { areaMenu, canAskWhy, canRecord, contractMenu, folderMenu, lineMenu, newContract, noteMenu, openLine, problemMenu, tagLine, tagMenu, testMenu, violationMenu } from "./contractsMenu.tsx";
import { useContractsDraft, writeContracts } from "../../lib/contractsDraft.ts";
import { CantRunNote } from "./CantRunNote.tsx";
import { ContractsDraft } from "./ContractsDraft.tsx";
import { LineTicket, LineTickets } from "./LineTickets.tsx";
import { StateBadge, StateIcon } from "./StateBadge.tsx";
import { StatusIcon } from "../tests/StatusIcon.tsx";
import { TagsDialog } from "./TagsDialog.tsx";
import "../tests/tests.css";
import "./contracts.css";

const SECTION: Record<Exclude<SectionKind, "exempt">, [string, string]> = {
  requires: ["Requires", "must be true first"],
  ensures: ["Ensures", "is true afterwards"],
  always: ["Always", "is true at every moment"],
  assumes: ["Assumes", "taken on trust"],
  scenario: ["Scenarios", "what must happen"],
  rules: ["Rules", "how the code is built"],
};
const SECTION_ORDER = Object.keys(SECTION) as (keyof typeof SECTION)[];

/** The Contracts view: a folder's contract in business words, what proves each line, and the picked line beside it. */
export function ContractsWorkspace() {
  const drafting = useContractsDraft((s) => s.open);
  const tagging = useContracts((s) => s.tagging);
  return (
    <>
      {drafting ? <ContractsDraft /> : <SavedContracts />}
      {tagging && <TagsDialog key={`${tagging.file}#${tagging.line ?? ""}`} of={tagging} />}
    </>
  );
}

function SavedContracts() {
  const engine = useEngine();
  const views = useContractViews();
  const info = useContracts((s) => s.info);
  const error = useContracts((s) => s.error);
  const folder = useContracts((s) => s.folder);
  const picked = useContracts((s) => s.picked);
  const query = useContracts((s) => s.query);
  const tag = useContracts((s) => s.tag);
  const tagFile = useContracts((s) => s.tagFile);
  const by = useContracts((s) => s.lines);
  const v = shownFolder(views, folder);
  const tagged = useMemo(() => (tag === undefined ? undefined : shownTag(tagGroups(views), tag)), [views, tag]);
  const found = useMemo(() => (query?.trim() ? searchContracts(views, query) : undefined), [views, query]);
  const hit = useMemo(() => found?.flatMap((f) => f.lines).find((l) => l.key === picked), [found, picked]);
  const line = useMemo(() => v && [...v.files.flatMap((f) => f.lines), ...v.inherited].find((l) => l.key === picked), [v, picked]);

  if (!v)
    return (
      <div className="pv-ct" data-testid="contracts-workspace" data-menu="" tabIndex={-1} onContextMenu={menuOn(areaMenu)}>
        <div className="pv-ct__empty">
          {error ? (
            <EmptyState title="Couldn't read the contracts" description={error} />
          ) : !info ? (
            <Spinner />
          ) : (
            <EmptyState
              icon={<IconContracts />}
              title="No contracts yet"
              description="A contract says in business words what a folder must do, such as “a payment can be processed only if the order is confirmed”. Tests and import checks prove it, line by line. It is a Markdown file in the folder's .contracts folder."
            >
              {canChangeFiles() && engine && (
                <Button size="xs" variant="outline" data-act="write" onClick={() => writeContracts("")}>
                  <IconAgent size={13} /> Write them with {nameOf(engine)}
                </Button>
              )}
              {canChangeFiles() && (
                <Button size="xs" variant="outline" data-act="new-root" onClick={() => void newContract("")}>
                  Start with an empty one
                </Button>
              )}
              <p className="pv-ct__hint">For one folder, right-click it in the Explorer and choose New contract.</p>
            </EmptyState>
          )}
        </div>
      </div>
    );
  if (found)
    return (
      <div className="pv-ct" data-testid="contracts-workspace">
        <Results found={found} query={query!.trim()} picked={hit} />
        {hit && <Detail v={hit} found />}
      </div>
    );
  if (tagged) {
    const at = tagged.contracts.flatMap((c) => c.lines).find((l) => l.key === picked);
    return (
      <div className="pv-ct" data-testid="contracts-workspace">
        <TagPage g={tagged} file={tagFile} picked={at} />
        {at && <Detail v={at} found />}
      </div>
    );
  }
  const problems = folderProblems(info, v.folder.dir);
  const byTag = v.files.some((f) => f.lines.some((l) => l.line.tags?.length));
  return (
    <div className="pv-ct" data-testid="contracts-workspace">
      <div className="pv-ct__main" data-menu="" tabIndex={-1} onContextMenu={menuOn(() => folderMenu(v))}>
        <Head v={v} />
        {error && <p className="pv-ct__error">Couldn't read the contracts again: {error}</p>}
        {problems.length > 0 && (
          <section className="pv-ct__problems" aria-label="To look at in the contract">
            {problems.map((p) => (
              <button key={`${p.file}:${p.line}:${p.message}`} type="button" data-menu="" onClick={() => openInCode(p.file, p.line)} onContextMenu={(e) => openMenu(e, () => problemMenu(p))}>
                <span className="pv-ct__quiet">
                  {p.file.split("/").pop()}:{p.line}
                </span>{" "}
                {p.message}
              </button>
            ))}
          </section>
        )}
        {byTag && (
          <div className="pv-ct__by">
          <SegmentedControl
            look="line"
            label="Group the lines by"
            value={by}
            options={[
              { value: "sections", label: "By kind", title: "Requires, Ensures, Always, Rules…" },
              { value: "tags", label: "By tag" },
            ]}
            onValueChange={(x) => linesBy(x as typeof by)}
          />
          </div>
        )}
        <CantRunNote lines={v.files.flatMap((f) => f.lines)} />
        <div role="listbox" aria-label="Contract lines" onKeyDown={onRowsKey}>
          {v.files.map(({ file, lines }) => (
            <section key={file.file} className="pv-ct__file">
              <div className="pv-ct__title" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => contractMenu({ dir: v.folder.dir, file, lines }), file.title)}>
                <h2>{file.title}</h2>
                <Tags tags={file.tags} />
                <button type="button" className="pv-link" title={`Open ${file.file}`} onClick={() => openInCode(file.file)}>
                  {file.file.split("/").pop()}
                </button>
              </div>
              {file.intro && <p className="pv-ct__intro">{file.intro}</p>}
              {!lines.length && <p className="pv-ct__hint">Nothing written yet. Open the file and add a line such as “PAY-1 the order is confirmed” under Requires.</p>}
              {byTag && by === "tags"
                ? linesByTag(lines).map((g) => <Rows key={g.name} title={g.name} note={`${g.rows.length} ${g.rows.length === 1 ? "line" : "lines"}`} rows={g.rows} picked={line} />)
                : SECTION_ORDER.map((s) => {
                const rows = lines.filter((l) => l.line.section === s);
                return rows.length ? <Rows key={s} title={SECTION[s][0]} note={SECTION[s][1]} rows={rows} picked={line} /> : null;
              })}
            </section>
          ))}
          {v.inherited.length > 0 && (
            <section className="pv-ct__file">
              <Rows title="Rules from the folders above" note="hold here too" rows={v.inherited} picked={line} />
            </section>
          )}
        </div>
        <InlineReasons v={v} />
        <Notes title="Concepts" notes={v.folder.concepts} />
        <Notes title="Skills" notes={v.folder.skills} />
      </div>
      {line && <Detail v={line} />}
    </div>
  );
}

/** Reasons between the rules: they could have a file of their own. */
function InlineReasons({ v }: { v: FolderView }) {
  const files = withReasonsInline(v);
  if (!files.length || !canChangeFiles()) return null;
  return (
    <p className="pv-ct__hint">
      Some reasons and tickets stand between the rules.{" "}
      <button type="button" className="pv-tests__link" data-act="move-reasons" onClick={() => void moveReasons(files)}>
        Move them to their own file
      </button>
    </p>
  );
}

/** Tags as chips: a click shows everything that has one. */
function Tags({ tags }: { tags?: readonly string[] }) {
  return tags?.map((t) => (
    <button key={t} type="button" className="pv-ct__tag" data-menu="" title={`Show everything with the tag ${t}`} onClick={(e) => (e.stopPropagation(), listBy("tags"), pickTag(tagKey(t)))} onDoubleClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()} onContextMenu={(e) => openMenu(e, () => tagMenu({ key: tagKey(t), name: t }), t)}>
      {t}
    </button>
  ));
}

/** Everything with one tag, by contract, whatever folder it is in. */
function TagPage({ g, file, picked }: { g: TagGroup; file?: string; picked?: LineView }) {
  const only = g.contracts.filter((c) => c.file.file === file);
  const contracts = only.length ? only : g.contracts;
  const tested = contracts.flatMap((c) => c.lines).filter((l) => l.line.tests.length);
  const busy = useTests((s) => s.run?.status === "running" || !!s.starting);
  return (
    <div className="pv-ct__main" data-menu="" tabIndex={-1} onContextMenu={menuOn(() => tagMenu(g))}>
      <header className="pv-ct__head">
        <div>
          <h1>{g.name}</h1>
          <Counts counts={g.counts} />
        </div>
        {tested.length > 0 && (
          <Button size="xs" variant="outline" data-act="run-tag" disabled={busy} onClick={() => void runLines(tested)}>
            <IconPlay size={13} /> Run their tests
          </Button>
        )}
      </header>
      {only.length > 0 && g.contracts.length > 1 && (
        <button type="button" className="pv-tests__link" onClick={() => pickTag(g.key)}>
          Show all {g.contracts.length} contracts
        </button>
      )}
      <CantRunNote lines={tested} />
      <div role="listbox" aria-label="Contract lines" onKeyDown={onRowsKey}>
        {contracts.map((c) => (
          <section key={c.file.file} className="pv-ct__file">
            <div className="pv-ct__title" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => contractMenu(c), c.file.title)}>
              <h2>{c.file.title}</h2>
              <span className="pv-ct__quiet">{folderName(c.dir)}</span>
            </div>
            <Rows title={c.file.title} rows={c.lines} picked={picked} bare hide={g.key} />
          </section>
        ))}
      </div>
    </div>
  );
}

/** What the search found, by folder. */
function Results({ found, query, picked }: { found: readonly Found[]; query: string; picked?: LineView }) {
  const n = found.reduce((a, f) => a + f.lines.length + f.concepts.length, 0);
  return (
    <div className="pv-ct__main" data-menu="" tabIndex={-1} onContextMenu={menuOn(areaMenu)}>
      <header className="pv-ct__head">
        <div>
          <h1>{query}</h1>
          <p className="pv-ct__quiet" role="status">
            {n ? `${n} found, in what the contracts say, how, why and their tickets` : "No contract says anything about it"}
          </p>
        </div>
        <Button size="xs" variant="outline" onClick={() => searchFor("")}>
          Close the search
        </Button>
      </header>
      <div role="listbox" aria-label="Lines found" onKeyDown={onRowsKey}>
        {found.map((f) => f.lines.length > 0 && <Rows key={f.dir} title={folderName(f.dir)} note={`${f.lines.length} ${f.lines.length === 1 ? "line" : "lines"}`} rows={f.lines} picked={picked} />)}
      </div>
      <Notes title="Concepts" notes={found.flatMap((f) => f.concepts)} />
    </div>
  );
}

/** ↑ / ↓ between lines, across the sections. */
function onRowsKey(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=option]")];
  const i = rows.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]!;
  next.focus();
  pickLine(next.dataset.key);
}

function Head({ v }: { v: FolderView }) {
  const running = useTests((s) => s.run?.status === "running");
  const checking = useContracts((s) => !!s.checking);
  return (
    <header className="pv-ct__head">
      <div>
        <h1>{folderName(v.folder.dir)}</h1>
        <Counts counts={v.counts} />
      </div>
      <Button size="xs" variant="outline" data-act="check-all" disabled={checking || running} title="Checks every import rule again, then runs the linked tests of every contract" onClick={() => void checkAll()}>
        <IconPlay size={13} /> {checking ? "Checking…" : "Check all"}
      </Button>
    </header>
  );
}

/** How the lines stand, each count in its colour. */
function Counts({ counts }: { counts: Partial<Record<ProofState, number>> }) {
  const parts = countParts(counts);
  return (
    <p className="pv-ct__counts" aria-live="polite" title={countLine(counts)}>
      {parts.map((p) => (
        <span key={p.text} data-tone={p.tone}>
          {p.text}
        </span>
      ))}
      {!parts.length && countLine(counts)}
    </p>
  );
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** `bare`: its title stands above already; `hide`: the tag it is all about. */
function Rows({ title, note, rows, picked, bare, hide }: { title: string; note?: string; rows: LineView[]; picked?: LineView; bare?: true; hide?: string }) {
  const [folded, setFolded] = useState(false);
  // the picked line is never folded away
  const open = !folded || rows.some((l) => l === picked);
  const Chevron = open ? IconChevronDown : IconChevronRight;
  return (
    <div role="group" aria-label={title} className="pv-ct__group">
      {!bare && (
        <h3>
          <button type="button" className="pv-ct__fold" aria-expanded={open} onClick={() => setFolded(open)}>
            <Chevron size={14} aria-hidden /> {title}
            <span>{note}</span>
          </button>
        </h3>
      )}
      {open && rows.map((l) => <LineRow key={l.key} l={l} on={l === picked} hide={hide} />)}
    </div>
  );
}

/** A rule: what it says; its ID, what proves it, where it comes from, its tickets; its tags at the end. */
function LineRow({ l, on, hide }: { l: LineView; on: boolean; hide?: string }) {
  const tags = l.line.tags?.filter((t) => tagKey(t) !== hide);
  return (
    <ItemRow
      role="option"
      aria-selected={on}
      tabIndex={0}
      data-key={l.key}
      data-id={l.line.id}
      data-state={l.state}
      data-menu=""
      className="pv-ct__row"
      onClick={() => pickLine(l.key)}
      onDoubleClick={() => openLine(l)}
      onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && pickLine(l.key)}
      onContextMenu={(e) => openMenu(e, () => lineMenu(l), l.line.id)}
      icon={<StateIcon state={l.state} />}
      title={
        <span className="pv-item__cut" title={l.line.text}>
          {l.line.text}
        </span>
      }
      now={!holds(l.state) && <StateBadge state={l.state} icon={false} />}
      facts={[
        <span key="id">{l.line.id}</span>,
        <span key="proof" className="pv-item__cut" title={evidence(l)}>
          {evidence(l)}
        </span>,
        l.from !== undefined && (
          <span key="from" className="pv-item__cut">
            from {folderName(l.from).toLowerCase() === "whole project" ? "the whole project" : l.from}
          </span>
        ),
        ...(l.line.tickets ?? []).map((t) => (
          <span key={t} onClick={stop} onDoubleClick={stop}>
            <LineTicket t={t} />
          </span>
        )),
      ]}
      end={!!tags?.length && <Tags tags={tags} />}
    />
  );
}

function Notes({ title, notes }: { title: string; notes: readonly ContractNote[] }) {
  if (!notes.length) return null;
  return (
    <section className="pv-ct__notes" aria-label={title}>
      <h3>{title}</h3>
      {notes.map((n) => (
        <div key={n.file} className="pv-ct__note">
          <button type="button" className="pv-tests__link" data-menu="" onClick={() => openInCode(n.file)} onContextMenu={(e) => openMenu(e, () => noteMenu(n), n.name)}>
            {n.name}
          </button>
          {n.text && <Markdown text={n.text} />}
        </div>
      ))}
    </section>
  );
}

const TEST_WORD = { passed: "Passed", failed: "Failed", outdated: "Out of date", notrun: "Not run", skipped: "Skipped", running: "Running" } as const;

/** The picked line: what it says, what its state means, the proof, and what to do about it. */
function Detail({ v, found }: { v: LineView; found?: true }) {
  const engine = useEngine();
  const busy = useTests((s) => s.run?.status === "running" || !!s.starting);
  const { line, proof } = v;
  const ask = engine && !v.exempt && (v.state === "broken" || (v.state === "noproof" && !line.checks));
  return (
    <aside className="pv-ct__detail" aria-label={`${line.id} in detail`} data-menu="" tabIndex={-1} onContextMenu={menuOn(() => lineMenu(v))}>
      <div className="pv-ct__detail-top">
        <span className="pv-ct__id">{line.id}</span>
        <StateBadge state={v.state} />
        <span className="pv-tests__spacer" />
        <ActionIconButton label="Close" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => pickLine(undefined)} />
      </div>
      <h2>{line.text}</h2>
      <p className="pv-ct__quiet">{explain(v)}</p>
      {v.exempt && <p>Reason: {v.exempt}</p>}
      {line.how && (
        <Block title="How it works">
          <TicketText text={line.how} />
        </Block>
      )}
      {line.because && (
        <Block title={line.section === "assumes" ? "Why it is accepted" : "Why"}>
          <div className="pv-ct__why">
            <TicketText text={line.because} />
          </div>
        </Block>
      )}
      {!!line.tickets?.length && (
        <Block title={line.tickets.length === 1 ? "Ticket" : "Tickets"}>
          <LineTickets tickets={line.tickets} />
        </Block>
      )}
      {!!line.steps?.length && (
        <Block title="What must happen">
          <ol className="pv-ct__steps">
            {line.steps.map((s, i) => {
              const [word, ...rest] = s.split(" ");
              return (
                <li key={i}>
                  <b>{word}</b> <span>{rest.join(" ")}</span>
                </li>
              );
            })}
          </ol>
        </Block>
      )}
      {!!line.checks?.length && (
        <Block title="Checked on every import">
          {line.checks.map((c, i) => (
            <div key={i}>{checkText(c)}</div>
          ))}
        </Block>
      )}
      {proof.violations.length > 0 && (
        <Block title="Imports that break it">
          {proof.violations.map((x) => (
            <button key={`${x.from}:${x.line}:${x.to}`} type="button" className="pv-ct__place" data-menu="" onClick={() => openInCode(x.from, x.line)} onContextMenu={(e) => openMenu(e, () => violationMenu(x))}>
              {x.from}:{x.line}
              <span className="pv-ct__quiet">
                imports {x.to}
                {x.known ? " · known" : ""}
              </span>
            </button>
          ))}
        </Block>
      )}
      {proof.tests.length > 0 && (
        <Block title={proof.tests.length === 1 ? "Its test" : "Its tests"}>
          {proof.tests.map((t) => {
            const bad = t.state === "failed" || t.didntRun;
            const line = t.failedLine ?? t.test.line;
            const open = () => openInCode(t.test.file, line);
            return (
              <div key={t.test.id}>
                <ItemRow
                  role="button"
                  tabIndex={0}
                  className="pv-ct__place"
                  data-menu=""
                  title={<span className="pv-item__cut">{t.test.titles.at(-1)}</span>}
                  icon={<StatusIcon status={t.didntRun ? "error" : t.state === "outdated" ? "passed" : t.state} stale={t.state === "outdated" || t.old} />}
                  now={(bad || t.state === "running" || t.state === "notrun" || t.state === "skipped") && <span className="pv-ct__badge" data-tone={bad ? "broken" : undefined}>{t.didntRun ? "Couldn't run" : t.old ? "Failed before the last change" : TEST_WORD[t.state]}</span>}
                  facts={[`${t.test.file.split("/").pop()}${line ? `:${line}` : ""}`, t.state === "outdated" && "passed before the last change"]}
                  onClick={open}
                  onKeyDown={(e) => e.key === "Enter" && open()}
                  onContextMenu={(e) => openMenu(e, () => testMenu(t))}
                />
                {bad && t.message && <pre className="pv-ct__msg">{t.message}</pre>}
              </div>
            );
          })}
        </Block>
      )}
      <div className="pv-ct__acts">
        {proof.tests.length > 0 && (
          <Button size="xs" variant="outline" data-act="run-line" disabled={busy} onClick={() => void runLines([v])}>
            <IconPlay size={13} /> {proof.tests.length === 1 ? "Run its test" : "Run its tests"}
          </Button>
        )}
        {ask && (
          <Button size="xs" variant="outline" data-act="ask-line" onClick={() => askClaudeAbout(askText(v))}>
            <IconAgent size={13} /> Ask {nameOf(engine)} to {v.state === "broken" ? "fix it" : "write the test"}
          </Button>
        )}
        {engine && canAskWhy(v) && (
          <Button size="xs" variant="outline" data-act="ask-why" title={`${nameOf(engine)} looks in the git history and the docs, and writes the reason under the line`} onClick={() => askClaudeAbout(askWhyText(v))}>
            <IconAgent size={13} /> Ask {nameOf(engine)} why
          </Button>
        )}
        {canChangeFiles() && v.from === undefined && (
          <Button size="xs" variant="outline" data-act="tag-line" onClick={() => tagLine(v)}>
            <IconTag size={13} /> Tags
          </Button>
        )}
        {canRecord(v) && !v.exempt && (
          <Button size="xs" variant="outline" data-act="record-known" title="Writes these imports into the contract. Only new ones break the rule then." onClick={() => void recordKnown(v)}>
            Record as known
          </Button>
        )}
        <Button size="xs" variant="outline" data-act="open-line" onClick={() => openLine(v)}>
          <IconOpen size={13} /> Open in the contract
        </Button>
        {line.why && (
          <Button size="xs" variant="outline" data-act="open-why" onClick={() => openInCode(line.why!.file, line.why!.line)}>
            <IconOpen size={13} /> Open its reason
          </Button>
        )}
        {found && (
          <Button size="xs" variant="outline" data-act="show-folder" onClick={() => (listBy("folders"), pickFolder(folderOfContract(v.file)), pickLine(v.key))}>
            Show in its contract
          </Button>
        )}
        {v.from !== undefined && (
          <Button size="xs" variant="outline" onClick={() => (pickFolder(v.from!), pickLine(`${v.file}#${line.id}`))}>
            Show in {folderName(v.from)}
          </Button>
        )}
      </div>
    </aside>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pv-ct__block">
      <h3>{title}</h3>
      {children}
    </section>
  );
}
