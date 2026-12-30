/*
 * The words of an error (MSG-1, .contracts/messages.md): what is wrong, in plain words, and what to do about it.
 * A check that fails names a thing and what it should be; who can put it right decides the rest of the sentence.
 */

/** The app's own window asked its server wrongly: never the user's doing. */
export const appSent = (what: string, wants: string): string =>
  `The app asked its server for something in a way the server can't take: ${what} should be ${wants}. This is a mistake in the app, not something you did. Try again, and restart the app if it comes back.`;
export const NOT_JSON = appSent("the request", "sent as JSON");

/** A plugin asked the app wrongly. */
export const pluginSent = (what: string, wants: string): string =>
  `A plugin asked the app for something in a way the app can't take: ${what} should be ${wants}. This is a mistake in the plugin, not something you did. If it keeps happening, turn the plugin off in Settings › Plugins and tell its author.`;

/** A plugin's own description of itself (plugin.json). */
export const inManifest = (what: string, wants: string): string => `${what} should be ${wants}. Correct it in the plugin's plugin.json.`;

/** A file kept with the project that a person may have written by hand. */
export const inFile = (file: string, what: string, wants: string): string => `${what} should be ${wants}. Correct it in ${file}.`;

/** A flow (its editor, or its file under .claude/loops). */
export const inFlow = (what: string, wants: string): string => `In this flow, ${what} should be ${wants}. Change it in the flow's editor, or in its file under .claude/loops.`;
export const flowNeeds = (version: number, what: string): string => `This flow has ${what}, which needs "version": ${version} or higher. Raise the version at the top of the flow's file under .claude/loops.`;

/** Something the user typed or picked. */
export const youGave = (what: string, wants: string): string => `${what} should be ${wants}. Change it and try again.`;
