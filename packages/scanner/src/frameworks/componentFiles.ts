import { basename, dirname } from "node:path";
import type { ComponentFile } from "./componentFile.ts";
import { svelteFile } from "./svelte/file.ts";
import { vueFile } from "./vue/file.ts";

export const READERS: { ext: RegExp; read: (text: string, name: string) => ComponentFile }[] = [
  { ext: /\.vue$/, read: vueFile },
  { ext: /\.svelte$/, read: svelteFile },
];

export function componentFileOf(absPath: string, text: string): ComponentFile | undefined {
  const r = READERS.find((x) => x.ext.test(absPath));
  return r?.read(text, componentName(absPath));
}

/** What a component file is called: its own name, a folder's for its `index`: `user-card.vue` → UserCard. */
export function componentName(absPath: string): string {
  const stem = basename(absPath).replace(/\.\w+$/, "");
  const own = /^index$/i.test(stem) ? basename(dirname(absPath)) : stem;
  const name = own.replace(/[^\w$]+(\w?)/g, (_, c: string) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
  return /^[A-Za-z_$]/.test(name) ? name : `_${name}`;
}
