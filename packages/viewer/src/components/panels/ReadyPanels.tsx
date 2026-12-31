import type { LibraryScope } from "@pervidere/schema";
import type { ReadyPanel } from "@pervidere/schema/panels";
import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconPlus } from "@pervidere/design-system/icons";
import { openMenu } from "../../lib/menuHost.ts";
import { useCatalogue } from "../../lib/panelCatalogue.ts";
import { addReady, readyPanels, readyUsable } from "../../lib/panels.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";
import "./panels.css";

/*
 * The panels that come with the app (contract IDE-196): cards in New panel and in the empty Panels
 * section. A card adds its panel as an ordinary one of yours, with no assistant. One that lists tickets
 * is dimmed until Jira or Linear is on, and says so.
 */
export const NEEDS_TICKETS = "Needs Jira or Linear turned on in Settings › Plugins";
const add = (id: string, scope: LibraryScope) => void addReady(id, scope).then((wrong) => wrong && useExplorer.getState().notify(wrong, "failed"));

/** A card's menu: Add · Add for me │ Copy ▸ */
export function readyMenu(r: ReadyPanel, usable = readyUsable(r)): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "add", label: "Add to this project", icon: <IconPlus size={I} />, disabled: !usable, onSelect: () => add(r.id, "project") },
      { type: "item", value: "add-me", label: "Add for me", disabled: !usable, onSelect: () => add(r.id, "user") },
    ],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [{ type: "item", value: "copy:title", label: "Title", onSelect: () => copyText(r.title, "the title") }, { type: "item", value: "copy:says", label: "What it shows", onSelect: () => copyText(r.says, "the text") }] }],
  );
}

/**
 * `picked` + `onPick`: the cards choose (New panel, where the button adds the chosen one). Without them a
 * click adds the panel at once, in `scope`. In a dialog the menu opens in the dialog (menuHost).
 */
export function ReadyPanels({ picked, onPick, scope = "project" }: { picked?: string; onPick?: (id: string | undefined) => void; scope?: LibraryScope }) {
  useCatalogue();
  usePlugins((s) => s.consents);
  return (
    <div className="pv-cpanel-ready" role={onPick ? "radiogroup" : "list"} aria-label="Ready-made panels">
      {readyPanels().map((r) => {
        const usable = readyUsable(r);
        return (
          <button
            key={r.id}
            type="button"
            role={onPick ? "radio" : "listitem"}
            aria-checked={onPick ? picked === r.id : undefined}
            aria-disabled={!usable || undefined}
            className="pv-cut pv-cut--md pv-cpanel-ready__card"
            data-ready={r.id}
            data-menu=""
            title={usable ? r.says : NEEDS_TICKETS}
            onClick={() => usable && (onPick ? onPick(picked === r.id ? undefined : r.id) : add(r.id, scope))}
            onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => readyMenu(r, usable), r.title))}
          >
            <span className="pv-cpanel-ready__title">{r.title}</span>
            <span className="pv-cpanel-ready__says">{usable ? r.says : `${r.says}. ${NEEDS_TICKETS}`}</span>
          </button>
        );
      })}
    </div>
  );
}
