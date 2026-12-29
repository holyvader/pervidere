import { Button, Link, Spinner } from "@pervidere/design-system";
import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconBranch, IconCheck, IconChevronDown, IconCommit, IconFile, IconFolder, IconFolderTree, IconPlay, IconRoute, IconRouteChain, IconStar, IconTicket, IconTour, IconViewDiagram, IconWorktree } from "@pervidere/design-system/icons";
import type { GraphNode, SetupInfo, Snapshot } from "@pervidere/schema";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { type ReactNode, useEffect, useMemo } from "react";
import { useAgent, useAiName } from "../../lib/agent.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { openPlainFile } from "../../lib/codeEditor.ts";
import { openAppRoot } from "../../lib/commands.ts";
import { busiestRoute } from "../../lib/fileViews.ts";
import { openIntro, useIntro } from "../../lib/intro.ts";
import { introSummary } from "../../lib/introSteps.ts";
import { setMarkdownMode } from "../../lib/markdownPreview.ts";
import { branchIssue, issueUrl, openTicket, sideViewItem } from "../../lib/pluginBridge.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { usePluginUi } from "../../lib/pluginUi.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { useProjectLabel } from "../../lib/projectLabels.ts";
import { APP_VERSION } from "../../lib/releaseNotes.ts";
import { useScripts } from "../../lib/scripts.ts";
import { askAttach, detachTicket, issueId, readTicketText, useTicketText } from "../../lib/ticketPick.ts";
import { MOD } from "../../lib/views.tsx";
import { checkSetup, doAll, doStep, newsFirst, openWhatsNew, opensLabel, showWelcome, skipStep, useWelcome, useWelcomeOpens } from "../../lib/welcome.ts";
import { outdatedOf, usePackages } from "../../lib/packages.ts";
import { doAllLabel, type Step, stepsOf } from "../../lib/welcomeSteps.ts";
import { useWhatsNew } from "../../lib/whatsNew.ts";
import { useExplorer } from "../../store.ts";
import { openMenu, openMenuBelow } from "../../lib/menuHost.ts";
import { newWorktree, tilde } from "../projects/panelRows.ts";
import { PackagesList } from "../packages/PackagesList.tsx";
import { packagesActions } from "../packages/packagesMenus.tsx";
import { useIntroSteps } from "../intro/useIntroSteps.ts";
import { attachEntries } from "../tickets/ticketMenus.tsx";
import { NewsSection, NewsRange } from "./NewsSection.tsx";
import { fileRowEntries, opensEntries, rowEntries, stepEntries, ticketEntries, welcomeTabEntries } from "./welcomeMenus.tsx";
import "./welcome.css";
import { nodesOfKind } from "../../graph/perProject.ts";

/**
 * The Welcome tab's page (lib/welcome.ts): what this checkout is, what it needs before it runs, and
 * where to start. After the app updates it is about What's new instead, with the checkout beside it;
 * a new checkout keeps its setup first and lists the changes under it. Every button does one thing on its own; nothing runs by itself.
 */
