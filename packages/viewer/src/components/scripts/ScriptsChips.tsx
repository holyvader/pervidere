import { ActionIconButton, Box, chakra, Flex } from "@pervidere/design-system";
import { IconClose, IconScripts } from "@pervidere/design-system/icons";
import { runWords, scriptLabel, useScripts } from "../../lib/scripts.ts";
import { RunMark } from "./ScriptsConsole.tsx";

/** Chips at most: the rest are in the console. */
const MAX_CHIPS = 3;

const Chip = chakra("button", {
  base: {
    display: "inline-flex",
    alignItems: "center",
    gap: "1.5",
    h: "20px",
    px: "2",
    rounded: "l2",
    flexShrink: 0,
    fontSize: "note",
    color: "fg.muted",
    cursor: "pointer",
    whiteSpace: "nowrap",
    _hover: { color: "fg", bg: "bg.muted" },
    _focusVisible: { outline: "1.5px solid var(--chakra-colors-selection-solid)" },
  },
});

/**
 * The status bar's Scripts: a button opening the console that counts the running ones, then a chip for
 * each script that asks something or failed (click: the console on it; a failed one's × dismisses it). Nothing when the folder has no package.json.
 */
export function ScriptsChips() {
  const { info, runs, open, selected } = useScripts();
  const { show, close, dismiss } = useScripts.getState();
  if (!info) return null;
  const shown = Object.values(runs)
    .filter((r) => (r.summary.status === "running" && r.summary.asks) || r.summary.status === "failed")
    .sort((a, b) => Number(b.summary.status === "running") - Number(a.summary.status === "running") || b.summary.startedAt - a.summary.startedAt)
    .slice(0, MAX_CHIPS);
  const running = Object.values(runs).filter((r) => r.summary.status === "running");
  return (
    <>
      <Chip type="button" aria-expanded={open} bg={open ? "bg.muted" : undefined} color={open ? "fg" : undefined} data-scripts-button="" title={running.length ? `Running: ${running.map((r) => scriptLabel(r.summary.script)).join(", ")}` : "Run package.json scripts"} onClick={() => (open ? close() : show())}>
        <IconScripts size={14} /> {running.length ? `${running.length} ${running.length === 1 ? "script" : "scripts"}` : "Scripts"}
      </Chip>
      {shown.map((r) => {
        const on = open && selected === r.summary.script;
        if (r.summary.status !== "failed")
          return (
            <Chip key={r.summary.id} type="button" title={`${scriptLabel(r.summary.script)}: ${runWords(r.summary)}`} bg={on ? "bg.muted" : undefined} onClick={() => show(r.summary.script)}>
              <RunMark run={r} />
              <Box as="span">{scriptLabel(r.summary.script)}</Box>
            </Chip>
          );
        // a failed run: red, no status mark (its × says it can go); one badge, so hover and the
        // open state cover the name and the × alike
        return (
          <Flex
            key={r.summary.id}
            align="center"
            h="20px"
            rounded="l2"
            flexShrink={0}
            color="diff.removed.fg"
            bg={on ? "bg.muted" : undefined}
            _hover={{ bg: "bg.muted" }}
            css={{ "& button": { background: "transparent" }, "& button:hover": { background: "transparent" } }}
          >
            <Chip type="button" title={`${scriptLabel(r.summary.script)}: ${runWords(r.summary)}`} color="inherit" pr="0.5" _hover={{ color: "inherit" }} onClick={() => show(r.summary.script)}>
              <Box as="span">{scriptLabel(r.summary.script)}</Box>
            </Chip>
            <ActionIconButton label={`Dismiss ${scriptLabel(r.summary.script)}`} icon={<IconClose />} size="2xs" minW="16px" h="16px" mr="1" color="inherit" opacity={0.75} _hover={{ opacity: 1 }} onClick={() => void dismiss(r.summary.script)} />
          </Flex>
        );
      })}
    </>
  );
}
