import { ActionIconButton, Alert, Box, Button, Checkbox, EmptyState, Flex, FormField, Input, SegmentedControl, Spinner, StateDot, TagChip, Text, textPx } from "@pervidere/design-system";
import { IconBack, IconClose, IconEdit, IconPlus, IconRescan, IconServer, IconTrash } from "@pervidere/design-system/icons";
import type { AgentEngine, McpChange, McpDef, McpEntry, McpList, McpPlace, McpServer, McpState } from "@pervidere/schema";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { nameOf, TOOL_NAME } from "../../lib/assistants.ts";
import { canAdd, defOf, editChanges, ENGINES, entrySays, fieldsOf, type McpFields, type McpSays, placeLabel, sameEntries, signInCommand, typedOver, useMcp, whatIs } from "../../lib/mcp.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { runInTerminal } from "../../lib/terminal.ts";
import { useExplorer } from "../../store.ts";
import { brokenMenu, elsewhereMenu, fileActionLabel, type McpActions, mcpPageMenu, mcpServerMenu, openMcpFile } from "./mcpMenus.tsx";

/*
 * Settings › MCP servers: the servers of Claude Code, Codex and Gemini CLI, one row a server, read from their
 * own files each time the page opens or the window comes back (Bart, 2026-12-26). Adding, changing and removing
 * writes those files; the app has no list of its own. Nothing is started to look: Check connections does that.
 */

const TONE: Record<McpSays["tone"], { dot: "idle" | "done" | "needs-input" | "failed"; color: string }> = {
  plain: { dot: "idle", color: "fg.subtle" },
  good: { dot: "done", color: "fg.muted" },
  warn: { dot: "needs-input", color: "diff.changed.fg" },
  bad: { dot: "failed", color: "diff.removed.fg" },
};
const KIND: Record<McpDef["type"], string> = { http: "Web address", sse: "Web address", command: "Command" };

type View = { kind: "add" } | { kind: "edit"; name: string; place: McpPlace };

const projectName = (root: string) => root.split(/[\\/]/).filter(Boolean).at(-1) ?? "this project";
const keyOf = (s: Pick<McpServer, "name" | "place">) => `${s.place} ${s.name}`;

