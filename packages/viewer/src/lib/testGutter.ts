import { type Extension, Facet, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, gutter, ViewPlugin, WidgetType } from "@codemirror/view";
import { isTestFile, type TestFile, type TestNode, type TestResult } from "@pervidere/schema/tests";
import { spinnerElement } from "@pervidere/design-system";
import { openMenu } from "./menuHost.ts";
import { codeUi } from "./codeUi.ts";
import { FILL, roomWhile } from "./steadyGutter.ts";
import { canDebugPackage, canRunPackage, runNodes, showTests, useTests } from "./tests.ts";
import { fileView, nodeStatus, nodesAtLines, type RunCtx, type Status, STATUS_WORD } from "./testsView.ts";

/*
 * Run markers in a test file's gutter (F6, design §2.4): right of the line numbers, one per test /
 * suite the parse found, its last status (▶ passed, ✗ failed, ▶▶ suite, ⊘ skipped / todo, ▷ not
 * run, a spinner running). A click runs it; a right-click has its menu. Under a failing line, the
 * failure as a block widget (message, Expected / Received, Show in Tests · Debug).
 */

interface Mark {
  line: number;
  node: TestNode;
  status: Status;
}
interface Failure {
  line: number;
  result: TestResult;
}

const ctxNow = (): RunCtx => {
  const s = useTests.getState();
  return { results: s.results, fileResults: s.fileResults, done: s.done, ...(s.run ? { run: s.run } : {}) };
};
const testFileOf = (file: string): TestFile | undefined => useTests.getState().info?.files.find((f) => f.file === file);

class TestMarker extends GutterMarker {
  constructor(readonly m: Mark) {
    super();
  }
  eq(o: TestMarker) {
    return o.m.status === this.m.status && o.m.node.id === this.m.node.id;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-pvTest";
    el.dataset.line = String(this.m.line);
    el.dataset.st = this.m.status;
    el.dataset.kind = this.m.node.kind;
    el.title = `${this.m.status === "running" ? "Running" : "Run"} ${this.m.node.titles.join(" › ")} (${STATUS_WORD[this.m.status]})`;
    el.textContent = this.m.status === "running" ? "" : this.m.status === "failed" || this.m.status === "error" ? "✗" : this.m.status === "skipped" || this.m.status === "todo" ? "⊘" : this.m.node.kind === "suite" ? "▶▶" : this.m.status === "notrun" ? "▷" : "▶";
    if (this.m.status === "running") el.append(spinnerElement());
    return el;
  }
}

