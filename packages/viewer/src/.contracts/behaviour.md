# How the app behaves

## Always
IDE-1 text you haven't saved is never lost by moving or closing a tab's group, opening another project or switching a branch
  tags: saving
IDE-2 everything opens in the app: nothing offers another editor
IDE-3 a right-click opens one menu, the one of the place clicked, or nothing
  tags: menus
IDE-4 an element's menu has the same order everywhere: go to, the view's own, relations, copy, ask the assistant, and what deletes last
  tags: menus
IDE-5 a project opens with an empty diagram, and Undo brings the last one back
  tags: projects
IDE-6 menus name the assistant in use, offer the others that are on, and name none when all are off
  tags: menus
IDE-7 the app asks in its own dialogs, never in the browser's
IDE-8 a plugin you added that changed, or any plugin that wants more than you allowed, waits for your review before it runs
  tags: plugins, security
IDE-9 a plugin's code runs shut away from the app's window
  tags: plugins, security
IDE-10 an assistant can't pass a contract check by renaming, skipping or removing a test, or by editing the contract: an edited contract counts only once you accept it
  tags: contracts, assistants
IDE-11 when the contracts can't be checked around an assistant's turn, the conversation says so
  tags: contracts, assistants
IDE-12 the Commit window warns about broken contracts, and about lines not tested since the code changed; it doesn't stop the commit
  tags: contracts
IDE-13 a flow's contracts step can't be edited: a broken line never counts as held, and a check that can't run stops the flow
  tags: contracts, flows
IDE-14 a flow runs by itself only after you turn it on on this computer; not once its file changed outside the app, and never because of what a flow did
  tags: flows
IDE-15 a flow never pushes or opens a pull / merge request without your yes, nor commits a file its own steps didn't change without it
  tags: flows
IDE-16 what other people write (a comment, a ticket, a log) reaches a flow quoted or fenced, never as its instructions
  tags: flows, security
IDE-17 a flow can run with nothing typed in the chat, and what it does and asks shows in the Flows view, not in your conversation
  tags: flows
IDE-18 where a flow works, its own copy or the project folder, is always your choice: nothing is picked for you
  tags: flows
IDE-19 a run outside the chat stops after its time of work; waiting for you or for something to happen doesn't count
  tags: flows
IDE-20 a schedule runs a flow once for each time that comes, and at most once for all the times the app was closed
  tags: flows
IDE-21 a flow that failed three times in a row, started by itself, is turned off
  tags: flows
IDE-22 a flow an assistant draws is only a draft: you save it, turn it on and run it, and its changes to a flow that has steps count only once you keep them
  tags: flows, assistants
IDE-23 the live preview can move to a window of its own and back: it shows the page it was on, and closing that window brings it back
  tags: live preview
IDE-24 the tour is offered once, at the app's first start; after that it opens only when you ask, and ends when you say
  tags: tour
IDE-25 a tour step is ticked by what you do while it is shown, never by what a project brings back when it opens or by an assistant
  tags: tour
IDE-26 the tour runs no script, changes no file and sends no message to an assistant: its buttons only show a place
  tags: tour
IDE-27 the keys that open a file, a symbol or a command work while you type to an assistant, and Esc goes back to your message
IDE-28 the built-in security and accessibility roles only read, name the OWASP and WCAG points they check, and end with a verdict a flow can follow
  tags: assistants
IDE-29 a new skill's starting point only fills in the form: it keeps what you typed, and nothing is saved until you save it
IDE-30 a flow runs to its end with the assistant its conversation has, in that one's sessions and with its own roles
  tags: flows, assistants
IDE-31 contracts an assistant writes are checked against the code and only shown: you save the ones you want, and none ever replaces one that is there
  tags: contracts, assistants
IDE-32 a flow's event about files tells what an assistant's finished turn did, never what you changed by hand, what a checkout brought or what a flow did
  tags: flows
