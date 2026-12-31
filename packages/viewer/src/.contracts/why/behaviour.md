# Why: How the app behaves

## IDE-43 every assistant gets how a line works with the line, and its reason and tickets only when they matter: the message names it or a ticket of it, or its work broke the line
Bart (2026-12-27): the contracts are the knowledge base of the business rules, for developers and assistants. Reasons are for people first, so they don't fill every conversation; a line that has one says so, or an assistant would take an odd rule for a mistake

## IDE-45 a ticket an assistant writes into a new contract that nothing in the project's history, files or your words names is pointed out before you save
a made-up reason in a knowledge base is worse than none

## IDE-46 a reason in a file of its own whose line is gone, or says something else now, is pointed out
two files drift apart quietly

## IDE-48 asked why with no line or ticket named, an assistant is told where the reasons are written, and to say so when none is; the app doesn't guess which one is meant
People ask in their own words and don't know the IDs. From 0.8.74 to 0.8.77 the app picked up to three reasons by the question's words. In the contracts benchmark (Bart's runs, 2026-12-28) that found the right one for 1 of 3 questions in a large project, while assistants that got a wrong one found the right reason in the files by themselves. Bart (2026-12-28) chose to simplify it. An assistant that isn't told that a reason may be missing tends to make one up.
tickets: #216, #217, #220

## IDE-49 the app's server not answering blocks nothing: its notice can be hidden, and a file saved meanwhile goes to disk by itself once the server answers
Bart (2026-12-28): the notice stayed on screen and saving did nothing; it can't block the IDE from any action

## IDE-50 the Projects list shows only what tells projects and worktrees apart: an icon says a main checkout or a worktree, a ticket's too, its words, repository and folder are in the tooltip, and projects of the same name show where each one is
Bart (2026-12-28): minimal information on the list, the crucial one, and the rest in the tooltip; the icons stay, to know which are worktrees and which is main. Two clones of one repository have the same package name and version, so without their folders nothing would tell them apart

## IDE-51 grouped by tag, the contracts show every line: under each of its contract's and its own tags whatever folder it is in, the ones without a tag last; an assistant isn't sent the tags
Bart (2026-12-28) wanted contracts grouped by tags in the view and in the list. A tag is only a way to find things: a line without one, or with a mistyped one, may not drop out of sight. Tags say nothing an assistant could follow, and its messages are kept short

## IDE-52 a linked test that couldn't run (a package that isn't installed, a runner that didn't start) says why beside its line and over the list, and proves nothing
Bart (2026-12-28): with node_modules missing he ran a line's test and saw no error at all. The line stayed Not run, as if nothing had been started

## IDE-53 a file open in Code shows the contract lines about it and whether they hold: those its tests prove, those its imports break or a check names, and its folder's rules; an import that breaks a rule is said on its line
Bart (2026-12-28) picked it from three ways to make contracts more useful: the rules were only in their own view, away from where people work. The folder's other lines, how a service behaves, aren't listed for a file nothing links to them: in a big folder that would be every line for every file

## IDE-56 agents, skills and flows are shown by a name in any words; the ID, their file's name, is made from it for a new one until you write your own, and stays once saved
Bart (2026-12-28): friendly names with spaces, the name they had stays as the ID, and a new one's ID is filled in from the name and can be changed. The ID stays once saved because flows, settings and the assistants' own tools find them by it

## IDE-57 Agents & flows lists every agent, skill and flow apart from the chat: each says whether it's the project's, yours or built in, one search finds all three, and what you typed in one stays while you look at another
Bart (2026-12-28): they should be independent of the Claude tab. He picked one place in the left bar from three. People will have a lot of them, so the list must stay easy to look through, with a badge for user or project. The chat keeps only its agent picker and / for skills

## IDE-58 Show details brings the Details in front wherever they are: a folded sidebar opens, and another tab over them, an assistant's too, gives way
Bart (2026-12-28): with the assistant's tab in front the menu item did nothing. Only what asks for the details does this; a click that picks an element leaves the conversation in front

## IDE-59 code opens in the Code view only: Show code and Show file code do what Show in › Code does, and no dialog shows a file's code a second time; a dialog may show what changed
Bart (2026-12-28): he doesn't want duplicated views. The items stay in the menu as a shortcut; All changes stays as it is

## IDE-60 folded code says how many lines it hides and keeps its arrow in sight; the arrow of an open block shows with the pointer over the gutter
Bart (2026-12-28): the arrows typed as text looked poor, so they are the app's chevron icon. From four drawings he picked the chevron on a small tile with the logo's cut corners, tinted where code is folded so it is easy to find. The number of lines replaced a bare "…"

## IDE-61 a path too long for its line in the conversation loses folders in its middle, never the file's name; the tooltip has the whole path, and so does a copy of the text
Bart (2026-12-28): long paths ran out of the bubble or broke over two lines. He asked for "/.../" in the middle to make them fit, with the full path in the tooltip. The path you are asked to allow is never shortened: there you must see all of it

## IDE-62 the assistant is its panel or dock mode's message box, never both: Dock works wherever the panel was moved, and the panel's tab brings the panel back
Bart (2026-12-28): Dock, called Lite until he renamed it on 2026-12-30, stopped doing anything. With the panel the only view of its sidebar, moved, or in a split, dock mode stayed on behind it, so the button had nothing left to turn on. The toolbar's assistant icon is gone: while an assistant is on, its tab is on the right

## IDE-63 collapsing and closing belong to the left, right and bottom panels, one button each; a view in them (Details, the chat, a plugin's) has none of its own, wherever it is moved
Bart (2026-12-28): with the Details moved next to Scripts there were two bars with a collapse and an x, and the chat's x did nothing. Only panels collapse, not what is inside them

## IDE-64 a new thread is another chat in the folder you have open, never a copy of the project; when two chats of a folder want to work at once, the later one's message waits for its turn
Bart (2026-12-28): he doesn't want duplicated functionality. A new thread used to make a worktree of its own by default, beside the ones of the Projects list, even from inside a ticket's worktree. Two assistants writing in one folder would overwrite each other, so they take turns; a message that waits offers a new worktree. Flows still choose between their own copy and the project's folder (IDE-18)

## IDE-65 a worktree is made for a chat only when you ask for one: the app makes it the way the Projects list does, opens it, goes on there with what the assistant passed on, and marks it in the list
Bart (2026-12-28): "unless user asks about it in the chat - then it should create a new workspace and switch to it (it should be marked in the projects panel)". The assistant asks with a block in its answer, like a flow it draws, because that works the same in Claude, Codex and Gemini. A session belongs to its folder, so the chat there is a new one and gets the task in writing

## IDE-66 the first message in a chat's new worktree goes at once when the project is trusted; else it waits in sight, with a way to review the folder, and goes by itself once you trust it
The server runs no assistant in a folder the user has not trusted (docs/security.md). Sent at once, the message was refused and lost, although the chat said it went on there. Bart (2026-12-29) chose to carry the project's trust over rather than ask for each worktree (SEC-7)
tickets: #234, #236

## IDE-67 a flow that runs, in any project, in the chat or outside it, shows in the top bar of every view; once it ended it stays there while its changes wait for you, or until you have seen that it failed
Bart (2026-12-29): "if flow starts, I should see it no matter wherever I am". From three drawings he picked the pill in the top bar over a card in the corner and a strip under the bar. It replaced the status bar's Flows text, so there is one place to look
tickets: #239

## IDE-68 the card under the top bar's flow opens by itself when a flow starts by itself and when one asks you something, unless its run, Agents & flows or a chat that shows the question is on screen; it is answered there, and never takes the focus
Bart (2026-12-29) picked it with the pill. It doesn't open over the flow's own run or conversation, which shows the same, nor over the lists of Agents & flows, which say it needs you; one you started yourself shows where you started it
tickets: #239

## IDE-69 the file, lines or elements you point at are only offered over the message box and sent while included; that is off until you turn it on, and then one on or off is kept for every chat, project and assistant
Bart (2026-12-29): the chat should suggest the selected file, not selected by default, and keep the previous state, selected or not, not the file. Before, it went along with every message until you left it out, and came back with the next file
tickets: #239

## IDE-70 in Agents & flows a flow's runs are listed beside it and one of them beside those: a press on a flow lists its runs, and its editor opens with a double-click, Open flow or the menu
Bart (2026-12-29): the runs, then a list under the flows, belong in a column between the list and the details
tickets: #239

## IDE-71 a project that isn't trusted asks the first time it opens, a backend the first time its code opens, and then only when something you do is refused or you press Review project trust, also after a restart: the dialog says why, what works without trust, and offers both answers
Bart (2026-12-29): in Restricted mode he only saw "Review linked or unusually large assistant configuration first", and Review project trust did nothing. He wants to see why a project is restricted and how to trust it from any place, best when a project or a backend's code opens, with a dialog to trust it or stay. The server's refusals carry a code, so no place has to handle them itself; what runs by itself (format on save, the debugger) never opens the dialog. The same day: a project it was asked about before opens with no question, so what was asked is kept, not only for the window
tickets: #235, #236

## IDE-72 how much of the plan is used and how hard the assistant thinks are under the message box; the effort is kept for the conversation, and a new one starts from the AI settings
Bart (2026-12-29): the usage ring moves from the panel's bar to the row under the message box, with an effort picker beside it. Codex goes up to Extra high and Gemini has no such setting, so its row has no picker. The agent's name gives way first where there is little room
tickets: #241

## IDE-73 the flows menu under the message box has the flows you start yourself: one with a Manual start, also beside another start, or with no event first; the one picked runs with your next message as its task
Bart (2026-12-29) saw no flows there and asked for a manual start, for a flow that starts on a commit too. It replaced "Repeat until a check passes", which is a flow; New flow can start from one, and what was saved shows in the menu until you save it as a flow or remove it
tickets: #241

## IDE-74 what a flow asks is over the message box until it's answered, the chat's own flow or a run outside the chats: Approve is there, and what you write is what should change; put aside, it waits where the flow is and the box is the chat's again
Bart (2026-12-29): when a flow asks for his input he wants to see it at the message box. Another chat's flow asks in its own chat, so a message there isn't taken for the answer. Permissions keep their own buttons, and the chat's own stay in the conversation
tickets: #241

## IDE-124 changes you ask for at a flow's checkpoint with no connection for them go to an assistant's step that can make them, with what the checkpoint asked about, never on to a commit, a push or an end; the question names that step before you answer, or says that the flow will end
Bart (2026-12-31) answered "Fix the findings?" with what to fix and what to skip, and the flow ended: it only had a connection for Approve. Flows already saved have the same gap, so the engine closes it instead of the file. After findings the next step is the fix, so the note goes there; otherwise it goes back to the last step that edited, because asking for changes isn't a yes to what comes next. The step after a checkpoint also gets the findings themselves: it used to get only the answer
tickets: #291

## IDE-125 when a git hook refuses a commit or a push, you read what the hook said, in the flow and in the Commit dialog, and the flow's next step is told it too; hooks run with the PATH of your terminal
Bart (2026-12-31): a flow ended with only "A git hook stopped the commit:". The line showed the first line of the message and the hook's words were after it; of a long output the server kept the beginning, and what is wrong is at the end. The hooks also ran with the app's own PATH, which has no npx, node or pnpm when the app is opened from the Finder
tickets: #291

## IDE-126 the flow editor's right panel is as wide as you drag it, kept for next time; a double-click on its edge brings its first width back
Bart (2026-12-31): its width should change by dragging, like the other panels
tickets: #291

## IDE-75 a thread you discard is grayed out at once, its tab and its copy in Projects, and nothing opens it: the project shows Main while the folder is deleted, and refused, it is a thread again and a notice says why
Bart (2026-12-29): discarding a thread takes minutes, so it should be disabled and gray at once, in Projects too. The time is git deleting the folder with the packages installed in it; the thread looked usable until that ended
tickets: #243

## IDE-76 a script that asks something is answered where it runs: its screen opens in the Scripts tab, what you type goes to it, and one that waits says so in the list and the status bar
Bart (2026-12-29): a script that uses inquirer couldn't be answered, in the Scripts tab. Scripts ran with an input nobody could write to and TERM=dumb, in which arrow keys do nothing. Each now has a terminal like the Terminal tab's; the log stays what a script shows first, as most only print
tickets: #244

## IDE-77 a Markdown or SVG file has one switch, Read (Picture), Split and Code, in the place other files have Code, Render tree and Call tree; it opens the way the last one was left, to read at first, and its diff is always shown in the code
Bart (2026-12-29) asked to redesign reading Markdown and picked option A from a canvas: two switches stood side by side, Code was in both, and Render tree and Call tree were always gray there. The diff is drawn by the editor, so Read would hide it
tickets: #245

## IDE-78 what a Markdown file says between --- lines at its top is a table on its page, never a heading; between lines that aren't keys and values it stays Markdown
Bart (2026-12-29), same redesign: a skill's name and description were read as an underlined title, so SKILL.md opened with six lines of giant bold text
tickets: #245

## IDE-79 in Split a Markdown file's page and source scroll together, led by the one you use; a jump to a line goes to its place on the page too
Bart (2026-12-29), same redesign: the two halves of Split scrolled apart, so the page was soon somewhere else than the code beside it. Only the one in use leads, or they would push each other
tickets: #245

## IDE-80 in the call tree the number at the left is the line of the call, in the caller's file; the number after a file's name is the line there where what's called is written, and each opens its own
Bart (2026-12-29) took the numbers for wrong ones. They were the lines of the calls, but the only file named on the row was the one of what's called, so 42 beside revalidateReservation.ts read as a line of that file
tickets: #246

## IDE-81 the call tree starts again at what you double-click in it, at Focus call tree here and at a caller you press, whatever file it is in; the open file's name in front of it leads back
Since the views belong to the open file, the tree always started at the file, so these did nothing. Found on 2026-12-29, when Bart asked to fix the failing coverage checks: the callers of a function in a file that calls nothing couldn't be seen
tickets: #247

## IDE-82 a file that declares no component but renders one, as an app's entry file does, has a Render tree that starts at the file, and Open App Root shows it
Found the same day by the same checks: Open App Root opened main.tsx and said it had no render tree
tickets: #247

## IDE-83 a script starts without a question about packages; an install is suggested only over the output of one that failed, when that output blames a package that is missing or outdated
Bart (2026-12-29): the app asked "Install 17 packages before dev starts?" although dev would have run. Show the suggestion when we know the script failed because of that, otherwise none. The status bar and the Welcome tab still say what is outdated

## IDE-84 what runs in any project, open or not, is over the Projects list, with its output and Stop in reach; its row has a green dot and its address, a folded repository how many run, and a row that is only open says nothing
Bart (2026-12-29): "Open" was on nearly every row and looked like "Running". He picked the part on top of the list with solid labels. Scripts keep running when their project is closed, and those were in no list; an assistant's word used to take the place of the script's. The solid labels became a dot and the address as a link in the calmer design he took on 2026-12-30: https://claude.ai/artifact/ANy4dX2AGxWDXEDwZ2HGr6

## IDE-85 with Group by shared name on, three or more neighbours in Files whose names start with the same word are one group, closed at first, named without that word; its heading stays on top while it scrolls, and only this list changes
Bart (2026-12-29): a project with dozens of HoldingX components is hard to read, so group them and hide "Holding", as an option of this view only. He picked groups inside groups, sticky, closed by default. A filter, the tooltip and everything outside the list keep the whole name
tickets: #252

## IDE-86 the code font is picked from the fonts installed on this computer, the fixed-width ones first; one set earlier that isn't there any more stays picked, and says so; it is the font of all code the app shows and of what scripts and the console print, not of names, paths and counts around it
Bart (2026-12-29) asked for a select with the available fonts; before, the name had to be typed, and a wrong one changed nothing without a word. Fonts of other widths are listed too, after the code ones, since the typed name allowed them. The next day he asked for the trees too, then for every place with code: another font beside it looked like a mistake. Scripts output and the Debug console go with the Terminal beside them. Names, paths and counts are the app's own look, and a wider font would cut them

## IDE-87 looking for requests the code doesn't tell, after a project is read, never holds the window: it goes on a bit at a time and stops when the project is read again
Bart (2026-12-29): loading a TypeScript project feels like it blocks the main thread. This walk of every call tree held the window for 1.4 to 1.8 s on 2,752 files, after each read and so after each saved file. It stays in the window, in slices of 8 ms, because handing the project to a worker copies all of it, which holds the window too

## IDE-88 loading a project, or reading it again, never holds the window: its data is read apart and arrives in pieces, and what the panels ask of all of it is worked out a bit at a time, before it's shown
Bart (2026-12-29) asked for the rest of the pause of IDE-87 to go too. On 2,752 files (53 MB) reading the JSON took 0.2 s, and drawing 0.4 to 0.6 s, nearly all of it a dozen panels each walking the whole project in their first render: three file trees, the libraries, the routes. A worker that hands the project over whole gains nothing (the copy is as long as the reading), so it comes as text in pieces. Drawing can't be cut up, so what it needs is made first and kept with the snapshot (graph/perProject.ts): a panel that walks `snapshot.nodes` as it renders brings the pause back
tickets: #260

## IDE-89 a chat closes from its tab: the tab goes and its conversations are in Main's History; it is asked first only when it still works, has messages waiting or has its own copy of the project; Main stays
Bart (2026-12-30): there was no way to close a chat; once dismissed it should disappear and only be available in the main history. Its conversations move there instead of staying in a history of its own, which nothing opens once its tab is gone; the same goes for a thread whose copy is applied, kept or discarded. A flow's run keeps its place in the Flows view, so closing its tab only puts it back there. Main has no close: New conversation does that

## IDE-90 a panel you ask an assistant for is a side view like the app's own: it moves left, right and below, and is kept in the project or for you
Bart (2026-12-30) asked for panels a user builds by asking an assistant ("list my open MRs with links") and wanted to know what can be given without giving up security. Of three ways (a recipe the app draws, code in the plugin sandbox, free HTML) he chose the first alone. A panel sits with agents and flows (`.claude/panels`, the project's or the user's) and is a view like any other, so nothing new has to be learned to place it.
tickets: #267

## IDE-91 a panel holds no code, no HTML and no address, only which of the app's data to show and how; one that has anything else is listed with what is wrong and never drawn
An assistant's answer, and a panel file that came with a cloned repository, are text nobody checked. If a panel could hold code, HTML or an address, opening a project could run something or send what the panel shows somewhere. So the recipe is read strictly (an unknown key refuses the whole file rather than being skipped), a row's link is only the one its source gave, and a panel from a cloned project can open at once because there is nothing in it to run.
tickets: #267

## IDE-92 a panel shows only data the app reads itself or a plugin you turned on answers with; the assistant that writes it is given the list of what there is and what you asked, never the data
The assistant only has to know which sources and fields exist to write a recipe. Not sending rows keeps titles, branch names and test names out of a request made for a panel, and a panel keeps working with every assistant off. The sources follow what the app may do anyway: in Restricted mode a panel can be shown, and asking for a new one waits for trust like every other ask. Stage 2 (Bart's "go", 2026-12-30, the plan's "Jira/Linear tickets at a given status") widened the first half on purpose: a plugin the user turned on is a second place rows may come from (IDE-140). The second half stands: names of statuses are part of the list of what there is (IDE-142), a ticket never is.
tickets: #267, #280

## IDE-93 a row of a panel opens in the app and has the menu of what it is: a merge request, a branch, a file, a test, a script or a plugin's ticket
A recipe can't say what a click does, so it can't be made to do something else: the app opens a row by its kind, with the same menu that kind has in its own view (IDE-2, IDE-3). A plugin's ticket opens its tab in that plugin's workspace (the plugin declares which view), since the app is the IDE; its link is in the menu, for the browser.
tickets: #267, #280

## IDE-94 after an answer the empty message box offers what you may write next, with every assistant: Tab writes it there and nothing is sent by itself; it gives way to anything else the box is for, and Settings turns it off
Bart (2026-12-30): Claude and other assistants put a suggestion of what's next in the input, and Tab fills it in; he wants it here. Claude Code makes its own (nearly free, from the second answer on, never for a plan). Codex 0.180 names a call for it but answers "not implemented yet", and Gemini has none, so both are asked aside: Codex in a copy of the conversation that isn't kept, Gemini in a session of its own with its smallest model. That counts as their usage, so it can be turned off. The turn doesn't wait for it: a held turn would keep Stop in the box and put your next message in the queue

## IDE-95 several rows of Files are picked with ⌘- or Ctrl-click, ⇧-click or ⇧ with the arrows, whether the diagram is open or not; dragging, the right-click menu and the keys then act on all of them
Bart (2026-12-30): Ctrl / Shift with a click should select several files, to move them to the diagram. Picking existed only for adding to the diagram, so it did nothing while the diagram was closed (as it is at first) and left out files the scan doesn't read. Now it's one selection for everything a row's menu does with files. What's inside a picked folder isn't counted twice. The first row is the one a plain click has just shown, as in Finder and VS Code.

## IDE-96 files cut or copied in Files paste into any project or worktree of the app; a name taken there gets a new one, and a file with unsaved text isn't moved until it's saved
Bart (2026-12-30): copy and paste should work with several files, also from one worktree into another. The clipboard kept only paths inside the project, so after a switch it looked for them in the wrong folder. It now remembers which project they are from, and the server copies between the two. Moving a file on disk would leave its unsaved text without a file, so that is refused with what to do.

## IDE-98 a link pasted into Compare, of a pull or merge request or a branch of this repository, is compared at once with the newest commit of the branch the request goes into, or of the default branch, read from origin; a link of another repository says whose it is
Bart (2026-12-30): when he has the link he wants a field to paste it into, compared against the latest master. A checkout is often behind, so main is read from origin, into a ref of ours that goes away (GIT-1). It is compared from where the branch left main, as the request's own page does: otherwise what main got since would show as removed. The field is the list's search field, so there is one field, not two
tickets: #270

## IDE-101 beside the scrollbar of a file's Code, Call tree and Render tree every change the view marks has a mark at its place in the whole file or tree; a click goes there, and a hollow mark is a closed branch with a change in it; a new or deleted file has none
Bart (2026-12-30): small diff bars at the right, next to the scrollbar, so he knows where to scroll to see the changes. They show what each view marks already (Code: against HEAD, or what Changes compares with; the trees: since the base branch), so a mark never leads to a line or row without one. A closed branch would hide its changes, so its row has a hollow mark. The design: https://claude.ai/artifact/XurcCn4LW5q6V2syTymFrx
Bart (2026-12-30): in a new or deleted file everything changed, one long mark that says nothing, so only modified files show marks.
tickets: #272, #279

## IDE-110 each side panel has a top and a bottom place: it shows two views, one over the other, exactly while a view lives in its bottom place, and one view at full height otherwise
Bart (2026-12-30), after custom panels: he wants Projects on top and a panel of his choice under it, on either side, "left-top / left-bottom or just left"; "if no left-bottom panel then it means just left panel, full height". So there is no Split button and no pair to remember: a panel is split because of where a view lives, and the right sidebar's earlier Split, Swap and "show in the other half" went (a layout saved with a split keeps its lower view in right bottom).
tickets: #269

## IDE-111 a view opens in the place it lives in: opening one changes the top of its panel and leaves the bottom alone, until you move a view there yourself
Bart (2026-12-30): "if something is in left bottom then opening a new panel opens it in left-top, unless it is moved to the left bottom". The view kept below (his panel) must not be pushed out by ordinary work in the Explorer, Search or Changes; a bottom place shows one of its views at a time, as the top does.
tickets: #269

## IDE-112 the rails keep every icon whether a panel is folded or not; the one view shown has the whole hexagon, of two the top one its upper half and the bottom one its lower half, as outlines while folded
Bart (2026-12-30) picked half-filled hexagons out of three drawings (canvas: https://claude.ai/artifact/V7UJePK3dau4CBYv7rQSfQ), and asked that the other icons don't disappear when a panel is collapsed, "so the rails stay stable". The half says which of the two is on top without adding anything to the rail, and works when the two icons aren't neighbours.
tickets: #269

## IDE-113 the right panel works as the left one: a title over its view and no tabs, and its icon rail stays at the window's edge, open or folded, to switch its views
Bart (2026-12-30), on the first build of the places: "tabs must gone - we follow how the left panel works". With a top and a bottom place, tabs over each half were a second way to switch beside the rail; the left panel has one way, its activity bar. A click on the icon of the view already shown folds the panel, as on the left. The rail can still be hidden from its menu; a view's title menu brings it back.
tickets: #269

## IDE-114 a rail's icons are in two groups while a view lives in a bottom place: the views of the top place, a line, then the views of the bottom place, so where an icon sits says where it opens
Bart (2026-12-30), on the first build: "inactive icons do not bring information to which panel (bottom/top) they are attached to". Of three drawings (canvas https://claude.ai/artifact/V7UJePK3dau4CBYv7rQSfQ, board "Rail marks, redesigned") he picked A, two groups, over a half outline on every icon and a small mark on bottom views only. He also asked there that the half a shown view does not own is dimmed blue, not empty, and that the hexagon's border has one width (IDE-112).
tickets: #269

## IDE-140 a plugin's tickets come into a panel as rows and nothing else: of the plugin's answer the app keeps the fields the plugin declared, each of its declared type, and a link only to the plugin's own sites, and draws the rows itself
Bart's question for custom panels was what can be given without giving up security, and he chose recipes only. Tickets live in plugins, whose code is not the app's. So a plugin doesn't draw in a panel and a panel doesn't run a plugin's markup: the plugin declares a list and its fields in plugin.json (API v5 `contributes.sources`), its code answers an ask with rows, and the app checks every value against the declaration (lib/pluginSources.ts `readAnswer`) before the same components that draw a merge request draw it. The plugin still never sees its token, and a row's link passes the same check as a link in the plugin's own view.
tickets: #280

## IDE-141 a block that wants a status, a project or your own tickets is searched for in the tracker itself, so a ticket is found however old it is; a panel whose plugin is off, not connected or silent says so and how to put it right
Bart's example was "jira/linear tickets at given status (based on project statuses)". Reading the newest hundred tickets and filtering here would miss a ticket in review that nobody touched for a month. So what a block wants equal (`pushedWhere`) goes to the plugin, which turns it into its tracker's own search (JQL by status id, Linear's filter as variables; a name that could break out of the search is refused, not sent). The app tests every row again, so a plugin that ignores the ask can only show fewer rows, never wrong ones. A panel outlives its plugin being on, so each way it can have no rows has its own sentence.
tickets: #280

## IDE-142 the assistant that writes a panel is told the names of the statuses and projects your tracker has now, of the plugins that are on, so you can ask by your own status; no ticket is sent
A status is free text per project ("Ready for QA"), so without the names an assistant guesses and the block stays empty. The names are the least that makes "based on project statuses" work: they are asked of the plugin with `hints: true` (it answers from what it already knows, with no ticket), cut to one line each and capped (`panelHints`), and only for plugins that are on. This is the one thing a panel's request holds that isn't the app's own list, and it is told to the user's own assistant only.
tickets: #280

## IDE-120 another project comes up in the view you are in, from wherever you switch: Code, a tree, the panels beside it and the side view stay; only its own files, tabs and selection come with it, and its Welcome tab shows only when it is new or has no file open
Bart (2026-12-30): "keeping existing view - if main view is code it stays here. The same rule when switching from project panel". A kept project used to bring back the view, the side view and the Welcome tab it was left with, so going between worktrees of one repository kept moving you. The Diagram stays open for the same reason (it used to close for a project opened for the first time); it is still empty then (IDE-5)
tickets: #277

## IDE-121 the project button in the top bar opens the Projects list itself, repositories with their worktrees, to search and to pick from with the keys; Enter alone goes back to the project before this one; New worktree and Clone repository are under the list
Bart (2026-12-30) asked for the Projects panel to be reflected in the top bar's dropdown. That was a flat list of recent folders, where four checkouts of one repository had the same name and only their paths told them apart. He then missed the panel's New worktree and Clone repository there; New worktree is of the repository on screen, so it is away while a folder without git is
tickets: #277

## IDE-123 quick open finds the files .gitignore ignores too, inside ignored folders as well, noted as ignored and after the project's own that match as well; installed packages, tool caches and other checkouts inside the project are left out
Bart (2026-12-30): "files gitignored are not listed in the app search (ctrl + p) fix it". The Files tree shows ignored files, so a search that can't find `.env.local` or generated code looks broken. `node_modules`, `.next` and the like hold tens of thousands of files nobody opens by name, and a worktree kept in an ignored folder would list every file twice.
tickets: #278

## IDE-132 a file's diff shows its changes wherever it is asked for, with an assistant's changes on screen too: from Changes in Code with a change in sight, from the file's row in the view it is in; a deleted file's opens in All changes
Bart (2026-12-30): "show diff doesn't work or work for some files only even if I select them from the Changes panel". Three things left the row saying "Diff vs master" with no diff: an assistant's changes on screen (its marks are against "before Claude", and the diff was switched off with them), a group showing the Call tree or Render tree, and a change further down than the first screen of the file. A deleted file's row did nothing.
tickets: #284

## IDE-133 the row over a file names the file's path, not the declaration the caret is in, and Show diff / Show file keeps its place on it whatever is selected
Bart (2026-12-30): "do not show in breadcrumb what is selected in the file, not needed and moves the button". The file's own segment still lists its declarations. The keys of a YAML or JSON file stay (IDE-55, which he asked for), so the button stands at the row's right end, where they don't move it.
tickets: #284

## IDE-134 Show diff in a file's Call tree or Render tree shows the diff in that tree: a new or changed call or element marked on its row, a gone one where it was, a changed declaration with its lines added and removed, and how many changed lines the tree has no row for, with the way to them in Code; Show file leaves the tree as it was
Bart (2026-12-30), about Show diff with the Call tree or Render tree open: "can we add diff there". It first switched the group to Code. Both texts of the file are read by the same patterns (lib/treeDiff.ts), so a row says what really differs. A tree can't show a changed text, style or type: the declaration it is in says how many lines changed and leads to them, and lines outside any declaration in the tree are counted under it, so the diff never looks empty. A click in Changes still opens Code, the one view every kind of file has.
tickets: #284

## IDE-135 a file's tab has its change letter exactly while Show diff is offered for it: when it differs from what Changes compares with, or changed since an assistant's chat started and was committed since; a diff whose changes are committed or reverted ends, and the file is plain code again
Bart (2026-12-31): "I see diff mode on files that were not modified and do not see a button to show diff on a file that was modified". The letter came from the assistant's changes (since its chat started) and the button from git's list (since HEAD), so a commit left an M with no button; and a tab stayed a diff, saying "no changes", after its changes were committed. Both now ask one function (lib/gitStatus.ts `fileChangeOf`). A tab with unsaved edits stays a diff: those are its changes. A diff open while its changes are committed ends, also when the assistant made them: it was asked for against HEAD, and doesn't quietly become one against the chat's start; Show diff gives that one.
tickets: #300

## IDE-150 what you set in the app, the plugins you turned on too, is there again each time it opens, also after an update
Bart (2026-12-30): "I must turn on jira plugin every time". The desktop app's page starts with an empty localStorage at every launch (its server has a new port) and gets its settings back from the server. Since 0.8.105 the entry file imported a module that loads the store, so the store and the plugins read their settings before those were back. Now the entry file imports only what brings them back, and loads the rest after.

## IDE-151 a plugin that comes with the app stays on when an update brings new files of it, as long as it asks for nothing more than you allowed
Bart (2026-12-30): "can we keep it enabled between updates?". A built-in plugin is the app's own code, checked with the update itself, so asking again for each new version of Jira or Linear protected nothing. A plugin you added, also one that replaces a built-in one, still waits for a review when its files change (IDE-8).

## IDE-172 All changes and Compare list only the files that changed; files the change didn't touch are added to its diagram with Add files, drawn there beside the changes and taken off again, and never counted among them
Bart (2026-12-31): "We drop Tab - All files but on diagram I can still add files that was not modified". A list of every file hid what changed; on the diagram an unchanged file next to a change explains it. An added file that is picked is shown in the other views while it is picked
tickets: #293

## IDE-173 the diff of a file starts with its first 300 lines and Show all, which says how many more there are; a line that was picked or has a comment is always shown
Bart (2026-12-31): "long files should present only first 300 lines - the rest after click - Show all". Counted in the lines drawn, after unchanged ones are folded
tickets: #293

## IDE-174 a file in a list of diffs is collapsed and opened again with its arrow, or all of them from the right-click menu; a lock file starts collapsed, and picking a file opens it
Bart (2026-12-31): "files like package-lock.json want to collapse and do not scroll". A collapsed file isn't read until it is opened, and it says how many comments it holds
tickets: #293

## IDE-190 a panel can hold switches of the app's own settings: each is the setting itself, under the name and in the section Settings has for it, and changes only when you click it; the panel's file names which, never what one is called or set to
Bart (2026-12-30) asked for "switches from the settings" in the panels an assistant builds, "without sacrificing security". A panel's file can come with a cloned project or from an assistant's answer, so it must not be able to dress a switch up as something else or flip one: it only picks from the app's list, and the app shows its own name and where the setting lives. Stage 3 of the custom panels plan.
tickets: #287

## IDE-191 only settings that change how the app looks or what it tells you can be a switch in a panel; one that lets an assistant or the project do more by itself, as Bypass or tests without asking, stays in Settings, and a panel that names it is listed with why and never drawn
The same ask. Settings that widen what runs without you (Bypass mode, a contract's tests without asking, format on save), change what goes to an assistant, or make the app say less about what it should (the update check) are decisions made in Settings, where the hint says what they cost. A switch in a side panel is one click away from a slip, and a shared panel would put it in front of everyone who opens the project. The held-back list is in the schema with each reason, and the refusal says it.
tickets: #287
## IDE-192 a panel can hold buttons for the app's own commands: each is a command of the command palette, under the name and with the key it has there, and runs only when you click it; the panel's file names which, never what one is called, what it is given or what follows it
Bart (2026-12-30) asked for all that was left of the panels plan and tapped "Build as suggested" on the canvas (https://claude.ai/artifact/PE7FUgkT3fJgDRvKu6wknH). A button is the palette's command and nothing more, for the reason a switch is the setting itself (IDE-190): a file that could name its own label could call Commit and Push "Refresh", and one that could give arguments or chain commands would be a script. The app finds the command in the palette's list at the click, so a button never does what the palette wouldn't do then. Nothing runs when a panel opens or refreshes.
tickets: #290
## IDE-193 only commands that look, move or check can be a button in a panel; one that commits, pushes, pulls, switches branch, deletes, closes, runs a script, or starts a terminal, a flow or an assistant stays where it is, and a panel that names it is listed with why and never drawn
The same pick. A panel can come from an assistant or from a project you cloned, so its buttons hold only what is safe one slip away: what changes history or sends work out, closes what you have open, rewrites code, or starts a program or an assistant of its own keeps its own place, where the app asks what it asks. The two lists are in the schema (`PANEL_COMMANDS`, `PANEL_COMMANDS_HELD` with each reason), and test/panelCommands.test.ts fails when the palette gets a command that is in neither.
tickets: #290
## IDE-194 a button that runs something in your project, as the tests, the contracts or a fetch, works only in a project you trust; in Restricted mode it is dimmed, says so and does nothing
Bart's pick 1 on the canvas (B: yes in a trusted project). Running tests, contracts or a fetch runs the project's own programs and configuration, which is what Restricted mode holds back everywhere else; a shared panel must not be a way around it. The button stays visible and says why, with Trust the project… in its menu.
tickets: #290
## IDE-195 a panel that came with the project is listed under From this project, with who changed it last and whether it is new or changed since you looked, and gets its place in the side bar only when you show it; the app tells of a project's panels once; a panel you made, shared or pasted here is shown at once
Bart's pick 2 (A: listed, with one notice, until you click Show). A panel in `.claude/panels` arrives with a clone or a pull, written by someone else: it reads only what the app already shows you, but a view appearing in your side bar by itself would be the project deciding how your window looks. Which panels you show, and what each file held when you last looked, are kept on this computer per project folder (lib/panelPlaces.ts), never in the project.
tickets: #290
## IDE-196 New panel offers the app's ready-made panels: one is added as it is, with no assistant, as an ordinary panel you can change; each passes the check an assistant's answer passes, and the one that lists tickets needs Jira or Linear turned on
Bart's pick 4 (the six: My day, Review queue, Before I push, My tickets, Branches to tidy, Quick switches). They are written in the panel format and go through `parsePanel`, so a ready-made panel can do nothing an assistant's couldn't, and once added it is a file like any other. They need no assistant, so the first panel costs one click.
tickets: #290
## IDE-197 a panel can be copied as text and pasted in another project: what is pasted is checked as strictly as an assistant's answer and saved for you only, under a name that is free
Bart's pick 3 (A: yes). The clipboard is outside text like an assistant's answer, so the server checks it the same way (IDE-91) and nothing in it is trusted: the name is made again, and it is saved for you, not into the project, so pasting never changes what others get.
tickets: #290
## IDE-160 a chat can go on in its assistant's own program, Claude Code, Codex or Gemini CLI as you installed it, and back in Chat, in one conversation; one of the two has it at a time, and going back asks first when that would cut something off
Bart (2026-12-30) asked for the mode he knows from the IntelliJ plugin, and picked a terminal in the panel connected to the editor over a plain one. The program is the user's own, with their sign-in and settings: the app passes it only which conversation to go on with, so its mode, model and questions are its own. It is called Terminal, not Code: Code is a view of a file here, and Anthropic doesn't let others name a feature Claude Code. Two programs writing one conversation would split it, so it changes hands. Codex names its own conversations: one begun in the terminal isn't known to Chat, and the chat says so.
tickets: #285

## IDE-161 while a chat is in the terminal the app sends nothing into its conversation: what you ask from a menu is written where you type there, for you to send, and what a flow or another place would send is refused with the reason
What is typed into such a program can be the answer to a question it asks: an Enter from the app could allow a command. So the app never presses it, and writes nothing while an edit waits. The program isn't held by the turns chats of a folder take (IDE-64): it is yours to start and stop.
tickets: #285

## IDE-162 an edit the assistant's program asks about opens over the editor as a diff, yours to change before you accept it; it never covers a file you are typing in, and put off it waits in its chat, which says it needs you
Accepting and changing the edit in the editor is what the link to it is for. Only programs that ask first show one: in Claude Code's auto or accept-edits mode it writes without asking, as in any editor. The program writes the file, not the app, so its own checks and undo hold. The messages are those Claude Code 2.1.358 and Gemini CLI 0.74.1 send; without the link the program works on as in any terminal.
tickets: #285

## IDE-163 a program in the terminal is told of the open file or the lines you selected only while they are included, as Chat's messages are
The same rule and the same button as over the message box (IDE-69). A terminal is told of one place, so of several selected elements it hears of the first.
tickets: #285

## IDE-164 closing a chat, discarding its copy or turning its assistant off ends its program in the terminal
It works in the folder that goes, and nobody would see it any more.
tickets: #285

## IDE-170 Show what's inside files, in Settings, in Project, and in the Files menu, is kept for each project and on at first; off, a file in Files, in Changes and in the changes dialogs is one row with nothing to open
Bart (2026-12-30): "info like 7 inside is not needed - there should be an option to disable this thing - so user won't expand a file. Keep it in project settings because it should affect other file trees"
tickets: #286

## IDE-171 a right-click on the Git log's column names hides and shows Author, Date and Hash, kept for next time; branch and tag names come after a commit's subject
Part of the calmer design Bart approved on 2026-12-30: a narrow log keeps its room for the subject, which is what you read first, and labels in front of it moved every subject to another place
tickets: #288

## IDE-200 every icon on the left and right rails can be moved to the top or the bottom of either rail, those of full views, Projects, Scripts and Settings included: its panel or its list opens where the icon is, and a full view still covers the main area
Bart (2026-12-31): "I would like to move all icons on the rails and change their positions even if they cover the main area. Moving to the left bottom area pins the icon there and pins the panel also to this area - full view panels are still full views". Until then Projects, Git, Tests, Contracts, Agents & flows, Scripts and Settings stayed where they were. A full view's list is there only while the full view is on, so an icon of one in a bottom place doesn't split the panel by itself (IDE-110). Git has no list and still takes the left panel's room. A view opened over the list (the assistant, asked about a failing test) covers it without leaving the full view. None of these icons goes to the bottom panel: it has tabs, not a rail.
tickets: #292

## IDE-201 an icon can be put anywhere among the others by dragging it along a rail or from its menu, and the order is kept: an icon that isn't there now keeps its spot, and a new one follows its usual neighbour
The same message: "change their positions". Tests, plugins and custom panels come and go with the project, so the order holds names, not the icons on screen: another project must not forget where an icon was put.
tickets: #292

## IDE-202 several steps of a flow are selected as on the diagram, with ⇧ or ⌘ and a click or with a box drawn on the empty canvas, and moved, lined up, grouped and removed together, also from the right-click menu
Bart asked for it on 2026-12-31: "select multiple nodes (like on diagram) and group them (if applicable) from the context menu or delete them or move". One step at a time made a change of a big flow a long row of the same presses: https://claude.ai/artifact/CSLCiw7bfTUtjXds9JTjxD
tickets: #294

## IDE-203 only what can run in parallel becomes a group: 2 to 4 agent steps outside a group, not the start, that don't lead to different steps in the same case; otherwise the menu says why, and a step that edits gets its own copy of the project
A group has one way out for each case and can't start a flow, and two steps that write in one folder at once would lose each other's work. The reason stays in the menu, greyed: an entry that isn't there leaves you guessing: https://claude.ai/artifact/CSLCiw7bfTUtjXds9JTjxD
tickets: #294

## IDE-204 every change in the flow editor can be undone and redone, each flow by itself; removing steps asks nothing, says what went and offers Undo; the icons and ⌘Z / ⇧⌘Z do the same wherever the focus is, except in a field you typed in, where the keys are about its words
The editor asked before it removed a group and had no way back from anything else. With several steps removed at once, a way back is worth more than a question: https://claude.ai/artifact/CSLCiw7bfTUtjXds9JTjxD
An icon that turns grey under its own press loses the focus, and a step just added has its name focused: ⌘Z did nothing in both, so undo looked missing (Bart, 2026-12-31: "does not support undo/redo").
tickets: #294, #299

## IDE-205 All changes and Compare have a switch, Hide whitespace changes, off at first and kept: on, files where only whitespace changed leave the window and the others are counted and drawn without it; off, those lines are drawn as changes; a file with comments always stays
Bart (2026-12-31): "I would like to skip whitespace changes in Changes dialog (only from the UI) if the switch is on like gitlab does". Git is read the same either way, only the window leaves them out. Off at first, so the counts are those of GitLab, which also starts by showing them. A hidden file's comments would have no place to be read, so it stays
tickets: #293

## IDE-206 From tickets in the Projects list groups by ticket: the ticket's title and key once, a tracker project's newest first, and under it a row for each project it is checked out in, by the project's name, with the branch only when one project has it twice; a folded ticket says how many of its projects run and need you; the other filters stay by project
Bart (2026-12-31): "when From tickets is selected I would like to have grouped this view by ticket". One ticket often spans several repositories, and by project its title was repeated in each. He picked two-line rows over one-line ones, where long project names were cut.
tickets: #295

## IDE-207 All changes and Compare list every file that changed in the repository, also when the open project is a folder of it; the Changes list holds the project's own files, the ones Commit and Revert take, and says how many more changed outside it
Bart (2026-12-31): "When I have checkout and opened a project that is served from subdir … "All changes" and MR preview dialog should display files that were applied higher - from the git root level". A merge request is reviewed whole, as on its host. The Changes list stays with what its buttons act on
tickets: #302

## IDE-208 a change in the theme editor shows in the whole app at once and is kept only by Save; with changes, another section, a search in Settings and closing it ask first: Keep editing, Don’t save, which puts the theme back, or Save
Bart (2026-12-31): "Changing a setting on the left should ask me if I want to leave the current view without saving". The editor used to store every pick by itself, so there was no way back and nothing to ask about: https://claude.ai/artifact/GNjGRAnnhA6md1RtdwkHgg
tickets: #304

## IDE-210 a theme can be asked of any assistant that is on, in words: it shows in the theme editor and is stored only by Save; another ask changes only what it is about, one Undo takes that back, and colours picked by hand stay
Bart (2026-12-31): "if AI is enabled I would like to have an option to create a custom theme with AI". He picked step 1 of the plan (words first; pictures and light and dark pairs later): https://claude.ai/artifact/RP3p2wropc14bbunHzFNSa
tickets: #306

## IDE-211 of an assistant's answer only a name, a shape and plain colours are used: what can't be read or told apart goes back to it once, then the app moves what still can't be read and says which; it is sent the wish and the theme, nothing of a project, and needs none
The same shape as custom panels: the assistant writes data and the app decides what is used. The checks run in the window, since the colours' rules are the design system's, which neither the server nor the schema may import. A theme is of no project, so it is asked in an empty folder and works in Restricted mode
tickets: #306

## IDE-209 a right-click on either rail, on an icon or beside them, offers New panel…: the panel an assistant makes, or a ready-made one, opens in the place that was clicked, the top or the bottom one of that side
Bart (2026-12-31): "how to add AI generated panel? I would like to do it by also clicking on the rails and see context menu with such option". New panel… was only in Agents & flows and in a panel's own menu. It opens where the click was, because the rail is where an icon's place is seen (IDE-114).
tickets: #305

## IDE-212 a notification a flow sends shows in every view, under the flow's name, and opens its run; several wait in line, the app's own messages take none away, one that says something is wrong stays until you close it and the time of the others counts only while the window is in front; in the background it is a system notification too, under the setting that covers waiting assistants
Bart (2026-12-31): "I would like add to Flow new event - Send in-app notification". The app's own message is one slot for 7 seconds, counted also while the window is hidden, so a flow at night would be missed. The flow's name is over the words so that a flow someone shares can't speak as the app. One setting for everything that reaches you in the background, by the standing rule to combine what is alike. Plan: https://claude.ai/artifact/Lfxn7T4CVcFfVGUV1kDCYq
tickets: #307

## IDE-213 a notification changes nothing else in a flow: the run ends as it would without it, and the next step is told what the step before it said
An action's result decides which connection is taken and how the run ends. A notification that counted as done would turn "the review failed, tell me" into a run that passed, so three failures in a row would never turn the flow off (IDE-21), and would put its own words in place of the review's findings (IDE-124).
tickets: #307

## IDE-214 what flows told you is kept behind the bell in the status bar, newest first and across a restart, the last hundred until you clear them; it counts the ones you haven't seen, and isn't there while there are none
Bart (2026-12-31): "also add a list of past notifications … It is worth adding if they get missed in use". Only what flows send is kept: the app's own short messages are about what you just did. It is in the status bar because it has to be found from every view, and hidden while empty, as LOOK-R33 asks.
tickets: #307

## IDE-215 Overview, a full view, is a map of every checkout the Projects list knows: a ticket is a frame round the projects it is checked out in, one without a ticket is a card of its own in no group, and a card says its branch, what changed, its request, what runs there and what its assistant does
Bart (2026-12-31): "full view panel - overview - … diagram that holds everything we have in projects grouped by tickets", and on the design: "no ticket project should not be grouped". Variant A of https://claude.ai/artifact/EV3hjxLdZoue8k2nKB2iab. It reads the Projects list's own model, so the two never disagree
tickets: #308

## IDE-216 a click on a card of the Overview shows what changed there beside the map, and on a ticket what changed in each of its projects, without opening any: a worktree's since its branch started, commits included, a main checkout's since its last commit, and it says which
Bart (2026-12-31): "If I click on it I see what has changed". A ticket's work is mostly committed, so only what isn't committed would show next to nothing
tickets: #308

## IDE-217 the Chat beside the Overview's map is the project's own chat, whichever project is open: a message sent there runs in that project with its own mode, assistant and queue, and the open project's chat stays as it was
Bart (2026-12-31): "I want to A also add AI chat". It is the same conversation as in the project, not a second one, so nothing has to be carried over when the project is opened
tickets: #308

## IDE-218 a ticket's Chat in the Overview lists its projects' chats, and one message goes to each project picked under To, as a message of its own in each
Part of the design Bart picked (2026-12-31). A ticket has no chat of its own: an assistant works in one folder, so each project gets the message and answers for itself
tickets: #308

## IDE-219 the Overview's right-click menus are about what was clicked, a card, a ticket, the map, a file or a chat; what a ticket's menu does to several projects at once and can't be taken back, Commit and Remove worktrees, asks first with the projects to pick from, and a worktree with changes that aren't committed is kept until it is ticked again
Bart (2026-12-31): "also suggest context menu for these", then "build A" with these menus drawn. The projects are named because a ticket's menu doesn't show how many folders it reaches
tickets: #308

## IDE-220 a card dragged on the Overview's map stays where it was put, also after a restart, until Arrange again; the others keep their places when an assistant or a script starts
A map is found by place, so nothing on it may move by itself. The columns are chosen from what a card always has, never from its status
tickets: #308

## IDE-221 the desktop app's menu bar has a Panels menu: the side, right and bottom panels, every view and full view that has an icon, a plugin's and your own included, and the bottom panel's Problems, Usages, Scripts and Terminal, each checked while it is on screen; a click shows it where it lives, or hides it as its icon does
Bart (2026-12-31): "menu to macos where I can hide/show panels". The menu bar had only some of them, spread over View and mostly without a mark. A menu of its own, so there is one place; showing and hiding is the same code as the rails' icons (lib/panelToggles.ts), so the two never disagree
tickets: #308
