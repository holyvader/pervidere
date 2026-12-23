import { Button, Link, Select, Spinner } from "@pervidere/design-system";
import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconBranch, IconCheck, IconCommit, IconFile, IconFolder, IconFolderTree, IconPlay, IconRoute, IconRouteChain, IconTicket, IconViewDiagram, IconWorktree } from "@pervidere/design-system/icons";
import type { GraphNode, SetupInfo, Snapshot } from "@pervidere/schema";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { type ReactNode, useEffect, useMemo } from "react";
import { useAgent, useAiName } from "../../lib/agent.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { openPlainFile } from "../../lib/codeEditor.ts";
import { openAppRoot } from "../../lib/commands.ts";
import { busiestRoute } from "../../lib/fileViews.ts";
import { setMarkdownMode } from "../../lib/markdownPreview.ts";
import { branchIssue, issueUrl, openTicket, sideViewItem, usePluginUi } from "../../lib/pluginBridge.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { usePlugins } from "../../lib/plugins.ts";
import { useProjectLabel } from "../../lib/projectLabels.ts";
import { useScripts } from "../../lib/scripts.ts";
import { askAttach, detachTicket, issueId, readTicketText, useTicketText } from "../../lib/ticketPick.ts";
import { MOD } from "../../lib/views.tsx";
import { checkSetup, doAll, doStep, setWelcomeWhen, skipStep, useWelcome, WELCOME_OPTIONS, type WelcomeWhen } from "../../lib/welcome.ts";
import { doAllLabel, type Step, stepsOf } from "../../lib/welcomeSteps.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../menus/menuHost.ts";
import { newWorktree, tilde } from "../projects/panelRows.ts";
import { attachEntries } from "../tickets/ticketMenus.tsx";
import { fileRowEntries, rowEntries, stepEntries, ticketEntries, welcomeTabEntries } from "./welcomeMenus.tsx";
import "./welcome.css";

/**
 * The Welcome tab's page (lib/welcome.ts): what this checkout is, what it needs before it runs, and
 * where to start. Every button does one thing on its own; nothing runs by itself.
 */
