/** CSS variable of a colour token: `kind.serverAction.solid` → `var(--chakra-colors-kind-server-action-solid)`. */
export const tokenVar = (token: string) => `var(--chakra-colors-${token.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replaceAll(".", "-")})`;

/**
 * A selector for <html> and every element inside it that re-opens Chakra's token scope. Chakra
 * declares its token values on `:root, .light` and `.dark, .dark .chakra-theme:not(.light)`, so an
 * element carrying `.light` / `.dark` (React Flow's root takes its colour mode as a class) declares
 * the built-in values again and everything under it reads those. An override written for <html> (a
 * theme's seeds, a diagram palette) is declared there too, so it wins inside the canvas as well (N3).
 */
export const inTokenScopes = (html: string) => `${html}, ${html} :is(.light, .dark, .chakra-theme)`;
