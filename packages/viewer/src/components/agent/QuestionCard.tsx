import { Box, Button, chakra, Flex, Text } from "@pervidere/design-system";
import type { AgentQuestion } from "@pervidere/schema";
import { useState } from "react";
import { answerPermission } from "../../lib/agent.ts";

/** Only the form holds the answers, including masked fields. Never put them into the transcript. */
export function QuestionCard({ id, questions }: { id: string; questions: AgentQuestion[] }) {
  const [values, setValues] = useState<string[]>(() => questions.map(() => ""));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const fill = (i: number, value: string) => setValues((prev) => prev.map((v, j) => i === j ? value : v));
  const ready = !sending && values.every((v) => v.trim());
  const submit = async (send: boolean) => {
    if (sending || (send && !ready)) return;
    setSending(true);
    try {
      await answerPermission(id, send, send ? JSON.stringify(values) : undefined);
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  };
  return (
    <chakra.form id={`question-${id}`} data-menu="" tabIndex={0} data-permission="waiting" aria-label="Questions from Codex"
      onSubmit={(e) => { e.preventDefault(); void submit(true); }}
      onContextMenu={(e) => { if ((e.target as HTMLElement).closest("input")) e.stopPropagation(); }}
      className="pv-cut pv-cut--lg" p="4" bg="bg.panel" borderWidth="1px" borderColor="border.emphasized" maxH="60vh" overflowY="auto">
      {questions.map((q, i) => (
        <Box key={q.id} role="group" aria-label={q.question} mb="3" css={{ overflowWrap: "anywhere" }}>
          {q.header && <Text color="fg.muted" fontSize="xs">{q.header}</Text>}
          <Text mb="2" fontWeight="medium">{q.question}</Text>
          {q.options.map((o) => (
            <Button key={o.label} type="button" size="sm" w="full" h="auto" py="2" mb="1" whiteSpace="normal" textAlign="left" justifyContent="start"
              variant={values[i] === o.label ? "solid" : "outline"} aria-pressed={values[i] === o.label} disabled={sending} onClick={() => fill(i, o.label)}>
              <Box as="span">{o.label}{o.description && <Text as="span" display="block" fontWeight="normal">{o.description}</Text>}</Box>
            </Button>
          ))}
          {(!q.options.length || q.isOther) && (
            <chakra.input aria-label={q.question} type={q.isSecret ? "password" : "text"} autoComplete="off" spellCheck={false}
              placeholder={q.options.length ? "Or type another answer" : "Your answer"} w="full" px="2" py="1.5" borderWidth="1px" rounded="md"
              disabled={sending} value={values[i]} onChange={(e) => fill(i, e.currentTarget.value)} />
          )}
        </Box>
      ))}
      {error && <Text role="alert" color="diff.removed.fg">{error}</Text>}
      <Flex gap="2" wrap="wrap">
        <Button type="submit" size="sm" colorPalette="accent" disabled={!ready}>Send answers</Button>
        <Button type="button" size="sm" variant="subtle" disabled={sending} onClick={() => void submit(false)}>Skip</Button>
      </Flex>
    </chakra.form>
  );
}
