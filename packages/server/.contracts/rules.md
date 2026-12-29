# Server
tags: architecture

The app's local server: it answers with what the scanner reads, and serves the built page as files.

## Rules
SRV-R1 the server doesn't know what the page is made of
  never imports: react, electron, packages/viewer, packages/design-system
SRV-R2 reading a project never runs on the thread that answers the window, so saving, opening a file and the terminal don't wait for it
  never imports: packages/scanner/src/scan.ts, packages/scanner/src/job.ts, packages/scanner/src/refresh.ts, packages/scanner/src/diffScan.ts
