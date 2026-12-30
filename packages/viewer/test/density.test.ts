import { expect, test } from "bun:test";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { filterWord } from "../../design-system/src/components/FilterRow.tsx";
import { DENSITIES, densityRow } from "../../design-system/src/density.ts";
import { TEXT_SIZES } from "../../design-system/src/textSize.ts";
import { SummaryText } from "../src/components/tests/SummaryText.tsx";
import { resultsCount } from "../src/components/views/resultsCount.ts";

/* One height for bars, one filter row, and Density. In the browser: e2e/density.ts. */

const packages = join(import.meta.dir, "../..");
const read = (file: string) => Bun.file(join(packages, file)).text();
const viewer = [...new Bun.Glob("viewer/src/**/*.{css,ts,tsx}").scanSync(packages)].sort();

test("LOOK-R13 every bar has the design system's height", async () => {
  expect(await read("design-system/src/components/Panel.tsx")).toContain('minH="var(--pv-bar-h)"');
  const bars = {
    "sidebarTabs.css": [".pv-sidetabs"],
    "views/views.css": [".pv-rtree__tabs", ".pv-crumbs"],
    "views/preview.css": [".pv-crumbs", ".pv-preview__bar", ".pv-preview__tools"],
    "views/codeView.css": [".pv-codev__path", ".pv-codev__results-bar"],
    "panel/panel.css": [".pv-bpanel__bar"],
    "terminal/terminal.css": [".pv-term__bar"],
    "gitlog/gitlog.css": [".pv-gitlog__head", ".pv-mrs__bar"],
    "tests/tests.css": [".pv-testbar", ".pv-testsws__tabs", ".pv-tests__toolbar"],
    "flows/flows.css": [".pv-flw__head"],
    "scripts/scripts.css": [".pv-scripts__bar"],
    "debug/debug.css": [".pv-dbg__toolbar", ".pv-dbg__ctools"],
    "plugins/pluginView.css": [".pv-pdoc__toolbar", ".pv-pspace__strip"],
    "coverage/coverage.css": [".pv-covtab__head"],
    "intro/intro.css": [".pv-intro__head"],
  };
  for (const [file, names] of Object.entries(bars)) {
    const css = await read(`viewer/src/components/${file}`);
    for (const name of names) {
      const rule = new RegExp(`${name.replaceAll(".", "\\.")} \\{([^}]*)\\}`).exec(css)?.[1];
      expect(rule, `${file} ${name}`).toMatch(/(min-)?height: var\(--pv-bar-h\)/);
    }
  }
  // the panels with several lists: a flat switch in the bar
  for (const file of ["flows/FlowsSidePanel.tsx", "contracts/ContractsSidePanel.tsx"]) expect(await read(`viewer/src/components/${file}`)).toMatch(/tabs=\{[\s\S]*?look="line"/);
});

test("LOOK-R14 a list's search and filters are the one filter row", async () => {
  // the search box without it is for forms and dialogs
  const plain: string[] = [];
  for (const file of viewer) if ((await read(file)).includes("<SearchInput")) plain.push(file.replace("viewer/src/components/", ""));
  expect(plain).toEqual(["clone/CloneDialog.tsx", "tickets/TicketPicker.tsx"]);
  for (const file of ["picker/ElementTree", "views/CodeView", "projects/ProjectsPanel", "tests/TestsSidePanel", "flows/FlowsSidePanel", "contracts/ContractsSidePanel", "gitlog/LogFilters", "gitlog/BranchesPane", "explorer/RoutesRequests", "coverage/CoverageTab", "plugins/PluginView", "scripts/ScriptsConsole", "output/StructuredLog", "settings/SettingsModal"])
    expect(await read(`viewer/src/components/${file}.tsx`), file).toContain("<FilterRow");
  expect(await read("design-system/src/components/filterRow.css")).toMatch(/\.pv-filterrow \{[^}]*height: var\(--pv-bar-h\)/);
  // what its button says
  expect(filterWord([])).toBe("Filter");
  expect(filterWord([{ label: "Failed" }])).toBe("Failed");
  expect(filterWord([{ label: "Failed" }], true)).toBe("1 filter");
  expect(filterWord([{ label: "Hooks" }, { label: "Types" }, { label: "Styles" }])).toBe("3 filters");
});

test("LOOK-R15 Density changes heights, not the text", async () => {
  expect(DENSITIES.map((d) => d.label)).toEqual(["Comfortable", "Compact"]);
  const css = await read("design-system/src/density.css");
  // the rows worked out in JavaScript are the stylesheet's
  const rows = [...css.matchAll(/--pv-row-h: calc\((\d+)px/g)].map((m) => Number(m[1]));
  expect(rows).toEqual(DENSITIES.map((d) => d.row));
  expect(DENSITIES.map((d) => densityRow(d.value, 1.1))).toEqual([30, 26]);
  // larger text, higher rows
  const scales = TEXT_SIZES.map((s) => densityRow("compact", s.scale));
  expect(scales).toEqual([...scales].sort((a, b) => a - b));
  expect(css).not.toMatch(/font-size|--pv-text-scale:/);
  expect(await read("design-system/src/density.ts")).toContain('const DEFAULT: Density = "comfortable"');
  expect(await read("viewer/src/start.tsx")).toContain("applyStoredDensity()");
  expect(await read("viewer/src/lib/codeMirror.ts")).toContain("var(--pv-code-lh");
});

test("LOOK-R16 passed is green and failed is red in Tests", async () => {
  const html = renderToStaticMarkup(h(SummaryText, { text: "14 passed · 1 failed · 2 skipped · 1.2 s" }));
  expect(html).toBe('<span class="pv-tests__count" data-st="passed">14 passed</span> · <span class="pv-tests__count" data-st="failed">1 failed</span> · 2 skipped · 1.2 s');
  // nothing failed: nothing red
  expect(renderToStaticMarkup(h(SummaryText, { text: "3 passed · 0 failed" }))).toEndWith("</span> · 0 failed");
  const css = await read("viewer/src/components/tests/tests.css");
  for (const st of ["passed", "failed"]) expect(css).toContain(`.pv-tests__count[data-st="${st}"] { color: var(--chakra-colors-tests-${st}-fg); }`);
  expect(await read("viewer/src/components/tests/TestsSidePanel.tsx")).toContain('{ failed: "tests.failed.fg", passed: "tests.passed.fg"');
});

test("the search's count, beside the view's title", () => {
  const at = (file: string) => ({ file, line: 1, col: 1, endCol: 2, text: "" });
  expect(resultsCount({ locations: [] })).toBeUndefined();
  expect(resultsCount({ locations: [at("a.ts")] })).toBe("1 in 1 file");
  expect(resultsCount({ locations: [at("a.ts"), at("a.ts"), at("b.ts")], truncated: true })).toBe("3 in 2 files (more not listed)");
});
