import type { GraphNode, LiveInstance } from "@pervidere/schema";
import { ActionIconButton, Button, HStack, type MenuEntry, Text } from "@pervidere/design-system";
import { IconBack, IconDebug, IconEdit, IconForward } from "@pervidere/design-system/icons";
import { useState } from "react";
import { labelHooks, renderReasons } from "../../lib/liveValues.ts";
import { editableWhy, usePreviewDebug } from "../../lib/previewDebug.ts";
import { Section } from "../Section.tsx";
import { menuOn } from "../../lib/menuHost.ts";
import { editLiveProps, turnDebugOn } from "../../lib/liveProps.ts";
import { groups } from "../menus/menuParts.ts";
import { ValueRow } from "./ValueTree.tsx";
import "./debug.css";

/*
 * The details' Live values (Debug on in the live preview, the element shown on the page): one of its
 * instances (‹ 1 of 3 ›), how often it rendered and why it did last time (props, state, a context, its
 * parent), its props, its hooks (named from the scanner's list), the contexts it reads, or a class's
 * state. Edit props… opens the form (EditPropsHost: props and state, applied on Save). Debug off and
 * the component on the page: a row that turns it on; Debug on and it's not on the page: a line says so.
 */

export function LiveValuesSection({ node }: { node: GraphNode }) {
  const on = usePreviewDebug((s) => s.on);
  const watched = usePreviewDebug((s) => s.watched);
  const onPage = usePreviewDebug((s) => s.onPage.length);
  const previewOpen = usePreviewDebug((s) => !!s.bridge);
  const values = usePreviewDebug((s) => s.values);
  const applied = usePreviewDebug((s) => s.applied);
  const [pick, setPick] = useState(0);
  const at = Math.min(pick, Math.max(watched.length - 1, 0));
  const inst = watched[at];
  const live: LiveInstance | undefined = inst === undefined ? undefined : values[inst];
  // Debug off, the component on the page: how to see and edit its live props
  if (!on) return onPage ? <DebugOffRow /> : null;
  if (inst === undefined) return previewOpen ? <NotOnPageRow name={node.name} /> : null;

  const changed = new Set(live?.changed ?? []);
  const changedHooks = new Set(live?.changedHooks ?? []);
  const overridden = new Set(live?.overridden ?? []);
  const hooks = live?.hooks ? labelHooks(live.hooks, node.hooksUsed) : [];
  const reasons = live && !live.server ? renderReasons(live, hooks) : undefined;
  const hasProps = live?.props?.t === "object" && live.props.entries.length > 0;
  const editable = !!live && editableWhy(live, hooks) === true;
  const step = (d: number) => setPick((at + d + watched.length) % watched.length);
  const edit = () => editLiveProps(node.id, inst);
  const metaMenu = (): MenuEntry[] =>
    groups(
      [
        ...(editable ? [{ type: "item" as const, value: "edit", label: "Edit props…", icon: <IconEdit size={14} />, onSelect: edit }] : []),
        ...(watched.length > 1
          ? [
              { type: "item" as const, value: "prev", label: "Previous instance on the page", icon: <IconBack size={14} />, onSelect: () => step(-1) },
              { type: "item" as const, value: "next", label: "Next instance on the page", icon: <IconForward size={14} />, onSelect: () => step(1) },
            ]
          : []),
      ],
      [{ type: "item", value: "debug-off", label: "Turn off Debug in the Live preview", icon: <IconDebug size={14} />, onSelect: () => usePreviewDebug.getState().setOn(false) }],
    );
  // in the body, not the section's header (that's a button: no buttons inside it)
  const switcher =
    watched.length > 1 ? (
      <HStack gap="0.5" className="pv-live__switch">
        <Text fontSize="2xs" color="fg.muted" mr="auto">
          Instance on the page
        </Text>
        <ActionIconButton label="Previous instance on the page" icon={<IconBack />} size="2xs" onClick={() => step(-1)} />
        <Text fontSize="2xs" color="fg.muted" minW="9" textAlign="center">
          {at + 1} of {watched.length}
        </Text>
        <ActionIconButton label="Next instance on the page" icon={<IconForward />} size="2xs" onClick={() => step(1)} />
      </HStack>
    ) : null;
  return (
    <Section id="LiveValues" title="Live values" count={watched.length > 1 ? watched.length : undefined}>
      {switcher}
      {!live ? (
        <Text fontSize="xs" color="fg.muted">
          Reading the page…
        </Text>
      ) : (
        <div className="pv-live" role="tree" aria-label="Live values">
          <div className="pv-live__meta" data-menu tabIndex={-1} onContextMenu={menuOn(metaMenu)}>
            <div className="pv-live__meta-top">
              {live.server ? (
                <span>
                  Rendered on the server <span className="pv-live__since">(no render count, hooks or state here)</span>
                </span>
              ) : (
                <span>
                  Rendered <b>{live.renders}</b> time{live.renders === 1 ? "" : "s"} <span className="pv-live__since">since Debug was turned on</span>
                </span>
              )}
              {editable && (
                <Button size="2xs" variant="outline" ml="auto" flexShrink={0} onClick={edit}>
                  <IconEdit size={12} /> Edit props…
                </Button>
              )}
            </div>
            {live.readOnly && <div className="pv-live__readonly">{live.readOnly}</div>}
            {reasons && <div className="pv-live__why">Last render: {reasons}</div>}
            {applied?.inst === inst && (
              <div className="pv-live__applied" role="status">
                {applied.text}
              </div>
            )}
          </div>
          <div className="pv-live__head">Props</div>
          {hasProps && live.props?.t === "object" ? (
            live.props.entries.map(([k, v]) => (
              <ValueRow
                key={k}
                inst={inst}
                path={{ section: "props", keys: [k] }}
                label={k}
                value={v}
                depth={0}
                badges={
                  <>
                    {changed.has(k) && (
                      <span className="pv-live__badge pv-live__badge--changed" title={v.t === "function" ? "A new function in the last render (written inline in the parent?): it makes this render even when nothing else changed" : "Changed in the last render"}>
                        {v.t === "function" ? "new function" : "changed"}
                      </span>
                    )}
                    {overridden.has(k) && <span className="pv-live__badge pv-live__badge--edited" title="Set with Edit: stays until the parent renders it again">edited</span>}
                  </>
                }
              />
            ))
          ) : (
            <div className="pv-live__row pv-live__row--note">{live.props ? "No props" : "Not sent by the page"}</div>
          )}
          {hooks.length > 0 && (
            <>
              <div className="pv-live__head">Hooks</div>
              {hooks.map(({ hook, label, call }, i) => (
                <ValueRow
                  key={hook.index}
                  inst={inst}
                  path={{ section: "hooks", keys: [i] }}
                  label={label}
                  value={hook.value}
                  depth={0}
                  badges={
                    <>
                      <span className="pv-live__badge" title={call ? `${call} (hook ${hook.index + 1})` : `Hook ${hook.index + 1}, by its shape: React keeps no names`}>
                        {call ?? hook.kind}
                      </span>
                      {changedHooks.has(hook.index) && <span className="pv-live__badge pv-live__badge--changed" title="Its state changed in the last render">changed</span>}
                    </>
                  }
                />
              ))}
            </>
          )}
          {live.contexts && live.contexts.length > 0 && (
            <>
              <div className="pv-live__head">Context</div>
              {live.contexts.map((c, i) => (
                <ValueRow
                  key={i}
                  inst={inst}
                  path={{ section: "contexts", keys: [i] }}
                  label={c.name}
                  value={c.value}
                  depth={0}
                  badges={live.contextChanged ? <span className="pv-live__badge" title="A context it reads changed in the last render">read</span> : undefined}
                />
              ))}
            </>
          )}
          {live.state && (
            <>
              <div className="pv-live__head">State</div>
              <ValueRow inst={inst} path={{ section: "state", keys: [] }} label="state" value={live.state} depth={0} defaultOpen badges={changedHooks.has(-1) ? <span className="pv-live__badge pv-live__badge--changed">changed</span> : undefined} />
            </>
          )}
        </div>
      )}
    </Section>
  );
}

