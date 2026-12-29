/**
 * A front end with a client of its own, written by hand: every request goes through `call(name)`, which
 * looks the address up when the code runs, and `send`, which every request shares. The code alone ends in
 * `GET {input}`.
 */
export const CONNECTOR_FILES: Record<string, string> = {
  "package.json": `{ "name": "shop-front", "dependencies": { "react": "19.0.0" } }`,
  "src/api/send.ts": "export async function send(input: string, init?: RequestInit) {\n  return fetch(input, init);\n}",
  "src/api/client.ts": [
    "import { send } from './send';",
    "const registry: Record<string, { method: string; url: string }> = (globalThis as any).endpoints;",
    "export async function call(name: string, params?: Record<string, string>) {",
    "  const def = registry[name]!;",
    "  return send(def.url, { method: def.method });",
    "}",
  ].join("\n"),
  "src/api/bookings.ts": [
    "import { call } from './client';",
    "export async function getBooking(id: string) { return call('getBooking', { id }); }",
    "export async function cancelBooking(id: string) { return call('cancelBooking', { id }); }",
  ].join("\n"),
  "src/api/known.ts": "import { send } from './send';\nexport async function known() { return send('/api/known'); }",
  "src/pages/booking.tsx": [
    "import { getBooking, cancelBooking } from '../api/bookings';",
    "import { known } from '../api/known';",
    "export default async function Page(props: { id: string }) {",
    "  const booking = await getBooking(props.id);",
    "  return <div>{booking.status}</div>;",
    "}",
    "export async function Cancel(props: { id: string }) { await cancelBooking(props.id); return <div />; }",
    "export async function Known() { await known(); return <div />; }",
  ].join("\n"),
};
