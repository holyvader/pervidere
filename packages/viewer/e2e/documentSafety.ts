import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";

/** Run only in codeView's disposable project. Hold the formatter while CodeMirror reuses its view. */
export async function documentSafety(page: Page, app: string) {
  const a = "safety/a.ts", b = "safety/b.ts";
  const disk = (file: string) => readFileSync(join(app, file), "utf8");
  const open = async (file: string, word: string) => {
    await page.evaluate((file) => (window as any).__pvCode.openCode({ file, line: 1 }), file);
    await page.waitForFunction((word) => (window as any).__pvEditor?.state.doc.toString().includes(word), word);
  };
  const doc = () => page.evaluate(() => (window as any).__pvEditor.state.doc.toString() as string);
  const edit = (insert: string) => page.evaluate((insert) => {
    const v = (window as any).__pvEditor;
    v.focus();
    v.dispatch({ changes: { from: 0, insert } });
  }, insert);
  const press = (key: string) => page.keyboard.press(key);
  const button = (name: string) => page.getByRole("dialog").getByRole("button", { name, exact: true });
  const clean = () => page.waitForFunction(() => !Object.keys((window as any).__pvCodeStore.getState().dirty).length);
  await page.route("**/api/code/formatter?*safety*", (route) => route.fulfill({ json: { name: "prettier", bin: "prettier", indent: { tabs: false, width: 2 } } }));
  const format = async (during: () => Promise<void>, key = "Control+s") => {
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await page.route("**/api/code/format", async (route) => {
      started.resolve();
      await pending.promise;
      await route.fulfill({ json: { text: route.request().postDataJSON().text.replace("x=1", "x = 1") } });
    }, { times: 1 });
    const done = page.waitForResponse("**/api/code/format");
    await press(key);
    await Promise.race([started.promise, done]);
    await during();
    pending.resolve();
    await done;
  };
  const originalB = disk(b);
  await open(a, "Alpha");
  await edit("const x=1;\n");
  await format(() => open(b, "Beta"));
  await clean();
  assert.equal(disk(a), "const x = 1;\r\n// Alpha\r\n");
  assert.equal(disk(b), originalB);
  assert.equal(await doc(), originalB);
  console.log("✓ Delayed format saves A after switching to B and retains CRLF");
  await open(a, "Alpha");
  await edit("// local\n");
  const savedWhileTyping = page.waitForResponse("**/api/code/save");
  await format(() => edit("// later\n"));
  await savedWhileTyping;
  assert.ok((await doc()).startsWith("// later\n// local"));
  assert.ok(!disk(a).includes("later"));
  writeFileSync(join(app, a), "// external\r\n");
  await open(b, "Beta");
  await open(a, "local");
  await page.evaluate(() => localStorage.setItem("pervidere.formatOnSave", "false"));
  await press("Control+s");
  await button("Overwrite").waitFor();
  await page.getByRole("dialog").getByText("// external", { exact: false }).first().waitFor();
  assert.equal(disk(a), "// external\r\n");
  writeFileSync(join(app, a), "// newer\r\n");
  await button("Overwrite").click();
  await page.getByRole("dialog").getByText("// newer", { exact: false }).first().waitFor();
  assert.equal(disk(a), "// newer\r\n");
  await button("Cancel").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  console.log("✓ Concurrent typing survives and overwrite checks the reviewed disk revision");
  await page.locator('.pv-rtree__tab-open[title^="safety/a.ts"]').click({ button: "right" });
  await page.getByText("Move into a new group", { exact: true }).click();
  await page.getByLabel("Right editor group").locator(".cm-content").getByText("// later", { exact: true }).waitFor({ timeout: 8000 });
  await page.getByLabel("Right editor group").locator(".cm-content").focus();
  assert.ok((await doc()).includes("later"));
  await press("Control+z");
  assert.ok(!(await doc()).includes("later"));
  await press("Control+Shift+KeyZ");
  assert.ok((await doc()).includes("later"));
  await page.getByLabel("Right editor group").getByLabel("Close this group").click();
  await page.locator('.pv-rtree__tab-open[title^="safety/a.ts"]').click();
  await page.waitForFunction(() => (window as any).__pvEditor.state.doc.toString().includes("later"));
  assert.ok((await doc()).includes("later"));
  const close = page.getByRole("button", { name: "Close a.ts (unsaved changes)" });
  await close.click();
  await button("Cancel").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await edit("// last\n");
  await close.click();
  await button("Cancel").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const before = await doc();
  let prompted = false;
  page.once("dialog", async (dialog) => {
    prompted = dialog.type() === "beforeunload";
    await dialog.accept();
  });
  console.log("✓ Undo and redo after moving, closing a group and cancelling close twice");
  await page.reload({ timeout: 90000 });
  await page.waitForFunction(() => (window as any).__pvEditor?.state.doc.toString().includes("last"), null, { timeout: 90000 });
  assert.ok(prompted);
  assert.equal(await doc(), before);
  await close.click();
  await button("Don’t Save").click();
  await clean();
  assert.equal(disk(a), "// newer\r\n");
  console.log("✓ Group transfer, undo/redo, close confirmation and reload recovery");
  // The caret can be well outside the viewport. Restoring a tab must not reveal it.
  const long = "safety/long.ts";
  await open(long, "originalName");
  await page.evaluate(() => {
    const v = (window as any).__pvEditor;
    v.dispatch({ selection: { anchor: 18, head: 15 } });
  });
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    (window as any).__pvEditor.scrollDOM.scrollTop = 1900;
  });
  const position = () => page.evaluate(() => {
    const v = (window as any).__pvEditor;
    return { top: v.scrollDOM.scrollTop, selection: v.state.selection.toJSON() };
  });
  await page.waitForFunction(() => (window as any).__pvEditor.scrollDOM.scrollTop > 1500);
  const old = await position();
  assert.equal(await page.evaluate(() => (window as any).__pvCodeStore.getState().caret["safety/long.ts"].col), 15);
  await open(b, "Beta");
  await page.locator('.pv-rtree__tab-open[title^="safety/long.ts"]').click();
  await page.waitForFunction(() => (window as any).__pvEditor.scrollDOM.scrollTop > 1500);
  const next = await position();
  assert.deepEqual(next.selection, old.selection);
  assert.ok(Math.abs(next.top - old.top) < 30);
  console.log("✓ Reverse selection, exact caret and scroll position survive switching tabs");
  await press("Control+h");
  await page.locator(".pv-edfind").waitFor();
  for (const width of [240, 320, 400, 600]) {
    const fits = await page.evaluate(async (width) => {
      const group = document.querySelector<HTMLElement>(".pv-codev__group-pane")!;
      group.style.flex = "0 0 " + width + "px";
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const box = group.getBoundingClientRect();
      const name = group.querySelector('.pv-rtree__tab[aria-selected="true"] .pv-codev__tab-name')!.getBoundingClientRect();
      return name.width > 25 && name.right <= box.right && [...group.querySelectorAll(".pv-edfind__row")].every((r) => r.scrollWidth <= r.clientWidth + 1);
    }, width);
    assert.ok(fits, "Find and Replace and tab title fit at " + width);
  }
  await press("Escape");
  console.log("✓ Find and Replace and the active tab fit at 240, 320, 400 and 600 pixels");
}
