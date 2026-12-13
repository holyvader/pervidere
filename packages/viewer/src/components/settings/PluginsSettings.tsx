import { ActionIconButton, Alert, Box, Button, EmptyState, Flex, Modal, Spinner, StateDot, type DotState, Switch, SwitchField, TagChip, Text, textPx } from "@rae/design-system";
import { IconCopy, IconEdit, IconError, IconFile, IconPlugin, IconRescan, IconWarning } from "@rae/design-system/icons";
import type { PluginInfo, PluginPermission } from "@rae/schema/plugins";
import { useEffect, useRef, useState } from "react";
import { load, restart, resume, setMasterOff, setOn, stateOf, usePlugins } from "../../lib/plugins.ts";
import { useExplorer } from "../../store.ts";

/*
 * Settings › Plugins (F2, design §1): the master switch, the plugins folder, at most one banner, and
 * one row per plugin (by id; a state change never reorders) with what it adds, what it asks for, its
 * state in words, its switch and the buttons that apply. Turning on a plugin with code asks first
 * (the consent dialog); a changed one asks again (Review).
 */

const PERMISSION_TEXT: Record<PluginPermission, { chip: string; line: string; hint: string; icon: typeof IconFile }> = {
  "editor:read": { chip: "Reads the editor", line: "Read the file open in the editor", hint: "Its path, language, selection and text.", icon: IconFile },
  "editor:write": { chip: "Edits the editor", line: "Change the text in the editor", hint: "Only when you run one of its commands. You save; it never writes to disk.", icon: IconEdit },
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
    ...(c.themes?.length ? [plural(c.themes.length, "theme")] : []),
    ...(c.languages ?? []).map((l) => l.label),
    ...(c.commands?.length ? [plural(c.commands.length, "command")] : []),
    ...(c.menus?.["editor/context"]?.length ? [plural(c.menus["editor/context"].length, "menu entry", "menu entries")] : []),
    ...(c.statusItems?.length ? [plural(c.statusItems.length, "status item")] : []),
  ];
}

export function PluginsSettings() {
  const list = usePlugins((s) => s.list);
  const loading = usePlugins((s) => s.loading);
  const error = usePlugins((s) => s.error);
  const masterOff = usePlugins((s) => s.masterOff);
  const paused = usePlugins((s) => s.paused);
  const [slowLoad, setSlowLoad] = useState(false);
  const [asking, setAsking] = useState<{ info: PluginInfo; review: boolean }>();
  const [said, setSaid] = useState<string>();
  // a cancelled dialog: the switch is drawn again off (it moved on its own when clicked)
  const [cancels, setCancels] = useState(0);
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
  const toggle = (info: PluginInfo, on: boolean) => {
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
  return (
    <Box px="5" pb="4">
      <SwitchField checked={masterOff} onCheckedChange={setMasterOff} label="Turn all plugins off" hint="Nothing from any plugin is applied or started." px="0" />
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
      </Flex>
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
          <Button size="xs" variant="outline" onClick={copy}>
            Copy path
          </Button>
        </EmptyState>
      )}
      {list && list.plugins.length > 0 && (
        <Box role="list" aria-label="Installed plugins" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg" mt="2">
          {list.plugins.map((p, i) => (
            <PluginRow key={p.id} info={p} first={i === 0} redraw={cancels} masterOff={masterOff} onToggle={(on) => toggle(p, on)} onReview={() => setAsking({ info: p, review: true })} />
          ))}
        </Box>
      )}
      {asking && (
        <ConsentDialog
          info={asking.info}
          review={asking.review}
          onClose={() => (setAsking(undefined), setCancels((n) => n + 1))}
          onAllow={() => {
            setOn(asking.info.id, true);
            setSaid(`${asking.info.manifest?.name ?? asking.info.id} is on`);
            setAsking(undefined);
          }}
        />
      )}
    </Box>
  );
}

