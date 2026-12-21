# Changelog

What changed in React App Explorer, newest first. The app shows these entries in What's new after it
updates. Every PR bumps the app version (packages/desktop/package.json) and adds its entry here:

```
## 0.1.61
- New: Title in the user's words (#123)
  One to three lines of detail, optional.
```

`New:`, `Better:` and `Fixed:` are optional tags; `(#123)` names the PR.

## 0.1.64
- Better: Edit props is easy to find: right-click a component in the Live preview, or anywhere else while it's on the page
  Details shows an Edit props… button for a component on screen, and a row to turn on Debug when it's off.
  Server components say their props are read only instead of showing nothing.
- New: While the debugger is paused, hovering a name in Code shows its value above its type

## 0.1.60
- New: What's new after the app updates, and What changed after syncing with master (#121)
  A welcome dialog lists this changelog's entries since your last version. After a pull, merge or rebase brings in commits from the target branch, What changed lists them, each with Show on diagram. Both can be turned off in Settings › Updates. Help › What's New opens it again.

## 0.1.59
- New: A native macOS menu bar (#122)
  App, File, Edit, View, Go, Run, Window and Help menus with the app's own shortcuts.

## 0.1.58
- New: Run node --test and Playwright tests from the Tests panel (#120)
  Playwright entries run from their row and menus with a Browsers picker. A missing browser shows the exact install command to copy. Debug for bun stays off and says why.

## 0.1.57
- New: Tests watch mode: linked tests run again when you save (#119)
  Turn it on with the eye in the test bar or Tests: Toggle watch. Runs you start go first; watch pauses while you debug.

## 0.1.56
- Better: The old side-by-side views are gone: everything opens per file (#118)
  Your saved layout moves to the new model the first time you open a project.

## 0.1.55
- New: Diagram and Live preview open as panels on the right (#117)
  Keep the diagram or the running app next to any file, or split a third panel.

## 0.1.54
- New: Each file has its own Code, Render tree and Call tree (#116)
  Switch a file's view from its tab.

## 0.1.53
- Better: Editor groups keep their own file views and right panels (#115)

## 0.1.52
- New: Attach images and files to a message for Claude
  Drop them on the Claude panel, paste them, or pick them with the paperclip.

## 0.1.51
- Better: Richer syntax colours in the code editor
  Functions, properties, numbers, operators, parameters and constants have their own theme colours.

## 0.1.50
- Better: Removed elements sit where they were in All changes
  In the Render tree and Call tree they show at their old place, not at the end.

## 0.1.49
- Better: The Call tree shows API calls behind service classes and fetch helpers