export function WelcomeView({ snapshot, files }: { snapshot: Snapshot; files: number }) {
  const root = snapshot.rootDir;
  const read = useWelcome((s) => s.setup[root]);
  const fresh = useWelcome((s) => s.fresh[root]);
  const when = useWelcome((s) => s.when);
  const label = useProjectLabel(root);
  const mainLabel = useProjectLabel(read && "mainDir" in read ? read.mainDir : undefined);
  const setup = read && "dir" in read ? read : undefined;
  const git = usePluginUi((s) => (s.git?.dir === root ? s.git.overview : undefined));
  const issue = branchIssue(git, git?.repo?.branch);
  const ai = useAssistants((s) => s.on.length > 0);
  const worktree = setup?.kind === "worktree";
  const pages = useMemo(() => Object.values(snapshot.nodes).filter((n) => n.route?.kind === "page").length, [snapshot]);

  const title = issue?.title ?? (worktree ? root.split("/").pop()! : label);
  return (
    <div
      className="pv-welcome"
      data-menu=""
      tabIndex={-1}
      aria-label="Welcome"
      role="region"
      onContextMenu={(e) => openMenu(e, () => welcomeTabEntries({ when, files, check: () => void checkSetup(root) }))}
    >
      <header className="pv-welcome__head">
        <div className="pv-welcome__kicker">
          {issue && <span className="pv-welcome__badge" data-origin={/linear/i.test(issue.plugin) ? "linear" : "jira"}>{issue.kicker}</span>}
          <Kicker setup={setup} fresh={fresh} mainLabel={mainLabel} />
        </div>
        <h1>{title}</h1>
        <div className="pv-welcome__meta">
          {setup?.branch && <Meta icon={<IconBranch size={14} />}><code>{setup.branch}</code></Meta>}
          {worktree && setup.base && <Meta icon={<IconCommit size={14} />}>From {setup.base.replace(/^origin\//, "")}, {setup.behind ? `${setup.behind} ${setup.behind === 1 ? "commit" : "commits"} behind` : "up to date"}</Meta>}
          <Meta icon={<IconFolder size={14} />}><code>{tilde(root)}</code></Meta>
          {!worktree && !!setup?.stack.length && <Meta icon={<IconRouteChain size={14} />}>{setup.stack.join(", ")}</Meta>}
          {!worktree && pages > 0 && <Meta icon={<IconRoute size={14} />}>{pages} {pages === 1 ? "route" : "routes"}</Meta>}
        </div>
      </header>
      <div className="pv-welcome__cols">
        <Setup root={root} setup={read} />
        <div className="pv-welcome__col">
          {issue ? <Ticket root={root} branch={git!.repo!.branch!} issue={issue} ai={ai} /> : worktree && git?.repo?.branch && <NoTicket root={root} branch={git.repo.branch} />}
          {setup && !worktree && <ReadFirst snapshot={snapshot} readme={setup.readme} ai={ai} />}
          <LookAround snapshot={snapshot} setup={setup} ai={ai} />
        </div>
      </div>
      <footer className="pv-welcome__foot">
        <span>Open this tab</span>
        <Select size="xs" width="200px" label="Open the Welcome tab" value={when} onValueChange={(v) => setWelcomeWhen(v as WelcomeWhen)} options={WELCOME_OPTIONS} />
        <span className="pv-welcome__again">Open it again from Help › Welcome</span>
      </footer>
    </div>
  );
}

function Kicker({ setup, fresh, mainLabel }: { setup?: SetupInfo; fresh?: "new" | "cloned"; mainLabel: string }) {
  if (!setup) return null;
  if (setup.kind === "worktree") return <span>{fresh ? "New worktree of" : "Worktree of"} <b>{mainLabel}</b></span>;
  if (fresh === "cloned" && setup.remote) return <span>Cloned from {setup.remote}</span>;
  return <span>{fresh ? "First time here" : "Welcome back"}{setup.remote ? ` · ${setup.remote}` : ""}</span>;
}

const Meta = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <span className="pv-welcome__fact">
    {icon}
    <span>{children}</span>
  </span>
);

function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="pv-welcome__title">
        <h2>{title}</h2>
        {right}
      </div>
      <div className="pv-welcome__card pv-cut pv-cut--lg">{children}</div>
    </section>
  );
}

// ── Get it running ───────────────────────────────────────────────────────────────────────────────

function Setup({ root, setup }: { root: string; setup?: SetupInfo | { error: string } }) {
  const runs = useScripts((s) => (s.dir === root ? s.runs : undefined));
  const env = useWelcome((s) => s.env[root]);
  const skipped = useWelcome((s) => s.skipped[root]);
  const all = useWelcome((s) => !!s.all[root]);
  if (!setup || !("dir" in setup))
    return (
      <Section title="Get it running">
        <p className="pv-welcome__note">{setup ? `Couldn't check what is missing: ${setup.error}` : "Checking what is missing…"}</p>
      </Section>
    );
  const steps = stepsOf(setup, runs ?? {}, env, skipped);
  const label = doAllLabel(steps);
  return (
    <Section
      title="Get it running"
      right={(label || all) && (
        <Button size="xs" colorPalette="accent" disabled={all} onClick={() => void doAll(root)}>
          {all ? <Spinner size="xs" /> : <IconPlay size={13} />}
          {label ?? "Working"}
        </Button>
      )}
    >
      {steps.length ? steps.map((s, i) => <StepRow key={s.id} root={root} step={s} n={i + 1} busy={all} />) : <p className="pv-welcome__note">Nothing to set up here.</p>}
    </Section>
  );
}