/** Debug off, the component on the page: the way to its live props. */
function DebugOffRow() {
  const menu = (): MenuEntry[] => [{ type: "item", value: "debug-on", label: "Turn on Debug in the Live preview", icon: <IconDebug size={14} />, onSelect: turnDebugOn }];
  return (
    <Section id="LiveValuesOff" title="Live values" defaultOpen={false} summary="Debug is off">
      <HStack gap="2" className="pv-live__off" data-menu tabIndex={-1} onContextMenu={menuOn(menu)}>
        <Text fontSize="xs" color="fg.muted" flex="1">
          Turn on Debug in Live preview to see and edit live props
        </Text>
        <Button size="2xs" variant="outline" flexShrink={0} onClick={turnDebugOn}>
          <IconDebug size={12} /> Turn on Debug
        </Button>
      </HStack>
    </Section>
  );
}

/** Debug on, the preview open, the component not on its page. */
function NotOnPageRow({ name }: { name: string }) {
  const menu = (): MenuEntry[] => [{ type: "item", value: "debug-off", label: "Turn off Debug in the Live preview", icon: <IconDebug size={14} />, onSelect: () => usePreviewDebug.getState().setOn(false) }];
  return (
    <Section id="LiveValuesOff" title="Live values" defaultOpen={false} summary="not on the page now">
      <Text fontSize="xs" color="fg.muted" className="pv-live__off" data-menu tabIndex={-1} onContextMenu={menuOn(menu)}>
        {name} isn't on the page in the Live preview now: open a page that shows it to see and edit its live props.
      </Text>
    </Section>
  );
}
