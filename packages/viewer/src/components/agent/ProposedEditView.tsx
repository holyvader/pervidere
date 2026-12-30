import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { Button, TagChip } from "@pervidere/design-system";
import { IconCheck, IconClose } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { nameOf } from "../../lib/assistants.ts";
import { answerEdit, leftText, showEdit, useEditShown, type WaitingEdit, waitingEdits } from "../../lib/chatTerminal.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { codeExtensions, diffAgainst, goToNextChunk, mergeConf, NO_HOOKS } from "../../lib/codeMirror.ts";
import { editorLanguage } from "../../lib/editorThemes.ts";
import { keyHint } from "../../lib/keymap.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useTerminals } from "../../lib/terminal.ts";
import { useExplorer } from "../../store.ts";
import { editMenu } from "./chatTerminalMenus.tsx";
import "../views/codeView.css";
import "./chatTerminal.css";

/**
 * The editor, and over it an edit an assistant's program in the terminal asks about (lib/chatTerminal.ts):
 * the file as it would be against the file as it is, yours to change before you accept. The program writes it.
 */
export function ProposedEditView({ children }: { children: ReactNode }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const { terminals, edits } = useTerminals();
  const id = useEditShown((s) => s.id);
  const all = useMemo(() => waitingEdits({ terminals, edits }, root), [terminals, edits, root]);
  const shown = id ? all.findIndex((w) => w.edit.id === id) : -1;
  return (
    <>
      <div style={{ display: "contents" }} inert={shown >= 0 || undefined}>
        {children}
      </div>
      {shown >= 0 && <Shown key={id} w={all[shown]!} at={shown + 1} of={all.length} />}
    </>
  );
}

function Shown({ w, at, of }: { w: WaitingEdit; at: number; of: number }) {
  const { edit } = w;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(undefined);
  const first = useRef("");
  const accept = () => {
    const now = view.current?.state.doc.toString();
    if (now !== undefined) void answerEdit(w, leftText(edit.after, first.current, now));
  };
  const reject = () => void answerEdit(w, undefined);
  const later = () => showEdit(undefined);
  const act = useRef(accept);
  useEffect(() => void (act.current = accept));
  useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: edit.after,
        extensions: [
          // yours to change, unlike other text shown apart from the open files
          Prec.highest(EditorState.readOnly.of(false)),
          Prec.highest(keymap.of([{ key: "Mod-Enter", run: () => (act.current(), true) }])),
          codeExtensions(edit.file, true, NO_HOOKS),
        ],
      }),
    });
    view.current = v;
    first.current = v.state.doc.toString();
    if (!edit.isNew) {
      v.dispatch({ effects: mergeConf.reconfigure(diffAgainst(edit.before, undefined, "the file as it is")) });
      // (its first change on screen; not the focus: you may be typing in the terminal)
      goToNextChunk(v);
    }
    return () => {
      view.current = undefined;
      v.destroy();
    };
  }, [edit]);
  const menu = (e: React.MouseEvent) => {
    const s = view.current?.state;
    openMenu(e, () => editMenu(edit, s ? s.sliceDoc(s.selection.main.from, s.selection.main.to) : "", { open: () => (later(), openCode({ file: edit.file, line: 1 })), accept, later, reject }), edit.file);
  };
  return (
    <section
      className="pv-edit"
      aria-label={`Edit to ${edit.file}`}
      data-proposed-edit={edit.file}
      onContextMenu={menu}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.stopPropagation();
        later();
      }}
    >
      <div className="pv-edit__bar" data-menu="" tabIndex={-1}>
        <span className="pv-edit__what">{nameOf(w.terminal.assistant!.engine)}'s edit</span>
        <span className="pv-edit__path" title={edit.file}>
          <bdi>{edit.file}</bdi>
        </span>
        {edit.isNew && <TagChip color="diff.added.fg">New file</TagChip>}
        {of > 1 && (
          <span className="pv-edit__what">
            {at} of {of}
          </span>
        )}
        <span className="pv-edit__space" />
        <Button size="2xs" variant="ghost" title="Answer it later: it waits in the chat (Esc)" onClick={later}>
          Later
        </Button>
        <Button size="2xs" variant="outline" color="diff.removed.fg" onClick={reject}>
          <IconClose size={12} /> Reject
        </Button>
        <Button size="2xs" colorPalette="accent" title={`Accept it as it is here, with your changes (${keyHint("acceptEdit")})`} onClick={accept}>
          <IconCheck size={12} /> Accept
        </Button>
      </div>
      <div className="pv-codev__code" data-pv-lang={editorLanguage(edit.file)} aria-label={`${edit.file} as it would be`}>
        <div ref={host} className="pv-codev__cm" />
      </div>
    </section>
  );
}
