import type { GitOverview } from "@pervidere/schema";
import type { BranchIssue, PluginHostSlot, PluginSecretDecl, SecretBackend } from "@pervidere/schema/plugins";
import { create } from "zustand";
import type { CallResult } from "./pluginHost.ts";

/* The dialogs a plugin asked for, and what is known of its secrets and of the project's branch. Apart from pluginBridge.ts, which runs the plugins. */

export interface SecretAsk {
  plugin: string;
  name: string;
  version: string;
  /** The integrity the user consented to (undefined: no consent, so the save is refused). */
  integrity: string | undefined;
  decl: PluginSecretDecl;
  links: string[];
  replace: boolean;
  /** A `userHost` secret's slot (the dialog draws the site field). */
  slot?: PluginHostSlot;
  /** Replace: the saved site and user name, from `GET /secrets` only, never from the plugin (A2). */
  site?: string;
  username?: string;
  resolve: (saved: boolean) => void;
}

export interface BranchAsk {
  plugin: string;
  pluginName: string;
  dir: string;
  name: string;
  from?: string;
  head?: string;
  dirty?: boolean;
  issue?: BranchIssue;
  /**
   * Refused before anything ran (the branch exists, the project isn't in git): the dialog still opens
   * and shows it (design §4), so a user's click never ends in silence; closing it tells the plugin.
   */
  refusal?: { code: "exists" | "busy"; text: string };
  resolve: (r: CallResult) => void;
}

export interface PluginUi {
  secret?: SecretAsk;
  branch?: BranchAsk;
  /** Per plugin: where its secrets are kept, which are set, and a slot / basic secret's saved site and user name. */
  secrets: Record<string, SecretsState>;
  /** The toolbar's last `GET /api/git` for the project on screen (the branch ↔ ticket links). */
  git?: { dir: string; overview: GitOverview };
  /** Bumped after the app changed the branch: the toolbar reads git again. */
  gitTick: number;
}

export interface SecretsState {
  backend: SecretBackend;
  set: Record<string, boolean>;
  saved: Record<string, { host?: string; username?: string }>;
}

export const usePluginUi = create<PluginUi>(() => ({ secrets: {}, gitTick: 0 }));
