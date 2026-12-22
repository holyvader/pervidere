# Pervidere identity

[Brand guide (PDF, Polish)](Pervidere-ksiega-znaku.pdf)

Use [the full symbol](pervidere-iso.svg) from 24 px and [the monochrome silhouette](pervidere-mono.svg) at smaller sizes. For the wordmark, use [logo.svg](logo.svg) on light backgrounds and [logo-dark.svg](logo-dark.svg) on dark backgrounds. Keep the desktop loading copies in sync.

## macOS

The desktop icon source is `packages/desktop/icon.svg`. The app and volume use `icons/icon.icns`. The PNG is the 1024 px export.

The English installer artwork lives in `packages/desktop/dmg`. The optional Polish version lives in its `pl` subdirectory. To package in Polish, copy both Polish PNGs into the parent directory in your build checkout before running `bun run desktop:build` on macOS. The language is fixed at build time.

The HTML files contain editable SVG with outlined lettering. After editing the English source, run `bun packages/desktop/dmg/render.ts`. For Polish, use the same script with the Polish HTML in place of the English source and save the resulting PNG pair under `pl/` before restoring the English files.

Keep the background free of icon artwork and file labels. Finder places the app and Applications link at (165, 192) and (495, 192) in a 660 × 400 window. Verify both 1× and 2× backgrounds in Finder.