function StepRow({ root, step, n, busy }: { root: string; step: Step; n: number; busy: boolean }) {
  const run = () => void doStep(root, step.id);
  const output = () => useScripts.getState().show(step.script);
  const { state } = step;
  const join = state === "todo" && step.id !== "dev" ? " · " : state === "todo" ? ", " : " ";
  return (
    <div
      className="pv-welcome__step"
      data-step={step.id}
      data-state={state}
      data-menu=""
      tabIndex={-1}
      onContextMenu={(e) => openMenu(e, () => stepEntries(step, { run, output, skip: (on) => skipStep(root, step.id, on) }), step.title)}
    >
      <span className="pv-welcome__num pv-hex" aria-hidden>{state === "done" ? <IconCheck size={13} /> : n}</span>
      <div className="pv-welcome__what">
        <div className="pv-welcome__name">{step.title}</div>
        <div className="pv-welcome__sub">{step.command && state !== "skipped" ? <><code>{step.command}</code>{join}{step.detail}</> : step.detail}</div>
      </div>
      {step.script && (state === "running" || state === "failed") && <Link as="button" className="pv-welcome__out" onClick={output}>Output</Link>}
      {state === "running" ? (
        <Spinner size="xs" aria-label={`${step.title}: running`} />
      ) : state === "done" ? (
        <span className="pv-welcome__done">Done</span>
      ) : (
        <Button size="xs" variant="outline" disabled={busy} aria-label={`${step.action}: ${step.title}`} onClick={run}>{step.action}</Button>
      )}
    </div>
  );
}

// ── Where to start ───────────────────────────────────────────────────────────────────────────────

function Row({ icon, title, sub, keys, onOpen, menu }: { icon: ReactNode; title: string; sub?: string; keys?: string; onOpen: () => void; menu: () => MenuEntry[] }) {
  return (
    <button type="button" className="pv-welcome__row" data-menu="" onClick={onOpen} onContextMenu={(e) => openMenu(e, menu, title)}>
      {icon}
      <span className="pv-welcome__name">{title}</span>
      <span className="pv-welcome__sub">{sub}</span>
      {keys && <kbd>{keys}</kbd>}
    </button>
  );
}

const ask = (text: string) => {
  const st = useAgent.getState();
  if (!st.open) st.setOpen(true);
  st.insertText(text);
};

function Ticket({ root, branch, issue, ai }: { root: string; branch: string; issue: BranchIssue; ai: boolean }) {
  const name = useAiName();
  // the plugin's state decides whether it opens in the app, and its site whether the link is its own
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.list);
  usePluginUi((s) => s.secrets[issue.plugin]);
  const key = `${issue.plugin}/${issue.view}`;
  const view = sideViewItem(key);
  const on = !!view?.decl.tabs;
  const url = issueUrl(issue);
  const tracker = view?.plugin.manifest?.name ?? issue.plugin;
  const browser = () => url && openInBrowser(url);
  const open = () => (on ? openTicket(key, { row: issue.row, kicker: issue.kicker, title: issue.title, ...(url ? { url } : {}) }) : browser());
  const plan = ai ? () => ask(`Make a plan for ${issue.kicker}: ${issue.title}${url ? ` (${url})` : ""}. Read the code it touches first, then list the steps before changing anything.\n`) : undefined;
  const at = { via: root, branch, issue };
  const menu = () => ticketEntries(issue, { url, open, browser, plan, attach: () => askAttach(at), detach: () => void detachTicket(at) });
  const text = useTicketText((s) => s[issueId(issue)]);
  const running = !!view?.running;
  useEffect(() => {
    if (running) void readTicketText(issue);
  }, [issue, running]);
  return (
    <Section title="Start on the ticket">
      {text && <p className="pv-welcome__text" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, menu, issue.kicker)}>{text}</p>}
      {plan && <Row icon={<IconAgent size={16} />} title={`Ask ${name} for a plan`} sub={`Writes a message about ${issue.kicker} for you to send`} onOpen={plan} menu={menu} />}
      {(on || url) && <Row icon={<IconTicket size={16} />} title="Open the ticket" sub={on ? `In ${tracker}, inside the app` : "In your browser"} onOpen={open} menu={menu} />}
    </Section>
  );
}

