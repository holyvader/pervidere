import { Alert, Box, Button, Flex, type MenuEntry, Modal, Spinner, Text } from "@pervidere/design-system";
import { IconCheck, IconCopy, IconFile, IconLock, IconWarning } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useRef } from "react";
import { openCode } from "../lib/codeEditor.ts";
import { setWorkspaceTrust } from "../lib/formatter.ts";
import { openMenu } from "../lib/menuHost.ts";
import { projectName } from "../lib/paths.ts";
import { useProjectLabels } from "../lib/projectLabels.ts";
import { answerTrust, askOnce, askTrust, checkTrust, closeTrust, type TrustAsk, type TrustNote, type TrustReview, useTrust } from "../lib/workspaceTrust.ts";
import { useExplorer } from "../store.ts";
import { copyText, groups, later } from "./menus/menuParts.ts";

/** The open project's standing in the status bar: a click opens the dialog. */
export function WorkspaceTrust() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  return root ? <TrustControl key={root} root={root} /> : null;
}

function TrustControl({ root }: { root: string }) {
  const trusted = useTrust((s) => !!s.trusted[root]);
  useEffect(() => {
    void askOnce(root, "opened");
    const check = () => void checkTrust(root);
    window.addEventListener("focus", check);
    return () => {
      setWorkspaceTrust(root, false);
      window.removeEventListener("focus", check);
    };
  }, [root]);
  const label = trusted ? "This project is trusted: review or restrict it" : "The app runs nothing in this project. Click to see why, and to trust it";
  return (
    <Button size="2xs" variant="ghost" color={trusted ? "fg.muted" : "fg"} data-menu="" onClick={() => void askTrust(root, "review")} onContextMenu={(e) => openMenu(e, () => trustEntries(root), "Project trust")} title={label}>
      {!trusted && <IconLock size={11} />}
      {trusted ? "Trusted" : "Restricted mode"}
    </Button>
  );
}

const copy = (value: string, label: string, text: string, what: string): MenuEntry => ({ type: "item", value, label, icon: <IconCopy size={13} />, onSelect: () => copyText(text, what) });

/** Right-click on the status bar's item, and on the dialog. */
export function trustEntries(root: string, review?: TrustReview): MenuEntry[] {
  return groups(
    review ? [] : [{ type: "item", value: "review", label: "Review project trust", icon: <IconLock size={13} />, onSelect: later(() => void askTrust(root, "review")) }],
    [
      copy("copy-path", "Copy project path", root, "the path"),
      ...(review?.files.length ? [copy("copy-files", "Copy the list of assistant files", review.files.join("\n"), "the list")] : []),
    ],
  );
}

/** Right-click on an assistant file. Only a file of the open project opens here. */
export function trustFileEntries(root: string, file: string, open: boolean): MenuEntry[] {
  return groups(
    open ? [{ type: "item", value: "open", label: "Open the file", icon: <IconFile size={13} />, onSelect: () => (closeTrust(), openCode({ file, line: 1 })) }] : [],
    [copy("copy-path", "Copy path", file.startsWith("/") ? file : `${root}/${file}`, "the path")],
  );
}

const WHY: Record<TrustNote["why"], (n: TrustNote) => string> = {
  link: (n) => `is a link to ${n.to}`,
  outside: (n) => `leads out of the project, to ${n.to}`,
  broken: (n) => `is a link to ${n.to}, which isn't there`,
  large: () => "is too big to read in full: past the first part, changes are told by size and date",
  unread: () => "can't be read here",
};
export const noteText = (n: TrustNote) => WHY[n.why](n);

/** Why the dialog is open, in a sentence. */
export function askText(ask: TrustAsk, name: string, review: TrustReview | undefined, before: boolean) {
  if (review?.trusted) return `${name} may run its tools until the app closes. Restricting it blocks new launches. What runs already goes on until you stop it.`;
  const again = before ? "Its assistant files changed since you trusted it, or you restricted it. " : "";
  if (ask.reason === "refused") return `${ask.what ?? "This"} needs your trust first. ${again}Until then the app runs nothing in ${name}.`;
  if (ask.reason === "backend") return `${name} is another repository. Its code opens read-only either way. Trust it if you will also open it as a project and run things there.`;
  return `${again}${name} is in Restricted mode: the app runs nothing in it until you trust it. A project can bring its own scripts, tool settings and instructions for assistants, and they run with your account's permissions.`;
}

