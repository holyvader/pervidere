import { ActionIconButton, Button, Flex, PanelBar, Text, textPx } from "@pervidere/design-system";
import { IconPlus } from "@pervidere/design-system/icons";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { BAR_PANELS, openPanelDialog, panelKey, showPanelView, usePanels } from "../../lib/panels.ts";
import { SourceBadge } from "../agent/SourceBadge.tsx";
import { PluginIcon } from "../plugins/pluginIcon.tsx";
import { newPanelMenu, panelMenu } from "./panelMenus.tsx";
import "./panels.css";

/**
 * Panels in Agents & flows, under the flows, agents and skills: what an assistant made for you is kept in one
 * place, the project's or yours. A press shows the panel where it lives; its menu renames, moves and deletes it.
 */
export function PanelsSection() {
  const list = usePanels((s) => s.list);
  const error = usePanels((s) => s.error);
  const root = usePanels((s) => s.root);
  if (!root) return null;
  return (
    <div role="region" aria-label="Panels" className="pv-cpanel-section" data-panels-section="" onContextMenu={menuOn(newPanelMenu)}>
      <div style={{ display: "contents" }} data-menu="">
        <PanelBar label="Panels">
          <ActionIconButton label="New panel" icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={() => openPanelDialog({ mode: "new" })} />
        </PanelBar>
      </div>
      {error && (
        <Text role="alert" px="3.5" py="2" color="diff.removed.fg" fontSize={textPx(12.5)}>
          {error}
        </Text>
      )}
      <div role="list" aria-label="Panels">
        {(list ?? []).map((e) => {
          const key = panelKey(e);
          const usable = "panel" in e;
          const beyond = usable && (list ?? []).filter((x) => "panel" in x).indexOf(e) >= BAR_PANELS;
          return (
            <div key={key} role="listitem" aria-label={usable ? e.panel.title : e.name} className="pv-cpanel-row" data-panel-row={key} onContextMenu={(ev) => (ev.stopPropagation(), openMenu(ev, () => panelMenu(key, { show: () => showPanelView(key) }), usable ? e.panel.title : e.name))}>
              <button type="button" data-menu="" className="pv-cpanel-row__main" title={usable ? [e.panel.description, beyond ? `Only the first ${BAR_PANELS} panels have a place in the side bar` : ""].filter(Boolean).join("\n") || e.panel.title : e.invalid} onClick={() => (usable ? showPanelView(key) : openPanelDialog({ mode: "delete", key }))}>
                <PluginIcon name={usable ? (e.panel.icon ?? "list") : "warning"} tone={usable ? "default" : "warning"} />
                <span className="pv-cpanel-row__name">{usable ? e.panel.title : e.name}</span>
                {!usable && <span className="pv-cpanel-row__bad">can't be used</span>}
              </button>
              <SourceBadge source={e.scope} />
            </div>
          );
        })}
      </div>
      {list && !list.length && !error && (
        <Flex direction="column" align="flex-start" gap="2" px="3.5" py="3" color="fg.muted" fontSize={textPx(12.5)}>
          <Text>No panels yet. A panel is a side view an assistant makes from what you ask to see: your merge requests, your changes, failing tests.</Text>
          <Button size="xs" variant="outline" onClick={() => openPanelDialog({ mode: "new" })}>
            New panel
          </Button>
        </Flex>
      )}
    </div>
  );
}
