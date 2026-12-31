# Changelog

What changed in Pervidere, newest first. The app shows these entries in What's new after it
updates. Every PR bumps the app version (packages/desktop/package.json) and adds its entry here:

```
## 0.1.61
- New: Title in the user's words (#123)
  One to three lines of detail, optional.
```

`New:`, `Better:` and `Fixed:` are optional tags; `(#123)` names the PR.

## 0.8.187
- New: Overview, a map of all your projects by ticket (#308)
  A ticket is a frame round its projects, with what runs, who works and what waits for you on each card. A project without a ticket is a card of its own.
  Click a card for its changes and its chat, a ticket for those of all its projects, without leaving the project you have open.
  Right-click a card, a ticket or the map for the rest, such as one commit message for every project of a ticket.
- New: A Panels menu in the Mac's menu bar shows and hides every panel (#308)
  Side, right and bottom panels, each view and full view, panels from plugins and your own; what is on screen has a check mark.
  Explorer, Changes, Claude, Scripts, Terminal and the like moved there from View.

## 0.8.186
- New: Flows can send you a notification (#307)
  In a flow: Do › Send notification, with your message and its kind. It shows in every view, opens the run, and never holds the flow up.
  The bell in the status bar keeps the last hundred, and counts the ones you haven't seen.
  In the background it is a system notification too: Settings › Assistants › Notify me while Pervidere is in the background.

## 0.8.185
- New: Ask an assistant for a theme (#306)
  Settings › Appearance › New theme with Claude, Codex or Gemini: say how it should look, and it shows in the whole app. Save keeps it.
  In the theme editor, say what should change; colours you don't mention stay, and Undo takes the last change back.
  The app checks that text and code can be read, and says which colours it had to move.

## 0.8.184
- New: Right-click a side bar to add a panel an assistant makes for you (#305)
  New panel… is in the menu of every icon and of the empty part, on the left and on the right.
  The panel opens where you clicked: that side, in its top or its bottom place.

## 0.8.183
- Better: Messages at the bottom of the window follow your theme's colours and shape (#303)
  The icon says whether something was done, is worth knowing, needs care or failed; a failure's whole card is red.
  The four colours are yours to set in the theme editor, under Notifications. Right-click a message to copy it.
  Copying something no longer shows a message, unless it didn't work.

## 0.8.182
- New: Dialogs can be made wider and taller (#304)
  Drag a side, the bottom or a bottom corner. Each dialog keeps its size; a double-click on the edge resets it.
- Better: A dialog's buttons are always in view at its bottom (#304)
- Better: The theme editor has Save and Cancel (#304)
  Colours still change in the whole app at once, but are kept only when you save.
  Going to another setting or closing Settings with unsaved changes asks first.

## 0.8.180
- Better: All changes and Compare show every changed file of the repository when you opened a folder inside it (#302)
  Comments on those files in a pull or merge request are shown too, and you can write them.
  The Changes list keeps to the open folder, as Commit and Revert do, and says how many files changed outside it.

## 0.8.179
- Fixed: A new worktree of a trusted project no longer asks if you trust it (#301)
  It follows its project from New worktree, from a ticket and from a chat, also when their assistant files differ.
  Restrict the project and its worktrees are restricted too. You can still restrict one worktree by itself.

## 0.8.178
- Fixed: Show diff is there for every file marked as changed, and only for those (#300)
  A file an assistant changed and committed had an M and no Show diff. Now the diff is there, against the chat's start.
  A diff left open goes back to plain code once its changes are committed or reverted, instead of saying "no changes".
  Files you changed yourself have their letter on the tab too.

## 0.8.177
- New: Pick the shape of a theme: Simple, Round or Cut (#297)
  Simple is square, Round is rounded, Cut is what you have now. Tabs, switches, buttons, fields, messages and dialogs follow it.
  Settings > Appearance: make a theme with New theme, or edit yours, and pick Shape. It is saved with the theme and its file.
- Better: Tabs stand 3px under the top of their bar, in every theme (#297)
- Fixed: The selected tab's cut edge follows your theme's accent, not the diagram's blue (#297)
  It stayed blue in a dark theme with an accent when Diagram colours was Tinted, High contrast or Slate.
  Selected rows and focus outlines had the same blue, and follow the accent now too.

## 0.8.176

- Fixed: undo and redo in the flow editor work from the keyboard everywhere (#299)
  - ⌘Z and ⇧⌘Z did nothing right after a press on the Undo or Redo icon, and right after adding a step
  - in a field you typed in, ⌘Z is still about the words

## 0.8.174
- Fixed: A flow's review no longer asks before each file search in its own worktree (#298)
  When the project is one folder of a monorepo, Claude reads the rest of that worktree, node_modules too, without asking.
  Writing outside the project, commands, and reading outside the worktree still ask.

## 0.8.172
- Better: From tickets in Projects groups the list by ticket (#295)
  Each ticket has its title and number once, with the projects it is checked out in under it, newest ticket first.
  Right-click a ticket to open it, copy its key or title, or ask about it; a folded one says what runs and needs you.
- Fixed: A stray "0" in Projects on a worktree with no commits ahead or behind (#295)

## 0.8.171
- Fixed: A right-click on a link in a project's card opens its menu over the card, not under it (#296)
  The merge request, the ticket and a running script's address each have their own menu there; the rest of the card has its row's.

## 0.8.170
- Fixed: A merge request shows the files it changed, not the ones its target branch got since (#293)
  It is counted from the branch it goes into as that is on GitLab or GitHub now, not from an older copy on your computer.
  Branches, Changes against the base branch and the Git log count from the same point.
  Files where only whitespace changed are listed too, as GitLab lists them.
- New: Hide whitespace changes, a switch in All changes, leaves out files and lines where only whitespace changed (#293)
- Better: All changes lists only what changed; Add files on its diagram draws files that didn't (#293)
- New: In Code in All changes, a long file starts with its first 300 lines and a Show all (#293)
- New: Collapse and open each file in Code in All changes; lock files start collapsed (#293)
  Right-click a file's header to collapse or open all of them.

## 0.8.169
- New: Select several steps in the flow editor, and move, line up, group or remove them together (#294)
  ⇧ or ⌘ and a click, or ⇧ and a drag for a box; right-click one of them for the menu, which says why when they can't run in parallel.
  A group can be taken apart again with Ungroup.
- New: Undo and redo in the flow editor, with ⌘Z and ⇧⌘Z (#294)
  Removing a group no longer asks first: it says what went, with Undo beside it.
- Better: The flow editor's panel, connections and toolbar are calmer (#294)
  The panel shows the flow or the selected step, one setting on a line, and under Goes to what happens in each case.
  Connections go round the steps at right angles, with words only for a condition or a limit; click one to edit it.
  The toolbar has the kinds of steps by name, what starts a flow is under Start, and Arrange and Run now have menus.

## 0.8.167
- New: Move any icon on the left and right bars (#292)
  Drag an icon along its bar or to the other one, or right-click it: Move to, Move icon up, Move icon down.
  Projects, Git, Tests, Contracts, Agents & flows, Scripts and Settings move too. Tests' list, for example, then opens where its icon is, and Tests itself still fills the main area.
  "Reset all view locations" puts everything back.

## 0.8.166
- Fixed: A flow no longer ends when you ask for changes at a question that only has an Approve connection (#291)
  What you write goes to the step that can make the changes, and the question names that step before you answer.
  The step also gets the findings the question was about, not only your answer. Flows you already saved work this way too.
- Fixed: When a git hook refuses a commit, you see what the hook said (#291)
  In a flow it is under the failed step, and the next step gets it too; the Commit dialog shows the end of a long output.
  Hooks now find npx, node and pnpm as in your terminal, also when the app is opened from the Finder.
- Fixed: A long conversation no longer pushes the assistant panel's title out of view (#291)
- Better: The flow editor's right panel can be made wider or narrower by dragging its edge (#291)

## 0.8.165
- New: Custom panels get buttons for the app's commands, sharing in a project, and six ready-made panels (#290)
  A button runs a command of the command palette (never commit, push or delete); running tests or contracts needs a trusted project.
  A project's panels are listed under From this project until you show them; copy a panel and paste it in another project.
  New panel offers My day, Review queue, Before I push, My tickets, Branches to tidy and Quick switches, added with one click.

## 0.8.164
- Better: Every dialog has one look, and Settings, Commit and Compare are calmer (#289)
  Settings has one short sentence per setting, the rest in its tooltip, and "Find a setting".
  Commit lists the files as a tree or flat, and its folders fold.
  Compare's options are in a bar over the diagram, no longer on it.
- Better: The status bar shows only what changes or needs you (#289)
  Right-click it to pick what it shows. The keys of a view are in Help › Keys for This View.
- Better: Scripts and their output have one bar and one filter row (#289)
  When a port is taken, "Free port" is right there.
- Better: More room for answers in the chat, and one message box with its tools in it (#289)
- New: A click on your pull request in the top bar opens it in Compare (#289)
  With ⌥ it opens in the browser.

## 0.8.163
- Better: A calmer Git log, Tests, Contracts and Agents & flows (#288)
  What is fine is a green icon; only what is wrong, isn't proven or waits for you has a word, in its colour.
  Run, Debug, Compare and the other buttons stand over the details, and a file and line is a link.
  Right-click the Git log's column names to hide Author, Date or Hash.

## 0.8.162
- New: A panel you ask an assistant for can hold switches from Settings, for example "wrap long lines" (#287)
  Each is the setting itself, under the name Settings has for it: change it in either place and both agree.
  14 settings of how the app looks and what it tells you can be in a panel.
  Bypass mode, tests without asking, the update check and the like stay in Settings only.

## 0.8.161
- Better: Calmer text, Files and Projects (#286)
  Four text sizes instead of some thirty, and no titles in capitals only.
  Files shows what you haven't committed yet in green and orange, without counts; Show what's inside files, in Settings › Project, leaves each file one row.
  Projects: ticket and pull request on every worktree's second line, its running script and who asks on the first; the rest is in a card with links and Copy.

## 0.8.160
- Fixed: Show diff shows the changes of every file (#284)
  In the Call tree and Render tree it shows the diff in the tree: calls and elements that are new, changed or gone.
  The diff no longer stays empty while an assistant's changes are on screen, and opens at a change far down a long file too.
  A click on a deleted file in Changes shows what was in it. The row over a file names only its path, so Show diff keeps its place.

## 0.8.159
- New: Claude Code, Codex or Gemini CLI itself, in the assistant's panel (#285)
  Terminal, beside Dock, runs the program you installed, going on with the same chat; Chat in its place brings you back.
  Claude's and Gemini's edits open over the editor as a diff to change, accept or reject, when they ask before editing.
  They also know the file or lines you include, and Claude Code the errors the app sees in a file.

## 0.8.158
- Fixed: Plugins you turned on, Jira too, and your other settings stay after a restart or an update (#283)
  The app read them before they were loaded, so each start began with the defaults.
  Jira and Linear also stay on when an update changes them, and ask again only when they want more access.

## 0.8.157
- New: A panel you ask an assistant for can list your Jira and Linear tickets, for example the ones in review (#280)
  Turn Jira or Linear on in Settings › Plugins, then ask by your own status, project or "mine"; a ticket opens in the app.
  The plugin only gives rows, which the app checks and draws; a table too wide for its panel stacks its rows.
  The assistant is told the names of your statuses and projects, never a ticket.

## 0.8.156
- Better: On a Mac the window has no white title bar any more (#282)
  The red, yellow and green buttons are in the app's top bar, in your theme's colours; drag the window by any empty place in that bar.
  The Live preview's own window has a thin bar with its name, in the same colours.

## 0.8.155
- Fixed: Your own commit is no longer announced as news from main, and menus stay open while a file loads (#281)
  After Commit and push on main, What changed could say "main brought 1 new commit" about the commit you just made. It now lists only what others brought.
  A right-click menu opened right after the start no longer closes by itself when the code appears.

## 0.8.153
- Better: New and deleted files have no change marks beside the scrollbar (#279)
  Everything in them changed, so the marks said nothing. Files you modified keep theirs, in Code, Call tree and Render tree.

## 0.8.152
- Better: Changes, the trees, the Diagram, the Live preview and Details show less at once (#276)
  Changes has its buttons above the files: Commit, with Commit and push under its arrow, and All changes. One Revert button says what it puts back.
  The Diagram and the Live preview no longer cut off tools in a narrow panel, and the Call tree has a Filter button.
  Details start short: closed lists say in one line what is in them, and the ones you open stay open. Show in is one icon beside Copy.

## 0.8.151
- Better: Switching projects keeps the view you are in, and the top bar lists worktrees
  In Code you stay in Code, in the call tree you stay there, with the same side view and the same panels on the right, whether you switch from the top bar, the Projects panel or the keyboard.
  The project button in the top bar opens the Projects list: repositories with their worktrees, tickets and pull requests, with search, New worktree and Clone repository. ⌘O then Enter goes back to the project before this one.
  A project you closed no longer comes back by itself when its reading in the background ends.

## 0.8.150

- Fixed: search (⌘P) finds the files .gitignore ignores, such as .env.local, generated code or dist (#278)
  - They say "ignored" and come after your project's own files that match as well. Recent files (⌘E) keeps them too.
  - Left out: node_modules, tool caches such as .next, and worktrees kept inside the project.

## 0.8.148

- New: each side panel has a top and a bottom place, so you can keep, say, Projects on top and your own panel under it (#269)
  - Right-click a view's tab or icon, Move to: Left top, Left bottom, Right top, Right bottom or the bottom panel; or drag it there. With nothing in a bottom place the panel is one view at full height.
  - A view opens where it lives, so the one you keep below stays while you switch the top. On the rails the views of the top place come first, then a line and the views of the bottom place, so an icon's position says where it opens; a half-filled hexagon marks the two on screen. The rails keep every icon when a panel is folded.
  - The right panel works as the left one: a title over its view in place of the tabs, and its icon rail stays at the window's edge to switch views. Its Split button is gone (a split you had is kept: its lower view now lives in Right bottom), and the Projects list has the collapse button too.

## 0.8.147
- Fixed: The Live preview moves to its own window again in the desktop app
  "Move to a New Window" did nothing since 0.8.98.

## 0.8.146
- New: claude.ai designs open in a window of the app, and Claude can build from them
  A link to a design in the chat opens in its own window, where you view, edit and comment on it. You sign in to claude.ai there once.
  Right-click the link for "Build this with Claude": it reads the artboards themselves, not a picture of them. It needs a claude.ai sign-in in Claude Code, not an API key.
  Claude only reads designs from the app; it publishes and changes nothing there.

## 0.8.145
- Better: Lite mode is now called Dock, with no box around "+ Include" (#274)
  The button in the assistant's panel and the command in ⌘P say Dock. If you had Lite on, it stays on.
  What goes along with your message (the file you point at, attachments) sits straight over the editor.

## 0.8.144
- New: Change marks beside the scrollbar in Code, Call tree and Render tree (#272)
  Green is added, yellow changed, red removed, each at its place in the whole file or tree. Point at a mark to see what changed, click it to go there.
  A hollow mark in a tree is a closed branch with a change inside.
  Right-click a mark for the previous and next change, and for what you can do with this one.

## 0.8.143
- New: Paste a link in Compare, and a calmer top bar (#270)
  Paste the link of a pull request, a merge request or a branch of the open project: it is compared at once with the latest main or master from origin.
  Search and Compare are icons, and each opens right under its icon. ⌘P opens the search in the same place.
  Fixed on the way: reading a branch's newest commit no longer moves your origin/ branches.

## 0.8.142
- New: JSON files show where you are in them, as YAML files do (#271)
  The breadcrumb goes on after the file's name with the keys and list items around the caret: click one for what stands beside it, right-click to copy its path.
  Scrolling keeps the lines of the keys you are inside on top, up to five.

## 0.8.137
- New: Select several files in the Files tree, and copy them from one worktree to another
  ⌘-click (Ctrl-click on Windows and Linux) or ⇧-click picks files and folders, ⇧↑ / ⇧↓ does it from the keyboard, with the diagram open or not.
  Drag them onto the diagram, or right-click to add, cut, copy, duplicate or delete them all, or to ask an assistant about them.
  Copied or cut files paste into another project or worktree after you switch to it.

## 0.8.136
- New: One filter row in every panel, bars of one height, and Comfortable or Compact (#266)
  A panel's filters are in the Filter button inside its search field. It names the filter that is on, or counts them, and × puts them off.
  Choose Comfortable (the default) or Compact in Settings › Appearance › Density. It changes the height of bars, rows and code lines; the text keeps its size.
  Flows / Agents / Skills, Folders / Tags and the pull request lists are flat tabs in the bar, and Tests counts passed in green and failed in red.

## 0.8.135
- New: The message box suggests what to write next
  After an answer the empty box shows a likely next message in gray. Press Tab (or click Tab) to put it there, then change it or send it; Esc dismisses it.
  Works with Claude, Codex and Gemini, from the second answer in a chat. For Codex and Gemini it takes a small extra request.
  Turn it off in Settings › Assistants › Suggest the next message.

## 0.8.134
- New: Ask an assistant for a panel of your own, such as "my open merge requests and what waits for my review"
  Agents & flows has Panels: say what you want and Claude, Codex or Gemini writes it; it becomes a side view you can move left, right or below.
  A panel can show merge requests, branches, changed files, test results and scripts as lists, tables and counts; rows open in the app.
  A panel is a short recipe the app checks and draws, with no code or web addresses in it, kept in the project or for you.

## 0.8.131
- Better: Error messages say what is wrong and what to do
  About 300 short messages like "scope must be project or user" were rewritten in plain words.
  Each says whose mistake it is (the app's, a plugin's, a file's, or something you typed) and the next step.

## 0.8.130
- Better: "Connect requests" is where the requests are, and proposals wait for you
  The call tree's bar, the Endpoints head, a request's menu and the command list offer to connect all untold requests at once.
  What an assistant proposed is kept until you review it, also after another project was opened or the app was closed.
  Fixed: asking failed when very many functions led to one request, and its messages now say what is wrong and what to do; {…} on a backend's row opens the row.

## 0.8.129
- New: Close a chat from its tab
  Press × on the tab, middle-click it, press Delete, or right-click › Close. The chat disappears and its conversation is in Main's History.
  You are asked first only when it is still working, has messages waiting, or has its own copy of the project.

## 0.8.127
- Better: The code font applies everywhere the app shows code
  The font picked in Settings › Editor › Code font is also used by the Call tree and the Render tree, diffs, search results, pop-ups, Details, code in the chat and in Markdown, and test snippets.
  Scripts output and the Debug console follow it too, like the Terminal.

## 0.8.126
- Better: The window stays live while a project loads or is read again
  Typing, scrolling and clicking go on: the project's data is read in the background and arrives in small pieces.
  The file tree, the routes and the other panels are made ready before the project is shown, and share that work.

## 0.8.125
- Better: A C# backend's requests go on through MediatR and generic repositories
  A message sent with `mediator.Send(…)` leads to the class that handles it.
  A call on `IRepository<Order>` shows as a call to the Order table.

## 0.8.124
- New: A backend written in Java, Kotlin or C# shows its endpoints, and a request goes on through its code to the database
  Spring, JAX-RS, Micronaut, Ktor, ASP.NET controllers and minimal APIs; Spring Data, JPA, Exposed and EF Core tables.
  A call is followed where the type it is made on is written; where it can't be told, nothing is guessed.

## 0.8.123
- Fixed: Loading a project no longer freezes the app
  The search for requests the code doesn't tell held the window for a second or more after every read of a big project, also after each saved file. It now runs a bit at a time.
  Projects are read beside the app's server, so saving, opening files and the terminal answer meanwhile.
  A project where nothing changed is read once, not twice, when the app starts.

## 0.8.122
- New: Connectors tell you when the code changed under them
  A connector whose function changed, or whose quoted line moved, says "check it" beside its request. Say it's still right, or have an assistant check it again.
  Backends lists the connectors whose function is gone or that the code has made needless, to remove.
  After the project is read again, new requests that end in a shared client are counted and offered to an assistant. Nothing is asked until you click.

## 0.8.121
- New: Ask Claude, Codex or Gemini what a request is
  A request that ends in a shared client has Ask… on its row and in its menu, and Backends offers to connect all such requests at once. The assistant reads the project and changes nothing.
  The app looks up every line the assistant quotes and drops what isn't there. You tick what to keep in a review; only that is saved, marked with who told it.
  It works as the skill connect-backend says, which you can replace with your own. The Call tree also stays open when the project is read again.

## 0.8.120
- New: Say what a request is where the code doesn't tell it
  A request that ends in a shared client, such as `GET {input}`, has Set it… on its row and in its right-click menu: the method, the address and, if you like, the backend's endpoint.
  It's kept with the project in `.pervidere/connectors.json` and shown as set by hand in the Call tree and Endpoints, only on the ways through the function you chose.
  The Call tree stays open as it was when a request changes.
## 0.8.119
- New: Pick the code font from a list
  Settings › Editor › Code font lists the fonts installed on this computer, the fixed-width ones first. Right-click the row to go back to the app's font.

## 0.8.118
- New: Group files by shared name in the Explorer (#252)
  Components like HoldingGallery and HoldingSearch fold into one Holding… group and read as Gallery and Search. Names in it that start alike get a group of their own.
  A group's name stays at the top while you scroll through it. Turn it on with the button in the Explorer's bar, or by right-clicking the Files section.

## 0.8.117
- Better: Projects shows what is running at a glance
  Everything that runs is on top of the list with its script and port, also in closed projects. Click it for its output, or stop it right there.
  Its row has the same green label, a folded repository says how many run, and Running is a new filter. The word "Open" is gone.
  The green is a theme colour: Running now, under Projects.

## 0.8.116
- Better: Requests of a generated API client show their real address in the Call tree and Endpoints
  A client made by openapi-generator (and ones shaped like it) no longer ends in GET '{input}': each method shows its method and path, with the base address its client is made with.
  Calls through what a function of the same file gave back, such as `const { bookingApi } = await Api.initialize()`, are followed into the class.

## 0.8.115
- Better: Installing packages is suggested only when a script failed because of them
  A script starts at once, without the question about packages. If its output blames a package that is missing or outdated, the Scripts tab says which one, with Install and run again.
  Settings › Project › Packages can still install them first every time, or never suggest it.

## 0.8.114
- Better: Choosing a backend's folder is enough to add it
  Its repository, name and place in the repository are filled in from git. The repository is optional: a folder that isn't in git works too.
  What its addresses start with is under More options, needed only when the project has more than one backend.
- Better: Say which backend answers a request by picking one you already added
  This project's backends come first, then the ones of your other projects. Adding a new one is the extra choice.

## 0.8.113
- Fixed: The Call tree starts again where you ask it to (#247)
  A double-click, Focus call tree here and a press on a caller did nothing. The file's name in front leads back.
- Fixed: Open App Root in the Render Tree works for apps that start in a file such as main.tsx (#247)
  It opened the file's code and said there was no render tree.

## 0.8.112
- Better: Callees and Callers in the Call tree look like Code, Render tree and Call tree above them (#246)
  They keep their place at the right end of the row, and a right-click has both, Expand all and Collapse all.
- Better: The Call tree has more of the editor's colours (#246)
  Functions, parameters, defaults, objects and the filled in parts of an address each have the colour your theme gives them in Code; a class reads new Name(…).
- Fixed: Line numbers in the Call tree take one width, so the levels line up (#246)
  The number at the left is the line of the call. After a file's name is now the line where the function is written; press it to open it.

## 0.8.111
- New: Markdown files open as a page to read (#245)
  One switch, Read, Split and Code, replaces the two that stood side by side. SVG files have Picture, Split and Code.
  The page has its headings at the right, code in the editor's colours with Copy, and what a file says between --- lines at its top as a table.
- Better: In Split, a Markdown file's page and source scroll together (#245)

## 0.8.110
- New: Answer scripts that ask you something (#244)
  A script that uses inquirer or another prompt opens its own screen in the Scripts tab: type, pick with the arrows, press Enter.
  A script that waits for you says so in the list and the status bar. Terminal, beside Raw, shows any script's screen.
- Better: Spinners and progress bars take one line in a script's output (#244)

## 0.8.109
- Better: A thread you discard is grayed out at once (#243)
  Its tab and its copy in Projects say Discarding… and can't be opened while the folder is deleted; the project shows Main meanwhile.
- Fixed: Discarding a big thread no longer stops after two minutes with its folder half deleted (#243)
  It also starts deleting right away, without reading the thread's changes first.

## 0.8.108
- Fixed: Checking for updates no longer runs into GitHub's hourly limit
  The app reads a small file published with each release instead of asking GitHub's API, which counts everyone on your network together.
  If the check is refused, install this version from its DMG once.

## 0.8.107
- Fixed: Review project trust opens for every project, and the Mac app updates again (#241)
  0.8.105 and 0.8.106 were never released for the Mac, so a project with linked or many assistant files stayed blocked. This version has everything from both.
- Better: A project is asked about its trust once (#241)
  Open it again and there is no question, also after a restart. Review project trust in the bottom bar opens it whenever you want.
- New: Pick the effort under the message box (#241)
  From Low to Max, kept for the conversation; new ones start from Settings › Assistants. Codex goes up to Extra high, and Gemini has no such setting.
- Better: The usage ring is under the message box (#241)
- New: Run a flow from the message box (#241)
  The flows menu replaces "Repeat until a check passes". Pick a flow and your next message is its task. Repeats you saved are in the menu, ready to save as flows.
  New flow can start from "Fix until a check passes".
- New: A Manual start for flows (#241)
  A flow can have it beside another start, a commit for example, so it runs by itself and when you ask.
- New: A flow's question shows over the message box (#241)
  Approve it there, or write what should change and send. It works for flows that run outside the chat too.

## 0.8.106
- Fixed: A flow that runs in its own copy can commit there again (#240)
  It stopped at its Commit step when the project had flow or agent files that aren't committed, or that git ignores.

## 0.8.105
- Better: Restricted mode explains itself (#235)
  A dialog asks when a project or a backend's code opens, and when something you do needs trust. It says why, what works without it, and lets you trust the project or stay restricted.
- Better: A project you trusted stays trusted (#235)
  Also after a restart, and when its flows, agents or other assistant files change. Restrict it again from Trusted in the bottom bar.
- Fixed: Projects with linked or many assistant files can be trusted (#235)
  Review project trust did nothing for them. The review now names the links and where they lead.
- Fixed: The code of a backend in another repository opens again (#235)
- Fixed: Lite works again wherever the assistant's panel is (#235)
  It did nothing when the panel was the only view in its sidebar, was moved, or shared a split. The panel and the floating box never show together now.
- Better: The assistant is on the right by default, with no icon in the title bar (#235)
  Its tab, the folded sidebar's icon and the shortcut open it.
- Better: Only panels collapse, not the views inside them (#235)
  Left, right and bottom each have one collapse button. The Details and the chat have no collapse or x of their own, also when you move them beside Scripts.

## 0.8.104
- New: A running flow shows in the top bar, wherever you are (#239)
  It says the step it is at, when it needs you, and how it ended. Click it for the steps, Stop and Take the changes; you can answer its questions there.
  It also shows a flow of another project. A flow that starts by itself opens its card for a few seconds, and tells you outside the app too.
- Better: You choose whether the chat gets the file you have open (#239)
  "Include" over the message box is off at first. Press it and what you have open or selected goes with your messages, until you press it again.
- Better: A flow's runs have their own column in Agents & flows (#239)
  Click a flow to list its runs. Double-click it, or press Open flow, to edit it.
- Better: The ticket and the PR in the top bar look the same, and Search is on the right (#239)

## 0.8.102
- Better: The chats in the side panel look like Code and Render tree
  They are flat names with a line under the current one, below the Details and assistant tabs.

## 0.8.101
- Better: A new thread is another chat in the folder you have open (#234)
  It no longer makes a worktree of its own. When another chat is working in the folder, your message waits for it, or you can do it in a new worktree.
- New: Ask for a worktree in the chat (#234)
  Say "do this in a new worktree" and the app makes it, opens it and goes on there. Claude, Codex and Gemini can all do it.
  It is trusted like its project when their assistant files are the same. Otherwise the task waits in the chat until you trust the folder.
  The Projects list marks these worktrees, and the tooltip names the chat.
- Fixed: A project closed right after you came back to it stays closed (#234)

## 0.8.99
- Fixed: In-app updates are available again for ad hoc macOS builds.
  This release includes the security changes from 0.8.98, which was not published.
  Apple Developer ID signing and notarization are still pending.

## 0.8.98
- New: New projects open in Restricted mode. Review the project before running its tools or assistants.
  Git addresses, project files, imports and saved preview logins have tighter checks.
  Desktop updates require a verified publisher. Agent activity logs omit message content.

## 0.8.97
- Better: Long paths in the assistant's chat fit on their line (#233)
  Folders in the middle become "...", so the start, the file name and the line stay in sight. The tooltip has the whole path.
  A wider panel brings folders back, and copying the text copies the whole path.
- Better: Keys in quotes have their own colour in JavaScript and TypeScript (#233)
  They are coloured as in JSON, so a list of translations reads as keys and values. Changes and search results do the same.

## 0.8.96
- Fixed: The line number column in Code keeps its width while you scroll (#232)
  It moved the code sideways when the caret's line, a fold arrow, a test or a coverage mark came into view.

## 0.8.95
- Better: Clearer folding arrows in the code editor (#231)
  They are the app's chevron icon now. Folded code has a coloured tile beside its line number, and says how many lines it hides.
  Right-click an arrow to fold, unfold, fold all or unfold all.

## 0.8.94
- Better: Show code and Show file code open the file in the Code view (#230)
  The separate code window is gone, so a file's code is in one place. A line number, a card's code button and a diff's Open in Code go there too.
  All changes and the diff of an element stay in their own windows.
- Fixed: Show details always shows the details (#230)
  It opens the folded sidebar, and brings the Details in front of the assistant's tab. An element already picked no longer gets unpicked by it.
- Better: The Code, Render tree and Call tree switch sits on the file's own path row (#230)
  Every view has its name, the one you are in is underlined, and the file tabs start at the left edge.
  In a narrow editor only the current view keeps its name.
  Code now has the {} icon and the Render tree </>.

## 0.8.93
- New: Agents & flows, one place in the left bar for agents, skills and flows (#229)
  One search looks through the names, IDs and descriptions of all three. Pin what you use most; the rest is A to Z.
  Every row says Project, User or Built-in, and you can list only one of them.
  Agents and skills open on a page of their own. The chat keeps the agent picker, and / for skills.
- New: Agents, skills and flows have a name in your own words (#229)
  Write any name, with spaces: the ID is filled in from it, and you can change it before you save.
  What you have now keeps its name as the ID, and you can give it a friendlier name with Edit.
  Every row says Project, User or Built-in, in the flows list too.

## 0.8.90
- New: Ask any of your assistants from every menu (#228)
  With several on, each "Ask…" menu also has "Ask another assistant" with Claude, Codex or Gemini.
  New threads, questions about a change, contracts and flow drawing let you pick who does it.
  Messages, Jira and Linear no longer say Claude when they mean any assistant; the two plugins ask for your review once.

## 0.8.89
- New: YAML files fold, have their colours, and show where you are in them (#227)
  The breadcrumb goes on after the file's name with the keys and list items around the caret: click one for what stands beside it, right-click to copy its path.
  Scrolling keeps the lines of the keys you are inside on top, up to five.
  YAML has its own row in Settings › Editor colours.

## 0.8.88
- Fixed: Contracts show the error when a test can't run (#223)
  A missing package or a runner that doesn't start is named over the list and beside the line, with Install packages and Show output.
  Bun's own errors for a test file that doesn't load now show in Tests too.
- Fixed: Fold arrows of the code editor no longer show through Contracts, Tests, Flows and Git (#223)

## 0.8.87
- Fixed: The address suggestions in the Live preview are no longer hidden behind the route bar (#221)
  Pages, recent addresses and dev servers show in full over the page, also in a narrow panel.

## 0.8.86
- Fixed: Comments no longer show in the Markdown preview (#226)
  Markers such as `<!-- BEGIN:nextjs-agent-rules -->` are hidden, also when a comment has several lines.
  Comments inside code still show, and so does one that isn't closed yet.

## 0.8.85
- Fixed: Buttons and answer fields take their colours from the theme (#225)
  Cancel, Remove and other outlined buttons have a visible edge in every theme.
  The field for your own answer no longer has a reddish grey background when Claude asks something.
  Send, Stop and the other buttons in the message box are cut like the box.

## 0.8.82
- New: The open file shows the contract lines about it, and whether they hold (#224)
  A chip by the file's path in Code lists what its tests prove and the rules of its folder.
  An import that breaks a rule says so on its own line.
  Line numbers no longer drift below a failed test's message.

## 0.8.81
- New: Tag contracts and group them by topic, whatever folder they are in (#222)
  Switch the Contracts list from Folders to Tags; a tag shows its contracts and lines from the whole project.
  A contract or a single line gets tags from its right-click menu, or from “tags: payments, refunds” in the file.
  A folder's lines group by tag too, the search finds tags, and the assistant can tag a whole project for you.

## 0.8.78
- Better: Ask why, and the assistant looks the reason up itself instead of getting a guess (#220)
  The app no longer picks reasons by the words of your question: in a large project it could pick the wrong one.
  The assistant is told where the reasons are written, and to say so when there is none.
  Name a rule or a ticket and its reason still comes at once. Answers should now name the ticket too.

## 0.8.77
- Better: The Projects list shows less: just names, branches, tickets and what changed (#219)
  The Main checkout and Worktree badges, the repository and the folder moved to a tidier tooltip.
  The icon tells a main checkout from a worktree, also on rows with a ticket.
  Projects of the same name show their folder under it, so you can tell them apart.

## 0.8.76
- Fixed: "Can't reach the app's server" no longer stays on screen and stops saving and pasting (#218)
  It came when several terminals, scripts and assistants ran at once, while the server was fine.
  If the server really doesn't answer, you can hide the notice, and files you save go to disk once it is back.
- Fixed: The window freezes less while a big project is read again (#218)
  After files changed, it counted every element of the project again at each step of the reading.
  A freeze of a second or more is written to the app's log (Settings > Debug), so what is left can be found.

## 0.8.75
- Fixed: A reason found by the words of your question comes as a guess (#217)
  The assistant is told that the rule you mean may be another one, and where to look for it.

## 0.8.74
- Fixed: Ask why something works as it does, and the assistant gets the reason of the right rule (#216)
  It is found by the words of your question, in any folder. When no reason is written down, the assistant is told so.
  Saying "for some reason" no longer sends reasons, and tickets are recognised as links and as acme/shop#45.
  A long reason stays whole when a broken rule goes back to the assistant.

## 0.8.73
- Better: Reasons and tickets have a file of their own beside each contract (#215)
  Assistants get the rules every time, and a reason only when you ask why, name the rule or its ticket, or their work breaks it.
  You still see and search everything in Contracts, and one click moves the reasons you already wrote.
  When a rule changes, the app says that its reason needs another look.

## 0.8.72
- New: Contracts say how things work, why, and by which ticket (#214)
  Write how:, because: and tickets: under any line. Tickets open from there, and a ticket's menu leads to its lines.
  Search all of it in the Contracts panel. Every assistant gets it with the rules, so you can ask why something works the way it does.
  Write contracts takes reasons and tickets from the git history, and points out a ticket it can't find there.

## 0.8.71
- Better: Tidied up inside, with nothing new on screen (#213)
  The app's own files no longer depend on each other in circles, and its contracts now make sure of it.

## 0.8.70
- New: Flows can start when a public API changes (#212)
  Choose the files others rely on, such as src/features/*/index.ts.
  Get told when an export is gone or its signature is different, also behind a re-export.

## 0.8.69
- New: Flows can start on an import cycle or a new package (#211)
  Get told when a change makes files or folders import each other in a circle, or adds a dependency.
  A file's limit can also count how many files it imports, and how many import it.

## 0.8.68
- New: Flows can guard your architecture (#210)
  Start one when an assistant adds an import your contracts forbid, or loosens such a rule.
  The next step gets the file, the line and the rule. You can add an import rule right in the flow editor.

## 0.8.67
- New: Flows can start when an assistant adds a folder or file, changes one, or makes one too big (#209)
  Choose which files, and a limit on lines, functions or methods. It can also look at a commit or a push.
  One piece of work starts the flow once, with the list of files. What you change by hand never starts it.
- Fixed: A flow with an event such as "CI failed" or "Tests fail" can be saved from the editor

## 0.8.66
- New: Skills in your flows and your roles (#208)
  A step of a flow can start with a skill: pick it under Role in the flow editor.
  An agent can have skills of its own, ticked in Agents & skills. It uses them whenever its work calls for them.
  With Claude, Codex and Gemini alike, kept in each one's own files.

## 0.8.65
- New: Have your project's contracts written for you (#207)
  Write contracts in the Contracts view: the assistant you use reads the code and drafts them, no chat needed. Each line is checked against the code first, and only the ones you save are written.
  It follows the skill write-contracts. Replace it with your own on that page or in Agents & skills; it works in the chat too, as /write-contracts.
  A contract that is there is never replaced.

## 0.8.64
- New: Agents, skills and flows work with Codex and Gemini as they do with Claude (#206)
  Agents & skills shows, adds and changes the ones in each assistant's own files, and gives one to another assistant (Add to Codex, Add to Gemini).
  Pick an agent, name a skill with / or run a flow, its parallel steps included: whoever you chat with does it.
  A step that may write one file, or works in its own copy, is held to it with every assistant.

## 0.8.63
- New: Security (OWASP) and accessibility (WCAG) reviews for your flows (#205)
  Two built-in roles for a flow's step or a conversation: security-reviewer goes through the OWASP Top 10:2025,
  accessibility-reviewer through WCAG 2.2, levels A and AA. They only read, and end with a verdict your flow can follow.
  New skill has the same two checks under Start from: they fill in the form, for you to change and save.

## 0.8.62
- New: Backends in other languages, through their OpenAPI file (#204)
  A request into a server in Python, Go, Java or another language shows the endpoint and the fields it takes
  and answers with, read from the OpenAPI (Swagger) file in its repository. Usual file names are found by
  themselves; another one goes into the backend's form.

## 0.8.61
- New: A server's endpoint shows who asks it from other repositories (#203)
  Under an endpoint's Call tree, Asked from lists the pages and endpoints of your other projects that send
  requests to it. Compare shows which endpoints your changes reach, and who asks them. It covers projects
  you've opened in Pervidere whose list of backends names this one.

## 0.8.60
- New: Follow requests through several backends (#202)
  When a backend asks another one, its request goes on into the next repository, with the way there by name:
  shop-web › shop-api › billing-api. Each repository keeps its own list of backends. Requests that go round in
  a circle stop and say so.

## 0.8.59
- New: A request in the Call tree goes on into its backend in another repository (#201)
  Right-click a request and say which repository answers it. It then unfolds to the endpoint, its functions,
  the tables and fields it reads and writes. The list is kept in .pervidere/backends.json, in git with your project.
  The backend's code opens read-only in the same window; its copy on your disk is read, whatever its branch.

## 0.8.58
- Better: Requests sent through your app's own function show their real address and method (#200)
  `get('articles')`, `send('POST', '/orders')` and clients made from an OpenAPI file now show in the
  Call tree and Endpoints as what they send, not as `{path}`.

## 0.8.57
- Fixed: a service's method named get or delete is no longer shown as a request (#199)
  A call like this.articles.delete(slug) in Angular and NestJS leads to the service's own code now, not to a made-up API call.

## 0.8.56
- Fixed: Settings counts only the hidden libraries your project has (#198)
  It counted Vue, Svelte and Solid as hidden in a React project too.

## 0.8.55
- New: Solid, Solid Router and SolidStart, and tRPC's procedures as endpoints (#197)
  Solid components read with Show, For, Switch and Match as conditions; routes from code and from SolidStart's files.
  A tRPC procedure shows under its whole path (posts.byId), and the calls in the app point at it.
  Fixed: a project whose tsconfig extends a preset that isn't installed no longer loses its imports; functions imported when they're needed are followed.

## 0.8.54
- New: database fields for Mongoose, Sequelize and Kysely (#196)
  Schemas and models are tables: the Call tree shows the fields each query reads, writes and looks up by, as with Prisma, Drizzle and TypeORM.
  Included models, populated references, aliases and joins count; a changed document's save says what was changed.

## 0.8.53
- New: Electron: from a button in the window to the main process and back (#195)
  Every IPC channel shows as a route, with the function that answers it.
  The Call tree goes through the preload script (window.api.save) into the main process, down to its database fields.

## 0.8.52
- New: NestJS, and TypeORM's entities as tables (#194)
  Controllers, GraphQL resolvers, gateways and message handlers show as endpoints, with the guards, pipes and interceptors before them.
  Calls follow what the container injects, down to the columns a repository reads and writes.
  The same following works in Angular, for services given with useClass.

## 0.8.51
- New: Express, Fastify, Hono and Koa: every endpoint with its calls and database fields (#193)
  Endpoints show with their whole path, their handler and the middlewares before it, across routers and files.
  A file's Call tree lists the endpoints it answers: pick one to see its calls and the fields it reads and writes, alone.
  CommonJS projects (require, module.exports) are linked too; a server has no Render tree and no Live preview.

## 0.8.50
- New: Svelte and SvelteKit (#192)
  Every .svelte file is a component with its props, snippets, slots and render tree, in Svelte 5 and in the older style.
  SvelteKit's pages, layouts, load functions, form actions and +server endpoints are routes, with the database fields behind them.
  Aliases like $lib and Nuxt's ~/ work before the app is built.
  Fixed: a Vue tag named like an HTML one (Link, Title) is read as the component.

## 0.8.49
- New: Vue and Nuxt (#191)
  Every .vue file is a component with its props, events and render tree, with <script setup> or an options object. Pinia stores and their actions are followed.
  Vue Router's routes and links by name. In Nuxt: pages, layouts, server routes with their database fields, and names used without an import.
  .vue files are coloured in Code. They have no type checking yet.

## 0.8.48
- New: The database tables and fields behind every route (Prisma and Drizzle) (#190)
  A route's Call tree starts with a Database section: each table, its fields, and which are read, written or looked up by.
  Right-click a table or a field for the other routes and calls that use it, or to open it in the schema.
  A query without a select counts as reading every field. What can't be told from the code is said.

## 0.8.47
- New: Angular (#189)
  Components, directives and pipes with their templates, written inline or in an .html file: the render tree follows @if, @for, *ngIf and *ngFor.
  Routes with their guards, loadChildren and modules, services through inject() or the constructor, and which requests run on load or on a click.
  Templates are coloured in Code. Picking a component in Live preview still works for React only.

## 0.8.46
- New: Routes written in code: React Router, wouter, TanStack Router and Expo Router (#188)
  The Routes list, render tree and call tree know createBrowserRouter, useRoutes, <Routes>, <Switch>, wouter's <Route>, createRoute and Expo's app folder, whichever file a list of routes is in.
  A route opens at the line it's written on, and its loader counts as its request.
  Fixed: TanStack Router's page at / no longer holds every other route.

## 0.8.45
- New: The commands of your MCP servers in the "/" list (#187)
  Type / to find them by name, server or description. They show up once Claude has talked to the servers, or press Show the MCP servers' commands.
  /mcp opens the servers in Settings.

## 0.8.44
- New: The MCP servers of Claude, Codex and Gemini in one place, in Settings (#186)
  Add, change and remove them there. They're read from each assistant's own settings and saved there, so they work the same without Pervidere.
  A server that comes with a repository waits until you say Claude may use it.
  Check connections says which ones work and which need a sign-in.

## 0.8.43
- Fixed: The keys that open a file or a command work while you type to the assistant (#185)
  ⌘P, ⇧⌘P, ⌘E, ⌘T and ⇧⌘O open their lists from the message box too. Before, nothing opened and what you typed next went into the message.
  Esc goes back to your message, with the cursor where it was.

## 0.8.42
- New: A quick tour of Pervidere, done on your own project (#184)
  Six things to try, each ticked when you do it: find anything, draw a diagram, pick a component on the running page, ask the assistant, contracts and flows.
  Offered once on a first start. Any time: Help › Tour of Pervidere, or the Command Palette.
  Skip a step or the whole tour whenever you like; it runs nothing by itself.

## 0.8.41
- Better: The app's own tests pass in any time zone and on a machine without IPv6 (#183)
  Nothing changes in the app itself.

## 0.8.40
- Fixed: Closing the app while the live preview stands on a breakpoint no longer hangs it (#182)
  The page is let go first, then the window closes. The same goes for Quit and for the preview's own window.
- Fixed: No more "Field is not present in this state" when you type and switch files quickly (#182)

## 0.8.39
- New: The live preview in a window of its own (#181)
  Move it out with the new button in the preview's bar, and put it on another screen or in full screen. Picking components, menus, Debug and screenshots work there too.
  Bring it back from its bar or the status bar, or just close the window. It opens again where you left it.
  The page loads again on each move, at the address it was on.

## 0.8.38
- New: Say what a flow should do, and the assistant draws it (#180)
  Ask for a flow in the chat and it opens in the flow editor. An empty flow asks what it should do, and a line under any flow changes it in your words.
  It's always a draft: you save it, turn it on and run it. Changes to a flow are marked until you keep or undo them.
  What the assistant decided because you didn't say is listed beside the steps.

## 0.8.37
- New: Flows go on with the window closed (#179)
  Close the window while a flow is on, and Pervidere asks whether to keep your flows running. It then stays in the menu bar.
  The icon there says what runs and what comes next. Quit ends everything, and flows wait until you open the app again.
  Settings › Assistants has the choice: ask, keep flows running, or quit.

## 0.8.36
- New: Flows run without the chat, and on a schedule (#178)
  A Flows view in the left bar lists your flows and their runs: Run now needs nothing typed, and a run's questions are answered there with a press.
  "When… › On a schedule" starts a flow every few hours, every day, on weekdays or every week; one flow can have several starts.
  You choose where each flow works: its own copy of the project, whose changes you take or leave after the run, or the project folder.

## 0.8.35
- New: Flows that react to your PRs, tests, contracts, the running app and tickets (#177)
  "When…" in the flow editor has eight more events: CI failed, feedback on your PR or MR, a review asked of you, new commits on main,
  passing tests that fail, a contract line that breaks, an error of the running app, and a ticket assigned to you.
  The next step gets what it needs: the end of the CI log, the comments, the files that would conflict, the error with its stack.

## 0.8.34
- New: Flows that react to git (#176)
  "When…" in the flow editor adds a built-in step: a commit, a push, a pull or merge request opened, or one merged to main.
  As the first step it can start the flow by itself: turn the flow on in the list of flows. Later in a flow, the flow waits for it.
  It's off until you turn it on, on this computer only; what a flow does itself never starts one.
- New: Flows that commit, push and open a pull or merge request (#176)
  "Do…" in the flow editor adds the step; connect "if done" and "if not" to what comes next.
  A push and a request always ask you first. A commit asks when it would take a file the flow didn't change itself.
- Fixed: A commit refused by a git hook always says why (#176)
  Sometimes the app's server hit an error of its own instead.

## 0.8.33
- Better: Flows are yours to design (#175)
  New flow starts empty. The ready-made flows and the roles they created are gone from the app; flows and roles you saved stay as they are.
  A step whose role is missing is still marked: pick another role, or add it in Agents & skills.
- Fixed: In lite mode a click or right-click on a message goes where you pointed (#175)
  The message box grew at the press and pushed the messages up, so the click landed on the line below.
- Fixed: "Contracts not checked" stays on screen in lite mode until you write again (#175)
  It faded a few seconds after the reply came.

## 0.8.32
- New: Broken contracts are harder to miss (#174)
  The Commit window warns when a contract line is broken, or not tested since the code changed. It never stops the commit.
  When the contracts can't be checked around an assistant's turn, the conversation says so instead of staying silent.
- New: A Contracts step for your flows (#174)
  It is built in, with nothing to set: it checks whether the project's contracts still hold after the flow's work.
  Connect "if held" and "if broken" to the steps you want; the next step is told what broke. When the check can't run, the flow stops.
  "Developer → contracts" is a ready flow to start from.

## 0.8.31
- Better: Text size and your theme reach the whole app (#173)
  Tests, Coverage, the review and small labels follow Text size, so they're a little bigger on Medium. The bars wrap when their buttons don't fit.
  Themes can set the debugger's colours and Find's highlights. The paused bar follows dark and light.
  A running test shows the app's own loading icon.
- New: Pervidere's contracts also say how it behaves and how it looks (#172)
  Your repository and files, saved keys, updates, menus, colours, text and motion: 35 lines, each with tests behind it.
  Open Pervidere's own project and the Contracts view shows them. Nothing changes in your projects.

## 0.8.29
- Better: Pervidere's own code keeps to all five of its contracts (#171)
  The 14 places where its logic reached into components are gone, so the rule has no known exceptions left.
  Nothing should look or work differently.

## 0.8.28
- New: Pervidere has contracts of its own (#170)
  Five rules say which part of its code may import which. Open Pervidere's own project and the Contracts view shows them.
  Nothing changes in your projects.

## 0.8.27
- New: Pervidere tells you when packages need installing (#169)
  When package.json or the lockfile asks for something else than what is installed, in the project or a subfolder, the status bar says how many and lists them by folder, each with Install.
  The Welcome tab gets an Update packages step, and a script asks to install first before it starts.
  Settings › Project › Packages turns it off, leaves subfolders out, or always installs first.

## 0.8.26
- Fixed: A new version could fail to be published (#168)
  The check of the update on macOS read the app's version while the app was being replaced. Nothing changes in the app itself.

## 0.8.25
- Better: What's new is on the Welcome tab (#167)
  After an update Welcome opens once with the changes at the top; the separate dialog is gone. A new checkout keeps its setup first, and with no project open the changes are on that page.
  Settings › Welcome is the one place for it: open for new checkouts, after updates or every time, changelog or commits, and how many entries.

## 0.8.24
- New: Attach a Jira or Linear ticket to any branch (#166)
  Right-click a worktree in Projects, or use the ticket in the top bar or on the Welcome tab: search by number or title, or paste a link. Change or detach it the same way.
  New worktree and New branch have a Ticket field that names the branch for you.
- Better: The Welcome tab shows the start of the ticket's text (#166)

## 0.8.23
- New: A Welcome tab for new clones, worktrees and folders (#165)
  It says what the checkout needs before it runs: install the packages, copy .env.local from the main checkout, start the dev server, one by one or all at once.
  Then where to start: the branch's ticket, the README, the busiest route, the Render tree.
  Settings › Project decides when it opens; Help › Welcome opens it any time.
- Better: The Diagram stays closed at the start and opens empty (#165)
  Bring back last diagram (right-click) or Undo returns the one you had.
- New: Add elements: search the project as a tree, tick what you want and add it to the diagram in one go (#165)
  Press Space on the Diagram, use its + button, or right-click it.

## 0.8.22
- Better: Call tree is off for a file that calls nothing
  Its button is disabled and says why, as Render tree is for a file without components. The view comes back on the next file that has one.
  A page that calls nothing itself keeps it when what it renders makes requests: they are listed there.

## 0.8.21
- Fixed: Open files follow the disk
  A file changed by Claude, a script, git or another editor shows its new text at once: code, Markdown, styles, tests, images and diffs, while Claude is still working too.
  The render and call trees also follow Claude's work in threads. Your unsaved changes are never replaced.

## 0.8.20
- New: Resize the Routes and Libraries sections
  Drag the top edge of a section in the Explorer to give it more or less room. Double-click the edge to reset. The heights are remembered, and the sections in Changes work the same way.
- Better: Shorter names in the route tree
  A route under another one shows only its own part, such as reservations or [id]. The whole URL is in its tooltip.

## 0.8.19
- Better: Endpoints show one short line per call
  An open request names the component it starts in once, then has one line per call instead of the whole path through your layouts and providers.
  Click a line for its steps, each with its file and line.
- New: Go to a file at a line from the file search
  Type or paste services/client.ts:398 and it opens there. A column works too, as in client.ts:398:12.

## 0.8.18
- Fixed: Calls to services no longer go missing from the call tree
  A service's method shows however the service is written: wrapped by another call, made by a function, a singleton, or an object of functions from elsewhere. One that can't be followed still gets a row.
  Calls appear in the order they're written, and a method of an object shows only its own requests.
- Fixed: Endpoints show the address instead of {url.toString}
  Addresses built with new URL(…) are read with their base, and a shared fetch helper shows the address each caller gives it.

## 0.8.16
- Better: Lite mode's last answer goes when you write again
  An answer you left open fades like the other messages once you send the next one. You can still close it yourself.
- Better: Everything in lite mode comes and goes smoothly
  Messages, questions, queued messages and the line with the current step all fade in and out the same way, and the ones above glide instead of jumping.
- Better: Lite mode's message box stays open while you're in an answer
  Click into an answer or a question, or reach it with Tab, and the box keeps its full size. The answer stays too while you're in it.
- Fixed: One "Open in browser" on a link's right-click menu
  Web links in the chat had Open and Open in browser, which did the same.

## 0.8.15
- New: Search tickets in Jira and Linear
  Type a ticket number, paste its link or use words from it. Every ticket is searched, done ones too, and Enter opens the first one found.
  Jira and Linear changed, so allow them again in Settings › Plugins after this update.
- New: Ticket numbers in the chat are links
  They open in the app while the Jira or Linear plugin is on, else in your browser. Right-click has Open in browser either way.
  If the plugin never connected, paste one link per project in Settings › Project › Ticket links.

## 0.8.14
- Better: Opening a pull or merge request just shows its changes
  The box for writing comments and submitting a review is folded into one line under the file list: Comments and review.
  Click it when you want to comment. It opens by itself when you have pending comments.

## 0.8.13
- New: Save a login in Live preview and fill it in with one click
  The key beside the address keeps logins per dev address in your system keychain. Several logins: pick one from its menu.
  Password managers such as Bitwarden can't fill in pages inside the app. A login is filled in only when you click.

## 0.8.12
- Better: Thin scrollbars in the theme's colours, everywhere in the app
  No track and no arrows: a faint rounded line in the theme's text colour, stronger under the pointer and while you drag it.
  The same in every theme, your own ones too, and in the terminal.

## 0.8.10
- Fixed: Live preview's page stays where you scrolled it
  It jumped back to the selected component whenever a file in the project changed, and to a component's first copy when you picked another one.
  A click in the page also keeps the keyboard there while a file is still opening in the editor, so Space, Page Down and the arrows scroll the page.

## 0.8.9
- Better: The row over the message box shows exactly what Claude gets with your message
  Lines selected in the code, else what the details show, else the open file. A file picked in the project tree now goes along even when it isn't on the diagram.
  Press × to leave it out: it stays out until you pick something else.
- Fixed: A message sent while Claude works keeps the selection and files it was written with
- Better: A clear status when Claude has answered but a command it started still runs
  It names the command and has Stop it, instead of "Working…". Your next message goes at once and ends the command.
- Fixed: A bare "!1210" in an answer no longer links to a merge request of the wrong repository
  Claude is asked to write merge and pull requests with their full address, and those are links.
- Better: "Claude changed N files" no longer sticks above the message box
  Each answer still lists its files, and the Changes panel has them all.

## 0.8.8
- Better: Opening a project no longer covers your work
  What is being read is a short line with a thin bar at the right end of the status bar. Click it for the steps and Cancel.
- New: A branch's pull or merge request number, with its page behind it
  Beside the branch in the top bar, and at the right edge of every worktree in Projects. Right-click for more.
  The numbers come from your gh or glab login.

## 0.8.7
- New: Claude asks with choices you can press
  Pick one or several, see an option's preview, add your own answer, or just type in the message box. Works in lite mode too.
  Your answers stay in the conversation. Skip lets Claude go on with its best guess.
- New: "Always in this project" and "say what to do instead" when Claude asks to run something
  The card shows the exact rule it adds, and a refusal can tell Claude what you want.
- New: Connected tools (MCP servers) can ask you for details or to open a page
  Before, those requests were refused without a word.
- New: A notification when Claude waits for you and Pervidere is in the background
  Press it to open that conversation. The Dock icon bounces too. Turn it off in Settings › Assistants.
- Better: Reloading the window no longer stops Claude
  A question that waits is still there, and a turn that works goes on.

## 0.8.6
- Better: Pervidere no longer puts an .explorer folder in your projects
  What it remembers about a project to open it faster now lives in your system's cache folder.
  The old folder goes the next time you open the project; if it holds anything besides that cache, those files stay.

## 0.8.4
- New: Claude's built-in commands work in the chat
  Type / to see them above your skills: /clear, /compact, /context, /usage, /model, /resume and more.
  /clear starts a new conversation at once and keeps the old one in History.
- Better: Search, Usages and Problems have colours
  The lines found are coloured like in the editor, and file names, icons, folders and counts stand apart.
  Scripts and Tests got some colour too.
- Fixed: The shortcuts on an empty editor, diagram and preview are centred under the logo
- Better: The bar with Claude's changes is gone, and changes are always marked
  The diagram, the trees and Details always show what was added, changed or removed, so there is no Off any more.
  The diagram has an Outline picker like Live preview's: "Changed + diff" shows the changed lines on hover.
  "What it affects" is gone too.

## 0.8.3
- New: The loading icon is the Pervidere logo drawing itself
  Small ones write the P as one line. Big ones, as on the start screen, build the whole logo piece by piece.
  With reduced motion on in your system's settings, it stands still.
- Better: New messages, steps and cards fade in as they land in the Claude chat
  What was already there stays still when you open the chat or switch threads.
- Fixed: Claude opens at start when it shares the right sidebar with Details
  It showed only a loading icon until you switched to lite mode and back.
  The Claude button and Close also put it away there, and a check that gets no answer now offers Look again.

## 0.8.2
- Better: Updating the app no longer asks for your keychain password
  Your saved Jira and Linear sign-ins are handed to the new version during the update.
  macOS still asks once after you install a version by hand, and after updating from 0.8.1 or older.

## 0.8.1
- Fixed: Claude finds your command line tools in the desktop app
  Its commands, hooks and MCP servers get the same PATH as your terminal (Homebrew, nvm, Volta, Bun).
  The same goes for commit messages written by Claude.

## 0.8.0
- New: The desktop app updates itself
  It checks for a new version at start and once a day, and shows it in the status bar with what changed.
  Install and restart downloads it, checks it and opens the new version. Unsaved files are asked about first.
  Settings, Updates turns the check off. Pervidere, Check for Updates… checks right away.

## 0.7.1
- Fixed: Codex follows the selected mode when you continue a conversation
  Review the latest file changes and the working directory of commands before approving them.
  Answer Codex questions in the conversation. PDF attachments are identified by their saved path.
  The model picker loads all pages, interrupted turns show as stopped and unresponsive sessions time out.

## 0.7.0
- New: Tabs, buttons and messages take the shape of the Pervidere logo, in every theme
  The selected tab has one corner cut at the logo's angle. Switches, dialogs, message bubbles and the Claude box match it.
  The view you're in, Send and Claude's avatar are hexagons. The diagram's cards keep their shapes.
- Better: The Pervidere themes use the new logo's greens
  In dark, the toolbar, panels and code are easier to tell apart.
  Settings, Appearance has three new colours for your own themes: the selected tab's two edges and the fill.

## 0.6.5
- Better: Plan usage is a bold ring, with the cost and exact reset times in its dropdown
  The ring has no number and fills with the theme's accent. A limit that has reset since Claude's last turn says when.
- Fixed: The selected tab stands out in every theme
  Details, Claude and the bottom panel's tabs get the accent's tint; every tab strip has a thicker line on top.
- Fixed: The Ask Claude box: a centred placeholder, and a click on its icon starts typing
  "Not sending the selection" is gone: a selection you leave out simply disappears from the message box.

## 0.6.4
- Fixed: The macOS installer could open without the logo, arrow or instructions
  Each release mounts under a distinct volume name and uses a stable background path.

## 0.6.3
- Better: The macOS installer uses the same logo as the app and a clearer drag arrow
  Each release uses a distinct background filename for the Finder window.

## 0.6.2
- Better: Pervidere has a new green P icon
  Look for the same mark in the IDE, browser tab, Dock and macOS installer.

## 0.6.1
- Fixed: Saving and switching files keeps your edits with the right document
  Review disk changes before overwriting, recover local drafts and choose what to save when closing.
  Moving tabs keeps undo history, selections and scroll positions. Saves preserve CRLF line endings.
  Move Statement keeps commas in place. Narrow editor groups, terminal focus and shortcuts are easier to use.

## 0.6.0
- New: Claude, Codex and Gemini work to your contracts
  Your message takes along the contract of the folder it's about, and only that one. After a turn that changed files, the app checks the import rules and runs the linked tests. What the turn broke goes back to the assistant, up to three times.
  Before it runs tests, the app asks you, once or for the whole project. Settings, Assistants has both switches.
  When an assistant edits a contract, the old version counts until you accept the new one. You can also put it back.

## 0.5.0
- New: Contracts, what each folder must do in business words, with proof beside every line
  Write “a payment can be processed only if…” in a folder's .contracts folder. A test proves a line when its name starts with the line's ID, and rules about imports are checked for you.
  The Contracts view in the left bar shows what is broken, tested, assumed or has no proof yet. Rules from the folders above hold too.
  Right-click a folder in the Explorer and choose New contract to start.

## 0.4.0
- New: Claude is a plugin you can turn off, and Codex and Gemini join it
  Settings › Plugins has all three. Claude starts on; Codex and Gemini use the codex and gemini tools on your computer. With more than one on, pick who answers under the message box.
  Turn them all off and the panel, the Ask menus, the commands and the status bar entry go away. Your conversations are kept.
  Flows, agents and skills stay with Claude. Gemini needs an API key or a company licence: Google ended personal accounts in its tool.

## 0.3.1
- New: Lite mode for Claude, with only a message box floating over your work
  Press Lite in the Claude panel. What's said shows in bubbles that fade, three at most; a question and the last answer stay until you close them.
  The box shrinks to a small pill when you're not using it, and stays full size while Claude works or waits for you.
  Open the full conversation, in the box, goes back to the panel.

## 0.3.0
- Better: The Claude panel looks like a conversation, with chat bubbles and more room
  Everything Claude ran for a message folds into one line, and the changed files are one card grouped by folder, with Review.
  A pull or merge request Claude opened gets its own card. Messages you write while it works wait as dashed bubbles.
  Claude is also asked to write shorter answers.

## 0.2.1
- Fixed: Changing the Claude panel's width no longer lags in a long conversation
  The edge follows the pointer smoothly, and the same goes for Details and any other view in the right sidebar.

## 0.2.0
- New: The app is now called Pervidere, with a new logo, app icon and installer
  It installs as Pervidere.app next to the old React App Explorer.app, which you can then delete.
- New: Two themes from the logo's greens: Pervidere (dark) and Pervidere light
  Pick them in Settings (⌘,) › Theme. Buttons, selected rows and the editor's selection follow the theme's green; the diagram's selection stays blue.
- New: Your own themes can set an Accent colour for buttons and selected rows, next to Panels and Borders in the theme editor
- Fixed: In dark themes the diagram's background was always the same near-black instead of the theme's colour

## 0.1.68
- Better: Your settings, projects, plugin keys and open Claude threads carry over to the app's new name, Pervidere
  The first launch copies them; the old app's folder stays as it was. macOS may ask once to allow a plugin's key.
  Jira and Linear ask you to allow them again, because their code changed.
  New Claude threads work on pervidere/… branches; open rae/… ones finish as before.

## 0.1.67
- Better: The app's code uses its new name, Pervidere, inside: packages, styles and environment variables
  Nothing looks or works differently yet, and your settings and projects are untouched.
  If you set RAE_… environment variables yourself, they are now PERVIDERE_…

## 0.1.66
- New: A terminal in the bottom panel (⌃`): your own shell in the project's folder, in the theme's colours (#128)
  Several at once in tabs (⌃⇧`), kept over a reload. File paths with a line open in Code, addresses in the browser. Closing one asks first while a program runs in it.
  Open in Terminal is in the right-click menu of folders and of projects and worktrees.
- New: Editor settings: font and size, line wrap, tab size, auto save, sticky scroll, preview tabs, follow the open file
- New: A click in a list opens the file in one italic preview tab the next click reuses; double-click, edit or Enter keeps it
  Recent files (⌘E), next and previous tab (⇧⌘] and ⇧⌘[), a list of all open tabs, and the active tab always in view.
- Better: Go to File finds every file of the project, and commands and symbols put the exact match first
- Better: The editor's find bar counts matches, has case / word / regex buttons and Replace; search results show the match, not the line's start
- Better: Problems lists every open file's errors, live, grouped by file
- Better: The code keeps its room: a narrow window folds the right sidebar first, and the Diagram and Live preview can be maximized
- Better: The diagram's lines run under the cards, with one label per pair of elements, shown on hover or for the selection
- Better: The tree remembers its open folders, scrolls less, and follows arrow keys and typed letters
- Better: The app says when its server stopped, keeps your project on screen and reconnects by itself
- Fixed: Completion after a dot sometimes listed names from the whole file instead of the object's members
- Fixed: Commit always starts with your changes ticked, hover cards close when you type, and the minimap follows the theme

## 0.1.65
- New: Git is its own view, with your open merge requests beside the log
  The activity bar's Git (⌘9) fills the window with Branches · Log · Commit; Esc or the icon again goes back. No more Git tab in the bottom panel.
  Merge requests: Mine / Review requested / All with CI, comments and branches, and a preview with the description, checks, files and comments. Open one in Compare, check out its branch, or ask Claude to review it (GitHub and GitLab, self-hosted too).
- New: Git blame in the Code view: right-click the line numbers (or Git › Annotate with Git Blame) to see who last changed each line and when, coloured by age
  Click a block for its commit: the message, files, the pull / merge request it came in with (opens in Compare), Show commit, Show diff. Works offline from merge and squash messages too.
- New: The right sidebar can show Claude and Details together, and views can move
  Split stacks two views with a sash; right-click a view → Move to ▸ Left, Right or Bottom, or drag its tab. Folded, the right sidebar is a row of icons. Plugins can pick where their views start (plugin API 3).
- New: Clone repository… lists your repositories from every GitHub and GitLab host gh / glab are signed in to, and opens the clone as a project
  Search, filter by host or paste a URL; pick the folder, watch git's progress, Cancel leaves nothing behind. In the Projects panel, the palette (Git: Clone…) and File › Clone Repository….
- New: Every route shows the backend requests it makes: each endpoint once, where and when it runs, and how the route reaches it
  The Call tree and Render tree of a route open with an Endpoints section ("6 backend requests (4 on load, 2 on actions) · 3 server, 4 client"); the Routes list shows "N req" per route and a sortable Requests per route table.
- Fixed: Back to the previous file shows that file's details again

## 0.1.64
- Better: Edit props is easy to find: right-click a component in the Live preview, or anywhere else while it's on the page
  Details shows an Edit props… button for a component on screen, and a row to turn on Debug when it's off.
  Server components say their props are read only instead of showing nothing.
- New: While the debugger is paused, hovering a name in Code shows its value above its type

## 0.1.63
- Better: Claude's chat counts every file it changed, links open in the app, and the coverage lens stands out more
  The changed-files list and "Kept Claude's changes to N files" now come from git since the conversation started, so files a command changed (formatters, codegen, mv, sed) count too.
  Bare web addresses in Claude's replies are links; pull / merge request links of your project (and !123 on GitLab) open in Compare, others in the browser; right-click a link for Open, Open in browser, Copy link.
  The Coverage bar is taller and its legend explains each background under the code; tree rows have bigger coverage pills and a stronger tint.

## 0.1.62
- New: Click a change bar beside the code to see what changed there, and revert just that change
  The bars are easier to hit: the peek shows the old and new lines with Previous / Next, Copy old text and Revert this change (right-click a bar for the same).
  The Code dialog now shows the real editor (read only): type hints on hover, ⌘-click to go to a declaration, ⌘F. Names declared in the same file are links too.
  Fixed: brighter selected text in dark themes (Settings › Themes › Code › Selection), wrong hints over removed lines in a diff, and ⌘F in the All changes window.

## 0.1.61
- Better: Quick fixes from your feedback: trees stay where you scroll, whole file names in Changes, a resizable tree in the Code dialog
  Opening a folder no longer jumps back to the selected file (Files tree and Code dialog), and the Code dialog's tree has a sash. Changes groups files as tracked and untracked, never cuts a file's name, shows no empty chevron on json or style files, and a diff tab gets back to the file with Show file, Esc or Open current file.
  The Live preview's extra top strip is gone (close and menu are on the address bar), Scripts sits at the foot of the activity bar, the Details tab's "D" isn't cut, and the sidebar's tabs fold it whether Details or Claude is shown.
  Claude: no more per-file undo, and the limits ring shows how much you've used. Coverage: "Not measured" names five files, the rest in a tooltip.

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
