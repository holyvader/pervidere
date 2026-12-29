# Why: Java, Kotlin and C# backends

## LANG-1 a backend written in Java, Kotlin or C# shows its endpoints with their whole address and the method that answers each: Spring, JAX-RS and Micronaut annotations, Ktor's routes, ASP.NET's controllers and minimal APIs
Bart (2026-12-29) asked for the call tree to go on from a frontend's request to the database when the backend isn't TypeScript (step 5 of the backend connectors plan). The three are read with tree-sitter's grammars, as WebAssembly: one way of reading for all three, nothing to compile per platform, and no Java or .NET needed on the user's computer

## LANG-2 a call reaches the class it is made on by the type written for it, the only implementation of an interface included; where no type is written nothing is linked
Tree-sitter gives the syntax, not the types. A field's, a parameter's or a variable's written type is the one thing that tells which class a call is made on, so that is all that's used. BACK-2 says nothing is guessed: a call on a name several classes share, with no package or import to tell them apart, stays out

## LANG-5 the desktop app ships the grammars, and a backend is still read without them: its Java, Kotlin and C# code is left out
A compiled server has no folder of its own, so the grammars are a folder of the app's resources, named to the server in PERVIDERE_GRAMMARS_DIR (as tsgo is). A build without them must still open a TypeScript backend