class FailureWidget extends WidgetType {
  constructor(readonly f: Failure, readonly file: string) {
    super();
  }
  eq(o: FailureWidget) {
    return o.f.result.id === this.f.result.id && o.f.result.at === this.f.result.at && o.f.line === this.f.line;
  }
  toDOM() {
    const e = this.f.result.errors?.[0];
    const el = document.createElement("div");
    el.className = "cm-pvTestFail";
    el.setAttribute("role", "note");
    el.setAttribute("aria-label", "Test failed here");
    const msg = document.createElement("div");
    msg.className = "cm-pvTestFail__msg";
    msg.textContent = `✗ ${e?.message ?? "Failed"}`;
    el.append(msg);
    const row = document.createElement("div");
    row.className = "cm-pvTestFail__row";
    const short = (v?: string) => (v ?? "").replace(/\s+/g, " ").slice(0, 80);
    if (e?.expected !== undefined || e?.actual !== undefined) {
      const ex = document.createElement("span");
      ex.textContent = `Expected ${short(e.expected)} · Received ${short(e.actual)}`;
      row.append(ex);
    }
    const link = (label: string, act: string, run: () => void, disabled = false) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cm-pvTestFail__link";
      b.dataset.act = act;
      b.textContent = label;
      b.disabled = disabled;
      b.onmousedown = (ev) => ev.preventDefault();
      b.onclick = (ev) => {
        ev.preventDefault();
        run();
      };
      return b;
    };
    const tf = testFileOf(this.file);
    row.append(link("Show in Tests", "fail-show", () => showTests(this.f.result.id)), link("Debug", "fail-debug", () => void runNodes([this.f.result.id], "debug"), !tf || !canDebugPackage(tf.package)));
    el.append(row);
    el.addEventListener("contextmenu", (ev) => {
      const t = testFileOf(this.file);
      if (t) openMenu(ev, () => codeUi.testFailure(t, this.f.result));
    });
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

const fileOf = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
export const setMarks = StateEffect.define<{ marks: Mark[]; failures: Failure[] }>();
/** A failure as shown: one result's one run (a new run of it has another `at`). */
const failureKey = (f: Failure) => `${f.result.id}@${f.result.at}`;
interface GutterState {
  gutter: RangeSet<GutterMarker>;
  widgets: DecorationSet;
  /** Failures the file was edited after (spec F6: all widgets of a file hide once it's edited after the run; the next run brings them back). */
  hidden: ReadonlySet<string>;
  shown: readonly string[];
}
/** (exported for the unit test) */
export const field = StateField.define<GutterState>({
  create: () => ({ gutter: RangeSet.empty, widgets: Decoration.none, hidden: new Set(), shown: [] }),
  update(v, tr) {
    // markers follow the edit; the failures it was made after hide (tester M2: they stayed under a line that changed)
    let next: GutterState = tr.docChanged ? { gutter: v.gutter.map(tr.changes), widgets: Decoration.none, hidden: v.shown.length ? new Set([...v.hidden, ...v.shown]) : v.hidden, shown: [] } : v;
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const doc = tr.state.doc;
      const file = tr.state.facet(fileOf);
      const ms = e.value.marks.filter((m) => m.line >= 1 && m.line <= doc.lines).sort((a, b) => a.line - b.line);
      const seen = new Set<number>();
      const fs = e.value.failures.filter((f) => f.line >= 1 && f.line <= doc.lines && !next.hidden.has(failureKey(f)) && !seen.has(f.line) && seen.add(f.line)).sort((a, b) => a.line - b.line);
      next = {
        gutter: RangeSet.of(ms.filter((m, i) => ms[i - 1]?.line !== m.line).map((m) => new TestMarker(m).range(doc.line(m.line).from))),
        widgets: Decoration.set(fs.map((f) => Decoration.widget({ widget: new FailureWidget(f, file), block: true, side: 1 }).range(doc.line(f.line).to))),
        hidden: next.hidden,
        shown: fs.map(failureKey),
      };
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.widgets),
});

/** The markers and failures of a test file now (pure over the store). */
export function testMarksFor(file: string): { marks: Mark[]; failures: Failure[] } {
  const tf = testFileOf(file);
  if (!tf) return { marks: [], failures: [] };
  const c = ctxNow();
  // the merged tree: a template's run-time cases decide its marker; none on a file that can't run here
  // (an e2e spec, a package not installed or unsupported: impl review R2)
  const marks = tf.e2e || !canRunPackage(tf.package) ? [] : nodesAtLines(fileView(tf, c).nodes).map(({ line, node }) => ({ line, node, status: nodeStatus(node, file, c) }));
  const failures: Failure[] = [];
  for (const r of Object.values(c.results)) {
    // D13: a result older than the file's last save is stale; its line may not be there any more
    if (r.file !== file || r.status !== "failed" || (tf.mtimeMs && r.at < tf.mtimeMs)) continue;
    const frame = r.errors?.[0]?.frames.find((f) => f.own && f.file === file);
    const line = frame?.line ?? r.line;
    if (line) failures.push({ line, result: r });
  }
  return { marks, failures };
}

const sync = ViewPlugin.fromClass(
  class {
    unsub: () => void;
    queued = false;
    gone = false;
    constructor(readonly view: EditorView) {
      this.unsub = useTests.subscribe((s, p) => {
        if (s.results !== p.results || s.run !== p.run || s.info !== p.info || s.done !== p.done || s.fileResults !== p.fileResults) this.push();
      });
      this.push();
    }
    push() {
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (!this.gone) this.view.dispatch({ effects: setMarks.of(testMarksFor(this.view.state.facet(fileOf))) });
      });
    }
    destroy() {
      this.gone = true;
      this.unsub();
    }
  },
);

