# Why: Backends in other repositories

## BACK-1 a request goes only to a backend whose `answers` its address starts with, the longest start first; a backend that says no start gets what no other takes, but never an address with another server's name in it
Bart (2026-12-29) asked why the starts are needed. They only tell several backends apart, and most projects have one, so the field is optional now (`*` in the file). `https://api.stripe.com` written in the code is somebody else's server, so it is never given to a backend that didn't ask for it

## BACK-9 asked which backend answers a request, the ones already added come first, this project's and then other projects'; a new one is an extra choice
Bart (2026-12-29): "show existing one at first, new one is an additional option"
