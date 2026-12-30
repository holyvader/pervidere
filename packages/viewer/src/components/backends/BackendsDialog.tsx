import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ActionIconButton, Alert, Box, Button, EmptyState, Flex, FormField, Input, Modal, Spinner, TagChip, Text, textPx } from "@pervidere/design-system";
import { IconAgent, IconBack, IconEdit, IconFolderOpen, IconPlus, IconServer, IconTrash } from "@pervidere/design-system/icons";
import type { Backend, BackendElsewhere, BackendFolderInfo } from "@pervidere/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { REST, startOf, startsOf } from "../../graph/backendMatch.ts";
import { connectorIssues, requestsWord } from "../../graph/connectorWork.ts";
import { connectorKey, ISSUE_WORDS } from "../../graph/connectors.ts";
import { connectorsIn, movedIn, useConnectors } from "../../lib/connectors.ts";
import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { connectRequests, useConnectOffer } from "../../lib/connectorsDraft.ts";
import { fetchSource } from "../../lib/api.ts";
import { type BackendCode, checkFolder, cloneBackend, closeBackends, filledFrom, folderInfo, folderOf, loadBackends, openBackendCode, pickedFolder, readBackend, readDirOf, repoIdOf, saveBackends, setFolder, someToPick, useBackends } from "../../lib/backends.ts";
import { folderNameOf } from "../../lib/cloneRepo.ts";
import { type CodeHooks, codeExtensions, offsetOf } from "../../lib/codeMirror.ts";
import { editorLanguage } from "../../lib/editorThemes.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { askOnce } from "../../lib/workspaceTrust.ts";
import { useExplorer } from "../../store.ts";
import { FolderChooser } from "../clone/CloneDialog.tsx";
import { answersWord, backendCodeEntries, backendEntries, crumbEntries, dialogEntries, elsewhereEntries, issueEntries, openAsProject, openWork, removeConnector, stillRight } from "./backendMenus.tsx";
import { useConnectorsOf } from "./useAnswer.ts";
import "../views/codeView.css";

/*
 * The Backends dialog: the repositories that answer this project's requests. What's said here is kept in the
 * project (`.pervidere/backends.json`, in git); where a copy is on this computer only in the app. And the
 * dialog that shows a backend's file, read-only.
 */

export function BackendsHost() {
  const dialog = useBackends((s) => s.dialog);
  const code = useBackends((s) => s.code);
  return (
    <>
      {dialog && <BackendsDialog key={dialog.root} {...dialog} />}
      {code && <CodeDialog code={code} />}
    </>
  );
}

const small = { fontSize: textPx(12), color: "fg.muted" } as const;

interface FormView {
  edit?: string;
  add?: boolean;
  choose?: boolean;
  /** Another project's backend the form starts from. */
  from?: BackendElsewhere;
}

