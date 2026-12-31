# Your project and your repository
tags: your project's files

What the app may do to your files. Reading is free; anything it writes is what you asked for.

## Always
GIT-1 looking at another branch or a comparison leaves the repository exactly as it was
GIT-2 a commit takes only the files you ticked
GIT-3 a push never forces
GIT-4 switching a branch never loses work: it's refused, or your changes are put aside and kept
GIT-5 reverting changes keeps a backup that brings them back
GIT-6 what a branch or a pull or merge request changed is counted from the same point everywhere: where it left the branch it goes into, as origin has that branch, not an older copy of it here; for a request that branch is read from origin first
GIT-7 a comparison lists every file git says changed, one where only whitespace did too, with the line counts GitHub and GitLab show; an element counts as changed only when more than its whitespace did
GIT-8 when the open project is a folder of its repository, its changes and a comparison also name the files that changed elsewhere in the repository, apart from its own, and review comments on them are read and written too; Commit and Revert take only its own
FILE-1 reading a project writes nothing into it
FILE-2 nothing outside the project, or in its .git folder, is created, moved or deleted
FILE-3 a new, renamed or moved file never replaces another
FILE-4 a deleted file goes to the Trash when the computer has one
FILE-5 a file is pasted from another folder only when that folder is a project of the app too
