import { Box, Button, chakra, Flex, Text, textPx } from "@pervidere/design-system";
import { IconCheck } from "@pervidere/design-system/icons";
import type { AgentQuestion } from "@pervidere/schema";
import { type ComponentProps, useState } from "react";
import { answerPermission } from "../../lib/agent.ts";
import { openRequestPage } from "../../lib/openPage.ts";
import { answered, answerMessage, type Draft, emptyDraft, type PermissionItem, pick, typeIn } from "../../lib/questions.ts";
import { Markdown } from "./Markdown.tsx";

/**
 * What's picked so far, by question card: kept while the card is away (lite mode, another thread), in memory
 * only and without masked fields. Never put answers into the transcript from here: the server says which it keeps.
 */
const drafts = new Map<string, Draft[]>();

/** An option's picture: ASCII art as it is, Markdown with a code block as Markdown. */
function Preview({ text }: { text: string }) {
  return (
    <Box mt="1" mb="2" p="2.5" bg="bg.muted" rounded="l2" overflowX="auto" maxH="260px" overflowY="auto" data-option-preview="" tabIndex={0} role="img" aria-label="Preview of this option">
      {text.includes("```") ? <Markdown text={text} /> : <Box as="pre" fontFamily="code" fontSize={textPx(12)} lineHeight={textPx(17)}>{text}</Box>}
    </Box>
  );
}

function Option({ q, o, on, disabled, onPick }: { q: AgentQuestion; o: AgentQuestion["options"][number]; on: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <>
      <Button type="button" size="sm" w="full" h="auto" px="3" py="2" mb="1.5" gap="2.5" whiteSpace="normal" textAlign="left" justifyContent="start" alignItems="flex-start"
        variant="outline" bg={on ? "accent.subtle" : undefined} borderColor={on ? "accent.solid" : "border"} aria-pressed={on} disabled={disabled} onClick={onPick}>
        <Flex as="span" aria-hidden align="center" justify="center" flexShrink={0} mt="0.5" boxSize="16px" borderWidth="1.5px" rounded={q.multiSelect ? "4px" : "full"}
          borderColor={on ? "accent.solid" : "border.emphasized"} bg={on ? "accent.solid" : undefined} color="accent.contrast">
          {on && <IconCheck size={11} />}
        </Flex>
        <Box as="span" minW="0" css={{ overflowWrap: "anywhere" }}>
          {o.label}
          {o.description && <Text as="span" display="block" fontWeight="normal" color="fg.muted">{o.description}</Text>}
        </Box>
      </Button>
      {on && o.preview && <Preview text={o.preview} />}
    </>
  );
}

/** Where you write an answer of your own, on a card an assistant waits on. */
export function AnswerInput(props: ComponentProps<typeof chakra.input>) {
  return <chakra.input className="pv-cut pv-cut--sm" autoComplete="off" spellCheck={false} px="2.5" borderWidth="1px" borderColor="border.emphasized" outline="none" _focusVisible={{ borderColor: "accent.solid" }} {...props} />;
}

