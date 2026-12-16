import { describe, expect, test } from "bun:test";
import { consentHosts, pluginState } from "../src/lib/pluginRules.ts";
import { mentionsOfYou, renderPluginMarkdown } from "../src/lib/pluginMarkdown.ts";
import { closeTabs, filterValues, NO_TABS, normalizeDetail, normalizeView, openTab, pickedValues, putCapped, readTabs, savedTabs, VIEW_LIMITS, viewDelay, type ViewFilter } from "../src/lib/pluginViews.ts";
import type { PluginInfo } from "@rae/schema/plugins";

const ctx = { commands: new Set(["branch", "thread", "refresh", "connect"]), links: ["linear.app", "api.linear.app"], name: "Linear" };
const bad = (v: unknown) => {
  const r = normalizeView(v, ctx);
  return r.ok ? "" : r.error;
};
const good = (v: unknown) => {
  const r = normalizeView(v, ctx);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe("normalizeView (F4.1)", () => {
  test("caps and shapes", () => {
    expect(bad({ rows: Array.from({ length: 501 }, (_, i) => ({ id: `r${i}`, label: "x" })) })).toContain("more than 500 rows");
    expect(bad({ rows: [{ id: "a", label: "a", children: [{ id: "b", label: "b", children: [{ id: "c", label: "c", children: [{ id: "d", label: "d" }] }] }] }] })).toContain("deeper than 3");
    expect(bad({ rows: [{ id: "a", label: "a", command: "nope" }] })).toContain("isn't a declared command");
    expect(bad({ rows: [{ id: "a", label: "a", actions: ["branch", "thread", "refresh", "connect"] }] })).toContain("at most 3 actions");
    expect(bad({ rows: [{ id: "a", label: "a" }, { id: "a", label: "b" }] })).toContain('two rows have the id "a"');
    expect(bad({ rows: [{ id: "a" }] })).toContain("has no label");
    expect(bad("x")).toContain("object");
  });
  test("cuts, drops and keeps text as text", () => {
    const v = good({ rows: [{ id: "a", label: "x".repeat(250), icon: "nope", tone: "loud", url: "http://linear.app/a", extra: 1 }, { id: "b", label: "<img src=x onerror=alert(1)>", url: "https://evil.test/x" }, { id: "c", label: "c", url: "https://linear.app/c", actions: ["branch"] }] });
    expect(v.rows[0]!.label.length).toBe(VIEW_LIMITS.rowLabel);
    expect(v.rows[0]!.label.endsWith("…")).toBe(true);
    expect(v.rows[0]!.icon).toBeUndefined();
    expect(v.rows[0]!.tone).toBeUndefined();
    expect(v.rows[0]!.url).toBeUndefined();
    expect("extra" in v.rows[0]!).toBe(false);
    expect(v.rows[1]!.label).toBe("<img src=x onerror=alert(1)>");
    expect(v.rows[1]!.url).toBeUndefined();
    expect(v.rows[2]!.url).toBe("https://linear.app/c");
    expect(v.rows[2]!.actions).toEqual(["branch"]);
  });
  test("a message replaces rows; its action is a declared command or @resetFilters with filters", () => {
    expect(good({ rows: [{ id: "a", label: "a" }], message: { title: "Connect Linear", action: "connect" } }).rows).toEqual([]);
    expect(bad({ message: { title: "x", action: "nope" } })).toContain("isn't a declared command");
    expect(bad({ message: { title: "x", action: "@resetFilters" } })).toContain("isn't a declared command");
  });
});

const filter = (over: Record<string, unknown> = {}) => ({ id: "status", label: "Status", value: "open", default: "open", options: [{ id: "open", label: "Open" }, { id: "done", label: "Done" }], ...over });
describe("normalizeView filters (F4.9)", () => {
  test("invalid ones", () => {
    expect(bad({ filters: [1, 2, 3, 4, 5].map((i) => filter({ id: `f${i}` })) })).toContain("at most 4 filters");
    expect(bad({ filters: [filter({ options: Array.from({ length: 61 }, (_, i) => ({ id: `o${i}`, label: "x" })), value: "o0", default: "o0" })] })).toContain("2–60 options");
    expect(bad({ filters: [filter({ options: [{ id: "open", label: "Open" }, { id: "open", label: "Again" }] })] })).toContain("two options");
    expect(bad({ filters: [filter({ value: "nope" })] })).toContain("value isn't one of its options");
    expect(bad({ filters: [filter({ default: "nope" })] })).toContain("default isn't one of its options");
    expect(bad({ filters: [filter({ label: "x".repeat(25) })] })).toContain("label");
    expect(bad({ filters: [filter(), filter()] })).toContain("two filters");
    expect(bad({ filters: [filter({ id: "Bad Id" })] })).toContain("filter id");
  });
  test("long option labels are cut; HTML stays text; @resetFilters allowed with filters", () => {
    const v = good({ filters: [filter({ options: [{ id: "open", label: "y".repeat(81) }, { id: "done", label: "<b>x</b>", group: "g".repeat(30) }] })], message: { title: "No issues match these filters", action: "@resetFilters" } });
    const f = v.filters![0]!;
    expect(f.options[0]!.label.length).toBe(80);
    expect(f.options[1]!.label).toBe("<b>x</b>");
    expect(f.options[1]!.group!.length).toBe(24);
    expect(v.message!.action).toBe("@resetFilters");
  });
  test("values: picked ones only are saved; the chips show the chosen ones", () => {
    const fs = [filter(), filter({ id: "who", value: "me", default: "me", options: [{ id: "me", label: "Me" }, { id: "any", label: "Anyone" }] })] as ViewFilter[];
    expect(pickedValues(fs, { status: "done", who: "me" })).toEqual({ status: "done" });
    expect(filterValues(fs, { who: "any" })).toEqual({ status: "open", who: "any" });
  });
});

describe("normalizeDetail (F4.11, §16)", () => {
  const doc = (over: Record<string, unknown> = {}) => ({ title: "Fix login redirect", kicker: "ENG-101", url: "https://linear.app/acme/issue/ENG-101", ...over });
  const err = (v: unknown) => {
    const r = normalizeDetail(v, ctx);
    return r.ok ? "" : r.error;
  };
  test("attachments (Bart): the plugin's own sites only, a known kind or file, a size if a number", () => {
    const r = normalizeDetail(doc({ sections: [{ title: "Attachments", attachments: [
      { name: "shot.png", url: "https://linear.app/a.png", kind: "image", size: 1234.6 },
      { name: "clip.mp4", url: "https://linear.app/c.mp4", kind: "video" },
      { name: "odd", url: "https://linear.app/o", kind: "exe", size: -1 },
      { name: "elsewhere.png", url: "https://evil.test/e.png", kind: "image" },
      { url: "https://linear.app/no-name" },
    ] }] }), ctx);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.sections[0]!.attachments).toEqual([
      { name: "shot.png", url: "https://linear.app/a.png", kind: "image", size: 1234 },
      { name: "clip.mp4", url: "https://linear.app/c.mp4", kind: "video" },
      { name: "odd", url: "https://linear.app/o", kind: "file" },
    ]);
    expect(err(doc({ sections: [{ title: "Many", attachments: Array.from({ length: 51 }, () => ({})) }] }))).toContain("at most 50 attachments");
  });
  test("a field's badge: a text field with a value only; anything else drops it", () => {
    const r = normalizeDetail(doc({ fields: [{ label: "Priority", value: "High", badge: true, tone: "danger" }, { label: "Empty", badge: true }, { label: "Who", kind: "person", value: "Dana", badge: true }, { label: "Odd", value: "x", badge: "yes" }] }), ctx);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.fields.map((f) => [f.label, !!f.badge])).toEqual([["Priority", true], ["Empty", false], ["Who", false], ["Odd", false]]);
    expect(r.value.fields[0]!.tone).toBe("danger");
  });
  test("a field's open (a parent, an epic): a row id on a text field with a value; anything else is plain text", () => {
    const fields = (fs: unknown[]) => {
      const r = normalizeDetail(doc({ fields: fs }), ctx);
      if (!r.ok) throw new Error(r.error);
      return r.value.fields;
    };
    expect(fields([{ label: "Parent", value: "ENG-90 Sign-in rework", open: "ENG-90" }])).toEqual([{ label: "Parent", kind: "text", value: "ENG-90 Sign-in rework", open: "ENG-90" }]);
    const dropped = fields([
      { label: "Too long", value: "x", open: "x".repeat(101) },
      { label: "Not text", value: "y", open: 7 },
      { label: "Empty", value: "z", open: "" },
      { label: "Control", value: "w", open: "ENG-1\nx" },
      { label: "Person", kind: "person", value: "Dana", open: "ENG-1" },
      { label: "Chips", kind: "chips", chips: [{ label: "a" }], open: "ENG-1" },
      { label: "No value", open: "ENG-1" },
    ]);
    expect(dropped.map((f) => f.open)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(fields([{ label: "Max", value: "v", open: "x".repeat(100) }])[0]!.open).toHaveLength(100);
  });
  test("over-count arrays and bad shapes are invalid", () => {
    expect(err(doc({ fields: Array.from({ length: 13 }, (_, i) => ({ label: `f${i}`, value: "x" })) }))).toContain("at most 12 fields");
    expect(err(doc({ sections: [1, 2, 3, 4].map((i) => ({ title: `s${i}`, rows: [] })) }))).toContain("at most 3 sections");
    expect(err(doc({ sections: [{ title: "C", comments: Array.from({ length: 31 }, () => ({ author: "a", time: "2026-01-01T00:00:00Z", body: "b" })) }] }))).toContain("at most 30 comments");
    expect(err(doc({ sections: [{ title: "Both", rows: [], comments: [] }] }))).toContain("exactly one of rows, comments or attachments");
    expect(err(doc({ actions: ["nope"] }))).toContain("isn't a declared command");
    expect(err(doc({ fields: [1, 2, 3, 4, 5].map((i) => ({ label: `f${i}`, value: "x", pin: true })) }))).toContain("at most 4 pinned");
  });
  test("cuts, drops, keeps text", () => {
    const r = normalizeDetail(doc({ url: "https://evil.test/x", body: "x".repeat(70 * 1024), title: "<script>alert(1)</script>", fields: [{ label: "Due", kind: "time", value: "tomorrow" }, { label: "Created", kind: "time", value: "2026-12-01T10:00:00Z", pin: true }] }), ctx);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.url).toBeUndefined();
    expect(r.value.body!.length).toBeLessThan(66 * 1024);
    expect(r.value.body!.endsWith("*The rest is in Linear.*")).toBe(true);
    expect(r.value.title).toBe("<script>alert(1)</script>");
    expect(r.value.fields[0]!.kind).toBe("text");
    expect(r.value.fields[1]!.kind).toBe("time");
    expect(r.value.fields[1]!.pin).toBe(true);
  });
  test("a message replaces the content", () => {
    const r = normalizeDetail(doc({ body: "b", fields: [{ label: "x", value: "y" }], message: { title: "ENG-101 wasn't found" } }), ctx);
    expect(r.ok && r.value.message?.title === "ENG-101 wasn't found" && r.value.fields.length === 0 && r.value.body === undefined).toBe(true);
  });
});

