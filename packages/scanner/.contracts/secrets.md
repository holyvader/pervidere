# Keys, passwords and plugins
tags: security

## Always
SEC-1 a saved key or password is only in the computer's keychain: never in a file, never sent back to the screen
SEC-2 a plugin reaches only the addresses it declares, and never one inside your network
SEC-3 a key goes only to the addresses declared for it, and never comes back in an answer
SEC-4 a new project can be read and saved, but launching tools needs your approval, which then stays, also after a restart and when its assistant files change, until you restrict the project
SEC-5 project file operations respect canonical boundaries and protected directories
SEC-6 project logins and assistant attachments have limited scope and lifetime
SEC-7 a worktree the app makes from a project, in the Projects list, for a ticket or from a chat, is trusted while the project is, whatever their assistant files; restricting either one restricts it
SEC-8 every project can be reviewed and trusted: linked, large or unreadable assistant files are named in the review, and followed as far as they go
SEC-9 a folder read as a backend opens its code read-only without being a project; nothing runs in it until it is opened as one and trusted
SEC-10 the copy of a project the app makes for a thread or a flow is trusted while the project is, whatever their assistant files; another branch run beside the project only with the same assistant files
SEC-11 the editor's link to an assistant's program answers only that program, on this computer: it needs a token made for that one run, takes no web page, and is told of in a file only you can read, which goes when the program ends
SEC-12 in a worktree the app made, Claude reads the whole worktree without asking, also when the project is one folder of it; reading outside it, through a link that leads out, or what your own rules ask about still asks, and so does writing outside the project
