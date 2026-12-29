import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { attachmentMenu, fileTitle } from "../src/components/agent/attachmentMenu.tsx";
import { conversationText } from "../src/components/agent/conversationMenu.tsx";
import { useThreads } from "../src/lib/threads.ts";
import { threadHooks, useAgent } from "../src/lib/agent.ts";
import { ATTACH_FILE_MAX, ATTACH_MAX, ATTACH_TOTAL_MAX, type AgentFile, attachmentsPayload, attachmentUrl, fileKind, fileUrl, fitAttachments, fitEdge, keptFile, seenInline, sizeText } from "../src/lib/agentFiles.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const file = (over: Partial<AgentFile> = {}): AgentFile => ({ id: "11111111-1111-4111-8111-111111111111", name: "shot.png", type: "image/png", size: 2048, kind: "image", thumb: "data:image/webp;base64,AA", data: "AAAA", ...over });

describe("fileKind", () => {
  test("by MIME type, else by name", () => {
    expect(fileKind("image/png", "x")).toBe("image");
    expect(fileKind("application/pdf", "x")).toBe("pdf");
    expect(fileKind("", "spec.PDF")).toBe("pdf");
    expect(fileKind("video/quicktime", "x")).toBe("video");
    expect(fileKind("audio/mpeg", "x")).toBe("audio");
    expect(fileKind("", "notes.md")).toBe("text");
    expect(fileKind("application/json", "x")).toBe("text");
    expect(fileKind("", "Button.tsx")).toBe("text");
    expect(fileKind("", "photo.heic")).toBe("image");
    expect(fileKind("", "clip.mkv")).toBe("video");
    expect(fileKind("application/zip", "a.zip")).toBe("file");
  });
  test("what Claude sees inline", () => {
    expect(seenInline({ type: "image/webp" })).toBe(true);
    expect(seenInline({ type: "application/pdf" })).toBe(true);
    expect(seenInline({ type: "image/svg+xml" })).toBe(false);
    expect(seenInline({ type: "video/mp4" })).toBe(false);
  });
});

describe("limits", () => {
  test("count, one file's size, all together, in that order, each with its reason", () => {
    const have = Array.from({ length: ATTACH_MAX - 1 }, () => ({ size: 1 }));
    const r = fitAttachments(have, [
      { name: "a", size: 10 },
      { name: "b", size: 10 },
    ]);
    expect(r.take.map((f) => f.name)).toEqual(["a"]);
    expect(r.refused).toEqual([`b: at most ${ATTACH_MAX} files with one message`]);
    expect(fitAttachments([], [{ name: "huge", size: ATTACH_FILE_MAX + 1 }]).refused[0]).toContain("larger than 20 MB");
    const together = fitAttachments([{ size: ATTACH_TOTAL_MAX - 5 }], [{ name: "c", size: 10 }]);
    expect(together.take).toEqual([]);
    expect(together.refused[0]).toContain("over 30 MB together");
  });
  test("fitEdge scales down to the longest edge, never up", () => {
    expect(fitEdge(4000, 3000, 2000)).toEqual([2000, 1500]);
    expect(fitEdge(1000, 3000, 2000)).toEqual([667, 2000]);
    expect(fitEdge(300, 200, 2000)).toEqual([300, 200]);
  });
  test("sizes read as people say them", () => {
    expect(sizeText(512)).toBe("512 B");
    expect(sizeText(2048)).toBe("2 KB");
    expect(sizeText(3.5 * 1024 * 1024)).toBe("3.5 MB");
  });
});

describe("sending and keeping", () => {
  test("the payload holds only files with their bytes; the history keeps none", () => {
    expect(attachmentsPayload([file(), file({ id: "x", data: undefined })])).toEqual([{ id: file().id, name: "shot.png", type: "image/png", data: "AAAA" }]);
    expect(keptFile(file())).not.toHaveProperty("data");
    expect(keptFile(file()).thumb).toBe(file().thumb);
  });
  test("a sent file is shown from the server's copy", () => {
    expect(fileUrl(keptFile(file({ id: "abc" })))).toBe(attachmentUrl("abc"));
    expect(attachmentUrl("a b")).toBe("/api/agent/attachment?id=a%20b");
  });
  test("the tooltip says how Claude gets it", () => {
    expect(fileTitle(file())).toContain("Claude sees it");
    expect(fileTitle(file({ kind: "video", type: "video/mp4", name: "clip.mp4" }))).toContain("Claude gets its path");
    expect(fileTitle(file({ scaled: [4032, 3024] }))).toContain("scaled down from 4032 × 3024");
  });
  test("Copy conversation names the attachments", () => {
    expect(conversationText([{ kind: "user", text: "why?", files: [keptFile(file())] }])).toBe("**You:** why? (attached: shot.png)");
    expect(conversationText([{ kind: "user", text: "", files: [keptFile(file())] }])).toBe("**You:** (attached: shot.png)");
  });
});

describe("the attachment menu", () => {
  test("composer chip: Preview · Copy image / Copy name / Save a copy · Don't attach", () => {
    let removed = false;
    const es = attachmentMenu(file(), { onRemove: () => (removed = true) });
    expect(labels(es)).toEqual(["Preview", "|", "Copy image", "Copy name", "Save a copy…", "|", "Don't attach"]);
    const rm = es.find((e) => e.type === "item" && e.value === "remove") as Extract<MenuEntry, { type: "item" }>;
    rm.onSelect?.();
    expect(removed).toBe(true);
  });
  test("a sent file has no Don't attach; a non-image no Copy image; the preview no Preview", () => {
    expect(labels(attachmentMenu(file({ kind: "pdf", type: "application/pdf", name: "a.pdf" })))).toEqual(["Preview", "|", "Copy name", "Save a copy…"]);
    expect(labels(attachmentMenu(file(), { inPreview: true }))).toEqual(["Copy image", "Copy name", "Save a copy…"]);
  });
});

describe("the queue keeps a message's files", () => {
  test("enqueue with files; Edit puts them back in the composer, Remove doesn't", () => {
    const key = threadHooks.key;
    const { shown } = useThreads.getState();
    useThreads.setState({ shown: { root: "/p", thread: "main" } });
    threadHooks.key = () => ({ root: "/p", thread: "main" });
    try {
      useAgent.setState({ queue: undefined, files: [] });
      useAgent.getState().enqueue("", [file()]);
      const q = useAgent.getState().queue!;
      expect(q).toHaveLength(1);
      expect(q[0]!.files?.[0]?.name).toBe("shot.png");
      useAgent.getState().unqueue(q[0]!.id);
      expect(useAgent.getState().files).toEqual([]);
      useAgent.getState().enqueue("look", [file()]);
      useAgent.getState().unqueue(useAgent.getState().queue![0]!.id, true);
      expect(useAgent.getState().files.map((f) => f.name)).toEqual(["shot.png"]);
    } finally {
      threadHooks.key = key;
      useThreads.setState({ shown });
      useAgent.setState({ queue: undefined, files: [] });
    }
  });
});
