import { ActionIconButton, Alert, Box, Button, EmptyState, Flex, Modal, Spinner, StateDot, type DotState, Switch, SwitchField, TagChip, Text, textPx } from "@pervidere/design-system";
import { IconAgent, IconBranch, IconCopy, IconEdit, IconError, IconFile, IconFolderOpen, IconKey, IconLink, IconPlugin, IconRescan, IconServer, IconWarning } from "@pervidere/design-system/icons";
import { AGENT_ENGINES, type AgentEngine } from "@pervidere/schema";
import { type PluginInfo, type PluginManifest, type PluginPermission, slotOf } from "@pervidere/schema/plugins";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { usePluginUi } from "../../lib/pluginUi.ts";
import { install, load, remove, restart, resume, setMasterOff, setOn } from "../../lib/plugins.ts";
import { PLUGIN_CHIP_COLOR, secretKey, slotKey } from "../../lib/pluginRules.ts";
import { askSecret, forgetSecret, loadSecrets } from "../../lib/pluginBridge.ts";
import { stateOf, usePlugins } from "../../lib/pluginsStore.ts";
import { useExplorer } from "../../store.ts";
import { engineWorking, useAgent } from "../../lib/agent.ts";
import { assistantOf, assistantSwitch, nameOf, TOOL_NAME, toolStatus } from "../../lib/assistants.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { copyText, groups as menuGroups } from "../menus/menuParts.ts";

/*
 * Settings › Plugins (F2, design §1): the master switch, the plugins folder, at most one banner, and
 * one row per plugin (by id; a state change never reorders) with what it adds, what it asks for, its
 * state in words, its switch and the buttons that apply. Turning on a plugin with code asks first
 * (the consent dialog); a changed one asks again (Review).
 */

const PERMISSION_TEXT: Record<PluginPermission, { chip: string; line: string; hint: string; icon: typeof IconFile }> = {
  "editor:read": { chip: "Reads the editor", line: "Read the file open in the editor", hint: "Its path, language, selection and text.", icon: IconFile },
  "editor:write": { chip: "Edits the editor", line: "Change the text in the editor", hint: "Only when you run one of its commands. You save; it never writes to disk.", icon: IconEdit },
  network: { chip: "Network", line: "Connect to these sites", hint: "Through the app, over HTTPS. It can reach nothing else.", icon: IconServer },
  secrets: { chip: "Uses a saved key", line: "Use a saved key", hint: "Kept in your system keychain. The plugin's code never sees it.", icon: IconKey },
  "git:read": { chip: "Reads the branch", line: "See which branch is checked out", hint: "The branch's name and whether there are uncommitted changes.", icon: IconBranch },
  "git:branch": { chip: "Creates branches", line: "Create a branch and switch to it", hint: "Only when you run one of its commands, and the app asks you first.", icon: IconBranch },
  "threads:create": { chip: "Starts assistant threads", line: "Start an assistant thread", hint: "Opens the New thread dialog filled in. You decide whether to create it.", icon: IconAgent },
};

