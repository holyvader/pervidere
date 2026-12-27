import { Alert, Box, Button, Flex, FormField, Input, Link, Modal, SegmentedControl, Text, textPx } from "@pervidere/design-system";
import { IconLink } from "@pervidere/design-system/icons";
import { type BranchAsk, type SecretAsk, usePluginUi } from "../../lib/pluginUi.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { type BranchWhere, branchMenuEntries } from "./branchMenu.tsx";
import { onDialogMenu } from "../gitlog/gitLogMenus.tsx";
import { allowedUrl, productOf, siteHostOf, usernameError } from "@pervidere/schema/plugins";
import { type KeyboardEvent, useRef, useState } from "react";
import { createBranchNow, createWorktreeNow, saveSecret } from "../../lib/pluginBridge.ts";
import { ok } from "../../lib/pluginHost.ts";
import { openInBrowser, secretFieldError } from "../../lib/pluginLinks.ts";

/* The dialogs plugins open (design §3, §4): the secret entry and "Create branch?". One at a time each. */

export function PluginDialogs() {
  const secret = usePluginUi((s) => s.secret);
  const branch = usePluginUi((s) => s.branch);
  return (
    <>
      {secret && <SecretDialog key={`${secret.plugin}/${secret.decl.id}`} ask={secret} />}
      {branch && <BranchConfirm key={branch.name} ask={branch} />}
    </>
  );
}

function SecretDialog({ ask }: { ask: SecretAsk }) {
  const basic = ask.decl.scheme === "basic";
  const noun = basic ? "token" : "key";
  const userLabel = ask.decl.username?.label ?? "User name";
  const [value, setValue] = useState("");
  const [site, setSite] = useState(ask.site ?? "");
  const [user, setUser] = useState(ask.username ?? "");
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string>();
  const [serverField, setServerField] = useState<{ field: "host" | "username"; text: string }>();
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const siteField = useRef<HTMLInputElement>(null);
  const userField = useRef<HTMLInputElement>(null);
  const backend = usePluginUi((s) => s.secrets[ask.plugin]?.backend);
  const info = usePlugins((s) => s.list?.plugins.find((p) => p.id === ask.plugin));
  const help = allowedUrl(ask.decl.helpUrl, ask.links);
  // the site as the server will get it: normalised on every keystroke, the typed text left alone (J2)
  const siteResult = ask.slot ? siteHostOf(site, ask.slot) : undefined;
  const siteHost = siteResult && "host" in siteResult ? siteResult.host : undefined;
  const errors = {
    site: siteResult && "error" in siteResult ? siteResult.error : undefined,
    user: basic ? usernameError(user, { label: userLabel, messages: ask.decl.username?.messages }) : undefined,
    value: secretFieldError(value.trim(), noun),
  };
  const shown = (k: keyof typeof errors, server?: "host" | "username") => (tried ? errors[k] : undefined) ?? (server && serverField?.field === server ? serverField.text : undefined);
  // the first empty field has the focus: the site when new, the token on Replace (A14)
  const first = ask.slot && !site ? siteField : basic && !user ? userField : field;
  // one save at a time: Enter can fire again while the keychain answers (impl review S1); a ref, so two
  // events before the next render can't both pass
  const saving = useRef(false);
  const save = async () => {
    if (saving.current) return;
    setTried(true);
    if (errors.site || errors.user || errors.value || !info) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    setServerField(undefined);
    const r = await saveSecret(info, ask.decl.id, value.trim(), ask.integrity, { ...(ask.slot ? { host: siteHost } : {}), ...(basic ? { username: user.trim() } : {}) }).finally(() => {
      saving.current = false;
    });
    setBusy(false);
    if (r.field && r.error) return setServerField({ field: r.field, text: r.error });
    if (r.error) return setError(r.error);
    ask.resolve(true);
  };
  const enter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void save();
    }
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && ask.resolve(false)}
      size="sm"
      title={ask.decl.label}
      initialFocusEl={first}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button size="sm" variant="ghost" onClick={() => ask.resolve(false)}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="accent" loading={busy} loadingText="Saving…" onClick={() => void save()}>
            {ask.replace ? "Replace" : "Save"}
          </Button>
        </Flex>
      }
    >
      <Flex direction="column" gap="3">
        <Text fontSize={textPx(11.5)} color="fg.subtle" mt="-2">
          Asked by {ask.name} {ask.version}
        </Text>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={enter}
        >
          <Flex direction="column" gap="3">
            {ask.slot && (
              <FormField label={ask.slot.label} required hint={ask.slot.hint ?? `Use your organization's own ${productOf(ask.slot.label)} address. The ${noun} is sent only there.`} error={shown("site", "host")}>
                <Input ref={siteField} size="sm" type="text" inputMode="url" name="pv-plugin-site" placeholder={ask.slot.placeholder} autoComplete="off" spellCheck={false} autoCapitalize="off" value={site} onChange={(e) => setSite(e.target.value)} />
              </FormField>
            )}
            {basic && (
              <FormField label={userLabel} required hint={ask.decl.username?.hint} error={shown("user", "username")}>
                <Input ref={userField} size="sm" type="text" inputMode="email" name="pv-plugin-username" autoComplete="off" spellCheck={false} autoCapitalize="off" value={user} onChange={(e) => setUser(e.target.value)} />
              </FormField>
            )}
            <FormField label={basic ? "API token" : "API key"} required hint={ask.decl.hint} error={tried ? errors.value : undefined}>
              <Input ref={field} size="sm" type="password" name="pv-plugin-secret" autoComplete="off" spellCheck={false} autoCapitalize="off" value={value} onChange={(e) => setValue(e.target.value)} />
            </FormField>
          </Flex>
        </form>
        {help && (
          <Link href={help} title={help} fontSize={textPx(12)} color="accent.fg" alignSelf="flex-start" onClick={(e) => (e.preventDefault(), openInBrowser(help))}>
            Where do I find this?
          </Link>
        )}
        <Text fontSize={textPx(12)} color="fg.muted" data-secret-destination="">
          {ask.slot ? (siteHost ? `Sent only to ${siteHost}, in the ${ask.decl.header} header.` : `Sent only to the ${ask.slot.label} you enter, in the ${ask.decl.header} header.`) : `Sent only to ${(ask.decl.hosts ?? []).join(", ")}, in the ${ask.decl.header} header.`}
        </Text>
        {backend === "fake" ? (
          <Alert status="info">Test mode: the keychain is simulated. The {noun} is kept in memory.</Alert>
        ) : backend === "session" ? (
          <Alert status="warning">This computer has no keychain, so the {noun} is kept only until the app quits.</Alert>
        ) : (
          <Text fontSize={textPx(12)} color="fg.muted">
            Kept in your system keychain.
          </Text>
        )}
        {error && <Alert status="error">{error}</Alert>}
      </Flex>
    </Modal>
  );
}

