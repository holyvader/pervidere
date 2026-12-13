// Word Count: runs in the app's plugin sandbox (a worker), reaching the editor through `rae`.
const words = (text) => (text ? (text.match(/\S+/g) || []).length : 0);

rae.commands.register("count-words", async () => {
  const active = await rae.editor.getActive();
  if (!active) return rae.ui.notify("No file is open");
  await rae.ui.notify(`${words(await rae.editor.getText())} words in ${active.file}`);
});

rae.commands.register("uppercase", async () => {
  const active = await rae.editor.getActive();
  if (!active) return;
  await rae.editor.replaceSelection(active.selection.text.toUpperCase()).catch(() => {});
});

async function refresh() {
  const active = await rae.editor.getActive();
  await rae.statusBar.set("words", active ? `${words(await rae.editor.getText())} words` : null);
}
rae.editor.onDidChange(refresh);
refresh();
