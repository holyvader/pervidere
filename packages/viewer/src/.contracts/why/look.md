# Why: How the app looks

## LOOK-R10 the side panel is built like the left one: a title over each view and no tabs; an assistant's chats under it look like Code and Render tree, flat names with a line under the current one
Bart (2026-12-29): two rows of cut tabs on top of each other in the side panel; he asked for the main view's style for the chats, and then for Details and Claude to stay tabs. Bart (2026-12-30), once both side panels had a top and a bottom place: "tabs must gone - we follow how the left panel works". So the tabs went: the view has a title, and the panel's rail switches views (IDE-113).
tickets: #238, #269

## LOOK-R11 a switch in the rows over an editor's file looks like the file's Code, Render tree and Call tree: flat names with a line under the current one, at the row's right end; so do the Call tree's Callees and Callers
Bart (2026-12-29): Callees and Callers, a raised switch right under the flat one, must be unified with it
tickets: #246

## LOOK-R12 the call tree's line numbers take one width for the whole tree, its longest number's, whatever is folded, so the arrows and the lines of the levels stay in one column
Bart (2026-12-29): the numbers had different widths, so a call at line 1789 was drawn further in than its own calls
tickets: #246

## LOOK-R13 every bar over a panel or an editor has the same height, the design system's, whatever it holds; a panel with several lists has the switch between them there, flat, where its title would be
Bart (2026-12-30): filters and bars must be unified; before, bars were 26 to 40 px high, each from its own style. The top bar and the status bar keep their size. The design: https://claude.ai/artifact/Dn2CGDJf3sWxTkuCM6XXaZ
tickets: #266

## LOOK-R14 a list's search and its filters are one row under its bar, the same in every panel: a field with one Filter button in it, which names the filter that is on or counts them
Bart (2026-12-30): one filter row everywhere. The chips took a second and a third line in narrow panels, and each panel had its own
tickets: #266

## LOOK-R15 Density in Settings, Comfortable at first or Compact, changes the height of bars, rows, fields and code lines; the text keeps its size
Bart (2026-12-30): the app felt too dense; both are supported. The heights follow the Text size setting too, so larger text still fits its row
tickets: #266

## LOOK-R16 in Tests passed is green and failed is red wherever they are counted or filtered: the line under the filter, the Filter menu and the filter that is on
Bart (2026-12-30), on the design of the filter row: add colours, green and red for passed and failed
tickets: #266

## LOOK-R17 Search and Compare are icons in the top bar; what each opens is right under its icon, also when a key opens it
Bart (2026-12-30): Search and Compare can be just an icon each, and their dropdown opens below the icon, not centered. The wide search field took most of the bar's right side
tickets: #270

## LOOK-R18 change marks have a strip of their own beside the scrollbar, in the colours of added, changed and removed; the scrollbar never covers one, and with nothing changed there is no strip
Bart (2026-12-30) picked it over marks drawn on the scrollbar itself, which took no width but covered the scrollbar where they met. The design: https://claude.ai/artifact/XurcCn4LW5q6V2syTymFrx
tickets: #272

## LOOK-R19 a named button has the theme's shape, in Cut the top right and bottom left corners cut, also where its own style takes the browser's away
Bart (2026-12-30), on the picture of the Changes panel: "the wrong shape of the button". `all: unset` in a button's own class also resets `corner-shape`, so those buttons came out rounded
tickets: #276

## LOOK-R20 in Changes the buttons are above the changed files, in one line: Commit, with Commit and push under its arrow, and All changes; under them one Revert, which says what it puts back; how many files changed is beside the panel's title
Bart (2026-12-30): "buttons must be above changes". Five buttons in three rows, two of them for Revert, took the top of a narrow panel. The design: https://claude.ai/artifact/3VXxfmi7CUm5SsN77x8Yzg
tickets: #276

## LOOK-R21 the Render tree and the Call tree have the same tools in the same order: Filter, then Expand all and Collapse all with their names; in a narrow editor the names go, never a tool
Bart (2026-12-30) missed Expand all, Collapse all, Callees and Callers in an earlier design, so none of them may hide in a menu. The Call tree could be filtered with a key only
tickets: #276

## LOOK-R22 the Diagram and the Live preview show every tool at any width of their panel: names go first; zoom and the minimap's switch are in the diagram's bottom left corner, and the page's tools have a row of their own under its address
At the width these panels open with (440 px) Relations, Inspect, Debug, Screenshot and Outline were cut off: they were there, but nobody could see them. Bart took the design on 2026-12-30
tickets: #276

