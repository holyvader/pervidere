import { serverIsDesktop } from "./api.ts";
import { isMac } from "./keymap.ts";

/** The OS file manager's name for "Reveal in …" (desktop app only: the server runs on the user's machine). */
export const REVEAL_LABEL = isMac ? "Reveal in Finder" : typeof navigator !== "undefined" && /Win/.test(navigator.platform) ? "Reveal in File Explorer" : "Open containing folder";

export const canRevealFiles = () => serverIsDesktop;

/** Shows a file or folder in the OS file manager, selected (the desktop app's server opens it). */
export async function revealFile(path: string): Promise<void> {
  const res = await fetch("/api/reveal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Couldn't reveal it (${res.status})`);
}

/** Opens the desktop server's log file in the OS default app (Settings › Debug). */
export async function openServerLog(): Promise<void> {
  const res = await fetch("/api/log/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Couldn't open the log (${res.status})`);
}
