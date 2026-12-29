# Backends in other repositories
tags: frameworks

A request goes on into the repository that answers it.

## Always
BACK-1 a request goes only to a backend whose `answers` its address starts with, the longest start first; a backend that says no start gets what no other takes, but never an address with another server's name in it
BACK-2 when several endpoints could answer, all are shown and none is chosen until the user picks one
BACK-3 a backend's repository is read when the first request into it is opened, not with the project
BACK-4 a backend's code opens read-only, in the same window, with the repository's name and branch
BACK-6 a backend's own requests go on into its own backends, as its own file says; the way there is shown by name
BACK-7 requests that come back to an endpoint already gone through stop there, and say so
BACK-8 an endpoint says who asks it only from projects whose own file names this repository; one that only may ask it is told apart
BACK-9 asked which backend answers a request, the ones already added come first, this project's and then other projects'; a new one is an extra choice
BACK-10 choosing a folder is enough to add a backend
BACK-5 a request answered by no backend looks as it did before
