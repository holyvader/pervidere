import type { Money } from "../money.ts";

export interface Order {
  id: string;
  items: { name: string; price: Money }[];
  status: "draft" | "confirmed";
}

export const totalOf = (order: Order): Money => order.items.reduce((sum, i) => sum + i.price, 0);

export function confirm(order: Order): Order {
  if (!order.items.length) throw new Error("An order needs at least one item");
  return { ...order, status: "confirmed" };
}