function Column({ title, icon, items }: { title: string; icon: ReactNode; items: string[] }) {
  return (
    <Box flex="1" minW="200px" borderWidth="1px" borderColor="border" rounded="l2" p="3">
      <Flex align="center" gap="2" fontSize="sm" fontWeight="600">
        {icon} {title}
      </Flex>
      <Box as="ul" mt="1.5" ps="4" fontSize="sm" color="fg.muted" listStyleType="disc">
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </Box>
    </Box>
  );
}

/** Trust a project or stay in Restricted mode: why it asks, what works without, what comes with the project. */
export function TrustDialog() {
  const { ask, review, error, busy } = useTrust();
  const before = useTrust((s) => !!ask && !!s.before[ask.root]);
  const openRoot = useExplorer((s) => s.snapshot?.rootDir);
  const stay = useRef<HTMLButtonElement>(null);
  if (!ask) return null;
  const { root } = ask;
  const name = useProjectLabels.getState().pkgs[root]?.name ?? projectName(root);
  const trusted = !!review?.trusted;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeTrust()}
      title={trusted ? `${name} is trusted` : `Do you trust ${name}?`}
      description={root}
      size="lg"
      stays
      initialFocusEl={stay}
      onContextMenu={(e) => openMenu(e, () => trustEntries(root, review), "Project trust")}
      footer={
        <Flex gap="2">
          {/* the focus ring is drawn inside: outside, the focused button looks taller than the other */}
          <Button ref={stay} size="sm" variant="ghost" _focusVisible={{ outlineOffset: "-2px" }} onClick={closeTrust}>
            {trusted || !review ? "Close" : "Stay in Restricted mode"}
          </Button>
          {review && (
            <Button size="sm" _focusVisible={{ outlineOffset: "-2px" }} disabled={busy} onClick={() => void answerTrust(!trusted)}>
              {trusted ? "Restrict project" : "Trust for this session"}
            </Button>
          )}
        </Flex>
      }
    >
      <Flex direction="column" gap="4" data-trust={ask.reason}>
        <Text fontSize="sm">{askText(ask, name, review, before)}</Text>
        {error && (
          <Alert status="error" title={review ? "Not changed" : "The project can't be reviewed"}>
            {error}
          </Alert>
        )}
        {!review && !error && (
          <Flex align="center" gap="2" fontSize="sm" color="fg.muted">
            <Spinner size="xs" /> Reading its assistant files…
          </Flex>
        )}
        <Flex gap="3" wrap="wrap">
          <Column title="Works without trust" icon={<IconCheck size={13} />} items={["Reading, searching and saving files", "Diagrams and call trees", "Git history and what you changed"]} />
          <Column title="Needs trust" icon={<IconLock size={13} />} items={["Assistants, flows and MCP servers", "Scripts, tests, terminals, Live preview", "Commits, comparing versions, formatting on save"]} />
        </Flex>
        {!!review?.notes?.length && (
          <Box data-trust-notes="">
            <Flex align="center" gap="2" fontSize="sm" fontWeight="600">
              <IconWarning size={13} /> Look at these first
            </Flex>
            <Box mt="1" maxH="130px" overflowY="auto" fontSize="sm">
              {review.notes.map((n) => (
                <Text key={n.file} data-menu="" tabIndex={0} overflowWrap="anywhere" onContextMenu={(e) => openMenu(e, () => trustFileEntries(root, n.file, root === openRoot && !n.file.startsWith("/")), n.file)}>
                  <Text as="span" fontFamily="mono" fontSize="xs">{n.file}</Text> <Text as="span" color="fg.muted">{noteText(n)}</Text>
                </Text>
              ))}
            </Box>
          </Box>
        )}
        {review && (
          <Box>
            <Text fontSize="sm" fontWeight="600">
              {review.files.length ? `Assistant files it brings (${review.files.length})` : "It brings no assistant files"}
            </Text>
            {review.files.length > 0 && (
              <Box mt="1" maxH="150px" overflowY="auto" fontSize="xs" fontFamily="mono" color="fg.muted" data-trust-files="">
                {review.files.map((f) => (
                  <Text key={f} data-menu="" tabIndex={0} overflowWrap="anywhere" onContextMenu={(e) => openMenu(e, () => trustFileEntries(root, f, root === openRoot && !f.startsWith("/")), f)}>
                    {f}
                  </Text>
                ))}
              </Box>
            )}
            {!!review.tools?.length && (
              <Text mt="2" fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                Runs on save: {review.tools.join(", ")}
              </Text>
            )}
            <Text mt="2" fontSize="xs" color="fg.muted">Trust lasts until the app closes. If these files change, it asks again.</Text>
          </Box>
        )}
      </Flex>
    </Modal>
  );
}
