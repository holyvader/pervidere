// Types of designWindow.cjs (a claude.ai design's own window), for the tests.
export const NAME: string;
export const PARTITION: string;
export function designId(url: string): string | undefined;
export function isDesignWindow(asked: { url: string; frameName: string; referrer?: { url: string } }, sidecarOrigin: string | null): boolean;
export function isSignIn(url: string): boolean;
export function goes(url: string, from: string): "stay" | "browser" | "no";
export function grants(permission: string): boolean;
