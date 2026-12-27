import { Box, Flex, FormField, Input, Select, SwitchField, Text, textPx } from "@pervidere/design-system";
import { type FlowFileEventKind, type FlowFiles, type FlowFilesPreview, type FlowMeasure, flowFilesProblem, type LoopNode } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { EVENTS } from "../../lib/flowEvents.ts";
import { AFTERS, MEASURES, previewFiles } from "../../lib/flowFiles.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";

const HINT = "From the project's folder. * stands for any name, ** for any folders inside.";
/** An event about files: where, when it is looked at, a limit; and what is there now, as you type. */
export function FilesStep({ id, on, files: f }: { id: string; on: FlowFileEventKind; files: FlowFiles }) {
  const put = (p: Partial<FlowFiles>) => useLoopEditor.getState().patchStep(id, { files: Object.fromEntries(Object.entries({ ...f, ...p }).filter(([, v]) => v !== undefined)) } as Partial<LoopNode>);
  const folder = on === "folderAdded";
  const [which, hint] = folder ? ["Which folders", HINT] : on === "importCycle" ? ["In which files", "Circles through these files or folders. ** is everywhere."] : on === "packageAdded" ? ["Which package.json", "Give the path of one, or ** for all of them."] : on === "apiChanged" ? ["Which files", "The files other code goes through, such as src/features/*/index.ts. What they re-export counts too."] : ["Which files", HINT];
  return (
    <Flex direction="column" gap="2.5" data-loop-event={on}>
      <Text fontSize={textPx(12.5)} lineHeight={textPx(19)} color="fg.muted">
        {EVENTS[on].about}
      </Text>
      <FormField label={which} hint={hint}>
        <Input size="sm" fontFamily="mono" aria-label={which} value={f.where} maxLength={200} spellCheck={false} onChange={(e) => put({ where: e.target.value.trimStart() })} />
      </FormField>
      {on === "fileOver" && (
        <Flex gap="2">
          <Box flex="2">
            <FormField label="Count">
              <Select size="sm" label="Count" value={f.measure ?? "lines"} onValueChange={(v) => put({ measure: v as FlowMeasure, limit: MEASURES.find((m) => m.value === v)!.limit })} options={MEASURES.map(({ value, label }) => ({ value, label }))} />
            </FormField>
          </Box>
          <Box flex="1">
            <FormField label="At most">
              <Input size="sm" type="number" min={1} max={100000} aria-label="At most" value={f.limit || ""} onChange={(e) => put({ limit: Math.trunc(Number(e.target.value)) || 0 })} />
            </FormField>
          </Box>
        </Flex>
      )}
      {on === "importCycle" && (
        <FormField label="Between">
          <Select size="sm" label="Between" value={f.folders ? "folders" : "files"} onValueChange={(v) => put({ folders: v === "folders" || undefined })} options={[{ value: "files", label: "Files" }, { value: "folders", label: "Folders" }]} />
        </FormField>
      )}
      <Preview on={on} files={f} />
      <FormField label="Look when">
        <Select size="sm" label="Look when" value={f.after} onValueChange={(v) => put({ after: v as FlowFiles["after"] })} options={AFTERS.map(({ value, label }) => ({ value, label }))} />
      </FormField>
      {on === "packageAdded" && <SwitchField label="Count devDependencies too" checked={!!f.dev} onCheckedChange={(v) => put({ dev: v || undefined })} />}
      {folder && <SwitchField label="Only folders with no contract" checked={!!f.uncovered} onCheckedChange={(v) => put({ uncovered: v || undefined })} />}
      <Text fontSize={textPx(12.5)} lineHeight={textPx(19)} color="fg.muted">
        {f.after === "turn" ? "All the files of that work start the flow once, and the next step gets their list. What you change by hand, and what a flow does, never starts it." : "The files that commit or push holds start the flow once, and the next step gets their list."}
      </Text>
    </Flex>
  );
}

function Preview({ on, files }: { on: FlowFileEventKind; files: FlowFiles }) {
  const root = useLoopEditor((s) => s.open);
  const [found, setFound] = useState<{ key: string; p?: FlowFilesPreview; error?: string }>();
  const { where, measure, limit, folders, dev } = files;
  const bad = flowFilesProblem(on, files);
  const key = JSON.stringify([root, on, where, measure, limit, folders, dev]);
  useEffect(() => {
    if (!root || bad) return;
    const gone = new AbortController();
    const t = setTimeout(() => {
      previewFiles(root, { on, where, after: "turn", ...(measure ? { measure, limit: limit! } : {}), ...(folders ? { folders } : {}), ...(dev ? { dev } : {}) }, gone.signal).then(
        (p) => setFound({ key, p }),
        (e: Error) => !gone.signal.aborted && setFound({ key, error: e.message }),
      );
    }, 300);
    return () => (clearTimeout(t), gone.abort());
  }, [root, bad, key, on, where, measure, limit, folders, dev]);
  const what = on === "folderAdded" ? "folder" : "file";
  const p = found?.key === key ? found.p : undefined;
  const cycles = p?.cycles;
  const packages = p?.packages ?? p?.exports;
  const list = cycles ? cycles.slice(0, 5).map((c) => c.map((x) => x || "(the project's folder)").join(" → ")) : packages ? packages.slice(0, 5).map((x) => `${x.file}: ${x.count}`) : p?.over ? p.over.slice(0, 5).map((o) => `${o.file}: ${o.now}${o.name ? ` (${o.name})` : ""}`) : p?.files;
  const more = p ? (cycles ? cycles.length : p.over ? p.over.length : p.total) - (list?.length ?? 0) : 0;
  return (
    <Box bg="bg.subtle" rounded="l2" px="3" py="2" fontSize={textPx(12.5)} lineHeight={textPx(20)} data-files-now="" aria-live="polite">
      <Text fontWeight="medium">
        {bad ? "Nothing to look for yet" : found?.key === key && found.error ? found.error : !p ? "Looking…" : cycles ? (cycles.length ? `${cycles.length === 50 ? "50 or more" : cycles.length} ${cycles.length === 1 ? "circle" : "circles"} there already` : "No circles there now") : packages ? p?.exports ? (packages.length ? `${packages.length === 50 ? "50 or more" : packages.length} ${packages.length === 1 ? "file" : "files"} there now, with this many exports` : "No file there now") : `${packages.length} package.json ${packages.length === 1 ? "file" : "files"} there now, with this many packages` : p.over ? `${p.total} ${p.total === 1 ? "file" : "files"} there now, ${p.over.length === 100 ? "100 or more" : p.over.length} over the limit` : p.total ? `${p.total} ${what}${p.total === 1 ? "" : "s"} there now` : `No ${what} there now`}
      </Text>
      {bad ? (
        <Text color="fg.muted">{bad}</Text>
      ) : (
        list?.map((l) => (
          <Text key={l} color="fg.muted" fontFamily="mono" fontSize={textPx(11.5)} overflowWrap="anywhere">
            {l}
          </Text>
        ))
      )}
      {more > 0 && <Text color="fg.muted">and {more} more</Text>}
      {!!cycles?.length && <Text color="fg.muted">These don't start the flow: only a new one does.</Text>}
      {!!p?.over?.length && <Text color="fg.muted">These don't start the flow: only a file that goes over the limit does.</Text>}
    </Box>
  );
}
