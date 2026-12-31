import { Box } from "@pervidere/design-system";
import type { Side } from "../../lib/viewLayout.ts";
import type { RailIcon } from "./railIcons.tsx";
import { useRailDrop } from "./railDrop.ts";

/** The line that shows where a dragged icon goes on a rail. */
export function RailDropLine({ side }: { side: Side }) {
  const y = useRailDrop((s) => (s.at?.side === side ? s.at.y : undefined));
  return y === undefined ? null : <div className="pv-rail__dropline" data-rail-dropline="" style={{ top: y }} aria-hidden />;
}

/** An icon's badge, on either rail. */
export function RailBadge({ badge, tone: badgeTone }: { badge: RailIcon["badge"]; tone: RailIcon["badgeTone"] }) {
  return (
    <>
      {/* a number, or `true`: a dot in the tone (a test run in progress with nothing failed yet, design §2.1) */}
      {badge !== undefined && (
        <Box
          data-badge={badge === true ? "dot" : badge}
          position="absolute"
          right={badge === true ? "6px" : "3px"}
          bottom={badge === true ? "5px" : "2px"}
          minW={badge === true ? "8px" : "14px"}
          h={badge === true ? "8px" : "14px"}
          px={badge === true ? "0" : "1"}
          borderRadius="full"
          bg={badgeTone === "run" ? "diff.added.solid" : badgeTone === "fail" ? "tests.failed.solid" : badgeTone === "contract" ? "contract.broken.solid" : "diff.changed.solid"}
          color="bg"
          fontSize="mark"
          fontWeight="bold"
          lineHeight="14px"
          textAlign="center"
          pointerEvents="none"
        >
          {badge === true ? null : badge > 99 ? "99+" : badge}
        </Box>
      )}
    </>
  );
}