/** `add.answers`: the address of the request asked about; picking a backend, or adding one, answers it. */
function BackendsDialog({ root, edit, choose, add }: { root: string; edit?: string; choose?: boolean; add?: { answers?: string } }) {
  const list = useBackends((s) => s.lists[root]);
  const folders = useBackends((s) => s.folders);
  const asked = add?.answers;
  const start = asked === undefined ? REST : (startOf(asked) ?? REST);
  const [chosen, setView] = useState<FormView | "list" | undefined>(edit ? { edit, choose } : undefined);
  const [removing, setRemoving] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const project = root.split(/[\\/]/).filter(Boolean).at(-1);
  const inBackend = useExplorer((s) => s.snapshot?.rootDir !== root);
  const others = list?.elsewhere ?? [];
  const some = someToPick(list);
  // (asked to add one: the ones there are come first, and with none there's only the form)
  const view = chosen === "list" ? undefined : (chosen ?? (add && list && !some ? { add: true } : undefined));
  const back = () => (setProblem(undefined), setView("list"));
  const editing = view?.edit ? list?.backends.find((b) => b.name === view.edit) : undefined;
  const form = !!list && !list.error && (!!view?.add || !!editing);
  // the requests the code doesn't tell, and no connector does: an assistant can be asked about them
  const snapshot = useExplorer((s) => (s.snapshot?.rootDir === root ? s.snapshot : undefined));
  const index = useExplorer((s) => s.index);
  const connectors = useConnectorsOf(snapshot);
  const untold = useMemo(() => (snapshot && index ? openWork({ snapshot, index }) : []), [snapshot, index, connectors]);
  const engine = useEngine();
  const ai = engine && nameOf(engine);
  // the connectors to look at: gone with their function, out of date, or no longer needed
  const connectorsKept = useConnectors((c) => connectorsIn(c, root));
  const moved = useConnectors((c) => movedIn(c, root));
  const issues = useMemo(() => (snapshot && index ? connectorIssues(snapshot, index, connectorsKept, moved) : []), [snapshot, index, connectorsKept, moved]);
  // what an assistant is doing about them, or has proposed, comes first: also when asked which backend answers one request
  const offer = useConnectOffer();
  const waits = offer && offer.kind !== "connect" ? offer : undefined;
  const connect = () => (closeBackends(), connectRequests(untold));
  const area = (e: MouseEvent) => openMenu(e, dialogEntries(() => setView({ add: true }), () => void loadBackends(root), { n: untold.length, run: connect }), "Backends");
  const save = async (change: (l: Backend[]) => Backend[]) => {
    if (busy) return false;
    setBusy(true);
    const error = await saveBackends(root, change);
    setProblem(error);
    setBusy(false);
    return !error;
  };
  const remove = async (b: Backend) => {
    if (await save((l) => l.filter((x) => x.name !== b.name)) && !b.git) setFolder(root, b, undefined);
    setRemoving(undefined);
  };
  const use = async (b: Backend) => {
    if (await save((l) => l.map((x) => (x.name === b.name && !x.answers.includes(start) ? { ...x, answers: [...x.answers, start] } : x)))) closeBackends();
  };
  const dirElsewhere = (o: BackendElsewhere) => pickedFolder(o.root, o.backend, { folders }) ?? o.dir;
  const take = async (o: BackendElsewhere) => {
    // (something of it has to be said first)
    if (list?.backends.some((b) => b.name === o.backend.name || (start === REST && b.answers.includes(REST)))) return setView({ add: true, from: o });
    const { picks: _theirs, ...rest } = o.backend;
    const next: Backend = { ...rest, answers: [start] };
    const dir = dirElsewhere(o);
    if (!(await save((l) => [...l, next]))) return;
    if (dir) setFolder(root, next, dir);
    if (asked !== undefined) closeBackends();
  };
  const title = form ? (editing ? `Change ${editing.name}` : inBackend ? `Add a backend of ${project}` : "Add a backend") : asked !== undefined ? "Which backend answers this request?" : "Backends";
  const kept = inBackend ? `Kept in ${project}'s repository, in .pervidere/backends.json: commit it there` : undefined;
  return (
    <Modal open onOpenChange={(o) => !o && closeBackends()} title={title} description={form ? kept : asked !== undefined ? asked : `The servers that answer ${project}'s requests. Kept with the project, in .pervidere/backends.json`} size="lg" onContextMenu={form ? undefined : area}>
      {!list && (
        <Flex align="center" gap="2" {...small}>
          <Spinner size="xs" /> Reading the project's file…
        </Flex>
      )}
      {list?.error && (
        <Alert status="error" title=".pervidere/backends.json can't be read">
          {list.error}. Nothing is written to it until it's fixed.{" "}
          <Button size="2xs" variant="outline" mt="1" onClick={() => void loadBackends(root)}>
            Read it again
          </Button>
        </Alert>
      )}
      {form && <BackendForm key={editing?.name ?? ""} root={root} backend={editing} from={view?.from} fromDir={view?.from && dirElsewhere(view.from)} start={start} choose={view?.choose} onBack={back} backLabel={some ? "All backends" : undefined} onDone={() => (asked !== undefined && !editing ? closeBackends() : back())} />}
      {list && !list.error && !form && (
        <Box data-backends="">
          {problem && (
            <Box mb="2">
              <Alert status="error" title={problem} />
            </Box>
          )}
          {!list.backends.length && !others.length && <EmptyState icon={<IconServer />} title="No backends yet" description="Choose the folder of the server that answers this project's requests, and a request in the Call tree goes on into it: its endpoint, functions, tables and fields." />}
          {!!list.backends.length && (
            <Box role="list" aria-label="Backends" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg">
              {list.backends.map((b, i) => (
                <BackendLine key={b.name} root={root} b={b} first={!i} removing={removing === b.name} onUse={asked !== undefined ? () => void use(b) : undefined} onEdit={(pick) => setView({ edit: b.name, choose: pick })} onRemoving={(on) => setRemoving(on ? b.name : undefined)} onRemove={() => void remove(b)} />
              ))}
            </Box>
          )}
          {!!others.length && (
            <Box mt={list.backends.length ? "4" : "0"}>
              <Text {...small} fontWeight="medium" mb="1.5">
                From your other projects
              </Text>
              <Box role="list" aria-label="From your other projects" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg" maxH="260px" overflowY="auto">
                {others.map((o, i) => (
                  <ElsewhereLine key={`${o.root}#${o.backend.name}`} o={o} dir={dirElsewhere(o)} first={!i} label={asked !== undefined ? "Use this one" : "Add"} onTake={() => void take(o)} />
                ))}
              </Box>
            </Box>
          )}
          <Flex mt="3">
            <Button size="xs" variant={asked !== undefined && some ? "outline" : "solid"} colorPalette={asked !== undefined && some ? undefined : "accent"} onClick={() => setView({ add: true })}>
              <IconPlus size={12} /> {asked !== undefined && some ? "Add another backend" : "Add a backend"}
            </Button>
          </Flex>
          {!!issues.length && asked === undefined && snapshot && (
            <Box mt="4" pt="3" borderTopWidth="1px" borderColor="border.muted">
              <Text {...small} fontWeight="medium" mb="1.5">
                Connectors to look at, {issues.length} of {connectorsKept.length}
              </Text>
              <Box role="list" aria-label="Connectors to look at" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg" maxH="200px" overflowY="auto">
                {issues.map(({ c, issue }, i) => (
                  <Flex key={connectorKey(c)} role="listitem" aria-label={`${c.request.method} ${c.request.path}`} tabIndex={0} data-menu="" data-connector-issue={issue} align="center" gap="2" px="3.5" py="1.5" borderTopWidth={i ? "1px" : 0} borderColor="border.muted" onContextMenu={(e) => openMenu(e, issueEntries({ root, snapshot }, c, issue), c.from.name)}>
                    <Text fontFamily="mono" fontSize={textPx(12)} flexShrink={0}>
                      {c.request.method} {c.request.path}
                    </Text>
                    <Text flex="1" minW="0" truncate {...small} title={`${c.from.file} ${c.from.name}`}>
                      from {c.from.name}: {ISSUE_WORDS[issue]}
                    </Text>
                    {issue === "outdated" && (
                      <Button size="2xs" variant="outline" onClick={() => void stillRight({ root, snapshot }, c)}>
                        Still right
                      </Button>
                    )}
                    <Button size="2xs" variant="outline" onClick={() => void removeConnector({ root, snapshot }, c)}>
                      Remove
                    </Button>
                  </Flex>
                ))}
              </Box>
            </Box>
          )}
          {waits && (
            <Flex mt="4" pt="3" borderTopWidth="1px" borderColor="border.muted" align="center" gap="3" data-connect-offer={waits.kind}>
              <Text flex="1" {...small}>
                {waits.kind === "review" ? `${waits.n === 1 ? "A proposal" : `${waits.n} proposals`} for requests the code doesn't tell ${waits.n === 1 ? "waits" : "wait"} for your review. Nothing is kept until you accept it.` : `${ai || "An assistant"} is reading the code to say what ${requestsWord(waits.n)} ${waits.n === 1 ? "is" : "are"}.`}
              </Text>
              <Button size="xs" variant="outline" onClick={connect}>
                <IconAgent size={12} /> {waits.kind === "review" ? `Review ${waits.n === 1 ? "1 proposal" : `${waits.n} proposals`}…` : "Show…"}
              </Button>
            </Flex>
          )}
          {!waits && !!untold.length && asked === undefined && (
            <Flex mt="4" pt="3" borderTopWidth="1px" borderColor="border.muted" align="center" gap="3" data-connect-offer={untold.length}>
              <Text flex="1" {...small}>
                The code doesn't tell what {requestsWord(untold.length)} of this project {untold.length === 1 ? "is" : "are"}: {untold.length === 1 ? "it ends" : "they end"} in a shared client. {ai || "An assistant"} can read the code and say, for you to review.
              </Text>
              <Button size="xs" variant="outline" onClick={connect} disabled={!ai}>
                <IconAgent size={12} /> Connect {requestsWord(untold.length)}…
              </Button>
            </Flex>
          )}
        </Box>
      )}
    </Modal>
  );
}