describe("ticket tabs and saved records (§16)", () => {
  test("open right of the shown one; the 9th closes the least recently shown other tab", () => {
    let t = NO_TABS;
    for (let i = 1; i <= 8; i++) t = openTab(t, { row: `R${i}`, title: `t${i}` });
    expect(t.tabs.map((x) => x.row)).toEqual(["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"]);
    t = openTab(t, { row: "R1", title: "t1" });
    t = openTab(t, { row: "R9", title: "t9" });
    expect(t.tabs.length).toBe(8);
    expect(t.tabs.map((x) => x.row)).not.toContain("R2");
    expect(t.tabs[1]!.row).toBe("R9");
    expect(t.shown).toBe("R9");
  });
  test("closing the shown tab shows its right neighbour, else the left one", () => {
    let t = NO_TABS;
    for (const r of ["A", "B", "C"]) t = openTab(t, { row: r, title: r });
    t = { ...t, shown: "B" };
    expect(closeTabs(t, ["B"]).shown).toBe("C");
    expect(closeTabs({ ...t, shown: "C" }, ["C"]).shown).toBe("B");
    expect(closeTabs(t, ["A", "B", "C"]).shown).toBeUndefined();
  });
  test("saved tabs keep headers only; read back checked", () => {
    const t = openTab(NO_TABS, { row: "ENG-1", title: "x", kicker: "ENG-1", url: "https://linear.app/x", icon: "issues", tone: "warning", body: "secret" } as never);
    expect(JSON.stringify(savedTabs(t))).not.toContain("secret");
    const back = readTabs({ tabs: [{ row: "ENG-1", title: "x", url: "https://evil.test/x", icon: "nope" }, { row: "ENG-1", title: "dup" }, 5], shown: "zzz" }, ["linear.app"]);
    expect(back.tabs).toEqual([{ row: "ENG-1", title: "x" }]);
    expect(back.shown).toBe("ENG-1");
  });
  test("putCapped: moved last, oldest dropped, undefined deletes", () => {
    let r: Record<string, number> = {};
    for (let i = 0; i < 52; i++) r = putCapped(r, `p${i}`, i, 50);
    expect(Object.keys(r).length).toBe(50);
    expect("p0" in r || "p1" in r).toBe(false);
    r = putCapped(r, "p2", 99, 50);
    expect(Object.keys(r).at(-1)).toBe("p2");
    expect("p5" in putCapped(r, "p5", undefined, 50)).toBe(false);
  });
  test("viewDelay: one applied update per 250 ms", () => {
    expect(viewDelay(0, 1000)).toBe(0);
    expect(viewDelay(1000, 1100)).toBe(150);
  });
});

