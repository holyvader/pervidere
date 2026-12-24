# How the app looks

The design system says what things look like; the screens only use it. Exceptions from before these rules
are counted per file in test/look.test.ts, and the counts only go down.

## Rules
LOOK-R1 a colour comes from the theme, never written as a value
LOOK-R2 text follows the Text size setting; only the diagram has fixed sizes
LOOK-R3 a transition takes one of the four durations of the design system
LOOK-R4 every scrollbar is the design system's
LOOK-R5 the one loading icon is the design system's Spinner: no other turning arc
LOOK-R6 a shape with cut corners is never rounded too