const STATE_TEXT: Record<string, { text: string; dot?: DotState; color: string }> = {
  off: { text: "Off", color: "fg.subtle" },
  on: { text: "On", dot: "done", color: "fg.muted" },
  starting: { text: "Starting…", dot: "working", color: "fg.muted" },
  running: { text: "Running", dot: "done", color: "fg.muted" },
  failed: { text: "Failed", dot: "failed", color: "diff.removed.fg" },
  "needs-review": { text: "Needs review", dot: "needs-input", color: "diff.changed.fg" },
  paused: { text: "Paused", dot: "lost", color: "fg.muted" },
  invalid: { text: "Can't load", color: "diff.removed.fg" },
  incompatible: { text: "Incompatible", color: "fg.subtle" },
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a plugin adds, as chips (only what its manifest declares). */
function contributionChips(info: PluginInfo): string[] {
  const c = info.manifest?.contributes;
  if (!c) return [];
  return [
    ...(c.assistant ? ["AI assistant"] : []),
    ...(c.themes?.length ? [plural(c.themes.length, "theme")] : []),
    ...(c.languages ?? []).map((l) => l.label),
    ...(c.commands?.length ? [plural(c.commands.length, "command")] : []),
    ...(c.menus?.["editor/context"]?.length ? [plural(c.menus["editor/context"].length, "menu entry", "menu entries")] : []),
    ...(c.statusItems?.length ? [plural(c.statusItems.length, "status item")] : []),
    ...(c.snippets?.length ? [plural(c.snippets.length, "snippet file")] : []),
    ...(c.views?.length ? [plural(c.views.length, "view")] : []),
  ];
}

/** A permission's chip; network names its site ("Network: api.linear.app", "Network: 3 sites", "Network: a site you choose"). */
function permissionChip(p: PluginPermission, m: PluginManifest): { text: string; title?: string } {
  const hosts = [...(m.network?.hosts ?? []), ...(m.network?.userHosts ?? []).map(() => "a site you choose")];
  if (p === "network") return hosts.length === 1 ? { text: `Network: ${hosts[0]}` } : { text: `Network: ${hosts.length} sites`, title: hosts.join(", ") };
  return { text: PERMISSION_TEXT[p].chip };
}

/** One line per declared secret (design §2): its state, Set… / Replace… / Forget. */
function SecretLines({ info, on }: { info: PluginInfo; on: boolean }) {
  const m = info.manifest!;
  const status = usePluginUi((s) => s.secrets[info.id]);
  const [forgetError, setForgetError] = useState<Record<string, string | undefined>>({});
  const decls = (m.permissions ?? []).includes("secrets") ? (m.secrets ?? []) : [];
  useEffect(() => {
    if (decls.length) void loadSecrets(info.id);
  }, [info.id, info.integrity, decls.length]);
  if (!decls.length) return null;
  return (
    <Box mt="1.5">
      {decls.map((d) => {
        const set = !!status?.set[d.id];
        const off = on ? undefined : `Turn ${m.name} on first`;
        // a slot / basic secret says where it goes and as whom: " · bart@acme.test at acme.atlassian.net" (J6)
        const saved = set ? status?.saved[d.id] : undefined;
        const who = saved ? [saved.username, saved.host].filter(Boolean).join(" at ") : "";
        const session = status?.backend === "session" ? " · kept until the app quits" : "";
        return (
          <Box key={d.id}>
            <Flex align="center" gap="1.5" h="22px" fontSize={textPx(12)} data-secret-line={d.id}>
              <IconKey size={12} />
              <Text color="fg">{d.label}</Text>
              {set && who ? (
                <Flex align="center" gap="1" color="fg.muted" minW="0" flex="0 1 auto">
                  <StateDot state="done" size={6} /> Saved
                  <Text as="span" color="fg.subtle" truncate title={`${who}${session}`}>
                    {` · ${who}${session}`}
                  </Text>
                </Flex>
              ) : set ? (
                <Flex align="center" gap="1" color="fg.muted">
                  <StateDot state="done" size={6} /> {status?.backend === "session" ? "Saved · kept until the app quits" : "Saved"}
                </Flex>
              ) : (
                <Text color="fg.subtle">Not set</Text>
              )}
              <Box flex="1" />
              <Button size="2xs" variant="ghost" disabled={!on} title={off} onClick={() => void askSecret(info, d)}>
                {set ? "Replace…" : "Set…"}
              </Button>
              {set && (
                <Button size="2xs" variant="ghost" onClick={() => void forgetSecret(info.id, d.id).then((e) => setForgetError((x) => ({ ...x, [d.id]: e })))}>
                  Forget
                </Button>
              )}
            </Flex>
            {forgetError[d.id] && (
              <Text fontSize={textPx(11.5)} color="red.fg" role="alert">
                {forgetError[d.id]}
              </Text>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

export function PluginsSettings() {
  const list = usePlugins((s) => s.list);
  const loading = usePlugins((s) => s.loading);
  const error = usePlugins((s) => s.error);
  const masterOff = usePlugins((s) => s.masterOff);
  const paused = usePlugins((s) => s.paused);
  const [slowLoad, setSlowLoad] = useState(false);
  // whether the assistants' tools are here, for their rows
  useEffect(() => void useAgent.getState().checkStatus(), []);
  const [asking, setAsking] = useState<{ info: PluginInfo; review: boolean }>();
  const [said, setSaid] = useState<string>();
  // a cancelled dialog: the switch is drawn again off (it moved on its own when clicked)
  const [cancels, setCancels] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string>();
  const [replacing, setReplacing] = useState<{ id: string; name: string; files: { path: string; text: string }[] }>();
  const [removing, setRemoving] = useState<PluginInfo>();
  // the row just installed, highlighted until the next click (D15)
  const [fresh, setFresh] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  /** The picked folder's files (its top folder stripped; hidden files and other types left out), then posted. */
  const picked = async (list: FileList | null) => {
    if (!list?.length) return;
    setInstallError(undefined);
    if (list.length > 2048) return setInstallError("Choose a smaller plugin folder.");
    let remaining = 2 * 1024 * 1024;
    const pending: { path: string; file: File }[] = [];
    const files: { path: string; text: string }[] = [];
    for (const f of Array.from(list)) {
      const path = (f.webkitRelativePath || f.name).split("/").slice(1).join("/");
      if (!path || path.split("/").some((part) => part.startsWith(".")) || !/\.(json|js|md|txt)$/.test(path)) continue;
      if (pending.length >= 64 || f.size > 256 * 1024 || (remaining -= f.size) < 0)
        return setInstallError("Plugin limit: 64 files, 256 KiB each and 2 MiB in total.");
      pending.push({ path, file: f });
    }
    try {
      for (const { path, file } of pending) files.push({ path, text: await file.text() });
    } catch { return setInstallError("Could not read the selected folder."); }
    let manifest: { id?: unknown; name?: unknown } = {};
    try {
      manifest = JSON.parse(files.find((f) => f.path === "plugin.json")?.text ?? "");
    } catch {
      return setInstallError("Couldn't install: the folder has no readable plugin.json");
    }
    const id = typeof manifest.id === "string" ? manifest.id : "";
    void send(id, typeof manifest.name === "string" ? manifest.name : id, files, false);
  };
  const send = async (id: string, name: string, files: { path: string; text: string }[], replace: boolean) => {
    setInstalling(true);
    const r = await install(id, files, replace);
    setInstalling(false);
    if (picker.current) picker.current.value = "";
    if (r.status === 409) return setReplacing({ id, name, files });
    if (r.error) return setInstallError(`Couldn't install: ${r.error}`);
    setFresh(id);
    setSaid(`Installed ${name}. It's off until you turn it on.`);
  };
  useEffect(() => {
    if (!loading || list) return;
    const t = setTimeout(() => setSlowLoad(true), 300);
    return () => clearTimeout(t);
  }, [loading, list]);
  const copy = () => {
    if (!list) return;
    void navigator.clipboard?.writeText(list.dir);
    useExplorer.getState().notify("Copied the plugins folder's path");
  };
  const reload = async () => {
    await load();
    const n = usePlugins.getState().list?.plugins.length ?? 0;
    setSaid(`Reloaded: ${plural(n, "plugin")}`);
  };
  /** An assistant that works now stays on until it's done or stopped. */
  const working = (e: AgentEngine | undefined) => {
    if (!e || !engineWorking(e)) return false;
    setSaid(`${nameOf(e)} is working: stop it first, then turn it off.`);
    setCancels((n) => n + 1);
    return true;
  };
  const toggleAll = (off: boolean) => {
    if (off && AGENT_ENGINES.some(working)) return;
    setMasterOff(off);
  };
  const toggle = (info: PluginInfo, on: boolean) => {
    if (!on && working(assistantOf(info))) return;
    if (on && info.hasCode) return setAsking({ info, review: false });
    setOn(info.id, on);
    setSaid(`${info.manifest?.name ?? info.id} is ${on ? "on" : "off"}`);
  };
  const banner = paused ? (
    <Alert status="warning" title="Plugins with code were paused because the app closed while starting them.">
      <Button size="xs" variant="outline" mt="1" onClick={resume}>
        Start them now
      </Button>
    </Alert>
  ) : masterOff ? (
    <Alert status="info" title="All plugins are off. Turn this off to bring them back as they were." />
  ) : error ? (
    <Alert status="error" title={`Couldn't read the plugins folder: ${error}`} />
  ) : list?.truncated ? (
    <Alert status="warning" title="Showing the first 50 plugins. Remove some to see the rest." />
  ) : null;
  const test = list?.test;
  const testBanner = test?.net || test?.keychain ? <Alert status="info" title={test.net && test.keychain ? "Test mode: plugin network and keychain are simulated." : test.net ? "Test mode: plugin network is simulated." : "Test mode: the plugin keychain is simulated."} /> : null;
  return (
    <Box px="5" pb="4" onClickCapture={() => fresh && setFresh(undefined)}>
      {testBanner && <Box mb="2">{testBanner}</Box>}
      <SwitchField key={`all-${cancels}`} checked={masterOff} onCheckedChange={toggleAll} label="Turn all plugins off" hint="Nothing from any plugin is applied or started: no assistants either." px="0" />
      <Flex align="center" gap="2" mt="2" mb="2">
        <Box flex="1" minW="0">
          <Text fontSize={textPx(12.5)} color="fg">
            Plugins folder
          </Text>
          <Text fontFamily="mono" fontSize={textPx(11)} color="fg.subtle" truncate title={list?.dir}>
            {list?.dir ?? "…"}
          </Text>
        </Box>
        <ActionIconButton label="Copy path" icon={<IconCopy />} size="xs" onClick={copy} />
        <Button size="xs" variant="outline" onClick={() => void reload()}>
          <IconRescan size={12} /> Reload
        </Button>
        <Button size="xs" variant="outline" disabled={installing} onClick={() => picker.current?.click()}>
          {installing ? <Spinner size="xs" /> : <IconFolderOpen size={12} />} {installing ? "Installing…" : "Install from folder…"}
        </Button>
        <input ref={picker} type="file" hidden aria-label="Plugin folder" {...{ webkitdirectory: "" }} onChange={(e) => void picked(e.currentTarget.files)} />
      </Flex>
      {installError && (
        <Box my="2" onClick={() => setInstallError(undefined)}>
          <Alert status="error" title={installError} />
        </Box>
      )}
      <Text role="status" fontSize={textPx(11.5)} color="fg.muted" minH="1em">
        {said}
      </Text>
      {banner && <Box my="2">{banner}</Box>}
      {!list && loading && slowLoad && (
        <Flex align="center" gap="2" color="fg.subtle" fontSize={textPx(12)}>
          <Spinner size="xs" /> Reading plugins…
        </Flex>
      )}
      {list && !list.plugins.length && (
        <EmptyState icon={<IconPlugin />} title="No plugins yet" description="A plugin is a folder with a plugin.json. Put one in the plugins folder, then Reload.">
          <Flex gap="2" justify="center">
            <Button size="xs" variant="outline" onClick={copy}>
              Copy path
            </Button>
            <Button size="xs" variant="outline" onClick={() => picker.current?.click()}>
              Install from folder…
            </Button>
          </Flex>
        </EmptyState>
      )}
      {list && list.plugins.length > 0 && (
        <Box role="list" aria-label="Installed plugins" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg" mt="2">
          {list.plugins.map((p, i) => (
            <PluginRow key={p.id} info={p} first={i === 0} redraw={cancels} fresh={fresh === p.id} onRemove={() => setRemoving(p)} masterOff={masterOff} onToggle={(on) => toggle(p, on)} onReview={() => setAsking({ info: p, review: true })} />
          ))}
        </Box>
      )}
      {replacing && (
        <Modal
          open
          size="sm"
          onOpenChange={(o) => !o && setReplacing(undefined)}
          title={`Replace ${replacing.name}?`}
          footer={
            <Flex gap="2" justify="flex-end">
              <Button size="sm" variant="ghost" onClick={() => setReplacing(undefined)}>
                Cancel
              </Button>
              <Button size="sm" colorPalette="accent" onClick={() => (setReplacing(undefined), void send(replacing.id, replacing.name, replacing.files, true))}>
                Replace
              </Button>
            </Flex>
          }
        >
          <Text fontSize={textPx(13)}>A plugin with the id {replacing.id} is already installed. Replacing it keeps it off, and a plugin with code needs your review again.</Text>
        </Modal>
      )}
      {removing && (
        <Modal
          open
          size="sm"
          onOpenChange={(o) => !o && setRemoving(undefined)}
          title={`Remove ${removing.manifest?.name ?? removing.id}?`}
          footer={
            <Flex gap="2" justify="flex-end">
              <Button size="sm" variant="ghost" onClick={() => setRemoving(undefined)}>
                Cancel
              </Button>
              <Button
                size="sm"
                colorPalette="red"
                onClick={() => {
                  const p = removing;
                  setRemoving(undefined);
                  void remove(p.id, !!p.overridesBuiltin).then((r) => (r.error ? setInstallError(`Couldn't remove it: ${r.error}`) : setSaid(p.overridesBuiltin ? `Removed ${p.manifest?.name ?? p.id} from the plugins folder: the built-in one is back.` : `Removed ${p.manifest?.name ?? p.id}.`)));
                }}
              >
                Remove
              </Button>
            </Flex>
          }
        >
          <Text fontSize={textPx(13)}>{removing.overridesBuiltin ? "Deletes its folder from the plugins folder. The built-in plugin with the same id takes its place, with your saved keys and its data kept." : "Deletes its folder and the data it saved. This can't be undone."}</Text>
        </Modal>
      )}
      {asking && (
        <ConsentDialog
          info={asking.info}
          review={asking.review}
          onClose={() => (setAsking(undefined), setCancels((n) => n + 1))}
          onAllow={() => {
            const name = asking.info.manifest?.name ?? asking.info.id;
            // what the dialog showed is what's allowed: changed meanwhile, it still needs review (review S7)
            if (setOn(asking.info.id, true, asking.info)) setSaid(`${name} is on`);
            else {
              setSaid(`${name} changed while you were reviewing it: review it again`);
              setCancels((n) => n + 1);
            }
            setAsking(undefined);
          }}
        />
      )}
    </Box>
  );
}

function PluginRow({ info, first, redraw, fresh, masterOff, onToggle, onReview, onRemove }: { info: PluginInfo; first: boolean; redraw: number; fresh: boolean; masterOff: boolean; onToggle: (on: boolean) => void; onReview: () => void; onRemove: () => void }) {
  const consents = usePlugins((s) => s.consents);
  const runtime = usePlugins((s) => s.runtime);
  const paused = usePlugins((s) => s.paused);
  const found = usePlugins((s) => s.found[info.id]);
  const slow = usePlugins((s) => s.slow[info.id]);
  const dropped = usePlugins((s) => s.dropped[info.id]);
  const [more, setMore] = useState(false);
  const { state, reason } = stateOf(info, { consents, runtime, paused, masterOff });
  const m = info.manifest;
  const name = m?.name ?? info.id;
  const st = STATE_TEXT[state]!;
  const engine = assistantOf(info);
  const on = engine ? assistantSwitch(engine, consents) : !!consents[info.id]?.on;
  // an assistant that's on: the tool on this computer it uses, or how to get it
  const tool = toolStatus(useAgent((s) => s.status), engine ?? "claude");
  const uses = engine && on && !masterOff ? tool : undefined;
  const disabled = state === "invalid" || state === "incompatible" || masterOff;
  const messages =
    state === "failed"
      ? [reason ?? "Failed"]
      : state === "needs-review"
        ? [reason === "permission" ? "Asks for a new permission" : "Changed since you allowed it"]
        : state === "paused"
          ? ["Not started: the app closed while starting plugins"]
          : state === "incompatible"
            ? ["Needs a newer Pervidere"]
            : [];
  const warnings = [...(uses && !uses.path ? [uses.error ?? `${TOOL_NAME[engine!]} isn't installed`] : []), ...info.warnings, ...(found ?? []), ...(slow ? [slow] : []), ...(dropped?.messages ? [`${plural(dropped.messages, "message")} dropped (over 256 KB)`] : []), ...(dropped?.notices ? [`${plural(dropped.notices, "notice")} not shown`] : [])];
  const shownWarnings = more ? warnings : warnings.slice(0, 2);
  const perms = m?.permissions ?? [];
  const id = `pv-plugin-${info.id}`;
  return (
    <Box
      role="listitem"
      aria-label={name}
      onContextMenu={(e) =>
        !(e.target as HTMLElement).closest("input, button[role=switch]") &&
        openMenu(
          e,
          menuGroups(
            [{ type: "item", value: "toggle", label: on ? "Turn off" : "Turn on", disabled, onSelect: () => onToggle(!on) }],
            [
              ...(engine && on && !masterOff ? [{ type: "item" as const, value: "look", label: `Look for ${TOOL_NAME[engine]} again`, onSelect: () => void useAgent.getState().checkStatus(true) }] : []),
              ...(state === "needs-review" && !masterOff ? [{ type: "item" as const, value: "review", label: "Review", onSelect: onReview }] : []),
              ...(state === "failed" && !masterOff ? [{ type: "item" as const, value: "restart", label: "Restart", onSelect: () => restart(info.id) }] : []),
            ],
            [
              { type: "item", value: "copy-id", label: "Copy plugin id", onSelect: () => copyText(info.id, "the id") },
              ...(uses?.path ? [{ type: "item" as const, value: "copy-tool", label: "Copy the tool's path", onSelect: () => copyText(uses.path!, "the path") }] : []),
              ...(warnings.length ? [{ type: "item" as const, value: "copy-warn", label: "Copy warnings", onSelect: () => copyText(warnings.join("\n"), "the warnings") }] : []),
            ],
            info.builtin ? [] : [{ type: "item", value: "remove", label: "Remove…", onSelect: onRemove }],
          ),
          name,
        )
      }
      px="3.5" py="3" borderTopWidth={first ? "0" : "1px"} borderColor="border" opacity={masterOff ? 0.6 : 1} bg={fresh ? "selection.rowBg" : undefined}>
      <Flex align="center" gap="2">
        <Text fontSize={textPx(13)} fontWeight="600" color="fg" fontFamily={m ? undefined : "mono"}>
          {name}
        </Text>
        {m && (
          <Text fontFamily="mono" fontSize={textPx(11)} color="fg.subtle">
            {m.version}
          </Text>
        )}
        {m?.author && (
          <Text fontSize={textPx(11)} color="fg.subtle">
            by {m.author}
          </Text>
        )}
        {info.builtin && (
          <TagChip color={PLUGIN_CHIP_COLOR.builtin} title="Comes with the app. It can be turned off, not removed.">
            Built in
          </TagChip>
        )}
        <Flex ml="auto" align="center" gap="1.5" id={`${id}-state`}>
          {st.dot && <StateDot state={st.dot} size={6} spin={state === "starting"} />}
          <Text fontSize={textPx(11.5)} color={st.color}>
            {st.text}
            {masterOff ? " · all off" : ""}
          </Text>
        </Flex>
        <Switch key={redraw} size="sm" checked={on && state !== "invalid" && state !== "incompatible"} disabled={disabled} label={`Turn ${name} on`} describedBy={`${id}-state ${id}-msg`} onCheckedChange={onToggle} />
      </Flex>
      {m?.description && (
        <Text fontSize={textPx(12)} color="fg.muted" lineClamp={2} mt="0.5">
          {m.description}
        </Text>
      )}
      {(contributionChips(info).length > 0 || info.hasCode) && (
        <Flex gap="1" wrap="wrap" mt="1.5">
          {contributionChips(info).map((c, i) => (
            <TagChip key={`${i}-${c}`} color={PLUGIN_CHIP_COLOR.contribution}>
              {c}
            </TagChip>
          ))}
          {info.hasCode &&
            (perms.length ? (
              perms.map((p) => (
                <TagChip key={p} color={PLUGIN_CHIP_COLOR.permission} title={permissionChip(p, m!).title}>
                  {permissionChip(p, m!).text}
                </TagChip>
              ))
            ) : (
              <TagChip color={PLUGIN_CHIP_COLOR.runsCode}>Runs code</TagChip>
            ))}
        </Flex>
      )}
      {info.hasCode && m && <SecretLines info={info} on={on} />}
      <Flex align="flex-start" gap="2" mt="1.5" id={`${id}-msg`}>
        <Box flex="1" minW="0" fontSize={textPx(11.5)}>
          {uses?.path && (
            <Text color="fg.muted" truncate title={uses.path} data-tool="">
              Uses {uses.path}
            </Text>
          )}
          {info.overridesBuiltin && <Text color="fg.muted">Overrides the built-in plugin</Text>}
          {info.errors.map((e, i) => (
            <Flex key={`${i}-${e}`} align="center" gap="1.5" color="fg">
              <Box as="span" color="diff.removed.fg" display="inline-flex">
                <IconError size={12} />
              </Box>
              {e}
            </Flex>
          ))}
          {messages.map((t, i) => (
            <Text key={`${i}-${t}`} color={state === "failed" ? "diff.removed.fg" : "fg.muted"}>
              {t}
            </Text>
          ))}
          {shownWarnings.map((w, i) => (
            <Flex key={`${i}-${w}`} align="center" gap="1.5" color="fg.muted">
              <Box as="span" color="diff.changed.fg" display="inline-flex">
                <IconWarning size={12} />
              </Box>
              {w}
            </Flex>
          ))}
          {warnings.length > 2 && !more && (
            <Button size="2xs" variant="plain" color="fg.muted" px="0" onClick={() => setMore(true)}>
              Show {warnings.length - 2} more
            </Button>
          )}
        </Box>
        {state === "needs-review" && !masterOff && (
          <Button size="2xs" variant="ghost" onClick={onReview}>
            Review
          </Button>
        )}
        {state === "failed" && !masterOff && (
          <Button size="2xs" variant="ghost" onClick={() => restart(info.id)}>
            Restart
          </Button>
        )}
        {!info.builtin && (
          <Button size="2xs" variant="ghost" onClick={onRemove}>
            Remove
          </Button>
        )}
      </Flex>
    </Box>
  );
}

/** "Allow <name>" (D5): what the code is isolated from, what it asks for; Cancel is first in focus. */
function ConsentDialog({ info, review, onClose, onAllow }: { info: PluginInfo; review: boolean; onClose: () => void; onAllow: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const consents = usePlugins((s) => s.consents);
  const m = info.manifest!;
  const before = consents[info.id]?.permissions ?? [];
  const beforeHosts = consents[info.id]?.hosts ?? [];
  const isNew = (k: string) => review && !beforeHosts.includes(k);
  const perms = m.permissions ?? [];
  const backend = usePluginUi((s) => s.secrets[info.id]?.backend);
  const hosts = m.network?.hosts ?? [];
  const slots = m.network?.userHosts ?? [];
  const links = m.links ?? [];
  const linkLine = (slots.length ? (links.length === 1 ? `Opens links to ${links[0]} and your site in your browser` : "Opens links to these sites and your site in your browser") : links.length === 1 ? `Opens links to ${links[0]} in your browser` : "Opens links to these sites in your browser");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={review ? `Allow ${m.name} again` : `Allow ${m.name}`}
      initialFocusEl={cancel}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button ref={cancel} size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="accent" onClick={onAllow}>
            {review ? "Allow" : "Allow and turn on"}
          </Button>
        </Flex>
      }
    >
      {review && (
        <Box mb="3">
          <Alert status="warning" title="Its files changed since you allowed it." />
        </Box>
      )}
      <Text fontSize={textPx(12)} color="fg.subtle" mb="2">
        {m.name} {m.version}
        {m.author ? ` · by ${m.author}` : ""}
      </Text>
      <Text fontSize={textPx(13)} mb="3">
        {perms.includes("network") ? "Runs its own code, isolated from your files and the rest of the app." : "Runs its own code, isolated from your files, the network and the rest of the app."}
      </Text>
      {perms.length ? (
        <>
          <Text fontSize={textPx(12.5)} fontWeight="600" mb="1.5">
            It asks to:
          </Text>
          <Box as="ul" listStyleType="none" m="0" p="0" mb="3">
            {perms.includes("network") && (hosts.length > 0 || !slots.length) && (
              <ConsentRow icon={IconServer} line="Connect to these sites" hint="Through the app, over HTTPS. It can reach nothing else." fresh={review && (!before.includes("network") || hosts.some((h) => isNew(`net:${h}`)))} mono={hosts} />
            )}
            {perms.includes("network") &&
              slots.map((sl) => (
                <ConsentRow
                  key={`slot:${sl.id}`}
                  icon={IconServer}
                  line={
                    <>
                      Connect to a site you choose, ending in{" "}
                      {sl.suffixes.map((x, i) => (
                        <Fragment key={x}>
                          {i > 0 && " or "}
                          <Text as="code" fontFamily="mono">
                            {x}
                          </Text>
                        </Fragment>
                      ))}
                    </>
                  }
                  hint="You type it with your token. Through the app, over HTTPS. It can reach nothing else."
                  fresh={review && (!before.includes("network") || isNew(slotKey(sl)))}
                  mono={[]}
                />
              ))}
            {links.length > 0 && <ConsentRow icon={IconLink} line={linkLine} hint="Only when you open one of its links." fresh={links.some((h) => isNew(`link:${h}`))} mono={links.length > 1 ? links : []} />}
            {perms.includes("secrets") &&
              (m.secrets ?? []).map((d) => {
                const slot = slotOf(m, d);
                const them = d.username ? "them" : "it";
                return (
                  <ConsentRow
                    key={d.id}
                    icon={IconKey}
                    line={slot ? `Send your ${d.label}${d.username ? ` and ${d.username.label.toLowerCase()}` : ""} to the ${slot.label} you choose (${d.header} header)` : `Send your ${d.label}${d.username ? ` and ${d.username.label.toLowerCase()}` : ""} to ${(d.hosts ?? []).join(", ")} (${d.header} header)`}
                    hint={backend === "session" ? `Kept until the app quits: this computer has no keychain. The plugin's code never sees ${them}.` : `Kept in your system keychain. The plugin's code never sees ${them}.`}
                    fresh={isNew(secretKey(d))}
                    mono={[]}
                  />
                );
              })}
            {perms.filter((p) => p !== "network" && p !== "secrets").map((p) => {
              const t = PERMISSION_TEXT[p];
              const Icon = t.icon;
              return (
                <Box as="li" key={p} display="flex" gap="2" alignItems="flex-start" mb="1.5">
                  <Box as="span" mt="0.5" display="inline-flex">
                    <Icon size={14} />
                  </Box>
                  <Box>
                    <Text fontSize={textPx(12.5)}>
                      {t.line}{" "}
                      {review && !before.includes(p) && (
                        <TagChip color={PLUGIN_CHIP_COLOR.newPermission}>New</TagChip>
                      )}
                    </Text>
                    <Text fontSize={textPx(11.5)} color="fg.subtle">
                      {t.hint}
                    </Text>
                  </Box>
                </Box>
              );
            })}
          </Box>
        </>
      ) : (
        <Text fontSize={textPx(12.5)} mb="3">
          It asks for no permissions.
        </Text>
      )}
      {perms.includes("network") && perms.includes("editor:read") && (
        <Box mb="3">
          <Alert status="warning" title="It can send what it reads from the editor to these sites." />
        </Box>
      )}
      <Text fontSize={textPx(11.5)} color="fg.subtle">
        It can always add its commands, menu entries and status items, and show short notices.
      </Text>
    </Modal>
  );
}

function ConsentRow({ icon: Icon, line, hint, fresh, mono }: { icon: typeof IconFile; line: ReactNode; hint: string; fresh: boolean; mono: string[] }) {
  return (
    <Box as="li" display="flex" gap="2" alignItems="flex-start" mb="1.5">
      <Box as="span" mt="0.5" display="inline-flex">
        <Icon size={14} />
      </Box>
      <Box>
        <Text fontSize={textPx(12.5)}>
          {line} {fresh && <TagChip color={PLUGIN_CHIP_COLOR.newPermission}>New</TagChip>}
        </Text>
        {mono.map((h) => (
          <Text key={h} fontSize={textPx(12)} fontFamily="mono">
            {h}
          </Text>
        ))}
        <Text fontSize={textPx(11.5)} color="fg.subtle">
          {hint}
        </Text>
      </Box>
    </Box>
  );
}
