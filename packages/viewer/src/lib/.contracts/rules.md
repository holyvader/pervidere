# Viewer logic
tags: architecture

State, commands and everything the components share.

## Rules
LIB-R1 logic doesn't know about components; what they draw in the editor comes through codeUi.ts
  never imports: packages/viewer/src/components