/** A backend another project has: one click adds it here. */
function ElsewhereLine({ o, dir, first, label, onTake }: { o: BackendElsewhere; dir?: string; first: boolean; label: string; onTake: () => void }) {
  const { name, git, folder } = o.backend;
  const where = dir ? (folder ? readDirOf(dir, o.backend) : dir) : git ? repoIdOf(git) : undefined;
  return (
    <Flex role="listitem" aria-label={name} tabIndex={0} data-menu="" data-backend-elsewhere={name} align="center" gap="2" px="3.5" py="2" borderTopWidth={first ? 0 : "1px"} borderColor="border.muted" onContextMenu={(e) => openMenu(e, elsewhereEntries(o, dir, onTake), name)}>
      <Text fontWeight="semibold" flexShrink={0}>
        {name}
      </Text>
      <Text flex="1" minW="0" truncate {...small} title={[`In ${o.project}`, git && repoIdOf(git), where].filter(Boolean).join("\n")}>
        in {o.project}
        {where ? ` · ${where}` : ""}
      </Text>
      <Button size="2xs" variant="outline" aria-label={`${label}: ${name}`} onClick={onTake}>
        {label}
      </Button>
    </Flex>
  );
}

function BackendLine({ root, b, first, removing, onUse, onEdit, onRemoving, onRemove }: { root: string; b: Backend; first: boolean; removing: boolean; onUse?: () => void; onEdit: (choose?: boolean) => void; onRemoving: (on: boolean) => void; onRemove: () => void }) {
  const dir = useBackends((s) => folderOf(root, b, s));
  const own = useBackends((s) => pickedFolder(root, b, s));
  const [state, setState] = useState<{ dir: string; branch?: string; error?: string }>();
  useEffect(() => {
    if (!dir) return;
    let live = true;
    checkFolder(b, dir).then((r) => live && setState({ dir, branch: r.branch, error: r.error }), (e: Error) => live && setState({ dir, error: e.message }));
    return () => {
      live = false;
    };
  }, [dir, b]);
  const at = state?.dir === dir ? state : undefined;
  const clone = () => cloneBackend(root, b);
  if (removing)
    return (
      <Flex role="listitem" aria-label={b.name} align="center" gap="2" px="3.5" py="2.5" borderTopWidth={first ? 0 : "1px"} borderColor="border.muted" bg="bg.subtle">
        <Text flex="1" minW="0">
          Remove {b.name} from this project, for everyone who works on it? The repository itself stays.
        </Text>
        <Button size="xs" variant="outline" autoFocus onClick={() => onRemoving(false)}>
          Cancel
        </Button>
        <Button size="xs" colorPalette="red" onClick={onRemove}>
          Remove
        </Button>
      </Flex>
    );
  return (
    <Box role="listitem" aria-label={b.name} tabIndex={0} data-menu="" data-backend-row={b.name} px="3.5" py="2.5" borderTopWidth={first ? 0 : "1px"} borderColor="border.muted" onContextMenu={(e) => openMenu(e, backendEntries(b, dir, at?.branch, { edit: () => onEdit(), choose: () => onEdit(true), clone, remove: () => onRemoving(true), ...(own ? { forget: () => setFolder(root, b, undefined) } : {}), ...(onUse ? { use: onUse } : {}) }), b.name)}>
      <Flex align="center" gap="2">
        <Text fontWeight="semibold" flexShrink={0}>
          {b.name}
        </Text>
        {b.answers.map((a) => (
          <TagChip key={a} color="fg.muted">
            {answersWord(a)}
          </TagChip>
        ))}
        <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(11)} color="fg.muted" title={b.git}>
          {[b.git && repoIdOf(b.git), b.folder].filter(Boolean).join(" · ")}
        </Text>
        {onUse && (
          <Button size="2xs" colorPalette="accent" aria-label={`Use this one: ${b.name}`} onClick={onUse}>
            Use this one
          </Button>
        )}
        <ActionIconButton label={`Change ${b.name}`} icon={<IconEdit />} size="2xs" color="fg.subtle" onClick={() => onEdit()} />
        <ActionIconButton label={`Remove ${b.name}`} icon={<IconTrash />} size="2xs" color="fg.subtle" onClick={() => onRemoving(true)} />
      </Flex>
      <Flex align="center" gap="2" mt="1.5" wrap="wrap" {...small}>
        {dir ? (
          <Text minW="0" truncate title={dir} color={at?.error ? "diff.removed.fg" : undefined}>
            {at?.error ? `${dir}: ${at.error}` : `${dir}${at?.branch ? ` · on ${at.branch}` : ""}`}
          </Text>
        ) : (
          <>
            <Text>Not on this computer</Text>
            {b.git && (
              <Button size="2xs" variant="outline" onClick={clone}>
                Clone…
              </Button>
            )}
          </>
        )}
        {(!dir || at?.error) && (
          <Button size="2xs" variant="outline" onClick={() => onEdit(true)}>
            Choose its folder…
          </Button>
        )}
      </Flex>
    </Box>
  );
}

