# Why: Java, Kotlin and C# backends

## LANG-1 a backend written in Java, Kotlin or C# shows its endpoints with their whole address and the method that answers each: Spring, JAX-RS and Micronaut annotations, Ktor's routes, ASP.NET's controllers and minimal APIs
Bart (2026-12-29) asked for the call tree to go on from a frontend's request to the database when the backend isn't TypeScript (step 5 of the backend connectors plan). The three are read with tree-sitter's grammars, as WebAssembly: one way of reading for all three, nothing to compile per platform, and no Java or .NET needed on the user's computer

## LANG-2 a call reaches the class it is made on by the type written for it, the only implementation of an interface included; where no type is written nothing is linked
Tree-sitter gives the syntax, not the types. A field's, a parameter's or a variable's written type is the one thing that tells which class a call is made on, so that is all that's used. BACK-2 says nothing is guessed: a call on a name several classes share, with no package or import to tell them apart, stays out

## LANG-5 the desktop app ships the grammars, and a backend is still read without them: its Java, Kotlin and C# code is left out
A compiled server has no folder of its own, so the grammars are a folder of the app's resources, named to the server in PERVIDERE_GRAMMARS_DIR (as tsgo is). A build without them must still open a TypeScript backend

## LANG-6 a message sent through MediatR reaches the class that handles its type
Bart (2026-12-29) asked for it once he heard the call tree stopped at `mediator.Send(…)`: in many C# backends every endpoint is that one line. The handler is told by the message's written type (`IRequestHandler<Command, …>`), the same in the code as at run time, so nothing is guessed; where the same names repeat in several features, the caller's namespace tells which

## LANG-7 a repository written with an entity's type (IRepository<Order>) makes that entity's database calls
One repository class for every table is common in C#, and its methods are often a library's. The type it's written with says the table, but only when that type is an entity the code declares (a set of a context, an @Entity): any other type tells nothing