/** A worktree whose branch has no ticket yet. */
function NoTicket({ root, branch }: { root: string; branch: string }) {
  const attach = () => askAttach({ via: root, branch });
  return (
    <Section title="Start on a ticket">
      <Row icon={<IconTicket size={16} />} title="Attach a ticket…" sub="From Jira or Linear" onOpen={attach} menu={() => attachEntries(undefined, { attach, detach: attach })} />
    </Section>
  );
}

const readmeOpen = (file: string) => {
  setMarkdownMode(file, "preview");
  openPlainFile(file);
};
const moduleOf = (s: Snapshot, file: string) => Object.values(s.nodes).find((n) => n.kind === "module" && n.filePath === file)?.id;
const rootLayout = (s: Snapshot): GraphNode | undefined =>
  Object.values(s.nodes)
    .filter((n) => n.kind === "component" && n.role === "layout" && n.filePath)
    .sort((a, b) => a.filePath.split("/").length - b.filePath.split("/").length || a.filePath.localeCompare(b.filePath))[0];

function Readme({ file, ai }: { file: string; ai: boolean }) {
  const open = () => readmeOpen(file);
  return <Row icon={<IconFile size={16} />} title={file} sub="Opens in Preview" onOpen={open} menu={() => fileRowEntries(file, undefined, open, ai)} />;
}

function ReadFirst({ snapshot, readme, ai }: { snapshot: Snapshot; readme?: string; ai: boolean }) {
  const layout = useMemo(() => rootLayout(snapshot), [snapshot]);
  const route = useMemo(() => busiestRoute(snapshot), [snapshot]);
  if (!readme && !layout && !route) return null;
  return (
    <Section title="Read first">
      {readme && <Readme file={readme} ai={ai} />}
      {layout && <Row icon={<IconFile size={16} />} title={layout.filePath} sub="Every page renders inside it" onOpen={() => openPlainFile(layout.filePath)} menu={() => fileRowEntries(layout.filePath, moduleOf(snapshot, layout.filePath), () => openPlainFile(layout.filePath), ai)} />}
      {route && <Row icon={<IconRoute size={16} />} title={route.url} sub="The route with the most components" onOpen={() => openPlainFile(route.file)} menu={() => fileRowEntries(route.file, route.id, () => openPlainFile(route.file), ai)} />}
    </Section>
  );
}

function LookAround({ snapshot, setup, ai }: { snapshot: Snapshot; setup?: SetupInfo; ai: boolean }) {
  const name = useAiName();
  const layout = useMemo(() => rootLayout(snapshot)?.name, [snapshot]);
  const worktree = setup?.kind === "worktree";
  const diagram = () => useExplorer.getState().setPanel("diagram", true);
  const tour = () => ask("Give me a short tour of this project: what the app does, how it is organised and which files to read first.\n");
  return (
    <Section title="Look around">
      {worktree && setup.readme && <Readme file={setup.readme} ai={ai} />}
      <Row icon={<IconFolderTree size={16} />} title="Render tree" sub={layout ? `From ${layout}` : "The whole app, from its entry"} keys={`${MOD}2`} onOpen={openAppRoot} menu={() => rowEntries("Open the Render tree", openAppRoot)} />
      <Row icon={<IconViewDiagram size={16} />} title="Diagram" sub="Starts empty" keys={`${MOD}4`} onOpen={diagram} menu={() => rowEntries("Open the Diagram", diagram)} />
      {setup?.kind === "main" && <Row icon={<IconWorktree size={16} />} title="New worktree…" sub="Work on a branch in a folder of its own" onOpen={() => newWorktree(snapshot.rootDir)} menu={() => rowEntries("New worktree…", () => newWorktree(snapshot.rootDir))} />}
      {!worktree && ai && <Row icon={<IconAgent size={16} />} title={`Ask ${name} for a tour`} sub="What the app does and where to start" onOpen={tour} menu={() => rowEntries(`Ask ${name} for a tour`, tour)} />}
    </Section>
  );
}
