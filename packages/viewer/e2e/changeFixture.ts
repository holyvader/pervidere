import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
/** A small shop on a branch, with changes that aren't committed: added, changed and removed (changeStrip.ts). */
export function changeFixture(proj: string) {
  rmSync(proj, { recursive: true, force: true });
  const F: Record<string, string> = {};
  F["package.json"] = `{ "name": "shop", "version": "2.4.0", "dependencies": { "react": "19.0.0", "next": "16.0.0" } }\n`;
  F["src/ui/kit.tsx"] = `import type { ReactNode } from "react";

export const Icon = ({ name }: { name: string }) => <svg aria-label={name} />;
export const Badge = ({ children }: { children: ReactNode }) => <span>{children}</span>;
export const Price = ({ value }: { value: number }) => <b>{value.toFixed(2)}</b>;
export const Button = ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
  <button onClick={onClick}><Icon name="arrow" />{children}</button>
);
export const Field = ({ label, error }: { label: string; error?: string }) => (
  <label>{label}<input /><FieldError text={error} /></label>
);
export const FieldError = ({ text }: { text?: string }) => (text ? <em>{text}</em> : null);
export const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <section><CardTitle text={title} />{children}</section>
);
export const CardTitle = ({ text }: { text: string }) => <h2>{text}</h2>;
`;
  F["src/checkout/api.ts"] = `import { log } from "../lib/log";

export async function request(path: string, body?: object) {
  log("request", path);
  const res = await fetch("/api" + path, { method: body ? "POST" : "GET", body: JSON.stringify(body) });
  return parse(res);
}
export function parse(res: Response) {
  return res.json();
}
export function loadCart(id: string) {
  return request("/cart/" + id);
}
export function saveAddress(address: object) {
  return request("/address", address);
}
export function applyVoucher(code: string) {
  return request("/voucher", { code });
}
export function placeOrder(cart: object) {
  return request("/order", cart);
}
`;
  F["src/lib/log.ts"] = `export function log(event: string, detail?: unknown) {
  send(event, detail);
}
export function send(event: string, detail?: unknown) {
  navigator.sendBeacon("/log", JSON.stringify({ event, detail }));
}
`;
  F["src/checkout/totals.ts"] = `import { round } from "../lib/money";
import type { Item } from "./types";

export function subtotal(items: Item[]) {
  return round(items.reduce((sum, i) => sum + lineTotal(i), 0));
}
export function lineTotal(item: Item) {
  return round(item.price * item.count);
}
export function shippingCost(items: Item[], method: string) {
  return method === "express" ? 14.9 : freeOver(subtotal(items));
}
export function freeOver(sum: number) {
  return sum > 200 ? 0 : 6.9;
}
export function tax(sum: number) {
  return round(sum * 0.23);
}
`;
  F["src/lib/money.ts"] = `export function round(n: number) {
  return Math.round(n * 100) / 100;
}
export function format(n: number, currency = "EUR") {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(n);
}
`;
  F["src/checkout/types.ts"] = `export interface Item {\n  id: string;\n  name: string;\n  price: number;\n  count: number;\n}\n`;
  F["src/checkout/CartItems.tsx"] = `import { Badge, Button, Card, Price } from "../ui/kit";
import type { Item } from "./types";

export function CartItems({ items }: { items: Item[] }) {
  return <Card title="Your cart">{items.map((i) => <CartRow key={i.id} item={i} />)}</Card>;
}
export function CartRow({ item }: { item: Item }) {
  return <li><Thumb id={item.id} /><Badge>{item.name}</Badge><Quantity count={item.count} /><Price value={item.price} /></li>;
}
export function Quantity({ count }: { count: number }) {
  return <div><Button>-</Button>{count}<Button>+</Button></div>;
}
export const Thumb = ({ id }: { id: string }) => <img src={"/thumb/" + id} />;
`;
  F["src/checkout/Address.tsx"] = `import { Button, Card, Field } from "../ui/kit";

export function AddressForm({ onSave }: { onSave: () => void }) {
  return (
    <Card title="Delivery address">
      <Field label="Street" /><Field label="City" /><PostCode /><CountrySelect />
      <Button onClick={onSave}>Save</Button>
    </Card>
  );
}
export const PostCode = () => <Field label="Post code" />;
export const CountrySelect = () => <select><CountryOption code="PL" /></select>;
export const CountryOption = ({ code }: { code: string }) => <option>{code}</option>;
`;
  F["src/checkout/Payment.tsx"] = `import { Card, Field, Icon } from "../ui/kit";

export function Payment() {
  return <Card title="Payment"><CardNumber /><Expiry /><PaymentMethods /></Card>;
}
export const CardNumber = () => <Field label="Card number" />;
export const Expiry = () => <Field label="Expires" />;
export function PaymentMethods() {
  return <ul><Method name="Card" /><Method name="Transfer" /></ul>;
}
export const Method = ({ name }: { name: string }) => <li><Icon name={name} />{name}</li>;
`;
  F["src/checkout/Summary.tsx"] = `import { Button, Card, Price } from "../ui/kit";

export function Summary({ total, onPlace }: { total: number; onPlace: () => void }) {
  return <Card title="Summary"><SummaryLine label="Total" value={total} /><Terms /><Button onClick={onPlace}>Place order</Button></Card>;
}
export const SummaryLine = ({ label, value }: { label: string; value: number }) => <p>{label}<Price value={value} /></p>;
export const Terms = () => <small>By placing the order you accept the terms.</small>;
`;
  const page = (n: boolean) => `import { useEffect, useMemo, useState } from "react";
import { AddressForm } from "./Address";
import { CartItems } from "./CartItems";
import { Payment } from "./Payment";
import { Summary } from "./Summary";
import { applyVoucher, loadCart, placeOrder, saveAddress } from "./api";
import { ${n ? "lineTotal, " : ""}shippingCost, subtotal, tax } from "./totals";
import { format } from "../lib/money";
import { log } from "../lib/log";
import type { Item } from "./types";

type Step = "cart" | "address" | "payment" | "done";
const STEPS: Step[] = ["cart", "address", "payment", "done"];

interface CheckoutProps {
  cartId: string;
  currency?: string;
${n ? "  guest?: boolean;\n" : ""}  onDone?: (orderId: string) => void;
}

/** What the page keeps between its steps. */
interface CheckoutState {
  items: Item[];
  step: Step;
  method: "standard" | "express";
  voucher?: string;
  discount: number;
  error?: string;
}

const EMPTY: CheckoutState = {
  items: [],
  step: "cart",
  method: "standard",
  discount: 0,
};

function nextStep(step: Step): Step {
  const at = STEPS.indexOf(step);
  return STEPS[Math.min(at + 1, STEPS.length - 1)]!;
}

function previousStep(step: Step): Step {
  const at = STEPS.indexOf(step);
  return STEPS[Math.max(at - 1, 0)]!;
}

export function useCheckout(cartId: string) {
  const [state, setState] = useState(EMPTY);

  useEffect(() => {
    let live = true;
    loadCart(cartId)
      .then((items: Item[]) => live && setState((s) => ({ ...s, items })))
${n ? `      .catch((e: Error) => {
        log("cart failed", e.message);
        setState((s) => ({ ...s, error: "The cart can't be read. Try again." }));
      });
` : `      .catch(() => undefined);
`}    return () => {
      live = false;
    };
  }, [cartId]);

  const patch = (part: Partial<CheckoutState>) => setState((s) => ({ ...s, ...part }));
  return { state, patch };
}

export function useTotals(state: CheckoutState) {
  return useMemo(() => {
    const goods = subtotal(state.items);
    const shipping = shippingCost(state.items, state.method);
${n ? "    const discount = Math.min(state.discount, goods);\n    const vat = tax(goods - discount);\n    return { goods, shipping, discount, vat, total: goods - discount + shipping + vat };\n" : "    const vat = tax(goods);\n    return { goods, shipping, vat, total: goods + shipping + vat };\n"}  }, [state.items, state.method${n ? ", state.discount" : ""}]);
}

export function StepBar({ step }: { step: Step }) {
  return (
    <ol className="steps">
      {STEPS.map((s) => (
        <StepDot key={s} name={s} current={s === step} />
      ))}
    </ol>
  );
}

function StepDot({ name, current }: { name: Step; current: boolean }) {
  return <li aria-current={current ? "step" : undefined}>{name}</li>;
}

export function ErrorNote({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p role="alert" className="error">
      {text}
    </p>
  );
}

function ShippingChoice({ method, onPick }: { method: string; onPick: (m: "standard" | "express") => void }) {
  return (
    <fieldset>
      <legend>Shipping</legend>
      <label>
        <input type="radio" checked={method === "standard"} onChange={() => onPick("standard")} />
        Standard, 3 to 5 days
      </label>
      <label>
        <input type="radio" checked={method === "express"} onChange={() => onPick("express")} />
        Express, tomorrow
      </label>
    </fieldset>
  );
}

${n ? `/** A code that takes something off the total. */
function VoucherField({ onApply }: { onApply: (code: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onApply(code.trim());
      }}
    >
      <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Voucher code" />
      <button type="submit">Apply</button>
    </form>
  );
}

