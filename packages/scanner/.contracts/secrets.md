# Keys, passwords and plugins
tags: security

## Always
SEC-1 a saved key or password is only in the computer's keychain: never in a file, never sent back to the screen
SEC-2 a plugin reaches only the addresses it declares, and never one inside your network
SEC-3 a key goes only to the addresses declared for it, and never comes back in an answer
SEC-4 a new project can be read and saved, but launching tools requires current session approval for its assistant definitions
SEC-5 project file operations respect canonical boundaries and protected directories
SEC-6 project logins and assistant attachments have limited scope and lifetime
SEC-7 a worktree the app makes from a chat is trusted only while its project is and their assistant files are the same; restricting either one restricts it
SEC-8 every project can be reviewed and trusted: linked, large or unreadable assistant files are named in the review, followed as far as they go, and a change in them takes the trust back
SEC-9 a folder read as a backend opens its code read-only without being a project; nothing runs in it until it is opened as one and trusted
