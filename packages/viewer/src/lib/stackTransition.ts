/**
 * A change of the render stack's place (a block zoomed into or out of, Back / Forward, another entry
 * point) through the View Transitions API while the stack is shown: the view registers how
 * (`setStackTransitionRunner`); `morph` = the same entry point, so its blocks (named by their path)
 * glide to their new places — another entry point just crossfades. Without the view (or the API),
 * the change happens at once.
 */
export type StackTransitionRunner = (update: () => void, morph: boolean, after?: () => void) => void;

let runner: StackTransitionRunner | undefined;

export function setStackTransitionRunner(run: StackTransitionRunner | undefined) {
  runner = run;
}

/** `after`: once the transition has played (what needn't be part of it, and would stall it: the details). */
export function stackTransition(update: () => void, morph: boolean, after?: () => void) {
  if (runner) runner(update, morph, after);
  else {
    update();
    after?.();
  }
}
