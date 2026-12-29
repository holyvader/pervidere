import { ActionIconButton, Button, FormField, Input, Popover, useOwnWindow } from "@pervidere/design-system";
import { IconCheck, IconHistory, IconKey, IconMore, IconPlay, IconPlus, IconRoute, IconTag, IconTrash } from "@pervidere/design-system/icons";
import type { PreviewLogin, Snapshot } from "@pervidere/schema";
import { type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { copyText, later } from "../menus/menuParts.ts";
import { type AddressMenuContext, addressChipMenu, addressFieldMenu, type FrameMenuContext, moreMenu, suggestionMenu } from "../menus/previewAddressMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { loginMenu } from "../menus/previewLoginMenu.tsx";
import { deleteLogin, type Filled, filledNotice, loginTicket, onlyLogin, useLogins } from "../../lib/previewLogins.ts";
import { useExplorer } from "../../store.ts";
import { PreviewLoginDialog } from "./PreviewLoginDialog.tsx";
import { FrameSizeControls } from "./PreviewFrameSize.tsx";
import {
  displayParts,
  nameFor,
  nextTag,
  originOfUrl,
  pageSuggestions,
  parseAddressInput,
  pathOfPattern,
  type PreviewAddress,
  type RecentPage,
  saveAddress,
} from "../../lib/previewAddress.ts";

/*
 * Live preview's address bar (design D, lib/previewAddress.ts): the named address's chip, one
 * address field (host greyed, then the path; focused: the whole URL and suggestions — the project's
 * addresses, the app's pages, recent pages, running dev servers), the connection dot, the frame size
 * and the ⋯ menu. Every part has a right-click menu (menus/previewAddressMenu.tsx). Colours: the
 * theme's Live preview group (`preview.*` tokens), preview.css.
 */

export type ConnState = "connected" | "starting" | "failed" | "none";

export interface AddressBarProps {
  snapshot: Snapshot;
  /** The dev server shown (origin, as the page sees it). */
  target: string;
  /** The page's path (+ query). */
  path: string;
  state: ConnState;
  error?: string;
  addresses: PreviewAddress[];
  setAddresses: (a: PreviewAddress[]) => void;
  /** The named address shown, if the target is one. */
  address?: PreviewAddress;
  /** Running dev servers the scripts printed (origins). */
  candidates: string[];
  recent: RecentPage[];
  setRecent: (r: RecentPage[]) => void;
  /** The frame's size: fit, a phone, responsive (PreviewFrameSize.tsx). */
  frame: Omit<FrameMenuContext, "copy">;
  /** The frame drawn smaller to fit the pane (1: actual size). */
  scale?: number;
  /** The frame's size in CSS px (shown beside the switch). */
  dims?: { width: number; height: number };
  /** Go: another origin (typed, a dev server; `address` when it's a named one) and/or a path. */
  onGo: (to: { origin?: string; path?: string; address?: PreviewAddress }) => void;
  reload: () => void;
  hardReload: () => void;
  clear: () => void;
  /** The origin the page is shown from (its proxy's), once there. */
  proxy?: string;
  /** Has the page fill in the login this ticket is for. */
  fill: (ticket: string) => Promise<Filled>;
}

const host = (u: string) => u.replace(/^https?:\/\//, "");

export function PreviewAddressBar(p: AddressBarProps) {
  const { snapshot, target, path, state, address, addresses } = p;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [hl, setHl] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const [field, setField] = useState<HTMLDivElement | null>(null);
  const [editor, setEditor] = useState<{ at: { x: number; y: number }; address?: PreviewAddress }>();
  const fullUrl = (() => {
    try {
      return new URL(path || "/", target).href;
    } catch {
      return target;
    }
  })();

  const startEdit = () => {
    setText(fullUrl);
    setHl(-1);
    setEditing(true);
  };
  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    }
  }, [editing]);

  const openEditor = (a?: PreviewAddress) => {
    const r = field?.getBoundingClientRect();
    setEditing(false);
    setEditor({ at: { x: (r?.left ?? 0) + 160, y: r?.bottom ?? 0 }, address: a });
  };
  // saved logins (lib/previewLogins.ts): the key button, "Logins" in the bar's menus
  const origin = originOfUrl(target) ?? "";
  const saved = useLogins(origin, snapshot.rootDir);
  const [loginAt, setLoginAt] = useState<{ x: number; y: number; login?: PreviewLogin }>();
  const [keyButton, setKeyButton] = useState<HTMLSpanElement | null>(null);
  const underKey = () => {
    const r = keyButton?.getBoundingClientRect();
    return { x: r?.right ?? 0, y: r?.bottom ?? 0 };
  };
  const canFill = state === "connected" && !!p.proxy;
  const say = (text: string | undefined) => text && useExplorer.getState().notify(text);
  const fill = (l: PreviewLogin) => {
    if (!p.proxy) return;
    void loginTicket(l.id, p.proxy)
      .then(p.fill)
      .then((r) => say(filledNotice(r)), (e: Error) => say(e.message));
  };
  const logins = () =>
    loginMenu({
      logins: saved.logins,
      connected: canFill,
      fill,
      // (once the menu has closed: its focus going back would close the dialog)
      edit: (login) => later(() => setLoginAt({ ...underKey(), login }))(),
      remove: removeLogin,
    });
  const removeLogin = (l: PreviewLogin) => void deleteLogin(l.id, snapshot.rootDir, origin).then(saved.refresh, (e: Error) => say(e.message));
  const only = onlyLogin(saved.logins);

  const ctx: AddressMenuContext = {
    url: fullUrl,
    path: path || "/",
    address,
    addresses,
    connected: state === "connected",
    ...p.frame,
    reload: p.reload,
    hardReload: p.hardReload,
    edit: startEdit,
    clear: p.clear,
    pick: (a) => p.onGo({ origin: originOfUrl(a.url), address: a }),
    editAddress: openEditor,
    duplicate: (a) => p.setAddresses(saveAddress(addresses, { ...a, id: newId(), tag: nextTag(addresses) })),
    remove: (a) => p.setAddresses(addresses.filter((x) => x.id !== a.id)),
    copy: copyText,
    logins: logins(),
  };

  // the suggestions for what's typed: pages of the app (by the path part), recent pages, dev servers
  const typed = useMemo(() => {
    if (!editing) return undefined;
    const parsed = parseAddressInput(text, addresses);
    return parsed;
  }, [editing, text, addresses]);
  const rows = useMemo(() => {
    if (!editing) return [];
    const q = text === fullUrl ? "" : text.trim();
    const pathQ = typed?.path ?? "";
    const out: { key: string; icon: "route" | "clock" | "play"; label: string; sub?: string; url: string; go: () => void; forget?: () => void }[] = [];
    for (const s of pageSuggestions(snapshot, q ? pathQ : "", q ? 5 : 4)) {
      const to = pathOfPattern(s.url);
      out.push({ key: `p${s.url}`, icon: "route", label: s.url, sub: s.file, url: new URL(to, typed?.origin ?? target).href, go: () => p.onGo({ origin: typed?.origin, path: to }) });
    }
    for (const r of p.recent.filter((r) => !q || r.url.toLowerCase().includes(q.toLowerCase())).slice(0, 3)) {
      const named = addresses.find((a) => originOfUrl(a.url) === originOfUrl(r.url));
      const u = new URL(r.url);
      out.push({
        key: `r${r.url}`,
        icon: "clock",
        label: named ? `${named.name} · ${u.pathname}${u.search}` : host(r.url),
        sub: ago(r.at),
        url: r.url,
        go: () => p.onGo({ origin: u.origin, path: u.pathname + u.search, address: named }),
        forget: () => p.setRecent(p.recent.filter((x) => x.url !== r.url)),
      });
    }
    for (const c of p.candidates.filter((c) => originOfUrl(c) !== originOfUrl(target) && !addresses.some((a) => originOfUrl(a.url) === originOfUrl(c)))) {
      out.push({ key: `d${c}`, icon: "play", label: host(originOfUrl(c) ?? c), sub: "running dev server", url: c, go: () => p.onGo({ origin: originOfUrl(c), path: path || "/" }) });
    }
    return out;
  }, [editing, text, typed, fullUrl, snapshot, p, addresses, target, path]);

  const submit = () => {
    if (hl >= 0 && rows[hl]) {
      rows[hl].go();
    } else {
      const to = parseAddressInput(text, addresses);
      if (to) p.onGo(to.address ? { origin: to.origin, address: to.address, path: path || "/" } : to);
    }
    setEditing(false);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") return void (e.preventDefault(), submit());
    if (e.key === "Escape") return void (e.preventDefault(), setEditing(false), input.current?.blur());
    if (e.key === "ArrowDown") return void (e.preventDefault(), setHl((h) => Math.min(rows.length - 1, h + 1)));
    if (e.key === "ArrowUp") return void (e.preventDefault(), setHl((h) => Math.max(-1, h - 1)));
  };

  const shown = displayParts(target, path);
  const dotTitle = state === "connected" ? `Connected to ${host(target)}${address?.connect ? ` (through ${host(address.connect)})` : ""}` : state === "starting" ? "Connecting…" : state === "failed" ? `Can't connect: ${p.error ?? ""}` : "No dev server";
  const chip = (a: PreviewAddress, on: boolean, onClick: () => void) => (
    <button
      key={a.id}
      type="button"
      className="pv-addr__chip"
      data-tag={a.tag}
      data-on={on || undefined}
      data-menu=""
      title={`${a.url}${a.connect ? ` · connects to ${a.connect}` : ""}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      onContextMenu={(e) => openMenu(e, () => addressChipMenu(ctx, a), a.name)}
    >
      {on ? <IconCheck size={11} aria-hidden /> : <IconTag size={11} aria-hidden />}
      {a.name}
    </button>
  );

  return (
    <>
      <div ref={setField} className="pv-addr" data-focus={editing || undefined} onContextMenu={(e) => openMenu(e, () => addressFieldMenu(ctx), "Address")}>
        {address && chip(address, false, () => openEditor(address))}
        {editing ? (
          <input
            ref={input}
            className="pv-addr__input"
            aria-label="Address"
            data-menu=""
            value={text}
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value);
              setHl(-1);
            }}
            onKeyDown={onKey}
            onBlur={() => setEditing(false)}
            onContextMenu={(e) => e.stopPropagation()}
          />
        ) : (
          <button type="button" className="pv-addr__show" data-menu="" aria-label={`Address: ${fullUrl}. Click to edit`} onClick={startEdit}>
            <span className="pv-addr__host">{target ? shown.host : "No dev server: type its address"}</span>
            {target && <span className="pv-addr__path">{shown.path}</span>}
          </button>
        )}
        <span className="pv-addr__dot" data-state={state} title={dotTitle} role="img" aria-label={dotTitle} />
        {editing && field && (
          <Suggestions field={field}>
            <div className="pv-addr__row-addresses">
              <span className="pv-addr__sub">Address</span>
              {addresses.map((a) => chip(a, a.id === address?.id, () => (setEditing(false), ctx.pick(a))))}
              <button type="button" className="pv-addr__chip pv-addr__chip--new" data-menu="" onClick={() => openEditor()} onContextMenu={(e) => openMenu(e, () => addressFieldMenu(ctx), "Address")}>
                <IconPlus size={11} aria-hidden /> New
              </button>
            </div>
            {rows.map((r, i) => {
              const sectionStart = i === 0 || rows[i - 1]!.icon !== r.icon;
              return (
                <div key={r.key}>
                  {sectionStart && <div className="pv-addr__sec">{r.icon === "route" ? "Pages in this app" : r.icon === "clock" ? "Recent" : "Running dev servers"}</div>}
                  <div
                    className="pv-addr__row"
                    role="option"
                    aria-selected={i === hl}
                    data-menu=""
                    tabIndex={-1}
                    onMouseEnter={() => setHl(i)}
                    onClick={() => (r.go(), setEditing(false))}
                    onContextMenu={(e) => openMenu(e, () => suggestionMenu(ctx, { label: r.label, url: r.url, go: () => (r.go(), setEditing(false)), forget: r.forget }), r.label)}
                  >
                    <span className="pv-addr__ic">{r.icon === "route" ? <IconRoute size={13} /> : r.icon === "clock" ? <IconHistory size={13} /> : <IconPlay size={12} />}</span>
                    <span className="pv-addr__mono">{r.label}</span>
                    {r.sub && <span className="pv-addr__sub">{r.sub}</span>}
                  </div>
                </div>
              );
            })}
          </Suggestions>
        )}
      </div>
      {origin && (
        <span ref={setKeyButton} style={{ display: "inline-flex" }} onContextMenu={(e) => openMenu(e, logins, "Logins")}>
          <ActionIconButton
            label={only ? `Fill in ${only.username} (right-click: more)` : saved.logins.length ? "Fill in a saved login" : "Save a login for this address"}
            icon={<IconKey />}
            size="2xs"
            data-menu=""
            onClick={(e) => {
              if (only && canFill) return fill(only);
              if (!saved.logins.length) return setLoginAt(underKey());
              const at = underKey();
              openMenu({ preventDefault() {}, stopPropagation() {}, clientX: at.x - 24, clientY: at.y + 4, target: e.currentTarget } as unknown as ReactMouseEvent, logins, "Logins");
            }}
          />
        </span>
      )}
      <FrameSizeControls frame={ctx} dims={p.dims} scale={p.scale} />
      <ActionIconButton
        label="More: hard reload, clear cookies and storage, frame size, copy address"
        icon={<IconMore />}
        size="2xs"
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          openMenu({ preventDefault() {}, stopPropagation() {}, clientX: b.right - 240, clientY: b.bottom + 4, target: e.currentTarget } as unknown as ReactMouseEvent, () => moreMenu(ctx), "Live preview");
        }}
      />
      {loginAt && (
        <PreviewLoginDialog
          key={loginAt.login?.id ?? "new"}
          at={loginAt}
          login={loginAt.login}
          origin={origin}
          root={snapshot.rootDir}
          backend={saved.backend}
          fills={canFill}
          onClose={() => setLoginAt(undefined)}
          onDelete={removeLogin}
          onSaved={(now) => {
            saved.refresh();
            const added = loginAt.login ? undefined : now.find((l) => !saved.logins.some((x) => x.id === l.id));
            if (added && canFill) fill(added);
          }}
        />
      )}
      {editor && <AddressEditor at={editor.at} address={editor.address} target={target} addresses={addresses} onClose={() => setEditor(undefined)} onSave={(list, saved) => (p.setAddresses(list), saved && p.onGo({ origin: originOfUrl(saved.url), address: saved }))} />}
    </>
  );
}

/** The suggestions under the field, at the window's end: the bar clips what doesn't fit its row, and the route bar and the page are drawn after it. */
function Suggestions({ field, children }: { field: HTMLElement; children: ReactNode }) {
  const own = useOwnWindow();
  const [at, setAt] = useState<{ left: number; top: number; width: number; maxHeight: number }>();
  useLayoutEffect(() => {
    const place = () => {
      const r = field.getBoundingClientRect();
      const width = Math.min(560, own.innerWidth - 16);
      const top = r.bottom + 5;
      setAt({ left: Math.max(8, Math.min(r.left, own.innerWidth - width - 8)), top, width, maxHeight: own.innerHeight - top - 8 });
    };
    place();
    const seen = new ResizeObserver(place);
    seen.observe(field);
    own.addEventListener("resize", place);
    return () => {
      seen.disconnect();
      own.removeEventListener("resize", place);
    };
  }, [field, own]);
  // (a press keeps the focus in the field: losing it closes them)
  return createPortal(
    <div className="pv-addr__drop" role="listbox" aria-label="Suggestions" style={at} onMouseDown={(e) => e.preventDefault()}>
      {children}
    </div>,
    own.document.body,
  );
}

const newId = () => Math.random().toString(36).slice(2, 10);
function ago(at: number): string {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return s < 172800 ? "yesterday" : `${Math.round(s / 86400)} days ago`;
}

/** Where an address leads (POST /api/preview `check`), for the editor's line under the address. */
type Check = { host: string; address: string; kind: "loopback" | "private"; answers: boolean } | { error: string };

/** The chip's editor: name, address, an optional "connect to", the resolve check; Delete · Cancel · Save. */
function AddressEditor({ at, address, target, addresses, onClose, onSave }: { at: { x: number; y: number }; address?: PreviewAddress; target: string; addresses: PreviewAddress[]; onClose: () => void; onSave: (list: PreviewAddress[], saved?: PreviewAddress) => void }) {
  const [name, setName] = useState(address?.name ?? nameFor(target));
  const [url, setUrl] = useState(address?.url ?? originOfUrl(target) ?? "");
  const [connect, setConnect] = useState(address?.connect ?? "");
  const [checked, setCheck] = useState<{ key: string; check: Check }>();
  const first = useRef<HTMLInputElement>(null);
  const urlOk = !!originOfUrl(url);
  const connectOk = !connect.trim() || !!originOfUrl(connect);
  const checkKey = `${url}|${connect}`;
  const check = urlOk && connectOk && checked?.key === checkKey ? checked.check : undefined;
  useEffect(() => {
    if (!urlOk || !connectOk) return;
    let live = true;
    const t = setTimeout(() => {
      void fetch("/api/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: originOfUrl(url), path: "/", check: true, ...(connect.trim() ? { connect: originOfUrl(connect) } : {}) }) })
        .then((r) => r.json() as Promise<Check>)
        .catch((e: Error) => ({ error: e.message }))
        .then((c) => live && setCheck({ key: `${url}|${connect}`, check: c }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [url, connect, urlOk, connectOk]);
  const save = () => {
    if (!urlOk || !connectOk) return;
    const a: PreviewAddress = { id: address?.id ?? newId(), name, url, connect: connect.trim() || undefined, tag: address?.tag ?? nextTag(addresses) };
    const list = saveAddress(addresses, a);
    onSave(list, list.find((x) => x.id === a.id));
    onClose();
  };
  const menu = (e: ReactMouseEvent) =>
    openMenu(e, [
      { type: "item", value: "save", label: "Save", disabled: !urlOk || !connectOk, onSelect: save },
      { type: "item", value: "cancel", label: "Cancel", onSelect: onClose },
      ...(address ? [{ type: "separator" as const }, { type: "item" as const, value: "delete", label: "Delete", icon: <IconTrash size={14} />, onSelect: () => (onSave(addresses.filter((x) => x.id !== address.id)), onClose()) }] : []),
    ]);
  return (
    <Popover open onOpenChange={(o) => !o && onClose()} at={at} placement="bottom-start" label={address ? `Address ${address.name}` : "New address"} width="400px" initialFocusEl={first}>
      <form
        className="pv-addr-edit"
        onContextMenu={menu}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="pv-addr-edit__title">{address ? `Address “${address.name}”` : "New address"}</div>
        <div className="pv-addr-edit__grid">
          <FormField label="Name">
            <Input ref={first} size="sm" value={name} onChange={(e) => setName(e.target.value)} />
          </FormField>
          <FormField label="Address" error={url && !urlOk ? "http(s)://host:port" : undefined}>
            <Input size="sm" fontFamily="mono" value={url} placeholder="http://myapp.test:3000" onChange={(e) => setUrl(e.target.value)} />
          </FormField>
        </div>
        {check && (
          <div className="pv-addr-edit__check" data-state={"error" in check ? "failed" : check.answers ? "connected" : "starting"} role="status">
            ● {"error" in check ? check.error : `${check.host} → ${check.address}${check.kind === "private" ? " (private network)" : ""} · ${check.answers ? "a server answers" : "nothing answers on that port yet"}`}
          </div>
        )}
        <FormField label="Connect to (optional)" hint="Set it to http://localhost:3000 to open the app as the address's name without an /etc/hosts entry: the name goes in the Host header." error={!connectOk ? "http(s)://host:port" : undefined}>
          <Input size="sm" fontFamily="mono" value={connect} placeholder="same as the address" onChange={(e) => setConnect(e.target.value)} />
        </FormField>
        <div className="pv-addr-edit__foot">
          {address && (
            <Button size="xs" variant="ghost" colorPalette="red" onClick={() => (onSave(addresses.filter((x) => x.id !== address.id)), onClose())}>
              <IconTrash size={13} /> Delete
            </Button>
          )}
          <span style={{ flex: 1 }} />
          <Button size="xs" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button size="xs" colorPalette="accent" type="submit" disabled={!urlOk || !connectOk}>
            Save
          </Button>
        </div>
      </form>
    </Popover>
  );
}
