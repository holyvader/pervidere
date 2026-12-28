# Server
tags: architecture

The app's local server: it answers with what the scanner reads, and serves the built page as files.

## Rules
SRV-R1 the server doesn't know what the page is made of
  never imports: react, electron, packages/viewer, packages/design-system
