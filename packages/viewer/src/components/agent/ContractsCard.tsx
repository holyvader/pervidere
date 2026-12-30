import { Box, Button, chakra, Flex, Text, textPx } from "@pervidere/design-system";
import { IconContracts } from "@pervidere/design-system/icons";
import { aiName } from "../../lib/agent.ts";
import { acceptEdit, undoEdit } from "../../lib/contractsGuard.ts";
import { type ContractEdit, type ContractsItem, checkNotes, checkTitle, sentText, type SentContracts, type TurnFinding } from "../../lib/contractsTurn.ts";
import { folderName } from "../../lib/contractsView.ts";
import { showContracts } from "../../lib/contracts.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { openInCode } from "../tests/testsMenu.tsx";
import { FitPath } from "./FitPath.tsx";
import { contractsItemMenu, editMenu, findingMenu, sentMenu, showEdit, showFinding } from "./contractsItemMenu.tsx";

/*
 * Contracts in the conversation: what went with a message, and the check after a turn (what broke, what
 * went back to the AI, contracts and tests it changed). Colours are the theme's Contracts group.
 */

const FOCUS = { outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "1px" } as const;

/** Under a message: whose contracts went with it. */
export function SentContractsLine({ sent }: { sent: SentContracts }) {
  const names = sent.folders.map(folderName).join(", ");
  return (
    <chakra.button
      type="button"
      data-menu=""
      data-contracts-sent=""
      display="flex"
      alignItems="center"
      gap="1.5"
      mt="1.5"
      maxW="82%"
      color="fg.subtle"
      fontSize={textPx(12)}
      lineHeight={textPx(18)}
      textAlign="left"
      rounded="l1"
      title={`Sent with this message, about ${sent.tokens} tokens. Other folders' contracts were left out.`}
      _hover={{ color: "fg.muted" }}
      _focusVisible={FOCUS}
      onClick={() => showContracts({ folder: sent.folders[0]! })}
      onContextMenu={(e) => openMenu(e, () => sentMenu(sent), "Contracts sent")}
    >
      <Box as="span" display="inline-flex" flexShrink={0}>
        <IconContracts size={13} />
      </Box>
      <Text as="span" css={{ overflowWrap: "anywhere" }}>
        With the contract of {names}: {sentText(sent)}
      </Text>
    </chakra.button>
  );
}

function Finding({ b }: { b: TurnFinding }) {
  return (
    <chakra.button
      type="button"
      data-menu=""
      data-finding={b.id}
      display="block"
      w="full"
      textAlign="left"
      px="2"
      py="1.5"
      rounded="l3"
      _hover={{ bg: "bg.muted" }}
      _focusVisible={FOCUS}
      onClick={() => showFinding(b)}
      onContextMenu={(e) => openMenu(e, () => findingMenu(b), b.id)}
    >
      <Text css={{ overflowWrap: "anywhere" }}>
        <Text as="span" fontFamily="mono" fontSize={textPx(12)} color="contract.broken.fg" mr="2">
          {b.id}
        </Text>
        {b.text}
      </Text>
      {b.why.map((w) => (
        <Text key={w} color="fg.muted" fontSize={textPx(12.5)} lineHeight={textPx(18)} whiteSpace="pre-wrap" lineClamp={6} css={{ overflowWrap: "anywhere" }}>
          {w}
        </Text>
      ))}
    </chakra.button>
  );
}

/** A contract the AI changed: accepted, or put back. */
function Edit({ e, item, readOnly }: { e: ContractEdit; item: string; readOnly?: boolean }) {
  const what = e.before === null ? "wrote a new contract" : e.after === null ? "deleted a contract" : "changed a contract";
  const waiting = e.state === "waiting" && !readOnly;
  return (
    <Box data-contract-edit={e.state} borderTopWidth="1px" borderColor="border.muted" pt="2.5" px="2" onContextMenu={(ev) => openMenu(ev, () => editMenu(e, item, !!readOnly), e.file)}>
      <Text css={{ overflowWrap: "anywhere" }}>
        {aiName()} {what}:{" "}
        <chakra.button type="button" data-menu="" fontFamily="mono" fontSize={textPx(12.5)} textDecoration="underline" textUnderlineOffset="2px" rounded="l1" textAlign="left" _focusVisible={FOCUS} onClick={() => showEdit(e)}>
          <FitPath path={e.file} />
        </chakra.button>
      </Text>
      <Text color="fg.muted" fontSize={textPx(12.5)} lineHeight={textPx(18)}>
        {e.state === "accepted" ? "You accepted it." : e.state === "undone" ? "You put it back." : "The checks use the version from before until you accept it."}
      </Text>
      {waiting && (
        <Flex gap="2" mt="2" wrap="wrap">
          <Button size="xs" px="3.5" variant="subtle" onClick={() => acceptEdit(e.file, item)}>
            Accept
          </Button>
          <Button size="xs" px="3.5" variant="ghost" onClick={() => void undoEdit(e, item)}>
            {e.before === null ? "Delete it" : "Put it back"}
          </Button>
        </Flex>
      )}
    </Box>
  );
}

/** `plain`: without its own frame (a dock bubble is one already). */
export function ContractsCard({ item, readOnly, plain }: { item: ContractsItem; readOnly?: boolean; plain?: boolean }) {
  const title = checkTitle(item);
  const tone = item.failed ? "open" : item.broken.length ? "broken" : item.unrun ? undefined : "held";
  return (
    <Box
      role="group"
      aria-label={`Contract check: ${title}`}
      tabIndex={0}
      data-menu=""
      data-contracts={item.failed ? "failed" : item.broken.length ? "broken" : item.unrun ? "open" : "held"}
      w="full"
      className="pv-cut pv-cut--lg"
      {...(plain ? {} : { borderWidth: "1px", borderColor: "border", bg: "bg.panel", px: "3", py: "3" })}
      display="flex"
      flexDirection="column"
      gap="2"
      _focusVisible={FOCUS}
      onContextMenu={(e) => openMenu(e, () => contractsItemMenu(item, !!readOnly), "Contract check")}
    >
      <Flex align="center" gap="2.5" px="1">
        <Box display="inline-flex" flexShrink={0} color={tone ? `contract.${tone}.fg` : "fg.muted"}>
          <IconContracts size={16} />
        </Box>
        <Text fontWeight="semibold" minW="0" flex="1" css={{ overflowWrap: "anywhere" }}>
          {title}
        </Text>
      </Flex>
      {item.broken.map((b) => (
        <Finding key={`${b.file}#${b.id}`} b={b} />
      ))}
      <Box px="2" color="fg.muted" fontSize={textPx(12.5)} lineHeight={textPx(19)}>
        {checkNotes(item, aiName()).map((n) => (
          <Text key={n} css={{ overflowWrap: "anywhere" }}>
            {n}
          </Text>
        ))}
        {item.testFiles?.map((t) => (
          <Text key={t.file} css={{ overflowWrap: "anywhere" }}>
            {aiName()} also changed the tests of {t.ids.join(", ")}. Read them:{" "}
            <chakra.button type="button" data-menu="" fontFamily="mono" textDecoration="underline" textUnderlineOffset="2px" rounded="l1" textAlign="left" _focusVisible={FOCUS} onClick={() => openInCode(t.file)}>
              <FitPath path={t.file} />
            </chakra.button>
          </Text>
        ))}
      </Box>
      {item.edits?.map((e) => (
        <Edit item={item.id} key={e.file} e={e} readOnly={readOnly} />
      ))}
    </Box>
  );
}
