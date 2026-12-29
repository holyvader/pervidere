# Why: The connectors file

## CFILE-5 an assistant asked what requests are reads the project and changes nothing; what it proposes is in no file until the user accepts it
Bart (2026-12-29) took the plan's pick: an assistant's connector counts only after it's accepted in a review. BACK-2 says nothing is guessed, and an assistant's word is a guess until somebody looked at it

## CFILE-6 a proposed connector holds only when every line it quotes is in the code as quoted, it hangs on a function the app asked about, and its endpoint is one the backend has
An assistant can name a request from a function's name alone. The quoted line is the one thing the app can check without understanding the code, so a connector without one that reads as quoted is dropped. The assistant reads only the project; the backend's endpoints are listed for it, so SEC-9 stays as it is
