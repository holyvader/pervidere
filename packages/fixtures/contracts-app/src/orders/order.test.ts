import { expect, test } from "bun:test";
import { pln } from "../money.ts";
import { confirm } from "./order.ts";

test("ORD-1 an empty order can't be confirmed", () => {
  expect(() => confirm({ id: "ORD-7", items: [], status: "draft" })).toThrow("at least one item");
  expect(confirm({ id: "ORD-7", items: [{ name: "Lamp", price: pln(250) }], status: "draft" }).status).toBe("confirmed");
});
