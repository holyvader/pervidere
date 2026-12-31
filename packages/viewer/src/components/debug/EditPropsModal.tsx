import type { GraphNode, LiveHook, LiveInstance, LiveValue } from "@pervidere/schema";
import { Alert, Button, FormField, HStack, Input, Modal, Select, Spinner, Stack, Switch, Text, Textarea } from "@pervidere/design-system";
import { useMemo, useState } from "react";
import { fieldFor, initialText, parseField, type PropField, type PropShape } from "../../lib/liveValues.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { ValueText } from "./ValueTree.tsx";

/*
 * Edit (Debug in the live preview): a form of the instance's props, then its state (useState /
 * useReducer hooks, a class's state), each edited by its type: a union of literals is a list of its
 * values, a boolean a switch, a number a number field, anything else JSON checked against the type's
 * properties as typed. Nothing reaches the page until Save, which sets what changed through React's
 * DevTools overrides; the parent's next render puts its own props back.
 */

/** A value as the enum list shows it: strings bare, the rest as JSON. */
const enumLabel = (v: string | number | boolean | null) => (typeof v === "string" ? v : JSON.stringify(v));

/** A state field's key in the form (apart from props' names). */
const stateKey = (index: number) => `\u0000state:${index}`;

interface Props {
  inst: number;
  node: GraphNode;
  live: LiveInstance;
  hooks: { hook: LiveHook; label: string; call?: string }[];
  /** The props' types (undefined while they load; [] when the checker can't answer). */
  shapes: PropShape[] | undefined;
  open: boolean;
  onClose: () => void;
  onApplied: (text: string) => void;
}

interface Item {
  key: string;
  field: PropField;
  /** A state field: its hook (none: a class's state). */
  state?: { hook?: number };
}

