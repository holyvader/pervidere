export function price(qty: number, vip?: boolean, code?: string) {
  if (qty <= 0) {
    throw new Error("empty");
  }
  const base = qty > 10 ? qty * 9 : qty * 10;
  const off = vip && qty > 2 ? 5 : 0;
  const label = code ?? "none";
  switch (label) {
    case "half":
      return base / 2;
    case "none":
      return base - off;
    default:
      return base;
  }
}
export function unused() {
  return 1;
}
