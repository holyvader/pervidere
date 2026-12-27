import { Box, Popover, Text } from "@pervidere/design-system";
import { useMemo, useRef, useState } from "react";
import { userBusy } from "../lib/followClaude.ts";
import { splitStatus } from "../lib/pluginHost.ts";
import { statusItemsOf } from "../lib/plugins.ts";
import { openPluginsPage } from "../lib/plugins.ts";
import { openMenu } from "../lib/menuHost.ts";
import { usePlugins } from "../lib/pluginsStore.ts";
import { copyText } from "./menus/menuParts.ts";

/*
 * The running plugins' status items (F8, D12): after the view's slot, before the project's stats.
 * Plain text the plugin set (one line, cut at 160 px), named "<Plugin>: <text>"; at most three, the
 * rest behind "+N". While the user types an item never gets narrower (D13), so the bar holds still.
 */
export function PluginStatusItems() {
  const list = usePlugins((s) => s.list);
  const status = usePlugins((s) => s.status);
  const items = useMemo(() => statusItemsOf({ list, status }), [list, status]);
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const { shown, more } = splitStatus(items);
  return (
    <>
      <span className="pv-status__divider" />
      {shown.map((it) => (
        <Item key={it.key} plugin={it.plugin} text={it.text} run={it.run} />
      ))}
      {more.length > 0 && (
        <Popover
          open={open}
          onOpenChange={setOpen}
          label={`${more.length} more plugin items`}
          placement="top-end"
          width="280px"
          trigger={
            <button type="button" className="pv-status__plugin" aria-label={`${more.length} more plugin items`}>
              +{more.length}
            </button>
          }
        >
          <Box p="2">
            {more.map((it) =>
              it.run ? (
                <button key={it.key} type="button" className="pv-status__plugin pv-status__plugin--row" onClick={() => (setOpen(false), it.run!())}>
                  {it.plugin}: {it.text}
                </button>
              ) : (
                <Text key={it.key} fontSize="xs" px="1.5" py="0.5">
                  {it.plugin}: {it.text}
                </Text>
              ),
            )}
          </Box>
        </Popover>
      )}
    </>
  );
}

function Item({ plugin, text, run }: { plugin: string; text: string; run?: () => void }) {
  const widest = useRef(0);
  const label = `${plugin}: ${text}`;
  const onMenu = (e: React.MouseEvent) =>
    openMenu(
      e,
      [
        ...(run ? [{ type: "item" as const, value: "run", label: "Run", onSelect: run }, { type: "separator" as const }] : []),
        { type: "item", value: "copy", label: "Copy text", onSelect: () => copyText(text, "the text") },
        { type: "item", value: "settings", label: `${plugin} settings`, onSelect: openPluginsPage },
      ],
      plugin,
    );
  const measure = (el: HTMLElement | null) => {
    if (!el) return;
    if (!userBusy()) {
      widest.current = 0;
      el.style.minWidth = "";
    }
    widest.current = Math.max(widest.current, el.offsetWidth);
    if (userBusy()) el.style.minWidth = `${widest.current}px`;
  };
  return run ? (
    <button ref={measure} type="button" className="pv-status__plugin" aria-label={label} title={label} onClick={run} onContextMenu={onMenu}>
      {text}
    </button>
  ) : (
    <span ref={measure} className="pv-status__plugin" aria-label={label} title={label} onContextMenu={onMenu}>
      {text}
    </span>
  );
}