const lines = (t: string) => [...new Set(t.split(/[\n,]/).map((x) => x.trim()).filter(Boolean))];

/** One backend's fields. Its folder is enough: the repository, the name and its place in it are read from there. */
function BackendForm({ root, backend, from, fromDir, start, choose, onBack, backLabel, onDone }: { root: string; backend?: Backend; from?: BackendElsewhere; fromDir?: string; start: string; choose?: boolean; onBack: () => void; backLabel?: string; onDone: () => void }) {
  const open = useExplorer((s) => s.snapshot);
  const read = useBackends((s) => s.repos[root]?.snapshot);
  const snapshot = open?.rootDir === root ? open : read;
  const others = useBackends((s) => s.lists[root]?.backends ?? NONE).filter((b) => b.name !== backend?.name);
  const starts = useMemo(() => (snapshot ? startsOf(snapshot) : []), [snapshot]);
  const was = backend ?? from?.backend;
  // (asked from a request: what its address starts with; empty: every address no other backend takes)
  const [says, setSays] = useState(() => {
    const a = backend?.answers ?? [start];
    return a.length === 1 && a[0] === REST ? "" : a.join(", ");
  });
  const [git, setGit] = useState(was?.git ?? "");
  // (an address typed by hand stays: a folder of another repository is then refused)
  const [typed, setTyped] = useState(!!was?.git);
  const [name, setName] = useState(was?.name ?? "");
  const [named, setNamed] = useState(!!was);
  const [folder, setFolderIn] = useState(was?.folder ?? "");
  const [openapi, setOpenapi] = useState(was?.openapi ?? "");
  const [branch, setBranch] = useState(was?.branch ?? "");
  const known = useBackends((s) => (backend ? folderOf(root, backend, s) : undefined));
  const [dir, setDir] = useState(fromDir);
  // what the picked folder said: its branch, and that it's in no repository others could reach
  const [info, setInfo] = useState<BackendFolderInfo>();
  const [picking, setPicking] = useState(!!choose || (!was && !fromDir));
  const chosen = lines(says);
  const taken = others.find((b) => b.answers.includes(REST));
  const mustSay = !chosen.length && !!taken;
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pick = async (picked: string) => {
    setPicking(false);
    setProblem(undefined);
    setBusy(true);
    try {
      const i = await folderInfo(picked);
      setInfo(i);
      const f = filledFrom(i);
      setDir(f.dir);
      // (changing a backend's folder: what it says stays, and the folder is checked against it)
      if (backend?.git) return;
      if (!typed) setGit(f.git);
      setFolderIn(f.folder);
      if (!named) setName(f.name);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const next: Backend = { ...(was ?? {}), name: name.trim(), answers: chosen.length ? chosen : [REST] };
  if (!backend) delete next.picks;
  for (const [k, v] of [["git", git], ["branch", branch], ["folder", folder], ["openapi", openapi]] as const)
    if (v.trim()) next[k] = v.trim();
    else delete next[k];
  const at = dir ?? known;
  const ready = !!next.name && (!!next.git || !!at) && !mustSay;
  const save = async () => {
    if (!ready || busy) return;
    if (others.some((b) => b.name === next.name)) return setProblem(`Another backend is named ${next.name}`);
    setBusy(true);
    try {
      // the folder first: nothing is saved with one that's another repository
      // (a copy kept under its name, not its repository: it goes along when either changes)
      const use = dir ?? (backend && (!backend.git || !next.git) ? known : undefined);
      let top: string | undefined;
      if (use) {
        const r = await checkFolder(next, use);
        if (!r.ok) return setProblem(r.error);
        top = r.dir ?? use;
      }
      const error = await saveBackends(root, (l) => (backend ? l.map((b) => (b.name === backend.name ? next : b)) : [...l, next]));
      if (error) return setProblem(error);
      if (backend && !backend.git) setFolder(root, backend, undefined);
      if (top) setFolder(root, next, top);
      const copy = top ?? folderOf(root, next);
      if (copy && useBackends.getState().repos[readDirOf(copy, next)]) void readBackend(copy, next, true);
      onDone();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Flex
      direction="column"
      gap="3"
      data-backend-form=""
      onChange={() => problem && setProblem(undefined)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
          e.preventDefault();
          void save();
        }
      }}
    >
      <Box>
        <Text {...small} fontWeight="medium" mb="1">
          Its folder on this computer
        </Text>
        <Flex align="center" gap="2">
          <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(12)} color={at ? undefined : "fg.subtle"} title={at} data-backend-folder="">
            {at ? (folder.trim() ? readDirOf(at, next) : at) : "Not chosen"}
          </Text>
          <Button size="xs" variant="outline" onClick={() => setPicking(!picking)}>
            <IconFolderOpen size={12} /> Choose folder…
          </Button>
        </Flex>
        <Text fontSize={textPx(11)} color="fg.subtle">
          {info && !info.git ? "It has no repository address others could use, so each person on the project chooses the folder on their own computer." : `${info?.branch ? `On ${info.branch}. ` : at ? "" : "This is enough: the rest is read from it. "}The folder is remembered on this computer only.`}
        </Text>
        {picking && (
          <Box mt="2">
            <FolderChooser start={at ?? root.replace(/[\\/][^\\/]+[\\/]?$/, "")} use="Use this folder" onPick={(d) => void pick(d)} onClose={() => setPicking(false)} />
          </Box>
        )}
      </Box>
      <Flex gap="3">
        <Box flex="2" minW="0">
          <FormField label="Repository (optional)" hint="Lets others on the project clone it. No password or token: this goes into git">
            <Input
              size="sm"
              fontFamily="mono"
              value={git}
              onChange={(e) => {
                setGit(e.target.value);
                setTyped(!!e.target.value.trim());
                if (!named && !dir) setName(folderNameOf(e.target.value));
              }}
              placeholder="git@github.com:acme/shop-api.git"
            />
          </FormField>
        </Box>
        <Box flex="1" minW="0">
          <FormField label="Name" hint="Shown beside its requests" required>
            <Input size="sm" value={name} onChange={(e) => (setName(e.target.value), setNamed(true))} placeholder="shop-api" />
          </FormField>
        </Box>
      </Flex>
      <Flex align="center" gap="2" {...small}>
        <Text flex="1" minW="0" data-backend-answers="">
          {mustSay ? `${taken!.name} already takes every other request. Say below which ones go to this backend.` : chosen.length ? `Gets the requests to ${chosen.map(answersWord).join(", ")}` : "Gets every request no other backend takes"}
        </Text>
        <Button size="2xs" variant="ghost" aria-expanded={more || mustSay} disabled={mustSay} onClick={() => setMore(!more)}>
          {more || mustSay ? "Fewer options" : "More options"}
        </Button>
      </Flex>
      {(more || mustSay) && (
        <>
          <FormField label="Only requests to" hint="What their addresses start with, commas between several. Needed only when the project has more than one backend">
            <Input size="sm" fontFamily="mono" value={says} onChange={(e) => (setSays(e.target.value), setMore(true))} placeholder="{API_URL}, https://api.shop.pl, /api" />
          </FormField>
          {!!starts.length && (
            <Flex align="center" gap="1.5" wrap="wrap" {...small}>
              <Text>In this project:</Text>
              {starts.slice(0, 8).map((x) => {
                const on = chosen.includes(x.start);
                return (
                  <Button key={x.start} size="2xs" variant={on ? "solid" : "outline"} colorPalette={on ? "accent" : undefined} fontFamily="mono" aria-pressed={on} onClick={() => (setMore(true), setSays((on ? chosen.filter((c) => c !== x.start) : [...chosen, x.start]).join(", ")))}>
                    {x.start === "/" ? "/ (no server's name)" : x.start}
                  </Button>
                );
              })}
            </Flex>
          )}
          <Flex gap="3">
            <Box flex="1">
              <FormField label="Folder in the repository" hint="Only when the server isn't at its top">
                <Input size="sm" fontFamily="mono" value={folder} onChange={(e) => setFolderIn(e.target.value)} placeholder="apps/api" />
              </FormField>
            </Box>
            <Box flex="1">
              <FormField label="Usual branch" hint="A note for the team: your copy is read as it is">
                <Input size="sm" fontFamily="mono" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" />
              </FormField>
            </Box>
          </Flex>
          <FormField label="OpenAPI file" hint="Only for a server in another language than JavaScript or TypeScript. openapi.json, swagger.yaml and the like are found without it">
            <Input size="sm" fontFamily="mono" value={openapi} onChange={(e) => setOpenapi(e.target.value)} placeholder="docs/openapi.yaml" />
          </FormField>
        </>
      )}
      {problem && <Alert status="error" title={problem} />}
      <Flex gap="2">
        {(backLabel || backend) && (
          <Button size="sm" variant="ghost" onClick={onBack}>
            <IconBack size={14} /> {backLabel ?? "All backends"}
          </Button>
        )}
        <Box flex="1" />
        <Button size="sm" variant="outline" onClick={closeBackends}>
          Cancel
        </Button>
        <Button size="sm" colorPalette="accent" disabled={!ready || busy} onClick={() => void save()}>
          {backend ? "Save" : "Add"}
        </Button>
      </Flex>
    </Flex>
  );
}
const NONE: Backend[] = [];