## LOOK-R23 Details start short: what changed, props and what uses it are open, the other lists are one line that says what is in them, and an opened one stays open; Show in is one icon beside Copy, with the same menu as Show in on a right-click
Bart (2026-12-30): the app felt too dense, and Details had every list open at once. A line that names what is inside often answers without opening it. "Show in" was a row of its own for something the right-click menu has: he asked for it "inside an icon", consistent with the rest
tickets: #276

## LOOK-R24 the app's text has four sizes of the design system, title, heading, text and note, and a mark for a badge's letter; only the diagrams, a document and the code have sizes of their own
Over thirty sizes, some half a pixel apart, made every panel look a little different and busy. Four are enough to tell a title from a heading, a row and what is said about it. They follow the Text size setting. The design Bart took on 2026-12-30: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6
tickets: #286

## LOOK-R25 titles, headings and tabs are in normal letters, never all capitals
Capitals with wide spacing shout, and panels, columns and sections had them in twenty places. Bart took the design on 2026-12-30: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6
tickets: #286

## LOOK-R26 a row is one line; a thing with a state of its own that you choose between several has two, never three: its name with what needs you at the right, then its ticket, branch or file, what changed and when, with its pull request at the right; the rest is in a card that stays while the cursor is on it, and its links work
Bart (2026-12-30): "one line is not a strict rule - if element needs to hold more info (like project) it should have 2 lines - in this case create a pattern for it"; and before, that ticket and pull request must stay in sight with links to click. With a ticket the branch is in the card: the key is in its name already. The design: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6
tickets: #286

## LOOK-R27 a changed file's name has its change's colour in every file tree and list, added green, changed orange, removed red and struck through, with its letter; Files too, for what isn't committed yet
Bart (2026-12-30): "I want to keep file colors - red green orange - it is crucial - in all file trees". Files had them only while comparing, so your own work showed nowhere in the tree
tickets: #286

## LOOK-R30 a table in a panel is never wider than the panel and never scrolls sideways: when its columns don't fit, each row is stacked, its first column over the others with their names, and it goes back to columns when there is room
Bart (2026-12-30), on a tickets panel whose Priority column was cut by the panel's edge: "the content cannot be wider than wrapper". A side panel is narrow and its table's columns are chosen by a recipe, so they often won't fit; scrolling sideways hides columns without saying so, and squeezing every column cuts every value. Stacked rows keep every value in sight at any width.
tickets: #280

## LOOK-R31 a result that is good is a green icon alone in Tests, Contracts and Agents & flows; what is wrong, isn't proven, runs or waits for you has one word at the right, in its colour
Bart (2026-12-30) asked for a UI that is less dense and easy to read. "Tested", "Passed" and "Checked" stood on almost every row, so the one row that needed a look was hard to find; colour alone would leave out who can't tell green from red, so the icons differ too
tickets: #288

## LOOK-R32 what can be done with the test, commit or run on screen is a row of named buttons beside its name or over its details, never at the end of them
Bart (2026-12-30): "buttons must be above changes". Under a long failure or a long file list they were off the screen
tickets: #288

## LOOK-R33 the status bar shows only what changes or needs you: a problem, a failed test and a broken contract in words, nothing for a project that is trusted; a right-click on it picks what it shows, and the keys of the view on screen are in Help
Bart (2026-12-30) asked for a UI that is less dense. Over ten items stood in the bar all the time, most of them never changing (Trusted, working tree, LF, the count of files), so a failure was one more of them. Nothing is lost: each can be ticked, and trust and the counts are in the project's menu. The design: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6
tickets: #289

## LOOK-R34 the list of scripts and the output have the one filter row, and the script on screen has one bar: its state, name and time, its address, then what can be done with it; a port it could not have is freed there
Bart (2026-12-30): "lets focus on unifying filters (one row) and bars". Scripts had a header, a second bar and a row of filters over the output, so a low panel showed a few lines of it. The design: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6
tickets: #289

## LOOK-R35 in a conversation only what you write is in a bubble; an answer is plain text as wide as the panel, a changed file is one row, and the message box is one frame with its tools in it
Bubbles, avatars and cards inside each other took a third of a narrow panel's width from the answer, which is what is read. Bart took the design on 2026-12-30: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6
tickets: #289

## LOOK-R36 every dialog has the one frame: its title with what it is about beside it, its tools and Close at the right, a line under them; its buttons are at the end, the main one last; nothing floats over what it shows
Settings, Commit and Compare each had a head, bars and buttons of their own, and the tools of Compare's diagram covered the cards. Bart took the design on 2026-12-30: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6
tickets: #289

