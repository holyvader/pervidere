# Why: The connectors file

## CFILE-5 an assistant asked what requests are reads the project and changes nothing; what it proposes is in no file until the user accepts it
Bart (2026-12-29) took the plan's pick: an assistant's connector counts only after it's accepted in a review. BACK-2 says nothing is guessed, and an assistant's word is a guess until somebody looked at it

## CFILE-6 a proposed connector holds only when every line it quotes is in the code as quoted, it hangs on a function the app asked about, and its endpoint is one the backend has
An assistant can name a request from a function's name alone. The quoted line is the one thing the app can check without understanding the code, so a connector without one that reads as quoted is dropped. The assistant reads only the project; the backend's endpoints are listed for it, so SEC-9 stays as it is

## CFILE-10 proposals waiting for a review are kept until they are accepted or dropped, also when the app is closed, and never in the project
Bart (2026-12-30) asked an assistant to connect requests, opened another project, and found nothing of it afterwards. Proposals take an assistant minutes and tokens, so they wait in the app's cache folder for the project; the project itself gets only what was accepted (CFILE-5)

## CFILE-11 when asking an assistant can't start, or it tells nothing, the message says in plain words what is wrong and what to do about it
Bart (2026-12-30), shown "work: the ways to a sender are lists of the project's functions": "this error must say in simple words what is about and how to fix it". A message names the request, says whether the fault is the app's or the project's size, and ends with the next step
