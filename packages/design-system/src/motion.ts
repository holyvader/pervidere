/**
 * Motion: four durations and one curve for the whole app (the IDE way: content changes in the
 * same frame; only what moves in space eases).
 *
 * - instant (no token): switching tabs and views, the selection, palette results, anything the user
 *   drags, zooms, scrolls or types into.
 * - hover: hover / pressed backgrounds, tooltips fading in.
 * - popover: menus, popovers, the palette, tooltips' cards (fade + a 4px slide).
 * - panel: side panels and sheets opening, collapsing, appearing.
 * - relayout: the diagram's camera (fit, focus, glide), re-layout, render stack morphs.
 *
 * In CSS use the variables (`var(--pv-dur-panel)`, `var(--pv-ease)`): they are 0ms under
 * `prefers-reduced-motion`. In script use `motionMs(key)`, which reads the same preference.
 */
export const MOTION = { hover: 100, popover: 140, panel: 180, relayout: 220 } as const;
export type MotionKey = keyof typeof MOTION;

/** The one curve (ease-out, quick start, soft landing). */
export const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** A duration as its CSS variable, for inline styles: `transition: \`width ${dur("panel")} ${EASE}\``. */
export const dur = (key: MotionKey) => `var(--pv-dur-${key})`;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A duration in milliseconds for script-driven motion (React Flow's camera…): 0 with reduced motion. */
export const motionMs = (key: MotionKey) => (reduced() ? 0 : MOTION[key]);

/** The CSS variables, set on :root by the theme (and zeroed under reduced motion). */
export const motionVars = Object.fromEntries([...Object.entries(MOTION).map(([k, v]) => [`--pv-dur-${k}`, `${v}ms`]), ["--pv-ease", EASE]]);
export const motionVarsReduced = Object.fromEntries(Object.keys(MOTION).map((k) => [`--pv-dur-${k}`, "0ms"]));