describe("plugin-mode markdown (F4.12)", () => {
  const html = renderPluginMarkdown("![x](https://evil.test/p.png) [a](https://linear.app/x) [b](https://other.test) [c](javascript:alert(1)) <b>raw</b> ![y](https://linear.app/i.png) [d](http://intranet.local/wiki) [e](mailto:dana@acme.test) [f](https://u:p@other.test/) [g](file:///etc/passwd)", ["linear.app"]);
  test("a picture loads only where the app gives it an address (the plugin's sites), as a button that previews it", () => {
    const media = (u: string) => (u.startsWith("https://linear.app/") ? `/api/plugins/media?url=${encodeURIComponent(u)}` : undefined);
    const out = renderPluginMarkdown("![shot](https://linear.app/i.png) ![x](https://evil.test/p.png)", ["linear.app"], media);
    expect(out).toContain('<button type="button" class="rae-pmd__pic" data-plugin-media="https://linear.app/i.png" data-name="shot"');
    expect(out).toContain('<img src="/api/plugins/media?url=https%3A%2F%2Flinear.app%2Fi.png" alt="shot" loading="lazy"');
    expect(out).not.toContain('src="https://evil.test');
    expect(out).toContain("Image: x");
  });
  test("images never load", () => {
    expect(html).not.toContain("<img");
    expect(html).toContain("Image: x");
    expect(html).toContain('<a class="rae-pmd__img" href="https://linear.app/i.png"');
  });
  test("every http(s) link opens (Bart: ticket text is trusted); other schemes and user names stay text + URL", () => {
    expect(html).toContain('<a href="https://linear.app/x" data-plugin-link=""');
    expect(html).toContain('<a href="https://other.test/" data-plugin-link=""');
    expect(html).toContain('<a href="http://intranet.local/wiki" data-plugin-link=""');
    expect(html).toContain('<a class="rae-pmd__img" href="https://evil.test/p.png"');
    expect(html).not.toContain('href="mailto:');
    expect(html).not.toContain('href="https://u:p@');
    expect(html).not.toContain('href="file:');
    expect(html).toContain('<span class="rae-pmd__url">mailto:dana@acme.test</span>');
    expect(html).not.toContain("javascript:alert(1)\"");
    expect(html).toContain("&lt;b&gt;raw&lt;/b&gt;");
  });
});

