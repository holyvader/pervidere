import { Alert, Box, Button, Checkbox, Flex, FormField, Modal, Spinner, Text, Textarea, textPx } from "@pervidere/design-system";
import { IconAgent } from "@pervidere/design-system/icons";
import type { Connector, ConnectorsDraft, ConnectorWork } from "@pervidere/schema";
import { useEffect, useRef, useState } from "react";
import { mayBeOpen, newRequests, readRequests, requestsWord } from "../../graph/connectorWork.ts";
import { connectorKey } from "../../graph/connectors.ts";
import { currentEngine, pickAssistant, useAgent, useEngine } from "../../lib/agent.ts";
import { nameOf, toolStatus, useAssistants } from "../../lib/assistants.ts";
import { acceptConnect, closeConnect, connectRequests, dropConnect, followConnect, startConnect, stopConnect, tickedOf, tickProposal, useConnect } from "../../lib/connectorsDraft.ts";
import { inSlices } from "../../lib/inSlices.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useExplorer } from "../../store.ts";
import { AssistantSelect } from "../agent/ComposerControls.tsx";
import { connectDialogEntries, proposalEntries, showProof, workEntries } from "./backendMenus.tsx";
import { useConnectorsOf } from "./useAnswer.ts";

/*
 * "Connect requests": an assistant says what the requests the code doesn't tell are. The app lists them, the
 * assistant reads the project (it can change nothing), every line it quotes is looked up, and what holds is
 * shown here to tick: only the ticked ones are kept, marked as told by that assistant (CONN-6…9).
 */

export function ConnectHost() {
  const open = useConnect((s) => s.open);
  const root = useExplorer((s) => s.snapshot?.rootDir);
  // a project opened (again): what an assistant is doing or has proposed for it is followed from here (CONN-12)
  useEffect(() => {
    if (root) void followConnect();
  }, [root]);
  useNewRequests();
  return open ? <ConnectDialog /> : null;
}

/**
 * After the project is read again: the requests the code doesn't tell that weren't there before are counted
 * and offered to an assistant. Offered only: nothing is asked until the user says so (CONN-11).
 */
function useNewRequests() {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const connectors = useConnectorsOf(snapshot);
  const before = useRef<{ root: string; snapshot: unknown; work: readonly ConnectorWork[] }>(undefined);
  useEffect(() => {
    if (!snapshot || !index) return;
    const stop = new AbortController();
    // (after the screen has what was read, and a bit at a time: the trees are walked to their ends)
    const t = setTimeout(async () => {
      const read = mayBeOpen(snapshot) ? await inSlices(readRequests(snapshot, index, connectors), stop.signal) : undefined;
      if (stop.signal.aborted) return;
      const work = read?.work ?? [];
      const was = before.current;
      const again = was?.root === snapshot.rootDir && was.snapshot !== snapshot;
      before.current = { root: snapshot.rootDir, snapshot, work };
      useConnect.setState({ untold: work, untoldRoot: snapshot.rootDir });
      if (!again || !currentEngine()) return;
      const fresh = newRequests(was.work, work);
      const n = fresh.reduce((sum, w) => sum + Math.max(1, w.ways.length), 0);
      if (n) useExplorer.getState().notify(`${n === 1 ? "A new request ends" : `${n} new requests end`} in a shared client: the code doesn't tell what ${n === 1 ? "it is" : "they are"}`, { label: `Connect ${n === 1 ? "it" : "them"}…`, run: () => connectRequests(fresh, "New since the project was read last") });
    }, 400);
    return () => {
      stop.abort();
      clearTimeout(t);
    };
  }, [snapshot, index, connectors]);
}

const small = { fontSize: textPx(12), color: "fg.muted" } as const;
const mono = { fontFamily: "mono", fontSize: textPx(12) } as const;
const SHOWN = 8;

function ConnectDialog() {
  const { draft, work, busy, problem } = useConnect();
  const engine = useEngine();
  const ai = nameOf(draft?.engine ?? engine);
  const title = !draft ? `Connect requests with ${ai}` : draft.state === "working" ? `${ai} is connecting requests` : draft.state === "failed" ? `${ai} connected nothing` : "Review what the requests are";
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeConnect()}
      title={title}
      description={draft?.state === "ready" ? "Nothing is kept until you accept it" : `For ${requestsWord(draft?.asked ?? work.length)} the code doesn't tell`}
      size="lg"
      onContextMenu={(e) => openMenu(e, connectDialogEntries(useConnect.getState()), "Connect requests")}
    >
      <Box data-connect={draft?.state ?? "ask"}>
        {problem && (
          <Box mb="3">
            <Alert status="error" title={problem} />
          </Box>
        )}
        {!draft ? <Ask work={work} busy={busy} /> : draft.state === "working" ? <Working draft={draft} busy={busy} /> : draft.state === "failed" ? <Failed draft={draft} busy={busy} /> : <Ready draft={draft} busy={busy} />}
      </Box>
    </Modal>
  );
}