export function McpSettings() {
  const root = useExplorer((s) => s.snapshot?.rootDir) ?? "";
  const list = useMcp((s) => (s.root === root ? s.list : undefined));
  const error = useMcp((s) => s.error);
  const checked = useMcp((s) => s.checked);
  const checking = useMcp((s) => s.checking);
  const [view, setView] = useState<View>();
  const [removing, setRemoving] = useState<string>();
  const [problem, setProblem] = useState<string[]>();
  const [said, setSaid] = useState<string>();
  const page = useRef<HTMLDivElement>(null);
  const load = () => void useMcp.getState().load(root);
  useEffect(() => {
    const read = () => void useMcp.getState().load(root);
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [root]);
  const project = projectName(root);
  const check = () => void useMcp.getState().check().then(() => setSaid("Checked the connections"));
  const save = async (name: string, changes: McpChange[], done: string) => {
    const errors = await useMcp.getState().save(name, changes);
    setProblem(errors.length ? errors : undefined);
    if (!errors.length) setSaid(done);
    return errors;
  };
  /** Back from the form or a question: the keyboard goes to the row it was about, or to Add. */
  const back = (key?: string) => {
    setView(undefined);
    setRemoving(undefined);
    setTimeout(() => (page.current?.querySelector<HTMLElement>(key ? `[data-mcp-row="${CSS.escape(key)}"]` : "[data-mcp-add]") ?? page.current?.querySelector<HTMLElement>("[data-mcp-add]"))?.focus());
  };

  const editing = view?.kind === "edit" ? list?.servers.find((s) => s.name === view.name && s.place === view.place) : undefined;
  if (list && view?.kind === "add") return <AddServer list={list} project={root ? project : undefined} onBack={() => back()} onSaved={(name, place) => (setProblem(undefined), setSaid(`Added ${name}`), back(keyOf({ name, place })))} />;
  if (list && editing) return <EditServer key={keyOf(editing)} server={editing} project={root ? project : undefined} onBack={() => back(keyOf(editing))} onSaved={(place) => (setProblem(undefined), setSaid(`Saved ${editing.name}`), back(keyOf({ name: editing.name, place })))} />;

  const broken = list?.assistants.flatMap((a) => (a.broken ?? []).map((b) => ({ ...b, who: a.assistant }))) ?? [];
  const places: McpPlace[] = ["user", "project", "local"];
  return (
    <Box ref={page} px="5" pb="4" data-mcp-page="" onContextMenu={(e) => openMenu(e, mcpPageMenu({ add: () => setView({ kind: "add" }), check, reload: load, checking }))}>
      <Flex align="center" gap="2" my="2">
        <Button data-mcp-add="" size="xs" colorPalette="accent" disabled={!list} onClick={() => setView({ kind: "add" })}>
          <IconPlus size={12} /> Add server
        </Button>
        <Button size="xs" variant="outline" disabled={!list || checking} title="Starts the servers to see whether each assistant can use them" onClick={check}>
          {checking ? <Spinner size="xs" /> : <IconRescan size={12} />} {checking ? "Checking…" : "Check connections"}
        </Button>
        <Text role="status" flex="1" minW="0" textAlign="right" fontSize={textPx(11.5)} color="fg.subtle" truncate>
          {said}
        </Text>
      </Flex>
      {error && (
        <Box my="2">
          <Alert status="error" title={`Couldn't read the MCP servers: ${error}`}>
            <Button size="2xs" variant="outline" mt="1" onClick={load}>
              Try again
            </Button>
          </Alert>
        </Box>
      )}
      {problem && (
        <Box my="2">
          <Alert status="error" title={problem.length === 1 ? problem[0] : "Some assistants weren't changed"}>
            {problem.length > 1 && problem.map((p) => <Text key={p}>{p}</Text>)}
          </Alert>
        </Box>
      )}
      {broken.map((b) => (
        <Box key={b.file} my="2" data-menu="" tabIndex={0} data-mcp-broken={b.who} onContextMenu={(e) => openMenu(e, () => brokenMenu(b, b.who, load), b.shown)}>
          <Alert status="error" title={`${b.shown} can't be read${b.line ? `: line ${b.line}` : ""}`}>
            <Text mb="1">
              {b.message}. {nameOf(b.who)}'s servers in it aren't listed, and nothing is written to it until it's fixed.
            </Text>
            <Button size="2xs" variant="outline" onClick={() => openMcpFile(b.file, b.shown)}>
              {fileActionLabel(b.shown)}
            </Button>
          </Alert>
        </Box>
      ))}
      {checked?.errors.map((e) => (
        <Text key={e.assistant} my="1" fontSize={textPx(11.5)} color="diff.removed.fg">
          {nameOf(e.assistant)} couldn't be asked: {e.message}
        </Text>
      ))}
      {!list && !error && (
        <Flex align="center" gap="2" color="fg.subtle" fontSize={textPx(12)}>
          <Spinner size="xs" /> Reading the assistants' files…
        </Flex>
      )}
      {list && !list.servers.length && !broken.length && <EmptyState icon={<IconServer />} title="No MCP servers yet" description="An MCP server gives your assistants more tools: your issues, a database, a browser. Add one here, or in an assistant: both show up." />}
      {list &&
        places.map((place) => {
          const rows = list.servers.filter((s) => s.place === place);
          if (!rows.length) return null;
          const label = placeLabel(place, project);
          return (
            <Box key={place} mt="3">
              <Text as="h3" fontSize={textPx(12)} fontWeight="semibold" color="fg.muted" mb="1.5">
                {label}
              </Text>
              <Box role="list" aria-label={label} borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg">
                {rows.map((s, i) => (
                  <ServerRow
                    key={s.name}
                    server={s}
                    list={list}
                    first={!i}
                    removing={removing === keyOf(s)}
                    actions={{
                      edit: () => setView({ kind: "edit", name: s.name, place }),
                      remove: () => setRemoving(keyOf(s)),
                      add: (e) => void save(s.name, [{ assistant: e, place, def: s.entries.find((x) => x.def && !x.above)!.def!, add: true }], `Added ${s.name} to ${nameOf(e)}`),
                      use: (use) =>
                        void useMcp
                          .getState()
                          .use(s.name, use)
                          .then((e) => (setProblem(e ? [e] : undefined), !e && setSaid(use ? `Claude uses ${s.name} from its next message` : `Claude doesn't use ${s.name}`))),
                      check,
                      checking,
                    }}
                    onRemoved={(who) => void save(s.name, who.map((assistant) => ({ assistant, place })), `Removed ${s.name}`).then(() => back())}
                    onCancel={() => back(keyOf(s))}
                  />
                ))}
              </Box>
            </Box>
          );
        })}
      {!!checked?.elsewhere.length && (
        <Box mt="3">
          <Text as="h3" fontSize={textPx(12)} fontWeight="semibold" color="fg.muted" mb="1.5">
            From your account or a plugin, changed there
          </Text>
          <Box role="list" aria-label="From your account or a plugin" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg">
            {checked.elsewhere.map((s, i) => (
              <Box key={s.name} role="listitem" aria-label={s.name} tabIndex={0} data-menu="" px="3.5" py="2" borderTopWidth={i ? "1px" : 0} borderColor="border.muted" onContextMenu={(e) => openMenu(e, () => elsewhereMenu(s.name, s.address, check), s.name)}>
                <Flex align="center" gap="2">
                  <Text fontWeight="semibold">{s.name}</Text>
                  <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(11)} color="fg.muted" title={s.address}>
                    {s.address}
                  </Text>
                  <State who={s.assistant} says={{ text: ELSEWHERE[s.state], tone: s.state === "connected" ? "good" : s.state === "failed" ? "bad" : s.state === "sign-in" ? "warn" : "plain" }} />
                </Flex>
              </Box>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}
const ELSEWHERE: Record<McpState, string> = { connected: "Connected", "sign-in": "Sign in needed", failed: "Can't connect", off: "Off", waiting: "Not checked", unchecked: "Not checked" };

function State({ who, says }: { who: AgentEngine; says: McpSays }) {
  const t = TONE[says.tone];
  return (
    <Flex align="center" gap="1.5" h="24px" px="2" borderWidth="1px" borderColor="border" rounded="l2" fontSize={textPx(12)} flexShrink={0} title={says.message} data-mcp-state={who}>
      <StateDot state={t.dot} size={6} />
      <Text>{nameOf(who)}</Text>
      {says.text && <Text color={t.color}>{says.text}</Text>}
    </Flex>
  );
}

function ServerRow({ server: s, list, first, removing, actions, onRemoved, onCancel }: { server: McpServer; list: McpList; first: boolean; removing: boolean; actions: Omit<McpActions, "signIn" | "sign" | "canAdd">; onRemoved: (who: AgentEngine[]) => void; onCancel: () => void }) {
  const checked = useMcp((x) => x.checked);
  const def = s.entries.find((e) => e.def)?.def;
  const all = s.entries.map((e) => ({ e, says: entrySays(s.name, e, list.assistants.find((a) => a.assistant === e.assistant), checked) }));
  const signIn = all.filter((x) => x.says.sign && signInCommand(x.e.assistant, s.name)).map((x) => x.e.assistant);
  // the sign-in is the assistant's own, in the Terminal: no password or token comes through the app
  const sign = (e: AgentEngine) => {
    useExplorer.getState().setSettingsOpen(false);
    void runInTerminal(signInCommand(e, s.name)!);
  };
  const more = canAdd(s, list);
  const editable = s.entries.some((e) => e.def && !e.above);
  const removable = s.entries.some((e) => !e.above);
  const asks = s.entries.find((e) => e.use === "ask");
  const wrong = all.filter((x) => x.says.message && x.says.tone !== "good" && x.says.tone !== "plain");
  const what = whatIs(def) || s.entries.find((e) => e.why)?.why || "";
  if (removing) return <RemoveServer server={s} first={first} onRemove={onRemoved} onCancel={onCancel} />;
  return (
    <Box role="listitem" aria-label={s.name} tabIndex={0} data-menu="" data-mcp-row={keyOf(s)} px="3.5" py="2.5" borderTopWidth={first ? 0 : "1px"} borderColor="border.muted" onContextMenu={(e) => openMenu(e, () => mcpServerMenu(s, { ...actions, signIn, sign, canAdd: more }), s.name)}>
      <Flex align="center" gap="2">
        <Text fontWeight="semibold" flexShrink={0} maxW="50%" truncate title={s.name}>
          {s.name}
        </Text>
        {def && <TagChip color="fg.muted">{KIND[def.type]}</TagChip>}
        <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(11)} color="fg.muted" title={what}>
          {what}
        </Text>
        {editable && <ActionIconButton label={`Edit ${s.name}`} icon={<IconEdit />} size="2xs" color="fg.subtle" onClick={actions.edit} />}
        {removable && <ActionIconButton label={`Remove ${s.name}`} icon={<IconTrash />} size="2xs" color="fg.subtle" onClick={actions.remove} />}
      </Flex>
      <Flex align="center" gap="2" mt="1.5" wrap="wrap">
        {all.map(({ e, says }) => (
          <Flex key={e.assistant} align="center" gap="1">
            <State who={e.assistant} says={says} />
            {signIn.includes(e.assistant) && (
              <Button size="2xs" variant="ghost" color="accent.fg" onClick={() => sign(e.assistant)}>
                Sign in
              </Button>
            )}
          </Flex>
        ))}
        {more.map((e) => (
          <Button key={e} size="2xs" variant="ghost" color="fg.muted" onClick={() => actions.add(e)}>
            <IconPlus size={11} /> Add to {nameOf(e)}
          </Button>
        ))}
      </Flex>
      {wrong.map(({ e, says }) => (
        <Text key={e.assistant} mt="1.5" fontSize={textPx(11.5)} color={TONE[says.tone].color} wordBreak="break-word">
          {all.length > 1 && says.tone === "bad" ? `${nameOf(e.assistant)}: ` : ""}
          {says.message}
        </Text>
      ))}
      {asks && (
        <Flex align="center" gap="2" mt="1.5">
          <Text flex="1" minW="0" fontSize={textPx(12)} color="fg.muted">
            Came with the repository in {asks.shown}.{def?.type === "command" ? " It runs a command on your computer." : ""} Claude starts without it until you answer.
          </Text>
          <Button size="2xs" variant="outline" onClick={() => actions.use(false)}>
            Don't use it
          </Button>
          <Button size="2xs" colorPalette="accent" onClick={() => actions.use(true)}>
            Use it
          </Button>
        </Flex>
      )}
      {s.entries.some((e) => e.above) && (
        <Text mt="1.5" fontSize={textPx(11.5)} color="fg.subtle">
          From {s.entries.find((e) => e.above)!.shown}, above this project: change it there.
        </Text>
      )}
    </Box>
  );
}

function RemoveServer({ server: s, first, onRemove, onCancel }: { server: McpServer; first: boolean; onRemove: (who: AgentEngine[]) => void; onCancel: () => void }) {
  const own = s.entries.filter((e) => !e.above);
  const [who, setWho] = useState<AgentEngine[]>(() => own.map((e) => e.assistant));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <Box ref={box} tabIndex={-1} role="group" aria-label={`Remove ${s.name}`} px="3.5" py="2.5" bg="bg.subtle" borderTopWidth={first ? 0 : "1px"} borderColor="border.muted" outline="none">
      <Text fontWeight="semibold" mb="1.5">
        Remove {s.name} from
      </Text>
      <WhoList rows={own.map((e) => ({ who: e.assistant, file: e.shown }))} who={who} onChange={setWho} />
      <Flex align="center" gap="2" mt="2">
        <Text flex="1" minW="0" fontSize={textPx(11.5)} color="fg.muted">
          It goes from {who.length === 1 ? "this file" : "these files"}, so it's gone outside Pervidere too.
        </Text>
        <Button size="xs" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" colorPalette="red" disabled={!who.length} onClick={() => onRemove(who)}>
          {own.length > 1 ? `Remove from ${who.length}` : "Remove"}
        </Button>
      </Flex>
    </Box>
  );
}

/** The assistants, each with its file, ticked or not. */
function WhoList({ rows, who, onChange }: { rows: { who: AgentEngine; file: string; no?: string }[]; who: AgentEngine[]; onChange: (who: AgentEngine[]) => void }) {
  return (
    <Box borderWidth="1px" borderColor="border" rounded="l2">
      {rows.map((r, i) => (
        <Flex key={r.who} align="center" gap="3" px="3" minH="34px" borderTopWidth={i ? "1px" : 0} borderColor="border.muted">
          <Box w="96px" flexShrink={0}>
            <Checkbox size="sm" checked={!r.no && who.includes(r.who)} disabled={!!r.no} onCheckedChange={(on) => onChange(on ? ENGINES.filter((e) => e === r.who || who.includes(e)) : who.filter((e) => e !== r.who))}>
              {nameOf(r.who)}
            </Checkbox>
          </Box>
          <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(11)} color="fg.muted" title={r.file}>
            {r.file}
          </Text>
          {r.no && (
            <Text fontSize={textPx(11.5)} color="fg.subtle">
              {r.no}
            </Text>
          )}
        </Flex>
      ))}
    </Box>
  );
}

function Labelled({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  const id = useId();
  return (
    <Box role="group" aria-labelledby={id}>
      <Text id={id} fontSize={textPx(12)} fontWeight="medium" color="fg.muted" mb="1">
        {label}
      </Text>
      {children}
      {hint && (
        <Text mt="1" fontSize={textPx(11)} color="fg.subtle">
          {hint}
        </Text>
      )}
    </Box>
  );
}

/** What the server is: an address with its headers, or a command with its variables. */
function DefFields({ fields: f, onChange, kinds, focus }: { fields: McpFields; onChange: (f: McpFields) => void; kinds: boolean; focus?: boolean }) {
  const set = (patch: Partial<McpFields>) => onChange({ ...f, ...patch });
  const command = f.type === "command";
  const one = command ? "variable" : "header";
  return (
    <>
      {kinds && (
        <Labelled label="Runs">
          <Flex>
            <SegmentedControl label="Runs" value={command ? "command" : "http"} onValueChange={(v) => set({ type: v as McpDef["type"], pairs: [] })} options={[{ value: "http", label: "At a web address" }, { value: "command", label: "As a command on this computer" }]} />
          </Flex>
        </Labelled>
      )}
      {command ? (
        <FormField label="Command" hint="With its arguments, as you'd write it in a terminal.">
          <Input size="sm" fontFamily="mono" autoFocus={focus} spellCheck={false} placeholder="npx -y @upstash/context7-mcp" value={f.line} onChange={(e) => set({ line: e.target.value })} />
        </FormField>
      ) : (
        <FormField label="Address">
          <Input size="sm" fontFamily="mono" autoFocus={focus} spellCheck={false} placeholder="https://mcp.example.com/mcp" value={f.url} onChange={(e) => set({ url: e.target.value })} />
        </FormField>
      )}
      <Labelled label={command ? "Variables" : "Headers"} hint="$NAME reads a variable of your computer, so the secret itself stays out of the file.">
        {f.pairs.map((p, i) => {
          const put = (patch: Partial<typeof p>) => set({ pairs: f.pairs.map((x, n) => (n === i ? { ...x, ...patch } : x)) });
          return (
            // (rows have no identity of their own but their place)
            <Flex key={i} gap="2" mb="1.5" align="center">
              <Input size="sm" w="190px" flexShrink={0} fontFamily="mono" spellCheck={false} aria-label={`Name of ${one} ${i + 1}`} placeholder={command ? "API_KEY" : "Authorization"} value={p.k} onChange={(e) => put({ k: e.target.value })} />
              <Input size="sm" flex="1" fontFamily="mono" spellCheck={false} autoComplete="off" aria-label={`Value of ${one} ${i + 1}`} placeholder={command ? "$API_KEY" : "Bearer $API_KEY"} value={p.v} title={p.v === "\u2022".repeat(8) ? "Kept in the file. Type to replace it" : undefined} onFocus={(e) => e.target.select()} onChange={(e) => put({ v: typedOver(e.target.value) })} />
              <ActionIconButton label={`Remove ${one} ${i + 1}`} icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => set({ pairs: f.pairs.filter((_, n) => n !== i) })} />
            </Flex>
          );
        })}
        <Button size="2xs" variant="ghost" color="accent.fg" onClick={() => set({ pairs: [...f.pairs, { k: "", v: "" }] })}>
          <IconPlus size={11} /> Add a {one}
        </Button>
      </Labelled>
    </>
  );
}

function FormHead({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <Flex align="center" gap="2">
      <ActionIconButton label="Back to the list" icon={<IconBack />} size="2xs" color="fg.subtle" onClick={onBack} />
      <Text as="h3" fontWeight="semibold" fontSize={textPx(14)}>
        {title}
      </Text>
    </Flex>
  );
}

function FormEnd({ error, note, saving, label, disabled, onBack }: { error?: string; note?: string; saving: boolean; label: string; disabled?: boolean; onBack: () => void }) {
  // stays in sight while the fields scroll
  return (
    <Box position="sticky" bottom="-3" zIndex="1" bg="bg.panel" mx="-5" px="5" pt="3" pb="4" mb="-4" borderTopWidth="1px" borderColor="border.muted">
      {error && (
        <Text role="alert" mb="2" fontSize={textPx(12)} color="diff.removed.fg" whiteSpace="pre-line">
          {error}
        </Text>
      )}
      <Flex align="center" gap="2" justify="flex-end">
        {note && (
          <Text flex="1" minW="0" fontSize={textPx(11.5)} color="fg.subtle">
            {note}
          </Text>
        )}
        <Button size="sm" variant="outline" type="button" onClick={onBack}>
          Cancel
        </Button>
        <Button size="sm" colorPalette="accent" type="submit" loading={saving} disabled={disabled || saving}>
          {label}
        </Button>
      </Flex>
    </Box>
  );
}

function AddServer({ list, project, onBack, onSaved }: { list: McpList; project: string | undefined; onBack: () => void; onSaved: (name: string, place: McpPlace) => void }) {
  const [name, setName] = useState("");
  const [fields, setFields] = useState<McpFields>(() => fieldsOf());
  const [place, setPlace] = useState<McpPlace>("user");
  const rows = ENGINES.map((who) => {
    const a = list.assistants.find((x) => x.assistant === who)!;
    return { who, file: place === "user" ? a.files.user : a.files.project, no: !a.installed ? `${TOOL_NAME[who]} isn't installed` : a.broken?.some((b) => b.place === place) ? "The file can't be read" : undefined };
  });
  const [who, setWho] = useState<AgentEngine[]>(() => rows.filter((r) => !r.no).map((r) => r.who));
  const picked = who.filter((e) => !rows.find((r) => r.who === e)?.no);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const def = defOf(fields);
    if (!name.trim()) return setError("Give the server a name");
    if (typeof def === "string") return setError(def);
    setSaving(true);
    const errors = await useMcp.getState().save(name.trim(), picked.map((assistant) => ({ assistant, place, def, add: true })));
    setSaving(false);
    if (!errors.length) return onSaved(name.trim(), place);
    // the ones that took it are in the list: only the rest are tried again
    const left = picked.filter((e) => errors.some((x) => x.startsWith(`${nameOf(e)}: `)));
    if (left.length) setWho(left);
    const done = left.length ? picked.filter((e) => !left.includes(e)) : [];
    setError([...(done.length ? [`Added to ${done.map(nameOf).join(" and ")}.`] : []), ...errors].join("\n"));
  };
  return (
    <Flex as="form" direction="column" gap="3.5" px="5" pt="2" pb="4" aria-label="Add server" onSubmit={(e) => (e.preventDefault(), void save())}>
      <FormHead title="Add server" onBack={onBack} />
      <FormField label="Name" hint="Letters, digits, - and _. The assistants show its tools under it.">
        <Input size="sm" fontFamily="mono" autoFocus spellCheck={false} placeholder="linear" value={name} onChange={(e) => setName(e.target.value)} />
      </FormField>
      <DefFields fields={fields} onChange={setFields} kinds />
      {project && <PlacePick place={place} project={project} onChange={setPlace} />}
      <Labelled label="Add to" hint="Each file gets this server in its own format. Everything else in it stays as it is.">
        <WhoList rows={rows} who={who} onChange={setWho} />
      </Labelled>
      <FormEnd error={error} saving={saving} disabled={!picked.length} label={picked.length === 1 ? `Add to ${nameOf(picked[0]!)}` : `Add to ${picked.length || "the"} assistants`} onBack={onBack} />
    </Flex>
  );
}

function PlacePick({ place, project, local, onChange }: { place: McpPlace; project: string; local?: boolean; onChange: (p: McpPlace) => void }) {
  return (
    <Labelled label="Use in" hint={place === "project" ? "In the project's folder: anyone with the repository gets it." : undefined}>
      <Flex>
        <SegmentedControl label="Use in" value={place} onValueChange={(v) => onChange(v as McpPlace)} options={(["user", "project", ...(local ? ["local"] : [])] as McpPlace[]).map((p) => ({ value: p, label: placeLabel(p, project) }))} />
      </Flex>
    </Labelled>
  );
}

function EditServer({ server: s, project, onBack, onSaved }: { server: McpServer; project: string | undefined; onBack: () => void; onSaved: (place: McpPlace) => void }) {
  // as it was when the form opened: a new reading meanwhile doesn't change what's typed
  const [groups, setGroups] = useState<{ entries: McpEntry[]; fields: McpFields; from?: AgentEngine }[]>(() => sameEntries(s.entries).map((entries) => ({ entries, fields: fieldsOf(entries[0]!.def) })));
  const [place, setPlace] = useState(s.place);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const first = groups[0]!;
  const names = (es: McpEntry[]) => es.map((e) => nameOf(e.assistant)).join(" and ");
  const save = async () => {
    const out: { entries: McpEntry[]; def: McpDef; from?: AgentEngine }[] = [];
    for (const g of groups) {
      const def = defOf(g.fields);
      if (typeof def === "string") return setError(groups.length > 1 ? `${names(g.entries)}: ${def}` : def);
      out.push({ entries: g.entries, def, ...(g.from ? { from: g.from } : {}) });
    }
    const changes = editChanges(out, s.place, place);
    if (!changes.length) return onBack();
    setSaving(true);
    const errors = await useMcp.getState().save(s.name, changes);
    setSaving(false);
    if (errors.length) setError(errors.join("\n"));
    else onSaved(place);
  };
  const files = (g: { entries: McpEntry[] }) => g.entries.map((e) => e.shown).join(" · ");
  const extras = (g: { entries: McpEntry[] }) => g.entries.filter((e) => e.extra.length);
  const kept = (g: { entries: McpEntry[] }) =>
    extras(g).map((e) => (
      <Flex key={e.assistant} align="center" gap="2" fontSize={textPx(11.5)} color="fg.muted">
        <Text flex="1" minW="0">
          Also in {e.shown}, kept as it is: {e.extra.join(", ")}
        </Text>
        <Button size="2xs" variant="ghost" color="accent.fg" type="button" onClick={() => openMcpFile(e.file, e.shown)}>
          {fileActionLabel(e.shown)}
        </Button>
      </Flex>
    ));
  return (
    <Flex as="form" direction="column" gap="3.5" px="5" pt="2" pb="4" aria-label={`Edit ${s.name}`} onSubmit={(e) => (e.preventDefault(), void save())}>
      <FormHead title={`Edit ${s.name}`} onBack={onBack} />
      {groups.length > 1 && (
        <Alert status="warning" title={`${names(groups[1]!.entries)} ${groups[1]!.entries.length > 1 ? "have" : "has"} a different ${groups[1]!.entries[0]!.differs?.join(", ") ?? "setting"}`}>
          <Text mb="1.5">Keep it as it is, or give all of them the same.</Text>
          <Button size="2xs" variant="outline" type="button" onClick={() => setGroups([{ entries: groups.flatMap((g) => g.entries), fields: first.fields, from: first.entries[0]!.assistant }])}>
            Use {nameOf(first.entries[0]!.assistant)}'s for all
          </Button>
        </Alert>
      )}
      {groups.map((g, i) => {
        const fields = <DefFields fields={g.fields} kinds={groups.length === 1} focus={!i} onChange={(f) => setGroups(groups.map((x, n) => (n === i ? { ...x, fields: f } : x)))} />;
        if (groups.length === 1)
          return (
            <Flex key="all" direction="column" gap="3.5">
              {fields}
              {kept(g)}
            </Flex>
          );
        return (
          <Flex key={g.entries[0]!.assistant} direction="column" gap="3" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg" p="3.5" role="group" aria-label={names(g.entries)}>
            <Flex align="center" gap="3">
              <Text fontWeight="semibold" flexShrink={0}>
                {names(g.entries)}
              </Text>
              <Text flex="1" minW="0" truncate textAlign="right" fontFamily="mono" fontSize={textPx(11)} color="fg.muted" title={files(g)}>
                {files(g)}
              </Text>
            </Flex>
            {fields}
            {kept(g)}
          </Flex>
        );
      })}
      {project && <PlacePick place={place} project={project} local={s.place === "local"} onChange={setPlace} />}
      <FormEnd error={error} saving={saving} label="Save" note={groups.length === 1 ? `Written to ${files(first)}` : "Only the assistants you change are written."} onBack={onBack} />
    </Flex>
  );
}
