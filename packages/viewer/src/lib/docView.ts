import { useExplorer } from "../store.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { isMarkdownFile, isSvgFile } from "./codeFiles.ts";
import { setMarkdownMode } from "./markdownPreview.ts";
import type { FileView } from "./viewModel.ts";

/** ⌘1 – ⌘3 and the View commands: the focused group's view, back in the editor. Code is a Markdown or SVG file's source, out of Read. */
export function pickFileView(view: FileView) {
  useExplorer.getState().setArea("editor");
  useExplorer.getState().setFileView(view);
  const file = useCodeEditor.getState().active;
  if (view === "code" && file && (isMarkdownFile(file) || isSvgFile(file))) setMarkdownMode(file, "code");
}
