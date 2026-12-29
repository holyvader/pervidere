import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ActionIconButton, Alert, Box, Button, EmptyState, Flex, FormField, Input, Modal, Spinner, TagChip, Text, textPx } from "@pervidere/design-system";
import { IconBack, IconEdit, IconFolderOpen, IconPlus, IconServer, IconTrash } from "@pervidere/design-system/icons";
import type { Backend } from "@pervidere/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { restAfter, startsOf } from "../../graph/backendMatch.ts";
import { fetchSource } from "../../lib/api.ts";
import { type BackendCode, checkFolder, cloneBackend, closeBackends, folderOf, loadBackends, openBackendCode, readBackend, readDirOf, repoIdOf, saveBackends, setFolder, useBackends } from "../../lib/backends.ts";
import { folderNameOf } from "../../lib/cloneRepo.ts";
import { type CodeHooks, codeExtensions, offsetOf } from "../../lib/codeMirror.ts";
import { editorLanguage } from "../../lib/editorThemes.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { askOnce } from "../../lib/workspaceTrust.ts";
import { useExplorer } from "../../store.ts";
import { FolderChooser } from "../clone/CloneDialog.tsx";
import { backendCodeEntries, crumbEntries, backendEntries, dialogEntries, openAsProject } from "./backendMenus.tsx";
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

function BackendsDialog({ root, edit, add }: { root: string; edit?: string; add?: { answers?: string } }) {
  const list = useBackends((s) => s.lists[root]);
  const [view, setView] = useState<{ edit?: string; add?: { answers?: string }; choose?: boolean } | undefined>(edit || add ? { edit, add } : undefined);
  const [removing, setRemoving] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const project = root.split(/[\\/]/).filter(Boolean).at(-1);
  const elsewhere = useExplorer((s) => s.snapshot?.rootDir !== root);
  const back = () => setView(undefined);
  const editing = view?.edit ? list?.backends.find((b) => b.name === view.edit) : undefined;
  const form = !!list && !list.error && (!!view?.add || !!editing);
  const area = (e: MouseEvent) => openMenu(e, dialogEntries(() => setView({ add: {} }), () => void loadBackends(root)), "Backends");
  const remove = async (b: Backend) => {
    const error = await saveBackends(root, (l) => l.filter((x) => x.name !== b.name));
    setProblem(error);
    setRemoving(undefined);
  };
  return (
    <Modal open onOpenChange={(o) => !o && closeBackends()} title={form ? (editing ? `Change ${editing.name}` : elsewhere ? `Add a backend of ${project}` : "Add a backend") : "Backends"} description={form ? (elsewhere ? `Kept in ${project}'s repository, in .pervidere/backends.json: commit it there` : undefined) : `The repositories that answer ${project}'s requests. Kept with the project, in .pervidere/backends.json`} size="lg" onContextMenu={form ? undefined : area}>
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
      {form && <BackendForm key={editing?.name ?? ""} root={root} backend={editing} answers={view?.add?.answers} choose={view?.choose} onBack={back} />}
      {list && !list.error && !form && (
        <Box data-backends="">
          {problem && (
            <Box mb="2">
              <Alert status="error" title={problem} />
            </Box>
          )}
          {!list.backends.length && <EmptyState icon={<IconServer />} title="No backends yet" description="Say which repository answers this project's requests, and a request in the Call tree goes on into it: its endpoint, functions, tables and fields." />}
          {!!list.backends.length && (
            <Box role="list" aria-label="Backends" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg">
              {list.backends.map((b, i) => (
                <BackendLine key={b.name} root={root} b={b} first={!i} removing={removing === b.name} onEdit={(choose) => setView({ edit: b.name, choose })} onRemoving={(on) => setRemoving(on ? b.name : undefined)} onRemove={() => void remove(b)} />
              ))}
            </Box>
          )}
          <Flex mt="3">
            <Button size="xs" colorPalette="accent" onClick={() => setView({ add: {} })}>
              <IconPlus size={12} /> Add a backend
            </Button>
          </Flex>
        </Box>
      )}
    </Modal>
  );
}

function BackendLine({ root, b, first, removing, onEdit, onRemoving, onRemove }: { root: string; b: Backend; first: boolean; removing: boolean; onEdit: (choose?: boolean) => void; onRemoving: (on: boolean) => void; onRemove: () => void }) {
  const dir = useBackends((s) => folderOf(root, b, s));
  const own = useBackends((s) => s.folders[repoIdOf(b.git)]);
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
  const clone = () => cloneBackend(b);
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
    <Box role="listitem" aria-label={b.name} tabIndex={0} data-menu="" data-backend-row={b.name} px="3.5" py="2.5" borderTopWidth={first ? 0 : "1px"} borderColor="border.muted" onContextMenu={(e) => openMenu(e, backendEntries(b, dir, at?.branch, { edit: () => onEdit(), choose: () => onEdit(true), clone, remove: () => onRemoving(true), ...(own ? { forget: () => setFolder(b, undefined) } : {}) }), b.name)}>
      <Flex align="center" gap="2">
        <Text fontWeight="semibold" flexShrink={0}>
          {b.name}
        </Text>
        {b.answers.map((a) => (
          <TagChip key={a} color="fg.muted">
            {a}
          </TagChip>
        ))}
        <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(11)} color="fg.muted" title={b.git}>
          {repoIdOf(b.git)}
          {b.folder ? ` · ${b.folder}` : ""}
        </Text>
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
            <Button size="2xs" variant="outline" onClick={clone}>
              Clone…
            </Button>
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

