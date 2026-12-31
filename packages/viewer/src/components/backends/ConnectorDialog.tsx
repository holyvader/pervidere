import { Alert, Box, Button, Flex, FormField, Input, Modal, ModalActions, SearchSelect, Select, Spinner, Text } from "@pervidere/design-system";
import type { Connector } from "@pervidere/schema";
import { useEffect, useMemo, useState } from "react";
import { endpointKey, endpointsOf } from "../../graph/backendMatch.ts";
import { seenOf, suggestFrom } from "../../graph/connectors.ts";
import { folderOf, loadBackends, readBackend, readDirOf, useBackends } from "../../lib/backends.ts";
import { closeConnector, type ConnectorAsk, saveConnectors, useConnectors, withConnector } from "../../lib/connectors.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useExplorer } from "../../store.ts";
import { connectorDialogEntries } from "./backendMenus.tsx";

/*
 * Sets by hand what a request is, where the code doesn't tell (a connector, `.pervidere/connectors.json`): the
 * function it hangs on, the request, and the backend and endpoint that answer it. No assistant is asked.
 */

export function ConnectorHost() {
  const dialog = useConnectors((s) => s.dialog);
  return dialog ? <ConnectorDialog key={`${dialog.root}|${dialog.way.at(-1)?.name}`} ask={dialog} /> : null;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((m) => ({ value: m, label: m }));
const BY_ADDRESS = "\0address";
const small = { fontSize: "note", color: "fg.muted" } as const;

function ConnectorDialog({ ask }: { ask: ConnectorAsk }) {
  const { root, way, was } = ask;
  const snapshot = useExplorer((s) => s.snapshot);
  const list = useBackends((s) => s.lists[root]);
  const folders = useBackends((s) => s.folders);
  const sender = way.at(-1)!;
  // where it hangs: the nearest function only one place calls, unless it's being changed
  const first = useMemo(() => was?.from.name ?? suggestFrom(way.map((w) => ({ id: w.name })), (s) => way.find((w) => w.name === s.id)?.callers ?? 0)?.id ?? sender.name, [was, way, sender]);
  const [from, setFrom] = useState(first);
  const [method, setMethod] = useState(was?.request.method ?? "GET");
  const [path, setPath] = useState(was?.request.path ?? "");
  const [backend, setBackend] = useState(was?.backend ?? BY_ADDRESS);
  const [endpoint, setEndpoint] = useState(was?.endpoint ?? "");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => void loadBackends(root), [root]);
  const chosen = list?.backends.find((b) => b.name === backend);
  const dir = chosen && folderOf(root, chosen, { folders, lists: { [root]: list } });
  const repo = useBackends((s) => (chosen && dir ? s.repos[readDirOf(dir, chosen)] : undefined));
  useEffect(() => {
    if (chosen && dir) void readBackend(dir, chosen);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the backend, or its copy, is another
  }, [chosen?.name, dir]);
  const endpoints = useMemo(() => (repo?.snapshot ? endpointsOf(repo.snapshot).map((e) => ({ value: endpointKey(e), label: endpointKey(e), detail: repo.snapshot!.nodes[e.id]?.filePath })) : []), [repo?.snapshot]);
  const pick = (key: string) => {
    setEndpoint(key);
    const [m, ...rest] = key.split(" ");
    // (the endpoint says the request, unless one was typed)
    if (m && m !== "ALL") setMethod(m);
    if (!path.trim() || path === was?.request.path || endpoints.some((e) => e.value.split(" ").slice(1).join(" ") === path)) setPath(rest.join(" "));
  };
  const hangs = way.find((w) => w.name === from) ?? sender;
  const ready = !!path.trim() && !/\s/.test(path.trim()) && !!snapshot;
  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const place = { file: hangs.file, name: hangs.name };
    const seen = seenOf(snapshot!, place);
    const c: Connector = {
      from: place,
      sends: { file: sender.file, name: sender.name },
      request: { method, path: path.trim() },
      ...(chosen ? { backend: chosen.name } : {}),
      ...(chosen && endpoint ? { endpoint } : {}),
      by: "hand",
      state: "confirmed",
      ...(seen ? { seen } : {}),
    };
    const error = await saveConnectors(root, (all) => withConnector(all, c, was), snapshot ?? undefined);
    setBusy(false);
    if (error) setProblem(error);
    else closeConnector();
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeConnector()}
      title={was ? "Change what this request is" : "Set what this request is"}
      description={`The code of ${sender.name} doesn't tell which request it sends`}
      size="md" resizeId="connector"
      onContextMenu={(e) => openMenu(e, connectorDialogEntries(`${method} ${path.trim()}`, endpoint), "Connector")}
    >
      <Flex
        direction="column"
        gap="3"
        data-connector-form=""
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void save();
          }
        }}
      >
        <FormField label="For calls made from" hint="The function in which it's always this one request. The ones under it are shared by other requests">
          <Select size="sm" label="For calls made from" value={from} onValueChange={setFrom} options={way.map((w) => ({ value: w.name, label: w.name, detail: w.file }))} />
        </FormField>
        <FormField label="Backend" hint={list?.backends.length ? "The one that answers it. Without one, its address says which" : "This project has no backends yet: add one from the request's menu to go on into its code"}>
          <Select size="sm" label="Backend" value={backend} onValueChange={(v) => (setBackend(v), setEndpoint(""))} options={[{ value: BY_ADDRESS, label: "By its address" }, ...(list?.backends ?? []).map((b) => ({ value: b.name, label: b.name }))]} />
        </FormField>
        {chosen && (
          <FormField label="Endpoint" hint={dir ? "Picking one fills in the request" : `${chosen.name} isn't on this computer, so its endpoints can't be listed. The request below still works`}>
            {repo?.state === "reading" && !repo.snapshot ? (
              <Flex align="center" gap="2" {...small}>
                <Spinner size="xs" /> Reading {chosen.name}…
              </Flex>
            ) : (
              <SearchSelect size="sm" label="Endpoint" value={endpoint} onValueChange={pick} options={endpoints} placeholder={endpoints.length ? "Choose an endpoint" : "No endpoints to choose from"} disabled={!endpoints.length} emptyText="No endpoint matches" />
            )}
          </FormField>
        )}
        <Flex gap="2">
          <Box flex="0 0 110px">
            <FormField label="Method" required>
              <Select size="sm" label="Method" value={method} onValueChange={setMethod} options={METHODS} />
            </FormField>
          </Box>
          <Box flex="1" minW="0">
            <FormField label="Address" hint="As the code would write it: /bookings/{id}, or {API_URL}/bookings/{id}" required>
              <Input size="sm" fontFamily="mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/bookings/{id}" data-connector-path="" />
            </FormField>
          </Box>
        </Flex>
        <Text {...small}>
          Shown in the Call tree and Endpoints as set by hand, wherever the way to {sender.name} goes through {hangs.name}. Kept with the project, in .pervidere/connectors.json
        </Text>
        {problem && <Alert status="error" title={problem} />}
        <ModalActions>
          <Box flex="1" />
          <Button size="sm" variant="outline" onClick={closeConnector}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="accent" disabled={!ready || busy} onClick={() => void save()} data-connector-save="">
            {was ? "Save" : "Set"}
          </Button>
        </ModalActions>
      </Flex>
    </Modal>
  );
}