function PluginRow({ info, first, redraw, masterOff, onToggle, onReview }: { info: PluginInfo; first: boolean; redraw: number; masterOff: boolean; onToggle: (on: boolean) => void; onReview: () => void }) {
  const consents = usePlugins((s) => s.consents);
  const runtime = usePlugins((s) => s.runtime);
  const paused = usePlugins((s) => s.paused);
  const found = usePlugins((s) => s.found[info.id]);
  const slow = usePlugins((s) => s.slow[info.id]);
  const dropped = usePlugins((s) => s.dropped[info.id]);
  const [more, setMore] = useState(false);
  const { state, reason } = stateOf(info, { consents, runtime, paused });
  const m = info.manifest;
  const name = m?.name ?? info.id;
  const st = STATE_TEXT[state]!;
  const on = !!consents[info.id]?.on;
  const disabled = state === "invalid" || state === "incompatible" || masterOff;
  const messages =
    state === "failed"
      ? [reason ?? "Failed"]
      : state === "needs-review"
        ? [reason === "permission" ? "Asks for a new permission" : "Changed since you allowed it"]
        : state === "paused"
          ? ["Not started: the app closed while starting plugins"]
          : state === "incompatible"
            ? ["Needs a newer React App Explorer"]
            : [];
  const warnings = [...info.warnings, ...(found ?? []), ...(slow ? [slow] : []), ...(dropped?.messages ? [`${plural(dropped.messages, "message")} dropped (over 256 KB)`] : []), ...(dropped?.notices ? [`${plural(dropped.notices, "notice")} not shown`] : [])];
  const shownWarnings = more ? warnings : warnings.slice(0, 2);
  const perms = m?.permissions ?? [];
  const id = `rae-plugin-${info.id}`;
  return (
    <Box role="listitem" aria-label={name} px="3.5" py="3" borderTopWidth={first ? "0" : "1px"} borderColor="border" opacity={masterOff ? 0.6 : 1}>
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
        <Flex ml="auto" align="center" gap="1.5" id={`${id}-state`}>
          {st.dot && <StateDot state={st.dot} size={6} spin={state === "starting"} />}
          <Text fontSize={textPx(11.5)} color={st.color}>
            {st.text}
            {masterOff ? " · all off" : ""}
          </Text>
        </Flex>
        <Switch key={redraw} size="sm" checked={on && !disabled} disabled={disabled} label={`Turn ${name} on`} describedBy={`${id}-state ${id}-msg`} onCheckedChange={onToggle} />
      </Flex>
      {m?.description && (
        <Text fontSize={textPx(12)} color="fg.muted" lineClamp={2} mt="0.5">
          {m.description}
        </Text>
      )}
      {(contributionChips(info).length > 0 || info.hasCode) && (
        <Flex gap="1" wrap="wrap" mt="1.5">
          {contributionChips(info).map((c) => (
            <TagChip key={c} color="kind.module">
              {c}
            </TagChip>
          ))}
          {info.hasCode &&
            (perms.length ? (
              perms.map((p) => (
                <TagChip key={p} color="diff.changed">
                  {PERMISSION_TEXT[p].chip}
                </TagChip>
              ))
            ) : (
              <TagChip color="kind.module">Runs code</TagChip>
            ))}
        </Flex>
      )}
      <Flex align="flex-start" gap="2" mt="1.5" id={`${id}-msg`}>
        <Box flex="1" minW="0" fontSize={textPx(11.5)}>
          {info.errors.map((e) => (
            <Flex key={e} align="center" gap="1.5" color="fg">
              <Box as="span" color="diff.removed.fg" display="inline-flex">
                <IconError size={12} />
              </Box>
              {e}
            </Flex>
          ))}
          {messages.map((t) => (
            <Text key={t} color={state === "failed" ? "diff.removed.fg" : "fg.muted"}>
              {t}
            </Text>
          ))}
          {shownWarnings.map((w) => (
            <Flex key={w} align="center" gap="1.5" color="fg.muted">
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
  const perms = m.permissions ?? [];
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
        Runs its own code, isolated from your files, the network and the rest of the app.
      </Text>
      {perms.length ? (
        <>
          <Text fontSize={textPx(12.5)} fontWeight="600" mb="1.5">
            It asks to:
          </Text>
          <Box as="ul" listStyleType="none" m="0" p="0" mb="3">
            {perms.map((p) => {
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
                        <TagChip color="diff.changed">New</TagChip>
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
      <Text fontSize={textPx(11.5)} color="fg.subtle">
        It can always add its commands, menu entries and status items, and show short notices.
      </Text>
    </Modal>
  );
}
