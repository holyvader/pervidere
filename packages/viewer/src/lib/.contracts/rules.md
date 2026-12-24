# Viewer logic

State, commands and everything the components share.

## Rules
LIB-R1 logic doesn't know about components; the ones it still imports are listed as known, and the list only gets shorter
  never imports: packages/viewer/src/components
  known: packages/viewer/src/lib/blameGutter.ts -> packages/viewer/src/components/blame/blameMenus.tsx
  known: packages/viewer/src/lib/blameGutter.ts -> packages/viewer/src/components/menus/menuHost.ts
  known: packages/viewer/src/lib/codeEditorSession.ts -> packages/viewer/src/components/debug/valueTreeDom.ts
  known: packages/viewer/src/lib/commands.ts -> packages/viewer/src/components/picker/addElementsMenu.tsx
  known: packages/viewer/src/lib/commands.ts -> packages/viewer/src/components/debug/editProps.tsx
  known: packages/viewer/src/lib/commands.ts -> packages/viewer/src/components/coverage/runName.ts
  known: packages/viewer/src/lib/coverageGutter.ts -> packages/viewer/src/components/menus/menuHost.ts
  known: packages/viewer/src/lib/coverageGutter.ts -> packages/viewer/src/components/coverage/coverageMenus.tsx
  known: packages/viewer/src/lib/coverageView.ts -> packages/viewer/src/components/coverage/coverageMenus.tsx
  known: packages/viewer/src/lib/findPanel.ts -> packages/viewer/src/components/menus/menuHost.ts
  known: packages/viewer/src/lib/selectionHistory.ts -> packages/viewer/src/components/views/stackTransition.ts
  known: packages/viewer/src/lib/showEndpoints.ts -> packages/viewer/src/components/views/follow.ts
  known: packages/viewer/src/lib/testGutter.ts -> packages/viewer/src/components/menus/menuHost.ts
  known: packages/viewer/src/lib/testGutter.ts -> packages/viewer/src/components/tests/testsMenu.tsx
