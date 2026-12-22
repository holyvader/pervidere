// Word Count: runs in the app's plugin sandbox (a worker), reaching the editor through `pervidere`.
const words = (text) => (text ? (text.match(/\S+/g) || []).length : 0);

pervidere.commands.register("count-words", async () => {
  const active = await pervidere.editor.getActive();
  if (!active) return pervidere.ui.notify("No file is open");
  await pervidere.ui.notify(`${words(await pervidere.editor.getText())} words in ${active.file}`);
});

pervidere.commands.register("uppercase", async () => {
  const active = await pervidere.editor.getActive();
  if (!active) return;
  await pervidere.editor.replaceSelection(active.selection.text.toUpperCase()).catch(() => {});
});

async function refresh() {
  const active = await pervidere.editor.getActive();
  await pervidere.statusBar.set("words", active ? `${words(await pervidere.editor.getText())} words` : null);
}
pervidere.editor.onDidChange(refresh);
refresh();
