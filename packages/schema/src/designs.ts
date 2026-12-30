/*
 * Links to claude.ai designs (a design canvas, or any other artifact: the address doesn't say which).
 * The app opens them in a window of their own, and Claude can read them. Pure.
 */

const LINK = String.raw`https://claude\.ai/(?:code/)?artifact/([\w-]{8,64})`;
const ONE = new RegExp(`^${LINK}/?(?:[?#]\\S*)?$`);
const ANY = new RegExp(`${LINK}(?![\\w-])`);

/** The id of the design a link opens, or undefined when it isn't one. */
export const designId = (url: string): string | undefined => ONE.exec(url)?.[1];

/** Whether a text has a link to one. */
export const hasDesignLink = (text: string): boolean => ANY.test(text);
