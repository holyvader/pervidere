import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { type ChangesMenuContext, elementEntries, fileEntries, goneEntries, goneKey, parseGone, windowEntries } from "../src/components/git/changesMenu.tsx";
import { conversationText, itemEntries, itemText } from "../src/components/agent/conversationMenu.tsx";
import { edgeEntries, paneEntries, stepEntries } from "../src/components/loops/loopMenu.tsx";
import { absolutePath, pathCopySubmenu } from "../src/components/menus/fileMenu.tsx";
import { paletteAreaEntries, paletteRowEntries } from "../src/components/menus/paletteMenu.tsx";
import { closeMenu, dialogOf, menuOn, openMenu, useMenuHost } from "../src/lib/menuHost.ts";
import { linkGroup, selectionGroup } from "../src/components/menus/textMenu.tsx";
import type { AgentItem } from "../src/lib/agent.ts";
import { currentGraph, useLoopEditor } from "../src/lib/loopEditor.ts";
import { newLoop } from "../src/lib/loopGraph.ts";
import { useExplorer } from "../src/store.ts";
import { loginMenu } from "../src/components/menus/previewLoginMenu.tsx";
import { filledNotice, onlyLogin } from "../src/lib/previewLogins.ts";
import { type AddressMenuContext, addressChipMenu, addressFieldMenu, moreMenu, phonePickerMenu, responsiveMenu, sizeEntries, suggestionMenu } from "../src/components/menus/previewAddressMenu.tsx";

/* CLAUDE.md's standing rule: every UI surface has a right-click menu. These check what each new one holds. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? e.entries : [];
};
const item = (es: MenuEntry[], value: string) => es.find((x) => x.type === "item" && x.value === value) as Extract<MenuEntry, { type: "item" }> | undefined;

const n = (id: string, kind: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split("#").at(-1)!, filePath: "src/Button.tsx", loc: { line: 3, col: 1 }, ...extra }) as unknown as GraphNode;
const snap = (): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-15T00:00:00.000Z",
    rootDir: "/p",
    framework: "react",
    stats: { files: 2, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: {
      "src/Button.tsx": n("src/Button.tsx", "module", { name: "Button.tsx" }),
      "src/Button.tsx#Button": n("src/Button.tsx#Button", "component", { moduleId: "src/Button.tsx", exportNames: ["Button"] }),
      "src/util.ts#sum": n("src/util.ts#sum", "function", { filePath: "src/util.ts" }),
    },
    edges: [],
  }) as unknown as Snapshot;

/** A right-click as React hands it over: what it was on, where, and whether it was stopped. */
function fakeEvent(target: unknown = {}) {
  const e = { clientX: 10, clientY: 20, target, prevented: false, stopped: false, preventDefault: () => void (e.prevented = true), stopPropagation: () => void (e.stopped = true) };
  return e;
}

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(), "s.json");
  closeMenu();
});

describe("menu host", () => {
  test("IDE-3 openMenu opens at the pointer and stops the event (no panel behind opens its own)", () => {
    const e = fakeEvent();
    openMenu(e as never, [{ type: "item", value: "a", label: "A", onSelect: () => {} }], "Title");
    expect(e.prevented && e.stopped).toBe(true);
    expect(useMenuHost.getState().at).toEqual({ x: 10, y: 20 });
    expect(useMenuHost.getState().title).toBe("Title");
    closeMenu();
    expect(useMenuHost.getState().at).toBeUndefined();
  });
  test("IDE-3 nothing opens for no entries, but the event is still stopped", () => {
    const e = fakeEvent();
    menuOn(() => [])(e as never);
    expect(e.stopped).toBe(true);
    expect(useMenuHost.getState().at).toBeUndefined();
  });
  test("IDE-3 inside a dialog the menu renders in the dialog", () => {
    const dialog = { tag: "dialog" };
    const target = { closest: (sel: string) => (sel.includes("[role=dialog]") ? dialog : null) };
    expect(dialogOf(target as never)).toBe(dialog as never);
    openMenu(fakeEvent(target) as never, [{ type: "item", value: "a", label: "A", onSelect: () => {} }]);
    expect(useMenuHost.getState().container).toBe(dialog as never);
    expect(dialogOf({} as never)).toBeNull();
  });
});

describe("text and link fallback", () => {
  test("selected text: Copy, Find in files, Ask Claude", () => {
    expect(labels(selectionGroup("const x = 1"))).toEqual(["Copy", 'Find "const x = 1" in files', "Ask Claude about selection"]);
    expect(selectionGroup("")).toEqual([]);
  });
  test("a link: Open link, Copy link", () => {
    expect(labels(linkGroup("https://example.com"))).toEqual(["Open link", "Copy link"]);
  });
});