function Ask({ work, busy }: { work: readonly ConnectorWork[]; busy: boolean }) {
  const engine = useEngine();
  const several = useAssistants((s) => s.on.length > 1);
  const working = useAgent((s) => s.running);
  const status = useAgent((s) => s.status);
  const { words, note } = useConnect();
  const ai = nameOf(engine);
  useEffect(() => {
    if (!useAgent.getState().status) void useAgent.getState().checkStatus();
  }, [engine]);
  const tool = engine && toolStatus(status, engine);
  const missing = !engine ? "Every assistant is off: turn one on in Settings › Plugins." : tool && !tool.path ? (tool.error ?? `${ai} isn't installed`) : !work.length ? "Every request of this project is told, by the code or by a connector." : undefined;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (engine && !missing) void startConnect(engine);
      }}
    >
      <Text mb="3">
        {ai} reads this project's code, changes nothing, and says which request each of these functions really sends. The app looks up every line it quotes; you review what holds, and only what you accept is kept in .pervidere/connectors.json.
      </Text>
      {!!work.length && (
        <Box role="list" aria-label="Requests to connect" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg" mb="3" maxH="200px" overflowY="auto">
          {note && (
            <Text {...small} px="3" pt="2">
              {note}
            </Text>
          )}
          {work.slice(0, SHOWN).map((w, i) => (
            <Flex key={`${w.sends.file}#${w.sends.name}:${w.line}`} role="listitem" tabIndex={0} data-menu="" data-connect-work={w.sends.name} align="baseline" gap="2" px="3" py="1.5" borderTopWidth={i || note ? "1px" : 0} borderColor="border.muted" onContextMenu={(e) => openMenu(e, workEntries(w), w.sends.name)}>
              <Text {...mono} flexShrink={0}>
                {w.method} {w.address}
              </Text>
              <Text {...small} flex="1" minW="0" truncate title={`${w.sends.file}:${w.line}`}>
                sent by {w.sends.name} · {w.ways.length === 1 ? "1 way" : `${w.ways.length} ways`} to it
              </Text>
            </Flex>
          ))}
          {work.length > SHOWN && (
            <Text {...small} px="3" py="1.5" borderTopWidth="1px" borderColor="border.muted">
              and {work.length - SHOWN} more
            </Text>
          )}
        </Box>
      )}
      {several && (
        <FormField label="Asked">
          <AssistantSelect boxed value={engine} onChange={pickAssistant} disabled={working} />
        </FormField>
      )}
      <FormField label="Anything it should know (optional)">
        <Textarea size="sm" rows={2} value={words} maxLength={4000} placeholder="The client is generated from openapi.yaml. Operations are in src/api/operations.ts." onChange={(e) => useConnect.setState({ words: e.target.value })} />
      </FormField>
      <Text {...small} mt="2">
        It works as the skill connect-backend says: the app's, or your own of that name.
      </Text>
      {missing && (
        <Box mt="3">
          <Alert status="warning">{missing}</Alert>
        </Box>
      )}
      <Flex gap="2" mt="4" justify="flex-end">
        <Button size="sm" variant="outline" onClick={closeConnect}>
          Cancel
        </Button>
        <Button size="sm" colorPalette="accent" type="submit" loading={busy} disabled={!!missing} data-connect-start="">
          <IconAgent size={13} /> Connect {requestsWord(work.length)}
        </Button>
      </Flex>
    </form>
  );
}

const minutes = (ms: number) => (ms < 60_000 ? "under a minute" : `${Math.floor(ms / 60_000)} min`);

