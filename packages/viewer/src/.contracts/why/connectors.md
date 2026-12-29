# Why: Backend connectors

## CONN-1 a connector stands for a request only on the ways that go through the function it hangs on
Bart (2026-12-29): calls end in a generic API client, so the endpoint is lost. The request is sent by a function every call shares (`fetchWithTimeout`), so a connector can't hang there: it hangs on the function in which it's always one request (`getBooking`)

## CONN-2 a connector is never used where the code itself tells the request
Decided with the plan (2026-12-29): the scanner's answer is exact and follows the code as it changes, a connector is somebody's word from another day

## CONN-3 a request a connector tells says who said so, by hand or which assistant, wherever it is shown
BACK-2 says nothing is guessed. A connector is a statement about the code, not a reading of it, so it's never shown as if the scanner had found it

## CONN-6 a request the code doesn't tell can be put to any assistant that is on: from its row, its menu, and for all of them at once from the Backends dialog
Bart (2026-12-29): "have an option to ask AI to generate backend connectors". It's asked only when the user starts it (his pick), and for Codex and Gemini as for Claude (AI-1)

## CONN-8 what an assistant proposes is reviewed before any of it is kept, and what is kept says which assistant told it
Bart's pick (2026-12-29): an assistant's connector counts only after it's accepted in a review. The mark stays afterwards, so a wrong one can be traced to who said it

## CONN-9 a connector says it may be out of date when the function it hangs on changed since it was said, or a line it quotes isn't in the code as quoted; it stays in use until someone says it's still right, changes it or removes it
A connector is somebody's word from another day (CONN-2). Most changes to a function don't change its request, so the connector keeps working and only says so; dropping it would lose the endpoint on every edit

## CONN-11 after the project is read again, the new requests the code doesn't tell are counted and offered to an assistant; none is asked by itself
Bart (2026-12-29): "Also offered after a rescan finds new open requests (never started by itself)". An assistant costs time and tokens, so it starts only on a click
