import { Box, Button, Checkbox, Flex, FormField, Input, Select, Text, textPx } from "@pervidere/design-system";
import { IconPlus } from "@pervidere/design-system/icons";
import type { FlowFileEventKind, FlowFiles, FlowFilesPreview, LoopNode } from "@pervidere/schema";
import { type MouseEvent, useEffect, useState } from "react";
import { EVENTS } from "../../lib/flowEvents.ts";
import { addImportRule, AFTERS, previewFiles } from "../../lib/flowFiles.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { useMenuHost } from "../../lib/menuHost.ts";
import { ruleEntries } from "./loopMenu.tsx";

type Rule = NonNullable<FlowFilesPreview["rules"]>[number];

/** An event about the import rules in the contracts: which ones, where, when they are looked at; and the first rule, when there is none. */
export function ArchitectureStep({ id, on, files: f }: { id: string; on: FlowFileEventKind; files: FlowFiles }) {
  const root = useLoopEditor((s) => s.open);
  const put = (p: Partial<FlowFiles>) => useLoopEditor.getState().patchStep(id, { files: Object.fromEntries(Object.entries({ ...f, ...p }).filter(([, v]) => v !== undefined)) } as Partial<LoopNode>);
  const [found, setFound] = useState<{ key: string; p?: FlowFilesPreview; error?: string }>();
  const [again, look] = useState(0);
  const [adding, setAdding] = useState(false);
  const where = f.where.trim() || "**";
  const key = JSON.stringify([root, on, where, again]);
  useEffect(() => {
    if (!root) return;
    const gone = new AbortController();
    const t = setTimeout(() => {
      previewFiles(root, { on, where, after: "turn" }, gone.signal).then(
        (p) => setFound({ key, p }),
        (e: Error) => !gone.signal.aborted && setFound({ key, error: e.message }),
      );
    }, 300);
    return () => (clearTimeout(t), gone.abort());
  }, [root, key, on, where]);
  const rules = found?.p?.rules;
  // one that was chosen and isn't in the contracts any more
  const lost = rules ? (f.rules ?? []).filter((r) => !rules.some((x) => x.id === r)) : [];
  const chosen = !!f.rules;
  const toggle = (r: string, yes: boolean) => put({ rules: yes ? [...(f.rules ?? []), r] : (f.rules ?? []).filter((x) => x !== r) });
  return (
    <Flex direction="column" gap="2.5" data-loop-event={on}>
      <Text fontSize={textPx(12.5)} lineHeight={textPx(19)} color="fg.muted">
        {EVENTS[on].about}
      </Text>
      {rules && !rules.length ? (
        <Box bg="bg.subtle" rounded="l2" px="3" py="2" fontSize={textPx(12.5)} lineHeight={textPx(20)} data-import-rules="none">
          <Text fontWeight="medium">No import rules yet</Text>
          <Text color="fg.muted">Rules are lines in the project's contracts, so everyone who works on it follows them. Add the first one below.</Text>
        </Box>
      ) : (
        <>
          <FormField label="Which rules">
            <Select size="sm" label="Which rules" value={chosen ? "some" : "all"} onValueChange={(v) => put({ rules: v === "some" ? (rules?.length ? [rules[0]!.id] : []) : undefined })} options={[{ value: "all", label: "Every import rule" }, { value: "some", label: "Only the ones I choose" }]} />
          </FormField>
          <Box role="group" aria-label="Import rules" bg="bg.subtle" rounded="l2" px="3" py="2" fontSize={textPx(12.5)} lineHeight={textPx(19)} maxH="220px" overflowY="auto" data-import-rules="" aria-live="polite">
            {found?.error ? <Text>{found.error}</Text> : !rules ? <Text color="fg.muted">Looking…</Text> : null}
            {rules?.map((r) => (
              <Box key={`${r.file} ${r.id}`} py="1" data-rule={r.id} onContextMenu={(e: MouseEvent) => openRuleMenu(e, r)}>
                {chosen ? (
                  <Checkbox size="xs" checked={!!f.rules?.includes(r.id)} onCheckedChange={(v) => toggle(r.id, v)}>
                    <RuleWords r={r} on={on} />
                  </Checkbox>
                ) : (
                  <RuleWords r={r} on={on} />
                )}
              </Box>
            ))}
            {lost.map((r) => (
              <Box key={r} py="1">
                <Checkbox size="xs" checked onCheckedChange={() => toggle(r, false)}>
                  <Text fontFamily="mono">{r}</Text>
                  <Text color="diff.changed.fg">Not in the contracts any more</Text>
                </Checkbox>
              </Box>
            ))}
          </Box>
        </>
      )}
      {adding ? (
        <AddRule
          root={root}
          onClose={(made) => {
            setAdding(false);
            if (made) look((n) => n + 1);
            if (made && chosen) toggle(made, true);
          }}
        />
      ) : (
        <Button size="xs" variant="outline" alignSelf="flex-start" onClick={() => setAdding(true)}>
          <IconPlus size={12} /> Add an import rule
        </Button>
      )}
      <FormField label={on === "ruleLoosened" ? "In which contracts" : "In which files"} hint="From the project's folder. ** is everywhere, src/features/* one level of names.">
        <Input size="sm" fontFamily="mono" aria-label={on === "ruleLoosened" ? "In which contracts" : "In which files"} value={f.where} maxLength={200} spellCheck={false} onChange={(e) => put({ where: e.target.value.trimStart() })} />
      </FormField>
      <FormField label="Look when">
        <Select size="sm" label="Look when" value={f.after} onValueChange={(v) => put({ after: v as FlowFiles["after"] })} options={AFTERS.map(({ value, label }) => ({ value, label }))} />
      </FormField>
      <Text fontSize={textPx(12.5)} lineHeight={textPx(19)} color="fg.muted">
        {on === "importForbidden" ? "The next step gets each import with its line and the rule it breaks." : "The next step gets each rule with what it lets through now."} {f.after === "turn" ? "What the assistant puts right before it finishes, and what you change by hand, doesn't start it." : "What the commits hold counts, whoever wrote them."}
      </Text>
    </Flex>
  );
}

