# Requests
tags: frameworks

What a front end asks a server for, wherever the address is put together.

## Always
REQ-1 a request sent through the app's own function shows the address and method its caller gives
REQ-2 a client's base address is kept beside the path, never lost and never mixed into it
REQ-3 a value that only fills in a part of a path leaves the path as it's written
REQ-4 a request handed over whole to a function whose own sending can't be read (a generated client's `request({ path, method })`) is told where it's handed over, with its method, its path and the base address its client is made with
REQ-5 a call through what a function of the same file gave back (`const { bookingApi } = await this.connect()`) is the method of the class that function made
REQ-6 a class that is only made somewhere shows none of the requests its methods hand over there
