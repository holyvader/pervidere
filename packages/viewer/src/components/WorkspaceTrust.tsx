import { Box, Button, Flex, Modal, Text } from "@pervidere/design-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { useExplorer } from "../store.ts";
import { openMenu } from "../lib/menuHost.ts";
import { REVIEW_TRUST, setWorkspaceTrust } from "../lib/formatter.ts";

interface Review { root: string; digest: string; files: string[]; tools?: string[]; trusted: boolean }
async function request(path: string, change?: { trust: boolean; digest: string }) {
  const endpoint = "/api/workspace/trust";
  const res = change ? await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, ...change }) })
    : await fetch(endpoint + "?" + new URLSearchParams({ path }), { cache: "no-store" });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error ?? "Could not read project permissions.");
  return result as Review;
}

export function WorkspaceTrust() {
  const root = useExplorer(s => s.snapshot?.rootDir);
  return root ? <TrustControl key={root} root={root} /> : null;
}

function TrustControl({root}: {root: string}) {
  const [trusted, setTrusted] = useState(false);
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const invalidate = useCallback(() => { seq.current++; }, []);
  const update = useCallback((yes: boolean) => { setTrusted(yes); setWorkspaceTrust(root, yes); }, [root]);
  const load = useCallback(async (show: boolean) => {
    const n = ++seq.current;
    try {
      const current = await request(root);
      if (seq.current !== n) return;
      update(current.trusted);
      setError("");
      if (show) setReview(current);
    } catch (e) {
      if (n !== seq.current) return;
      update(false);
      if (show) useExplorer.getState().notify((e as Error).message);
    }
  }, [root, update]);
  useEffect(() => {
    const check = () => void load(false);
    check();
    window.addEventListener("focus", check);
    window.addEventListener("pv-restricted", check);
    const review = () => void load(true);
    window.addEventListener(REVIEW_TRUST, review);
    return () => {
      invalidate();
      setWorkspaceTrust(root, false);
      window.removeEventListener("focus", check);
      window.removeEventListener("pv-restricted", check);
      window.removeEventListener(REVIEW_TRUST, review);
    };
  }, [root, load, invalidate]);
  const change = async () => {
    if (!review) return;
    seq.current++;
    setBusy(true);
    try {
      const next = await request(root, { trust: !review.trusted, digest: review.digest });
      if (root === useExplorer.getState().snapshot?.rootDir) update(next.trusted);
      setReview(undefined);
    } catch (e) {
      update(false);
      setError((e as Error).message);
    } finally { setBusy(false); }
  };
  const menu = (e: React.MouseEvent | MouseEvent) => openMenu(e, () => [
    { type: "item", value: "review", label: "Review project trust", onSelect: () => void load(true) },
    { type: "item", value: "copy", label: "Copy project path", onSelect: () => void navigator.clipboard.writeText(root) },
  ], "Project trust");
  return <>
    <Button size="2xs" variant="ghost" color={trusted ? "fg.muted" : "fg"} onClick={() => void load(true)} onContextMenu={menu} title="Review project trust">
      {trusted ? "Trusted" : "Restricted mode"}
    </Button>
    <Modal open={!!review} onOpenChange={open => !open && setReview(undefined)} title="Project trust" size="md" description={review?.root ?? root}
      onContextMenu={menu} footer={<Flex gap="2">
        <Button size="sm" variant="ghost" onClick={() => setReview(undefined)}>Cancel</Button>
        <Button size="sm" disabled={busy || !!error} onClick={() => void change()}>{review?.trusted ? "Restrict project" : "Trust for this session"}</Button>
      </Flex>}>
      <Text fontSize="sm">Restricted mode lets you read and save files. Trust allows local tools such as Prettier, Biome and ESLint to run on save, and enables scripts, tests, terminals, Git writes, debugging and assistants. Tools run with your account’s permissions and can use settings from parent folders.</Text>
      {!!review?.tools?.length && <Box mt="3" fontSize="xs" overflowWrap="anywhere">
        <Text>Formatting at the project root. Packages can have their own settings.</Text>
        {review.tools.map(f => <div key={f}>{f}</div>)}
      </Box>}
      <Text mt="3" fontSize="sm">Review these assistant files before allowing tools. Changes require a new decision. Restricting the project blocks new launches. Stop running tasks separately.</Text>
      <Box mt="2" maxH="180px" overflow="auto" fontSize="xs" fontFamily="mono">
        {review?.files.length ? review.files.map(f => <div key={f}>{f}</div>) : "No project assistant files found"}
      </Box>
      {error && <Text role="alert" mt="2">{error}</Text>}
    </Modal>
  </>;
}
