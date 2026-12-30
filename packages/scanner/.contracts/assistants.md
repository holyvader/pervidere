# Agents, skills and flows with each assistant
tags: assistants

Claude Code, Codex and Gemini CLI each keep their own agents and skills. The app reads and changes those, so they work the same without it.

## Always
LIB-1 an assistant's agents and skills are the ones in its own folders, and the app's built-in roles
LIB-2 an agent or skill is saved in the assistant's own format, and a change keeps the rest of its file
LIB-3 giving an agent or skill to another assistant never replaces one it has, and says what stayed behind
LIB-4 the app's own skill gives way to one of yours with the same name, wherever it's used
LIB-5 what you call an agent, a skill or a flow is kept in its own file beside its ID, where the assistant leaves it alone, and never changes the ID
ENG-1 every assistant takes on a role with its instructions, model and limits; one that only reads changes nothing, whatever the mode
ENG-2 a skill you name with / is handed to the assistant in use, and one you switched off isn't used
ENG-3 a flow's parallel step edits only the file it may write, or only its own copy of the project, whichever assistant runs it
ENG-4 a role works with the skills you gave it, whichever assistant takes it on, and they are kept in that assistant's own file
ENG-6 Claude reads a claude.ai design only in a conversation that links to one, and never publishes or changes one from the app, whatever the mode
ENG-5 a flow's step that names a skill starts with it, with every assistant, also where the skill is switched off
