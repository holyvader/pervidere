import type { Money } from "../money.ts";
import type { Order } from "../orders/order.ts";
import { Ledger, type Payment } from "./ledger.ts";
import { type Provider, provider } from "./provider-client.ts";

export class PaymentService {
  readonly #running = new Map<string, Promise<Payment>>();
  readonly #provider: Provider;
  readonly ledger: Ledger;

  constructor(client: Provider = provider, ledger = new Ledger()) {
    this.#provider = client;
    this.ledger = ledger;
  }

  processPayment(order: Order, amount: Money): Promise<Payment> {
    const running = this.#running.get(order.id);
    if (running) return running;
    if (order.status !== "confirmed") return Promise.reject(new Error("The order isn't confirmed"));
    const left = this.ledger.leftToPay(order);
    if (left === 0) return Promise.reject(new Error("The order is already paid"));
    if (amount !== left) return Promise.reject(new Error("The amount isn't what is left to pay"));
    const payment = this.#charge(order, amount).finally(() => this.#running.delete(order.id));
    this.#running.set(order.id, payment);
    return payment;
  }

  async #charge(order: Order, amount: Money): Promise<Payment> {
    const payment: Payment = { id: `${order.id}-${this.ledger.payments.length + 1}`, orderId: order.id, amount, refunded: 0, status: "running" };
    this.ledger.payments.push(payment);
    payment.status = (await this.#provider.charge(payment.id, amount)) === "accepted" ? "paid" : "declined";
    return payment;
  }

  refund(payment: Payment, amount: Money): void {
    if (payment.refunded + amount > payment.amount) throw new Error("The refund is larger than what is left of the payment");
    payment.refunded += amount;
  }
}