function BranchConfirm({ ask }: { ask: BranchAsk }) {
  const [busy, setBusy] = useState(false);
  // refused before it ran (the branch exists, not in git): shown at once, Create stays off (design §4)
  const [error, setError] = useState<{ text: string; retry?: boolean } | undefined>(ask.refusal && { text: ask.refusal.text });
  // a ticket's branch goes to its own worktree by default (Projects panel design, board 3)
  const [where, setWhere] = useState<BranchWhere>(ask.issue ? "worktree" : "here");
  const cancel = useRef<HTMLButtonElement>(null);
  const create = async (to: BranchWhere = where) => {
    setBusy(true);
    setError(undefined);
    const r = to === "worktree" ? await createWorktreeNow(ask) : await createBranchNow(ask);
    setBusy(false);
    if (r.error) setError({ text: r.error, retry: r.retry });
  };
  const close = () => ask.resolve(ok({ created: false }));
  const canCreate = !busy && !(error && !error.retry);
  const menu = () => branchMenuEntries({ name: ask.name, where, canCreate, create: (w) => (setWhere(w), void create(w)), cancel: close });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      size="sm"
      title="Create branch?"
      initialFocusEl={cancel}
      footer={
        <Flex gap="2" justify="flex-end">
          <Button ref={cancel} size="sm" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button size="sm" colorPalette="accent" loading={busy} loadingText="Creating…" disabled={!!error && !error.retry} onClick={() => void create()} data-branch-create={where}>
            {where === "worktree" ? "Create worktree" : "Create branch"}
          </Button>
        </Flex>
      }
    >
      <Flex direction="column" gap="2" fontSize={textPx(13)} data-menu="" onContextMenu={(e) => onDialogMenu(e, menu)}>
        {ask.refusal ? (
          // refused before it ran: the design's error copy only, no "wants to create … and switch to it"
          <Alert status="error">{ask.refusal.text}</Alert>
        ) : (
          <>
            <Text>{ask.pluginName} wants to create</Text>
            <Box fontFamily="mono" fontSize={textPx(12)} bg="bg.subtle" borderWidth="1px" borderColor="border" borderRadius="l2" px="2" py="1.5" userSelect="text" wordBreak="break-all" data-branch-name="">
              {ask.name}
            </Box>
            <SegmentedControl
              label="Where"
              value={where}
              onValueChange={(v) => setWhere(v as BranchWhere)}
              options={[
                { value: "worktree", label: "New worktree", title: "A folder of its own next to this one: this checkout stays as it is" },
                { value: "here", label: "This checkout", title: "Switch the open folder to the new branch" },
              ]}
            />
            {where === "worktree" ? (
              <Text>
                in a new worktree, from origin's default branch (or <code>{ask.head ?? "HEAD"}</code> when there's no origin). It opens in the app; this checkout and its changes stay as they are.
              </Text>
            ) : (
            <Text>
              {ask.from ? (
                <>
                  from <code>{ask.from}</code>
                  {ask.head && (
                    <>
                      {" "}
                      (<code>{ask.head}</code>)
                    </>
                  )}{" "}
                  and switch to it. Your files don't change.
                </>
              ) : (
                <>
                  from commit <code>{ask.head ?? "HEAD"}</code> and switch to it. Your files don't change.
                </>
              )}
            </Text>
            )}
            {ask.dirty && where === "here" && <Text color="fg.muted">Your uncommitted changes come along.</Text>}
            {ask.issue && (
              <Flex align="center" gap="1.5" color="fg.subtle" fontSize={textPx(12)}>
                <IconLink size={13} /> Linked to {ask.issue.kicker}. The app shows it next to the branch.
              </Flex>
            )}
            {error && <Alert status="error">{error.text}</Alert>}
          </>
        )}
      </Flex>
    </Modal>
  );
}