describe("consent covers hosts, links and secret bindings (A1, A2)", () => {
  const manifest = { id: "linear", name: "Linear", version: "1", apiVersion: 2, main: "main.js", permissions: ["network", "secrets"], network: { hosts: ["api.linear.app"] }, links: ["linear.app"], secrets: [{ id: "api-key", label: "k", hosts: ["api.linear.app"], header: "Authorization" }] };
  const info = (m: unknown) => ({ id: "linear", errors: [], warnings: [], integrity: "i1", hasCode: true, files: [], manifest: m }) as unknown as PluginInfo;
  test("a new host or a changed secret header needs review", () => {
    const hosts = consentHosts(manifest as never);
    expect(hosts).toEqual(["net:api.linear.app", "link:linear.app", "secret:api-key:api.linear.app:Authorization:{secret}"]);
    const consent = { on: true, integrity: "i1", permissions: ["network", "secrets"] as never, hosts };
    expect(pluginState(info(manifest), consent).state).toBe("run");
    expect(pluginState(info({ ...manifest, network: { hosts: ["api.linear.app", "evil.test"] } }), consent).state).toBe("needs-review");
    expect(pluginState(info({ ...manifest, secrets: [{ ...manifest.secrets[0], header: "X-Key" }] }), consent).state).toBe("needs-review");
  });
});

describe("@mentions in plugin-mode markdown (Bart 2026-12-16)", () => {
  const md = "[@Bart K](mention:you) ask [@Dana \\*Kim](mention:acc-dana) and [@Eve](mention:557058:f5-81.x_y), not [x](mention:<b>) or [y](mention:a b) `[@z](mention:you)`";
  const out = renderPluginMarkdown(md, []);
  test("a mention is a focusable highlighted name with a menu, never a link; you are marked", () => {
    expect(out).toContain('<span class="rae-pmd__mention" data-mention="" data-you="" tabindex="0" data-menu="" title="Mentions you">@Bart K</span>');
    expect(out).toContain('<span class="rae-pmd__mention" data-mention="" tabindex="0" data-menu="">@Dana *Kim</span>');
    expect(out).toContain('<span class="rae-pmd__mention" data-mention="" tabindex="0" data-menu="">@Eve</span>');
    expect(out).not.toContain('href="mention:');
  });
  test("an id with other characters is no mention (text and its address, as any other non-web link)", () => {
    expect(out.match(/rae-pmd__mention/g)?.length).toBe(3);
    expect(out).toContain('<span class="rae-pmd__url">mention:%3Cb%3E</span>');
  });
  test("mentionsOfYou counts mentions of you only, never inside code", () => {
    expect(mentionsOfYou(md)).toBe(1);
    expect(mentionsOfYou("[@a](mention:you)\n\n> [@a](mention:you)\n\n```\n[@a](mention:you)\n```")).toBe(2);
    expect(mentionsOfYou("")).toBe(0);
  });
});
