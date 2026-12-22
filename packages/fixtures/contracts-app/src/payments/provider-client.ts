import { request } from "node:https";
import type { Money } from "../money.ts";

export interface Provider {
  /** `number` names the payment: sent twice, it is charged once. */
  charge(number: string, amount: Money): Promise<"accepted" | "declined">;
}

/** The real provider. Made up: nothing answers at this address. */
export const provider: Provider = {
  charge: (number, amount) =>
    new Promise((ok, fail) => {
      const req = request("https://provider.invalid/charges", { method: "POST" }, (res) => ok(res.statusCode === 200 ? "accepted" : "declined"));
      req.on("error", fail);
      req.end(JSON.stringify({ number, amount }));
    }),
};
