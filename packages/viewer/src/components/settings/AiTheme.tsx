import { type AppTheme, Box, Button, Flex, FormField, Modal, SegmentedControl, Spinner, Text, Textarea, useAppThemes } from "@pervidere/design-system";
import type { AgentEngine } from "@pervidere/schema";
import { useRef, useState } from "react";
import { currentEngine, useEngine } from "../../lib/agent.ts";
import { changeThemeAs, closeAiTheme, forgetAiTheme, makeTheme, stopTheme, THEME_ASK_MAX, undoThemeChange, useAiTheme } from "../../lib/aiTheme.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useOnLeave } from "../../lib/onLeave.ts";
import { AssistantSelect } from "../agent/ComposerControls.tsx";
import { copyText } from "../menus/menuParts.ts";
import { changeThemeMenu } from "./themeMenus.tsx";

/*
 * Asking an assistant for a theme (IDE-209): the New theme dialog over Settings, and the box in the theme editor
 * that changes the theme on screen. Neither shows while every assistant is off.
 */

const EXAMPLE = "Warm and dark, like an old library. Green strings, amber keywords.";

/** Who does it: the one picked, while it is on. */
function usePicked(start?: AgentEngine) {
  const current = useEngine();
  const on = useAssistants((s) => s.on);
  const [picked, setPicked] = useState(start);
  const wanted = picked ?? current;
  return [wanted && on.includes(wanted) ? wanted : on[0], setPicked] as const;
}

export function AiThemeDialog({ onMade }: { onMade: (id: string) => void }) {
  const dialog = useAiTheme((s) => s.dialog);
  // Settings closed: nobody waits for it any more
  useOnLeave(closeAiTheme);
  const on = useAssistants((s) => s.on.length > 0);
  return dialog && on ? <AskTheme from={dialog.from} engine={dialog.engine} onMade={onMade} /> : null;
}

function AskTheme({ from, engine, onMade }: { from?: AppTheme; engine?: AgentEngine; onMade: (id: string) => void }) {
  const { active } = useAppThemes();
  const base = from ?? active;
  const [by, setBy] = usePicked(engine);
  const [ask, setAsk] = useState("");
  const [start, setStart] = useState<"nothing" | "theme">(from ? "theme" : "nothing");
  const making = useAiTheme((s) => s.making);
  const failed = useAiTheme((s) => s.failed);
  const field = useRef<HTMLTextAreaElement>(null);
  const go = () => {
    if (!by || !ask.trim() || making) return;
    void makeTheme(ask, by, start === "theme" ? base : undefined).then((id) => id && onMade(id));
  };
  return (
    <Modal
      open
      stays
      onOpenChange={(o) => !o && closeAiTheme()}
      title="New theme"
      description={`Say how it should look. ${nameOf(by)} picks the colours; the app checks that they can be read and shows the theme. It is kept when you save it.`}
      size="md"
      resizeId="ai-theme"
      initialFocusEl={field}
      onContextMenu={(e: MouseEvent) => {
        if (e.target instanceof HTMLTextAreaElement) return;
        openMenu(e, () => [
          { type: "item", value: "example", label: "Use the example", disabled: !!making, onSelect: () => setAsk(EXAMPLE) },
          ...(failed ? [{ type: "item" as const, value: "copy-error", label: "Copy the message", onSelect: () => copyText(failed, "the message") }] : []),
        ]);
      }}
      footer={
        making ? (
          <Flex w="full" align="center" gap="2.5" role="status" color="fg.muted">
            <Spinner size="xs" />
            <Text flex="1" minW="0" truncate title={making.ask}>
              {making.by} is picking the colours
            </Text>
            <Button size="sm" variant="outline" onClick={stopTheme}>
              Stop
            </Button>
          </Flex>
        ) : (
          <Flex w="full" align="center" gap="2" justify="flex-end">
            <AssistantSelect value={by} onChange={setBy} boxed />
            <Button size="sm" variant="outline" onClick={closeAiTheme}>
              Cancel
            </Button>
            <Button size="sm" colorPalette="accent" disabled={!by || !ask.trim()} onClick={go}>
              Make theme
            </Button>
          </Flex>
        )
      }
    >
      <Flex as="form" direction="column" gap="3" aria-label="New theme" onSubmit={(e) => (e.preventDefault(), go())}>
        <FormField label="What should it look like?">
          <Textarea
            ref={field}
            rows={4}
            maxLength={THEME_ASK_MAX}
            value={ask}
            disabled={!!making}
            placeholder={EXAMPLE}
            onChange={(e) => setAsk(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), go())}
          />
        </FormField>
        <FormField label="Start from" hint={start === "theme" ? `What you don't mention stays as in ${base.label}.` : "Every colour is picked for this theme."}>
          <Flex>
            <SegmentedControl label="Start from" value={start} onValueChange={(v) => setStart(v as typeof start)} options={[{ value: "nothing", label: "Nothing" }, { value: "theme", label: base.label }]} />
          </Flex>
        </FormField>
        {failed && !making && (
          <Text role="alert" color="diff.removed.fg" fontSize="body" css={{ overflowWrap: "anywhere" }}>
            {failed}
          </Text>
        )}
      </Flex>
    </Modal>
  );
}

