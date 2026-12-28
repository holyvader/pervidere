# Backends in other repositories
tags: frameworks

A request goes on into the repository that answers it.

## Always
BACK-1 a request goes only to a backend whose `answers` its address starts with, the longest start first
BACK-2 when several endpoints could answer, all are shown and none is chosen until the user picks one
BACK-3 a backend's repository is read when the first request into it is opened, not with the project
BACK-4 a backend's code opens read-only, in the same window, with the repository's name and branch
BACK-6 a backend's own requests go on into its own backends, as its own file says; the way there is shown by name
BACK-7 requests that come back to an endpoint already gone through stop there, and say so
BACK-8 an endpoint says who asks it only from projects whose own file names this repository; one that only may ask it is told apart
BACK-5 a request answered by no backend looks as it did before
