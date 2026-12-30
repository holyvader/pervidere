import { ActionIconButton, Button, Flex, PanelBar, Text } from "@pervidere/design-system";
import { IconPlus } from "@pervidere/design-system/icons";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { isShown, markOf, usePanelPlaces } from "../../lib/panelPlaces.ts";
import { BAR_PANELS, openPanelDialog, panelKey, showPanelView, shownPanels, usePanels } from "../../lib/panels.ts";
import { agoWords } from "../../lib/panelRows.ts";
import { SourceBadge } from "../agent/SourceBadge.tsx";
import { PluginIcon } from "../plugins/pluginIcon.tsx";
import { newPanelMenu, panelMenu } from "./panelMenus.tsx";
import { ReadyPanels } from "./ReadyPanels.tsx";
import "./panels.css";

/**
 * Panels in Agents & flows, under the flows, agents and skills: what an assistant made for you is kept in one
 * place, the project's or yours. A press shows the panel where it lives; its menu renames, moves and deletes it.
 */
export function PanelsSection() {
  const list = usePanels((s) => s.list);
  const error = usePanels((s) => s.error);
  const root = usePanels((s) => s.root);
  usePanelPlaces((p) => p.n);
  if (!root) return null;
  // yours first, then what the project brings (IDE-195); the headings show only when there are both
  const groups = [
    { scope: "user", label: "Mine", entries: (list ?? []).filter((e) => e.scope === "user") },
    { scope: "project", label: "From this project", entries: (list ?? []).filter((e) => e.scope === "project") },
  ].filter((g) => g.entries.length);
  const both = groups.length > 1;
  const bar = shownPanels(list, root).map((p) => p.key);
  return (
    <div role="region" aria-label="Panels" className="pv-cpanel-section" data-panels-section="" onContextMenu={menuOn(newPanelMenu)}>
      <div style={{ display: "contents" }} data-menu="">
        <PanelBar label="Panels">
          <ActionIconButton label="New panel" icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => openPanelDialog({ mode: "new" })} />
        </PanelBar>
      </div>
      {error && (
        <Text role="alert" px="3.5" py="2" color="diff.removed.fg" fontSize="body">
          {error}
        </Text>
      )}
      {groups.map((g) => (
        <div key={g.scope} role="list" aria-label={g.label} data-panels-group={g.scope}>
          {both && <div className="pv-cpanel-row__group">{g.label}</div>}
          {g.entries.map((e) => {
            const key = panelKey(e);
            const usable = "panel" in e;
            const shown = isShown(root, e);
            const beyond = usable && shown && bar.indexOf(key) >= BAR_PANELS;
            const mark = usable ? markOf(root, e) : undefined;
            const whose = e.by ? `${e.by}${e.when ? `, ${agoWords(e.when)}` : ""}` : "";
            const note = mark ? [mark === "new" ? "new" : "changed", whose].filter(Boolean).join(" · ") : usable && e.scope === "project" && !shown ? "not shown" : "";
            const tip = usable ? [e.panel.description, whose && `Last changed by ${whose}`, !shown && "Click to show it in the side bar", beyond && `Only the first ${BAR_PANELS} panels have a place in the side bar`].filter(Boolean).join("\n") || e.panel.title : e.invalid;
            return (
              <div key={key} role="listitem" aria-label={usable ? e.panel.title : e.name} className="pv-cpanel-row" data-panel-row={key} data-mark={mark} data-shown={shown || undefined} onContextMenu={(ev) => (ev.stopPropagation(), openMenu(ev, () => panelMenu(key, { show: () => showPanelView(key) }), usable ? e.panel.title : e.name))}>
                <button type="button" data-menu="" className="pv-cpanel-row__main" title={tip} onClick={() => usable && showPanelView(key)}>
                  <PluginIcon name={usable ? (e.panel.icon ?? "list") : "warning"} tone={usable ? "default" : "warning"} />
                  <span className="pv-cpanel-row__name">{usable ? e.panel.title : e.name}</span>
                  {!usable && <span className="pv-cpanel-row__bad">can't be used</span>}
                  {note && <span className="pv-cpanel-row__note" data-mark={mark}>{note}</span>}
                </button>
                <SourceBadge source={e.scope} />
              </div>
            );
          })}
        </div>
      ))}
      {list && !list.length && !error && (
        <Flex direction="column" align="flex-start" gap="2" px="3.5" py="3" color="fg.muted" fontSize="body">
          <Text>No panels yet. A panel is a side view an assistant makes from what you ask to see: your merge requests, your changes, failing tests.</Text>
          <Button size="xs" variant="outline" onClick={() => openPanelDialog({ mode: "new" })}>
            New panel
          </Button>
          <Text>Or add a ready-made one:</Text>
          <div style={{ width: "100%" }}>
            <ReadyPanels />
          </div>
        </Flex>
      )}
    </div>
  );
}