/** The repositories gone through, each opening its endpoint; the project closes the dialog. */
function Trail({ code, onProject }: { code: BackendCode; onProject: () => void }) {
  const project = useExplorer((s) => s.snapshot?.rootDir)?.split(/[\\/]/).filter(Boolean).at(-1);
  const trail = code.trail ?? [];
  return (
    <span className="pv-backend__trail">
      <button type="button" className="pv-backend__crumb" data-menu="" title="Back to the project" onClick={onProject} onContextMenu={(e) => openMenu(e, crumbEntries(project ?? "the project", onProject), project)}>
        {project}
      </button>
      {trail.map((h, i) => {
        const go = () => h.file && openBackendCode({ root: h.root, name: h.name, ...(h.branch ? { branch: h.branch } : {}), file: h.file, ...(h.line ? { line: h.line } : {}), trail: trail.slice(0, i + 1) });
        return (
          <span key={i}>
            {" › "}
            <button type="button" className="pv-backend__crumb" data-menu="" title={h.file ? `Its endpoint, ${h.file}${h.line ? `:${h.line}` : ""}` : undefined} onClick={go} onContextMenu={(e) => openMenu(e, crumbEntries(h.name, go, h.root), h.name)}>
              {h.name}
            </button>
          </span>
        );
      })}
      {code.branch ? ` · on ${code.branch}` : ""}
    </span>
  );
}