## LOOK-R37 the branch's ticket and pull request stand after it in the top bar as links, the state in a word; an open one is compared in the app, with ⌥ it opens in the browser
Bart (2026-12-30): the ticket and the pull request must stay in sight and "links should be clickable". The app is the IDE, so a pull request opens in it first
tickets: #289

## LOOK-R38 the flow editor's panel shows the flow or what is selected, never both, one setting on one line with its value at the right; a small number is changed with − and +
Bart (2026-12-31): the panel is "too generic and inputs like Rounds per step are taking too much space". A number of one digit had a field as wide as the panel: https://claude.ai/artifact/CSLCiw7bfTUtjXds9JTjxD
tickets: #294

## LOOK-R39 a flow's connections run at right angles round the steps, never behind one, and have words only for a condition or a limit; with something selected the other connections step back
Bart (2026-12-31): "Connections are too dense and it is hard to read them". Curves crossed the cards and each other, and every one had a label, also the ones that always go on: https://claude.ai/artifact/CSLCiw7bfTUtjXds9JTjxD
tickets: #294

## LOOK-R40 the flow editor's toolbar is one row with the kinds of steps in it, by name while there is room and as icons when there isn't; Save and Run are at its end
Bart picked it on the canvas on 2026-12-31 (toolbar B, the steps stay in the bar) over one Add menu, and what starts a flow is called Start, not When: https://claude.ai/artifact/CSLCiw7bfTUtjXds9JTjxD
tickets: #294

## LOOK-R41 a right-click menu opens over everything on screen, also over the card or tooltip it was asked for in; a link in a Projects card has its own menu, the rest of the card has its row's
Bart (2026-12-31): a right-click on the merge request in a worktree's card "ends with context menu displaying under popup". The library puts its menus under its tooltips, and a card with links is a tooltip
tickets: #296

## LOOK-R42 with any diagram colours the theme's accent is on the selected tab, the selected rows and the focus outlines; only the diagram itself keeps its own blue
Bart (2026-12-31): the selected tab's cut edge stayed "darker blue" in his own theme. The diagram colours set the selection's blue on the whole page after the theme does, with a rule as specific as the theme's in dark, so theirs won outside the diagram too.
tickets: #297

## LOOK-R43 the theme's shape, Simple, Round or Cut, is on tabs, switches, buttons, fields, messages and dialogs alike: Simple is square, Round rounds a tab's two top corners only; hexagons and the diagram's cards keep their form
Bart (2026-12-31) asked to pick the tabs' shape per theme, "simple tabs no roundings", "like simple but roundy" and the current one, then for the switch, buttons, fields, messages and dialogs to follow it. A round tab has the send button's 6px, "but only top-left and top-right corner". He said build after seeing all three on the canvas: https://claude.ai/artifact/N9ot9N2rQ2oSc1LGCuxGZ6
tickets: #297

## LOOK-R44 a selected tab never touches the top of its bar: every boxed tab starts 3px under it, in every theme and shape
Bart (2026-12-31): "add 3px space between the top of the tab and the container so it is not sticky - apply to all themes and shapes"
tickets: #297

## LOOK-R45 the app's messages are one card at the bottom middle of the main area in every view, in the theme's own colours and shape: an icon in the kind's colour says done, information, warning or failed, a failure's whole card is tinted with a line on top and its button is red, and those colours are the theme's to set
Bart (2026-12-31): notifications "should follow selected theme". Every message, a success too, was drawn as the same orange warning. Of three drawings he picked A, the panel card, "but error should get a background and border from B to be visible", and then its button red too: https://claude.ai/artifact/WpNFm538DLzSpS8QvGCvEk
tickets: #303

## LOOK-R46 a copy that worked says nothing; one that didn't says so
Bart (2026-12-31), asked what a copied path looks like: "drop Copy".
tickets: #303

## LOOK-R47 the buttons of a dialog are always in view at its bottom, however long what it shows is and however small it is: that scrolls above them
Bart (2026-12-31), of the theme editor, whose buttons were at the end of a long list: they "should be sticky at the bottom so I see them all the time - this should be the rule". A form that comes and goes inside a dialog uses `ModalActions`, anything else the dialog's `footer`: https://claude.ai/artifact/GNjGRAnnhA6md1RtdwkHgg
tickets: #304

## LOOK-R48 a dialog can be made wider and taller by dragging its sides, its bottom and its bottom corners, never past the window; its size is kept for that dialog and a double-click on the edge gives its own back; only a small question keeps its size
Bart (2026-12-31): "to me it is too narrow now", and the height too. The dialog stays in the middle, so its width changes by twice what the edge moves: https://claude.ai/artifact/GNjGRAnnhA6md1RtdwkHgg
tickets: #304
