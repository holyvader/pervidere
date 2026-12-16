import { audit, fee } from "./fees";
export function checkout(net: number, log?: boolean) {
  const total = net > 100 ? audit("bulk") + net : net + fee(net);
  if (log) audit("done");
  return total;
}
