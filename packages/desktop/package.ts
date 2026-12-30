#!/usr/bin/env bun
/**
 * Packages the desktop app for macOS: `Pervidere.app` with the sidecar (built by
 * `bun run sidecar` into binaries/), tsgo, the grammars, the built-in plugins and the loading page as resources, signed locally or with Developer ID, and a
 * .dmg next to it in out/ (its window: dmg/). The version is package.json's.
 *   bun run build      (sidecar + this)
 */
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { archiveName, UPDATE_FILE, updateFile } from "../scanner/src/appUpdate.ts";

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
cpSync(join(binaries, "grammars"), join(stage, "grammars"), { recursive: true });
cpSync(join(binaries, "builtin-plugins"), join(stage, "builtin-plugins"), { recursive: true });
cpSync(join(here, "loading"), join(stage, "loading"), { recursive: true });
for (const f of ["trayTemplate.png", "trayTemplate@2x.png"]) cpSync(join(here, "tray", f), join(stage, "tray", f));

const identity = process.env.PERVIDERE_SIGN_IDENTITY;
const team = process.env.PERVIDERE_TEAM_ID;
const profile = process.env.PERVIDERE_NOTARY_PROFILE;
if ((identity || team || profile) && (!identity || !profile || !team || !/^[A-Z0-9]{10}$/.test(team)))
  throw new Error("Signing requires a Developer ID identity, Team ID and notarytool profile");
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
  extendInfo: { LSMinimumSystemVersion: "13.0", PervidereTeam: team ?? "adhoc" },
  ...(identity ? { osxSign: { identity, hardenedRuntime: true, continueOnError: false } } : {}),
  asar: true,
  overwrite: true,
  prune: false,
  // only main.cjs, menu.cjs (the menu bar), background.cjs (flows with the window closed), previewWindow.cjs (the live preview's own window), designWindow.cjs (a claude.ai design's), titleBar.cjs (the Mac's window buttons in the app's bar), legacy.cjs (the old app's data), update.cjs (replacing the app) and package.json go into the app
  ignore: [/^\/node_modules/, /^\/out/, /^\/binaries/, /^\/icons/, /^\/dmg/, /^\/loading/, /^\/test/, /^\/e2e/, /^\/(menu|background|previewWindow|designWindow|titleBar)\.d\.cts$/, /^\/tray/, /^\/package\.ts$/, /^\/icon\.svg$/],
  extraResource: [join(stage, "pervidere-server"), join(stage, "tsgo"), join(stage, "grammars"), join(stage, "builtin-plugins"), join(stage, "loading"), join(stage, "tray")],
});
const app = join(appDir!, `${name}.app`);

// ad hoc signature: the nested executables first, then the bundle (Apple Silicon won't run unsigned code)
const resources = join(app, "Contents/Resources");
if (!identity) {
  for (const bin of [join(resources, "pervidere-server"), join(resources, "tsgo/tsc")]) execFileSync("codesign", ["--force", "--sign", "-", bin], { stdio: "inherit" });
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
}
function notarize(file: string, staple: string) {
  if (!profile) return;
  execFileSync("xcrun", ["notarytool", "submit", file, "--keychain-profile", profile, "--wait"], { stdio: "inherit" });
  execFileSync("xcrun", ["stapler", "staple", staple], { stdio: "inherit" });
  execFileSync("xcrun", ["stapler", "validate", staple], { stdio: "inherit" });
}
if (identity) {
  const archive = join(stage, "to-notarize.zip");
  execFileSync("ditto", ["-c", "-k", "--keepParent", app, archive]);
  notarize(archive, app);
  const { verifyUpdateBundle } = await import("../scanner/src/appUpdate.ts");
  await verifyUpdateBundle(app, app);
}

// what the app downloads to update itself (scanner/src/appUpdate.ts, the same name): ditto keeps the
// frameworks' links and the signatures
const zip = join(out, archiveName(version, arch));
execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip], { stdio: "inherit" });
// published beside it: how an installed app learns of this version
const archive = readFileSync(zip);
writeFileSync(join(out, UPDATE_FILE), updateFile(version, { name: archiveName(version, arch), size: archive.length, sha256: createHash("sha256").update(archive).digest("hex") }));

// the .dmg (appdmg): its window's artwork (dmg/background.html, rendered by
// dmg/render.ts; the @2x image next to it makes it sharp on Retina), Finder's icons placed at the
// ends of its arrow, the app's icon as the volume's
// (its CLI under Node: its macos-alias addon finds CoreFoundation in Node's process, not in Bun's)
const dmg = join(out, `Pervidere_${version}_${arch}.dmg`);
const spec = join(out, "dmg.json");
// Keep the artwork path stable. Give Finder a distinct volume for each release
// so an older mounted installer doesn't share the new release's volume name.
writeFileSync(
  spec,
  JSON.stringify({
    title: `${name} ${version}`,
    icon: join(here, "icons/icon.icns"),
    background: join(here, "dmg/background.png"),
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

// Inspect the converted image, not just the input PNGs. appdmg combines the
// Retina pair into a TIFF and ds-store writes a Finder alias in the icvp record.
const mount = join(stage, "verify-dmg");
mkdirSync(mount);
execFileSync("hdiutil", ["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, dmg]);
try {
  const background = join(mount, ".background", "background.tiff");
  const metadata = readFileSync(join(mount, ".DS_Store"));
  const hasField = (value: string) =>
    metadata.includes(value) || metadata.includes(Buffer.from(value, "utf16le").swap16());
  if (!hasField("backgroundImageAlias") || !hasField("background.tiff")) {
    throw new Error("Installer is missing Finder's background.tiff alias");
  }
  execFileSync("sips", ["-s", "format", "png", background, "--out", join(stage, "decoded.png")]);
  const decoded = readFileSync(join(stage, "decoded.png"));
  const width = decoded.readUInt32BE(16);
  const height = decoded.readUInt32BE(20);
  if (!((width === 660 && height === 400) || (width === 1320 && height === 800))) {
    throw new Error(`Unexpected installer background size: ${width} × ${height}`);
  }
} finally {
  execFileSync("hdiutil", ["detach", mount]);
}
if (identity) {
  execFileSync("codesign", ["--force", "--timestamp", "--sign", identity, dmg]);
  notarize(dmg, dmg);
}
rmSync(spec, { force: true });
rmSync(stage, { recursive: true, force: true });
console.log(`\n${app}\n${zip}\n${dmg}`);