describe("file menu helpers", () => {
  test("paths relative to the project become absolute; absolute ones stay", () => {
    expect(absolutePath("src/a.ts")).toBe("/p/src/a.ts");
    expect(absolutePath("/x/y")).toBe("/x/y");
  });
  test("Copy ▸ name, relative, absolute, path:line", () => {
    const c = pathCopySubmenu("src/a.ts", { line: 4 });
    expect(c.type === "submenu" && labels(c.entries)).toEqual(["Name", "Relative path", "Absolute path", "Path:line"]);
  });
});

describe("quick open (⌘P) rows and list", () => {
  test("a file the snapshot doesn't hold: Open · Copy ▸ paths", () => {
    let opened = 0;
    const es = paletteRowEntries({ kind: "file", path: "README.md", open: () => void opened++ });
    expect(labels(es)).toEqual(["Open", "|", "Copy"]);
    expect(labels(sub(es, "copy"))).toEqual(["Name", "Relative path", "Absolute path"]);
    item(es, "open")!.onSelect();
    expect(opened).toBe(1);
  });
  test("a command: Run command · Copy ▸ Command name", () => {
    let ran = 0;
    const es = paletteRowEntries({ kind: "command", label: "Toggle panel", run: () => void ran++ });
    expect(labels(es)).toEqual(["Run command", "|", "Copy"]);
    expect(labels(sub(es, "copy"))).toEqual(["Command name"]);
    item(es, "run")!.onSelect();
    expect(ran).toBe(1);
  });
  test("the line row: its one action", () => {
    expect(labels(paletteRowEntries({ kind: "line", label: "Go to line 4", run: () => {} }))).toEqual(["Go to line 4"]);
  });
  test("the list's empty space: the other pickers, then Close", () => {
    let closed = 0;
    const es = paletteAreaEntries(() => {}, () => void closed++);
    expect(labels(es)).toEqual(["Go to file…", "Recent files…", "Go to symbol in the project…", "Go to symbol in this file…", "Go to line…", "Show all commands…", "|", "Close"]);
    item(es, "close")!.onSelect();
    expect(closed).toBe(1);
  });
});

describe("All changes window", () => {
  const ctx = (over: Partial<ChangesMenuContext> = {}): ChangesMenuContext => ({
    snapshot: snap(),
    scope: { kind: "all" },
    view: "diagram",
    views: [
      { value: "diagram", label: "Diagram" },
      { value: "render", label: "Render tree" },
      { value: "calls", label: "Call tree" },
      { value: "code", label: "Code" },
    ],
    pick: () => {},
    showIn: () => {},
    go: () => {},
    addFiles: () => {},
    worktree: true,
    changed: new Set(["src/Button.tsx"]),
    ...over,
  });
  test("an element: Pick, Show diff | Show in, Open in Code | Copy | Ask Claude", () => {
    const es = elementEntries(ctx(), "src/Button.tsx#Button");
    expect(labels(es)).toEqual(["Pick", "Show diff", "|", "Show in", "Open in Code", "|", "Copy", "|", "Ask Claude about this change"]);
    // a component: Render tree, not Call tree's own entry unless it calls; not the view it's in
    expect(labels(sub(es, "show-in"))).not.toContain("Diagram");
    expect(labels(sub(es, "show-in"))).toContain("Render tree");
  });
  test("a picked element unpicks; a comparison has no Open in Code; unchanged shows code", () => {
    const es = elementEntries(ctx({ scope: { kind: "el", id: "src/util.ts#sum", path: "src/util.ts" }, worktree: false }), "src/util.ts#sum");
    expect(labels(es)).toContain("Unpick");
    expect(labels(es)).toContain("Show code");
    expect(labels(es)).not.toContain("Open in Code");
  });
  test("a file: Pick and its diff, Show in the window's views, Copy", () => {
    let went: unknown;
    const es = fileEntries(ctx({ go: (p) => (went = p) }), "src/Button.tsx");
    expect(labels(es)).toEqual(["Pick", "Show diff", "|", "Show in", "Open in Code", "|", "Copy"]);
    item(es, "diff")!.onSelect();
    expect(went).toEqual({ scope: { kind: "file", path: "src/Button.tsx" }, view: "code" });
  });
  test("a removed declaration and its key", () => {
    const g = { path: "src/old.ts", name: "Gone", line: 12 };
    expect(parseGone(goneKey(g))).toEqual(g);
    expect(labels(goneEntries(ctx(), g))).toEqual(["Show its diff", "|", "Copy"]);
  });
  test("empty space: all changes, back / forward, views, files listed", () => {
    const opens = (path: string) => fileEntries(ctx({ worktree: true }), path).some((e) => e.type === "item" && e.value === "main-code");
    expect([opens("src/a.ts"), opens("../api/server.ts")]).toEqual([true, false]); // Code opens the project's own files
    const ws = (hidden: boolean) => windowEntries(ctx({ whitespace: { hidden, toggle: () => {} } })).find((e) => e.type === "item" && e.value === "whitespace");
    expect([ws(true), ws(false)]).toMatchObject([{ label: "Hide whitespace changes", hint: "✓" }, { hint: undefined }]);
    const es = windowEntries(ctx());
    expect(labels(es)).toEqual(["Show all changes", "Back", "Forward", "|", "View", "Add files to the diagram…"]);
    expect(item(es, "back")!.disabled).toBe(true);
  });
});

