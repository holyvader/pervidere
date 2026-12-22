import { describe, expect, test } from "bun:test";
import { type Money, pln } from "../money.ts";
import type { Order } from "../orders/order.ts";
import { PaymentService } from "./payment-service.ts";
import type { Provider } from "./provider-client.ts";

const order = (status: Order["status"] = "confirmed"): Order => ({ id: "ORD-7", items: [{ name: "Lamp", price: pln(250) }], status });

function shop(answer: "accepted" | "declined" = "accepted") {
  const charges: Money[] = [];
  const client: Provider = {
    async charge(_number, amount) {
      if (answer === "accepted") charges.push(amount);
      await Bun.sleep(1);
      return answer;
    },
  };
  return { service: new PaymentService(client), charges, answer: (a: typeof answer) => (answer = a) };
}

test("PAY-1 an unconfirmed order can't be paid", async () => {
  const { service, charges } = shop();
  expect(service.processPayment(order("draft"), pln(250))).rejects.toThrow("isn't confirmed");
  expect(charges).toEqual([]);
});

test("PAY-2 PAY-11 the customer clicks Pay twice", async () => {
  const { service, charges } = shop();
  const [first, second] = await Promise.all([service.processPayment(order(), pln(250)), service.processPayment(order(), pln(250))]);
  expect(charges).toEqual([pln(250)]);
  expect(second).toBe(first);
});

test("PAY-2 a paid order can't be paid again", async () => {
  const { service, charges } = shop();
  await service.processPayment(order(), pln(250));
  expect(service.processPayment(order(), pln(250))).rejects.toThrow("already paid");
  expect(charges).toEqual([pln(250)]);
});

test.each([100, 249.99, 250.01])("PAY-3 paying %d PLN of 250 is refused", async (amount) => {
  const { service, charges } = shop();
  expect(service.processPayment(order(), pln(amount))).rejects.toThrow("left to pay");
  expect(charges).toEqual([]);
});

test("PAY-8 nothing is left to pay after a payment", async () => {
  const { service } = shop();
  await service.processPayment(order(), pln(250));
  expect(service.ledger.leftToPay(order())).toBe(0);
});

describe("PAY-9 refunds", () => {
  test("never add up to more than was paid", async () => {
    const { service } = shop();
    const payment = await service.processPayment(order(), pln(250));
    service.refund(payment, pln(200));
    expect(() => service.refund(payment, pln(50.01))).toThrow("larger");
    service.refund(payment, pln(50));
    expect(payment.refunded).toBe(pln(250));
  });
});

test("PAY-12 the provider declines the card", async () => {
  const { service, charges, answer } = shop("declined");
  expect((await service.processPayment(order(), pln(250))).status).toBe("declined");
  expect(service.ledger.leftToPay(order())).toBe(pln(250));
  answer("accepted");
  expect((await service.processPayment(order(), pln(250))).status).toBe("paid");
  expect(charges).toEqual([pln(250)]);
});