/** In the theme editor: the next wish, who does it, what came of the last one and its Undo. */
export function ChangeThemeBox({ id }: { id: string }) {
  const [by, setBy] = usePicked();
  const [ask, setAsk] = useState("");
  const making = useAiTheme((s) => s.making);
  const failed = useAiTheme((s) => s.failed);
  const last = useAiTheme((s) => (s.last?.id === id ? s.last : undefined));
  useOnLeave(forgetAiTheme);
  if (!by) return null;
  const go = (engine: AgentEngine = by) => void changeThemeAs(id, ask, engine).then((done) => done && setAsk(""));
  const says = failed ?? last?.says;
  return (
    <Box
      role="group"
      aria-label="Change this theme with an assistant"
      data-ai-theme=""
      data-menu=""
      tabIndex={-1}
      mt="1"
      mb="2"
      p="2.5"
      rounded="l2"
      borderWidth="1px"
      borderColor="border"
      bg="bg.subtle"
      onContextMenu={(e) => {
        if (e.target instanceof HTMLTextAreaElement) return;
        // (picked under "Ask another assistant", `currentEngine` is that one while this runs)
        openMenu(e, () => changeThemeMenu({ ask, making: !!making, says, change: () => go(currentEngine()), ...(last?.before ? { undo: undoThemeChange } : {}) }), "Change this theme");
      }}
    >
      <Textarea
        size="xs"
        rows={2}
        bg="bg"
        maxLength={THEME_ASK_MAX}
        aria-label="What should change?"
        placeholder="What should change? For example: less yellow, a darker toolbar"
        value={ask}
        disabled={!!making}
        onChange={(e) => setAsk(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), go())}
      />
      <Flex mt="2" gap="2" align="center" minH="28px">
        {making && <Spinner size="xs" />}
        <Text flex="1" minW="0" fontSize="note" color={failed && !making ? "diff.removed.fg" : "fg.muted"} role={failed && !making ? "alert" : "status"} overflowWrap="anywhere">
          {making ? `${making.by} is picking the colours` : says}
        </Text>
        {making ? (
          <Button size="xs" variant="outline" onClick={stopTheme}>
            Stop
          </Button>
        ) : (
          <>
            {last?.before && (
              <Button size="xs" variant="ghost" onClick={undoThemeChange}>
                Undo
              </Button>
            )}
            <AssistantSelect value={by} onChange={setBy} />
            <Button size="xs" variant="outline" disabled={!ask.trim()} onClick={() => go()}>
              Change with {nameOf(by)}
            </Button>
          </>
        )}
      </Flex>
    </Box>
  );
}
