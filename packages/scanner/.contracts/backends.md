# The backends file
tags: frameworks

`.pervidere/backends.json` says which repositories answer the project's requests. It's kept in git.

## Always
BFILE-1 where a copy is on this computer is never written into the file
BFILE-2 an address with a password or token in it is never saved
BFILE-3 a file that can't be read is never written over
BFILE-4 saving keeps what the app doesn't know in the file, and never writes outside the project or a backend it leads to
BFILE-5 a folder is used for a backend that names its repository only when it's a copy of it
BFILE-6 a server in another language gives its endpoints and fields from its own OpenAPI file; no address in it is ever fetched
BFILE-7 a picked folder says the rest: its repository, without a sign-in, and its place in it; one without a repository works too
BFILE-8 the backends of the other opened projects are told beside the list, never written into it
