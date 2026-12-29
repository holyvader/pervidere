# The connectors file
tags: frameworks

`.pervidere/connectors.json` says what a request is where the code alone can't tell. It's kept in git, beside the backends file.

## Always
CFILE-1 a connector names only files of the project: never a folder of this computer, a path that leads out of it, or an address with a sign-in in it
CFILE-2 a file that can't be read is never written over, and one changed since it was shown isn't either
CFILE-3 saving keeps what the app doesn't know in the file
CFILE-4 one function has one connector for one sender