` : ""}export function Checkout({ cartId, currency = "EUR", ${n ? "guest, " : ""}onDone }: CheckoutProps) {
  const { state, patch } = useCheckout(cartId);
  const totals = useTotals(state);

  const forward = () => patch({ step: nextStep(state.step), error: undefined });
  const back = () => patch({ step: previousStep(state.step), error: undefined });

  async function address() {
    try {
      await saveAddress({ cartId });
      forward();
    } catch {
      patch({ error: "The address wasn't saved." });
    }
  }
${n ? `
  async function voucher(code: string) {
    const { discount } = await applyVoucher(code);
    patch({ voucher: code, discount });
  }
` : ""}
  async function place() {
${n ? "" : "    console.log(\"placing\", cartId);\n    console.log(state);\n"}    const { id } = await placeOrder({ cartId, items: state.items });
    log("order placed", id);
    patch({ step: "done" });
    onDone?.(id);
  }

  if (state.step === "done") {
    return (
      <main>
        <StepBar step="done" />
        <h1>Thank you</h1>
        <p>We sent the details to your e-mail.</p>
      </main>
    );
  }

  return (
    <main>
      <StepBar step={state.step} />
      <ErrorNote text={state.error} />
      <CartItems items={state.items} />
      <ShippingChoice method={state.method} onPick={(method) => patch({ method })} />
${n ? "      {!guest && <VoucherField onApply={voucher} />}\n" : ""}      <AddressForm onSave={address} />
      <Payment />
      <Summary total={totals.total} onPlace={place} />
      <footer>
        <span>{format(totals.goods, currency)}</span>
        <span>{format(totals.shipping, currency)}</span>
        <button onClick={back}>Back</button>
        <button onClick={forward}>Continue</button>
      </footer>
    </main>
  );
}

export default function CheckoutPage() {
  return <Checkout cartId="demo" />;
}
`;
  F["src/checkout/Checkout.tsx"] = page(false);
  const put = (p: string, t: string) => { mkdirSync(dirname(join(proj, p)), { recursive: true }); writeFileSync(join(proj, p), t); };
  for (const [p, t] of Object.entries(F)) put(p, t);
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: proj });
  git("init", "-qb", "master"); git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "feature/vouchers");
  put("src/checkout/Checkout.tsx", page(true));
  // a new file, with a change of another file under it in both trees
  put("src/checkout/Gift.tsx", `import { CartItems } from "./CartItems";\nimport { subtotal } from "./totals";\nimport type { Item } from "./types";\n\nexport function Gift({ items }: { items: Item[] }) {\n  const sum = subtotal(items);\n  return <section title={String(sum)}><CartItems items={items} /></section>;\n}\nexport const GiftNote = () => <p>Wrapped</p>;\n`);
  put("src/checkout/CartItems.tsx", F["src/checkout/CartItems.tsx"]!.replace("return <div><Button>-</Button>", "return <div aria-label=\"Quantity\"><Button>-</Button>"));
  put("src/checkout/Payment.tsx", F["src/checkout/Payment.tsx"]!.replace(`<Method name="Transfer" />`, `<Method name="Transfer" /><Wallet />`) + `export const Wallet = () => <li><Icon name="wallet" />Wallet</li>;\n`);
  put("src/checkout/totals.ts", F["src/checkout/totals.ts"]!.replace("sum > 200", "sum > 150").replace("export function lineTotal(item: Item) {\n  return round(item.price * item.count);\n}\n", ""));
  put("src/lib/log.ts", F["src/lib/log.ts"]!.replace("{ event, detail }", "{ event, detail, at: Date.now() }"));
}
