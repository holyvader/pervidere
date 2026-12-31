# Your project and your repository: why

## GIT-6 what a branch or a pull or merge request changed is counted from the same point everywhere: where it left the branch it goes into, as origin has that branch, not an older copy of it here; for a request that branch is read from origin first
Bart (2026-12-31): All changes showed 129 files of a merge request where GitLab showed 56, and "this should be applied also to everywhere - we must be consistent". The local copy of the target branch was compared with; when it is behind and the branch has taken in the newer one, everything the target got in between counts as the branch's own. Without a network (a branch, the Changes list, the Git log) the later of the local branch and origin's last fetched one is used. A merged request is counted from where it left the branch before the merge, or nothing would show
tickets: #293

## GIT-7 a comparison lists every file git says changed, one where only whitespace did too, with the line counts GitHub and GitLab show; an element counts as changed only when more than its whitespace did
Such files were left out of comparisons and listed in Changes. Bart (2026-12-31) asked for the same count as GitLab everywhere; listing these files is the assistants' reading of that, not yet confirmed by Bart. Elements stay unmarked, so a formatter's run doesn't light up the diagram
tickets: #293

## GIT-8 when the open project is a folder of its repository, its changes and a comparison also name the files that changed elsewhere in the repository, apart from its own, and review comments on them are read and written too; Commit and Revert take only its own
Bart (2026-12-31) opens a project in a subfolder and wants All changes and a merge request to show the files changed higher up, from the git root. They come apart from the project's own because a commit or a revert there must never touch a folder that isn't open
tickets: #302
