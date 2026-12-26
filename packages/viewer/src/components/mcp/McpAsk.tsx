import { Box, Button, Flex, Text, textPx } from "@pervidere/design-system";
import { IconServer } from "@pervidere/design-system/icons";
import { useEffect } from "react";
import { useAgent } from "../../lib/agent.ts";
import { useMcp, waiting, whatIs } from "../../lib/mcp.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups } from "../menus/elementMenu.tsx";

/**
 * Over the message box: an MCP server that came with the repository waits for your OK, and Claude starts
 * without it until you answer. Asked once: the answer is kept in Claude Code's own settings.
 */
export function McpAsk() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const running = useAgent((s) => s.running);
  const list = useMcp((s) => (s.root === root ? s.list : undefined));
  // the project's file may have come with a pull, or with what Claude has just done
  useEffect(() => {
    if (!root || running) return;
    const load = () => void useMcp.getState().load(root);
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [root, running]);
  const all = waiting(list);
  const first = all[0];
  if (!first) return null;
  const { name, entry } = first;
  const what = whatIs(entry.def);
  const answer = (use: boolean) =>
    void useMcp
      .getState()
      .use(name, use)
      .then((e) => e && useExplorer.getState().notify(e));
  const settings = () => useExplorer.getState().setSettingsOpen(true, "MCP servers");
  return (
    <Box
      role="group"
      aria-label={`MCP server ${name}`}
      data-mcp-ask={name}
      data-menu=""
      tabIndex={-1}
      mb="2"
      px="3"
      py="2"
      borderWidth="1px"
      borderColor="diff.changed.solid"
      bg="panel.bg"
      fontSize={textPx(12)}
      onContextMenu={(e) =>
        openMenu(
          e,
          () =>
            groups(
              [
                { type: "item", value: "use", label: "Use it", onSelect: () => answer(true) },
                { type: "item", value: "dont", label: "Don't use it", onSelect: () => answer(false) },
                { type: "item", value: "settings", label: "Show in Settings", onSelect: settings },
              ],
              [
                { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copyText(name, "the name") },
                { type: "item", value: "copy-what", label: entry.def?.type === "command" ? "Copy command" : "Copy address", disabled: !what, onSelect: () => copyText(what, entry.def?.type === "command" ? "the command" : "the address") },
              ],
            ),
          name,
        )
      }
    >
      <Flex align="center" gap="2">
        <Box color="diff.changed.fg" display="inline-flex">
          <IconServer size={14} />
        </Box>
        <Text flex="1" minW="0">
          This repository brings an MCP server, <b>{name}</b>. Let Claude use it?
        </Text>
      </Flex>
      <Text mt="0.5" fontFamily="mono" fontSize={textPx(11)} color="fg.muted" wordBreak="break-all">
        {entry.def?.type === "command" ? "Runs on your computer: " : ""}
        {what || entry.why}
      </Text>
      <Flex mt="1.5" gap="2" align="center" wrap="wrap">
        <Button size="2xs" colorPalette="accent" onClick={() => answer(true)}>
          Use it
        </Button>
        <Button size="2xs" variant="outline" onClick={() => answer(false)}>
          Don't use it
        </Button>
        <Button size="2xs" variant="ghost" onClick={settings}>
          {all.length > 1 ? `Show all ${all.length}` : "Show in Settings"}
        </Button>
      </Flex>
    </Box>
  );
}
