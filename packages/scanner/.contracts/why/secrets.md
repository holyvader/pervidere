# Why: Keys, passwords and plugins

## SEC-4 a new project can be read and saved, but launching tools needs your approval, which then stays, also after a restart and when its assistant files change, until you restrict the project
Bart (2026-12-29): "once trusted - it should stay like that". Before, trust ended with the app and with every change of a flow, agent or skill, also one saved in the app. The price: assistant files that come with a pull run without another question. Trust is kept in the app's data folder, never in the project, and only for the same folder: another one put at its path is asked about
tickets: #235, #236

## SEC-7 a worktree the app makes from a project, in the Projects list, for a ticket or from a chat, is trusted while the project is, whatever their assistant files; restricting either one restricts it
Bart (2026-12-29) chose this over a review for each worktree: the work asked for in a trusted project goes on without another click. Nothing is copied: the project's approval is looked up each time, so it ends with the project's. At first only a chat's worktree with the same assistant files followed its project. Bart (2026-12-31) still got the question for New worktree in a trusted project: "this trust is inherited". The files aren't compared any more: git-ignored ones, such as .claude/settings.local.json, are never in a new worktree, so they differed in most projects. The price, as in SEC-4: a worktree started from someone else's branch brings that branch's files without a question. One made from another worktree follows the project, so removing the first doesn't restrict the second. Worktrees made by git outside the app are reviewed like any folder
tickets: #234, #301

## SEC-8 every project can be reviewed and trusted: linked, large or unreadable assistant files are named in the review, and followed as far as they go
A project whose CLAUDE.md is a link, or whose skills are a shared folder, could not be trusted at all: the review was refused, so nothing in it ran. Links are common there. The user decides, told what is unusual. Past 2048 entries or 16 MiB a file is only named
tickets: #235, #236

## SEC-9 a folder read as a backend opens its code read-only without being a project; nothing runs in it until it is opened as one and trusted
The project check (SEC-5) refused the code of a backend in another repository (BACK-4). The app reads only folders it already read as a backend in this session, one file at a time, and never writes there
tickets: #235, #236

## SEC-10 the copy of a project the app makes for a thread or a flow is trusted while the project is, whatever their assistant files; another branch run beside the project only with the same assistant files
Such a copy holds what is committed, so with flow or agent files uncommitted or git-ignored it always differed, and a flow stopped at its Commit step after its work. Bart (2026-12-29) chose to let it follow the project: the app made it from a project already trusted, whose own files may change too (SEC-4). A branch or a PR run in Compare can come from someone else, so it keeps the check
tickets: #240

## SEC-11 the editor's link to an assistant's program answers only that program, on this computer: it needs a token made for that one run, takes no web page, and is told of in a file only you can read, which goes when the program ends
The link hands out the lines you select and takes edits, so another program or a page in a browser must not reach it. Claude Code and Gemini CLI both read a token from a file in the user's own folders and send it with every connection; a web page can open a WebSocket to 127.0.0.1, so any with an Origin, or that came by another name, is refused
tickets: #285

## SEC-12 in a worktree the app made, Claude reads the whole worktree without asking, also when the project is one folder of it; reading outside it, through a link that leads out, or what your own rules ask about still asks, and so does writing outside the project
Bart (2026-12-31) got a question for every file search of a flow's review: the project was apps/web of a monorepo and the package it looked in was in the worktree's own node_modules, two folders up. Claude Code counts only the folder it works in as the project, the rule it offers ends with the turn, and a parallel step isn't offered one. The folder isn't added to Claude Code's own (additionalDirectories): that would also let edits there go ahead in Accept edits. Only worktrees the app made, not any repository: a home folder can be one too. Codex never asks before reading, and Gemini refuses to read there instead of asking
tickets: #298
