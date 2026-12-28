import { toldText } from "@pervidere/schema/contracts";
import { Alert, Button, Checkbox, FormField, Select, Spinner, Textarea } from "@pervidere/design-system";
import { IconAgent, IconBack, IconCheck } from "@pervidere/design-system/icons";
import type { ContractsDraft as Draft } from "@pervidere/schema/contracts";
import { useEffect, useMemo, useState } from "react";
import { entryPath, type FormState, formOf, useLibrary } from "../../lib/agentLibrary.ts";
import { nameOf, toolStatus, useAssistants } from "../../lib/assistants.ts";
import { closeDraft, contractSkillOf, draftFolders, draftViews, dropDraft, saveDraft, startDraft, tickFile, useContractsDraft } from "../../lib/contractsDraft.ts";
import { checkText, evidence, folderName, type LineView } from "../../lib/contractsView.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { plural } from "../../lib/text.ts";
import { pickAssistant, useAgent, useEngine } from "../../lib/agent.ts";
import { useExplorer } from "../../store.ts";
import { AssistantSelect } from "../agent/ComposerControls.tsx";
import { EntryEditor } from "../agent/EntryEditor.tsx";
import { draftFileMenu, draftLineMenu, draftMenu } from "./contractsMenu.tsx";
import { StateBadge } from "./StateBadge.tsx";

/** "Write contracts": what to write, the writing, and the drafts to tick and save. A page of the Contracts view. */
export function ContractsDraft() {
  const draft = useContractsDraft((s) => s.draft);
  const [skill, setSkill] = useState<FormState>();
  return (
    <div className="pv-ct" data-testid="contracts-draft">
      <div className="pv-ct__main" data-menu="" tabIndex={-1} onContextMenu={menuOn(() => draftMenu())}>
        <div className="pv-ct-draft">
          <header className="pv-ct-draft__head">
            <button type="button" className="pv-tests__link" onClick={() => (skill ? setSkill(undefined) : closeDraft())}>
              <IconBack size={13} /> {skill ? "Back" : "Back to the contracts"}
            </button>
            <h1>{skill ? "Your own way of writing contracts" : "Write contracts"}</h1>
          </header>
          {skill ? (
            <>
              <p className="pv-ct__quiet">These instructions take the place of the app's, here and as /{skill.name} in the chat. Delete them in Agents & flows to go back to the app's.</p>
              <EntryEditor form={skill} setForm={setSkill} disabled={false} />
            </>
          ) : !draft ? (
            <AskPage onSkill={setSkill} />
          ) : draft.state === "working" ? (
            <Working draft={draft} />
          ) : draft.state === "failed" ? (
            <Failed draft={draft} />
          ) : (
            <Ready draft={draft} />
          )}
        </div>
      </div>
    </div>
  );
}

