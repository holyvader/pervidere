import { writeFileSync } from "node:fs";
import { show } from "../money.ts";
import type { Ledger } from "../payments/ledger.ts";

/** Today's payments, for the accountant. */
export function writeDaily(ledger: Ledger, file: string) {
  writeFileSync(file, ledger.payments.map((p) => `${p.id};${show(p.amount)};${p.status}`).join("\n"));
}
