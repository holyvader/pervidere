# How the app looks
tags: look

The design system says what things look like; the screens only use it.

## Rules
LOOK-R1 a colour comes from the theme, never written as a value; only a web page's own white stays white
LOOK-R2 text follows the Text size setting; only the diagrams, the project's and a flow's, have fixed sizes
LOOK-R3 a transition takes one of the four durations of the design system
LOOK-R4 every scrollbar is the design system's
LOOK-R5 the one loading icon is the design system's Spinner: no other turning arc
LOOK-R6 a shape with cut corners is never rounded too
LOOK-R7 a plain button and a text field take their colours from the theme, never the library's or the browser's own grey
LOOK-R8 a view kept under another is see-through as well as hidden, so no part of it shows over the one on top
LOOK-R9 the columns left of the code (line numbers, tests, coverage, folds) keep their width while a file scrolls
LOOK-R10 the side panel is built like the left one: a title over each view and no tabs; an assistant's chats under it look like Code and Render tree, flat names with a line under the current one
LOOK-R11 a switch in the rows over an editor's file looks like the file's Code, Render tree and Call tree: flat names with a line under the current one, at the row's right end; so do the Call tree's Callees and Callers
LOOK-R12 the call tree's line numbers take one width for the whole tree, its longest number's, whatever is folded, so the arrows and the lines of the levels stay in one column
LOOK-R13 every bar over a panel or an editor has the same height, the design system's, whatever it holds; a panel with several lists has the switch between them there, flat, where its title would be
LOOK-R14 a list's search and its filters are one row under its bar, the same in every panel: a field with one Filter button in it, which names the filter that is on or counts them
LOOK-R15 Density in Settings, Comfortable at first or Compact, changes the height of bars, rows, fields and code lines; the text keeps its size
LOOK-R16 in Tests passed is green and failed is red wherever they are counted or filtered: the line under the filter, the Filter menu and the filter that is on
LOOK-R17 Search and Compare are icons in the top bar; what each opens is right under its icon, also when a key opens it
LOOK-R18 change marks have a strip of their own beside the scrollbar, in the colours of added, changed and removed; the scrollbar never covers one, and with nothing changed there is no strip
LOOK-R19 a named button has the theme's shape, in Cut the top right and bottom left corners cut, also where its own style takes the browser's away
LOOK-R20 in Changes the buttons are above the changed files, in one line: Commit, with Commit and push under its arrow, and All changes; under them one Revert, which says what it puts back; how many files changed is beside the panel's title
LOOK-R21 the Render tree and the Call tree have the same tools in the same order: Filter, then Expand all and Collapse all with their names; in a narrow editor the names go, never a tool
LOOK-R22 the Diagram and the Live preview show every tool at any width of their panel: names go first; zoom and the minimap's switch are in the diagram's bottom left corner, and the page's tools have a row of their own under its address
LOOK-R23 Details start short: what changed, props and what uses it are open, the other lists are one line that says what is in them, and an opened one stays open; Show in is one icon beside Copy, with the same menu as Show in on a right-click
LOOK-R24 the app's text has four sizes of the design system, title, heading, text and note, and a mark for a badge's letter; only the diagrams, a document and the code have sizes of their own
LOOK-R25 titles, headings and tabs are in normal letters, never all capitals
LOOK-R26 a row is one line; a thing with a state of its own that you choose between several has two, never three: its name with what needs you at the right, then its ticket, branch or file, what changed and when, with its pull request at the right; the rest is in a card that stays while the cursor is on it, and its links work
LOOK-R27 a changed file's name has its change's colour in every file tree and list, added green, changed orange, removed red and struck through, with its letter; Files too, for what isn't committed yet
LOOK-R30 a table in a panel is never wider than the panel and never scrolls sideways: when its columns don't fit, each row is stacked, its first column over the others with their names, and it goes back to columns when there is room
LOOK-R31 a result that is good is a green icon alone in Tests, Contracts and Agents & flows; what is wrong, isn't proven, runs or waits for you has one word at the right, in its colour
LOOK-R32 what can be done with the test, commit or run on screen is a row of named buttons beside its name or over its details, never at the end of them
LOOK-R33 the status bar shows only what changes or needs you: a problem, a failed test and a broken contract in words, nothing for a project that is trusted; a right-click on it picks what it shows, and the keys of the view on screen are in Help
LOOK-R34 the list of scripts and the output have the one filter row, and the script on screen has one bar: its state, name and time, its address, then what can be done with it; a port it could not have is freed there
LOOK-R35 in a conversation only what you write is in a bubble; an answer is plain text as wide as the panel, a changed file is one row, and the message box is one frame with its tools in it
LOOK-R36 every dialog has the one frame: its title with what it is about beside it, its tools and Close at the right, a line under them; its buttons are at the end, the main one last; nothing floats over what it shows
LOOK-R37 the branch's ticket and pull request stand after it in the top bar as links, the state in a word; an open one is compared in the app, with ⌥ it opens in the browser
LOOK-R38 the flow editor's panel shows the flow or what is selected, never both, one setting on one line with its value at the right; a small number is changed with − and +
  tags: flows
LOOK-R39 a flow's connections run at right angles round the steps, never behind one, and have words only for a condition or a limit; with something selected the other connections step back
  tags: flows
LOOK-R40 the flow editor's toolbar is one row with the kinds of steps in it, by name while there is room and as icons when there isn't; Save and Run are at its end
  tags: flows
LOOK-R41 a right-click menu opens over everything on screen, also over the card or tooltip it was asked for in; a link in a Projects card has its own menu, the rest of the card has its row's
LOOK-R42 with any diagram colours the theme's accent is on the selected tab, the selected rows and the focus outlines; only the diagram itself keeps its own blue
  tags: settings
LOOK-R43 the theme's shape, Simple, Round or Cut, is on tabs, switches, buttons, fields, messages and dialogs alike: Simple is square, Round rounds a tab's two top corners only; hexagons and the diagram's cards keep their form
LOOK-R44 a selected tab never touches the top of its bar: every boxed tab starts 3px under it, in every theme and shape
LOOK-R45 the app's messages are one card at the bottom middle of the main area in every view, in the theme's own colours and shape: an icon in the kind's colour says done, information, warning or failed, a failure's whole card is tinted with a line on top and its button is red, and those colours are the theme's to set
LOOK-R46 a copy that worked says nothing; one that didn't says so
LOOK-R47 the buttons of a dialog are always in view at its bottom, however long what it shows is and however small it is: that scrolls above them
LOOK-R48 a dialog can be made wider and taller by dragging its sides, its bottom and its bottom corners, never past the window; its size is kept for that dialog and a double-click on the edge gives its own back; only a small question keeps its size
