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
