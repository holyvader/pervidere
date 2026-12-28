import { expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import { autoSaver, saveBuffer, useCodeEditor } from "../src/lib/codeEditor.ts";
import { checkServer, hideServerNotice, useServerLink } from "../src/lib/serverLink.ts";
import { useExplorer } from "../src/store.ts";

test("IDE-49 a file saved while the server doesn't answer is saved once it does, and the notice can be hidden until then", async () => {
  const before = { fetch: globalThis.fetch, save: autoSaver.save, editor: useCodeEditor.getState(), snapshot: useExplorer.getState().snapshot, watchFiles: useExplorer.getState().watchFiles };
  let up = false;
  const saved: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!up) throw new TypeError("Failed to fetch");
    if (url === "/api/code/save") saved.push((JSON.parse(init!.body as string) as { text: string }).text);
    return Response.json({ saved: true });
  }) as typeof fetch;
  let text = "one";
  autoSaver.save = (file) => saveBuffer(file, text, "zero");
  try {
    useExplorer.setState({ snapshot: { rootDir: "/down", nodes: {}, edges: [] } as unknown as Snapshot, watchFiles: true });
    useCodeEditor.setState({ root: "/down", dirty: { "a.ts": true } });
    expect(await saveBuffer("a.ts", text, "zero")).toBe(false);
    expect(await checkServer()).toBe(false);
    hideServerNotice();
    await checkServer();
    expect(useServerLink.getState()).toMatchObject({ down: true, hidden: true });
    // typed on meanwhile: the newest text is the one that's saved
    text = "two";
    up = true;
    expect(await checkServer()).toBe(true);
    await Bun.sleep(20);
    expect(saved).toEqual(["two"]);
    expect(useServerLink.getState()).toMatchObject({ down: false, hidden: false });
    await checkServer();
    await Bun.sleep(20);
    expect(saved).toHaveLength(1);
  } finally {
    globalThis.fetch = before.fetch;
    autoSaver.save = before.save;
    useCodeEditor.setState(before.editor, true);
    useExplorer.setState({ snapshot: before.snapshot, watchFiles: before.watchFiles });
  }
});
