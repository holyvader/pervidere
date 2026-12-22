# Pervidere identity

[Brand guidelines (PDF)](Pervidere-brand-guidelines.pdf)

Tagline: **See beyond the code.**

Use [the full symbol](pervidere-iso.svg) from 24 px and [the monochrome silhouette](pervidere-mono.svg) at smaller sizes. For the wordmark, use [logo.svg](logo.svg) on light backgrounds and [logo-dark.svg](logo-dark.svg) on dark backgrounds. Keep the desktop loading copies in sync.

## macOS

The desktop icon source is `packages/desktop/icon.svg`. The app and volume use `icons/icon.icns`. The PNG is the 1024 px export.

The English installer artwork lives in `packages/desktop/dmg`. The optional Polish version lives in its `pl` subdirectory. To package in Polish, copy both Polish PNGs into the parent directory in your build checkout before running `bun run desktop:build` on macOS. The language is fixed at build time.

Both backgrounds reference the desktop loading logo in `packages/desktop/loading/logo.svg`. After editing it or either HTML file, run `bun packages/desktop/dmg/render.ts` and commit both PNG pairs. The disk mounts as `Pervidere <version>`. The build mounts the final DMG read-only, checks the Finder background metadata and decodes `.background/background.tiff` before reporting success.

Keep the background free of icon artwork and file labels. Finder places the app and Applications link at (165, 192) and (495, 192) in a 660 × 400 window. Verify both 1× and 2× backgrounds in Finder.