/** No checker, no completion: another repository's file, to read. */
const READ_ONLY: CodeHooks = {
  checker: () => false,
  hover: async () => undefined,
  completions: async () => ({ items: [] }),
  completionDetail: async () => undefined,
  problems: async () => undefined,
  keys: [],
  dom: {},
  changed: () => {},
};

function CodeDialog({ code }: { code: BackendCode }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(undefined);
  // (one dialog for each file of the trail in turn: made anew, it would close itself)
  const [last, setState] = useState<{ of: BackendCode; text?: string; error?: string; truncated?: boolean }>();
  const state = last?.of === code ? last : undefined;
  useEffect(() => {
    let live = true;
    fetchSource(code.root, "worktree", code.file).then(
      (r) => live && setState(r.missing ? { of: code, error: "The file isn't there any more" } : { of: code, text: r.text, truncated: r.truncated }),
      (e: Error) => live && setState({ of: code, error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [code]);
  const text = state?.text;
  useEffect(() => {
    if (text === undefined || !host.current) return;
    const v = new EditorView({ parent: host.current });
    view.current = v;
    const doc = EditorState.create({ doc: text }).doc;
    const line = Math.min(code.line ?? 1, doc.lines);
    v.setState(EditorState.create({ doc, selection: EditorSelection.cursor(offsetOf(doc, line, 0)), extensions: codeExtensions(code.file, true, READ_ONLY) }));
    v.dispatch({ effects: EditorView.scrollIntoView(doc.line(line).from, { y: "start", yMargin: 120 }) });
    v.focus();
    // (once the code is there and has the focus: the question comes over it)
    void askOnce(code.root, "backend");
    return () => {
      view.current = undefined;
      v.destroy();
    };
  }, [text, code]);
  const close = () => useBackends.setState({ code: undefined });
  const selected = () => {
    const s = view.current?.state;
    return s ? s.sliceDoc(s.selection.main.from, s.selection.main.to) : "";
  };
  const menu = (e: MouseEvent | React.MouseEvent) => openMenu(e, backendCodeEntries(selected(), `${code.file}${code.line ? `:${code.line}` : ""}`, code.root, code.name), code.file);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={
        <Flex align="center" gap="3" minW="0" pr="8">
          <Text truncate>{code.file}</Text>
          <TagChip color="fg.muted">Read-only</TagChip>
          <Box flex="1" />
          <Button size="xs" variant="outline" onClick={() => (close(), openAsProject(code.root))}>
            <IconFolderOpen size={12} /> Open {code.name} as a project
          </Button>
        </Flex>
      }
      description={<Trail code={code} onProject={close} />}
      size="cover"
      onContextMenu={menu}
    >
      <Flex direction="column" h="calc(100dvh - 210px)" minH="0" data-backend-code={code.file}>
        {state?.error && <Alert status="error" title="Couldn't read the file">{state.error}</Alert>}
        {!state && (
          <Flex align="center" gap="2" {...small}>
            <Spinner size="xs" /> Reading {code.file}…
          </Flex>
        )}
        <div className="pv-codev__code pv-codedlg__code" data-pv-lang={editorLanguage(code.file)} data-readonly aria-label={`Code of ${code.file}`} hidden={text === undefined} onContextMenu={menu}>
          <div ref={host} className="pv-codev__cm" />
        </div>
        {state?.truncated && <Text {...small}>The file is longer than shown here.</Text>}
      </Flex>
    </Modal>
  );
}