describe("Claude panel conversation", () => {
  const user: AgentItem = { kind: "user", text: "fix the footer" };
  const text: AgentItem = { kind: "text", text: "Done." };
  const bash: AgentItem = { kind: "tool", id: "t", name: "Bash", summary: "bun test", status: "done" };
  const edit: AgentItem = { kind: "tool", id: "e", name: "Edit", summary: "src/Footer.tsx", status: "done" };
  const ask: AgentItem = { kind: "permission", id: "p", tool: "Bash", summary: "rm x", input: "rm x", state: "waiting" };
  test("each entry's text", () => {
    expect(itemText(user)).toBe("fix the footer");
    expect(itemText(bash)).toBe("bun test");
    expect(itemText({ kind: "loop", iteration: 1, max: 2, phase: "work" } as AgentItem)).toBeUndefined();
  });
  test("your message: copy, quote, edit again; read-only drops the last two", () => {
    expect(labels(itemEntries(user, false))).toEqual(["Copy message", "Quote in reply", "Edit as a new message"]);
    expect(labels(itemEntries(user, true))).toEqual(["Copy message"]);
  });
  test("tools: a command copies, a file opens", () => {
    expect(labels(itemEntries(bash, false))).toEqual(["Copy command"]);
    expect(labels(itemEntries(edit, false))).toEqual(["Open file", "Copy path"]);
  });
  test("a waiting question can be answered from the menu", () => {
    expect(labels(itemEntries(ask, false)).slice(0, 2)).toEqual(["Allow", "Deny"]);
    expect(labels(itemEntries(ask, true))).not.toContain("Allow");
  });
  test("the conversation as Markdown", () => {
    expect(conversationText([user, text, bash])).toBe("**You:** fix the footer\n\nDone.\n\n_Bash: bun test_");
  });
});

describe("flow editor", () => {
  beforeEach(() => {
    useLoopEditor.setState({ drafts: {}, history: {}, open: undefined, selected: undefined, several: [] });
    useLoopEditor.getState().openLoop("/p", newLoop("menus"));
  });
  test("a step: Edit, Set as start | Copy name | Remove step", () => {
    const a = useLoopEditor.getState().addStep("agent")!;
    const b = useLoopEditor.getState().addStep("agent")!;
    expect(labels(stepEntries(b))).toEqual(["Edit", "Set as start", "|", "Copy name", "|", "Ask Claude to change this…", "|", "Remove step"]);
    expect(item(stepEntries(a), "start")!.disabled).toBe(true);
    item(stepEntries(b), "start")!.onSelect();
    expect(currentGraph(useLoopEditor.getState())!.start).toBe(b);
  });
  test("a group: a step more, Ungroup", () => {
    const grp = useLoopEditor.getState().addStep("parallel")!;
    expect(labels(stepEntries(grp))).toEqual(["Edit", "Add a step to it", "Ungroup", "|", "Copy name", "|", "Ask Claude to change this…", "|", "Remove group and its steps"]);
  });
  test("a connection: Taken ▸, Reverse, Remove; the canvas: Add ▸, Select all, Undo, Redo, Arrange ▸, Fit", () => {
    const a = useLoopEditor.getState().addStep("agent")!;
    const b = useLoopEditor.getState().addStep("agent")!;
    useLoopEditor.getState().connect(a, b);
    const edge = currentGraph(useLoopEditor.getState())!.edges[0]!;
    const es = edgeEntries(edge.id);
    expect(labels(es)).toEqual(["Edit connection", "Taken", "|", "Reverse", "|", "Remove connection"]);
    item(sub(es, "when"), "when:fail")!.onSelect();
    expect(currentGraph(useLoopEditor.getState())!.edges[0]!.when).toBe("fail");
    expect(labels(paneEntries(() => {}))).toEqual(["Add", "|", "Select all", "Undo", "Redo", "|", "Arrange", "Fit view"]);
  });
});

