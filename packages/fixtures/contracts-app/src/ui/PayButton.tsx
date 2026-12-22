import { useState } from "react";
import { show } from "../money.ts";
import { type Order, totalOf } from "../orders/order.ts";
import { PaymentService } from "../payments/payment-service.ts";

const payments = new PaymentService();

export function PayButton({ order }: { order: Order }) {
  const [paid, setPaid] = useState(false);
  const total = totalOf(order);
  return (
    <button type="button" disabled={paid} onClick={() => void payments.processPayment(order, total).then((p) => setPaid(p.status === "paid"))}>
      {paid ? "Paid" : `Pay ${show(total)}`}
    </button>
  );
}
