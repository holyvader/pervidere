/*
 * Before Settings closes or shows another section, what is open in it may ask first (the theme editor's
 * unsaved changes, IDE-207). Apart from lib/themeDraft.ts, so the store needs nothing of the design system.
 */
type Guard = (go: () => void) => void;
let guard: Guard | undefined;

export const setSettingsGuard = (g: Guard) => void (guard = g);

/** Runs `go`, at once or after the question. */
export const leaveSettings: Guard = (go) => (guard ? guard(go) : go());
