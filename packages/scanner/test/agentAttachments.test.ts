import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AgentEvent, parseAgentRequest, runAgent } from "../src/agent.ts";
import { ATTACH_FILE_MAX, ATTACH_MAX, attachmentFile, attachmentNote, IMAGE_INLINE_MAX, inlineKind, parseAttachments, promptParts, promptWith, safeName, saveAttachments, sweepAttachments } from "../src/agentAttachments.ts";
import { findClaude } from "../src/assistantRun.ts";

let dir: string;
let store: string;
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-attach-")));
  store = join(dir, "store");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  findClaude(true);
});

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ID3 = "33333333-3333-4333-8333-333333333333";
const b64 = (s: string | Uint8Array) => Buffer.from(s).toString("base64");
const PNG = b64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]));

describe("parseAttachments", () => {
  test("takes a list of id / name / type / base64 data", () => {
    const r = parseAttachments([{ id: ID1, name: "shot.png", type: "image/png", data: PNG }]);
    expect(r).toEqual([{ id: ID1, name: "shot.png", type: "image/png", data: PNG }]);
  });
  test("refuses what isn't one", () => {
    expect(parseAttachments("x")).toHaveProperty("error");
    expect(parseAttachments([{ id: "nope", name: "a", data: "" }])).toHaveProperty("error");
    expect(parseAttachments([{ id: ID1, name: "", data: "" }])).toHaveProperty("error");
    expect(parseAttachments([{ id: ID1, name: "a", type: "not a type", data: "" }])).toHaveProperty("error");
    expect(parseAttachments([{ id: ID1, name: "a", data: "@@@@" }])).toHaveProperty("error");
    expect(parseAttachments([{ id: ID1, name: "a", data: "abc" }])).toHaveProperty("error");
    // the same id twice
    expect(parseAttachments([{ id: ID1, name: "a", data: "" }, { id: ID1, name: "b", data: "" }])).toHaveProperty("error");
  });
  test("limits: count, one file, all together (413)", () => {
    const many = Array.from({ length: ATTACH_MAX + 1 }, (_, i) => ({ id: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`, name: "a", data: "" }));
    expect(parseAttachments(many)).toHaveProperty("error");
    const big = "A".repeat(Math.ceil(((ATTACH_FILE_MAX + 4) * 4) / 3 / 4) * 4);
    expect(parseAttachments([{ id: ID1, name: "big.bin", data: big }])).toMatchObject({ status: 413 });
    const half = "A".repeat(Math.floor((16 * 1024 * 1024 * 4) / 3 / 4) * 4);
    expect(parseAttachments([{ id: ID1, name: "a", data: half }, { id: ID2, name: "b", data: half }])).toMatchObject({ status: 413 });
  });
  test("parseAgentRequest carries them, and refuses bad ones", () => {
    const ok = parseAgentRequest({ path: "/p", prompt: "look", attachments: [{ id: ID1, name: "a.png", type: "image/png", data: PNG }] });
    expect(ok).toMatchObject({ attachments: [{ id: ID1 }] });
    expect(parseAgentRequest({ path: "/p", prompt: "look", attachments: [{ id: "x" }] })).toHaveProperty("error");
    expect(parseAgentRequest({ path: "/p", prompt: "look", attachments: [] })).not.toHaveProperty("attachments");
  });
});

describe("saving", () => {
  test("safe names: no folders, no control characters, no leading dot", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("C:\\x\\shot.png")).toBe("shot.png");
    expect(safeName(".env")).toBe("env");
    expect(safeName("a\u0000b?.txt")).toBe("a_b_.txt");
    expect(safeName("")).toBe("file");
    expect(safeName(`${"x".repeat(300)}.png`)).toHaveLength(120);
    expect(safeName(`${"x".repeat(300)}.png`).endsWith(".png")).toBe(true);
  });
  test("each in its own folder; images and PDFs marked inline; shown again by id", () => {
    const saved = saveAttachments(store, [
      { id: ID1, name: "shot.png", type: "image/png", data: PNG },
      { id: ID2, name: "spec.pdf", type: "application/pdf", data: b64("%PDF-1.4") },
      { id: ID3, name: "clip.mov", type: "video/quicktime", data: b64("moov") },
    ]);
    expect(saved.map((s) => s.inline)).toEqual(["image", "document", undefined]);
    expect(readFileSync(saved[2]!.path, "utf8")).toBe("moov");
    expect(dirname(saved[0]!.path)).toBe(join(realpathSync(store), ID1));
    expect(attachmentFile(store, ID1)).toMatchObject({ name: "shot.png", type: "image/png", size: 8 });
    expect(attachmentFile(store, ID3)?.type).toBe("video/quicktime");
    expect(attachmentFile(store, "../x")).toBeUndefined();
    expect(attachmentFile(store, "44444444-4444-4444-8444-444444444444")).toBeUndefined();
  });
  test("an image too big to go inline is only saved", () => {
    expect(inlineKind("image/png", IMAGE_INLINE_MAX)).toBe("image");
    expect(inlineKind("image/png", IMAGE_INLINE_MAX + 1)).toBeUndefined();
    expect(inlineKind("image/svg+xml", 10)).toBeUndefined();
    expect(inlineKind("image/heic", 10)).toBeUndefined();
  });
  test("old ones are swept", () => {
    const old = join(store, "55555555-5555-4555-8555-555555555555");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "a.txt"), "x");
    const then = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    utimesSync(old, then, then);
    sweepAttachments(store);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(store, ID1))).toBe(true);
  });
});

describe("the prompt", () => {
  test("text only: the note lists the saved paths", () => {
    const saved = [{ id: ID3, name: "clip.mov", type: "video/quicktime", size: 2048, path: "/data/clip.mov" }];
    expect(attachmentNote(saved)).toContain("- clip.mov (video/quicktime, 2 KB): /data/clip.mov");
    expect(promptWith("look", [{ id: ID3, name: "clip.mov", type: "video/quicktime", data: "" }], saved)).toBe(`look${attachmentNote(saved)}`);
  });
  test("images and PDFs: one user message, blocks before the text", async () => {
    const list = [
      { id: ID1, name: "shot.png", type: "image/png", data: PNG },
      { id: ID2, name: "spec.pdf", type: "application/pdf", data: b64("%PDF") },
    ];
    const saved = [
      { id: ID1, name: "shot.png", type: "image/png", size: 8, path: "/d/shot.png", inline: "image" as const },
      { id: ID2, name: "spec.pdf", type: "application/pdf", size: 4, path: "/d/spec.pdf", inline: "document" as const },
    ];
    const p = promptWith("what's wrong here?", list, saved);
    expect(typeof p).not.toBe("string");
    const msgs: unknown[] = [];
    for await (const m of p as AsyncIterable<unknown>) msgs.push(m);
    expect(msgs).toHaveLength(1);
    const content = (msgs[0] as { message: { content: { type: string; source?: { media_type: string; data: string } }[] } }).message.content;
    expect(content.map((b) => b.type)).toEqual(["image", "document", "text"]);
    expect(content[0]!.source).toMatchObject({ media_type: "image/png", data: PNG });
    expect(await promptParts(promptWith("q", list, saved))).toMatchObject({ images: 1, documents: 1 });
    const pathOnly = await promptParts(promptWith("q", list, saved, false));
    expect(pathOnly).toMatchObject({ images: 1, documents: 0 });
    expect(pathOnly.text).toContain("/d/spec.pdf");
    expect(pathOnly.text).not.toContain("included above");
  });
});

describe("a turn with attachments (fake agent)", () => {
  test("saved, listed under the prompt, images inline, their folders added", async () => {
    process.env.PERVIDERE_FAKE_AGENT = "1";
    const events: AgentEvent[] = [];
    const project = join(dir, "project");
    mkdirSync(project, { recursive: true });
    await runAgent(
      { path: project, prompt: "fix this [[echo]]", attachments: [{ id: "66666666-6666-4666-8666-666666666666", name: "bug.png", type: "image/png", data: PNG }, { id: "77777777-7777-4777-8777-777777777777", name: "notes.txt", type: "text/plain", data: b64("hi") }] },
      (e) => events.push(e),
      { watch: false, attachmentsDir: store },
    );
    const texts = events.flatMap((e) => (e.type === "text" ? [e.text] : []));
    expect(texts).toContain("fake-attachments images=1 documents=0 dirs=2");
    const echo = texts.find((t) => t.startsWith("fake-prompt "))!;
    expect(echo).toContain("bug.png (image/png, 8 B, shown above)");
    expect(echo).toContain(join(realpathSync(store), "77777777-7777-4777-8777-777777777777", "notes.txt"));
    expect(readFileSync(join(store, "77777777-7777-4777-8777-777777777777", "notes.txt"), "utf8")).toBe("hi");
  });
});
