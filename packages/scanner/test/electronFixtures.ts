/** An Electron app: golden snapshot, electron.test.ts and the viewer's served test. */
export const ELECTRON_FILES: Record<string, string> = {
  "package.json": `{ "name": "notes", "devDependencies": { "electron": "39" }, "dependencies": { "react": "19", "@prisma/client": "6" } }`,
  "prisma/schema.prisma": `model Note {\n  id Int @id\n  text String\n}\n`,
  "src/channels.ts": `export const CHANNELS = { save: "notes:save", saved: "notes:saved" } as const;\n`,
  "src/main/index.ts": `import { app, BrowserWindow, ipcMain } from "electron";
import { CHANNELS } from "../channels";
import { listNotes, prisma } from "./notes";
import { WindowState } from "./state";
const state = new WindowState();
let win: BrowserWindow | undefined;
app.whenReady().then(() => {
  ipcMain.handle("notes:list", listNotes);
  ipcMain.handle(CHANNELS.save, async (_event, text: string) => {
    await prisma.note.create({ data: { text } });
    win?.webContents.send(CHANNELS.saved, text);
  });
  ipcMain.on("window:move", (event) => {
    state.moved();
    event.sender.send("window:moved");
  });
});
`,
  "src/main/notes.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\nexport const listNotes = () => prisma.note.findMany({ select: { text: true } });\n`,
  "src/main/state.ts": `export class WindowState {\n  moved() { return 1; }\n  other() { return 2; }\n}\n`,
  "src/preload/files.ts": `import { ipcRenderer } from "electron";\nexport const files = {\n  open: () => ipcRenderer.invoke("notes:list"),\n};\n`,
  "src/preload/index.ts": `import { contextBridge, ipcRenderer } from "electron";
import { CHANNELS } from "../channels";
import { files } from "./files";
const api = {
  list: () => ipcRenderer.invoke("notes:list"),
  notes: {
    save: (text: string) => ipcRenderer.invoke(CHANNELS.save, text),
  },
  files,
  send: (channel: string, ...args: unknown[]) => ipcRenderer.send(channel, ...args),
  onSaved(cb: (t: string) => void) {
    ipcRenderer.on(CHANNELS.saved, (_e, t) => cb(t));
  },
};
contextBridge.exposeInMainWorld("api", api);
`,
  "src/renderer/Notes.tsx": `import { useEffect } from "react";
export function Notes() {
  useEffect(() => {
    window.api.list();
    window.api?.onSaved(() => {});
  }, []);
  return (
    <>
      <button onClick={() => window.api.notes.save("x")}>Save</button>
      <button onClick={() => window.api.files.open()}>Open</button>
      <button onClick={() => window.api.send("window:move")}>Move</button>
    </>
  );
}
`,
};
