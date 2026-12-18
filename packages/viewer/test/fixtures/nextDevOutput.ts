import { readFileSync } from "node:fs";

/** A Next.js dev server's output (ECS JSON logs, a request log with fetches, [browser] errors), anonymised. */
export const NEXT_DEV_OUTPUT = readFileSync(new URL("./next-dev-output.txt", import.meta.url), "utf8");
