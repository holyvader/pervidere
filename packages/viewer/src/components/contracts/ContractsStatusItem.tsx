import { IconContracts } from "@pervidere/design-system/icons";
import { showBroken, useContractViews } from "../../lib/contracts.ts";
import { brokenWords } from "../../lib/statusItems.ts";
import { countLine, totals } from "../../lib/contractsView.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { areaMenu } from "./contractsMenu.tsx";
import "./contracts.css";

/** The status bar's Contracts item: how many lines are broken, while any is. A click shows the first one. */
export function ContractsStatusItem() {
  const views = useContractViews();
  const counts = totals(views);
  const broken = counts.broken ?? 0;
  if (!broken) return null;
  return (
    <button type="button" className="pv-status__contracts" data-tone="broken" aria-label={`Contracts: ${countLine(counts)}`} title={countLine(counts)} data-menu="" onClick={showBroken} onContextMenu={(e) => openMenu(e, areaMenu, "Contracts")}>
      <IconContracts size={12} aria-hidden /> {brokenWords(broken)}
    </button>
  );
}
