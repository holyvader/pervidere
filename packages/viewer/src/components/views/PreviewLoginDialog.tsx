import { Alert, Button, FormField, Input, Popover } from "@pervidere/design-system";
import { IconTrash } from "@pervidere/design-system/icons";
import type { PreviewLogin } from "@pervidere/schema";
import { type MouseEvent as ReactMouseEvent, useRef, useState } from "react";
import { type LoginsBackend, saveLogin } from "../../lib/previewLogins.ts";
import { openMenu } from "../../lib/menuHost.ts";

/** Under the key button: a new login for the dev address shown, or a saved one's user name and password. */
export function PreviewLoginDialog({ at, login, origin, root, backend, fills, onClose, onSaved, onDelete }: {
  at: { x: number; y: number };
  login?: PreviewLogin;
  origin: string;
  root: string;
  backend: LoginsBackend;
  /** A new login is filled in once saved (a page is on screen). */
  fills: boolean;
  onClose: () => void;
  onSaved: (logins: PreviewLogin[]) => void;
  onDelete: (l: PreviewLogin) => void;
}) {
  const [username, setUsername] = useState(login?.username ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const ready = !!username.trim() && (!!password || !!login) && !busy;
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await saveLogin(origin, root, { ...(login ? { id: login.id } : {}), username, password });
      onSaved(r.logins);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const label = login ? "Save" : fills ? "Save and fill in" : "Save";
  const remove = login && (() => (onDelete(login), onClose()));
  const menu = (e: ReactMouseEvent) => {
    // the fields keep the system's own menu: Paste
    if (e.target instanceof HTMLInputElement) return e.stopPropagation();
    openMenu(e, [
      { type: "item", value: "save", label, disabled: !ready, onSelect: () => void save() },
      { type: "item", value: "cancel", label: "Cancel", onSelect: onClose },
      ...(remove ? [{ type: "separator" as const }, { type: "item" as const, value: "delete", label: "Delete", icon: <IconTrash size={14} />, onSelect: remove }] : []),
    ]);
  };
  return (
    <Popover open onOpenChange={(o) => !o && onClose()} at={at} placement="bottom-end" label={login ? `Login ${login.username}` : "Save a login"} width="340px" initialFocusEl={first}>
      <form
        className="pv-addr-edit pv-login"
        data-menu=""
        tabIndex={-1}
        onContextMenu={menu}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="pv-addr-edit__title">
          {login ? "Login" : "Save a login"} for {origin.replace(/^https?:\/\//, "")}
        </div>
        <FormField label="User name or email">
          <Input ref={first} size="sm" name="pv-login-username" autoComplete="off" autoCapitalize="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
        </FormField>
        <FormField label="Password" hint={backend === "os" ? "Kept in your system keychain. Filled in only when you click, and only on this address." : "Filled in only when you click, and only on this address."}>
          <Input size="sm" type="password" name="pv-login-password" autoComplete="off" placeholder={login ? "Unchanged" : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
        </FormField>
        {backend === "session" && <Alert status="warning">There is no keychain here, so the login is kept only until Pervidere quits.</Alert>}
        {error && <Alert status="error">{error}</Alert>}
        <div className="pv-addr-edit__foot">
          {remove && (
            <Button size="xs" variant="ghost" colorPalette="red" onClick={remove}>
              <IconTrash size={13} /> Delete
            </Button>
          )}
          <span style={{ flex: 1 }} />
          <Button size="xs" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button size="xs" colorPalette="accent" type="submit" disabled={!ready} loading={busy}>
            {label}
          </Button>
        </div>
      </form>
    </Popover>
  );
}