describe("Live preview address bar menus", () => {
  const PL = { id: "pl", name: "PL", url: "http://itkpl.ca.local:3000", tag: 1 as const };
  const CZ = { id: "cz", name: "CZ", url: "http://itkcz.ca.local:3000", connect: "http://localhost:3000", tag: 2 as const };
  const calls: string[] = [];
  const ctx = (over: Partial<AddressMenuContext> = {}): AddressMenuContext => ({
    url: "http://itkpl.ca.local:3000/offers",
    path: "/offers",
    address: PL,
    addresses: [PL, CZ],
    connected: true,
    size: "fit",
    phone: "iphone-16",
    setPhone: (id) => calls.push(`phone:${id}`),
    landscape: false,
    rotate: () => calls.push("rotate"),
    responsive: { width: 768, height: 1024 },
    setResponsive: (r) => calls.push(`resp:${r.width}x${r.height}`),
    fillPane: () => calls.push("fill"),
    reload: () => calls.push("reload"),
    hardReload: () => calls.push("hard"),
    edit: () => calls.push("edit"),
    clear: () => calls.push("clear"),
    setSize: (x) => calls.push(`size:${x}`),
    pick: (a) => calls.push(`pick:${a.id}`),
    editAddress: (a) => calls.push(`editAddress:${a?.id ?? "new"}`),
    duplicate: (a) => calls.push(`dup:${a.id}`),
    remove: (a) => calls.push(`remove:${a.id}`),
    copy: (t) => calls.push(`copy:${t}`),
    logins: [],
    ...over,
  });

  test("the key's menu: fill · save, edit · delete last; a click fills only this project's one login", () => {
    calls.length = 0;
    const own = { id: "1", username: "ada" };
    const other = { id: "2", username: "bob", project: "shop" };
    const c = (logins: (typeof own)[], connected = true) => loginMenu({ logins, connected, fill: (l) => calls.push(`fill:${l.id}`), edit: (l) => calls.push(`edit:${l?.id ?? "new"}`), remove: (l) => calls.push(`remove:${l.id}`) });
    expect(labels(c([]))).toEqual(["Save a login…"]);
    const es = c([own, other]);
    expect(labels(es)).toEqual(["Fill in ada", "Fill in bob", "|", "Save a login…", "Edit", "|", "Delete"]);
    expect(item(es, "fill-2")?.hint).toBe("shop");
    item(es, "fill-1")!.onSelect();
    item(es, "login-new")!.onSelect();
    item(sub(es, "login-edit"), "edit-2")!.onSelect();
    item(sub(es, "login-delete"), "delete-1")!.onSelect();
    expect(calls).toEqual(["fill:1", "edit:new", "edit:2", "remove:1"]);
    expect(item(c([own], false), "fill-1")?.disabled).toBe(true);
    expect([onlyLogin([own])?.id, onlyLogin([other]), onlyLogin([own, other]), onlyLogin([])]).toEqual(["1", undefined, undefined, undefined]);
    expect(filledNotice({ username: true, password: true })).toBeUndefined();
    expect(filledNotice({ username: false, password: false })).toBe("There's no sign-in form on this page.");
    expect(filledNotice(undefined)).toStartWith("The page didn't answer.");
  });

  test("the field: reload · switch · edit, the address, size · copy · clear last", () => {
    calls.length = 0;
    const es = addressFieldMenu(ctx());
    expect(labels(es)).toEqual(["Reload", "Hard reload", "|", "Switch to", "|", "Edit address", "Edit “PL”…", "Size", "Logins", "|", "Copy", "|", "Clear cookies and storage"]);
    expect(labels(sub(es, "switch"))).toEqual(["CZ"]);
    expect(labels(sub(es, "copy"))).toEqual(["Address", "Path", "Dev server"]);
    item(sub(es, "copy"), "copy-origin")!.onSelect();
    item(es, "clear")!.onSelect();
    expect(calls).toEqual(["copy:http://itkpl.ca.local:3000", "clear"]);
    // not a named address: offer to save it; not connected: no reload or clear
    const off = addressFieldMenu(ctx({ address: undefined, connected: false }));
    expect(item(off, "save-address")?.label).toBe("Save as a named address…");
    expect(item(off, "reload")?.disabled).toBe(true);
    expect(item(off, "clear")?.disabled).toBe(true);
  });

  test("a chip: switch (when not shown) · edit, duplicate, new · copy · delete last", () => {
    calls.length = 0;
    expect(labels(addressChipMenu(ctx(), PL))).toEqual(["Edit…", "Duplicate", "New address…", "|", "Copy", "|", "Delete"]);
    const cz = addressChipMenu(ctx(), CZ);
    expect(labels(cz)).toEqual(["Switch to CZ", "|", "Edit…", "Duplicate", "New address…", "|", "Copy", "|", "Delete"]);
    expect(labels(sub(cz, "copy"))).toEqual(["Address", "Connects to", "Name"]);
    item(cz, "pick")!.onSelect();
    item(cz, "delete")!.onSelect();
    expect(calls).toEqual(["pick:cz", "remove:cz"]);
  });

  test("sizes: fit · phone ▸ · responsive · turn, the current one ticked; ⋯ holds reload, clear, sizes, the address, copy", () => {
    calls.length = 0;
    const sizes = sizeEntries(ctx({ size: "phone" }));
    expect(labels(sizes)).toEqual(["Fit the pane", "Phone: iPhone 16 / 15 / 15 Pro", "Responsive (768 × 1024)", "Turn to landscape"]);
    expect(sizes.map((e) => (e.type === "item" || e.type === "submenu" ? !!e.hint : false))).toEqual([false, true, false, false]);
    // the phones by brand, the picked one ticked, its viewport as the hint
    const phones = sub(sizes, "size-phone");
    expect(labels(phones).filter((l) => l.startsWith("#"))).toEqual(["#Apple", "#Google", "#Samsung", "#Other"]);
    const picked = item(phones, "phone-iphone-16")!;
    expect([!!picked.icon, picked.hint]).toEqual([true, "393 × 852"]);
    item(phones, "phone-galaxy-s25")!.onSelect();
    item(sizes, "size-responsive")!.onSelect();
    item(sizes, "rotate")!.onSelect();
    expect(calls).toEqual(["phone:galaxy-s25", "size:responsive", "rotate"]);
    // fit: nothing to turn; landscape: the hints turn too
    expect(item(sizeEntries(ctx()), "rotate")?.disabled).toBe(true);
    expect(item(sub(sizeEntries(ctx({ size: "phone", landscape: true })), "size-phone"), "phone-iphone-16")?.hint).toBe("852 × 393");
    expect(labels(moreMenu(ctx()))).toEqual(["Hard reload", "Clear cookies and storage", "|", "Fit the pane", "Phone", "Responsive (768 × 1024)", "Turn to landscape", "|", "Edit “PL”…", "Logins", "|", "Copy address"]);
  });

  test("the phone picker: phones · turn · copy the size", () => {
    calls.length = 0;
    const es = phonePickerMenu(ctx({ size: "phone" }));
    expect(labels(es).slice(0, 2)).toEqual(["#Apple", "iPhone 17 Pro Max / 16 Pro Max"]);
    expect(labels(es).slice(-3)).toEqual(["Turn to landscape", "|", "Copy size"]);
    item(es, "copy-size")!.onSelect();
    item(es, "rotate")!.onSelect();
    expect(calls).toEqual(["copy:393 × 852", "rotate"]);
  });

  test("responsive: widths · fill, swap, phone · copy · back to fit", () => {
    calls.length = 0;
    const es = responsiveMenu(ctx({ size: "responsive" }));
    expect(labels(es)).toEqual(["Small phone", "Phone", "Tablet", "Small laptop", "Laptop", "Desktop", "|", "Fill the pane", "Swap width and height", "Phone", "|", "Copy size", "|", "Fit the pane"]);
    expect(item(es, "width-768")?.icon).toBeTruthy();
    item(es, "width-375")!.onSelect();
    item(es, "fill")!.onSelect();
    item(es, "copy-size")!.onSelect();
    item(es, "fit")!.onSelect();
    expect(calls).toEqual(["resp:375x1024", "fill", "copy:768 × 1024", "size:fit"]);
    // the pane's size unknown: no fill
    expect(item(responsiveMenu(ctx({ size: "responsive", fillPane: undefined })), "fill")).toBeUndefined();
  });

  test("a suggestion row: go · copy · remove from recent (recent only)", () => {
    expect(labels(suggestionMenu(ctx(), { label: "/offers", url: "u", go: () => {} }))).toEqual(["Go", "|", "Copy address"]);
    expect(labels(suggestionMenu(ctx(), { label: "PL · /", url: "u", go: () => {}, forget: () => {} }))).toEqual(["Go", "|", "Copy address", "|", "Remove from recent"]);
  });
});
