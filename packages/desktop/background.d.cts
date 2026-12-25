// Types of background.cjs (flows with the window closed), for the tests.
import type { BackgroundState } from "./menu.cjs";

export function sanitizeBackground(raw: unknown, cut: (s: unknown, n: number) => string | undefined): BackgroundState | undefined;
export function onClose(o: { leaving: boolean; updating: boolean; bg?: BackgroundState }): "close" | "hide" | "ask";
export function question(bg: BackgroundState): { message: string; detail: string; buttons: string[]; checkboxLabel: string };
export function trayTemplate(bg?: BackgroundState): { label?: string; type?: "separator"; enabled?: boolean; action?: "open" | "quit" }[];