export function EditPropsModal({ inst, node, live: instance, hooks, shapes, open, onClose, onApplied }: Props) {
  const props = instance.props;
  const live = useMemo(() => new Map(props?.t === "object" ? props.entries : []), [props]);
  const defaults = useMemo(() => new Map((node.props ?? []).filter((p) => p.default !== undefined).map((p) => [p.name, p.default!])), [node.props]);
  const [showLib, setShowLib] = useState(false);
  const fields = useMemo(() => {
    const byName = new Map((shapes ?? []).map((s) => [s.name, s]));
    const own = (shapes ?? []).filter((s) => !s.from).map((s) => s.name);
    // set on the page but unknown to the checker (a spread, an untyped component), then a package's that aren't set
    const extra = [...live.keys()].filter((k) => !own.includes(k) && k !== "key");
    const lib = (shapes ?? []).filter((s) => s.from && !live.has(s.name)).map((s) => s.name);
    const make = (k: string): Item => ({ key: k, field: fieldFor(k, byName.get(k), live.get(k)) });
    return { main: [...own, ...extra].map(make), lib: lib.map(make) };
  }, [shapes, live]);
  // state: each useState / useReducer hook by its name, or a class's whole state (as JSON)
  const states = useMemo(() => {
    const out: (Item & { value: LiveValue })[] = [];
    for (const h of hooks) if (h.hook.kind === "state") out.push({ key: stateKey(h.hook.index), state: { hook: h.hook.index }, field: { ...fieldFor(h.label, undefined, h.hook.value), optional: false }, value: h.hook.value });
    if (instance.state) out.push({ key: stateKey(-1), state: {}, field: { ...fieldFor("state", undefined, instance.state), optional: false }, value: instance.state });
    return out;
  }, [hooks, instance.state]);
  const all = useMemo<Item[]>(() => [...fields.main, ...fields.lib, ...states], [fields, states]);
  const initial = useMemo(
    () => Object.fromEntries([...[...fields.main, ...fields.lib].map((x) => [x.key, initialText(x.field, live.get(x.key))]), ...states.map((s) => [s.key, initialText(s.field, s.value)])]) as Record<string, string>,
    [fields, states, live],
  );
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const textOf = (key: string) => texts[key] ?? initial[key] ?? "";
  const dirty = all.filter((x) => x.field.edit !== "readOnly" && texts[x.key] !== undefined && texts[x.key] !== initial[x.key]);
  const results = new Map(dirty.map((x) => [x.key, parseField(x.field, textOf(x.key))]));
  const invalid = [...results.values()].some((r) => "error" in r);
  const close = () => (dirty.length && !leaving ? setLeaving(true) : onClose());

  const save = async () => {
    const bridge = usePreviewDebug.getState().bridge;
    if (!bridge) return setError("The live preview isn't connected");
    const set: Record<string, unknown> = {};
    const remove: string[] = [];
    const stateSets: { hook?: number; value: unknown }[] = [];
    for (const x of dirty) {
      const r = results.get(x.key)!;
      if (x.state) {
        if ("value" in r) stateSets.push({ hook: x.state.hook, value: r.value });
      } else if ("value" in r) set[x.key] = r.value;
      else if ("unset" in r) remove.push(x.key);
    }
    setSaving(true);
    setError(undefined);
    let err: string | undefined;
    if (Object.keys(set).length || remove.length) err = await bridge.setProps(inst, set, remove).catch((e: Error) => e.message);
    for (const s of stateSets) if (!err) err = await bridge.setState(inst, s.hook, s.value).catch((e: Error) => e.message);
    setSaving(false);
    if (err) return setError(err);
    const nProps = Object.keys(set).length + remove.length;
    const what = [nProps ? `${nProps} prop${nProps === 1 ? "" : "s"}` : "", stateSets.length ? `${stateSets.length} state value${stateSets.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
    onApplied(`Applied ${what}.${nProps ? " Props stay until its parent renders it again." : ""}`);
    setTexts({});
    onClose();
  };

  const row = ({ key, field: f, state }: Item) => {
    const r = results.get(key);
    const err = r && "error" in r ? r.error : undefined;
    const edited = texts[key] !== undefined && texts[key] !== initial[key];
    const setText = (v: string) => setTexts((t) => ({ ...t, [key]: v }));
    const def = state ? undefined : defaults.get(f.name);
    const label = (
      <span className="pv-live__flabel">
        <span className="pv-live__fname">{f.name}</span>
        {f.optional && <span className="pv-live__fopt">?</span>}
        <span className="pv-live__ftype">{f.type}</span>
        {def !== undefined && <span className="pv-live__ftype">= {def}</span>}
        {edited && <span className="pv-live__badge pv-live__badge--edited">edited</span>}
      </span>
    );
    const hint = f.edit === "readOnly" ? f.why : f.docs;
    const unsetText = def !== undefined ? `not set (default ${def})` : "not set";
    let control;
    if (f.edit === "readOnly") {
      const v = state ? states.find((s) => s.key === key)?.value : live.get(f.name);
      control = <div className="pv-live__fro">{v ? <ValueText value={v} /> : <span className="pv-live__v pv-live__v--kw">undefined</span>}</div>;
    } else if (f.edit === "boolean") {
      control = (
        <HStack gap="2">
          <Switch label={f.name} checked={textOf(key) === "true"} onCheckedChange={(c) => setText(String(c))} />
          <Text fontSize="xs" color="fg.muted">
            {textOf(key) || unsetText}
          </Text>
        </HStack>
      );
    } else if (f.edit === "enum") {
      control = (
        <Select
          label={f.name}
          size="sm"
          value={textOf(key)}
          onValueChange={setText}
          options={[...(f.optional || !textOf(key) ? [{ value: "", label: `(${unsetText})` }] : []), ...f.values.map((v) => ({ value: JSON.stringify(v), label: enumLabel(v) }))]}
        />
      );
    } else if (f.edit === "json") {
      control = <Textarea aria-label={f.name} size="sm" fontFamily="code" fontSize="xs" rows={Math.min(8, Math.max(2, textOf(key).split("\n").length))} value={textOf(key)} onChange={(e) => setText(e.currentTarget.value)} spellCheck={false} placeholder={f.optional ? unsetText : "JSON"} />;
    } else {
      control = <Input aria-label={f.name} size="sm" type={f.edit === "number" ? "number" : "text"} value={textOf(key)} onChange={(e) => setText(e.currentTarget.value)} placeholder={f.optional ? unsetText : undefined} fontFamily={f.edit === "number" ? "mono" : undefined} />;
    }
    return (
      <FormField key={key} label={label} hint={hint} error={err} readOnly={f.edit === "readOnly"}>
        {control}
      </FormField>
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && close()}
      size="md" resizeId="edit-props"
      title={`Edit ${node.name}`}
      description="Applied on Save. Props stay until its parent renders it again."
      footer={
        leaving ? (
          <HStack w="full" gap="2">
            <Text fontSize="sm" flex="1">
              Discard {dirty.length} change{dirty.length === 1 ? "" : "s"}?
            </Text>
            <Button size="sm" variant="ghost" onClick={() => setLeaving(false)}>
              Keep editing
            </Button>
            <Button size="sm" colorPalette="red" onClick={onClose}>
              Discard
            </Button>
          </HStack>
        ) : (
          <HStack w="full" gap="2">
            <Text fontSize="xs" color="fg.muted" flex="1">
              {dirty.length ? `${dirty.length} changed` : "Nothing changed yet"}
            </Text>
            <Button size="sm" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={!dirty.length || invalid || saving} loading={saving}>
              Save
            </Button>
          </HStack>
        )
      }
    >
      <Stack gap="3">
        {error && (
          <Alert status="error" title="Couldn't apply the changes">
            {error}
          </Alert>
        )}
        {shapes === undefined && (
          <HStack gap="2" color="fg.muted" fontSize="xs">
            <Spinner size="xs" /> Reading the prop types…
          </HStack>
        )}
        <div className="pv-live__fsection">Props</div>
        {!fields.main.length && shapes !== undefined && (
          <Text fontSize="sm" color="fg.muted">
            This component takes no props of its own.
          </Text>
        )}
        {fields.main.map(row)}
        {fields.lib.length > 0 &&
          (showLib ? (
            fields.lib.map(row)
          ) : (
            <Button size="xs" variant="ghost" alignSelf="start" onClick={() => setShowLib(true)}>
              Show {fields.lib.length} more from {[...new Set(fields.lib.map((x) => x.field.from))].join(", ")}
            </Button>
          ))}
        {states.length > 0 && (
          <>
            <div className="pv-live__fsection">State</div>
            {states.map(row)}
          </>
        )}
      </Stack>
    </Modal>
  );
}