IDE-33 set to a commit or a push, an event about files goes by what those commits hold, whoever wrote them
  tags: flows
IDE-34 a flow that starts after an assistant's work sees that work also in its own copy, and never pushes it from there
  tags: flows
IDE-35 one series of an assistant's changes starts a flow once, with every file in one list, also when two of its events lead to the same step
  tags: flows
IDE-36 a forbidden import starts a flow only when it is new, by the import rules from before the change, and still there once the assistant is done
  tags: flows
IDE-37 an import rule that lets more through than before is told, whether it was removed, narrowed, or got an exception
  tags: flows
IDE-38 an import rule you add in the flow editor goes into the folder's contract, and only when it can be checked
  tags: contracts, flows
IDE-39 an import cycle is told once, when a change closes it, between files or between folders; imports of types only don't make one
  tags: flows
IDE-40 a package added is one that its package.json didn't list before
  tags: flows
IDE-41 a limit on imports is about the file that went over it, also when only the files that import it changed
  tags: flows
IDE-42 a public API changed when an export is gone or has another shape, also through a re-export; a new export, a body or a way of writing isn't a change
  tags: flows
IDE-43 every assistant gets how a line works with the line, and its reason and tickets only when they matter: the message names it or a ticket of it, or its work broke the line
  tags: contracts, assistants
IDE-44 a ticket or an ID looked up in the contracts finds its own lines, never those of a number it is the start of
  tags: contracts
IDE-45 a ticket an assistant writes into a new contract that nothing in the project's history, files or your words names is pointed out before you save
  tags: contracts, assistants
IDE-48 asked why with no line or ticket named, an assistant is told where the reasons are written, and to say so when none is; the app doesn't guess which one is meant
  tags: contracts, assistants
IDE-46 a reason in a file of its own whose line is gone, or says something else now, is pointed out
  tags: contracts
IDE-47 moving reasons to a file of their own loses no word of them and nothing that is there already
  tags: contracts
IDE-49 the app's server not answering blocks nothing: its notice can be hidden, and a file saved meanwhile goes to disk by itself once the server answers
  tags: saving
IDE-50 the Projects list shows only what tells projects and worktrees apart: an icon says a main checkout or a worktree, a ticket's too, its words, repository and folder are in the tooltip, and projects of the same name show where each one is
  tags: projects
IDE-51 grouped by tag, the contracts show every line: under each of its contract's and its own tags whatever folder it is in, the ones without a tag last; an assistant isn't sent the tags
  tags: contracts
IDE-52 a linked test that couldn't run (a package that isn't installed, a runner that didn't start) says why beside its line and over the list, and proves nothing
  tags: contracts
IDE-53 a file open in Code shows the contract lines about it and whether they hold: those its tests prove, those its imports break or a check names, and its folder's rules; an import that breaks a rule is said on its line
  tags: contracts
IDE-54 the Markdown preview leaves out comments, and shows any other raw HTML as text: it never runs
  tags: security
IDE-55 in a YAML or JSON file the breadcrumb names every key and list item around the caret, and scrolling keeps the lines of those around the top in sight
  tags: editor
IDE-56 agents, skills and flows are shown by a name in any words; the ID, their file's name, is made from it for a new one until you write your own, and stays once saved
  tags: assistants, flows
IDE-57 Agents & flows lists every agent, skill and flow apart from the chat: each says whether it's the project's, yours or built in, one search finds all three, and what you typed in one stays while you look at another
  tags: assistants, flows
IDE-58 Show details brings the Details in front wherever they are: a folded sidebar opens, and another tab over them, an assistant's too, gives way
  tags: menus
IDE-59 code opens in the Code view only: Show code and Show file code do what Show in › Code does, and no dialog shows a file's code a second time; a dialog may show what changed
  tags: editor
IDE-60 folded code says how many lines it hides and keeps its arrow in sight; the arrow of an open block shows with the pointer over the gutter
  tags: editor
