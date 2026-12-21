import { useAgent } from "../lib/agent.ts";
import { keyHint } from "../lib/keymap.ts";
import { openMenu } from "./menus/menuHost.ts";
import { pickSidebarTab as pick, sidebarTabsMenu } from "./menus/sidebarTabsMenu.tsx";
import "./sidebarTabs.css";

/**
 * The secondary sidebar's tabs (VS Code's): Details · Claude, the bar label of both panels that take
 * that place (DetailsPanel and its empty / folder forms, AgentPanel). Switching swaps the content
 * at once; the sidebar keeps its width. A dot on Claude while it works. Right-click: sidebarTabsMenu.
 */
export function SidebarTabs() {
  const claude = useAgent((s) => s.open);
  const running = useAgent((s) => s.running);
  return (
    <span role="tablist" aria-label="Sidebar" className="rae-sidetabs" onContextMenu={(e) => openMenu(e, () => sidebarTabsMenu(useAgent.getState().open), "Sidebar")}>
      <button type="button" role="tab" aria-selected={!claude} className="rae-sidetabs__tab" data-menu="" onClick={() => pick(false)}>
        Details
      </button>
      <button type="button" role="tab" aria-selected={claude} className="rae-sidetabs__tab" data-menu="" title={`Claude (${keyHint("claude")})`} onClick={() => pick(true)}>
        Claude
        {running && <span className="rae-sidetabs__dot" aria-label="working" />}
      </button>
    </span>
  );
}