export function WelcomeView({ snapshot, files }: { snapshot: Snapshot; files: number }) {
  const root = snapshot.rootDir;
  const read = useWelcome((s) => s.setup[root]);
  const fresh = useWelcome((s) => s.fresh[root]);
  const opens = useWelcomeOpens();
  const updated = useWhatsNew((s) => s.fresh);
  const news = useWhatsNew((s) => newsFirst(s, root, !!fresh));
  const label = useProjectLabel(root);
  const mainLabel = useProjectLabel(read && "mainDir" in read ? read.mainDir : undefined);
  const setup = read && "dir" in read ? read : undefined;
  const git = usePluginUi((s) => (s.git?.dir === root ? s.git.overview : undefined));
  const issue = branchIssue(git, git?.repo?.branch);
  const ai = useAssistants((s) => s.on.length > 0);
  const worktree = setup?.kind === "worktree";
  const pages = useMemo(() => nodesOfKind(snapshot, "route").filter((n) => n.route?.kind === "page").length, [snapshot]);

  const title = issue?.title ?? (worktree ? root.split("/").pop()! : label);
  return (
    <div
      key={news ? "news" : "checkout"}
      className="pv-welcome"
      data-news={news || undefined}
      data-menu=""
      tabIndex={-1}
      aria-label="Welcome"
      role="region"
      onContextMenu={(e) => openMenu(e, () => welcomeTabEntries({ opens, files, check: () => void checkSetup(root) }))}
    >
      {news ? (
        <>
          <header className="pv-welcome__head">
            <div className="pv-welcome__kicker">
              <span>{updated ? "Pervidere was updated" : "Pervidere"}</span>
              <Link as="button" className="pv-welcome__again" data-menu="" onClick={() => showWelcome(root)} onContextMenu={(e) => openMenu(e, rowEntries(`Welcome for ${label}`, () => showWelcome(root)))}>Welcome for {label}</Link>
            </div>
            <h1>What's new in Pervidere</h1>
            <div className="pv-welcome__meta"><NewsRange /></div>
          </header>
          <div className="pv-welcome__cols pv-welcome__cols--news">
            <NewsSection title="Changes" />
            <div className="pv-welcome__col">
              <Project root={root} label={label} read={read} />
              <LookAround snapshot={snapshot} setup={setup} ai={ai} news />
            </div>
          </div>
        </>
      ) : (
        <>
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
            <div className="pv-welcome__col">
              <Setup root={root} setup={read} />
              {updated && <NewsSection title="What's new in Pervidere" short />}
            </div>
            <div className="pv-welcome__col">
              {issue ? <Ticket root={root} branch={git!.repo!.branch!} issue={issue} ai={ai} /> : worktree && git?.repo?.branch && <NoTicket root={root} branch={git.repo.branch} />}
              {setup && !worktree && <ReadFirst snapshot={snapshot} readme={setup.readme} ai={ai} />}
              <LookAround snapshot={snapshot} setup={setup} ai={ai} news={updated} />
            </div>
          </div>
        </>
      )}
      <footer className="pv-welcome__foot">
        <span>Open this tab</span>
        <Button size="xs" variant="outline" aria-haspopup="menu" aria-label={`Open this tab: ${opensLabel(opens)}`} data-menu="" data-welcome-opens="" onClick={(e) => openMenuBelow(e.currentTarget, opensEntries(opens))} onContextMenu={(e) => openMenu(e, opensEntries(opens))}>
          {opensLabel(opens)}
          <IconChevronDown size={12} />
        </Button>
        <span className="pv-welcome__again">Open it again from Help › Welcome or Help › What's New</span>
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

/** The packages part of the steps. */
function useOutdated(root: string) {
  const info = usePackages((s) => s.info[root]);
  const ignored = usePackages((s) => s.ignored);
  const busy = usePackages((s) => !!s.busy[root]);
  const folders = outdatedOf(info, ignored);
  const failed = usePackages((s) => folders.some((f) => s.installs[f.dir]?.state === "failed"));
  return { folders, busy, failed };
}

// ── Get it running ───────────────────────────────────────────────────────────────────────────────

function Setup({ root, setup }: { root: string; setup?: SetupInfo | { error: string } }) {
  const runs = useScripts((s) => (s.dir === root ? s.runs : undefined));
  const env = useWelcome((s) => s.env[root]);
  const skipped = useWelcome((s) => s.skipped[root]);
  const all = useWelcome((s) => !!s.all[root]);
  const packages = useOutdated(root);
  if (!setup || !("dir" in setup))
    return (
      <Section title="Get it running">
        <p className="pv-welcome__note">{setup ? `Couldn't check what is missing: ${setup.error}` : "Checking what is missing…"}</p>
      </Section>
    );
  const steps = stepsOf(setup, runs ?? {}, env, skipped, packages);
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

/** Beside What's new: whether this checkout runs, and what it still needs. */
function Project({ root, label, read }: { root: string; label: string; read?: SetupInfo | { error: string } }) {
  const runs = useScripts((s) => (s.dir === root ? s.runs : undefined));
  const env = useWelcome((s) => s.env[root]);
  const skipped = useWelcome((s) => s.skipped[root]);
  const all = useWelcome((s) => !!s.all[root]);
  const packages = useOutdated(root);
  if (!read || !("dir" in read))
    return (
      <Section title={label}>
        <p className="pv-welcome__note">{read ? `Couldn't check what is missing: ${read.error}` : "Checking what is missing…"}</p>
      </Section>
    );
  const steps = stepsOf(read, runs ?? {}, env, skipped, packages);
  const done = steps.filter((s) => s.id !== "dev" && s.state === "done");
  const ready = steps.every((s) => s.id === "dev" || s.state === "done" || s.state === "skipped");
  const left = steps.filter((s) => s.id === "dev" || s.state !== "done");
  if (!steps.length) return null;
  const parts = done.map((s) => (s.id === "install" ? "Packages" : (read.env?.files.join(", ") ?? "")));
  const again = () => void checkSetup(root);
  return (
    <Section title={label}>
      {ready && <Row icon={<IconCheck size={16} />} title="Ready to run" sub={parts.length ? `${parts.join(" and ")} ${parts.length > 1 || parts[0] === "Packages" ? "are" : "is"} in place` : "Nothing to set up here"} onOpen={again} menu={() => rowEntries("Check again what is missing", again)} />}
      {left.map((s, i) => <StepRow key={s.id} root={root} step={s} n={i + 1} busy={all} />)}
    </Section>
  );
}

function StepRow({ root, step, n, busy }: { root: string; step: Step; n: number; busy: boolean }) {
  const run = () => void doStep(root, step.id);
  const output = () => useScripts.getState().show(step.script);
  const { state } = step;
  const join = state === "todo" && step.id !== "dev" ? " · " : state === "todo" ? ", " : " ";
  // the project's own install shows in the Scripts tab; a subfolder's failure is in the list below
  const own = usePackages((s) => !step.outdated || !!s.installs[root]);
  return (
    <>
    <div
      className="pv-welcome__step"
      data-step={step.id}
      data-state={state}
      data-menu=""
      tabIndex={-1}
      onContextMenu={(e) => openMenu(e, () => stepEntries(step, { run, output, skip: (on) => skipStep(root, step.id, on), packages: step.outdated && packagesActions(root, step.outdated) }), step.title)}
    >
      <span className="pv-welcome__num pv-hex" aria-hidden>{state === "done" ? <IconCheck size={13} /> : n}</span>
      <div className="pv-welcome__what">
        <div className="pv-welcome__name">{step.title}</div>
        <div className="pv-welcome__sub">{step.command && !step.outdated && state !== "skipped" ? <><code>{step.command}</code>{join}{step.detail}</> : step.detail}</div>
      </div>
      {step.script && own && (state === "running" || state === "failed") && <Link as="button" className="pv-welcome__out" onClick={output}>Output</Link>}
      {state === "running" ? (
        <Spinner size="xs" aria-label={`${step.title}: running`} />
      ) : state === "done" ? (
        <span className="pv-welcome__done">Done</span>
      ) : (
        <Button size="xs" variant="outline" disabled={busy} aria-label={`${step.action}: ${step.title}`} onClick={run}>{step.action}</Button>
      )}
    </div>
    {step.outdated && state !== "skipped" && <div className="pv-welcome__packages"><PackagesList root={root} folders={step.outdated} /></div>}
    </>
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
const moduleOf = (s: Snapshot, file: string) => nodesOfKind(s, "module").find((n) => n.filePath === file)?.id;
const rootLayout = (s: Snapshot): GraphNode | undefined =>
  nodesOfKind(s, "component")
    .filter((n) => n.role === "layout" && n.filePath)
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

/** `news`: What's new is on the page already. */
function LookAround({ snapshot, setup, ai, news }: { snapshot: Snapshot; setup?: SetupInfo; ai: boolean; news: boolean }) {
  const name = useAiName();
  const layout = useMemo(() => rootLayout(snapshot)?.name, [snapshot]);
  const worktree = setup?.kind === "worktree";
  const diagram = () => useExplorer.getState().setPanel("diagram", true);
  const intro = useIntro((s) => s.record);
  const introSteps = useIntroSteps();
  const tour = () => ask("Give me a short tour of this project: what the app does, how it is organised and which files to read first.\n");
  return (
    <Section title="Look around">
      <Row icon={<IconTour size={16} />} title="Tour of Pervidere" sub={introSummary(intro, introSteps)} onOpen={openIntro} menu={() => rowEntries("Open the tour", openIntro)} />
      {!news && <Row icon={<IconStar size={16} />} title="What's new in Pervidere" sub={APP_VERSION} onOpen={openWhatsNew} menu={() => rowEntries("Show What's new", openWhatsNew)} />}
      {worktree && setup.readme && <Readme file={setup.readme} ai={ai} />}
      <Row icon={<IconFolderTree size={16} />} title="Render tree" sub={layout ? `From ${layout}` : "The whole app, from its entry"} keys={`${MOD}2`} onOpen={openAppRoot} menu={() => rowEntries("Open the Render tree", openAppRoot)} />
      <Row icon={<IconViewDiagram size={16} />} title="Diagram" sub="Starts empty" keys={`${MOD}4`} onOpen={diagram} menu={() => rowEntries("Open the Diagram", diagram)} />
      {setup?.kind === "main" && <Row icon={<IconWorktree size={16} />} title="New worktree…" sub="Work on a branch in a folder of its own" onOpen={() => newWorktree(snapshot.rootDir)} menu={() => rowEntries("New worktree…", () => newWorktree(snapshot.rootDir))} />}
      {!worktree && ai && <Row icon={<IconAgent size={16} />} title={`Ask ${name} for a tour`} sub="What the app does and where to start" onOpen={tour} menu={() => rowEntries("Ask Claude for a tour", tour)} />}
    </Section>
  );
}