/** Questions to answer: choices, several of them where they may be combined, and room for another answer. Also an MCP server's form, page or yes/no. */
export function QuestionCard({ item, who }: { item: PermissionItem; /** Who asks. */ who: string }) {
  const { id, form } = item;
  const questions = item.questions ?? [];
  const [values, setValues] = useState<Draft[]>(() => drafts.get(id) ?? questions.map(emptyDraft));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const change = (i: number, d: Draft) => {
    const next = values.map((v, j) => (i === j ? d : v));
    setValues(next);
    drafts.set(id, next.map((v, j) => (questions[j]!.isSecret ? { picked: [], typed: "" } : v)));
  };
  const ready = !sending && questions.every((q, i) => answered(q, values[i]!));
  const submit = async (send: boolean) => {
    if (sending || (send && !ready)) return;
    setSending(true);
    setError("");
    try {
      if (send && form?.url) await openRequestPage(form.url);
      await answerPermission(id, send, send ? answerMessage(questions, values) : undefined);
      drafts.delete(id);
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  };
  const title = form ? `${form.server} asks` : `Questions from ${who}`;
  return (
    <chakra.form id={`question-${id}`} data-menu="" tabIndex={0} data-permission="waiting" aria-label={title}
      onSubmit={(e) => { e.preventDefault(); void submit(true); }}
      onContextMenu={(e) => { if ((e.target as HTMLElement).closest("input")) e.stopPropagation(); }}
      className="pv-cut pv-cut--lg" w="full" p="4" bg="bg.panel" borderWidth="1px" borderColor="border.emphasized" maxH="60vh" overflowY="auto">
      {form && (
        <Box mb="3" css={{ overflowWrap: "anywhere" }}>
          <Text color="fg.muted" fontSize="xs">{form.server} (MCP server) asks</Text>
          <Text fontWeight="medium" whiteSpace="pre-wrap">{form.message}</Text>
          {form.url && <Text fontFamily="mono" fontSize={textPx(12)} color="fg.muted" mt="1.5">{form.url}</Text>}
        </Box>
      )}
      {questions.map((q, i) => {
        const v = values[i]!;
        const numeric = q.input === "number" || q.input === "integer";
        return (
          <Box key={q.id} role="group" aria-label={q.question} mb="3" css={{ overflowWrap: "anywhere" }}>
            {q.header && <Text color="fg.muted" fontSize="xs">{q.header}</Text>}
            <Text mb="2" fontWeight="medium">
              {q.question}
              {(q.multiSelect || q.optional) && <Text as="span" color="fg.muted" fontWeight="normal"> ({[q.multiSelect && "pick any", q.optional && "optional"].filter(Boolean).join(", ")})</Text>}
            </Text>
            {q.options.map((o) => <Option key={o.label} q={q} o={o} on={v.picked.includes(o.label)} disabled={sending} onPick={() => change(i, pick(q, v, o.label))} />)}
            {(!q.options.length || q.isOther) && (
              <AnswerInput aria-label={q.question} type={q.isSecret ? "password" : numeric ? "number" : (q.input ?? "text")}
                {...(numeric ? { min: q.min, max: q.max, step: q.input === "integer" ? 1 : "any" } : { minLength: q.min, maxLength: q.max })}
                placeholder={q.options.length ? (q.multiSelect ? "Add another answer" : "Or type another answer") : "Your answer"} w="full" py="1.5"
                disabled={sending} value={v.typed} onChange={(e) => change(i, typeIn(q, v, e.currentTarget.value))} />
            )}
          </Box>
        );
      })}
      {error && <Text role="alert" color="diff.removed.fg" mb="2">{error}</Text>}
      <Flex gap="2" wrap="wrap">
        <Button type="submit" size="sm" colorPalette="accent" disabled={!ready}>{form?.url ? "Open page" : form && !questions.length ? "Accept" : questions.length === 1 ? "Send answer" : "Send answers"}</Button>
        <Button type="button" size="sm" variant="subtle" disabled={sending} onClick={() => void submit(false)}>{form ? "Decline" : "Skip"}</Button>
      </Flex>
    </chakra.form>
  );
}

/** A question that's over: each one with what was answered, when the conversation keeps it. */
export function AnsweredCard({ item }: { item: PermissionItem }) {
  const { questions = [], answers, form } = item;
  const yes = item.state === "allowed";
  if (!yes || !answers) return <Text color="fg.muted" css={{ overflowWrap: "anywhere" }}>{form ? `${form.server}: ${form.message}` : item.summary} · {yes ? (form?.url ? "Opened" : form && !questions.length ? "Accepted" : "Answered") : form ? "Declined" : "Not answered"}</Text>;
  // a typed message answers them all at once
  const each = answers.length === questions.length;
  return (
    <Box w="full" className="pv-cut pv-cut--lg" p="3" bg="bg.panel" borderWidth="1px" borderColor="border.muted" data-permission="answered" css={{ overflowWrap: "anywhere" }}>
      {questions.map((q, i) => (
        <Box key={q.id} mt={i ? "2" : undefined}>
          <Text color="fg.muted">{q.question}</Text>
          {each && <Text fontWeight="medium">{answers[i] || "No answer"}</Text>}
        </Box>
      ))}
      {!each && <Text mt="2" fontWeight="medium" whiteSpace="pre-wrap">{answers.join("\n")}</Text>}
    </Box>
  );
}
