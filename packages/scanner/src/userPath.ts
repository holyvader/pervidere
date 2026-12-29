import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/* The user's own PATH, for what the app starts: opened from the Finder, it has a bare one itself. */

let shellPath: Promise<string> | undefined;

/** The login shell's PATH (macOS / Linux; once, 5 s at most), with the usual tool folders after it. */
export function userPath(): Promise<string> {
  shellPath ??= new Promise((done) => {
    const home = homedir();
    const usual = [join(home, ".bun/bin"), join(home, ".volta/bin"), join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
    const withUsual = (path: string) => [...new Set([...path.split(delimiter).filter(Boolean), ...(process.platform === "win32" ? [] : usual)])].join(delimiter);
    if (process.platform === "win32") return done(withUsual(process.env.PATH ?? ""));
    const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
    const mark = "__PERVIDERE_PATH__";
    execFile(shell, ["-ilc", `printf '${mark}%s${mark}' "$PATH"`], { timeout: 5000, env: process.env }, (err, stdout) => {
      const found = !err ? String(stdout).split(mark)[1] : undefined;
      done(withUsual(found || process.env.PATH || ""));
    });
  });
  return shellPath;
}

/** Where `exe` is on `path`, or null. */
export function which(exe: string, path: string): string | null {
  const names = process.platform === "win32" ? [`${exe}.cmd`, `${exe}.exe`, exe] : [exe];
  for (const dir of path.split(delimiter)) for (const name of names) if (dir && existsSync(join(dir, name))) return join(dir, name);
  return null;
}
