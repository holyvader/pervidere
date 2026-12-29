# Why: The backends file

## BFILE-5 a folder is used for a backend that names its repository only when it's a copy of it
Bart (2026-12-29): a backend that is already on the computer should only need its folder, and the repository is optional. A folder that isn't in git, or has no origin, was refused before. When the file does name a repository, a folder of another one would show the wrong server's code, so that is still refused

## BFILE-7 a picked folder says the rest: its repository, without a sign-in, and its place in it; one without a repository works too
Bart (2026-12-29): "if it is tracked by git it should prefill repository itself". The address goes into a file kept in git, so a token in the folder's origin is taken out, and an origin that is only a path on this computer isn't filled in
