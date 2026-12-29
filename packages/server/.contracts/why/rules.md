# Why: Server

## SRV-R2 reading a project never runs on the thread that answers the window, so saving, opening a file and the terminal don't wait for it
Bart (2026-12-29): loading a TypeScript project feels like it blocks the main thread. It did: linking the graph and writing the cache and the snapshot kept the server silent for 2 to 4 s on 2,752 files. The scanner's `apart` runs the read on its own thread; only the list of snapshots is changed on the server's, because deleting one changes it there too
