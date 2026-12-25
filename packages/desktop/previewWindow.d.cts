// Types of previewWindow.cjs (the live preview's own window), for the tests.
export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}
export const PAGE: string;
export const NAME: string;
export const MIN: { width: number; height: number };
export function isPreviewWindow(asked: { url: string; frameName: string; referrer?: { url: string } }, sidecarOrigin: string | null, already: boolean): boolean;
export function savedPlace(text: string): Place | undefined;
export function placeOf(saved: Place | undefined, areas: Place[], home: Place): Place;
export function isCloseKey(input: { type: string; key: string; shift?: boolean; alt?: boolean; meta?: boolean; control?: boolean }, platform: string): boolean;