function BackendForm({ root, backend, answers, choose, onBack }: { root: string; backend?: Backend; answers?: string; choose?: boolean; onBack: () => void }) {
  const open = useExplorer((s) => s.snapshot);
  const read = useBackends((s) => s.repos[root]?.snapshot);
  const snapshot = open?.rootDir === root ? open : read;
  const others = useBackends((s) => s.lists[root]?.backends ?? []).filter((b) => b.name !== backend?.name);
  const starts = useMemo(() => (snapshot ? startsOf(snapshot) : []), [snapshot]);
  // (asked from a request: what its address starts with)
  const [says, setSays] = useState(() => backend?.answers.join("\n") ?? starts.find((x) => answers && restAfter(answers, x.start) !== undefined)?.start ?? "");
  const [git, setGit] = useState(backend?.git ?? "");
  const [name, setName] = useState(backend?.name ?? "");
  const [named, setNamed] = useState(!!backend);
  const [folder, setFolderIn] = useState(backend?.folder ?? "");
  const [openapi, setOpenapi] = useState(backend?.openapi ?? "");
  const [branch, setBranch] = useState(backend?.branch ?? "");
  const known = useBackends((s) => (backend ? folderOf(root, backend, s) : undefined));
  const [dir, setDir] = useState<string>();
  const [picking, setPicking] = useState(!!choose);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const gitRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!choose) gitRef.current?.focus();
  }, [choose]);
  const typed = (url: string) => {
    setGit(url);
    if (!named) setName(folderNameOf(url));
  };
  const chosen = lines(says);
  const next: Backend = { ...(backend ?? {}), name: name.trim(), git: git.trim(), answers: chosen };
  if (branch.trim()) next.branch = branch.trim();
  else delete next.branch;
  if (folder.trim()) next.folder = folder.trim();
  else delete next.folder;
  if (openapi.trim()) next.openapi = openapi.trim();
  else delete next.openapi;
  const ready = !!next.name && !!next.git && !!chosen.length;
  const save = async () => {
    if (!ready || busy) return;
    if (others.some((b) => b.name === next.name)) return setProblem(`Another backend is named ${next.name}`);
    setBusy(true);
    try {
      // the folder first: nothing is saved with one that's another repository
      let top: string | undefined;
      if (dir) {
        const r = await checkFolder(next, dir);
        if (!r.ok) return setProblem(r.error);
        top = r.dir ?? dir;
      }
      const error = await saveBackends(root, (l) => (backend ? l.map((b) => (b.name === backend.name ? next : b)) : [...l, next]));
      if (error) return setProblem(error);
      if (top) setFolder(next, top);
      const at = top ?? folderOf(root, next);
      if (at && useBackends.getState().repos[readDirOf(at, next)]) void readBackend(at, next, true);
      onBack();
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
      <FormField label="Repository" hint="Its git address. Leave out any password or token: this goes into git" required>
        <Input ref={gitRef} size="sm" fontFamily="mono" value={git} onChange={(e) => typed(e.target.value)} placeholder="git@github.com:acme/shop-api.git" />
      </FormField>
      <Flex gap="3">
        <Box flex="1">
          <FormField label="Name" hint="Shown beside its requests" required>
            <Input size="sm" value={name} onChange={(e) => (setName(e.target.value), setNamed(true))} placeholder="shop-api" />
          </FormField>
        </Box>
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
      <FormField label="OpenAPI file" hint="Only for a server in another language than JavaScript or TypeScript: its endpoints and fields come from this file. openapi.json, swagger.yaml and the like are found without it">
        <Input size="sm" fontFamily="mono" value={openapi} onChange={(e) => setOpenapi(e.target.value)} placeholder="docs/openapi.yaml" />
      </FormField>
      <FormField label="Answers addresses that start with" hint="Several with commas between them" required>
        <Input size="sm" fontFamily="mono" value={chosen.length > 1 || says.includes("\n") ? says.replaceAll("\n", ", ") : says} onChange={(e) => setSays(e.target.value)} placeholder="{API_URL}, https://api.shop.pl, /api" />
      </FormField>
      {!!starts.length && (
        <Flex align="center" gap="1.5" wrap="wrap" {...small}>
          <Text>In this project:</Text>
          {starts.slice(0, 8).map((x) => {
            const on = chosen.includes(x.start);
            return (
              <Button key={x.start} size="2xs" variant={on ? "solid" : "outline"} colorPalette={on ? "accent" : undefined} fontFamily="mono" aria-pressed={on} onClick={() => setSays((on ? chosen.filter((c) => c !== x.start) : [...chosen, x.start]).join(", "))}>
                {x.start === "/" ? "/ (no server's name)" : x.start}
              </Button>
            );
          })}
        </Flex>
      )}
      <Box>
        <Text {...small} fontWeight="medium" mb="1">
          On this computer
        </Text>
        <Flex align="center" gap="2">
          <Text flex="1" minW="0" truncate fontFamily="mono" fontSize={textPx(12)} color={dir || known ? undefined : "fg.subtle"}>
            {dir ?? known ?? "Not chosen: clone it, or pick the folder it's in"}
          </Text>
          <Button size="xs" variant="outline" onClick={() => setPicking(!picking)}>
            <IconFolderOpen size={12} /> Choose folder…
          </Button>
        </Flex>
        <Text fontSize={textPx(11)} color="fg.subtle">
          Only on this computer: it isn't written into the project.
        </Text>
        {picking && (
          <Box mt="2">
            <FolderChooser start={dir ?? known ?? root.replace(/[\\/][^\\/]+[\\/]?$/, "")} use="Use this folder" onPick={(d) => (setDir(d), setPicking(false), setProblem(undefined))} onClose={() => setPicking(false)} />
          </Box>
        )}
      </Box>
      {problem && <Alert status="error" title={problem} />}
      <Flex gap="2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <IconBack size={14} /> All backends
        </Button>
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
