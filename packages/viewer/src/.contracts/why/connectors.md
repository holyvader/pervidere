# Why: Backend connectors

## CONN-1 a connector stands for a request only on the ways that go through the function it hangs on
Bart (2026-12-29): calls end in a generic API client, so the endpoint is lost. The request is sent by a function every call shares (`fetchWithTimeout`), so a connector can't hang there: it hangs on the function in which it's always one request (`getBooking`)

## CONN-2 a connector is never used where the code itself tells the request
Decided with the plan (2026-12-29): the scanner's answer is exact and follows the code as it changes, a connector is somebody's word from another day

## CONN-3 a request a connector tells says who said so, by hand or which assistant, wherever it is shown
BACK-2 says nothing is guessed. A connector is a statement about the code, not a reading of it, so it's never shown as if the scanner had found it