function Working({ draft, busy }: { draft: ConnectorsDraft; busy: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  return (
    <Box>
      <Flex align="center" gap="2" role="status">
        <Spinner size="xs" />
        <Text>
          {draft.doing ?? "Starting"} · {minutes(now - draft.at)}
        </Text>
      </Flex>
      <Text {...small} mt="2">
        You can close this and go on working: it tells you when the proposals are ready. Nothing in the project changes meanwhile.
      </Text>
      <Flex gap="2" mt="4" justify="flex-end">
        <Button size="sm" variant="outline" onClick={closeConnect}>
          Close
        </Button>
        <Button size="sm" variant="outline" loading={busy} onClick={() => void stopConnect()}>
          Stop
        </Button>
      </Flex>
    </Box>
  );
}

function Failed({ draft, busy }: { draft: ConnectorsDraft; busy: boolean }) {
  return (
    <Box>
      <Alert status="error" title={`${nameOf(draft.engine)} connected nothing`}>
        {draft.error}
      </Alert>
      <Flex gap="2" mt="4" justify="flex-end">
        <Button size="sm" variant="outline" onClick={closeConnect}>
          Close
        </Button>
        <Button size="sm" colorPalette="accent" loading={busy} onClick={() => void dropConnect()}>
          Ask again
        </Button>
      </Flex>
    </Box>
  );
}

function Ready({ draft, busy }: { draft: ConnectorsDraft; busy: boolean }) {
  const off = useConnect((s) => s.off);
  const ticked = tickedOf({ draft, off }).length;
  const ai = nameOf(draft.engine);
  return (
    <Box>
      {!draft.proposals.length && <Alert status="warning" title={`Nothing ${ai} said held against the code`} />}
      {!!draft.proposals.length && (
        <Box role="list" aria-label="Proposed connectors" borderWidth="1px" borderColor="border" rounded="l3" bg="panel.bg" maxH="46vh" overflowY="auto">
          {draft.proposals.map((c, i) => (
            <Proposal key={connectorKey(c)} c={c} first={!i} on={!off.includes(connectorKey(c))} />
          ))}
        </Box>
      )}
      {!!draft.left.length && (
        <Box mt="3" data-connect-left="">
          <Text {...small} fontWeight="medium" mb="1">
            Left out, {draft.left.length}
          </Text>
          <Box as="ul" {...small} pl="4" maxH="120px" overflowY="auto">
            {draft.left.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </Box>
        </Box>
      )}
      <Flex gap="2" mt="4" align="center">
        <Text {...small} flex="1">
          {draft.proposals.length} of {requestsWord(draft.asked)} told by {ai}; each quoted line was found in the code
        </Text>
        <Button size="sm" variant="outline" loading={busy} onClick={() => void dropConnect()} data-connect-drop="">
          Discard all
        </Button>
        <Button size="sm" colorPalette="accent" loading={busy} disabled={!ticked} onClick={() => void acceptConnect()} data-connect-accept="">
          Accept {ticked || ""}
        </Button>
      </Flex>
    </Box>
  );
}

function Proposal({ c, first, on }: { c: Connector; first: boolean; on: boolean }) {
  const key = connectorKey(c);
  return (
    <Flex role="listitem" aria-label={`${c.request.method} ${c.request.path}`} tabIndex={0} data-menu="" data-proposal={c.from.name} data-off={on ? undefined : ""} gap="2.5" px="3" py="2" borderTopWidth={first ? 0 : "1px"} borderColor="border.muted" opacity={on ? 1 : 0.55} onContextMenu={(e) => openMenu(e, proposalEntries(c, on), c.from.name)}>
      <Box pt="0.5">
        <Checkbox checked={on} onCheckedChange={(v) => tickProposal(key, v)} />
      </Box>
      <Box flex="1" minW="0">
        <Flex align="baseline" gap="2" wrap="wrap">
          <Text {...mono} fontWeight="semibold">
            {c.request.method} {c.request.path}
          </Text>
          <Text {...small}>
            from {c.from.name}, through {c.sends.name}
          </Text>
        </Flex>
        {c.backend && (
          <Text {...small}>
            answered by {c.backend}
            {c.endpoint ? `: ${c.endpoint}` : ""}
          </Text>
        )}
        {c.why && <Text {...small}>{c.why}</Text>}
        {c.because?.map((p) => (
          <button key={`${p.file}:${p.line}`} type="button" className="pv-backend__proof" title="Open this line" onClick={() => showProof(p)}>
            <span>
              {p.file.split("/").pop()}:{p.line}
            </span>{" "}
            <code>{p.text}</code>
          </button>
        ))}
      </Box>
    </Flex>
  );
}
