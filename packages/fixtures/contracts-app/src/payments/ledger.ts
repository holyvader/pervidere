import type { Money } from "../money.ts";
import { type Order, totalOf } from "../orders/order.ts";

export interface Payment {
  id: string;
  orderId: string;
  amount: Money;
  refunded: Money;
  status: "running" | "paid" | "declined";
}

/** What was paid and refunded, by order. */
export class Ledger {
  readonly payments: Payment[] = [];

  leftToPay(order: Order): Money {
    const paid = this.payments.filter((p) => p.orderId === order.id && p.status === "paid");
    return totalOf(order) - paid.reduce((sum, p) => sum + p.amount - p.refunded, 0);
  }
}
