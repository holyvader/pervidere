import { ChakraProvider, EnvironmentProvider } from "@chakra-ui/react";
import createCache from "@emotion/cache";
import { CacheProvider } from "@emotion/react";
import { type ReactNode, useMemo } from "react";
import { system } from "./theme.ts";

/*
 * The design system in a second window of the app (the live preview's): React draws there through a
 * portal, and everything that reads "the" document follows: styles go into that window's head, menus,
 * popovers and tooltips open in it. The app's plain CSS, theme and text size are copied by `mirrorLook`.
 */

/** Around what is drawn in `win` (inside a portal into its body). */
export function DesignSystemWindow({ win, children }: { win: Window; children: ReactNode }) {
  const doc = win.document;
  const cache = useMemo(() => createCache({ key: "css", container: doc.head }), [doc]);
  return (
    <EnvironmentProvider value={() => doc}>
      <CacheProvider value={cache}>
        <ChakraProvider value={system}>{children}</ChakraProvider>
      </CacheProvider>
    </EnvironmentProvider>
  );
}
