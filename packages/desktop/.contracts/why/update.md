# Why: updating the app

## UPD-4 updates are read from the release's own files, not GitHub's API
Signed out, GitHub's API allows 60 requests an hour per IP address, shared by everything on the same
network or VPN, so the check could be refused though the app asks once a day. Bart chose a file in the
release over using the GitHub CLI's sign-in, which only some Macs have (2026-12-29). `package.ts` writes
latest.json, with the archive's size and SHA-256; release.yml publishes it. Versions up to 0.8.107 still
read the API's release list, so the archive keeps its name and the tag stays `desktop-v<version>`.