function openRuleMenu(e: MouseEvent, r: Rule) {
  e.preventDefault();
  e.stopPropagation();
  useMenuHost.setState({ at: { x: e.clientX, y: e.clientY }, entries: ruleEntries(r), container: (e.target as HTMLElement).closest<HTMLElement>("[role=dialog]") });
}

function RuleWords({ r, on }: { r: Rule; on: FlowFileEventKind }) {
  return (
    <>
      <Text as="span" display="block">
        <Text as="span" fontFamily="mono" fontSize={textPx(11.5)}>
          {r.id}
        </Text>{" "}
        {r.text}
      </Text>
      {r.unchecked ? (
        <Text as="span" display="block" color="diff.changed.fg">
          {r.unchecked}
        </Text>
      ) : on === "importForbidden" && r.broken ? (
        <Text as="span" display="block" color="fg.muted">
          Broken by {r.broken} {r.broken === 1 ? "import" : "imports"} already: {r.broken === 1 ? "it doesn't" : "they don't"} start the flow
        </Text>
      ) : null}
    </>
  );
}

const KINDS = [
  { value: "never", label: "Files here never import…" },
  { value: "only", label: "Only some files import…" },
  { value: "outside", label: "Others use only some files" },
];
/** A rule in a few fields: it becomes two lines in the folder's contract. */
function AddRule({ root, onClose }: { root: string | undefined; onClose: (id?: string) => void }) {
  const [r, set] = useState({ dir: "", kind: "never", text: "", targets: "", files: "" });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const field = (k: "dir" | "text" | "targets" | "files", label: string, placeholder: string, mono = true) => (
    <FormField label={label}>
      <Input size="sm" aria-label={label} value={r[k]} placeholder={placeholder} maxLength={k === "text" ? 200 : 400} spellCheck={!mono} {...(mono ? { fontFamily: "mono" } : {})} onChange={(e) => (setError(undefined), set({ ...r, [k]: e.target.value }))} />
    </FormField>
  );
  const add = async () => {
    if (!root || busy) return;
    setBusy(true);
    try {
      onClose((await addImportRule(root, { ...r, dir: r.dir.trim().replace(/^\.?\/+|\/+$/g, "") })).id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Flex direction="column" gap="2" borderWidth="1px" borderColor="border" rounded="l2" p="3" role="group" aria-label="New import rule" onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void add())}>
      {field("dir", "Folder", "src/payments (empty: the whole project)")}
      <FormField label="Rule">
        <Select size="sm" label="Rule" value={r.kind} onValueChange={(kind) => (setError(undefined), set({ ...r, kind }))} options={KINDS} />
      </FormField>
      {r.kind !== "never" && field("files", r.kind === "only" ? "Files that may" : "Files others may use", r.kind === "only" ? "client.ts" : "index.ts")}
      {r.kind !== "outside" && field("targets", "What is imported", "src/cart, react")}
      {field("text", "What it protects", "payments don't know the cart", false)}
      {error && (
        <Text role="alert" fontSize={textPx(12)} color="diff.removed.fg">
          {error}
        </Text>
      )}
      <Flex gap="2">
        <Button size="xs" colorPalette="accent" disabled={busy} onClick={() => void add()}>
          Add to the contract
        </Button>
        <Button size="xs" variant="ghost" onClick={() => onClose()}>
          Cancel
        </Button>
      </Flex>
    </Flex>
  );
}
