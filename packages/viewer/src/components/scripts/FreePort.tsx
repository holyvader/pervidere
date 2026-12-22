import { Button, Modal, Spinner, Text, textPx } from "@pervidere/design-system";
import type { PortListener } from "@pervidere/schema";
import { useEffect, useState } from "react";

/*
 * "Free :5173": what listens on a script's port (GET /api/ports), and ending it after a confirm
 * (POST /api/ports/free with the processes shown: one that has moved on since is left alone).
 * For a dev server that can't start because an old run or another terminal holds its port.
 */

export function FreePortButton({ port }: { port: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="2xs" variant="ghost" color="fg.muted" flexShrink={0} title={`See what's using port ${port}, and stop it`} onClick={() => setOpen(true)}>
        Free :{port}
      </Button>
      {open && <FreePortDialog port={port} onClose={() => setOpen(false)} />}
    </>
  );
}

function FreePortDialog({ port, onClose }: { port: number; onClose: () => void }) {
  const [listeners, setListeners] = useState<PortListener[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number>();

  useEffect(() => {
    let live = true;
    void fetch(`/api/ports?port=${port}`)
      .then((r) => r.json() as Promise<{ listeners?: PortListener[]; error?: string }>)
      .then((r) => {
        if (!live) return;
        if (r.error) setError(r.error);
        else setListeners(r.listeners ?? []);
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [port]);

  const kill = async () => {
    if (!listeners?.length) return;
    setBusy(true);
    try {
      const r = (await (await fetch("/api/ports/free", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ port, pids: listeners.map((l) => l.pid) }) })).json()) as { killed?: number[]; error?: string };
      if (r.error) setError(r.error);
      else setDone(r.killed?.length ?? 0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const n = listeners?.length ?? 0;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Port ${port}`}
      size="md"
      footer={
        done !== undefined || error || n === 0 ? (
          <Button size="sm" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" colorPalette="red" loading={busy} onClick={() => void kill()}>
              Stop {n === 1 ? "it" : `all ${n}`}
            </Button>
          </>
        )
      }
    >
      {error ? (
        <Text fontSize={textPx(13)} color="diff.removed.fg">
          {error}
        </Text>
      ) : done !== undefined ? (
        <Text fontSize={textPx(13)}>{done ? `Stopped ${done === 1 ? "it" : `${done} processes`}: port ${port} is free.` : `Nothing was left on port ${port}.`}</Text>
      ) : !listeners ? (
        <Spinner size="sm" />
      ) : n === 0 ? (
        <Text fontSize={textPx(13)} color="fg.muted">
          Nothing is listening on port {port}.
        </Text>
      ) : (
        <>
          <Text fontSize={textPx(13)} mb="2">
            {n === 1 ? "This process is" : `These ${n} processes are`} listening on port {port}. Stopping {n === 1 ? "it" : "them"} ends {n === 1 ? "it" : "them"} wherever {n === 1 ? "it was" : "they were"} started (asked to quit, then killed after 2 s).
          </Text>
          {listeners.map((l) => (
            <Text key={l.pid} fontFamily="mono" fontSize={textPx(12)} py="1" borderTopWidth="1px" borderColor="border" wordBreak="break-all">
              <Text as="span" color="fg.muted">
                {l.pid}
              </Text>{" "}
              {l.command}
            </Text>
          ))}
        </>
      )}
    </Modal>
  );
}
