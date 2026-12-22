#!/usr/bin/env bun
/**
 * Packages the desktop app for macOS: `Pervidere.app` with the sidecar (built by
 * `bun run sidecar` into binaries/), tsgo, the built-in plugins and the loading page as resources, signed ad hoc, and a
 * .dmg next to it in out/ (its window: dmg/). The version is package.json's.
 *   bun run build      (sidecar + this)
 */
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dir;
const binaries = join(here, "binaries");
const arch = process.arch === "arm64" ? "arm64" : "x64";
const triple = arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
const { version } = await Bun.file(join(here, "package.json")).json();
const name = "Pervidere";
const out = join(here, "out");

// the resources, at the names main.cjs looks for
const stage = join(out, "stage");
rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(binaries, `pervidere-server-${triple}`), join(stage, "pervidere-server"));
cpSync(join(binaries, "tsgo"), join(stage, "tsgo"), { recursive: true });
cpSync(join(binaries, "builtin-plugins"), join(stage, "builtin-plugins"), { recursive: true });
cpSync(join(here, "loading"), join(stage, "loading"), { recursive: true });

const [appDir] = await packager({
  dir: here,
  out,
  name,
  platform: "darwin",
  arch,
  appVersion: version,
  appBundleId: "dev.pervidere.app",
  appCategoryType: "public.app-category.developer-tools",
  icon: join(here, "icons/icon.icns"),
  darwinDarkModeSupport: true,
  // the sidecar is a Bun executable: Bun needs macOS 13
  extendInfo: { LSMinimumSystemVersion: "13.0" },
  asar: true,
  overwrite: true,
  prune: false,
  // only main.cjs, menu.cjs (the menu bar), legacy.cjs (the old app's data) and package.json go into the app
  ignore: [/^\/node_modules/, /^\/out/, /^\/binaries/, /^\/icons/, /^\/dmg/, /^\/loading/, /^\/test/, /^\/e2e/, /^\/menu\.d\.cts$/, /^\/package\.ts$/, /^\/icon\.svg$/],
  extraResource: [join(stage, "pervidere-server"), join(stage, "tsgo"), join(stage, "builtin-plugins"), join(stage, "loading")],
});
const app = join(appDir!, `${name}.app`);

// ad hoc signature: the nested executables first, then the bundle (Apple Silicon won't run unsigned code)
const resources = join(app, "Contents/Resources");
for (const bin of [join(resources, "pervidere-server"), join(resources, "tsgo/tsc")]) execFileSync("codesign", ["--force", "--sign", "-", bin], { stdio: "inherit" });
execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });

// the .dmg (appdmg): its window's artwork (dmg/background.html, rendered by
// dmg/render.ts; the @2x image next to it makes it sharp on Retina), Finder's icons placed at the
// ends of its arrow, the app's icon as the volume's
// (its CLI under Node: its macos-alias addon finds CoreFoundation in Node's process, not in Bun's)
const dmg = join(out, `Pervidere_${version}_${arch}.dmg`);
const spec = join(out, "dmg.json");
// appdmg uses the source basename for the hidden TIFF in the mounted volume.
// Keep the Retina pair together and give each release its own Finder artwork path.
const artwork = join(stage, `installer-${version}`);
for (const suffix of ["", "@2x"]) {
  cpSync(join(here, `dmg/background${suffix}.png`), `${artwork}${suffix}.png`);
}
writeFileSync(
  spec,
  JSON.stringify({
    title: name,
    icon: join(here, "icons/icon.icns"),
    background: `${artwork}.png`,
    "icon-size": 128,
    window: { size: { width: 660, height: 400 } },
    contents: [
      { x: 165, y: 192, type: "file", path: app },
      { x: 495, y: 192, type: "link", path: "/Applications" },
    ],
    format: "UDZO",
  }),
);
execFileSync("node", [join(here, "node_modules/appdmg/bin/appdmg.js"), spec, dmg], { stdio: "inherit" });
rmSync(spec, { force: true });
rmSync(stage, { recursive: true, force: true });
console.log(`\n${app}\n${dmg}`);
