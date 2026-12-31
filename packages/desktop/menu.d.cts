// Types of menu.cjs (the desktop menu bar's pure module), for the tests of both packages.

export interface MenuCommandState {
  enabled: boolean;
  checked?: boolean;
  accelerator?: string;
  label?: string;
}
export interface MenuListItem {
  id: string;
  label: string;
  checked?: boolean;
  accelerator?: string;
}
/** Flows with the window closed (background.cjs). */
export interface BackgroundState {
  on: number;
  close: "ask" | "keep" | "quit";
  raise: number;
  project?: string;
  running?: string;
  next?: string;
  asks?: true;
}
export interface SanitizedMenuState {
  background?: BackgroundState;
  unsaved?: boolean;
  assistantRunning?: boolean;
  calls?: number;
  previewRaise?: number;
  version: number;
  commands: Record<string, MenuCommandState>;
  lists: Record<string, MenuListItem[]>;
}
export interface TemplateItem {
  id?: string;
  command?: string;
  label?: string;
  role?: string;
  type?: "separator" | "checkbox" | "radio" | "normal" | "submenu";
  enabled?: boolean;
  checked?: boolean;
  accelerator?: string;
  menuFired?: boolean;
  action?: "report" | "devtools";
  submenu?: TemplateItem[];
}
export interface MenuEnv {
  platform?: string;
  isPackaged?: boolean;
  appName?: string;
}
export interface KeyInput {
  type: string;
  key?: string;
  code?: string;
  meta?: boolean;
  control?: boolean;
  alt?: boolean;
  shift?: boolean;
}
export type MenuPatch = { id: string; enabled?: boolean; checked?: boolean; label?: string };

export const MAX_STATE: number;
export const LABEL_MAX: number;
export const LISTS: Record<"recent" | "projects" | "scripts" | "running" | "views" | "spaces", number>;
export const ISSUES_URL: string;
export const COMMAND_IDS: string[];
export function buildTemplate(state: SanitizedMenuState | null, env?: MenuEnv): TemplateItem[];
export function sanitizeState(raw: unknown): SanitizedMenuState | null;
export function acceleratorOf(hint: unknown): string | undefined;
export function parseAccelerator(acc: string, platform?: string): { mods: Set<string>; key: string } | undefined;
export function canonical(acc: string, platform?: string): string | undefined;
export function roleKeys(platform: string): Set<string | undefined>;
export function isAppKey(input: KeyInput, template: TemplateItem[] | null, platform?: string): boolean;
export function diffTemplates(a: TemplateItem[] | null, b: TemplateItem[]): { rebuild: true } | { rebuild: false; patches: MenuPatch[] };
export function restoreChecked(template: TemplateItem[], getItem: (id: string) => { checked: boolean } | null | undefined): void;
export function applyPatches(patches: { id: string; enabled?: boolean; checked?: boolean; label?: string }[], getItem: (id: string) => { type?: string; enabled: boolean; checked: boolean; label: string } | null | undefined): void;
export function shouldTalkTo(url: unknown, ownOrigin: unknown): boolean;
export function sidecarUrlFrom(value: unknown, isPackaged: boolean): string | null;
export function walk(items: TemplateItem[]): Generator<TemplateItem>;
export function menuLoopAction(event: string, info?: { isMainFrame?: boolean; talks?: boolean; live?: boolean }): "drop" | "pump" | "none";
export function retryDelay(misses: number): number;
export function followMenu(io: { ask: (version: number) => Promise<unknown>; alive: () => boolean; apply: (state: SanitizedMenuState) => void; sleep: (ms: number) => Promise<unknown> }): Promise<void>;
