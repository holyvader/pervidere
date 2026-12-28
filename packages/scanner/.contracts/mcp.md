# MCP servers
tags: frameworks

The tools your assistants get from elsewhere. Claude Code, Codex and Gemini CLI each keep their own list; the app reads and changes those.

## Always
MCP-1 an assistant's MCP servers are the ones in its own files: the app keeps no list of its own, so they work the same without it
MCP-2 a change touches only the server you changed, for the assistants you picked; a file the app can't read or follow is never written
MCP-3 a secret in a server's headers or variables is never sent to the screen; it's written only where that assistant keeps it
MCP-4 a server that came with the repository isn't used by Claude until you say so
MCP-5 an MCP server's command gets only what you typed after it; what's attached and the contracts stay out of it
MCP-6 an MCP server starts only for a message you send, or when you ask for its connection or its commands
