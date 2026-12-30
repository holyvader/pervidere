# The connectors file
tags: frameworks

`.pervidere/connectors.json` says what a request is where the code alone can't tell. It's kept in git, beside the backends file.

## Always
CFILE-1 a connector names only files of the project: never a folder of this computer, a path that leads out of it, or an address with a sign-in in it
CFILE-2 a file that can't be read is never written over, and one changed since it was shown isn't either
CFILE-3 saving keeps what the app doesn't know in the file
CFILE-4 one function has one connector for one sender
CFILE-5 an assistant asked what requests are reads the project and changes nothing; what it proposes is in no file until the user accepts it
CFILE-6 a proposed connector holds only when every line it quotes is in the code as quoted, it hangs on a function the app asked about, and its endpoint is one the backend has
CFILE-7 what doesn't hold goes back to the assistant once; what still doesn't is left out, and said
CFILE-8 in Restricted mode no assistant is asked about a project's requests
CFILE-9 the list says which connectors quote a line that isn't in the code as quoted any more
CFILE-10 proposals waiting for a review are kept until they are accepted or dropped, also when the app is closed, and never in the project
CFILE-11 when asking an assistant can't start, or it tells nothing, the message says in plain words what is wrong and what to do about it