const markAt = (view: EditorView, from: number): Mark | undefined => {
  let found: Mark | undefined;
  view.state.field(field).gutter.between(from, from, (_a, _b, m) => {
    found = (m as TestMarker).m;
  });
  return found;
};

/** The run markers of a test file's editor (nothing for other files). */
export function testGutter(file: string): Extension {
  if (!isTestFile(file)) return [];
  return [
    fileOf.of(file),
    field,
    sync,
    gutter({
      class: "cm-pvTestGutter",
      markers: (view) => view.state.field(field).gutter,
      ...roomWhile((s) => s.field(field).gutter.size > 0, { width: "16px" }),
      domEventHandlers: {
        mousedown: (view, line, event) => {
          const e = event as MouseEvent;
          const m = markAt(view, line.from);
          if (e.button !== 0 || !m) return false;
          if (useTests.getState().run?.status !== "running") void runNodes([m.node.id]);
          return true;
        },
        contextmenu: (view, line, event) => {
          const m = markAt(view, line.from);
          const tf = testFileOf(view.state.facet(fileOf));
          if (!m || !tf) return false;
          openMenu(event as MouseEvent, () => codeUi.testMarker(tf, m.node), m.node.title);
          return true;
        },
      },
    }),
    testTheme,
  ];
}

const testTheme = EditorView.baseTheme({
  ".cm-pvTestGutter .cm-gutterElement": { display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", fontSize: "calc(10px * var(--pv-text-scale, 1))", lineHeight: "1" },
  ".cm-pvTestGutter .cm-gutterElement:not(.cm-pvRoom)": FILL,
  ".cm-pvTest": { borderRadius: "3px", padding: "1px", transition: "background var(--pv-dur-hover, 100ms)" },
  ".cm-pvTest:hover": { background: "var(--chakra-colors-bg-muted)" },
  ".cm-pvTest[data-st=passed]": { color: "var(--chakra-colors-tests-passed-fg)" },
  // not run: a hollow ▷ with no status colour (design §2.4, impl review N8)
  ".cm-pvTest[data-st=notrun]": { color: "var(--chakra-colors-fg-subtle)" },
  ".cm-pvTest[data-st=failed], .cm-pvTest[data-st=error]": { color: "var(--chakra-colors-tests-failed-fg)", fontWeight: "700" },
  ".cm-pvTest[data-st=skipped], .cm-pvTest[data-st=todo]": { color: "var(--chakra-colors-tests-skipped-fg)" },
  ".cm-pvTest[data-kind=suite]": { letterSpacing: "-3px", paddingRight: "4px" },
  ".cm-pvTest[data-st=running]": { display: "flex", color: "var(--chakra-colors-tests-running-fg)", padding: "0" },
  // (no margins: CodeMirror doesn't measure them, and the line numbers would drift)
  ".cm-pvTestFail": { maxWidth: "640px", padding: "4px 10px", borderLeft: "3px solid var(--chakra-colors-tests-failed-solid)", background: "var(--chakra-colors-tests-failed-subtle)", borderRadius: "0 6px 6px 0", fontFamily: "var(--chakra-fonts-body)", fontSize: "calc(12px * var(--pv-text-scale, 1))" },
  ".cm-pvTestFail__msg": { fontFamily: "var(--chakra-fonts-code)", whiteSpace: "pre-wrap" },
  ".cm-pvTestFail__row": { display: "flex", gap: "10px", alignItems: "center", color: "var(--chakra-colors-fg-muted)", marginTop: "2px" },
  ".cm-pvTestFail__link": { all: "unset", cursor: "pointer", color: "var(--chakra-colors-fg)", textDecoration: "underline" },
  ".cm-pvTestFail__link:disabled": { opacity: "0.5", cursor: "default" },
});