function AskPage({ onSkill }: { onSkill: (f: FormState) => void }) {
  const engine = useEngine();
  const several = useAssistants((s) => s.on.length > 1);
  const working = useAgent((s) => s.running);
  const ai = nameOf(engine);
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const nodes = useExplorer((s) => s.snapshot?.nodes);
  const { dir, words, busy } = useContractsDraft();
  const status = useAgent((s) => s.status);
  const lib = useLibrary((s) => (s.root === root ? s.lib : undefined));
  const skill = contractSkillOf(lib?.skills);
  useEffect(() => {
    if (root) void useLibrary.getState().load(root, true);
    if (!useAgent.getState().status) void useAgent.getState().checkStatus();
  }, [root, engine]);
  const folders = useMemo(() => draftFolders(Object.values(nodes ?? {}).map((n) => n.filePath), dir), [nodes, dir]);
  const tool = engine && toolStatus(status, engine);
  const missing = !engine ? "Every assistant is off: turn one on in Settings › Plugins." : tool && !tool.path ? (tool.error ?? `${ai} isn't installed`) : undefined;
  return (
    <form
      className="pv-ct-draft__form"
      onSubmit={(e) => {
        e.preventDefault();
        void startDraft();
      }}
    >
      <p>{ai} reads the code and writes what each part must do, in business words. You see every line checked against the code first, and only what you save is written into the project.</p>
      <FormField label="For">
        <Select size="sm" label="For" value={dir} onValueChange={(v) => useContractsDraft.setState({ dir: v })} options={[{ value: "", label: "Whole project" }, ...folders.map((f) => ({ value: f, label: f }))]} />
      </FormField>
      {several && (
        <FormField label="Written by">
          <AssistantSelect boxed value={engine} onChange={pickAssistant} disabled={working} />
        </FormField>
      )}
      <FormField label="Anything it should know (optional)">
        <Textarea size="sm" rows={3} value={words} maxLength={4000} placeholder="Payments matter most. Write them in Polish." onChange={(e) => useContractsDraft.setState({ words: e.target.value })} />
      </FormField>
      <p className="pv-ct__quiet" data-contract-skill={skill?.source}>
        It works as {!skill ? "the skill write-contracts" : skill.source === "builtin" ? "the app's skill write-contracts" : "your own skill"} says{skill && skill.source !== "builtin" ? ` (${entryPath(skill)})` : ""}.{" "}
        {skill && (
          <button type="button" className="pv-tests__link" onClick={() => onSkill(formOf(skill, skill.source === "builtin"))}>
            {skill.source === "builtin" ? "Replace it with your own" : "Edit it"}
          </button>
        )}
      </p>
      {missing && <Alert status="warning">{missing}</Alert>}
      <div className="pv-ct__acts">
        <Button size="sm" colorPalette="accent" type="submit" loading={busy} disabled={!!missing}>
          <IconAgent size={13} /> Write contracts
        </Button>
        <Button size="sm" variant="outline" onClick={closeDraft}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const minutes = (ms: number) => (ms < 60_000 ? "under a minute" : `${Math.floor(ms / 60_000)} min`);

function Working({ draft }: { draft: Draft }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  return (
    <section aria-label="Being written">
      <div className="pv-ct-draft__working">
        <Spinner size="sm" />
        <div role="status">
          <strong>
            {nameOf(draft.engine)} is reading {draft.dir || "the project"}
          </strong>
          <p className="pv-ct__quiet">
            {draft.doing ?? "Starting"} · {minutes(now - draft.at)}
          </p>
        </div>
      </div>
      <p className="pv-ct__hint">It takes a few minutes in a big project. You can go on working: this page keeps the result.</p>
      <div className="pv-ct__acts">
        <Button size="sm" variant="outline" onClick={() => void dropDraft()}>
          Stop
        </Button>
      </div>
    </section>
  );
}

function Failed({ draft }: { draft: Draft }) {
  return (
    <section aria-label="Nothing written">
      <Alert status="error" title={`${nameOf(draft.engine)} wrote no contracts`}>
        {draft.error}
      </Alert>
      <div className="pv-ct__acts">
        <Button size="sm" variant="outline" onClick={() => void dropDraft()}>
          Try again
        </Button>
      </div>
    </section>
  );
}

function Ready({ draft }: { draft: Draft }) {
  const off = useContractsDraft((s) => s.off);
  const busy = useContractsDraft((s) => s.busy);
  const files = useMemo(() => draftViews(draft), [draft]);
  const lines = files.flatMap((f) => f.lines);
  const broken = lines.filter((l) => l.state === "broken").length;
  const open = lines.filter((l) => l.state === "noproof").length;
  const n = files.filter((f) => !off.includes(f.file.file)).length;
  return (
    <section aria-label="Drafts">
      <p>
        {plural(files.length, "contract")}, {plural(lines.length, "line")}. Nothing is saved yet.{" "}
        {broken > 0 && `The code breaks ${plural(broken, "rule")} now. `}
        {open > 0 && `${plural(open, "line")} ${open === 1 ? "has" : "have"} no test yet: read ${open === 1 ? "it" : "them"} before you save.`}
      </p>
      {draft.left.length > 0 && (
        <Alert status="warning" title="Left out">
          {draft.left.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </Alert>
      )}
      {files.map(({ file, lines: rows }) => {
        const on = !off.includes(file.file);
        const at = file.file.slice(0, Math.max(0, file.file.lastIndexOf(".contracts") - 1));
        const problems = draft.problems.filter((p) => p.file === file.file);
        return (
          <section key={file.file} className="pv-ct-draft__file" data-file={file.file} data-off={on ? undefined : ""} aria-label={file.title} data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => draftFileMenu(file, rows, on), file.title)}>
            <div className="pv-ct-draft__title">
              <Checkbox size="sm" checked={on} onCheckedChange={(v) => tickFile(file.file, v)}>
                <h2>{file.title}</h2>
              </Checkbox>
              <span className="pv-ct__quiet">{folderName(at)}</span>
            </div>
            {file.intro && <p className="pv-ct__intro">{file.intro}</p>}
            {problems.map((p) => (
              <p key={`${p.line}${p.message}`} className="pv-ct__error">
                {p.message}
              </p>
            ))}
            {rows.map((l) => (
              <DraftLine key={l.key} l={l} />
            ))}
          </section>
        );
      })}
      <div className="pv-ct__acts pv-ct-draft__foot">
        <Button size="sm" colorPalette="accent" loading={busy} disabled={!n} onClick={() => void saveDraft()}>
          <IconCheck size={13} /> Save {n === files.length ? plural(n, "contract") : `${n} of ${files.length}`}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void dropDraft()}>
          Discard
        </Button>
      </div>
    </section>
  );
}

function DraftLine({ l }: { l: LineView }) {
  return (
    <div className="pv-ct__row pv-ct-draft__row" data-id={l.line.id} data-state={l.state} tabIndex={0} data-menu="" onContextMenu={(e) => openMenu(e, () => draftLineMenu(l), l.line.id)}>
      <span className="pv-ct__id">{l.line.id}</span>
      <span className="pv-ct__text">
        {l.line.text}
        {l.line.steps?.map((s) => <span key={s} className="pv-ct-draft__more">{s}</span>)}
        {l.line.checks?.map((c) => <span key={checkText(c)} className="pv-ct-draft__more">{checkText(c)}</span>)}
        {toldText(l.line).map((t) => <span key={t} className="pv-ct-draft__more">{t}</span>)}
        {l.proof.violations.slice(0, 5).map((v) => (
          <span key={`${v.from}:${v.line}:${v.to}`} className="pv-ct-draft__more">
            {v.from}:{v.line} imports {v.to}
          </span>
        ))}
      </span>
      <span className="pv-ct__proof">{evidence(l)}</span>
      <StateBadge state={l.state} />
    </div>
  );
}
