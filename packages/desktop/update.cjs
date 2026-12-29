// Replacing the app with a downloaded update (scanner/src/appUpdate.ts downloads and checks it).
// The app can't replace itself while it runs: on quit, main.cjs starts this script on its own, which
// waits for the app to end, swaps the bundles and opens the app again. No `require("electron")`, so
// test/update.test.ts runs it on plain folders.
const { spawn } = require("node:child_process");
const path = require("node:path");

const INSTALL_PREFIX = "PERVIDERE_INSTALL_UPDATE=";

/**
 * $1 pid · $2 the app · $3 the new app · $4 last.json · $5 the new version · $6 the opener.
 * The new bundle is first moved next to the app, so the swap itself is two renames in one folder;
 * whatever fails, the old app is put back and opened, and last.json says why.
 */
const SWAP_SCRIPT = `
pid=$1; app=$2; staged=$3; result=$4; version=$5; opener=$6
dir=$(dirname "$app"); new="$dir/.Pervidere-new.app"; old="$dir/.Pervidere-old.app"
say() { printf '{"version":"%s","error":"%s"}' "$version" "$1" > "$result"; }
verify_update() {
  team=$(/usr/bin/plutil -extract PervidereTeam raw -o - "$app/Contents/Info.plist") || return 1
  [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$new/Contents/Info.plist")" = "$version" ] || return 1
  if [ "$team" = "adhoc" ]; then
    rule='identifier "dev.pervidere.app"'
    /usr/bin/codesign --verify --deep --strict -R="$rule" "$app" &&
    /usr/bin/codesign --verify --deep --strict -R="$rule" "$new" &&
    /usr/bin/codesign --verify --strict "$new/Contents/Resources/pervidere-server"
    return $?
  fi
  printf '%s' "$team" | /usr/bin/grep -Eq '^[A-Z0-9]{10}$' || return 1
  rule="identifier \\"dev.pervidere.app\\" and anchor apple generic and certificate leaf[subject.OU] = \\"$team\\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
  /usr/bin/codesign --verify --deep --strict -R="$rule" "$app" &&
  /usr/bin/codesign --verify --deep --strict -R="$rule" "$new" &&
  /usr/sbin/spctl --assess --type execute "$new"
}
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 300 ]; then say "the app didn't quit in time."; exit 1; fi
  sleep 0.1
done
rm -rf "$new" "$old"
if ! mv "$staged" "$new"; then
  rm -rf "$new"; say "macOS didn't let it write next to the app."
elif [ "$opener" = "/usr/bin/open" ] && ! verify_update; then
  rm -rf "$new"; say "The publisher or version could not be verified."
elif ! mv "$app" "$old"; then
  rm -rf "$new"; say "macOS didn't let it replace the app."
elif ! mv "$new" "$app"; then
  mv "$old" "$app"; rm -rf "$new"; say "the new version couldn't be moved into place."
else
  rm -rf "$old"; say ""
fi
"$opener" "$app"
`;

/** The bundle a packaged macOS app runs from (…/Pervidere.app/Contents/Resources → …/Pervidere.app). */
const bundleOf = (resourcesPath) => {
  const app = path.resolve(resourcesPath, "../..");
  return app.endsWith(".app") ? app : null;
};

/** The sidecar's line asking for the swap; only the bundle the updater itself unpacked is taken. */
function parseInstall(line, updateDir) {
  if (!line.startsWith(INSTALL_PREFIX)) return null;
  try {
    const { staged, version } = JSON.parse(line.slice(INSTALL_PREFIX.length));
    if (staged !== path.join(updateDir, "staged", "Pervidere.app") || !/^\d+\.\d+\.\d+$/.test(version)) return null;
    return { staged, version };
  } catch {
    return null;
  }
}

/** Starts the swap as a process of its own; it does nothing until `pid` has ended. */
function startSwap({ pid, app, staged, updateDir, version, opener = "/usr/bin/open" }) {
  const child = spawn("/bin/sh", ["-c", SWAP_SCRIPT, "pervidere-update", String(pid), app, staged, path.join(updateDir, "last.json"), version, opener], { detached: true, stdio: "ignore", cwd: "/" });
  child.unref();
  return child;
}

module.exports = { INSTALL_PREFIX, bundleOf, parseInstall, startSwap };