IDE-61 a path too long for its line in the conversation loses folders in its middle, never the file's name; the tooltip has the whole path, and so does a copy of the text
  tags: assistants
IDE-62 the assistant is its panel or dock mode's message box, never both: Dock works wherever the panel was moved, and the panel's tab brings the panel back
  tags: assistants
IDE-63 collapsing and closing belong to the left, right and bottom panels, one button each; a view in them (Details, the chat, a plugin's) has none of its own, wherever it is moved
  tags: menus
IDE-64 a new thread is another chat in the folder you have open, never a copy of the project; when two chats of a folder want to work at once, the later one's message waits for its turn
  tags: assistants, projects
IDE-65 a worktree is made for a chat only when you ask for one: the app makes it the way the Projects list does, opens it, goes on there with what the assistant passed on, and marks it in the list
  tags: assistants, projects
IDE-66 the first message in a chat's new worktree goes at once when the project is trusted; else it waits in sight, with a way to review the folder, and goes by itself once you trust it
  tags: assistants, projects, security
IDE-67 a flow that runs, in any project, in the chat or outside it, shows in the top bar of every view; once it ended it stays there while its changes wait for you, or until you have seen that it failed
  tags: flows
IDE-68 the card under the top bar's flow opens by itself when a flow starts by itself and when one asks you something, unless its run, Agents & flows or a chat that shows the question is on screen; it is answered there, and never takes the focus
  tags: flows
IDE-69 the file, lines or elements you point at are only offered over the message box and sent while included; that is off until you turn it on, and then one on or off is kept for every chat, project and assistant
  tags: assistants
IDE-70 in Agents & flows a flow's runs are listed beside it and one of them beside those: a press on a flow lists its runs, and its editor opens with a double-click, Open flow or the menu
  tags: flows
IDE-71 a project that isn't trusted asks the first time it opens, a backend the first time its code opens, and then only when something you do is refused or you press Review project trust, also after a restart: the dialog says why, what works without trust, and offers both answers
  tags: security
IDE-72 how much of the plan is used and how hard the assistant thinks are under the message box; the effort is kept for the conversation, and a new one starts from the AI settings
  tags: assistants
IDE-73 the flows menu under the message box has the flows you start yourself: one with a Manual start, also beside another start, or with no event first; the one picked runs with your next message as its task
  tags: flows
IDE-74 what a flow asks is over the message box until it's answered, the chat's own flow or a run outside the chats: Approve is there, and what you write is what should change; put aside, it waits where the flow is and the box is the chat's again
  tags: flows, assistants
IDE-124 changes you ask for at a flow's checkpoint with no connection for them go to an assistant's step that can make them, with what the checkpoint asked about, never on to a commit, a push or an end; the question names that step before you answer, or says that the flow will end
  tags: flows, assistants
IDE-125 when a git hook refuses a commit or a push, you read what the hook said, in the flow and in the Commit dialog, and the flow's next step is told it too; hooks run with the PATH of your terminal
  tags: flows, git
IDE-126 the flow editor's right panel is as wide as you drag it, kept for next time; a double-click on its edge brings its first width back
  tags: flows
IDE-75 a thread you discard is grayed out at once, its tab and its copy in Projects, and nothing opens it: the project shows Main while the folder is deleted, and refused, it is a thread again and a notice says why
  tags: assistants, projects
IDE-76 a script that asks something is answered where it runs: its screen opens in the Scripts tab, what you type goes to it, and one that waits says so in the list and the status bar
  tags: scripts
IDE-77 a Markdown or SVG file has one switch, Read (Picture), Split and Code, in the place other files have Code, Render tree and Call tree; it opens the way the last one was left, to read at first, and its diff is always shown in the code
  tags: files
IDE-78 what a Markdown file says between --- lines at its top is a table on its page, never a heading; between lines that aren't keys and values it stays Markdown
  tags: files
IDE-79 in Split a Markdown file's page and source scroll together, led by the one you use; a jump to a line goes to its place on the page too
  tags: files
IDE-80 in the call tree the number at the left is the line of the call, in the caller's file; the number after a file's name is the line there where what's called is written, and each opens its own
  tags: files
IDE-81 the call tree starts again at what you double-click in it, at Focus call tree here and at a caller you press, whatever file it is in; the open file's name in front of it leads back
  tags: files
IDE-82 a file that declares no component but renders one, as an app's entry file does, has a Render tree that starts at the file, and Open App Root shows it
  tags: files
IDE-83 a script starts without a question about packages; an install is suggested only over the output of one that failed, when that output blames a package that is missing or outdated
  tags: scripts
IDE-84 what runs in any project, open or not, is over the Projects list, with its output and Stop in reach; its row has a green dot and its address, a folded repository how many run, and a row that is only open says nothing
  tags: projects, scripts
IDE-85 with Group by shared name on, three or more neighbours in Files whose names start with the same word are one group, closed at first, named without that word; its heading stays on top while it scrolls, and only this list changes
  tags: files
IDE-86 the code font is picked from the fonts installed on this computer, the fixed-width ones first; one set earlier that isn't there any more stays picked, and says so; it is the font of all code the app shows and of what scripts and the console print, not of names, paths and counts around it
  tags: editor
IDE-87 looking for requests the code doesn't tell, after a project is read, never holds the window: it goes on a bit at a time and stops when the project is read again
  tags: projects
IDE-88 loading a project, or reading it again, never holds the window: its data is read apart and arrives in pieces, and what the panels ask of all of it is worked out a bit at a time, before it's shown
  tags: projects
IDE-89 a chat closes from its tab: the tab goes and its conversations are in Main's History; it is asked first only when it still works, has messages waiting or has its own copy of the project; Main stays
  tags: assistants
IDE-90 a panel you ask an assistant for is a side view like the app's own: it moves left, right and below, and is kept in the project or for you
  tags: panels, assistants
IDE-91 a panel holds no code, no HTML and no address, only which of the app's data to show and how; one that has anything else is listed with what is wrong and never drawn
  tags: panels, security
IDE-92 a panel shows only data the app reads itself or a plugin you turned on answers with; the assistant that writes it is given the list of what there is and what you asked, never the data
  tags: panels, security
IDE-93 a row of a panel opens in the app and has the menu of what it is: a merge request, a branch, a file, a test, a script or a plugin's ticket
  tags: panels, menus
IDE-94 after an answer the empty message box offers what you may write next, with every assistant: Tab writes it there and nothing is sent by itself; it gives way to anything else the box is for, and Settings turns it off
  tags: assistants
IDE-95 several rows of Files are picked with ⌘- or Ctrl-click, ⇧-click or ⇧ with the arrows, whether the diagram is open or not; dragging, the right-click menu and the keys then act on all of them
  tags: menus, your project's files
IDE-96 files cut or copied in Files paste into any project or worktree of the app; a name taken there gets a new one, and a file with unsaved text isn't moved until it's saved
  tags: your project's files, saving
IDE-98 a link pasted into Compare, of a pull or merge request or a branch of this repository, is compared at once with the newest commit of the branch the request goes into, or of the default branch, read from origin; a link of another repository says whose it is
  tags: git
IDE-101 beside the scrollbar of a file's Code, Call tree and Render tree every change the view marks has a mark at its place in the whole file or tree; a click goes there, and a hollow mark is a closed branch with a change in it; a new or deleted file has none
  tags: git, menus
IDE-100 a link to a claude.ai design in the chat, yours or the assistant's, opens in a window of its own; its menu has the browser too, and Build this with Claude, which puts the ask in the message box and sends nothing
  tags: assistants, designs
IDE-110 each side panel has a top and a bottom place: it shows two views, one over the other, exactly while a view lives in its bottom place, and one view at full height otherwise
  tags: panels
IDE-111 a view opens in the place it lives in: opening one changes the top of its panel and leaves the bottom alone, until you move a view there yourself
  tags: panels
IDE-112 the rails keep every icon whether a panel is folded or not; the one view shown has the whole hexagon, of two the top one its upper half and the bottom one its lower half, as outlines while folded
  tags: panels
IDE-113 the right panel works as the left one: a title over its view and no tabs, and its icon rail stays at the window's edge, open or folded, to switch its views
  tags: panels
IDE-114 a rail's icons are in two groups while a view lives in a bottom place: the views of the top place, a line, then the views of the bottom place, so where an icon sits says where it opens
  tags: panels
IDE-140 a plugin's tickets come into a panel as rows and nothing else: of the plugin's answer the app keeps the fields the plugin declared, each of its declared type, and a link only to the plugin's own sites, and draws the rows itself
  tags: panels, plugins, security
IDE-141 a block that wants a status, a project or your own tickets is searched for in the tracker itself, so a ticket is found however old it is; a panel whose plugin is off, not connected or silent says so and how to put it right
  tags: panels, plugins
IDE-142 the assistant that writes a panel is told the names of the statuses and projects your tracker has now, of the plugins that are on, so you can ask by your own status; no ticket is sent
  tags: panels, plugins, assistants, security
IDE-120 another project comes up in the view you are in, from wherever you switch: Code, a tree, the panels beside it and the side view stay; only its own files, tabs and selection come with it, and its Welcome tab shows only when it is new or has no file open
  tags: projects
IDE-121 the project button in the top bar opens the Projects list itself, repositories with their worktrees, to search and to pick from with the keys; Enter alone goes back to the project before this one; New worktree and Clone repository are under the list
  tags: projects
IDE-123 quick open finds the files .gitignore ignores too, inside ignored folders as well, noted as ignored and after the project's own that match as well; installed packages, tool caches and other checkouts inside the project are left out
  tags: your project's files
IDE-130 What changed lists what others brought to the target branch: a commit made in this checkout is never announced to you, pushed from that branch or not
  tags: git
IDE-131 a menu open on screen stays open until you pick or leave it: a file that finishes loading in Code doesn't take the focus from it
  tags: menus
IDE-132 a file's diff shows its changes wherever it is asked for, with an assistant's changes on screen too: from Changes in Code with a change in sight, from the file's row in the view it is in; a deleted file's opens in All changes
  tags: git, editor
IDE-133 the row over a file names the file's path, not the declaration the caret is in, and Show diff / Show file keeps its place on it whatever is selected
  tags: editor
IDE-134 Show diff in a file's Call tree or Render tree shows the diff in that tree: a new or changed call or element marked on its row, a gone one where it was, a changed declaration with its lines added and removed, and how many changed lines the tree has no row for, with the way to them in Code; Show file leaves the tree as it was
  tags: git, editor
IDE-135 a file's tab has its change letter exactly while Show diff is offered for it: when it differs from what Changes compares with, or changed since an assistant's chat started and was committed since; a diff whose changes are committed or reverted ends, and the file is plain code again
  tags: git, editor
IDE-150 what you set in the app, the plugins you turned on too, is there again each time it opens, also after an update
  tags: saving, plugins
IDE-151 a plugin that comes with the app stays on when an update brings new files of it, as long as it asks for nothing more than you allowed
  tags: plugins
IDE-160 a chat can go on in its assistant's own program, Claude Code, Codex or Gemini CLI as you installed it, and back in Chat, in one conversation; one of the two has it at a time, and going back asks first when that would cut something off
  tags: assistants
IDE-161 while a chat is in the terminal the app sends nothing into its conversation: what you ask from a menu is written where you type there, for you to send, and what a flow or another place would send is refused with the reason
  tags: assistants
IDE-162 an edit the assistant's program asks about opens over the editor as a diff, yours to change before you accept it; it never covers a file you are typing in, and put off it waits in its chat, which says it needs you
  tags: assistants
IDE-163 a program in the terminal is told of the open file or the lines you selected only while they are included, as Chat's messages are
  tags: assistants
IDE-164 closing a chat, discarding its copy or turning its assistant off ends its program in the terminal
  tags: assistants
IDE-170 Show what's inside files, in Settings, in Project, and in the Files menu, is kept for each project and on at first; off, a file in Files, in Changes and in the changes dialogs is one row with nothing to open
IDE-171 a right-click on the Git log's column names hides and shows Author, Date and Hash, kept for next time; branch and tag names come after a commit's subject
IDE-172 All changes and Compare list only the files that changed; files the change didn't touch are added to its diagram with Add files, drawn there beside the changes and taken off again, and never counted among them
IDE-173 the diff of a file starts with its first 300 lines and Show all, which says how many more there are; a line that was picked or has a comment is always shown
IDE-174 a file in a list of diffs is collapsed and opened again with its arrow, or all of them from the right-click menu; a lock file starts collapsed, and picking a file opens it
IDE-190 a panel can hold switches of the app's own settings: each is the setting itself, under the name and in the section Settings has for it, and changes only when you click it; the panel's file names which, never what one is called or set to
  tags: panels, settings
IDE-191 only settings that change how the app looks or what it tells you can be a switch in a panel; one that lets an assistant or the project do more by itself, as Bypass or tests without asking, stays in Settings, and a panel that names it is listed with why and never drawn
  tags: panels, settings, security
IDE-192 a panel can hold buttons for the app's own commands: each is a command of the command palette, under the name and with the key it has there, and runs only when you click it; the panel's file names which, never what one is called, what it is given or what follows it
  tags: panels, commands
IDE-193 only commands that look, move or check can be a button in a panel; one that commits, pushes, pulls, switches branch, deletes, closes, runs a script, or starts a terminal, a flow or an assistant stays where it is, and a panel that names it is listed with why and never drawn
  tags: panels, commands, security
IDE-194 a button that runs something in your project, as the tests, the contracts or a fetch, works only in a project you trust; in Restricted mode it is dimmed, says so and does nothing
  tags: panels, commands, security
IDE-195 a panel that came with the project is listed under From this project, with who changed it last and whether it is new or changed since you looked, and gets its place in the side bar only when you show it; the app tells of a project's panels once; a panel you made, shared or pasted here is shown at once
  tags: panels, sharing
IDE-196 New panel offers the app's ready-made panels: one is added as it is, with no assistant, as an ordinary panel you can change; each passes the check an assistant's answer passes, and the one that lists tickets needs Jira or Linear turned on
  tags: panels
IDE-197 a panel can be copied as text and pasted in another project: what is pasted is checked as strictly as an assistant's answer and saved for you only, under a name that is free
  tags: panels, sharing, security
IDE-200 every icon on the left and right rails can be moved to the top or the bottom of either rail, those of full views, Projects, Scripts and Settings included: its panel or its list opens where the icon is, and a full view still covers the main area
  tags: panels
IDE-201 an icon can be put anywhere among the others by dragging it along a rail or from its menu, and the order is kept: an icon that isn't there now keeps its spot, and a new one follows its usual neighbour
  tags: panels
IDE-202 several steps of a flow are selected as on the diagram, with ⇧ or ⌘ and a click or with a box drawn on the empty canvas, and moved, lined up, grouped and removed together, also from the right-click menu
  tags: flows, menus
IDE-203 only what can run in parallel becomes a group: 2 to 4 agent steps outside a group, not the start, that don't lead to different steps in the same case; otherwise the menu says why, and a step that edits gets its own copy of the project
  tags: flows, menus
IDE-204 every change in the flow editor can be undone and redone, each flow by itself; removing steps asks nothing, says what went and offers Undo; the icons and ⌘Z / ⇧⌘Z do the same wherever the focus is, except in a field you typed in, where the keys are about its words
  tags: flows
IDE-205 All changes and Compare have a switch, Hide whitespace changes, off at first and kept: on, files where only whitespace changed leave the window and the others are counted and drawn without it; off, those lines are drawn as changes; a file with comments always stays
  tags: git
IDE-206 From tickets in the Projects list groups by ticket: the ticket's title and key once, a tracker project's newest first, and under it a row for each project it is checked out in, by the project's name, with the branch only when one project has it twice; a folded ticket says how many of its projects run and need you; the other filters stay by project
  tags: projects
IDE-207 All changes and Compare list every file that changed in the repository, also when the open project is a folder of it; the Changes list holds the project's own files, the ones Commit and Revert take, and says how many more changed outside it
  tags: git
IDE-208 a change in the theme editor shows in the whole app at once and is kept only by Save; with changes, another section, a search in Settings and closing it ask first: Keep editing, Don’t save, which puts the theme back, or Save
  tags: settings
IDE-210 a theme can be asked of any assistant that is on, in words: it shows in the theme editor and is stored only by Save; another ask changes only what it is about, one Undo takes that back, and colours picked by hand stay
  tags: settings
IDE-211 of an assistant's answer only a name, a shape and plain colours are used: what can't be read or told apart goes back to it once, then the app moves what still can't be read and says which; it is sent the wish and the theme, nothing of a project, and needs none
  tags: settings, security
IDE-212 a notification a flow sends shows in every view, under the flow's name, and opens its run; several wait in line, the app's own messages take none away, one that says something is wrong stays until you close it and the time of the others counts only while the window is in front; in the background it is a system notification too, under the setting that covers waiting assistants
  tags: flows
IDE-213 a notification changes nothing else in a flow: the run ends as it would without it, and the next step is told what the step before it said
  tags: flows
IDE-214 what flows told you is kept behind the bell in the status bar, newest first and across a restart, the last hundred until you clear them; it counts the ones you haven't seen, and isn't there while there are none
  tags: flows
IDE-209 a right-click on either rail, on an icon or beside them, offers New panel…: the panel an assistant makes, or a ready-made one, opens in the place that was clicked, the top or the bottom one of that side
  tags: panels, menus
IDE-215 Overview, a full view, is a map of every checkout the Projects list knows: a ticket is a frame round the projects it is checked out in, one without a ticket is a card of its own in no group, and a card says its branch, what changed, its request, what runs there and what its assistant does
  tags: projects
IDE-216 a click on a card of the Overview shows what changed there beside the map, and on a ticket what changed in each of its projects, without opening any: a worktree's since its branch started, commits included, a main checkout's since its last commit, and it says which
  tags: projects, git
IDE-217 the Chat beside the Overview's map is the project's own chat, whichever project is open: a message sent there runs in that project with its own mode, assistant and queue, and the open project's chat stays as it was
  tags: projects, assistants
IDE-218 a ticket's Chat in the Overview lists its projects' chats, and one message goes to each project picked under To, as a message of its own in each
  tags: projects, assistants
IDE-219 the Overview's right-click menus are about what was clicked, a card, a ticket, the map, a file or a chat; what a ticket's menu does to several projects at once and can't be taken back, Commit and Remove worktrees, asks first with the projects to pick from, and a worktree with changes that aren't committed is kept until it is ticked again
  tags: projects, menus, git
IDE-220 a card dragged on the Overview's map stays where it was put, also after a restart, until Arrange again; the others keep their places when an assistant or a script starts
  tags: projects
IDE-221 the desktop app's menu bar has a Panels menu: the side, right and bottom panels, every view and full view that has an icon, a plugin's and your own included, and the bottom panel's Problems, Usages, Scripts and Terminal, each checked while it is on screen; a click shows it where it lives, or hides it as its icon does
  tags: panels, menus
