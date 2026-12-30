// Types of titleBar.cjs (the Mac's window buttons in the app's own bar), for the tests.
export type Bar = "app" | "preview";
export const BAR: Record<Bar, number>;
export const MARK: string;
export function titleBarOptions(bar: Bar, platform: string): { titleBarStyle?: "hidden"; trafficLightPosition?: { x: number; y: number } };
export function markScript(bar: Bar, over: boolean): string;
export function followTitleBar(win: unknown, bar: Bar, platform: string, isOurs: (url: string) => boolean): void;
